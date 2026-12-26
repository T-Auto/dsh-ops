/** Legacy Loader entry; the generic controller is kept separate from preset policy. */
import type { Context, Agent } from '../host/types.js'
import { modeOf } from '../presets/detect.js'
import { enabledModes, onModesChange } from '../presets/registry.js'
import { residentTools } from '../presets/defaults.js'
import { integrationFor } from '../assembly/registry.js'
import { retired as retiredLegacyRow } from '../settings/legacy-rows.js'
import { editable, settingsConfig } from '../settings/schema.js'
import { resolveDiscoveryConfig } from './config.js'
import { mountDiscovery } from './controller.js'
export type { DiscoveryGate } from './controller.js'
export { mountDiscovery } from './controller.js'
export const name = 'dsh-ops-discovery'
export const Config = settingsConfig(resolveDiscoveryConfig, {
  enabled: editable('boolean', 'Publish the discovery entry.'),
  maxResults: editable('number', 'Maximum capabilities selected per discovery call, from 1 to 5.'),
  allowedTools: editable('array', 'Implemented capabilities available for discovery.', { type: 'string' }),
  alwaysLoaded: editable('array', 'Allowed capabilities published without a discovery request.', { type: 'string' }),
  binaryPath: editable('string', 'Absolute native worker path; omit to use the packaged worker.'),
  required: editable('boolean', 'Fail activation when the native worker is unavailable.'),
  denyCredentialReads: editable('boolean', 'Refuse credential locations during file reads.'),
})
export function apply(root: Context, raw: unknown, gate: import('./controller.js').DiscoveryGate = { allows: (agent: Agent) => !integrationFor(root, agent) && modeOf(root, agent) !== undefined }): void {
  if (retiredLegacyRow(root, 'discovery')) return
  mountDiscovery(root, raw, { ...gate,
    watch: notify => {
      const dispose = gate.watch?.(notify)
      const modes = onModesChange(root, notify)
      return () => { dispose?.(); modes() }
    },
    residentTools: gate.residentTools ?? (agent => {
      const mode = modeOf(root, agent)
      return mode && enabledModes(root).get(mode)?.residentTools ? residentTools(mode) : []
    }),
  })
}
