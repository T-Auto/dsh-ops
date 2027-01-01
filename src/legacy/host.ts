/** Retained pre-single-row component behavior; never part of the current composition root. */
import type { Context } from '../adapter/dsh/types.js'
import type { Agent } from '../adapter/dsh/types.js'
import type { ResolvedToolSet } from '../adapter/dsh/types.js'
import type {} from '../adapter/dsh/types.js'
import type {} from '../adapter/dsh/types.js'
import { resolveConfig } from '../config.js'
import { mountConfigUpdates, updatedConfig } from '../config-updates.js'
import { SECTION_ORDERS, TOOLING_SECTION, BASH_TOOL, publicToolName, hostShellRefusal, renderToolingPolicy } from '../policy.js'
import { NATIVE_FILE_TOOLS as FILE_TOOLS, NATIVE_RESIDENT_FILE_TOOLS } from '../capabilities/registry.js'
import { resolveShells } from '../shells.js'
import { mountSessionBash } from '../session-shells.js'
import { mountSpillRetention } from '../shells/spill-retention-runtime.js'
import { spillRetentionConfig } from '../shells/spill-retention.js'
import { NativeFileTools } from '../projections/native/runtime.js'
import { resolveWorker } from '../execution/runtime.js'
import { visibleNames } from '../publication/surface.js'
import { mountWorkspacePreparation } from '../workspace-preparation.js'
import { safeDispose, safeDisposeAll } from '../teardown.js'
import { mountResultLifecycle } from '../kernel/result-lifecycle.js'
import { publicationRegistration } from '../publication/reentry.js'
import { executionToolStep, getTools, type ToolStepOrSet } from '../adapter/dsh/tools-compat.js'

type ResolvedConfig = ReturnType<typeof resolveConfig>
type Component = 'shell' | 'file'
function errorText(error: unknown): string {
  return String(error !== null && typeof error === 'object' && 'message' in error ? error.message ?? error : error)
}
function report(ctx: Context, message: string, level = 'error'): void {
  const logger = ctx?.logger
  const sink: unknown = logger ? Reflect.get(logger, level) : undefined
  if (typeof sink === 'function') sink.call(logger, message)
  else if (level === 'warn') console.warn(message)
  else console.error(message)
}
function visibleTools(ctx: Context, agent?: Agent, stepOrSet?: ToolStepOrSet): string[] {
  try {
    const tools = ctx.get('tools')
    // Names only, through the view: `schemas()` projected every visible definition —
    // 34.2 ms for 258 tools at the published runtime's surface shape — to keep a
    // handful of owned names, and this section renders once per assembly. The toolSet/
    // toolStep read is the honest one: a host that ignores `when` in its definition reads
    // would otherwise advertise a registered-but-unadmitted tool the step excludes (#934).
    return tools ? visibleNames(tools, agent, stepOrSet) : []
  } catch { return [] }
}

