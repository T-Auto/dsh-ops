/** One change subscription per host root; each view scope is read once per dispatch. */
import type { Context, ToolDefinition } from '../adapter/dsh/types.js'
import { rootOf } from '../adapter/dsh/root.js'
import { onToolChange } from './changes.js'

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
  /** Read one visible view through the caller's cache. */
  read(view: object | undefined): readonly ToolDefinition[]
  /** Discard that cache before this dispatch's first read. */
  forget(): void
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
}

const registries = new WeakMap<object, Registry>()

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

function dispatch(registry: Registry, scopes?: readonly object[]): void {
  // A dispatch invalidates every cached view, including one built by an outer
  // dispatch whose entries are still being visited. The shared subscription is
  // now the only invalidator, so it must drop the definition cache too.
  registry.views.clear()
  for (const entry of registry.entries) entry.forget()
  for (const entry of affected(registry, scopes)) {
    if (!registry.entries.has(entry)) continue
    entry.apply(foreign(registry, registry.views, entry))
  }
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
    registry = { read: entry.read, owners: new Set(), entries: new Set(), views: new Map() }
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
 * @returns whether a definition it does not own is visible in its chain.
 */
export function checkScan(entry: ScanEntry): boolean {
  const registry = registries.get(rootOf(entry.owner))
  if (registry === undefined) return false
  return foreign(registry, new Map(), entry)
}
