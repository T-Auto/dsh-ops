/** Per-tool replacement through the host's scoped restriction and guard APIs.
 * Only explicit reviewed selections are masked. Missing selected counterparts
 * block the affected scope and restore its official tools until readiness returns.
 */
import type { Context, ToolGuard } from './host/types.js'
import type { OfficialReplacement } from './official-tool-catalog.js'
import { nativeProviders } from './publication/providers.js'
import { isPresentationProbe } from './publication/presentation.js'
import { resolveHidingConfig } from './config.js'
export { resolveHidingConfig } from './config.js'
import { OFFICIAL_REPLACEMENTS } from './official-tool-catalog.js'
import { surfaceOf, visibleNames } from './publication/surface.js'
import { safeDispose } from './teardown.js'
import { retired as retiredLegacyRow } from './settings/legacy-rows.js'
import { publicationLeaseError, publicationLeaseState, publicationRegistration } from './publication/reentry.js'
import { ownsPublication } from './publication/registrar.js'
import { executionToolStep, getTools, toolDefinitions, toolExecutable, toolLookup, type ToolStepOrSet } from './host/tool-registry.js'
import { configObject, editable, settingsConfig } from './settings/schema.js'

interface Entry { context: Context; lifts: (() => void)[]; cleanupError?: string; error?: string; reported?: string
  /** Set only when this scope's restrictions were registered and verified this pass. */
  masked?: boolean
  /** Last fail-open reason warned about, so a retrying pass does not storm the log. */
  warned?: string
  /** Set from the assembled surface: this scope presents one program entry, so its
   * selected official names are not native duplicates and must stay dispatchable. */
  collapsed?: boolean }
interface Plan { deny: string[]; failure?: string }
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

export const name = 'dsh-ops-hide-official'
export const Config = settingsConfig(value => resolveHidingConfig(configObject(value)), {
  replaceTools: editable('array', 'Official read/search tools explicitly selected for replacement.', { type: 'string' }),
})
/** The host's reserved PTC transport: the only tool a collapsed scope may call. */
const RUN_CODE = 'run_code'
/** Cordis FiberState.ACTIVE: the fiber can register effects again after a restart. */
const ACTIVE: Context['fiber']['state'] = 2
const blocked = (detail: string): string => `READINESS_BLOCKED (EXECUTOR_UNAVAILABLE): dsh-ops hide-official cannot verify selected replacements: ${detail}. Restore the selected OPS tools, remove the selection from replaceTools, or disable the dsh-ops-hide-official row.`

