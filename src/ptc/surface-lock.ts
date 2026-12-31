/**
 * Agent-scope surface lock.
 *
 * The compact preset exposes its OPS baseline, skills, delegation and model-discovery tools,
 * restored official capability tools, core tools and selected host tools. Replaced official
 * file tools stay hidden by the two exclusion rules below.
 *
 * Two properties matter for correctness:
 * - Only *inherited* names are restrictable. Tools registered in the agent's own
 *   layer (the PTC transport `run_code`) are exempt, and `restrict` refuses to
 *   name `run_code` at all, so the transport can never be locked out by mistake.
 * - A failed restriction must never take the row down: the lock degrades to "no
 *   lock" with one warning instead of throwing into apply.
 *
 * @module dsh-ops/ptc/surface-lock
 */
import type { Agent } from '../host/types.js'
import { toolNameView } from '../host/tool-registry.js'
import { TOOL_PREFIX } from '../policy.js'
import { withToolChange } from '../publication/changes.js'

/** The restriction surface this module needs; narrowed because the host ships no types for it. */
interface RestrictionRuntime {
  restrict(filter: { deny?: readonly string[] }, scope?: unknown): () => void
}

export function hostToolKnown(tools: unknown, agent: Agent, name: string): boolean {
  try { return toolNameView(tools, agent)?.known?.has(name) === true }
  catch { return false }
}

/** Live lock for one agent scope. */
export interface SurfaceLock {
  /** Re-read the registry and the keep list; installs, replaces or lifts the filter. */
  refresh(): void
  /**
   * Announce a host-side registry change. Re-probes host visibility with OPS's
   * own restriction briefly lifted so a host restriction or conditional gate
   * cannot be mistaken for OPS's surface lock.
   */
  hostChanged(): void
  /** Lift the filter and stop tracking. */
  dispose(): void
}

/** One warning sink; the caller owns the logger and the message prefix. */
export type LockWarn = (message: string) => void

/** One informational sink, called once per installed filter with the names it hid. */
export type LockReport = (hidden: readonly string[]) => void

/** The host's reserved PTC presentation transport; `restrict` refuses to name it. */
const RESERVED = 'run_code'
const OFFICIAL_FILES = new Set(['read', 'grep', 'glob', 'write', 'edit', 'apply_patch'])

/**
 * Keep the compact preset's delegation, model-discovery and skill tools visible.
 *
 * These are the host tools the compact preset deliberately retains (#1139). They
 * belong to the preset, not to the profile, so they must survive a lockdown that
 * only targets profile-level plugins. The list is explicit rather than derived:
 * the host exposes no mapping from preset rows to tool names, and guessing one is
 * how #1139 happened. `subagent-control` is a plugin row, not a tool name; the
 * real tools are listed individually. `interrupt_agent` stays absent because the
 * upstream preset disables it with `interrupt: false`.
 */
export const LOCK_ALWAYS_VISIBLE: readonly string[] = Object.freeze([
  'subagent', 'subagent_fork', 'list_agents', 'send_message', 'wait_agent', 'list_subagent_models', 'skill',
])

/**
 * Official host tools mounted by the capability rows `ops-ptc` keeps because the
 * OPS surface has no replacement: jobs, schedule, web, document and plugin
 * manager, plus the host `read_image` binding from `tool-fs`. They belong to the
 * compact preset and survive the strict directory lock without catalog entries.
 */
export const LOCK_RESTORED_OFFICIAL_TOOLS: readonly string[] = Object.freeze([
  'job_output', 'job_list', 'job_kill',
  'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit',
  'web_search', 'web_fetch',
  'document_convert', 'document_recalculate', 'document_render',
  'plugin_manager', 'read_image',
])

/**
 * Official host tools mounted by the upstream core rows the compact preset keeps
 * (#1209, #1263): goal, todo, present, plan mode and user questions. The OPS JSON directory has no
 * replacement for them, so the lock must not hide them after those rows mount.
 */
export const LOCK_CORE_OFFICIAL_TOOLS: readonly string[] = Object.freeze([
  'create_goal', 'get_goal', 'update_goal', 'todo_write', 'present', 'exit_plan_mode', 'ask_user_question',
])

/**
 * Mount a surface lock on one agent scope.
 *
 * `keep` is re-read on every refresh, so a selection that commits at a step boundary
 * reveals its tool on the next step and a withdrawn selection hides it again.
 *
 * @param agent - the agent whose scope is restricted.
 * @param keep - derive retained names from the inherited names before updating the mask.
 * @param warn - receives a one-line reason when the lock cannot be installed.
 * @param report - receives the hidden names once per installed or replaced filter.
 * @returns the live lock; disposing it lifts the restriction.
 */
