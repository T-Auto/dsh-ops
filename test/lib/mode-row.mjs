/**
 * TEST ONLY: a mode-row shape for suites that mount one built-in preset in
 * isolation. The retired `dsh-ops/mode-*` modules are gone; the single row
 * mounts the same consumers through `applyResolvedMode`, which this fixture
 * calls after resolving the row configuration exactly as the composition root
 * does.
 */
import { applyResolvedMode } from '../../lib/presets/builtin.js'
import { modeConfigForm, resolveModeConfig } from '../../lib/presets/config.js'

export function modeRow(mode) {
  return {
    name: `dsh-ops-mode-${mode}`,
    Config: modeConfigForm(mode),
    apply(ctx, config) { applyResolvedMode(ctx, resolveModeConfig(config, mode), mode) },
  }
}
