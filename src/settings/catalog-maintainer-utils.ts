/** Pure planning helpers shared by the catalog maintainer. */
import { createHash } from 'node:crypto'
import type { LiveTool } from './catalog-model.js'
import type { ResolvedCatalog } from './catalog-maintainer-types.js'

export const CATALOG_CHANGED = 'Catalog or tools changed during the model call'
export const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Digest of every input a catalog operation plans against; a model reply is stale when this changes. */
export function catalogRevision(cfg: ResolvedCatalog, raw: string | undefined, live: readonly LiveTool[]): string {
  return createHash('sha256').update(JSON.stringify({ target: cfg.target?.absolute, configured: cfg.configured, ignored: cfg.ignored, pinned: cfg.pinned, raw: raw ?? null, live: live.map(tool => [tool.name, tool.fingerprint]) })).digest('hex')
}

/** The host tools service could not be enumerated at all, as opposed to enumerating to an empty set. */
export class CatalogEnumerationError extends Error {
  readonly unavailable: boolean
  constructor(message: string, unavailable: boolean) { super(message); this.name = 'CatalogEnumerationError'; this.unavailable = unavailable }
}
