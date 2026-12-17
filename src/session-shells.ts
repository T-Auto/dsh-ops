/** Plugin-owned bash layers; permission changes never mutate the shared registry. */
import path from 'node:path'
import type { Context, Fiber } from './adapter/dsh/types.js'
import type { Agent } from './adapter/dsh/types.js'
import type { ResolvedConfig } from './config.js'
import type { ShellResolution } from './shells/paths.js'
import type { HostShellDefinition, ShellJobs, ShellResult } from './shells/types.js'
import { errorMessage } from './shells/types.js'
import { BASH_TOOL } from './policy.js'
import { bashToolDefinition, DEFAULT_BASH_TIMEOUT_MS } from './shells.js'
import { BashArgumentError } from './shells/argument-error.js'
import { MODES } from './permissions.js'
import { hostBashDefinition } from './shells/host-tool.js'
import { withToolChange } from './publication/changes.js'
import { publicationLeaseError, publicationLeaseState, publicationReady, publicationRegistration } from './publication/reentry.js'
import { startSessionBash } from './shells/session-execution.js'
import { resolveSessionDirectory } from './adapter/dsh/working-directory.js'
import { getTools, toolLookup, toolRestrictableNames } from './adapter/dsh/tools-compat.js'

/**
 * Whether a session workspace is written in a Windows form.
 *
 * The flavour comes from the workspace itself, not from `process.platform`: a
 * Windows session must be resolved with Windows rules even when this helper runs
 * on another host (the same reason `lib/shells/paths.js` probes foreign layouts
 * with `path.win32`), and a POSIX workspace must never borrow a drive's ambient
 * current directory. A drive-absolute (`C:\ws`) or UNC (`\\server\share`) root
 * is unambiguous; everything else is POSIX.
 * @param {unknown} cwd - the session workspace.
 * @returns {boolean} whether Windows path rules apply.
 */
function windowsFlavoured(cwd: unknown) {
  return typeof cwd === 'string' && (/^[A-Za-z]:[\\/]/.test(cwd) || (cwd[0] === '\\' && cwd[1] === '\\'))
}

/**
 * The workdir one session bash call runs in. Adapter placeholders for an unset
 * optional string are "" or whitespace, not a directory to run in: they fall
 * back to the session directory like an omitted value instead of failing the
 * spawn (the executor rejects paths that do not exist).
 *
 * A relative workdir is anchored at the supplied session cwd, never at the helper
 * process's own cwd: that process belongs to the plugin host, and a caller's `.`
 * means the calling session's workspace (#180, #204 P3). Absolute paths are
 * returned unchanged, and a non-string still reaches the executor's own
 * validation rather than being coerced to the default. On Windows a
 * drive-relative path (`C:child`) is anchored at the session's drive when the
 * drives match and refused when they do not, because resolving it would consult
 * that drive's process-wide current directory — state a session does not own.
 *
 * A POSIX-style absolute workdir on a Windows session (#318) follows bash's own
 * spelling, which writes `/d/…` for `D:\…`: the drive-letter form is mapped
 * onto the Windows form and then anchored and validated like any other
 * absolute path, while a drive-less POSIX absolute (`/`, `/tmp/x`) is refused
 * outright — Windows would read it against the helper process's current drive,
 * the exact ambient base the anchoring here exists to remove, and where a decoy
 * directory made the command run in the wrong tree with exit 0.
 * @param {object} args - the tool call arguments.
 * @param {object} session - the authoritative DSH session.
 * @returns {string|undefined} the absolute workdir, or the session directory.
 * @throws {BashArgumentError} when a relative path has no absolute session workspace to anchor at,
 *   names a drive other than the session's, or is a drive-less POSIX absolute path on Windows.
 */
