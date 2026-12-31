/** Pure catalog planner: the single authority producing a complete next document from a proposal. */
import { createHash } from 'node:crypto'
import { isCatalogText, isHostToolPrefix, isIndexedToolId, loadToolIndex, matchesHostPrefix, formatByteLimit, DEFAULT_CATALOG_LIMITS, type CatalogLimits, parseCatalog, validateToolIndexCombination } from '../ptc/tool-index.js'
import type { CatalogProposal, GroupProposal, LiveTool } from './catalog-model.js'

export type CatalogOperation = 'extend' | 'refresh' | 'rebuild'
export interface CatalogPlanContext {
  limits?: CatalogLimits
  live: readonly LiveTool[]
  ignoredPrefixes: readonly string[]
  pinned: readonly string[]
  /** Rebuild targets whose new label failed: an accepted flat row reuses the old raw entry and stamp. */
  preserveExisting?: readonly string[]
}
export interface CatalogPlanItem {
  kind: 'flat' | 'group' | 'refresh'
  target?: string
  groupId?: string
  groupName?: string
  outcome: 'accepted' | 'refused' | 'preserved' | 'uncollected'
  reason?: string
}
export interface CatalogChanges {
  added: string[]
  updated: string[]
  removed: string[]
  groupsAdded: string[]
  groupsChanged: string[]
  groupsRemoved: string[]
}
export interface CatalogPlan {
  operation: CatalogOperation
  document?: string
  items: CatalogPlanItem[]
  changes: CatalogChanges
  /** Live, non-ignored targets the tolerant rebuild left out instead of rejecting the whole plan. */
  uncollected?: string[]
  /** Existing host flat entries kept unchanged because no accepted rebuild item covered them. */
  preserved?: string[]
}

const changes = (): CatalogChanges => ({ added: [], updated: [], removed: [], groupsAdded: [], groupsChanged: [], groupsRemoved: [] })
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const overlaps = (left: string, right: string): boolean => left.startsWith(right) || right.startsWith(left)
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

interface Base {
  raw: Record<string, unknown>
  rawTools: unknown[]
  rawGroups: unknown[]
  entries: ReturnType<typeof parseCatalog>['entries']
  groups: ReturnType<typeof parseCatalog>['groups']
  stamps: Record<string, string>
}

function parseBase(previous: string | undefined, limits: CatalogLimits): Base {
  const raw = previous === undefined ? { version: 3, tools: [] } : JSON.parse(previous) as Record<string, unknown>
  if (!isRecord(raw)) throw new Error('existing catalog must be an object')
  const doc = parseCatalog(raw, 'existing catalog', 'user', limits)
  const stampsRaw = raw.opsToolRevisions
  const stamps: Record<string, string> = {}
  if (isRecord(stampsRaw)) for (const [key, value] of Object.entries(stampsRaw)) if (typeof value === 'string') stamps[key] = value
  return { raw, rawTools: Array.isArray(raw.tools) ? raw.tools : [], rawGroups: Array.isArray(raw.groups) ? raw.groups : [], entries: doc.entries, groups: doc.groups, stamps }
}

const bundledIds = (): Set<string> => {
  const bundled = loadToolIndex()
  return new Set([...bundled.entries.map(entry => entry.id), ...bundled.groups.map(group => group.id)])
}

function nextId(source: string, kind: 'flat' | 'group', used: Set<string>): string {
  const slug = source.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^[^a-z]+/u, '').replace(/^-+/u, '')
  let base = slug && isIndexedToolId(slug.slice(0, 48)) ? slug.slice(0, 48) : (kind === 'flat' ? 'host.' : 'group.') + createHash('sha256').update(source).digest('hex').slice(0, 24)
  if (!isIndexedToolId(base)) base = (kind === 'flat' ? 'host.' : 'group.') + createHash('sha256').update(source).digest('hex').slice(0, 24)
  let id = base
  for (let index = 2; used.has(id); index++) { const suffix = '-' + index; id = base.slice(0, 64 - suffix.length) + suffix }
  used.add(id)
  return id
}

