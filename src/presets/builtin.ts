/** Built-in defaults are plans for the same assembler used by external presets. */
import type { Context, Agent } from '../host/types.js'
import { mountConsumer } from '../assembly/mount.js'
import type { ConsumerGate } from '../assembly/types.js'
import { replacementTargets as consumerTargets } from '../assembly/replacements.js'
import { resolveDiscoveryConfig, type DiscoveryConfig } from '../discovery/config.js'
import type { ModeConfig } from './config.js'
import { modeOf } from './detect.js'
import { MODE_PLANS } from './defaults.js'
import { integrationFor } from '../assembly/registry.js'
import { joinMode, onModesChange } from './registry.js'
import type { ModeId } from './types.js'

export function replacementTargets(mode: ModeId, platform: string = process.platform, hidePwsh = false): ReadonlyMap<string, string> {
  const plan = MODE_PLANS[mode]
  return consumerTargets(plan.nativeFiles || plan.ptc, plan.shell && plan.hidePwsh && hidePwsh, platform as NodeJS.Platform)
}
/** A built-in mode's gate also carries its PTC delivery switches. */
export interface BuiltinConsumerGate extends ConsumerGate {
  readonly batching: boolean
  readonly telemetry: boolean
}

/**
 * The gate one built-in mode hands its consumer.
 *
 * The consumer forwards its gate keys to the PTC publication, so the batching
 * switch rides here instead of changing the PTC configuration contract.
 * @param root - the row context the gate observes mode changes on.
 * @param mode - the mode the gate admits.
 * @param batching - whether the PTC publication delivers batching guidance.
 * @returns a consumer gate that also carries the batching switch.
 */
export function modeGate(root: Context, mode: ModeId, batching: boolean, telemetry = false): BuiltinConsumerGate {
  return {
    allows: (agent: Agent) => integrationFor(root, agent) === undefined && modeOf(root, agent) === mode,
    watch: (notify: () => void) => onModesChange(root, notify),
    batching,
    telemetry,
  }
}
export interface BuiltinConsumerOptions { discovery?: DiscoveryConfig; enabled?: boolean; dynamic?: boolean }

/** Whether this built-in mode publishes its Bash tool on the target platform. */
export function publishesBash(mode: ModeId, enabled: boolean, bash: boolean, platform: string): boolean {
  const plan = MODE_PLANS[mode]
  return enabled && bash && plan.shell && (platform === 'win32' || plan.shellOnPosix)
}
export function applyResolvedMode(root: Context, config: ModeConfig, mode: ModeId, options: BuiltinConsumerOptions = {}): Promise<void> | undefined {
  const plan = MODE_PLANS[mode]
  const enabled = options.enabled !== false
  if (enabled) {
    const leave = joinMode(root, mode, config)
    root.effect(() => leave, `dsh-ops: ${mode} consumer`)
  }
  const gate = modeGate(root, mode, config.batchingGuidance, config.batchingTelemetry)
  // Standalone legacy mode rows leave discovery to their explicit discovery row.
  const discovery = options.discovery ?? resolveDiscoveryConfig({ enabled: false, allowedTools: [] })
  return mountConsumer(root, {
    id: mode, gate, core: config, files: enabled && (plan.nativeFiles || plan.ptc),
    shell: publishesBash(mode, enabled, config.bash, process.platform),
    presentation: plan.ptc ? 'ptc' : 'native', residentTools: enabled && config.residentTools,
    discovery: plan.ptc ? config.dynamicTools : options.discovery !== undefined && options.dynamic !== false && discovery.enabled,
    native: discovery, ptc: { binaryPath: config.binaryPath, required: config.required, allowedTools: config.allowedTools, alwaysLoaded: config.alwaysLoaded, disclosurePolicy: config.disclosurePolicy, toolIndexFile: config.toolIndexFile, pinnedHostTools: config.pinnedHostTools, ignoredHostTools: config.ignoredHostTools,
      ...(config.maxCatalogEntries === undefined ? {} : { maxCatalogEntries: config.maxCatalogEntries }),
      ...(config.maxCatalogBytes === undefined ? {} : { maxCatalogBytes: config.maxCatalogBytes }) },
    directory: plan.directory,
    replaceOfficial: enabled && plan.replacementsController && (config.hideOfficialTools || config.hidePwsh),
    replacementTargets: consumerTargets(config.hideOfficialTools && (plan.nativeFiles || plan.ptc), plan.hidePwsh && config.hidePwsh && config.bash && plan.shell),
    section: plan.section === null ? null : `mode-${plan.section}`,
    external: { allowed: [], alwaysLoaded: [], disabled: [] },
  })
}