export function sessionWorkdir(args: { workdir?: unknown } | null | undefined, session: { header?: { cwd?: string } } | undefined) {
  const raw = args?.workdir
  const explicit = typeof raw === 'string' && raw.trim() === '' ? undefined : raw
  const cwd = session?.header?.cwd
  if (explicit === undefined || explicit === null) return cwd
  if (typeof explicit !== 'string') return explicit
  const win = windowsFlavoured(cwd)
  const p = win ? path.win32 : path.posix
  let candidate = explicit
  // A `/`-rooted path's `parse().root` is `'/'`, not `'\\'`, so the
  // `driveRooted` escape below lets `/d/…` through untouched and Node's `fs`
  // later reads it against the helper process's current drive (#318).
  // `//server/share` keeps its existing forward-slash UNC passthrough. The
  // flavour comes from the session workspace's own spelling: a POSIX-spelled
  // workspace on a Windows host keeps POSIX rules by design — pinned by the
  // POSIX-session test, not guessed at from `process.platform`.
  if (win && candidate.startsWith('/') && !candidate.startsWith('//')) {
    const driveForm = /^\/([A-Za-z])(?:\/(.*))?$/.exec(candidate)
    if (driveForm === null) {
      throw new BashArgumentError('invalid workdir: '
        + `${JSON.stringify(candidate)} starts with "/" but carries no usable drive letter; `
        + 'Windows would read it against the host process\'s current drive. '
        + 'Write it as "D:/path" or "/d/path", or cd to it inside the command.', 'workdir')
    }
    candidate = `${driveForm[1].toUpperCase()}:\\${(driveForm[2] ?? '').replaceAll('/', '\\')}`
  }
  // On Windows, `\child` is rooted but still needs the session's drive.
  const driveRooted = win && path.win32.parse(candidate).root === '\\'
  if (p.isAbsolute(candidate) && !driveRooted) return candidate
  if (typeof cwd !== 'string' || !p.isAbsolute(cwd) || (win && path.win32.parse(cwd).root === '\\')) {
    throw new BashArgumentError('invalid workdir: resolving the relative path '
      + `${JSON.stringify(candidate)} needs an absolute session workspace, but the session reported `
      + `${JSON.stringify(cwd ?? null)}; pass an absolute workdir instead.`, 'workdir')
  }
  const drive = win ? /^([A-Za-z]):/.exec(candidate) : null
  if (drive !== null) {
    const sessionDrive = /^([A-Za-z]):/.exec(cwd)
    if (sessionDrive === null || sessionDrive[1].toLowerCase() !== drive[1].toLowerCase()) {
      throw new BashArgumentError('invalid workdir: the drive-relative path '
        + `${JSON.stringify(candidate)} names drive ${drive[1].toUpperCase()}:, but the session workspace is on `
        + `${sessionDrive === null ? 'no drive' : `${sessionDrive[1].toUpperCase()}:`}; `
        + 'write it as an absolute path instead of relying on another drive\'s current directory.', 'workdir')
    }
    // The drive matches: resolve against the session workspace, never `C:`'s own cwd.
    return p.resolve(cwd, candidate.slice(2))
  }
  return p.resolve(cwd, candidate)
}

/**
 * The canonical value one refusing bash layer settles on.
 *
 * It is a complete `BASH_OUTPUT_SCHEMA` value rather than a bare `{ error }`.
 * The host validates every returned value against the schema this tool registers
 * (`ToolRuntime.createSuccessResult` → `validateJsonSchemaValue`) and throws
 * `ToolOutputError` — "returned invalid output" — for a value missing
 * `timedOut`/`timeoutMs`/`stdout`/`stderr`, which is exactly how a real failure's
 * cause was lost (#235).
 * @param {unknown} error - the failure the executor raised.
 * @returns {object} the settled value, still to be stamped with `status`.
 */
export function bashRefusalValue(error: unknown): ShellResult {
  return {
    error: errorMessage(error),
    timedOut: false,
    timeoutMs: DEFAULT_BASH_TIMEOUT_MS,
    stdout: { text: '', truncated: false },
    stderr: { text: '', truncated: false },
  }
}