/** Explicit host-shell denial is independent of whether ops commands exist. */
function installHostShellDenial(ctx: Context, config: ResolvedConfig): void {
  const denied = new Set(config.deniedHostTools)
  const lifts = new Map<Agent, () => void>()
  const tools = getTools(ctx)!
  let warned = false
  const hide = (agent: Agent) => {
    if (lifts.has(agent) || !agent?.ctx) return
    try {
      const names = visibleNames(tools, agent).filter(name => denied.has(name))
      if (names.length) lifts.set(agent, publicationRegistration(agent.ctx, () => getTools(agent.ctx)!.restrict!({ deny: names }), agent))
    } catch (error) {
      if (!warned) {
        warned = true
        report(ctx, `dsh-ops: host shell visibility restriction unavailable: ${errorText(error)}; calls remain denied.`, 'warn')
      }
    }
  }
  ctx.on('agent/created', ({ agent }) => { hide(agent) })
  // Same isolation as the bulk teardown below: a throwing lift must not stop `lifts.delete`, nor
  // leave this agent's shell visibility permanently restricted.
  ctx.on('agent/disposed', ({ agent }) => {
    safeDispose(lifts.get(agent), (error) => report(ctx, `dsh-ops: host shell restriction lift failed: ${errorText(error)}`, 'warn'), 'host shell lift (agent disposed)')
    lifts.delete(agent)
  })
  for (const agent of ctx.get('agents')?.list?.() ?? []) hide(agent)
  ctx.effect(() => () => {
    // Isolate each lift: these restore the host's shell visibility, so one throwing callback
    // must not leave the remaining agents' tools hidden (nor skip the map cleanup).
    safeDisposeAll(lifts.values(), (error) => report(ctx, `dsh-ops: host shell restriction lift failed: ${errorText(error)}`, 'warn'), 'host shell lift')
    lifts.clear()
  }, 'dsh-ops: host shell restrictions')
  ctx.on('tools/pre-execute', async (exec, next) => {
    const refusal = hostShellRefusal({ toolName: String(exec?.name ?? ''), denied })
    return refusal ? { kind: 'deny', reason: refusal.reason } : next()
  })
  if (typeof tools.guard === 'function') {
    ctx.effect(() => tools.guard!((exec: { name?: unknown } | undefined) => hostShellRefusal({ toolName: String(exec?.name ?? ''), denied })?.reason), 'dsh-ops: host shell guard')
  }
}

async function mountNativeFile(ctx: Context, config: ResolvedConfig, file: string | undefined): Promise<void> {
  mountResultLifecycle(ctx)
  const surface = new NativeFileTools({ ctx, config: { ...config, workerPath: file },
    report: (message, level) => report(ctx, message, level) })
  // `safeDispose` isolates synchronous teardown callbacks; a *rejecting promise* needs its own
  // catch, or the rejection is dropped and the worker's shutdown failure stays invisible (#30).
  ctx.effect(() => () => {
    return surface.stop().catch(error => report(ctx, `dsh-ops: native file worker shutdown failed: ${errorText(error)}`, 'warn'))
  }, 'dsh-ops: native file worker')
  const tools = await surface.start(NATIVE_RESIDENT_FILE_TOOLS)
  if (tools.length) report(ctx, `dsh-ops: native Rust file worker ready; ${tools.length} tools.`, 'info')
}

/** The components this host half mounts; `dsh-ops/background` is a separate no-op stub. */
const COMPONENTS = Object.freeze(['shell', 'file'])

export function applyComponent(root: Context, rawConfig: unknown, component: Component): void {
  if (!COMPONENTS.includes(component)) throw new Error(`dsh-ops: unknown component ${JSON.stringify(component)}`)
  // Validate before migrating: malformed/unknown keys still fail loud.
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
        // This row keeps the host image reader in its own `owned` list, so the admitted
        // list feeds both the OPS rows and the table's single host row.
        const published = visibleTools(ctx, context.agent ?? context.scope as Agent, executionToolStep(context)).filter(name => owned.includes(name))
        return renderToolingPolicy({ published, hosted: published, shellComponent: component === 'shell', extraGuidance: config.extraGuidance })
      },
    }), `dsh-ops: ${component} tooling`)
  })
  if (component === 'shell') {
    // The retained legacy shell row owns the host spill files its calls create.
    root.effect(() => {
      const release = mountSpillRetention(spillRetentionConfig(config), { report: message => report(root, message, 'warn') })
      return () => release()
    }, 'dsh-ops: spill retention')
    // Workspace preparation is Windows-specific; the host owns its PowerShell executor.
    if (process.platform === 'win32') mountWorkspacePreparation(root)
    root.inject(['tools'], ctx => {
      if (shells) mountSessionBash(ctx, config, shells)
      if (config.shellPolicy === 'deny-host-shell') installHostShellDenial(ctx, config)
    })
  } else {
    root.inject(['tools', 'sandboxPolicy', 'subprocess'], ctx => mountNativeFile(ctx, config, nativeWorker))
  }
}
