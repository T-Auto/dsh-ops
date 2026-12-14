import { createScope } from '@deepseek-ai/dsh-scope'
import { NativeFileTools } from '../lib/projections/native/runtime.js'
import { mountSessionBash } from '../lib/session-shells.js'
import { BASH_TOOL, publicToolName } from '../lib/policy.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { assert, test, report, waitFor } from './lib/harness.mjs'

// Keep the root live. Only the refusal and the subsequent loss of both
// scoped accessors are synthetic. Successful writes use the scoped registry.
function interrupt(owner, method) {
  const registry = owner.get('tools')
  let refused
  const state = { phase: 'first', writes: 0, removals: 0, refusal: new Promise(resolve => { refused = resolve }) }
  const service = {
    [method](argument) {
      if (state.phase === 'first') {
        state.phase = 'missing'
        refused()
        throw new Error('session append cannot reenter while another append is being published')
      }
      const undo = registry[method](argument)
      ++state.writes
      return () => { ++state.removals; undo() }
    },
  }
  const lookup = () => state.phase === 'missing' ? undefined : service
  state.ctx = new Proxy(owner, { get(target, key) {
    if (key === 'get') return name => name === 'tools' ? lookup() : target.get(name)
    if (key === 'tools') {
      if (!lookup()) throw new Error('scoped accessor unavailable')
      return service
    }
    return target[key]
  } })
  return state
}

for (const method of ['restrict', 'register']) await test(`bash retries a lost scoped ${method} once`, async () => {
  const { ctx, tools } = await bootHost()
  const messages = []
  ctx.logger.warn = message => messages.push(String(message))
  const agent = { id: method, session: { id: method, header: { cwd: process.cwd() } } }
  ctx.provide('agents', { list: () => [] })
  ctx.provide('subprocess', { spawn() { throw new Error('unexpected execution') } })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: process.cwd() }) })
  let state
  try {
    if (method === 'restrict') ctx.tools.register({ name: BASH_TOOL, description: 'inherited', parameters: { type: 'object' },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
    const row = await ctx.plugin({ inject: ['tools'], apply(inner) {
      mountSessionBash(inner, { publishBashTool: true }, { bash: { available: true, file: process.execPath, source: 'fixture' } },
        { allows: () => method === 'register' })
    } })
    agent.ctx = createScope(ctx, agent).ctx
    const plugin = agent.ctx.plugin.bind(agent.ctx)
    agent.ctx.plugin = (apply, config) => typeof apply !== 'function' ? plugin(apply, config) : plugin(child => {
      const inject = child.inject.bind(child)
      child.inject = (deps, callback) => inject(deps, inner => {
        state = interrupt(inner, method)
        return callback(state.ctx)
      })
      return apply(child)
    }, config)
    await ctx.serial('agent/created', { agent })
    await waitFor(() => messages.some(message => message.includes(`Scoped tools.${method} unavailable`)))
    assert.equal(state.writes, 0)
    assert.ok(ctx.get('tools'))
    state.phase = 'live'
    await ctx.serial('session/event', agent.session, { type: 'turn/start' })
    await waitFor(() => state.writes === 1)
    await ctx.serial('session/event', agent.session, { type: 'turn/start' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(state.writes, 1)
    if (method === 'register') {
      assert.ok(tools.get(BASH_TOOL, agent))
      assert.equal(tools.get(BASH_TOOL), undefined)
    }
    await row.dispose()
    assert.equal(state.removals, 1)
  } finally { await shutdown(ctx) }
})

for (const unload of [true, false]) await test(`native delayed registration, unload=${unload}`, async () => {
  const { ctx, tools } = await bootHost()
  const agent = { id: 'native-delay' }
  const name = publicToolName('read_files')
  let runtime
  try {
    const state = interrupt(createScope(ctx, agent).ctx, 'register')
    runtime = new NativeFileTools({ ctx: state.ctx, config: { workerPath: process.execPath } })
    const starting = runtime.start(['read_files'])
    void starting.catch(() => {})
    if (unload) {
      await Promise.race([state.refusal, starting])
      await runtime.stop()
      state.phase = 'live'
      await assert.rejects(starting, /cancelled|disposed/i)
      assert.equal(state.writes, 0)
    } else {
      await assert.rejects(starting, /Scoped tools.register unavailable/)
      assert.equal(tools.get(name, agent), undefined)
      state.phase = 'live'
      assert.deepEqual(await runtime.start(['read_files']), [name])
      assert.equal(state.writes, 1)
      assert.ok(tools.get(name, agent))
      assert.equal(tools.get(name), undefined)
      await runtime.stop()
      assert.equal(state.removals, 1)
    }
    assert.equal(tools.get(name, agent), undefined)
  } finally { await runtime?.stop(); await shutdown(ctx) }
})
report('scoped-tools-delay')
