/** Pure catalog planner: the single authority producing a complete next document from a proposal. */
import { createHash } from 'node:crypto'
import { isCatalogText, isHostToolPrefix, isIndexedToolId, loadToolIndex, matchesHostPrefix, MAX_ENTRIES, MAX_FILE_BYTES, parseCatalog, validateToolIndexCombination } from '../ptc/tool-index.js'
import type { CatalogProposal, GroupProposal, LiveTool } from './catalog-model.js'

export type CatalogOperation = 'extend' | 'refresh' | 'rebuild'
export interface CatalogPlanContext {
  live: readonly LiveTool[]
  ignoredPrefixes: readonly string[]
  pinned: readonly string[]
  /** Rebuild targets whose new label failed: an accepted flat row reuses the old raw entry and stamp. */
  preserveExisting?: readonly string[]
  /** Manual retry: allow these existing flat targets to refresh even when their live definition is unchanged. */
  refreshUnchanged?: readonly string[]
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

function parseBase(previous: string | undefined): Base {
  const raw = previous === undefined ? { version: 3, tools: [] } : JSON.parse(previous) as Record<string, unknown>
  if (!isRecord(raw)) throw new Error('existing catalog must be an object')
  const doc = parseCatalog(raw, 'existing catalog', 'user')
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
  extra: Pick<CatalogPlan, 'uncollected' | 'preserved'> = {}): CatalogPlan {
  try {
    const text = JSON.stringify(doc, null, 2) + '\n'
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new Error('the catalog exceeds 256 KiB')
    const user = parseCatalog(doc, 'planned catalog', 'user')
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

const refusedAll = (operation: CatalogOperation, proposal: CatalogProposal, reason: string): CatalogPlan => ({
  operation,
  items: [
    ...proposal.entries.map(entry => ({ kind: 'flat' as const, target: entry.target, outcome: 'refused' as const, reason })),
    ...proposal.groups.map(group => ({ kind: 'group' as const, groupName: group.name, outcome: 'refused' as const, reason })),
  ],
  changes: changes(),
})

const prefixOverlap = (prefixes: readonly string[], existing: readonly string[]): string | undefined =>
  prefixes.find(prefix => existing.some(other => overlaps(prefix, other)))

/** Append-only incremental admission for pending host tools. */
export function planExtend(previous: string | undefined, proposal: CatalogProposal, context: CatalogPlanContext): CatalogPlan {
  const base = parseBase(previous)
  const used = new Set([...bundledIds(), ...base.entries.map(entry => entry.id), ...base.groups.map(group => group.id)])
  const live = new Map(context.live.map(tool => [tool.name, tool]))
  const rawTools = [...base.rawTools]
  const rawGroups = [...base.rawGroups]
  const stamps = { ...base.stamps }
  const existingFlat = new Set(base.entries.filter(entry => entry.kind === 'host').map(entry => entry.executor))
  const existingPrefixes = base.groups.flatMap(group => [...group.prefixes])
  const acceptedFlat = new Set<string>()
  const acceptedPrefixes: string[] = []
  const items: CatalogPlanItem[] = []
  const diff = changes()
  let total = base.entries.length + base.groups.length
  const isIgnored = (name: string): boolean => matchesHostPrefix(name, context.ignoredPrefixes)
  for (const entry of proposal.entries) {
    const refuse = (reason: string): void => { items.push({ kind: 'flat', target: entry.target, outcome: 'refused', reason }) }
    const tool = live.get(entry.target)
    if (!isCatalogText(entry.name, 80) || !isCatalogText(entry.description, 96)) { refuse('entry text is invalid'); continue }
    if (!tool) { refuse('target is not a currently offered host tool'); continue }
    if (isIgnored(entry.target)) { refuse('target is excluded by ignoredHostTools'); continue }
    if (existingFlat.has(entry.target)) { refuse('target already has a flat entry; extend cannot modify existing entries'); continue }
    if (acceptedFlat.has(entry.target)) { refuse('target is repeated'); continue }
    if (matchesHostPrefix(entry.target, [...existingPrefixes, ...acceptedPrefixes])) { refuse('target is already covered by a group prefix'); continue }
    if (total >= MAX_ENTRIES) { refuse('catalog has reached the 256-entry limit'); continue }
    const id = nextId(entry.target, 'flat', used)
    rawTools.push({ id, name: entry.name, description: entry.description, kind: 'host', target: entry.target })
    stamps[entry.target] = tool.fingerprint
    acceptedFlat.add(entry.target)
    total++
    diff.added.push(entry.target)
    items.push({ kind: 'flat', target: entry.target, outcome: 'accepted' })
  }
  for (const group of proposal.groups) {
    const refuse = (reason: string): void => { items.push({ kind: 'group', groupName: group.name, outcome: 'refused', reason }) }
    if (!isCatalogText(group.name, 80) || !isCatalogText(group.description, 96)) { refuse('group text is invalid'); continue }
    if (!Array.isArray(group.prefixes) || group.prefixes.length === 0 || group.prefixes.some(prefix => !isHostToolPrefix(prefix))) { refuse('group prefixes are invalid'); continue }
    if (group.prefixes.some((prefix, index) => group.prefixes.some((other, otherIndex) => index !== otherIndex && overlaps(prefix, other)))) { refuse('group prefixes overlap each other'); continue }
    const conflict = prefixOverlap(group.prefixes, [...existingPrefixes, ...acceptedPrefixes])
    if (conflict !== undefined) { refuse('prefix overlaps existing group prefix ' + conflict); continue }
    const flatConflict = [...existingFlat, ...acceptedFlat].find(target => group.prefixes.some(prefix => target.startsWith(prefix)))
    if (flatConflict !== undefined) { refuse('prefix matches flat host target ' + flatConflict); continue }
    if (!group.prefixes.some(prefix => context.live.some(tool => tool.name.startsWith(prefix)))) { refuse('group prefix matches no currently offered host tool'); continue }
    if (total >= MAX_ENTRIES) { refuse('catalog has reached the 256-entry limit'); continue }
    const id = nextId(group.name + '|' + group.prefixes[0], 'group', used)
    rawGroups.push({ id, name: group.name, description: group.description, prefixes: [...group.prefixes] })
    acceptedPrefixes.push(...group.prefixes)
    total++
    diff.groupsAdded.push(id)
    items.push({ kind: 'group', groupId: id, groupName: group.name, outcome: 'accepted' })
  }
  if (!items.some(item => item.outcome === 'accepted')) return { operation: 'extend', items, changes: changes() }
  const version = base.raw.version === 3 || rawGroups.length > 0 ? 3 : 2
  const doc: Record<string, unknown> = { ...base.raw, version, tools: rawTools }
  if (version === 3) doc.groups = rawGroups; else delete doc.groups
  if (Object.keys(stamps).length > 0) doc.opsToolRevisions = stamps
  return finalize('extend', base, doc, items, diff)
}

/** Metadata-only refresh for existing flat host entries with drifted live definitions. */
export function planRefresh(previous: string, proposal: CatalogProposal, context: CatalogPlanContext): CatalogPlan {
  const base = parseBase(previous)
  const live = new Map(context.live.map(tool => [tool.name, tool]))
  const baseRawTools = [...base.rawTools]
  const rawTools = [...baseRawTools]
  const stamps = { ...base.stamps }
  const items: CatalogPlanItem[] = []
  const diff = changes()
  const updated = new Set<string>()
  for (const group of proposal.groups) items.push({ kind: 'group', groupName: group.name, outcome: 'refused', reason: 'refresh cannot create or change groups' })
  const isIgnored = (name: string): boolean => matchesHostPrefix(name, context.ignoredPrefixes)
  for (const entry of proposal.entries) {
    const refuse = (reason: string): void => { items.push({ kind: 'refresh', target: entry.target, outcome: 'refused', reason }) }
    if (!isCatalogText(entry.name, 80) || !isCatalogText(entry.description, 96)) { refuse('entry text is invalid'); continue }
    const index = base.entries.findIndex(item => item.kind === 'host' && item.executor === entry.target)
    if (index < 0) { refuse('target is not an existing flat host entry'); continue }
    const tool = live.get(entry.target)
    if (!tool) { refuse('target is not currently registered'); continue }
    if (isIgnored(entry.target)) { refuse('target is excluded by ignoredHostTools'); continue }
    if (updated.has(entry.target)) { refuse('target is repeated'); continue }
    if (stamps[entry.target] === tool.fingerprint && !context.refreshUnchanged?.includes(entry.target)) { refuse('target definition has not changed'); continue }
    const rawIndex = base.entries.indexOf(base.entries[index])
    const raw = baseRawTools[rawIndex]
    if (!isRecord(raw)) { refuse('existing entry cannot be updated'); continue }
    rawTools[rawIndex] = { ...raw, name: entry.name, description: entry.description }
    stamps[entry.target] = tool.fingerprint
    updated.add(entry.target)
    diff.updated.push(entry.target)
    items.push({ kind: 'refresh', target: entry.target, outcome: 'accepted' })
  }
  if (updated.size === 0) return { operation: 'refresh', items, changes: changes() }
  const doc: Record<string, unknown> = { ...base.raw, tools: rawTools, opsToolRevisions: stamps }
  if (base.raw.version !== 3) delete doc.groups
  return finalize('refresh', base, doc, items, diff)
}

/**
 * Full tolerant rebuild: every valid proposal row is admitted on its own. Targets still live but left
 * uncovered are reported as uncollected instead of rejecting the whole document; an existing host flat
 * entry for such a target is preserved unchanged. Targets no longer live are ordinary rebuild removals.
 */
export function planRebuild(previous: string | undefined, proposal: CatalogProposal, context: CatalogPlanContext): CatalogPlan {
  const base = previous === undefined ? undefined : parseBase(previous)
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
    if (total >= MAX_ENTRIES) { refuse('catalog has reached the 256-entry limit'); continue }
    const old = oldFlat.get(entry.target)
    const oldRaw = old === undefined || base === undefined ? undefined : base.rawTools[base.entries.indexOf(old)]
    if (preserveExisting.has(entry.target) && old !== undefined && isRecord(oldRaw)) {
      rawTools.push(oldRaw)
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
    if (total >= MAX_ENTRIES) { refuse('catalog has reached the 256-entry limit'); continue }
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
    if (old !== undefined && isRecord(oldRaw) && total < MAX_ENTRIES) {
      rawTools.push(oldRaw)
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
  return finalize('rebuild', base, doc, items, diff, { uncollected, preserved })
}