/** Built-in preset identities are product defaults, never consumer-registry policy. */
import type { Context, Agent } from '../host/types.js'
import { presetOf, hasPresetRegistry } from '../assembly/identity.js'
import { MODE_IDS, MODE_PRESET, type ModeId } from './types.js'
import { headlessFallbackModeOf } from './registry.js'
const modes = new Map<string, ModeId>(MODE_IDS.map(mode => [MODE_PRESET[mode], mode]))
export function modeOf(ctx: Context, agent: Agent): ModeId | undefined {
  const preset = presetOf(ctx, agent)
  if (preset !== undefined) return modes.get(preset)
  if (hasPresetRegistry(ctx)) return undefined
  const fallback = headlessFallbackModeOf(ctx)
  return fallback === 'none' ? undefined : fallback
}