function finalize(operation: CatalogOperation, base: Base | undefined, doc: Record<string, unknown>, items: CatalogPlanItem[], diff: CatalogChanges,
  limits: CatalogLimits, extra: Pick<CatalogPlan, 'uncollected' | 'preserved'> = {}): CatalogPlan {
  try {
    const text = JSON.stringify(doc, null, 2) + '\n'
    if (Buffer.byteLength(text) > limits.maxFileBytes) throw new Error('the catalog exceeds ' + formatByteLimit(limits.maxFileBytes))
    const user = parseCatalog(doc, 'planned catalog', 'user', limits)
    const reserved = bundledIds()
    for (const item of [...user.entries, ...user.groups]) if (reserved.has(item.id)) throw new Error('planned catalog shadows bundled id ' + item.id)
    const bundled = loadToolIndex()
    validateToolIndexCombination([...bundled.entries, ...user.entries], [...bundled.groups, ...user.groups], 'planned catalog')
    return { operation, document: text, items, changes: diff, ...(extra.uncollected === undefined ? {} : { uncollected: extra.uncollected }), ...(extra.preserved === undefined ? {} : { preserved: extra.preserved }) }
  } catch (error) {
    const reason = errorText(error)
    const refused = items.map(item => item.outcome === 'accepted' ? { ...item, outcome: 'refused' as const, reason } : item)
    return { operation, items: refused.length > 0 ? refused : [{ kind: operation === 'refresh' ? 'refresh' : 'flat', outcome: 'refused', reason }], changes: changes(), ...(extra.uncollected === undefined ? {} : { uncollected: extra.uncollected }), ...(extra.preserved === undefined ? {} : { preserved: extra.preserved }) }
  }
}

const prefixOverlap = (prefixes: readonly string[], existing: readonly string[]): string | undefined =>
  prefixes.find(prefix => existing.some(other => overlaps(prefix, other)))

/**
 * Full tolerant rebuild: every valid proposal row is admitted on its own. Targets still live but left
 * uncovered are reported as uncollected instead of rejecting the whole document; an existing host flat
 * entry for such a target is preserved unchanged. Targets no longer live are ordinary rebuild removals.
 */
