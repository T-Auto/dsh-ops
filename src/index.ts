/** Single-row composition root. All presets consume the same assembly pipeline. */
import type { Context } from './adapter/dsh/types.js'
import { applyResolvedMode } from './presets/builtin.js'
import { resolveModeConfig } from './presets/config.js'
import { resolveMergedConfig, effectiveMode, dynamicForMode } from './settings/merged.js'
import { MODE_IDS } from './presets/types.js'
import { beginMergedRow, endMergedRow } from './settings/legacy.js'
import { mountIntegration, mountModeDiagnostics } from './integration/index.js'
import { gateConsumer } from './consumer/gates.js'
import { resolveIntegrationConfig } from './consumer/options.js'
import { mountRuntimeSettings } from './settings/runtime-host.js'
import { companionVersion } from './settings/companion.js'
import * as panelModule from './components/panel/index.js'
import * as tuiModule from './components/tui/index.js'
import * as downloadGuardModule from './components/download-guard/index.js'
import { configureResultCacheGc } from './kernel/result-cache-gc.js'
import { registerOpsPtcPreset } from './presets/ops-ptc/register.js'
import { assertHostFloor } from './adapter/dsh/host-floor.js'
export { Config } from './settings/merged.js'
export { applyComponent } from './legacy/host.js'
export const name = 'dsh-ops'

/**
 * Package-root entry: the single row the bundle inserts.
 *
 * Every feature the row enables is mounted from this one fiber with its own
 * validated slice. Disabling a feature and saving the row remounts the fiber, so
 * its effects are torn down exactly like the old per-row switches did. The TUI
 * link keeps its optional host service: an absent `tuiPanels` leaves that
 * desktop feature pending instead of blocking the tools.
 */

export async function apply(root: Context, rawConfig: unknown): Promise<void> {
  const config = resolveMergedConfig(rawConfig)
  // Activation-time host support boundary (#701, #1146): an unsupported host hears
  // one named diagnosis here instead of loading halfway and failing with TypeError
  // scope errors backstage and EXECUTOR_UNAVAILABLE in front. The whole declared
  // engines.dsh range decides; an unknown host version cannot be proven outside it,
  // so it loads as before.
  await assertHostFloor(root)
  const host = root
  const mount = async (module: { apply(...args: unknown[]): unknown }, state: { enabled: boolean; raw?: Record<string, unknown>; config: unknown }, slice?: Record<string, unknown>): Promise<void> => {
    if (!state.enabled) return
    const payload = slice ?? state.raw ?? state.config
    if (state.raw === undefined && slice === undefined) {
      await host.plugin({ name: `dsh-ops/${moduleName(module)}`, apply: (ctx: Context) => { (module.apply as (ctx: Context, config: unknown) => void)(ctx, state.config) } })
      return
    }
    await host.plugin(module, payload)
  }
  // The retention sweep is process-wide (it scans the temp directory once per start-up and once
  // per shutdown), so its validated budget is installed here instead of inside each consumer.
  const retention = config.resultCache
  configureResultCacheGc(retention.enabled ? retention.config : undefined)
  root.effect(() => () => configureResultCacheGc(undefined), 'dsh-ops: result cache retention')
  // The ops-ptc preset is a runtime contribution, not a bundle row: registering it
  // through the host registry means disabling this row can never leave a profile's
  // selected preset dangling. It never blocks the rest of apply.
  const preset = registerOpsPtcPreset(root)
  beginMergedRow()
  try {
    // The browser half mounts its `opsSettings` remote; the legacy shell row used
    // to provide that seam, so the merged row owns it now.
    await host.plugin({ name: 'dsh-ops/runtime-settings',
      apply: (ctx: Context) => mountRuntimeSettings(ctx, { config: () => rawConfig, applyDefaultPreset: () => preset.applyDefault() }) })
    for (const mode of MODE_IDS) {
      const state = config[mode]
      const effective = resolveModeConfig(effectiveMode(state, config.global, typeof config.other.raw?.pwsh7Link === 'boolean' ? config.other.raw.pwsh7Link : companionVersion({ sweep: false }) !== undefined), mode)
      await host.plugin({ name: `dsh-ops/consumer-${mode}`, async apply(ctx: Context) {
        applyResolvedMode(ctx, effective, mode, { enabled: state.enabled,
          discovery: { ...config.discovery.config, enabled: config.discovery.enabled },
          dynamic: dynamicForMode(state, config.global) })
        // Built-in modes answer ops_status too (#753): the named diagnosis used
        // to exist only behind an external preset row. That covers ops-ptc: the
        // diagnosis is generic (visible tools, worker resolution, missing host
        // services) rather than tied to the first-round typed disclosure surface,
        // so the JSON-directory preset reports the same facts as the other rows.
        await mountModeDiagnostics(ctx, mode)
      } })
    }
    for (const row of Object.values(config.presets)) {
      const options = row.options
      const resolved = resolveIntegrationConfig(options)
      const linked = typeof config.other.raw?.pwsh7Link === 'boolean' ? config.other.raw.pwsh7Link : companionVersion({ sweep: false }) !== undefined
      const effective = gateConsumer(resolved, config.global, linked)
      await host.plugin({ name: `dsh-ops/custom-${resolved.preset}`, apply(ctx: Context) { return mountIntegration(ctx, effective) } })
    }
    await mount(downloadGuardModule, config['download-guard'], { downloadGuard: config['download-guard'].config })
    await mount(panelModule, config.panel)
    await mount(tuiModule, config.tui)
  } finally { endMergedRow() }
}

/** The module's declared name, for the child plugin label. */
function moduleName(module: unknown): string {
  const value = (module as { name?: unknown }).name
  return typeof value === 'string' ? value : 'feature'
}
