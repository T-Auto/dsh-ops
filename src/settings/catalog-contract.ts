/** Browser-safe catalog maintenance wire types and strict parsers. */
import type { RemoteResult } from '../host/types.js'

export interface CatalogRoute { provider: string; model: string }
export interface CatalogFailureView { target?: string; reason: string }
export interface CatalogProgressView {
  phase: 'rebuild' | 'layout' | 'extend' | 'refresh'
  batchIndex: number
  batchTotal: number
  batchSize: number
  processed: number
  total: number
  startedAt: number
}
export interface CatalogCountsView { tools: number; groups: number }
export interface CatalogLastSuccessView {
  at: number
  kind: 'rebuild' | 'extend' | 'refresh'
  added?: number
  changed?: number
}
export interface CatalogVersionView {
  type: 'version'
  id: string
  at: number
  kind: 'rebuild' | 'extend' | 'refresh'
  added?: number
  changed?: number
  current: boolean
  restorable: boolean
}
export interface CatalogHistoryFailureView { type: 'failure'; id: string; at: number; key: string; reason: string }
export interface CatalogSwitchRecordView {
  type: 'switch'
  id: string
  at: number
  fromVersionId?: string
  toVersionId: string
  toAt: number
  toKind: 'rebuild' | 'extend' | 'refresh'
}
export interface CatalogNoticeView {
  type: 'notice'
  id: string
  at: number
  kind: 'rebuild'
  summary: string
  manualEdits: boolean
  backup?: string
  undoable: boolean
  undoneAt?: number
}
export type CatalogRecordView = CatalogVersionView | CatalogHistoryFailureView | CatalogSwitchRecordView | CatalogNoticeView
export interface CatalogMaintenanceStatus {
  pending: string[]
  stale: string[]
  orphaned: string[]
  autoMaintenance: boolean
  busy?: string
  progress?: CatalogProgressView
  paused?: string
  failures: CatalogFailureView[]
  counts?: CatalogCountsView
  lastSuccess?: CatalogLastSuccessView
  records: CatalogRecordView[]
  route?: CatalogRoute
}
export interface CatalogModelOption { key: string; provider: string; model: string; label: string }
export interface CatalogModelsView {
  status: 'completed' | 'unavailable'
  models: CatalogModelOption[]
  note?: string
  selected?: string
  target?: string
  problem?: string
}
export interface CatalogActionResult {
  status: 'written' | 'stale' | 'failed' | 'busy' | 'unavailable'
  message?: string
  stateError?: string
}
export function parseCatalogRoute(value: unknown): CatalogRoute {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a model route')
  const record = value as Record<string, unknown>
  if (Object.keys(value).some(key => key !== 'provider' && key !== 'model')
    || typeof record.provider !== 'string' || !record.provider.trim() || record.provider.length > 200
    || typeof record.model !== 'string' || !record.model.trim() || record.model.length > 200) throw new Error('Expected a valid provider and model')
  return { provider: record.provider, model: record.model }
}
export function parseCatalogVersionId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/u.test(value)) throw new Error('Expected a catalog version id')
  return value
}
export function parseCatalogAutoMaintenance(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected a boolean maintenance switch')
  return value
}
export interface CatalogRemote {
  catalogStatus(): Promise<RemoteResult<CatalogMaintenanceStatus>>
  catalogModels(): Promise<RemoteResult<CatalogModelsView>>
  catalogRememberRoute(route: CatalogRoute): Promise<RemoteResult<CatalogModelsView>>
  catalogRebuild(): Promise<RemoteResult<CatalogActionResult>>
  catalogRetryFailed(): Promise<RemoteResult<CatalogMaintenanceStatus>>
  catalogRestoreVersion(versionId: string): Promise<RemoteResult<CatalogActionResult>>
  catalogUndoRebuild(): Promise<RemoteResult<CatalogActionResult>>
  catalogSetAutoMaintenance(enabled: boolean): Promise<RemoteResult<CatalogMaintenanceStatus>>
}
