import path from 'node:path'
import { isHostToolName, normalizeHostPrefix, MAX_CATALOG_BYTES, MAX_CATALOG_ENTRIES, MAX_ENTRIES, MIN_CATALOG_BYTES, MIN_CATALOG_ENTRIES } from './tool-index.js'
import { FILE_TOOLS, PTC_TOOLS, PTC_RESIDENT_TOOLS } from '../capabilities/registry.js'
export { PTC_RESIDENT_TOOLS } from '../capabilities/registry.js'
import type { FileToolName, PtcToolName } from '../capabilities/registry.js'
import { migrateRawNames } from '../settings/alias.js'
export type ApiName = FileToolName | PtcToolName
export const PTC_LOADABLE_TOOLS: readonly ApiName[] = [...FILE_TOOLS, ...PTC_TOOLS].filter(tool => !PTC_RESIDENT_TOOLS.includes(tool))
/** The explicit first-round disclosure tier of a PTC row (#986/#979). */
export type DisclosurePolicy = 'on-demand' | 'full'
export interface PtcConfig { binaryPath?: string; required: boolean; allowedTools: ApiName[]; alwaysLoaded: ApiName[]; disclosurePolicy?: DisclosurePolicy; toolIndexFile?: string; pinnedHostTools?: string[]; ignoredHostTools?: string[]; maxCatalogEntries?: number; maxCatalogBytes?: number }
// parsePtcConfig always fills disclosurePolicy; a slice that omits the key keeps
// the legacy on-demand default. The builtin plan carries the parsed value since
// D3; the custom integration path passes the key through since D4 (#988).
export function parsePtcConfig(raw: unknown = {}): PtcConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('PTC config must be an object')
  const input = raw as Record<string, unknown>
  for (const key of Object.keys(input)) if (!['binaryPath', 'required', 'allowedTools', 'alwaysLoaded', 'disclosurePolicy', 'toolIndexFile', 'pinnedHostTools', 'ignoredHostTools', 'maxCatalogEntries', 'maxCatalogBytes'].includes(key)) throw new Error('Unknown PTC config key: ' + key)
  if (input.binaryPath !== undefined && typeof input.binaryPath !== 'string') throw new Error('binaryPath must be a string')
  if (input.toolIndexFile !== undefined && (typeof input.toolIndexFile !== 'string' || input.toolIndexFile.trim() !== input.toolIndexFile || !input.toolIndexFile)) throw new Error('toolIndexFile must be a non-empty relative path under the DSH home')
  if (typeof input.toolIndexFile === 'string' && (path.isAbsolute(input.toolIndexFile) || path.win32.isAbsolute(input.toolIndexFile) || /^[A-Za-z]:/.test(input.toolIndexFile) || input.toolIndexFile.split(/[\\/]/).includes('..'))) throw new Error('toolIndexFile must stay under the DSH home')
  if (input.required !== undefined && typeof input.required !== 'boolean') throw new Error('required must be boolean')
  // The default 'on-demand' is the legacy path; 'full' is a distinct explicit
  // opt-in (#979 §4) — no upgrade, save or switch may pick it for the user.
  const policy = input.disclosurePolicy
  if (policy !== undefined && (typeof policy !== 'string' || (policy !== 'on-demand' && policy !== 'full'))) {
    throw new Error('disclosurePolicy must be "on-demand" or "full"; got ' + (JSON.stringify(policy) ?? String(policy)) + ' (' + typeof policy + ')')
  }
  const names = (key: string, fallback: readonly ApiName[]): ApiName[] => {
    const value = input[key] ?? fallback
    if (!Array.isArray(value)) throw new Error(key + ' must be an array of raw API names')
    const migrated = migrateRawNames(value as string[])
    for (const name of migrated) if (typeof name !== 'string' || !PTC_LOADABLE_TOOLS.includes(name as ApiName)) throw new Error(key + ' contains unsupported API: ' + String(name))
    return [...new Set(migrated as ApiName[])]
  }
  const limit = (key: string, value: unknown, min: number, max: number): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${key} must be an integer between ${min} and ${max}`)
    return value
  }
  const maxCatalogEntries = limit('maxCatalogEntries', input.maxCatalogEntries, MIN_CATALOG_ENTRIES, MAX_CATALOG_ENTRIES)
  const maxCatalogBytes = limit('maxCatalogBytes', input.maxCatalogBytes, MIN_CATALOG_BYTES, MAX_CATALOG_BYTES)
  const pins = input.pinnedHostTools === undefined ? [] : input.pinnedHostTools
  const maxEntries = maxCatalogEntries ?? MAX_ENTRIES
  if (!Array.isArray(pins) || pins.length > maxEntries || !pins.every(isHostToolName)) throw new Error('pinnedHostTools must list up to ' + maxEntries + ' host tool names')
  if (pins.length && !input.toolIndexFile) throw new Error('pinnedHostTools requires an explicit toolIndexFile')
  const ignoredRaw = input.ignoredHostTools === undefined ? [] : input.ignoredHostTools
  if (!Array.isArray(ignoredRaw) || ignoredRaw.length > MAX_ENTRIES) throw new Error('ignoredHostTools must list up to 256 host tool name prefixes')
  const ignored: string[] = []
  for (const raw of ignoredRaw) {
    if (typeof raw !== 'string') throw new Error('ignoredHostTools must list host tool name prefixes')
    const prefix = normalizeHostPrefix(raw)
    if (prefix === undefined) throw new Error('ignoredHostTools contains an invalid host tool prefix: ' + raw)
    if (!ignored.includes(prefix)) ignored.push(prefix)
  }
  if (ignored.length && !input.toolIndexFile) throw new Error('ignoredHostTools requires an explicit toolIndexFile')
  return { binaryPath: input.binaryPath, required: input.required ?? false,
    ...(pins.length ? { pinnedHostTools: [...new Set<string>(pins)] } : {}),
    ...(ignored.length ? { ignoredHostTools: ignored } : {}),
    ...(maxCatalogEntries === undefined ? {} : { maxCatalogEntries }),
    ...(maxCatalogBytes === undefined ? {} : { maxCatalogBytes }),
    allowedTools: names('allowedTools', PTC_LOADABLE_TOOLS), alwaysLoaded: names('alwaysLoaded', []),
    disclosurePolicy: policy === 'full' ? 'full' : 'on-demand', toolIndexFile: typeof input.toolIndexFile === 'string' ? input.toolIndexFile : undefined }
}
