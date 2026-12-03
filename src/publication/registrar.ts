/** Source-layer publication only; no provider or projection policy lives here. */
import type { Agent, Context, ToolDefinition, ToolRunContext, ToolActivationContext } from '../adapter/dsh/types.js'
import type { Outcome } from '../kernel/outcome.js'
import { loadScopes } from '../adapter/dsh/host.js'
import { publicationLeaseState, publicationReady, publicationRegistration } from './reentry.js'
import { checkScan, publishScanName, trackScan, unpublishScanName, type ScanEntry } from './scan.js'
import { withToolChange } from './changes.js'
import { rootOf } from '../adapter/dsh/root.js'

export interface PublicationGrant {
  readonly consumer: object
  readonly agent: Agent
  readonly token: object
  /** Captured at grant creation; changing entitlement/token requires revoke + grant. */
  readonly entitled: boolean
  dispatch(args: unknown, exec: ToolRunContext): Promise<unknown>
  /** Presentation may only narrow this captured grant; it never chooses dispatch. */
  present?(activation: ToolActivationContext): boolean | Promise<boolean>
  /** Outcome for a caller whose grants exist but none is entitled: a deferred-selection pointer, not a silent dead end (#968). */
  deferred?(): Outcome<never> | undefined
  cancel?(): void
}
export interface PublicationLease {
  grant(grant: PublicationGrant): () => void
  ready(): Promise<void>
  dispose(): void
}
const denied = (code: 'PUBLICATION_IDENTITY_MISMATCH' | 'PUBLICATION_GRANT_UNAVAILABLE' | 'PUBLICATION_GRANT_REVOKED'): Outcome<never> => ({
  status: 'rejected', error: { code, effectState: 'none', retry: 'never',
    message: code === 'PUBLICATION_IDENTITY_MISMATCH'
      ? 'Publication definition is stale or is not admitted for this agent and tool set.'
      : code === 'PUBLICATION_GRANT_REVOKED'
        ? 'Publication grants for this agent have been revoked and cannot serve this call; reassembly cannot reinstate them.'
        : 'Publication has no eligible grant or has conflicting dispatch grants for this agent.' },
})
const cancelled = (started: boolean): Outcome<never> => ({ status: started ? 'unknown' : 'rejected', error: {
  code: started ? 'RESULT_UNKNOWN' : 'ABORTED', effectState: started ? 'unknown' : 'none', retry: 'never',
  message: started ? 'Invocation cancelled after dispatch; background work may continue.' : 'Invocation cancelled before dispatch.',
  nextAction: started ? 'Inspect effects before taking further action; do not automatically replay.' : 'Do not retry this cancelled invocation.',
} })
type Canonical = Omit<ToolDefinition, 'name' | 'execute'>
interface Entry {
  canonical: Canonical
  owner: Context
  lease(ctx: Context): PublicationLease
}
const roots = new WeakMap<object, Map<object | undefined, Map<string, Entry>>>()
const published = new WeakMap<ToolDefinition, { root: object; current(): boolean }>()
const admissions = new WeakMap<ToolDefinition, (activation: ToolActivationContext) => Promise<boolean>>()
/** Reuse the source registration's exact decision for a conditional official fallback. */
export function publicationAdmission(tool: ToolDefinition): ((activation: ToolActivationContext) => Promise<boolean>) | undefined {
  return admissions.get(tool)
}
/** Exact live source identity; a matching name or output contract grants nothing. */
export function ownsPublication(ctx: Context, tool: ToolDefinition): boolean {
  const owner = published.get(tool)
  return owner?.root === rootOf(ctx) && owner.current()
}

/**
 * Acquire under a stable plugin-owned scoped context, whose lifetime must cover
 * every consumer. All acquires for a scope/name must share that owner context
 * and canonical object. Only explicit grant membership changes rotate identity.
 *
 * Entitlement and dispatch are snapshotted on grant insertion. There are no live
 * positive predicates: narrowing or transferring authority requires explicit
 * revocation and regrant, rotating the definition outside step preparation.
 * A source discovered in this lifecycle permanently suppresses fallback.
 * Descendant leases share the ancestor source owner and its single definition.
 * Same-layer foreign insertion still fails at the host's duplicate check before
 * tools/change; transparent takeover of that case is deliberately unsupported.
 */
