/** One change subscription per host root; each view scope is read once per dispatch. */
import type { Context, ToolDefinition } from '../adapter/dsh/types.js'
import { rootOf } from '../adapter/dsh/root.js'
import { onToolChange } from './changes.js'
import { publicationError } from './reentry.js'

/**
 * Names this package publishes, reference counted across host roots.
 *
 * A scan only has to notice a competing definition for a name dsh-ops itself
 * published; no other name can belong to a tracked lifecycle. Two roots can
 * publish the same name, so one lifecycle closing must not clear a marker the
 * other still relies on.
 */
const published = new Map<string, number>()

/** Mark one live publication of `name`. */
export function publishScanName(name: string): void {
  published.set(name, (published.get(name) ?? 0) + 1)
}

/** Drop one live publication of `name`. */
export function unpublishScanName(name: string): void {
  const count = published.get(name)
  if (count === undefined) return
  if (count <= 1) published.delete(name)
  else published.set(name, count - 1)
}

/** What one live publication contributes to its root's scan registry. */
export interface ScanEntry {
  /** The scope owner whose lifetime keeps the shared subscription alive. */
  readonly owner: Context
  /** The scope this lifecycle publishes in. */
  readonly scope: object | undefined
  /** `scope`, its ancestors, then the global plane. */
  readonly chain: readonly (object | undefined)[]
  /** The tool name this lifecycle publishes. */
  readonly name: string
  /** Read one visible view through the caller's shared cache. */
  read(view: object | undefined): readonly ToolDefinition[]
  /** Discard that cache before this dispatch's first read. */
  forget(): void
  /** Set when an unattributed change left this entry owing one merged pass. */
  stale: boolean
  /** Whether this lifecycle's own definition is currently registered. */
  current(): boolean
  /** Apply one verdict: a definition this lifecycle does not own is visible. */
  apply(foreign: boolean): void
}

interface Registry {
  readonly read: (view: object | undefined) => readonly ToolDefinition[]
  readonly owners: Set<Context['fiber']>
  readonly entries: Set<ScanEntry>
  readonly views: Map<object | undefined, ReadonlySet<string>>
  listener?: { owner: Context; stop: () => void }
  scheduled: boolean
  passing: boolean
  dirty: boolean
}

const registries = new WeakMap<object, Registry>()
const stepViews = new WeakMap<object, Map<object | undefined, ReadonlySet<string>>>()

function namesIn(registry: Registry, views: Map<object | undefined, ReadonlySet<string>>,
  scope: object | undefined): ReadonlySet<string> {
  const cached = views.get(scope)
  if (cached !== undefined) return cached
  const names = new Set<string>()
  for (const definition of registry.read(scope)) {
    if (published.has(definition.name)) names.add(definition.name)
  }
  views.set(scope, names)
  return names
}

/**
 * Whether an entry's chain shows a definition this lifecycle does not own.
 *
 * A lifecycle's own registration is visible only from its own scope: ancestor
 * and global views cannot see it, so any hit there is foreign. The host never
 * applies restrictions to a layer's own entries, so inside the entry's own view
 * the hit is foreign exactly when the lifecycle is not registered. This is the
 * same answer the per-entry walk produced, without rebuilding those views for
 * every publication (#1104).
 */
function foreign(registry: Registry, views: Map<object | undefined, ReadonlySet<string>>,
  entry: ScanEntry): boolean {
  for (const view of entry.chain) {
    if (!namesIn(registry, views, view).has(entry.name)) continue
    if (view === entry.scope && entry.current()) continue
    return true
  }
  return false
}

function affected(registry: Registry, scopes: readonly object[] | undefined): ScanEntry[] {
  if (scopes === undefined || scopes.length === 0) return [...registry.entries]
  return [...registry.entries].filter(entry =>
    entry.chain.some(scope => scope !== undefined && scopes.includes(scope)))
}

/** Whether the dispatch named no scope this package can narrow with. */
function unattributed(scopes: readonly object[] | undefined): boolean {
  return scopes === undefined || scopes.length === 0
}

function warn(registry: Registry, error: unknown): void {
  for (const entry of registry.entries) {
    try {
      entry.owner.logger.warn(`dsh-ops: publication change pass failed: ${publicationError(error)}`)
      return
    } catch { /* the next live owner still gets the report */ }
  }
}

/**
 * Run one pass. Every view is rebuilt at most once, and a registration made by
 * an entry while the pass runs sets `dirty`: the pass replays instead of
 * dropping that notification.
 */
