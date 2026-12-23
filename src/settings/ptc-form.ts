/** Settings descriptor of the former `dsh-ops/ptc` row, retained for row-shape validation. */
import { resolvePtcConfig } from '../config.js'
import { editable, settingsConfig } from './schema.js'

export const Config = settingsConfig(resolvePtcConfig, {
  allowedTools: editable('array', 'PTC APIs available for SDK selection.', { type: 'string' }),
  alwaysLoaded: editable('array', 'PTC APIs published before SDK selection.', { type: 'string' }),
  required: editable('boolean', 'Fail startup if the native worker is unavailable.'),
  binaryPath: editable('string', 'Optional explicit native worker path.'),
})