export function apply(root: Context, raw?: unknown): void {
  if (retiredLegacyRow(root, 'hide-official')) return
  const { replaceTools }: { replaceTools: OfficialReplacement[] } = resolveHidingConfig(raw)
  // Empty and legacy-only rows install no hooks and cannot block a session.
  if (!replaceTools.length) return
  const selected = new Set<string>(replaceTools)
  const hideable = (tool: string): boolean => selected.has(tool)
  root.inject(['tools', 'systemPrompt'], ctx => {
    const entries = new Map<object, Entry>()
    let stopped = false, mutating = false
    let lastSurface: string | undefined
    // Read the service through the adapter's dual-version surface: the concrete
    // 0.3 host type no longer declares `executable`, so probing it on the raw
    // host object is a compile error on the newer pinned types.
    const tools = getTools(ctx)!
    const requiredApis = ['get', 'getAll', 'register', 'restrict', 'guard'] as const
    const apiError = requiredApis.filter(api => typeof (tools as unknown as Record<string, unknown>)[api] !== 'function')
    const fail = (message: string): void => ctx.logger?.error?.(message)
    const clear = (entry: Entry): boolean => {
      const pending = entry.lifts.splice(0)
      const failed = []
      for (const lift of pending) {
        if (!safeDispose(lift, error => fail(`dsh-ops: restriction cleanup failed: ${message(error)}`), 'official-tool restriction')) failed.push(lift)
      }
      entry.lifts.push(...failed)
      entry.cleanupError = failed.length > 0 ? 'host restriction cleanup failed; retrying before proceeding' : undefined
      return failed.length === 0
    }
    // Readiness examines the unmasked scope. It never accepts ops_<same-name>
    // as an equivalence claim, nor uses run_code as a native replacement.
    const readiness = (agent: object, stepOrSet?: ToolStepOrSet): boolean[] => {
      const owned = new Set(nativeProviders(ctx, agent).map(provider => provider.definition))
      return replaceTools.map(tool => {
        const counterpart = OFFICIAL_REPLACEMENTS[tool]
        const visible = stepOrSet ? toolExecutable(tools, counterpart, agent, stepOrSet)
          : toolLookup(tools, counterpart, agent)
        return visible !== undefined && (owned.has(visible) || ownsPublication(ctx, visible))
      })
    }
    const maskable = (agent: object): Set<string> => {
      // Read through the adapter: a host without the executable reader fails the
      // plan closed (no selected mask) instead of probing a missing member here.
      const owned = new Set(nativeProviders(ctx, agent).map(provider => provider.definition))
      return new Set(replaceTools.filter(tool => {
        const counterpart = toolExecutable(tools, OFFICIAL_REPLACEMENTS[tool], agent)
        return counterpart !== undefined && owned.has(counterpart)
      }))
    }
    const prepare = (agent: object, entry: Entry): Plan => {
      // No capability guard here: `visibleNames` already answers for a registry with no
      // projection, and gating it on `schemas` a second time reported every selected replacement
      // as absent on a host that serves a view without one — the plan then hid nothing.
      const names = visibleNames(tools, agent)
      // A conditional counterpart cannot justify an unconditional restriction.
      // Its official schema stays visible; the captured step decides dispatch.
      // A host missing a required reader cannot verify readiness at all: report the
      // API diagnostic first so the legacy reader's absence keeps its infrastructure
      // meaning instead of surfacing as an unrelated blocked message.
      if (apiError.length) return { deny: [], failure: blocked(`missing host API: ${apiError.join(', ')}`) }
      const masks = maskable(agent)
      const hidden = names.filter(name => masks.has(name))
      const ready = readiness(agent)
      const missing = replaceTools.flatMap((tool, index) => {
        const replacement = OFFICIAL_REPLACEMENTS[tool]
        return names.includes(replacement) && ready[index]
          ? [] : [`${tool} -> ${replacement}`]
      })
      const diagnostics = [
        ...apiError.length ? [`missing host API: ${apiError.join(', ')}`] : [],
        ...entry.cleanupError ? [entry.cleanupError] : [],
        ...missing.length ? [`missing OPS surface: ${[...new Set(missing)].join(', ')}`] : [],
      ]
      const failure = diagnostics.length ? blocked(diagnostics.join('; ')) : undefined
      // A failed plan hides nothing: no partial mask over an unready scope.
      return { deny: failure ? [] : hidden, failure }
    }
    // Compare public surfaces before touching masks. Other components also
    // reconcile tools/change; emitting a fresh restriction for an unchanged
    // surface would otherwise cause a publication/withdrawal feedback loop.
    // Names alone cannot detect a foreign tool shadowing an OPS definition, so each entry is
    // paired with the identity of the definition it currently resolves to — one view read,
    // no schema projection: the guard runs before every dispatch and this waterfall twice
    // per prompt, so a key that deep-copied the catalogue would cost more than it saves.
    const snapshot = (): string => JSON.stringify([surfaceOf(tools), ...[...entries.keys()].map(agent => [surfaceOf(tools, agent), readiness(agent)])])
    const reconcile = () => {
      if (stopped || mutating) return
      // A deferred restriction emits tools/change before its returned undo can
      // be stored. Do not revoke that in-flight mask from its own notification.
      if ([...entries.values()].some(entry => entry.lifts.some(lift => publicationLeaseState(lift) === 'pending'))) return
      try { if (snapshot() === lastSurface) return } catch { /* reported by per-agent verification below */ }
      mutating = true
      // Missing counterparts are part of the snapshot. A lease or cleanup still
      // in doubt must be retried even if the registry looks identical.
      let retry = false
      try {
        // Clear all masks first: inherited restrictions must not conceal a
        // parent's missing capability while checking a child.
        for (const entry of entries.values()) if (!clear(entry)) retry = true
        const plans: [object, Entry, Plan][] = []
        for (const [agent, entry] of entries) {
          let plan: Plan
          try { plan = prepare(agent, entry) }
          catch (error) { retry = true; plan = { deny: [], failure: blocked(message(error)) } }
          plans.push([agent, entry, plan])
        }
        // Each scope owns its readiness and mask. A failed child is blocked at
        // assembly/dispatch; it does not make a healthy ancestor or root fail.
        for (const [agent, entry, plan] of plans) {
          if (plan.failure) { clear(entry); entry.masked = false; entry.warned = undefined; entry.error = plan.failure; continue }
          try {
            // One restriction per complete plan; never partially hide when a
            // single required replacement is absent.
            if (plan.deny.length) {
              const lift = publicationRegistration(entry.context, () => getTools(entry.context)!.restrict!({ deny: plan.deny }))
              entry.lifts.push(lift)
              const lease = publicationLeaseState(lift)
              // A deferred mask is verified once it settles; its own tools/change
              // re-runs this pass, so never claim the scope is masked yet.
              if (lease === 'pending') { entry.masked = false; entry.error = undefined; retry = true; continue }
              // A cancelled or failed lease never registered its restriction. Fail
              // open: keep the official tools visible and callable, and retry on a
              // later pass instead of hiding them behind an unregistered lift.
              if (lease !== 'settled') {
                entry.lifts.splice(entry.lifts.indexOf(lift), 1)
                lift()
                entry.masked = false
                entry.error = undefined
                retry = true
                const note = `dsh-ops: hide-official restriction for agent ${String((agent as { id?: unknown }).id ?? '<unknown>')} was not published: ${message(publicationLeaseError(lift))}; keeping official tools available`
                if (entry.warned !== note) { entry.warned = note; ctx.logger?.warn?.(note) }
                continue
              }
            }
            // A host missing a required reader cannot verify readiness at all: report the
      // API diagnostic first so the legacy reader's absence keeps its infrastructure
      // meaning instead of surfacing as an unrelated blocked message.
      if (apiError.length) return { deny: [], failure: blocked(`missing host API: ${apiError.join(', ')}`) }
      const masks = maskable(agent)
            const leaked = visibleNames(tools, agent).filter(name => masks.has(name))
            if (leaked.length) throw new Error(`host scoped restriction cannot hide own-scope tools: ${leaked.join(', ')}`)
            entry.masked = true
            entry.warned = undefined
            entry.error = undefined
          } catch (error) { clear(entry); entry.masked = false; entry.warned = undefined; entry.error = blocked(message(error)); retry = true }
        }
        for (const entry of entries.values()) {
          if (entry.error !== entry.reported) {
            if (entry.error) fail(entry.error)
            entry.reported = entry.error
          }
        }
        try { lastSurface = retry ? undefined : snapshot() } catch { lastSurface = undefined }
      } finally { mutating = false }
    }
    const block = (agent: object, detail: string): Error => {
      const message = blocked(detail)
      // Tool providers run before this waterfall, so keep the verified mask in
      // place for the next request's schema collection. Only this assembly
      // fails; invalidate readiness so transient provider errors are retryable.
      const entry = entries.get(agent)
      if (entry) entry.error = message
      lastSurface = undefined
      return new Error(message)
    }
    const attach = (agent: object): void => {
      if (entries.has(agent) || !('ctx' in agent) || !agent.ctx || typeof agent.ctx !== 'object') return
      entries.set(agent, { context: agent.ctx as Context, lifts: [], error: blocked('surface verification pending') })
      reconcile()
    }
    const refusal = (exec: Parameters<ToolGuard>[0]): string | undefined => {
      if (stopped) return blocked('component disposed')
      if (!exec?.agent?.ctx) return blocked('calling agent scope unavailable')
      attach(exec.agent)
      reconcile() // Authority is live, not a startup snapshot.
      const entry = entries.get(exec.agent)
      // A collapsed (run_code) scope can never prove native readiness, so its error must
      // not refuse the transport itself. The selected official names stay refused: the
      // promise is that they never execute, in any presentation.
      const transport = entry?.collapsed === true && exec.name === RUN_CODE
      if (entry?.error && !transport) return entry.error
      if (!transport && !readiness(exec.agent, executionToolStep(exec)).every(Boolean)) return blocked('selected OPS counterparts are not admitted for the captured step')
      // Denying a selected official name is only consistent once this scope's
      // restriction is registered and verified; a fail-open entry keeps it callable.
      return entry?.masked === true && hideable(exec.name)
        ? blocked(`official tool ${exec.name} is selected for replacement`) : undefined
    }
    ctx.on('tools/pre-execute', async (exec, next) => {
      const reason = refusal(exec)
      return reason ? { kind: 'deny', reason, info: { name: 'ReadinessError', code: 'READINESS_BLOCKED' } } : next()
    })
    if (typeof tools.guard === 'function') ctx.effect(() => tools.guard!(refusal), 'dsh-ops: replacement surface guard')
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      // Only this package's exact, short-lived inspection context may pass before
      // discovery publishes a selected replacement. Provider requests stay guarded.
      if (!context.scope || isPresentationProbe(context)) return next()
      attach(context.scope)
      reconcile()
      let result
      try { result = await next() }
      catch (error) { throw block(context.scope, `agent prompt assembly could not be verified: ${message(error)}`) }
      reconcile()
      // DSH 0.2.2 keeps tools provider-owned; this waterfall contains text only.
      const collapsed = result.sections.some(section => section.name === 'tools:ptc-only' && Boolean(section.text.trim()))
      const entry = entries.get(context.scope)
      if (entry) entry.collapsed = collapsed
      if (entry?.error) {
        if (!collapsed) throw new Error(entry.error)
        // Only this collapsed assembly bypasses the native readiness verdict.
        clear(entry)
      }
      const stepOrSet = executionToolStep(context)
      if (!collapsed && !readiness(context.scope, stepOrSet).every(Boolean)) {
        throw block(context.scope, 'selected OPS counterparts are not admitted for the captured step')
      }
      // Restrictions affect future admission; inspect this step's captured set.
      // A fail-open entry has no registered mask, so its official tools are meant
      // to stay visible; the leak check applies only to a verified mask.
      const masks = maskable(context.scope)
      // A 0.3 model step is a frozen snapshot: a restriction installed after the
      // capture cannot change it, so a name that still appears there while the live
      // registration view no longer offers it is a stale step, repaired by the next
      // one — not a host restriction that failed. Requiring both views to carry the
      // name keeps the check on what it exists to catch: a mask the host accepted
      // but did not apply. The legacy toolSet re-reads its view live, so both views
      // agree there and the verdict is unchanged.
      const live = new Set(visibleNames(tools, context.scope))
      const leaked = collapsed || entry?.masked !== true ? []
        : toolDefinitions(tools, context.scope, stepOrSet).map(tool => tool.name).filter(name => masks.has(name) && live.has(name))
      if (leaked.length) throw block(context.scope, `assembled surface still contains hidden official tools: ${leaked.join(', ')}`)
      return result
    })
    ctx.on('agent/created', ({ agent }) => { attach(agent); return undefined })
    ctx.on('agent/disposed', ({ agent }) => {
      const entry = entries.get(agent)
      if (!entry) return
      mutating = true
      try { clear(entry); entries.delete(agent) } finally { mutating = false }
      reconcile()
    })
    // A Cordis restart keeps the fiber identity but re-registers its effects only
    // after it returns to ACTIVE. Nothing else announces that a scope became
    // writable again: the restriction cancelled during UNLOADING stays owed, and
    // the failed-open scope would keep its official tools visible for good. The
    // host publishes every lifecycle transition on `internal/status`, so the
    // recovery needs no unrelated registry event.
    ctx.on('internal/status', (fiber, oldState) => {
      if (oldState === ACTIVE || fiber.state !== ACTIVE) return
      if (![...entries.values()].some(entry => entry.context.fiber === fiber)) return
      reconcile()
    }, { global: true })
    ctx.on('tools/change', reconcile)
    ctx.effect(() => () => {
      stopped = true; mutating = true
      for (const entry of entries.values()) clear(entry)
      entries.clear()
    }, 'dsh-ops: selected official-tool restrictions')
    for (const agent of ctx.get('agents')?.list?.() ?? []) attach(agent)
    if (apiError.length) fail(blocked(`missing host API: ${apiError.join(', ')}`))
  })
}