function perform(registry: Registry, scopes: readonly object[] | undefined, propagate: boolean): void {
  registry.passing = true
  try {
    let current = scopes
    for (;;) {
      registry.dirty = false
      registry.views.clear()
      for (const entry of affected(registry, current)) {
        if (!registry.entries.has(entry)) continue
        try {
          entry.apply(foreign(registry, registry.views, entry))
          entry.stale = false
        } catch (error) {
          if (propagate) throw error
          warn(registry, error)
        }
      }
      if (!registry.dirty) break
      // A registry write during the pass invalidates every cached view; one
      // full replay covers it without dropping the notification.
      current = undefined
    }
  } finally { registry.passing = false }
}

/**
 * Defer an unattributed change to one merged pass.
 *
 * The host's bare `tools/change` emit names no scope, so every entry is marked
 * stale and a single pass per job converges them. A microtask is deliberate:
 * a macrotask would let a step resolve against a shadow that the pass has
 * already condemned, losing the inherited definition for that step. Staleness
 * is what makes the remaining window safe: admission and execution revalidate
 * before serving a definition.
 */
function schedule(registry: Registry): void {
  if (registry.scheduled) return
  registry.scheduled = true
  queueMicrotask(() => {
    if (!registry.scheduled) return
    registry.scheduled = false
    try { perform(registry, undefined, false) } catch (error) { warn(registry, error) }
  })
}

function dispatch(registry: Registry, scopes?: readonly object[]): void {
  // A dispatch discards every cached view, including one built by an outer
  // dispatch whose entries are still being visited. The shared subscription is
  // now the only invalidator, so it must drop the definition cache too: the
  // deferred pass, and any admission or execution that revalidates before it,
  // must not read the view the change just outdated.
  for (const entry of registry.entries) entry.forget()
  if (registry.passing) {
    registry.dirty = true
    if (unattributed(scopes)) for (const entry of registry.entries) entry.stale = true
    return
  }
  if (unattributed(scopes)) {
    for (const entry of registry.entries) entry.stale = true
    schedule(registry)
    return
  }
  perform(registry, scopes, true)
}

function liveOwner(registry: Registry): Context | undefined {
  for (const entry of registry.entries) {
    if (registry.owners.has(entry.owner.fiber) && entry.owner.fiber.uid !== null) return entry.owner
  }
  return undefined
}

function attach(registry: Registry, owner: Context): void {
  registry.listener = { owner, stop: onToolChange(owner, scopes => dispatch(registry, scopes)) }
}

function rearm(registry: Registry): void {
  if (registry.listener !== undefined) return
  const owner = liveOwner(registry)
  if (owner !== undefined) attach(registry, owner)
}

function teardown(registry: Registry, root: object): void {
  registry.scheduled = false
  const listener = registry.listener
  registry.listener = undefined
  if (registries.get(root) === registry) registries.delete(root)
  listener?.stop()
}

function retain(registry: Registry, root: object, owner: Context): void {
  if (registry.owners.has(owner.fiber)) return
  registry.owners.add(owner.fiber)
  try {
    owner.effect(() => () => {
      registry.owners.delete(owner.fiber)
      // The owner's disposal already removed a listener bound to it.
      if (registry.listener?.owner === owner) registry.listener = undefined
      if (registry.entries.size === 0) { teardown(registry, root); return }
      rearm(registry)
    }, 'dsh-ops: publication scan registry')
  } catch (error) {
    registry.owners.delete(owner.fiber)
    throw error
  }
}

/**
 * Track one publication lifecycle in its root's scan registry.
 * @param entry - the lifecycle's scan contribution.
 * @returns the detach handle; it is idempotent.
 */
export function trackScan(entry: ScanEntry): () => void {
  const root = rootOf(entry.owner)
  let registry = registries.get(root)
  if (registry === undefined) {
    registry = { read: entry.read, owners: new Set(), entries: new Set(), views: new Map(), scheduled: false, passing: false, dirty: false }
    registries.set(root, registry)
  }
  retain(registry, root, entry.owner)
  registry.entries.add(entry)
  rearm(registry)
  let tracked = true
  return () => {
    if (!tracked) return
    tracked = false
    registry.entries.delete(entry)
    if (registry.entries.size === 0) teardown(registry, root)
  }
}

/**
 * A fresh verdict for one entry, sharing no cache with any dispatch.
 *
 * Used where a decision cannot wait for the next merged pass: admission and
 * execution of a definition that may already be stale (#1104).
 * @param entry - the lifecycle to check.
 * @param shared - an optional same-step key; every entry now checked under it
 *   reuses the other scopes' views read for that step.
 * @returns whether a definition it does not own is visible in its chain.
 */
export function checkScan(entry: ScanEntry, shared?: object): boolean {
  const registry = registries.get(rootOf(entry.owner))
  if (registry === undefined) return false
  let views = shared === undefined ? undefined : stepViews.get(shared)
  if (views === undefined) {
    views = new Map()
    if (shared !== undefined) stepViews.set(shared, views)
  }
  return foreign(registry, views, entry)
}
