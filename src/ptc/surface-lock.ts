/**
 * Agent-scope surface lock.
 *
 * The compact directory preset publishes `run_code` plus two directory APIs and
 * expects every other tool to be *selected* before the model sees it. That only
 * holds if the profile's own plugins cannot leak their tools into the SDK: a
 * profile with web/search/office plugins otherwise ships every schema to the model
 * on every step, which is exactly the cost the directory exists to remove.
 *
 * The lock therefore takes a keep list, not a deny list: every restrictable name is
 * hidden unless it is one the row may show. Five kinds survive — the APIs this
 * package published (any `ops_` name), the host tools the compact preset keeps for
 * itself (`LOCK_ALWAYS_VISIBLE`), the official file tools the preset does not
 * replace (`LOCK_OFFICIAL_TOOLS`), the official tools mounted by the restored
 * upstream core rows (`LOCK_CORE_OFFICIAL_TOOLS`, #1209), and the host targets a
 * selection has mounted. Everything else is another plugin's tool, and hiding it
 * is the point: the model reads one directory line and selects what it needs. A
 * third-party plugin therefore has no surface at all until a catalog entry
 * describes its tool, which is deliberate.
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
import type { Agent } from '../adapter/dsh/types.js'
import { toolNameView } from '../adapter/dsh/tools-compat.js'
import { TOOL_PREFIX } from '../policy.js'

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
  /** Lift the filter and stop tracking. */
  dispose(): void
}

/** One warning sink; the caller owns the logger and the message prefix. */
export type LockWarn = (message: string) => void

/** One informational sink, called once per installed filter with the names it hid. */
export type LockReport = (hidden: readonly string[]) => void

/** The host's reserved PTC presentation transport; `restrict` refuses to name it. */
const RESERVED = 'run_code'

/**
 * Keep the compact preset's delegation tools visible.
 *
 * These are the host tools the compact preset deliberately retains (#1139). They
 * belong to the preset, not to the profile, so they must survive a lockdown that
 * only targets profile-level plugins. The list is explicit rather than derived:
 * the host exposes no mapping from preset rows to tool names, and guessing one is
 * how #1139 happened.
 */
export const LOCK_ALWAYS_VISIBLE: readonly string[] = ['subagent', 'subagent_fork', 'subagent-control']

/**
 * The official host tools the compact preset does not replace.
 *
 * `ops-ptc` mounts no replacement controller, so these keep their native
 * definitions while the row is active: the whole point of typed discovery is that
 * the *package's* interfaces do not ship until selected, not that the host's own
 * file tools disappear. The list is explicit for the same reason as
 * `LOCK_ALWAYS_VISIBLE`: the host exposes no "is this an official row" predicate, and
 * a wrong guess here removes the model's ability to touch a file at all.
 */
export const LOCK_OFFICIAL_TOOLS: readonly string[] = Object.freeze(['edit', 'glob', 'grep', 'read', 'read_image', 'write'])

/**
 * Official host tools mounted by the upstream core rows the compact preset keeps
 * (#1209): goal, todo, present, and plan mode. The OPS JSON directory has no
 * replacement for them, so the lock must not hide them after those rows mount.
 */
export const LOCK_CORE_OFFICIAL_TOOLS: readonly string[] = Object.freeze([
  'create_goal', 'get_goal', 'update_goal', 'todo_write', 'present', 'exit_plan_mode',
])

/**
 * Mount a surface lock on one agent scope.
 *
 * `keep` is re-read on every refresh, so a selection that commits at a step boundary
 * reveals its tool on the next step and a withdrawn selection hides it again.
 *
 * @param agent - the agent whose scope is restricted.
 * @param keep - names that must stay visible, re-read on every refresh.
 * @param warn - receives a one-line reason when the lock cannot be installed.
 * @param report - receives the hidden names once per installed or replaced filter.
 * @returns the live lock; disposing it lifts the restriction.
 */
export function mountSurfaceLock(agent: Agent, keep: () => Iterable<string>, warn: LockWarn, report?: LockReport): SurfaceLock {
  let lift: (() => void) | undefined
  let installed: string | undefined
  let disposed = false
  let lastNotice: string | undefined
  const notice = (reason: string): void => {
    if (lastNotice !== reason) warn(`dsh-ops: PTC surface lock ${reason}`)
    lastNotice = reason
  }
  const release = (): boolean => {
    try { lift?.() }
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
    if (!restrictable) return notice('unavailable (missing tools.view and tools.names)')
    const visible = new Set<string>([...LOCK_ALWAYS_VISIBLE, ...LOCK_OFFICIAL_TOOLS, ...LOCK_CORE_OFFICIAL_TOOLS, ...keep()])
    visible.delete(RESERVED)
    const deny = [...restrictable]
      .filter(name => name !== RESERVED && !name.startsWith(TOOL_PREFIX) && !visible.has(name))
      .sort()
    const signature = deny.join('\u0000')
    if (installed === signature) { lastNotice = undefined; return }
    if (!release() || disposed) return
    if (deny.length === 0) return notice('idle (no inherited tools to hide)')
    lastNotice = undefined
    try {
      lift = tools.restrict({ deny })
      installed = signature
      report?.(deny)
    } catch (error) {
      warn('dsh-ops: PTC surface lock was not installed (' + (error instanceof Error ? error.message : String(error)) + '); every profile tool stays visible')
    }
  }
  apply()
  return {
    refresh: apply,
    dispose(): void {
      disposed = true
      if (!applying) release()
    },
  }
}