interface Entry {
  agent: Agent; ctx?: Context; fiber?: Fiber; dispose?: () => void; definition?: HostShellDefinition
  published?: boolean; generation?: number
  /** True while the refusal queue owns an attempt that has not settled (#842). */
  pending?: boolean
  /** Generation of the last failed attempt; one report per generation (#579). */
  failed?: number
}

// Preset consumers share an Agent's own registry layer. A newly eligible
// consumer can run before the previous consumer's deferred cleanup (#489).
// Track only this module's exact registrations, never foreign Bash providers.
const bashOwners = new WeakMap<Agent, { entry: Entry; allowed(): boolean; clear(): void }>()

/** A row's per-Agent permission to publish its bash layer. */
export interface BashGate {
  /** Whether the row owns this Agent's mode. */
  allows(agent: Agent): boolean
  /** Subscribe to gate changes; the callback runs a full reconcile. */
  watch?(notify: () => void): () => void
}

export function mountSessionBash(ctx: Context, config: Pick<ResolvedConfig, 'publishBashTool'>, shells: { bash: ShellResolution }, gate: BashGate = { allows: () => true }) {
  if (!config.publishBashTool) return
  const bash = shells.bash
  if (!bash.available) {
    ctx.logger?.warn?.(`dsh-ops: bash unavailable: ${bash.detail}`)
    return
  }
  const entries = new Map<Agent, Entry>()
  let ready = false
  let stopped = false
  let generation = 0
  let scheduled: NodeJS.Immediate | undefined
  let pending: Promise<void> | undefined
  let settle: (() => void) | undefined
  const retiring = new Set<Promise<void>>()
  let refreshPending = false
  let pendingScope: { full: boolean; agents: Set<Agent> } | undefined
  // Bound once by the jobs injection below; the host's registry is a tracked service, so every
  // `ctx.get('jobs')` hands out a fresh traceable proxy and cannot be compared by identity.
  let jobs: ShellJobs | undefined
  const allowed = (agent: Agent) => {
    if (!ready || stopped || !agent?.session) return false
    if (!gate.allows(agent)) return false
    try {
      const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
      return policy !== undefined && MODES.includes(policy.mode) && (policy.mode === 'danger-full-access' || !!ctx.get('sandbox')?.confine)
    }
    catch { return false }
  }
  const clear = (entry: Entry) => {
    // Keep cleanup isolated: one failed layer must not strand other sessions.
    try {
      withToolChange([entry.agent], () => entry.dispose?.())
    } catch (error) {
      ctx.logger?.warn?.(`dsh-ops: bash tool teardown failed; continuing with the remaining sessions: ${errorMessage(error)}`)
    } finally {
      if (bashOwners.get(entry.agent)?.entry === entry) bashOwners.delete(entry.agent)
      entry.dispose = undefined
      entry.published = undefined
      entry.generation = undefined
      // A cancelled attempt's settle callback no longer speaks for this entry.
      entry.pending = false
    }
  }
  const register = (entry: Entry, owner: Context, definition: HostShellDefinition) =>
    publicationRegistration(owner, () => withToolChange([entry.agent], () => {
      if (stopped || entries.get(entry.agent) !== entry || entry.ctx !== owner) throw new Error('Bash owner retired')
      const tools = getTools(owner)
      if (typeof tools?.register !== 'function') throw new Error('Scoped tools.register unavailable')
      return tools.register(definition)
    }))
  /** Whether the host refused this very tool name in this very registry layer. */
  const nameConflict = (error: unknown): boolean => /is already registered/i.test(errorMessage(error))

  /**
   * Publish one bash layer for an entry.
   *
   * An owned layer that is still allowed stays authoritative when two of this
   * plugin's rows briefly both serve one agent (a mode or preset transition
   * overlaps): re-registering the same name in the same layer can only fail
   * (#842), so the later row stands by until the owner withdraws or unloads.
   * @param entry - the per-agent entry the layer belongs to.
   * @param definition - the definition to register.
   * @param attemptGeneration - the reconcile generation this attempt belongs to.
   */
  const publish = (entry: Entry, definition: HostShellDefinition, attemptGeneration: number) => {
    if (!entry.ctx) return
    const previous = bashOwners.get(entry.agent)
    if (previous && previous.entry !== entry && previous.allowed()) return
    if (previous && previous.entry !== entry) previous.clear()
    let dispose: () => void
    try {
      dispose = register(entry, entry.ctx, definition)
    } catch (error) {
      reportRejected(entry, attemptGeneration, definition, error)
      return
    }
    entry.dispose = dispose
    bashOwners.set(entry.agent, { entry, allowed: () => allowed(entry.agent), clear: () => clear(entry) })
    admit(entry, dispose, definition, attemptGeneration)
  }

  /** Only the current attempt can publish this entry or latch a failure for its generation. */
  const admit = (entry: Entry, dispose: () => void, definition: HostShellDefinition, attemptGeneration: number) => {
    const live = () => {
      if (entry.dispose !== dispose) return
      entry.pending = false
      entry.definition = definition
      entry.published = true
      entry.generation = attemptGeneration
      entry.failed = undefined
    }
    const reject = (error: unknown) => {
      if (entry.dispose !== dispose) return
      const failed = publicationLeaseState(dispose) === 'failed'
      clear(entry)
      if (failed) reportRejected(entry, attemptGeneration, definition, error)
      else ctx.logger?.warn?.(`dsh-ops: bash publication cancelled for agent ${entry.agent.id}: ${errorMessage(error)}`)
    }
    const state = publicationLeaseState(dispose)
    if (state === 'settled') { live(); return }
    if (state === 'pending') {
      entry.pending = true
      void publicationReady(dispose).then(live, reject)
      return
    }
    reject(publicationLeaseError(dispose))
  }

  /**
   * Report one failed registration, then restore the definition that last
   * worked once — but never the identical name the layer just refused.
   *
   * The attempt is latched to its generation: later passes at the same
   * generation skip the entry instead of storming the registry (#579); a turn
   * boundary or an authority change clears the latch before any retry.
   * @param entry - the entry whose attempt failed.
   * @param attemptGeneration - the reconcile generation of the attempt.
   * @param attempted - the definition the host refused.
   * @param error - the host failure.
   */
  const reportRejected = (entry: Entry, attemptGeneration: number, attempted: HostShellDefinition, error: unknown) => {
    entry.failed = attemptGeneration
    ctx.logger?.warn?.(`dsh-ops: bash publication failed: ${errorMessage(error)}`)
    // Re-registering keeps the session on the definition that last worked
    // (#30) — unless the registry refused this very name in this layer: the
    // identical retry used to pair a second failure with the first (#842).
    if (entry.definition === undefined || entry.definition === attempted || nameConflict(error)) return
    let restore: () => void
    try {
      if (!entry.ctx) return
      restore = register(entry, entry.ctx, entry.definition)
    } catch (restoreError) {
      ctx.logger?.warn?.(`dsh-ops: bash restoration failed: ${errorMessage(restoreError)}`)
      return
    }
    entry.dispose = restore
    admit(entry, restore, entry.definition!, attemptGeneration)
  }
  // `only` narrows the pass to the entries a caller actually changed. A newly
  // attached Agent is such a case: creation must not pay for every live session.
  // Global authority, gate and preset changes keep calling the full pass.
  const reconcile = (refreshDefinitions = false, only?: ReadonlySet<Agent>) => {
    if (refreshDefinitions) ++generation
    // Resolve live authority cheaply, but never withdraw an unrelated, unchanged layer.
    // Publish ancestors before adding masks, so a newly available parent is also hidden
    // from already tracked restricted children. Existing masks remain authoritative.
    const targets = only ? [...only].flatMap(agent => { const entry = entries.get(agent); return entry ? [[agent, entry] as const] : [] }) : [...entries]
    const permitted = new Map(targets.map(([agent]) => [agent, allowed(agent)]))
    for (const [agent, entry] of targets) {
      if (!entry.ctx) continue
      const publishable = permitted.get(agent) === true
      if (!publishable) {
        entry.failed = undefined
        if (entry.dispose && !entry.pending && publicationLeaseState(entry.dispose) === 'pending') continue
      }
      // The refusal queue owns a pending attempt, and a failure this generation
      // already reported itself; only a real change retries (#579).
      if (publishable && (entry.pending || entry.failed === generation)) continue
      if (entry.dispose && entry.published === publishable && (!publishable || entry.generation === generation)) continue
      clear(entry)
      if (!publishable) continue
      const base = bashToolDefinition({ file: bash.file, source: bash.source, subprocess: ctx.get('subprocess') })
      const definition = hostBashDefinition(ctx, base,
        (args, exec, standing, policy, dshEnv, options) => startSessionBash({ ctx, bash, active: () => entry.published === true && entry.definition === definition
          && exec.agent !== undefined && entries.has(exec.agent) && allowed(exec.agent) },
          args, exec, standing, policy, dshEnv, options), async (args, session, exec) => {
            const basis = await resolveSessionDirectory(ctx, exec.agent, exec.signal)
            return { workdir: sessionWorkdir(args, { header: { cwd: basis.cwd } }), basis }
          }, jobs)
      publish(entry, definition, generation)
    }
    for (const [agent, entry] of targets) {
      if (!entry.ctx || permitted.get(agent) || stopped || entry.dispose) continue
      const tools = ctx.get('tools')
      // `ops_bash` lands in the Agent's own layer, and `restrict()` masks inherited global
      // names only, so masking it can never succeed: the attempt was retried and reported
      // on every pass instead of being left as the boundary it is (#652). An inherited
      // Bash a host does expose in `restrictable` / `restrictableNames` keeps the mask below.
      if (!toolRestrictableNames(tools, agent)?.has?.(BASH_TOOL)) continue
      if (toolLookup(tools, BASH_TOOL, agent)) {
        const owner = entry.ctx
        try {
          const dispose = publicationRegistration(owner, () => withToolChange([agent], () => {
            if (stopped || entries.get(agent) !== entry || entry.ctx !== owner) throw new Error('Bash owner retired')
            const scoped = getTools(owner)
            if (typeof scoped?.restrict !== 'function') throw new Error('Scoped tools.restrict unavailable')
            return scoped.restrict({ deny: [BASH_TOOL] })
          }))
          entry.dispose = dispose
          void publicationReady(dispose).then(() => {
            if (entry.dispose === dispose) entry.published = false
          }, error => {
            if (entry.dispose !== dispose) return
            clear(entry)
            ctx.logger?.warn?.(`dsh-ops: inherited bash restriction failed: ${errorMessage(error)}`)
          })
        }
        catch (error) { ctx.logger?.warn?.(`dsh-ops: inherited bash restriction failed: ${errorMessage(error)}`) }
      }
    }
  }
  // Session events are delivered while the host is publishing an append. Both
  // register and dispose may append their own events, so leave that window first.
  // Coalesce a burst and read current authority when the pass actually runs.
  // `only` narrows the next pass to those entries. A full pass (no `only`, a
  // definition refresh, or an authority change) supersedes any narrowing.
  const scheduleReconcile = (refreshDefinitions = false, only?: Agent) => {
    if (stopped) return Promise.resolve()
    refreshPending ||= refreshDefinitions
    const narrowed = only !== undefined && !refreshDefinitions ? only : undefined
    if (scheduled) {
      if (pendingScope) {
        if (narrowed === undefined) pendingScope.full = true
        else pendingScope.agents.add(narrowed)
      }
      return pending!
    }
    pendingScope = narrowed === undefined ? { full: true, agents: new Set() } : { full: false, agents: new Set([narrowed]) }
    pending = new Promise(resolve => { settle = resolve })
    scheduled = setImmediate(() => {
      scheduled = undefined
      const pass = pending, done = settle; settle = undefined
      const refresh = refreshPending; refreshPending = false
      // A full pass requested while this one was queued supersedes the narrowing.
      const scope = pendingScope; pendingScope = undefined
      try { if (!stopped) reconcile(refresh, scope?.full || refresh ? undefined : scope?.agents) }
      finally { if (pending === pass) pending = undefined; done?.() }
    })
    return pending
  }
  const attach = (agent: Agent) => {
    if (stopped || !agent?.ctx || entries.has(agent)) return
    const entry: Entry = { agent, ctx: undefined, fiber: undefined, dispose: undefined, definition: undefined }
    entries.set(agent, entry)
    entry.fiber = agent.ctx.plugin(child => {
      child.inject(['tools'], toolsCtx => {
        // Cordis withdraws the previous injection's layer even when the preset and policy stay the same.
        if (entry.ctx) clear(entry)
        entry.failed = undefined
        entry.ctx = toolsCtx
        scheduleReconcile(false, agent)
      })
    })
    return entry
  }
  const detach = (agent: Agent) => {
    const entry = entries.get(agent)
    if (!entry) return
    entries.delete(agent)
    // Removal revokes retained callbacks immediately. Dispose can emit a tool
    // change too, including when another observer disposes during an append.
    const retired = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
      clear(entry)
      await entry.fiber?.dispose()
    })
    retiring.add(retired)
    void retired.finally(() => { retiring.delete(retired) }).catch(() => {})
    scheduleReconcile()
    return retired
  }
  ctx.effect(() => async () => {
    stopped = true
    if (scheduled) clearImmediate(scheduled)
    scheduled = undefined
    settle?.(); settle = undefined; pending = undefined
    // allSettled: one failing detach must not leave the remaining sessions' bash layers published.
    await Promise.allSettled([...entries.keys()].map(detach))
    await Promise.allSettled(retiring)
  }, 'dsh-ops: session bash layers')
  ctx.on('agent/created', async ({ agent }) => {
    const entry = attach(agent)
    if (!entry) return
    await entry.fiber
    await scheduleReconcile(false, agent)
  })
  ctx.on('agent/disposed', ({ agent }) => detach(agent))

  ctx.on('session/event', (_session, event) => {
    const type = (event as { type: string }).type
    // A sandbox-mode change only re-resolves authority; republishing every sibling
    // definition would break the stable-definition contract. A preset selection can
    // change which Agent this row serves, so it must rebuild definitions.
    if (type === 'sandbox/mode') scheduleReconcile()
    else if (type === 'agent-preset/selected') scheduleReconcile(true)
    // A turn boundary re-asserts authority: an interrupted turn can leave state
    // no other event has reconciled, and the first request of the new turn must
    // not run on it (#873). Whatever blocked the previous attempt may also be
    // gone by now, so the per-generation failure latch resets with it.
    else if (type === 'turn/start') {
      for (const entry of entries.values()) entry.failed = undefined
      scheduleReconcile()
    }
  })
  if (gate.watch) ctx.effect(() => gate.watch!(() => { void scheduleReconcile(true) }), 'dsh-ops: bash mode observer')
  ctx.inject(['sandbox'], () => { scheduleReconcile() })
  ctx.inject(['jobs'], jobsCtx => {
    jobs = jobsCtx.get('jobs') as ShellJobs | undefined
    scheduleReconcile(true)
    jobsCtx.effect(() => () => { jobs = undefined; scheduleReconcile(true) })
  })
  ctx.inject(['sandboxPolicy', 'subprocess'], authorityCtx => {
    ready = true
    scheduleReconcile(true)
    authorityCtx.effect(() => () => { ready = false; scheduleReconcile() }, 'dsh-ops: bash authority and executor')
  })
  for (const agent of ctx.get('agents')?.list?.() ?? []) attach(agent)
}
