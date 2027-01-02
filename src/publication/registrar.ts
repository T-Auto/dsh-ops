/** Source-layer publication only; no provider or projection policy lives here. */
import type { Agent, Context, ToolDefinition, ToolRunContext, ToolActivationContext } from '../host/types.js'
import type { Outcome } from '../kernel/outcome.js'
import { loadScopes } from '../host/service.js'
import { publicationReady, publicationRegistration } from './reentry.js'
import { rootOf } from '../host/service.js'
import { onToolChange } from './changes.js'
import { assertToolsService, executionToolStep, registerConditional, stepAdmitsDefinition, toolDefinitions, toolExecutable } from '../host/tool-registry.js'

export interface PublicationGrant {
  readonly consumer: object
  readonly agent: Agent
  readonly token: object
  /** Captured at grant creation; changing entitlement/token requires revoke + grant. */
  readonly entitled: boolean
  dispatch(args: unknown, exec: ToolRunContext): Promise<unknown>
  /**
   * Synchronous presentation predicate evaluated inside the 0.3.0 `whenSync`
   * admission. It must return a boolean and must not start asynchronous work:
   * the admission path never awaits it. Asynchronous presentation declares its
   * own synchronous admission through `presentSync`, which is read in
   * preference to this field and prevents this predicate from being invoked.
   */
  present?(activation: ToolActivationContext): boolean
  /**
   * Explicit synchronous admission predicate for asynchronous presentation.
   * Evaluated inside `whenSync`; it may read only in-memory state and never
   * assembles a presentation. An `async present` without this field is not
   * admissible: admission will not call it or treat its Promise as a verdict.
   */
  presentSync?(scope: object): boolean
  /** Outcome for a caller whose grants exist but none is entitled: a deferred-selection pointer, not a silent dead end (#968). */
  deferred?(): Outcome<never> | undefined
  cancel?(): void
}
export interface PublicationLease {
  grant(grant: PublicationGrant): () => void
  ready(): Promise<void>
  dispose(): void
}
/**
 * A grant's `present` is only admissible inside the host's synchronous
 * `whenSync` view when the function itself is synchronous. An `async` function
 * would start its body (for example prompt assembly) merely to be judged, and
 * would answer with a Promise that no admission can read as a boolean. The
 * contract requires such presentation to declare `presentSync` instead, and this
 * runtime guard keeps plain-JavaScript callers from turning admission into an
 * asynchronous side effect.
 */
const synchronousPresentation = (present: NonNullable<PublicationGrant['present']>): boolean =>
  Object.prototype.toString.call(present) !== '[object AsyncFunction]'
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
  currentDefinition(): ToolDefinition | undefined
  lease(ctx: Context): PublicationLease
}
const roots = new WeakMap<object, Map<object | undefined, Map<string, Entry>>>()
const published = new WeakMap<ToolDefinition, { root: object; current(): boolean }>()
const conditionalPublications = new WeakSet<ToolDefinition>()
/**
 * One tools service rebuilds its complete visible table on every `definitions()`
 * call, and a live publication re-reads that table on every `tools/change` that
 * concerns its scope. With
 * every publication registering its own global listener, that cost grew with the
 * number of published tools (#1050, #1104). Publications sharing one underlying
 * service now share one answer per viewing scope, so one change costs one rebuild
 * per distinct scope instead of one per published tool.
 *
 * The key is the service itself, never the per-context proxy that
 * `ctx.get('tools')` returns: every call resolves a fresh proxy, so a proxy-keyed
 * cache would be rebuilt on every read. A host that does not expose
 * `cordis.original` falls back to that proxy — correct, but sharing nothing.
 *
 * Invalidation is owned, never incidental: a `tools/change` dispatch empties the
 * cache before any refresh reads it, and a closing generation empties it because
 * the listener that would invalidate those entries later dies with that close.
 * Acquisitions deliberately never clear it: a warm view is the whole saving, and
 * clearing on read would evict entries a live sibling had just computed.
 */
