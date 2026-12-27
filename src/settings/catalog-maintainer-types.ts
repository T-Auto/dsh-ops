/** Shared front-half types for CatalogMaintainer; kept apart to respect the file-size gate. */
import type { Context } from '../host/types.js'
import type { CatalogLlm, LiveTool } from './catalog-model.js'
import type { CatalogCommitResult } from './catalog-store.js'
import type { CatalogCountsView, CatalogLastSuccessView, CatalogProgressView, CatalogRecordView } from './catalog-contract.js'
import type { ModelRoute } from './catalog-route.js'
import type { Candidate } from './maintenance-batch.js'
import type { verifyBindings } from './maintenance-verify.js'
import type { CatalogTarget } from './wizard-file.js'
import type { parseCatalog } from '../ptc/tool-index.js'

export interface CatalogToolRegistry {
  definitions?(): readonly { name: string; description?: string; parameters?: unknown; plugin?: unknown; pluginName?: unknown }[]
  getAll?(): readonly { name: string; description?: string; parameters?: unknown; plugin?: unknown; pluginName?: unknown }[]
  setHosts?: unknown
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
  debounceMs?: number
  localCheckMs?: number
  rebuildMs?: number
  retryDelays?: readonly number[]
  bindingVerifier?: typeof verifyBindings
}
export interface CatalogFailure { target?: string; reason: string }
export interface CatalogMaintenanceStatus {
  pending: string[]
  stale: string[]
  orphaned: string[]
  autoMaintenance: boolean
  busy?: string
  progress?: CatalogProgressView
  paused?: string
  failures: CatalogFailure[]
  counts?: CatalogCountsView
  lastSuccess?: CatalogLastSuccessView
  records: CatalogRecordView[]
  route?: ModelRoute
}
export interface CatalogModelOption { key: string; provider: string; model: string; label: string }
export interface CatalogModelsView { status: 'completed' | 'unavailable'; models: CatalogModelOption[]; note?: string; selected?: string; target?: string; problem?: string }
export type CatalogOperationResult = CatalogCommitResult | { status: 'busy' | 'unavailable'; message?: string }
export interface HostModelCatalogModel { id: string; name?: string }
export interface HostModelCatalogGroup { id: string; name?: string; models: readonly HostModelCatalogModel[] }
export interface HostModelCatalogFailure { id?: string; name?: string; message: string }
export interface HostModelCatalog { groups: readonly HostModelCatalogGroup[]; failures?: readonly HostModelCatalogFailure[] }
export interface HostModelCatalogService { catalog(): Promise<HostModelCatalog> }
export interface ResolvedCatalog { enabled: boolean; rowEnabled: boolean; dynamic: boolean; configured: boolean; target?: CatalogTarget; ignored: string[]; pinned: string[]; reason?: string }
export interface Snapshot { raw?: string; revision: string; entries: ReturnType<typeof parseCatalog>['entries']; groups: ReturnType<typeof parseCatalog>['groups']; live: LiveTool[]; pending: Candidate[]; stale: { target: string; name: string; description: string }[]; orphaned: string[] }
