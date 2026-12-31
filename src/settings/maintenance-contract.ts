import type { WizardChoice } from './wizard-contract.js'
import { parseWizardChoice } from './wizard-contract.js'

interface MaintenanceBase { revision: string }
/** One explicit model batch: route, draft, and optional retry of failed targets. */
export interface MaintenanceBatchRequest extends MaintenanceBase {
  route: WizardChoice
  draft: string
  retry?: string[]
  prune?: false
}
/** One explicit cleanup of cataloged host targets the registry no longer lists. */
export interface MaintenancePruneRequest extends MaintenanceBase { prune: true }
export type MaintenanceRequest = MaintenanceBatchRequest | MaintenancePruneRequest
export interface MaintenanceReport {
  success: string[]
  failed: string[]
  unverified: string[]
  removed?: string[]
  remaining: number
  saved: boolean
  problem?: string
}

export function parseMaintenance(value: unknown): MaintenanceRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a maintenance request')
  const { route, draft, revision, retry, prune } = value as Record<string, unknown>
  if (Object.keys(value).some(key => !['route', 'draft', 'revision', 'retry', 'prune'].includes(key))
    || typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision)
    || (prune !== undefined && typeof prune !== 'boolean')
    || (retry !== undefined && (!Array.isArray(retry) || !retry.length || retry.length > 256
      || retry.some(name => typeof name !== 'string' || name.length > 64)))) throw new Error('Invalid maintenance request')
  if (prune === true) {
    if (route !== undefined || draft !== undefined || retry !== undefined) throw new Error('Invalid maintenance request')
    return { revision, prune: true }
  }
  if (typeof draft !== 'string' || !draft.trim() || draft.length > 2048) throw new Error('Invalid maintenance request')
  return { route: parseWizardChoice(route), draft, revision, ...(retry ? { retry } : {}) }
}