export async function acquire(ctx: Context, scope: object | undefined, name: string, canonical: Canonical): Promise<PublicationLease> {
  const { scopeOf, scopeChainOf } = await loadScopes()
  ctx.fiber.assertActive()
  if (scopeOf(ctx) !== scope) throw new Error('Publication scope must match its registration context')
  const root = rootOf(ctx)
  let scopes = roots.get(root)
  if (!scopes) { scopes = new Map(); roots.set(root, scopes) }
  let names = scopes.get(scope)
  if (!names) { names = new Map(); scopes.set(scope, names) }
  const existing = names.get(name)
  if (existing) {
    if (existing.canonical !== canonical) throw new Error('Conflicting canonical publication definition')
    return existing.lease(ctx)
  }
  // Route before creating a child definition: host inheritance must retain all
  // restrictions between the source owner and the consuming agent.
  for (const ancestor of [...scopeChainOf(scope).slice(1), undefined]) {
    if (ancestor === scope) continue
    const source = scopes.get(ancestor)?.get(name)
    if (!source) continue
    if (source.canonical !== canonical) throw new Error('Conflicting canonical publication definition')
    const lease = source.lease(source.owner)
    ctx.effect(() => () => lease.dispose())
    return lease
  }
  const availableTools = ctx.get('tools')
  if (!availableTools) throw new Error('Publication requires the tools service')
  const tools = availableTools
  // One chain snapshot per lifecycle: a publication never changes its scope.
  const chain = [...scopeChainOf(scope), undefined]
  // Our own registry writes name the scope they touch, so entries on unrelated
  // chains can skip the pass instead of rescanning every publication (#1104).
  const attributed = <T>(action: () => T): T => withToolChange(scope === undefined ? [] : [scope], action)
  const grants = new Set<PublicationGrant>()
  // P5 (#997): an agent that ever held an eligible grant and now matches none
  // has had its grants pulled — revoked, not never-available. The two verdicts
  // stay distinct so a withdrawn admission cannot read as a loadable one.
  const everEntitled = new WeakSet<Agent>()
  // Public toolSet exposes the admitted definition, not which `when` contribution
  // admitted it. Conservatively bind every eligible same-agent grant as a veto:
  // losing any captured grant cancels; no hidden or later grant can sustain work.
  const active = new Map<AbortController, ReadonlySet<PublicationGrant>>()
  const cancelGrant = (grant: PublicationGrant) => {
    for (const [controller, captured] of active) if (captured.has(grant)) {
      controller.abort(new Error('Publication authorization withdrawn'))
    }
  }
  let unregister: (() => void) | undefined
  let definition: ToolDefinition | undefined
  let registering = false
  let retired = false, busy = false, closed = false, leases = 0
  const eligible = (agent: Agent) => [...grants].filter(grant => grant.agent === agent && grant.entitled)
  const attempt = (errors: unknown[], action: () => void) => {
    try { action() } catch (error) { errors.push(error) }
  }
  const finish = (errors: unknown[]) => {
    if (errors.length) throw new AggregateError(errors, 'Publication lifecycle cleanup failed')
  }
  const withdraw = () => {
    const undo = unregister
    unregister = undefined
    definition = undefined
    if (undo !== undefined) attributed(undo)
  }
  const refresh = (rotate = false, verdict?: boolean) => {
    // A retired lifecycle that already withdrew has nothing left to protect.
    if (retired && unregister === undefined) return
    if (busy || closed) return
    busy = true
    try {
      if (verdict !== undefined ? verdict : checkScan(scan)) retired = true
      if (rotate || retired || grants.size === 0) withdraw()
      if (retired || grants.size === 0 || unregister) return
      const next: ToolDefinition = { ...canonical, name, execute: async (args, exec) => {
        // A merged pass may not have run yet: revalidate before serving a
        // definition that an unattributed change could have superseded.
        if (scan.stale && checkScan(scan)) {
          retired = true
          withdraw()
          return denied('PUBLICATION_IDENTITY_MISMATCH')
        }
        if (definition !== next || !exec.agent || !exec.toolSet || tools.executable(name, exec.agent, exec.toolSet) !== next) {
          return denied('PUBLICATION_IDENTITY_MISMATCH')
        }
        const matching = eligible(exec.agent)
        if (!matching.length) {
          // Same-agent grants with no entitled member can still explain themselves: a pool
          // publication points its caller at the loader instead of a retry-never denial (#968).
          // Consult every same-agent advisor in grant order: one that cannot help — by
          // answering undefined or by throwing — must not mask later grants that can.
          for (const advisor of grants) {
            if (advisor.agent !== exec.agent || typeof advisor.deferred !== 'function') continue
            try {
              const outcome = advisor.deferred()
              if (outcome !== undefined && 'error' in outcome) return outcome
            } catch { /* an unavailable advisor falls through to the next one */ }
          }
          return denied(everEntitled.has(exec.agent) ? 'PUBLICATION_GRANT_REVOKED' : 'PUBLICATION_GRANT_UNAVAILABLE')
        }
        if (matching.some(grant => grant.dispatch !== matching[0].dispatch)) return denied('PUBLICATION_GRANT_UNAVAILABLE')
        const controller = new AbortController()
        const caller = exec.signal
        const abort = () => controller.abort(caller?.reason)
        let onCancel: () => void = () => {}
        const cancellation = new Promise<Outcome<never>>(resolve => {
          onCancel = () => resolve(cancelled(true))
          controller.signal.addEventListener('abort', onCancel, { once: true })
        })
        active.set(controller, new Set(matching))
        if (caller?.aborted) abort()
        else caller?.addEventListener('abort', abort, { once: true })
        try {
          if (controller.signal.aborted) return cancelled(false)
          // Race observes late success/rejection without retaining the active grant or
          // caller listener. Cancellation cannot prove arbitrary provider effects stopped.
          // InvocationLifetime.run awaits foreign work, so it cannot bound this handoff.
          const work = Promise.resolve(matching[0].dispatch(args, { ...exec, signal: controller.signal }))
          return await Promise.race([work, cancellation])
        } finally {
          active.delete(controller)
          caller?.removeEventListener('abort', abort)
          controller.signal.removeEventListener('abort', onCancel)
        }
      } }
      definition = next
      published.set(next, { root, current: () => definition === next && !closed && !retired })
      const decisions = new WeakMap<ToolActivationContext, Promise<boolean>>()
      const admission = (activation: ToolActivationContext): Promise<boolean> => {
        let decision = decisions.get(activation)
        if (!decision) {
          decision = (async () => {
            // The step may be assembled before the merged pass observes a
            // foreign source; one fresh chain check keeps the fallback out.
            if (scan.stale && checkScan(scan, activation)) {
              retired = true
              withdraw()
              return false
            }
            const matching = eligible(activation.agent)
            if (!matching.length || matching.some(grant => grant.dispatch !== matching[0].dispatch)) return false
            for (const grant of matching) if (!grant.present || await grant.present(activation)) return true
            return false
          })()
          decisions.set(activation, decision)
        }
        return decision
      }
      admissions.set(next, admission)
      unregister = publicationRegistration(ctx, () => {
        registering = true
        try {
          const undo = attributed(() => tools.register(next, { when: admission }))
          return () => attributed(undo)
        } finally { registering = false }
      })
      // Registration emits synchronously; recheck after its guarded notification.
      if (checkScan(scan)) { retired = true; withdraw() }
    } catch (error) {
      const errors: unknown[] = [error]
      attempt(errors, withdraw)
      finish(errors)
    } finally { busy = false }
  }
  const scan: ScanEntry = {
    owner: ctx,
    scope,
    chain,
    name,
    stale: false,
    current: () => registering || definition !== undefined && unregister !== undefined
      && publicationLeaseState(unregister) === 'settled',
    // Nothing to protect while this lifecycle holds neither a grant nor a
    // registration; the next grant rechecks from scratch.
    apply: foreign => {
      if (grants.size === 0 && unregister === undefined) return
      refresh(false, foreign)
    },
  }
  const entry: Entry = { canonical, owner: ctx, lease(owner) {
    if (owner !== ctx) throw new Error('Publication consumers must share a stable owner context')
    ++leases
    let disposed = false
    const local = new Set<() => void>()
    return {
      grant(grant) {
        if (disposed || closed) throw new Error('Publication lease is disposed')
        if ([...grants].some(candidate => candidate.consumer === grant.consumer && candidate.agent === grant.agent)) {
          throw new Error('Duplicate publication consumer grant')
        }
        // Do not retain the caller's mutable object or callback properties.
        const captured = Object.freeze({ ...grant })
        grants.add(captured)
        if (captured.entitled) everEntitled.add(captured.agent)
        try { refresh(true) } catch (error) {
          grants.delete(captured)
          const errors: unknown[] = [error]
          attempt(errors, withdraw)
          attempt(errors, () => captured.cancel?.())
          finish(errors)
        }
        let active = true
        const revoke = () => {
          if (!active) return
          active = false
          local.delete(revoke)
          if (!grants.delete(captured)) return
          const errors: unknown[] = []
          attempt(errors, () => cancelGrant(captured))
          attempt(errors, () => refresh(true))
          attempt(errors, () => captured.cancel?.())
          finish(errors)
        }
        local.add(revoke)
        return revoke
      },
      async ready() {
        for (;;) {
          if (disposed || closed) throw new Error('Publication lease is disposed')
          const pending = unregister
          if (!pending) return
          try { await publicationReady(pending) }
          catch (error) { if (pending === unregister) throw error }
          // Another consumer can rotate this shared source while it is queued.
          // Its replacement, rather than the cancelled generation, owns readiness.
          if (pending === unregister) return
        }
      },
      dispose() {
        if (disposed) return
        disposed = true
        const errors: unknown[] = []
        for (const revoke of [...local]) attempt(errors, revoke)
        if (--leases === 0) attempt(errors, close)
        finish(errors)
      },
    }
  } }
  const close = () => {
    if (closed) return
    closed = true
    const remaining = [...grants]
    grants.clear()
    for (const grant of remaining) cancelGrant(grant)
    if (names!.get(name) === entry) names!.delete(name)
    const errors: unknown[] = []
    attempt(errors, untrack)
    unpublishScanName(name)
    attempt(errors, withdraw)
    for (const grant of remaining) attempt(errors, () => grant.cancel?.())
    finish(errors)
  }
  names.set(name, entry)
  publishScanName(name)
  const untrack = trackScan(scan)
  ctx.effect(() => close)
  refresh()
  return entry.lease(ctx)
}
