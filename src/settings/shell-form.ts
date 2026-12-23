/** Settings descriptor of the former `dsh-ops/shell` row, retained for row-shape validation. */
import { resolveConfig } from '../config.js'
import { editable, settingsConfig, configObject } from './schema.js'

// Shared core validator compatibility keys do not configure the shell row's settings form.
export const NON_EDITABLE_CONFIG_KEYS = ['configUpdateVersion', 'binaryPath', 'required', 'denyCredentialReads', 'serverName', 'enableShellTools', 'toolCallTimeoutMs', 'downloadGuard', 'indexCache', 'spillRetentionDays', 'spillTotalBudgetMiB', 'spillSweepEnabled', 'resultCache', 'disk'] as const

export const Config = settingsConfig(value => {
  const raw = configObject(value ?? {}), validated = resolveConfig(raw)
  // Keep raw ordinary keys so the validated slice is not the only accepted shape.
  return { ...raw, publishBashTool: validated.publishBashTool }
}, {
  bashPath: editable('string', 'Absolute custom Bash or pinned niu.exe executor path. Remove the override to select complete managed Niubash on Windows.'),
  publishBashTool: editable('boolean', 'Publish Bash for authorized sessions.'),
  shellPolicy: editable('string', 'Use advise or deny-host-shell for host shell routing.'),
  deniedHostTools: editable('array', 'Host tool names denied by deny-host-shell policy.', { type: 'string' }),
  promptPolicy: editable('boolean', 'Publish tool routing guidance.'),
  extraGuidance: editable('string', 'Additional tool routing guidance.'),
  allowSystemShellFallback: editable('boolean', 'Legacy configuration retained; Windows never automatically falls back to ambient Bash. Set an explicit bashPath instead.'),
})