export function planRebuild(previous: string | undefined, proposal: CatalogProposal, context: CatalogPlanContext): CatalogPlan {
  const limits = context.limits ?? DEFAULT_CATALOG_LIMITS
  const base = previous === undefined ? undefined : parseBase(previous, limits)
  const live = new Map(context.live.map(tool => [tool.name, tool]))
  const isIgnored = (name: string): boolean => matchesHostPrefix(name, context.ignoredPrefixes)
  const items: CatalogPlanItem[] = []
  const flatEntries = new Map<string, { name: string; description: string }>()
  const rawTools: unknown[] = base ? base.rawTools.filter(item => isRecord(item) && item.kind !== 'host') : []
  const rawGroups: Record<string, unknown>[] = []
  const prefixes: string[] = []
  const stamps: Record<string, string> = {}
  const used = new Set<string>(bundledIds())
  for (const raw of rawTools) if (isRecord(raw) && typeof raw.id === 'string') used.add(raw.id)
  let total = rawTools.length
  const changes = (): CatalogChanges => ({ added: [], updated: [], removed: [], groupsAdded: [], groupsChanged: [], groupsRemoved: [] })
  const diff = changes()
  const oldFlat = new Map((base?.entries ?? []).filter(entry => entry.kind === 'host').map(entry => [entry.executor, entry]))
  const preserveExisting = new Set(context.preserveExisting ?? [])
  const preserved: string[] = []
  const uncollected: string[] = []
  for (const entry of proposal.entries) {
    const refuse = (reason: string): void => { items.push({ kind: 'flat', target: entry.target, outcome: 'refused', reason }) }
    const tool = live.get(entry.target)
    if (!isCatalogText(entry.name, 80) || !isCatalogText(entry.description, 96)) { refuse('invalid text for ' + entry.target); continue }
    if (!tool) { refuse('target is not currently offered: ' + entry.target); continue }
    if (isIgnored(entry.target)) { refuse('ignored target cannot be added: ' + entry.target); continue }
    if (flatEntries.has(entry.target)) { refuse('duplicate flat target ' + entry.target); continue }
    if (total >= limits.maxEntries) { refuse('catalog has reached the ' + limits.maxEntries + '-entry limit'); continue }
    const old = oldFlat.get(entry.target)
    const oldRaw = old === undefined || base === undefined ? undefined : base.rawTools[base.entries.indexOf(old)]
    if (preserveExisting.has(entry.target) && old !== undefined && isRecord(oldRaw)) {
      rawTools.push(oldRaw)
      if (typeof oldRaw.id === 'string') used.add(oldRaw.id)
      if (base!.stamps[entry.target] !== undefined) stamps[entry.target] = base!.stamps[entry.target]!
      flatEntries.set(entry.target, { name: old.name, description: old.description })
      preserved.push(entry.target)
      total++
      items.push({ kind: 'flat', target: entry.target, outcome: 'preserved', reason: 'existing entry kept because its refreshed label was not accepted' })
      continue
    }
    const id = nextId(entry.target, 'flat', used)
    rawTools.push({ id, name: entry.name, description: entry.description, kind: 'host', target: entry.target })
    stamps[entry.target] = tool.fingerprint
    flatEntries.set(entry.target, { name: entry.name, description: entry.description })
    total++
    items.push({ kind: 'flat', target: entry.target, outcome: 'accepted' })
  }
  for (const group of proposal.groups) {
    const refuse = (reason: string): void => { items.push({ kind: 'group', groupName: group.name, outcome: 'refused', reason }) }
    if (!isCatalogText(group.name, 80) || !isCatalogText(group.description, 96)) { refuse('invalid group text: ' + group.name); continue }
    if (!Array.isArray(group.prefixes) || group.prefixes.length === 0 || group.prefixes.some(prefix => !isHostToolPrefix(prefix))) { refuse('invalid group prefixes: ' + group.name); continue }
    if (group.prefixes.some((prefix, index) => group.prefixes.some((other, otherIndex) => index !== otherIndex && overlaps(prefix, other)))) { refuse('group prefixes overlap: ' + group.name); continue }
    const conflict = prefixOverlap(group.prefixes, prefixes)
    if (conflict !== undefined) { refuse('group prefix ' + conflict + ' overlaps another group'); continue }
    const flatConflict = [...flatEntries.keys()].find(target => group.prefixes.some(prefix => target.startsWith(prefix)))
    if (flatConflict !== undefined) { refuse('group prefix matches flat host target ' + flatConflict); continue }
    if (total >= limits.maxEntries) { refuse('catalog has reached the ' + limits.maxEntries + '-entry limit'); continue }
    const id = nextId(group.name + '|' + group.prefixes[0], 'group', used)
    rawGroups.push({ id, name: group.name, description: group.description, prefixes: [...group.prefixes] })
    prefixes.push(...group.prefixes)
    total++
    items.push({ kind: 'group', groupId: id, groupName: group.name, outcome: 'accepted' })
  }
  for (const name of [...live.keys()].filter(name => !isIgnored(name))) {
    if (flatEntries.has(name) || prefixes.some(prefix => name.startsWith(prefix))) continue
    const old = oldFlat.get(name)
    const rawIndex = old === undefined ? -1 : base!.entries.indexOf(old)
    const oldRaw = rawIndex >= 0 ? base!.rawTools[rawIndex] : undefined
    if (old !== undefined && isRecord(oldRaw) && total < limits.maxEntries) {
      rawTools.push(oldRaw)
      if (typeof oldRaw.id === 'string') used.add(oldRaw.id)
      if (base!.stamps[name] !== undefined) stamps[name] = base!.stamps[name]!
      total++
      preserved.push(name)
      items.push({ kind: 'flat', target: name, outcome: 'preserved', reason: 'existing entry kept because the rebuilt proposal did not cover it' })
    } else {
      uncollected.push(name)
      items.push({ kind: 'flat', target: name, outcome: 'uncollected', reason: 'not covered by the accepted rebuilt proposal' })
    }
  }
  for (const [target, meta] of flatEntries) {
    const old = oldFlat.get(target)
    if (!old) diff.added.push(target)
    else if (old.name !== meta.name || old.description !== meta.description) diff.updated.push(target)
  }
  for (const target of oldFlat.keys()) if (!flatEntries.has(target) && !preserved.includes(target)) diff.removed.push(target)
  const oldGroups = new Map((base?.groups ?? []).map(group => [group.id, group]))
  for (const raw of rawGroups) {
    const id = raw.id as string, name = raw.name as string, description = raw.description as string, groupPrefixes = raw.prefixes as string[]
    const old = oldGroups.get(id)
    if (!old) { diff.groupsAdded.push(id); continue }
    if (old.name !== name || old.description !== description || old.prefixes.join('\0') !== groupPrefixes.join('\0')) diff.groupsChanged.push(id)
    oldGroups.delete(id)
  }
  diff.groupsRemoved.push(...oldGroups.keys())
  const doc: Record<string, unknown> = { ...(base?.raw ?? {}), version: 3, tools: rawTools, groups: rawGroups, opsToolRevisions: stamps }
  return finalize('rebuild', base, doc, items, diff, limits, { uncollected, preserved })
}