export function mountSurfaceLock(agent: Agent, keep: (inherited: ReadonlySet<string>, probe: boolean) => Iterable<string>, warn: LockWarn, report?: LockReport, directory: () => boolean = () => true): SurfaceLock {
  let lift: (() => void) | undefined
  let installed: string | undefined
  let disposed = false
  let hostPending = false
  let internal = 0
  let lastNotice: string | undefined
  const notice = (reason: string): void => {
    if (lastNotice !== reason) warn(`dsh-ops: PTC surface lock ${reason}`)
    lastNotice = reason
  }
  const release = (): boolean => {
    try { if (lift) withToolChange([agent], lift) }
    catch { notice('cleanup failed, previous restriction may remain active'); return false }
    lift = undefined
    installed = undefined
    return true
  }
  // `tools.restrict()` and the disposer it returns both announce a registry change
  // synchronously, so a listener that refreshes on that event re-enters this function
  // before `lift` and `installed` are updated. Without a guard that is unbounded
  // recursion: each pass disposes and attempts the same restriction again. A change
  // raised by our own install is not news, but one raised while we were deriving is,
  // so a suppressed call sets `again` and the loop re-derives once.
  let applying = false
  let again = false
  const apply = (): void => {
    if (disposed || agent.ctx === undefined) return
    if (applying) { again = true; return }
    applying = true
    try {
      do { again = false; derive() } while (again && !disposed)
      // A listener may dispose the lock from inside `restrict()`. The filter installed
      // by that very call would otherwise outlive the lock and stay on the surface.
      if (disposed && lift !== undefined) release()
    } finally { applying = false }
  }
  const hostChanged = (): void => {
    if (disposed || agent.ctx === undefined || internal > 0) return
    if (applying) { hostPending = true; again = true; return }
    hostPending = true
    apply()
  }
  const derive = (): void => {
    if (disposed || agent.ctx === undefined) return
    // `agent.ctx` does not declare the `tools` injection, and reading `ctx.tools`
    // there throws; `ctx.get` resolves the service while the proxy still binds the
    // caller's scope, which is what makes the restriction land on the agent layer.
    const tools = agent.ctx.get?.('tools') as unknown as RestrictionRuntime | undefined
    if (typeof tools?.restrict !== 'function') return notice('unavailable (missing tools.restrict)')
    let restrictable: ReadonlySet<string> | undefined
    try { restrictable = toolNameView(tools, agent)?.restrictable }
    catch { return notice('unavailable (registry name lookup failed)') }
    if (!restrictable) return notice('unavailable (missing tools.names)')
    // A host change must be observed without OPS's own deny filter in the way:
    // only then does the registry's scoped view distinguish a tool the host
    // revoked from one this lock is merely hiding. Release our filter for the
    // probe only when announced as a host change.
    const recheck = hostPending
    hostPending = false
    if (recheck && lift !== undefined) {
      internal++
      let released: boolean
      try { released = release() } finally { internal-- }
      if (!released || disposed) return
    }
    const probe = lift === undefined
    const visible = new Set<string>([
      ...LOCK_ALWAYS_VISIBLE, ...LOCK_CORE_OFFICIAL_TOOLS, ...LOCK_RESTORED_OFFICIAL_TOOLS, ...keep(restrictable, probe),
    ])
    visible.delete(RESERVED)
    const catalogOnly = directory()
    const deny = [...restrictable]
      .filter(name => catalogOnly || OFFICIAL_FILES.has(name))
      .filter(name => name !== RESERVED && !name.startsWith(TOOL_PREFIX) && !visible.has(name))
      .sort()
    const signature = deny.join('\u0000')
    if (installed === signature) { lastNotice = undefined; return }
    internal++
    let released: boolean
    try { released = release() } finally { internal-- }
    if (!released || disposed) return
    if (deny.length === 0) return notice('idle (no inherited tools to hide)')
    lastNotice = undefined
    try {
      internal++
      try { lift = withToolChange([agent], () => tools.restrict({ deny })) } finally { internal-- }
      installed = signature
      report?.(deny)
    } catch (error) {
      warn('dsh-ops: PTC surface lock was not installed (' + (error instanceof Error ? error.message : String(error)) + '); every profile tool stays visible')
    }
  }
  apply()
  return {
    refresh: apply,
    hostChanged,
    dispose(): void {
      disposed = true
      if (!applying) release()
    },
  }
}
