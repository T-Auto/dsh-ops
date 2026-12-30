/** Actual AgentLoop and Session with a scripted provider; no network model requests. */
import { Context } from '@deepseek-ai/cordis'
import Agents from '@deepseek-ai/dsh-agent'
import { sessionPlugins } from './sessions.mjs'
import Projections from '@deepseek-ai/dsh-session-projection'
import Prompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { nativeTools as NativeTools, ptcTools as PtcTools } from './executor-packages.mjs'
import Loop from '@deepseek-ai/dsh-agent-loop'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import Policy, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { integration } from '../../lib/integration/index.js'
import { apply as applyShippedRow } from '../../lib/index.js'
import { assert } from './harness.mjs'
import { WORKER } from './boundary.mjs'
import { legacyComponent } from './legacy-component.mjs'
import { workingDirectoryOver } from './host.mjs'
import { adaptPtcCode, capturePtcReturn } from './ptc-compat.mjs'
let identity = 0
export async function bootLoop(root, { ptcMode = false, discoveryConfig = {}, preset = 'fixture', row, hostPlugins = [], deferRow = false } = {}) {
  const ctx = new Context(); ctx.logger.level = 0
  // rc.5 asks the host for the directory a run_code call executes in.
  ctx.provide('workingDirectory', workingDirectoryOver(root))
  const queues = new Map(), adaptedCalls = new Set(), requests = [], results = [], errors = []
  for (const plugin of [Agents, ...sessionPlugins, Projections, Prompt]) await ctx.plugin(plugin, {})
  await ctx.plugin(Tools, {})
  await ctx.plugin(Policy, { mode: 'workspace-write', workspaceRoot: root })
  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem, { cwd: root })
  // The host's own plugins load before any plugin row, exactly as a real profile
  // orders them; measurement suites use this to give the shipped row a real
  // official surface (read/glob/grep) to replace (#991).
  for (const entry of hostPlugins) {
    const [plugin, config] = Array.isArray(entry) ? entry : [entry, {}]
    await ctx.plugin(plugin, config)
  }
  if (ptcMode) await ctx.plugin(NodePtc, {})
  await ctx.plugin(ptcMode ? PtcTools : NativeTools, {})
  await ctx.plugin(inner => {
    inner.provide('llm', { async prepareCall(config) { return { config, adapterDefaults: {}, stream: async function* (request) {
      assert.equal(request.purpose, undefined)
      const queue = queues.get(request.sessionId)
      assert.ok(queue?.length, 'unscripted provider request is forbidden')
      const script = queue.shift(), calls = typeof script === 'function' ? await script(request) : script
      requests.push({ sessionId: request.sessionId, tools: request.tools, messages: request.messages, toolCalls: calls.length })
      for (const [index, call] of calls.entries()) {
        const adapted = ptcMode && call.name === 'run_code' && typeof call.args?.code === 'string'
          ? adaptPtcCode(call.args.code) : undefined
        const id = 'loop-call-' + ++identity
        if (adapted?.capturesReturn) adaptedCalls.add(id)
        const args = adapted?.capturesReturn ? { ...call.args, code: adapted.code } : call.args
        yield { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: JSON.stringify(args) }
      }
      if (!calls.length) yield { type: 'text-delta', index: 0, text: 'Fixture complete.' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } } } })
    inner.on('tools/execute', async (exec, next) => {
      const result = await next()
      const capturesReturn = adaptedCalls.delete(exec.callId)
      results.push({ exec, result: capturePtcReturn(result, capturesReturn) })
      return result
    })
    inner.on('agent/error', ({ error }) => errors.push(String(error?.stack ?? error)))
  })
  // Without a row the composition is the custom-preset integration fixture; with
  // one it is the shipped single row exactly as a profile mounts it, so a suite
  // can exercise a real mode (e.g. ops-ptc) instead of a synthetic preset.
  const composition = row === undefined || deferRow
    ? row === undefined
      ? integration({ preset, profile: ptcMode ? 'ptc' : 'native', binaryPath: WORKER, required: true, ...discoveryConfig })
      : undefined
    : { name: 'dsh-ops-shipped-row', apply: inner => applyShippedRow(inner, row) }
  const ptcFiber = composition === undefined ? undefined : await ctx.plugin(composition)
  // DSH 0.3 removed the loop's owned `agents` config (`z.never()`): agents are
  // created and resumed through `ctx.agents`. Omitting the key is the migration;
  // the loop still owns the parallel-call budget.
  await ctx.plugin(Loop, { maxParallelToolCalls: 3 })
  async function agent(parentAgent) {
    const { agent } = await ctx.get('agents').create({ sessionId: 'real-loop-' + ++identity, meta: { cwd: root, agentPreset: preset }, parentAgent,
      agentOptions: { provider: 'fixture', model: 'scripted' } })
    // Exercise a real committed mode event immediately before the first assembly.
    setSandboxMode(agent.session, 'workspace-write')
    return agent
  }
  async function run(agent, scripts) {
    const start = { requests: requests.length, results: results.length, errors: errors.length }
    queues.set(agent.session.id, [...scripts])
    // rc.5 requires every message to carry its producer's source.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Run the deterministic fixture.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    assert.deepEqual(errors.slice(start.errors), [])
    assert.equal(queues.get(agent.session.id).length, 0)
    return { requests: requests.slice(start.requests), results: results.slice(start.results) }
  }
  const mountRow = async () => {
    assert.ok(deferRow && row !== undefined, 'mountRow requires deferRow with a row')
    return ctx.plugin({ name: 'dsh-ops-shipped-row', apply: inner => applyShippedRow(inner, row) })
  }
  return { ctx, agent, run, ptcFiber, mountRow, close: () => ctx.fiber.dispose() }
}