interface DefinitionsCache {
  /** The global view keys as `undefined`, which a WeakMap cannot hold. */
  global?: readonly ToolDefinition[]
  /** Scoped views are held weakly so a warm cache never retains a dead scope. */
  scoped: WeakMap<object, readonly ToolDefinition[]>
}
const definitionCaches = new WeakMap<object, DefinitionsCache>()
const clearDefinitions = (cache: DefinitionsCache): void => { cache.global = undefined; cache.scoped = new WeakMap() }
/** Cordis publishes the service behind a per-context proxy under this key. */
const SERVICE_ORIGINAL = Symbol.for('cordis.original')
let scopeChainOfCached: ((scope: object) => readonly object[]) | undefined
/** Whether `tool` is a live publication registered through a conditional grant. */
export function isConditionalPublication(tool: ToolDefinition): boolean {
  return conditionalPublications.has(tool)
}
/** Exact live source identity; a matching name or output contract grants nothing. */
export function ownsPublication(ctx: Context, tool: ToolDefinition): boolean {
  const owner = published.get(tool)
  return owner?.root === rootOf(ctx) && owner.current()
}
/**
 * Return the live definition currently registered by this registrar for
 * `(scope, name)`, even when conditional admission (`whenSync`) currently
 * excludes it from the published view (e.g. unselected on-demand PTC bindings).
 */
