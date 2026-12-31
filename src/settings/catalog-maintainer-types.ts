/** Shared types for the catalog generator. */
import type { CatalogLimits } from '../ptc/tool-index.js'
import type { Context } from '../host/types.js'
import type { CatalogLlm } from './catalog-model.js'
import type { CatalogCommitResult } from './catalog-store.js'
import type { CatalogTarget } from './wizard-file.js'

export interface CatalogToolRegistry {
  definitions?(): readonly { name: string; description?: string; parameters?: unknown; plugin?: unknown; pluginName?: unknown }[]
  getAll?(): readonly { name: string; description?: string; parameters?: unknown; plugin?: unknown; pluginName?: unknown }[]
  registered?: unknown
  registrations?: { getAll?(): readonly { name: string; description?: string }[] }
}
export interface CatalogSettings { update(namespace: string, value: unknown): Promise<unknown> }
export interface CatalogMaintainerOptions {
  context: Context
  config?: () => unknown
  env?: NodeJS.ProcessEnv
  now?: () => number
  timeoutMs?: number
  llm?: () => CatalogLlm | undefined
  tools?: () => CatalogToolRegistry | undefined
  settings?: () => CatalogSettings | undefined
  emit?: (absolute: string) => void
}
export type CatalogOperationResult = CatalogCommitResult | { status: 'busy' | 'unavailable'; message?: string }
export interface ResolvedCatalog { limits?: CatalogLimits; enabled: boolean; rowEnabled: boolean; dynamic: boolean; configured: boolean; target?: CatalogTarget; ignored: string[]; pinned: string[]; reason?: string }
