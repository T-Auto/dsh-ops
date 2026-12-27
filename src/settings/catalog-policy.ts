/** Operator permission for background auto-maintenance and its internal state path. */
import fs from 'node:fs'
import path from 'node:path'
import { writeCatalogAtomic } from './wizard-file.js'

export const CATALOG_POLICY_FILE = path.join('dsh-ops', 'catalog-policy.json')
export const CATALOG_VERSIONS_DIR = path.join('dsh-ops', 'catalog-versions')

/** Auto maintenance is opt-in: missing, unreadable or non-boolean data means off. */
export function readAutoMaintenance(home: string): boolean {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(home, CATALOG_POLICY_FILE), 'utf8')) as { autoMaintenance?: unknown }
    return value.autoMaintenance === true
  } catch { return false }
}

/** Persist the global permission; a write failure never changes the running policy. */
export function writeAutoMaintenance(home: string, enabled: boolean): string | undefined {
  try {
    writeCatalogAtomic(path.join(home, CATALOG_POLICY_FILE), JSON.stringify({ version: 1, autoMaintenance: enabled }, null, 2) + '\n', home)
    return undefined
  } catch (error) { return 'the automatic maintenance policy could not be saved: ' + (error instanceof Error ? error.message : String(error)) }
}
