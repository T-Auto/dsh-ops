import { isHostToolName, matchesHostPrefix, memberSelectionKey } from './tool-index.js'
import type { IndexedGroup, IndexedTool, ToolIndex } from './tool-index.js'
import { LOCK_ALWAYS_VISIBLE, LOCK_CORE_OFFICIAL_TOOLS, LOCK_RESTORED_OFFICIAL_TOOLS } from './surface-lock.js'

/** Host tools already fixed on the visible surface; groups must never fold them. */
const RESERVED_FOR_GROUPS: ReadonlySet<string> = new Set([
  ...LOCK_ALWAYS_VISIBLE, ...LOCK_CORE_OFFICIAL_TOOLS, ...LOCK_RESTORED_OFFICIAL_TOOLS, 'run_code',
])

/** One live host definition considered for group membership. */
export interface HostToolCandidate { name: string; description: string }

/** One concrete, currently selectable member of a group. */
export interface GroupMember {
  group: IndexedGroup
  target: string
  key: string
  name: string
  description: string
  prefix: string
}

/** Whether a host tool name may be folded into a group at all. */
export function groupMemberEligible(name: string): boolean {
  return isHostToolName(name) && !RESERVED_FOR_GROUPS.has(name)
}

/** Literal prefix match: the first matching prefix of one candidate, if any. */
export function matchingGroupPrefix(group: IndexedGroup, name: string): string | undefined {
  return group.prefixes.find(prefix => matchesHostPrefix(name, [prefix]))
}

/** Bound one live host description for a search result. */
export function summarizeHostDescription(text: string, fallback: string, limit = 160): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  const source = flat || fallback
  const points = [...source]
  return points.length <= limit ? source : points.slice(0, limit).join('').trim() + '\u2026'
}

/**
 * Resolve the current members of one group from live host definitions.
 *
 * Pinned targets are excluded here as well as by the wizard: an explicit pin
 * is a flat/visible decision, not a group membership. The caller has already
 * filtered the candidates to the tools this agent scope currently permits.
 */
export function resolveGroupMembers(group: IndexedGroup, candidates: readonly HostToolCandidate[],
  pinned?: ReadonlySet<string>, ignored?: readonly string[]): GroupMember[] {
  const members: GroupMember[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (seen.has(candidate.name) || !groupMemberEligible(candidate.name) || pinned?.has(candidate.name)) continue
    if (ignored !== undefined && matchesHostPrefix(candidate.name, ignored)) continue
    const prefix = matchingGroupPrefix(group, candidate.name)
    if (prefix === undefined) continue
    const key = memberSelectionKey(group.id, candidate.name)
    // A key over the 80-character selection limit is not selectable; leave it out
    // rather than publish a result the model could never redeem.
    if (key === undefined) continue
    seen.add(candidate.name)
    members.push({ group, target: candidate.name, key, name: candidate.name,
      description: candidate.description, prefix })
  }
  return members.sort((left, right) => left.target.localeCompare(right.target))
}

/** The public shape of one discovery search result. */
export type CatalogMatch =
  | { kind: 'executor' | 'host'; id: string; name: string; description: string; executor: string }
  | { kind: 'group'; id: string; name: string; description: string; prefixes: string[]; memberCount: number }
  | { kind: 'group-member'; id: string; name: string; description: string; executor: string; groupId: string; prefix: string }

export interface CatalogSearchOptions {
  /** Whether one flat catalog entry is currently selectable. */
  entryAvailable?: (entry: IndexedTool) => boolean
  /** Current members of one group, already filtered by scope and host permission. */
  membersFor: (group: IndexedGroup) => readonly GroupMember[]
}

function score(text: string, terms: readonly string[]): number {
  return terms.reduce((total, term) => total + (text.includes(term) ? 1 : 0), 0)
}

/**
 * Search flat entries, group entries and live group members in one ranked pool.
 *
 * Members inherit their group's searchable text so a group keyword returns both
 * the group entry and its concrete members in one step. The result limit is the
 * same as the flat directory search and is never multiplied by grouping;
 * unavailable entries never consume a slot.
 */
export function searchToolCatalog(index: ToolIndex, query: string, limit: number,
  options: CatalogSearchOptions): CatalogMatch[] {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const ranked: { match: CatalogMatch; score: number }[] = []
  for (const entry of index.entries) {
    if (options.entryAvailable && !options.entryAvailable(entry)) continue
    const text = (entry.id + ' ' + entry.name + ' ' + entry.description + ' ' + entry.executor).toLocaleLowerCase()
    const value = score(text, terms)
    if (value > 0) ranked.push({ score: value,
      match: { kind: entry.kind, id: entry.id, name: entry.name, description: entry.description, executor: entry.executor } })
  }
  for (const group of index.groups) {
    const members = options.membersFor(group)
    const groupText = (group.id + ' ' + group.name + ' ' + group.description + ' ' + group.prefixes.join(' ')).toLocaleLowerCase()
    const groupScore = score(groupText, terms)
    if (groupScore > 0) ranked.push({ score: groupScore,
      match: { kind: 'group', id: group.id, name: group.name, description: group.description,
        prefixes: [...group.prefixes], memberCount: members.length } })
    for (const member of members) {
      const memberText = (member.name + ' ' + member.description + ' ' + groupText).toLocaleLowerCase()
      const value = score(memberText, terms)
      if (value <= 0) continue
      ranked.push({ score: value,
        match: { kind: 'group-member', id: member.key, name: member.name,
          description: summarizeHostDescription(member.description, member.name),
          executor: member.target, groupId: group.id, prefix: member.prefix } })
    }
  }
  // On a tie, surface the group entry before its members: the same keyword that
  // names the group also matches every member through their inherited group text,
  // and the operator should see the group's count/prefixes before concrete rows.
  const groupFirst = (match: CatalogMatch): number => match.kind === 'group' ? 0 : 1
  ranked.sort((left, right) => right.score - left.score || groupFirst(left.match) - groupFirst(right.match)
    || left.match.id.localeCompare(right.match.id))
  const count = Math.max(1, Math.min(limit, 16))
  return ranked.slice(0, count).map(item => item.match)
}
