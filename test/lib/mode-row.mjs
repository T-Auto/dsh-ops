/**
 * TEST ONLY: a mode-row shape for suites that mount one built-in preset in
 * isolation. The retired `dsh-ops/mode-*` modules are gone; the single row
 * mounts the same consumers through `applyMode`, which this fixture calls.
 */
import { applyMode } from '../../lib/presets/builtin.js'
import { modeConfigForm } from '../../lib/presets/config.js'

export function modeRow(mode) {
  return {
    name: `dsh-ops-mode-${mode}`,
    Config: modeConfigForm(mode),
    apply(ctx, config) { applyMode(ctx, config, mode) },
  }
}
