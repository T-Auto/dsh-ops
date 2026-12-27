/** Pure planning helpers shared by the catalog maintainer. */
import { createHash } from 'node:crypto'
import type { CatalogProposal, LiveTool } from './catalog-model.js'
import type { ResolvedCatalog } from './catalog-maintainer-types.js'
import type { ModelRoute } from './catalog-route.js'

export const CATALOG_CHANGED = 'Catalog or tools changed during the model call'
export const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
export const modelKey = (route: ModelRoute): string => route.provider + '\0' + route.model

/** Digest of every input a catalog operation plans against; a model reply is stale when this changes. */
export function catalogRevision(cfg: ResolvedCatalog, raw: string | undefined, live: readonly LiveTool[]): string {
  return createHash('sha256').update(JSON.stringify({ target: cfg.target?.absolute, configured: cfg.configured, ignored: cfg.ignored, pinned: cfg.pinned, raw: raw ?? null, live: live.map(tool => [tool.name, tool.fingerprint]) })).digest('hex')
}
const PERMANENT = /^(Invalid catalog proposal|Invalid catalog layout proposal|The catalog layout answer|The proposal must cover|The catalog proposal was not valid JSON|No complete catalog proposal received|Unexpected tool call|the proposal contains|the proposal must be|entries must|groups must|each entry|each group|duplicate target|entry name|entry description|group name|group description|group prefix|overlapping group|refresh may)/u
export const isPermanent = (error: unknown): boolean => PERMANENT.test(errorText(error))

/** The host tools service could not be enumerated at all, as opposed to enumerating to an empty set. */
export class CatalogEnumerationError extends Error {
  readonly unavailable: boolean
  constructor(message: string, unavailable: boolean) { super(message); this.name = 'CatalogEnumerationError'; this.unavailable = unavailable }
}
export const hasProposal = (proposal: CatalogProposal): boolean => proposal.entries.length > 0 || proposal.groups.length > 0

/** Original tokens not covered by any accepted flat entry or group prefix of one model answer. */
export function uncoveredTools<T extends { name: string }>(batch: readonly T[], proposal: CatalogProposal): T[] {
  const entries = new Set(proposal.entries.map(entry => entry.target))
  const prefixes = proposal.groups.flatMap(group => group.prefixes)
  return batch.filter(tool => !entries.has(tool.name) && !prefixes.some(prefix => tool.name.startsWith(prefix)))
}
export function mergeProposals(first: CatalogProposal, second: CatalogProposal): CatalogProposal {
  return { entries: [...first.entries, ...second.entries], groups: [...first.groups, ...second.groups] }
}
