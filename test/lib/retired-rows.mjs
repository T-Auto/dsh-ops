/**
 * TEST ONLY: root-level file and shell fixtures for the retired component rows.
 *
 * The single row now publishes file and Bash tools through the per-preset
 * assembly, so these helpers no longer exist in the product. Several suites
 * still need an ungated root-level file/Bash publisher to exercise the native
 * runtime, the worker protocol and session Bash execution; this file keeps that
 * harness local to the tests instead of preserving a public compatibility entry.
 */
import { resolveConfig } from '../../lib/config.js'
import { mountConfigUpdates, updatedConfig } from '../../lib/config-updates.js'
import { SECTION_ORDERS, TOOLING_SECTION, BASH_TOOL, publicToolName, renderToolingPolicy } from '../../lib/policy.js'
import { NATIVE_FILE_TOOLS as FILE_TOOLS, NATIVE_RESIDENT_FILE_TOOLS } from '../../lib/capabilities/registry.js'
import { resolveShells } from '../../lib/shells.js'
import { mountSessionBash } from '../../lib/session-shells.js'
import { mountSpillRetention } from '../../lib/shells/spill-retention-runtime.js'
import { spillRetentionConfig } from '../../lib/shells/spill-retention.js'
import { NativeFileTools } from '../../lib/projections/native/runtime.js'
import { resolveWorker } from '../../lib/execution/runtime.js'
import { visibleNames } from '../../lib/publication/surface.js'
import { executionToolStep } from '../../lib/host/tool-registry.js'
import { mountWorkspacePreparation } from '../../lib/workspace-preparation.js'
import { mountResultLifecycle } from '../../lib/kernel/result-lifecycle.js'
import { installHostShellDenial } from '../../lib/assembly/host-shell.js'

function errorText(error) {
  return String(error !== null && typeof error === 'object' && 'message' in error ? error.message ?? error : error)
}
function report(ctx, message, level = 'error') {
  const logger = ctx?.logger
  const sink = logger ? Reflect.get(logger, level) : undefined
  if (typeof sink === 'function') sink.call(logger, message)
  else if (level === 'warn') console.warn(message)
  else console.error(message)
}
function visibleTools(ctx, scope, stepOrSet) {
  try {
    const tools = ctx.get('tools')
    return tools ? visibleNames(tools, scope, stepOrSet) : []
  } catch { return [] }
}
async function mountNativeFile(ctx, config, file) {
  mountResultLifecycle(ctx)
  const surface = new NativeFileTools({ ctx, config: { ...config, workerPath: file },
    report: (message, level) => report(ctx, message, level) })
  ctx.effect(() => () => {
    return surface.stop().catch(error => report(ctx, `dsh-ops: native file worker shutdown failed: ${errorText(error)}`, 'warn'))
  }, 'dsh-ops: native file worker')
  const tools = await surface.start(NATIVE_RESIDENT_FILE_TOOLS)
  if (tools.length) report(ctx, `dsh-ops: native Rust file worker ready; ${tools.length} tools.`, 'info')
}

/** Mount one retired root-level row for the suites that assert its runtime behaviour. */
export function applyComponent(root, rawConfig, component) {
  if (component !== 'shell' && component !== 'file') throw new Error(`dsh-ops: unknown component ${JSON.stringify(component)}`)
  resolveConfig(rawConfig)
  const config = resolveConfig(updatedConfig(rawConfig ?? {}))
  mountConfigUpdates(root, rawConfig)
  const nativeWorker = component === 'file' ? (() => {
    try { return resolveWorker(config) }
    catch (error) {
      report(root, `dsh-ops: native file worker unavailable: ${errorText(error)}`)
      if (config.required) throw new Error(`Native file worker unavailable for binaryPath ${config.binaryPath ?? '(automatic resolution)'}: ${errorText(error)}`)
      return undefined
    }
  })() : undefined
  const shells = component === 'shell' ? resolveShells(config) : undefined
  const owned = component === 'shell' ? [BASH_TOOL, 'pwsh'] : [...FILE_TOOLS.map(publicToolName), 'read_image']
  if (config.promptPolicy) root.inject(['systemPrompt'], ctx => {
    ctx.effect(() => ctx.systemPrompt.section({
      name: `${TOOLING_SECTION}:${component}`,
      order: SECTION_ORDERS[TOOLING_SECTION] + (component === 'shell' ? 1 : 0),
      interpolate: false,
      text: context => {
        // The assembly names the agent (or its scope) this prompt is for; a
        // per-session shell is published only in that scope, so the unscoped
        // registry view would advertise an empty shell section.
        const scope = context.agent ?? context.scope
        const published = visibleTools(ctx, scope, executionToolStep(context)).filter(name => owned.includes(name))
        return renderToolingPolicy({ published, hosted: published, shellComponent: component === 'shell', extraGuidance: config.extraGuidance })
      },
    }), `dsh-ops: ${component} tooling`)
  })
  if (component === 'shell') {
    root.effect(() => {
      const release = mountSpillRetention(spillRetentionConfig(config), { report: message => report(root, message, 'warn') })
      return () => release()
    }, 'dsh-ops: spill retention')
    if (process.platform === 'win32') mountWorkspacePreparation(root)
    root.inject(['tools'], ctx => {
      if (shells) mountSessionBash(ctx, config, shells)
      if (config.shellPolicy === 'deny-host-shell') installHostShellDenial(ctx, config)
    })
  } else {
    root.inject(['tools', 'sandboxPolicy', 'subprocess'], ctx => mountNativeFile(ctx, config, nativeWorker))
  }
}
