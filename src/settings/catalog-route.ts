/** Remember the last successful organizer route; shared by manual and automatic calls. */
import fs from 'node:fs'
import path from 'node:path'
import { writeCatalogAtomic } from './wizard-file.js'

export interface ModelRoute { provider: string; model: string }
export const RETRY_DELAYS_MS: readonly number[] = Object.freeze([30_000, 120_000])
const MEMORY = path.join('dsh-ops', 'wizard.json')

/** Last route that completed a catalog model call successfully; corrupt or old data reads as absent. */
export function readLastRoute(home: string): ModelRoute | undefined {
  try {
    const raw = fs.readFileSync(path.join(home, MEMORY), 'utf8')
    const value = JSON.parse(raw) as { provider?: unknown; model?: unknown }
    return typeof value.provider === 'string' && value.provider.length > 0
      && typeof value.model === 'string' && value.model.length > 0
      ? { provider: value.provider, model: value.model } : undefined
  } catch { return undefined }
}

/** Persist the last successful route atomically; a write failure is returned, never invented as success. */
export function writeLastRoute(home: string, route: ModelRoute): string | undefined {
  try {
    writeCatalogAtomic(path.join(home, MEMORY), JSON.stringify({ provider: route.provider, model: route.model }, null, 2) + '\n', home)
    return undefined
  } catch (error) { return 'the route could not be remembered: ' + (error instanceof Error ? error.message : String(error)) }
}

/** Exponential backoff with ±20% jitter; undefined after the configured attempts are exhausted. */
export function retryDelay(attempt: number, random: () => number = Math.random): number | undefined {
  const base = RETRY_DELAYS_MS[attempt]
  if (base === undefined) return undefined
  return Math.round(base * (0.8 + Math.max(0, Math.min(1, random())) * 0.4))
}