export function publishedDefinition(ctx: Context, scope: object | undefined, name: string): ToolDefinition | undefined {
  const scopes = roots.get(rootOf(ctx))
  if (!scopes) return undefined
  const chain: readonly (object | undefined)[] = scopeChainOfCached && scope !== undefined
    ? [...scopeChainOfCached(scope), undefined]
    : [scope, undefined]
  for (const cursor of chain) {
    const found = scopes.get(cursor)?.get(name)?.currentDefinition()
    if (found !== undefined) return found
  }
  return undefined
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
  scopeChainOfCached = scopeChainOf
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
  // One named dialect check before anything is published: an unrecognizable
  // service must fail here, not as a TypeError inside sourceExists that finish()
  // rethrows as `AggregateError('Publication lifecycle cleanup failed')` (#1084).
  const tools = assertToolsService(availableTools)
  const service: object = (tools as unknown as Record<symbol, object | undefined>)[SERVICE_ORIGINAL] ?? tools
  const found = definitionCaches.get(service)
  const cache: DefinitionsCache = found ?? { scoped: new WeakMap() }
  if (!found) definitionCaches.set(service, cache)
  // Only sourceExists reads through this cache and it never passes a model
  // step, so the key is exactly (service, viewing scope). Anything whose answer
  // depends on a model step must read the service directly and not share this.
  const definitionsOf = (view: object | undefined): readonly ToolDefinition[] => {
    const cached = view === undefined ? cache.global : cache.scoped.get(view)
    if (cached !== undefined) return cached
    const definitions = toolDefinitions(tools, view)
    if (view === undefined) cache.global = definitions
    else cache.scoped.set(view, definitions)
    return definitions
  }
  const grants = new Set<PublicationGrant>()
  const owned = new Set<ToolDefinition>()
  // P5 (#997): an agent that ever held an eligible grant and now matches none
  // has had its grants pulled — revoked, not never-available. The two verdicts
  // stay distinct so a withdrawn admission cannot read as a loadable one.
  const everEntitled = new WeakSet<Agent>()
  // The admitted step exposes the admitted definition, not which conditional
  // grant admitted it. Conservatively bind every eligible same-agent grant as a
  // veto: losing any captured grant cancels; no hidden or later grant can sustain work.
  const active = new Map<AbortController, ReadonlySet<PublicationGrant>>()
  const cancelGrant = (grant: PublicationGrant) => {
    for (const [controller, captured] of active) if (captured.has(grant)) {
      controller.abort(new Error('Publication authorization withdrawn'))
    }
  }
  let unregister: (() => void) | undefined
  let definition: ToolDefinition | undefined
  let retired = false, busy = false, closed = false, live = false, leases = 0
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
    live = false
    undo?.()
  }
  /** The definition `name` resolves to for one ancestor, or undefined when it does not read it. */
  const registeredFor = (ancestor: object | undefined): ToolDefinition | undefined => {
    const read = tools.registered
    return typeof read === 'function' ? read.call(tools, name, ancestor) : undefined
  }
  const sourceExists = () => {
    // Scan each ancestor independently: a child restriction cannot hide its source.
    // On a host with the single-name reader that is one lookup per ancestor; the full
    // visible table (and its conditional scan) is only needed when the host cannot
    // answer for one name, and rebuilding it here made every publication pay
    // O(tools) per change (#1301).
    const narrow = typeof tools.registered === 'function'
    if (!narrow) {
      for (const ancestor of [...scopeChainOf(scope), undefined]) {
        if (definitionsOf(ancestor).some(candidate => candidate.name === name && !owned.has(candidate))) return true
      }
      return false
    }
    try {
      for (const ancestor of [...scopeChainOf(scope), undefined]) {
        const candidate = registeredFor(ancestor)
        if (candidate !== undefined && !owned.has(candidate)) return true
      }
      return false
    } catch {
      // An unreadable single name must not read as "no source": fall back to the
      // enumeration, which either answers or raises exactly as it did before.
      for (const ancestor of [...scopeChainOf(scope), undefined]) {
        if (definitionsOf(ancestor).some(candidate => candidate.name === name && !owned.has(candidate))) return true
      }
      return false
    }
  }
  const refresh = (rotate = false) => {
    if (busy || closed) return
    // Nothing here can change: no grant to publish for and no definition of our own to
    // withdraw. The only other observable effect of sourceExists() is the retired latch,
    // and retirement decides only whether a *later* refresh may register — that refresh
    // asks sourceExists() again before it publishes. Enumerating the whole table for
    // every publication on every change is what made session creation
    // O(publications x tools) (#1301).
    if (grants.size === 0 && unregister === undefined) return
    busy = true
    try {
      if (sourceExists()) retired = true
      if (rotate || retired || grants.size === 0) withdraw()
      if (retired || grants.size === 0 || unregister) return
      const next: ToolDefinition = { ...canonical, name, execute: async (args, exec) => {
        const step = executionToolStep(exec)
        if (definition !== next || !exec.agent || !step || !stepAdmitsDefinition(tools, name, exec.agent, step, next)) {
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
      owned.add(next)
      definition = next
      published.set(next, { root, current: () => definition === next && !closed && !retired })
      conditionalPublications.add(next)
      const admissionSync = (activationScope: object): boolean => {
        const matching = eligible(activationScope as Agent)
        if (!matching.length || matching.some(grant => grant.dispatch !== matching[0].dispatch)) return false
        for (const grant of matching) {
          if (typeof grant.presentSync === 'function') {
            if (grant.presentSync(activationScope)) return true
          } else if (!grant.present) {
            return true
          } else if (synchronousPresentation(grant.present)
            && grant.present({ agent: activationScope as Agent } as ToolActivationContext) === true) {
            return true
          }
        }
        return false
      }
      unregister = publicationRegistration(ctx, () => {
        live = true
        try {
          const undo = registerConditional(tools, next, { whenSync: admissionSync })
          return () => { live = false; undo() }
        } catch (error) {
          live = false
          throw error
        }
      }, scope)
      // Registration emits synchronously; a listener may close this generation from
      // inside that notification, and the recheck after it must not repopulate a
      // view the guard just dropped.
      if (closed) withdraw()
      else if (sourceExists()) { retired = true; withdraw() }
    } catch (error) {
      const errors: unknown[] = [error]
      attempt(errors, withdraw)
      finish(errors)
    } finally { busy = false }
  }
  // internal/dispatch reaches this listener before any tools/change callback runs,
  // so the first refresh after a change reclaims exactly one view per scope and no
  // publication ever refreshes from a view that predates the change.
  let owed = false
  const forget = onToolChange(ctx, scopes => {
    clearDefinitions(cache)
    // A source can only appear on this scope's own chain. A change that names other
    // scopes, such as a sibling session publishing its tools, cannot move this answer.
    // A sibling's withdrawal can nest inside a change this publication still owes a
    // refresh for, so an unrelated change must never clear that debt.
    owed ||= !scopes?.length || scopes.some(changed => scopeChainOf(scope).includes(changed))
  })
  const unwatch = ctx.on('tools/change', () => {
    if (!owed) return
    owed = false
    // A failed refresh leaves the publication withdrawn; any later change may repair it.
    try { refresh() } catch (error) { owed = true; throw error }
  }, { global: true, prepend: true })
  const entry: Entry = { canonical, owner: ctx, currentDefinition: () => (!closed && !retired && live && grants.size > 0 ? definition : undefined), lease(owner) {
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
    attempt(errors, unwatch)
    attempt(errors, withdraw)
    attempt(errors, forget)
    // This generation's view must not outlive it: once its listeners are gone no
    // later change can reach these entries, and the next acquisition would serve a
    // view from before the change that closed it.
    attempt(errors, () => clearDefinitions(cache))
    for (const grant of remaining) attempt(errors, () => grant.cancel?.())
    finish(errors)
  }
  names.set(name, entry)
  ctx.effect(() => close)
  refresh()
  return entry.lease(ctx)
}
