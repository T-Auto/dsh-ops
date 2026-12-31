/** Explicit host-shell denial: hide and refuse the selected host tools per Agent. */
import type { Context, Agent } from '../host/types.js'
import type { ResolvedConfig } from '../config.js'
import { hostShellRefusal } from '../policy.js'
import { visibleNames } from '../publication/surface.js'
import { publicationRegistration } from '../publication/reentry.js'
import { safeDispose, safeDisposeAll } from '../teardown.js'
import { getTools } from '../host/tool-registry.js'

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

/**
 * Apply `shellPolicy: 'deny-host-shell'` for this consumer: restrict the denied
 * host tools per Agent and refuse their execution through the pre-execute
 * waterfall. The restrictions lift on Agent disposal and plugin teardown.
 * @param ctx - the consumer's plugin context (needs the `tools` service).
 * @param config - the resolved row configuration carrying shellPolicy and deniedHostTools.
 */
export function installHostShellDenial(ctx: Context, config: ResolvedConfig): void {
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
