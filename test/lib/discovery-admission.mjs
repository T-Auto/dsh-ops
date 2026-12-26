/** Shared real-host discovery admission fixtures, without eager-presentation assumptions. */
import { bootDiscoveryHost, mintDiscoveryAgent } from './discovery.mjs'
import { prepareStep, executeCall } from './executor.mjs'
import { definitionNamesOf } from './tools-service.mjs'
import { isPresentationProbe } from '../../lib/publication/presentation.js'
export async function fixture(root, config = {}) {
  const { ctx, fiber } = await bootDiscoveryHost(config)
  const probes = new Map()
  ctx.systemPrompt.section({ name: 'admission-counter', order: 10, text(context) {
    if (isPresentationProbe(context)) probes.set(context.scope, (probes.get(context.scope) ?? 0) + 1)
    return ''
  } })
  let sequence = 0
  const mint = parent => mintDiscoveryAgent(ctx, `admission-${++sequence}`, root, parent)
  const capture = agent => prepareStep(ctx, agent)
  const names = async agent => { const step = await capture(agent); try { return definitionNamesOf(ctx.tools, agent, step.toolSet) } finally { step.dispose() } }
  const call = (agent, name, args, toolSet) => executeCall(ctx, { agent, name, arguments: args, toolSet })
  // Append through the Session log: the 0.3 session data validates seq/turn/step,
  // which a bare `session/event` payload does not carry.
  const steps = new WeakMap()
  const commit = agent => {
    const step = (steps.get(agent.session) ?? 0) + 1
    steps.set(agent.session, step)
    return agent.session.append('step/end', { turn: 1, step })
  }
  return { ctx, fiber, probes, mint, capture, names, call, commit }
}
