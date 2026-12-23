import { selectExecutor, executeCall, prepareStep } from './executor.mjs'
import * as ptc from '../../lib/publication/ptc.js'
/** Real Cordis discovery composition; no registry method replacement. */
import fs from 'node:fs'
import path from 'node:path'
import { createScope } from '@deepseek-ai/dsh-scope'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import { sessionPlugins, createSession } from './sessions.mjs'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import * as discovery from '../../lib/discovery/index.js'
import { definition } from '../../lib/projections/native/contract.js'
import { publicToolName } from '../../lib/policy.js'
import { DISCOVERY_TOOL_NAME } from '../../lib/capabilities/registry.js'
import { assert, test, waitFor, withTempDir } from './harness.mjs'
import { bootHost, registryHasOwnRegister, scopedToolNames, shutdown } from './host.mjs'
import { definitionsOf, definitionNamesOf, lookupOf, schemasOf } from './tools-service.mjs'
import { legacyComponent } from './legacy-component.mjs'

const DISCOVER = publicToolName(DISCOVERY_TOOL_NAME)
async function boot(config = {}) {
  const { ctx } = await bootHost()
  for (const plugin of sessionPlugins) await ctx.plugin(plugin)
  await ctx.plugin(Subprocess)
  await ctx.plugin(Sandbox, {})
  await ctx.plugin(inner => inner.provide('sandboxPolicy', {
    resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: session.header.cwd, sessionId: session.id }),
  }))
  const fiber = await ctx.plugin(legacyComponent(discovery), { required: true, ...config })
  await new Promise(resolve => setImmediate(resolve))
  return { ctx, fiber }
}
async function mint(ctx, id, cwd, parent, mode = 'danger-full-access') {
  const session = createSession(ctx, id, { meta: { cwd } })
  session.mode = mode
  const agent = { id, session }
  await (parent?.ctx ?? ctx).plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
    agent.ctx = createScope(inner, agent, parent ? { parent } : undefined).ctx
  } })
  await ctx.serial('agent/created', { agent, source: 'startup' })
  return agent
}
const assemble = async (ctx, agent) => { const step = await prepareStep(ctx, agent); try { return step.assembly } finally { step.dispose() } }
const admittedNames = async (ctx, agent) => { const step = await prepareStep(ctx, agent); try { return definitionNamesOf(ctx.get('tools'), agent, step.toolSet) } finally { step.dispose() } }
// The 0.3 Session exposes no `seq` progress counter; each fixture session keeps
// its own step count so the appended `step/end` events stay well-formed.
const stepCounts = new WeakMap()
const nextStep = (_ctx, agent) => {
  const step = (stepCounts.get(agent.session) ?? 0) + 1
  stepCounts.set(agent.session, step)
  return agent.session.append('step/end', { turn: 1, step })
}
const call = (ctx, agent, name, args = {}) => executeCall(ctx, { agent, name: publicToolName(name), arguments: args, callId: 'discovery-test', signal: new AbortController().signal })

export async function discoveryMountChecks() {
  await test('BM-04 discovery queues activation until the next model step without performing the action', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      fs.writeFileSync(path.join(dir, 'file.txt'), 'unchanged')
      const agent = await mint(ctx, 'discover-next-step', dir)
      const first = await assemble(ctx, agent)
      assert.deepEqual(first.tools.map(tool => tool.name), [DISCOVER])
      assert.equal(registryHasOwnRegister(ctx), false)
      assert.deepEqual(schemasOf(ctx.get('tools')), [])
      const found = await call(ctx, agent, 'discover_tools', { query: 'select:ops_stat' })
      assert.equal(found.isError, false)
      assert.deepEqual(found.value.activated, [publicToolName('stat')])
      assert.equal((await admittedNames(ctx, agent)).includes(publicToolName('stat')), false)
      assert.equal((await call(ctx, agent, 'stat', { path: 'file.txt' })).isError, true)
      assert.deepEqual((await assemble(ctx, agent)).tools.map(tool => tool.name), [DISCOVER], 'diagnostic/current-step assembly cannot activate')
      assert.equal(fs.readFileSync(path.join(dir, 'file.txt'), 'utf8'), 'unchanged')
      await nextStep(ctx, agent)
      assert.deepEqual((await assemble(ctx, agent)).tools.map(tool => tool.name).sort(), [DISCOVER, publicToolName('stat')].sort())
      assert.deepEqual(first.tools.map(tool => tool.name), [DISCOVER], 'previous assembly is immutable with respect to later registration')
      const result = await call(ctx, agent, 'stat', { path: 'file.txt' })
      assert.equal(result.isError, false)
      assert.equal(result.value.data.bytes, 9)
      assert.equal(result.value.data.status, 'completed')
    } finally { await shutdown(ctx) }
  }))
  await test('activation stays in its owning scope, including across parent-child inheritance', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      const parent = await mint(ctx, 'discovery-parent', dir)
      const sibling = await mint(ctx, 'discovery-sibling', dir)
      const child = await mint(ctx, 'discovery-child', dir, parent)
      await call(ctx, parent, 'discover_tools', { query: 'select:ops_stat' })
      await nextStep(ctx, parent)
      for (const other of [sibling, child]) {
        assert.equal((await admittedNames(ctx, other)).includes(publicToolName('stat')), false)
        assert.equal((await call(ctx, other, 'stat', { path: 'any' })).isError, true)
      }
      const cached = ctx.get('tools').get(publicToolName('stat'), parent)
      const foreign = await cached.execute({ path: 'any' }, { agent: child, signal: new AbortController().signal })
      assert.equal(foreign.status, 'rejected')
      await call(ctx, child, 'discover_tools', { query: 'select:ops_diff' })
      await nextStep(ctx, child)
      assert.equal((await admittedNames(ctx, parent)).includes(publicToolName('diff')), false)
      assert.equal((await admittedNames(ctx, child)).includes(publicToolName('diff')), true)
    } finally { await shutdown(ctx) }
  }))
  await test('allowed pool and per-call limits cannot activate unavailable or unselected capabilities', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot({ allowedTools: ['stat', 'diff', 'copy'], maxResults: 1 })
    try {
      const agent = await mint(ctx, 'discovery-pool', dir)
      for (const query of ['select:ops_read_pdf', 'select:ops_remove', 'nonsense']) {
        const result = await call(ctx, agent, 'discover_tools', { query })
        assert.deepEqual(result.value.activated, [])
      }
      const result = await call(ctx, agent, 'discover_tools', { query: 'file content metadata', max_results: 5 })
      assert.equal(result.value.activated.length, 1)
      await nextStep(ctx, agent)
      assert.equal((await admittedNames(ctx, agent)).length, 2)
    } finally { await shutdown(ctx) }
  }))
  await test('disabling only the entry preserves always-loaded choices; unloading removes all ownership', () => withTempDir('discovery', async dir => {
    const { ctx, fiber } = await boot({ enabled: false, allowedTools: ['stat'], alwaysLoaded: ['stat'] })
    try {
      const agent = await mint(ctx, 'discovery-always', dir)
      assert.deepEqual((await admittedNames(ctx, agent)), [publicToolName('stat')])
      const stale = ctx.get('tools').get(publicToolName('stat'), agent)
      await fiber.dispose()
      assert.deepEqual((await admittedNames(ctx, agent)), [])
      const value = await stale.execute({ path: '.' }, { agent, signal: new AbortController().signal })
      assert.equal(value.status, 'rejected')
    } finally { await shutdown(ctx) }
  }))
  await test('read-only scopes cannot discover mutations and live authority changes withdraw them', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      const readOnly = await mint(ctx, 'discovery-read-only', dir, undefined, 'read-only')
      const writer = await mint(ctx, 'discovery-writer', dir)
      assert.deepEqual((await call(ctx, readOnly, 'discover_tools', { query: 'select:ops_write_file' })).value.activated, [])
      await call(ctx, readOnly, 'discover_tools', { query: 'select:ops_stat' })
      await call(ctx, writer, 'discover_tools', { query: 'select:ops_write_file' })
      await nextStep(ctx, writer)
      const stale = ctx.get('tools').get(publicToolName('write_file'), writer)
      assert.ok(stale)
      writer.session.mode = 'read-only'
      writer.session.append('sandbox/mode', { mode: 'read-only' })
      await waitFor(async () => (await admittedNames(ctx, writer)).includes(DISCOVER))
      assert.equal((await admittedNames(ctx, writer)).includes(publicToolName('write_file')), false)
      const result = await stale.execute({ path: 'new.txt', content: 'blocked', expectedRevision: 'absent' }, { agent: writer, signal: new AbortController().signal })
      assert.equal(result.status, 'rejected')
      assert.equal(fs.existsSync(path.join(dir, 'new.txt')), false)
      assert.ok((await admittedNames(ctx, readOnly)).includes(DISCOVER))
      await nextStep(ctx, readOnly)
      assert.ok((await admittedNames(ctx, readOnly)).includes(publicToolName('stat')), 'another session change must not discard this pending activation')
    } finally { await shutdown(ctx) }
  }))
  await test('agent disposal discards both pending and active capabilities', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      const agent = await mint(ctx, 'discovery-disposed', dir)
      await call(ctx, agent, 'discover_tools', { query: 'select:ops_stat' })
      await nextStep(ctx, agent)
      await call(ctx, agent, 'discover_tools', { query: 'select:ops_diff' })
      await ctx.serial('agent/disposed', { agent })
      assert.deepEqual((await admittedNames(ctx, agent)), [])
    } finally { await shutdown(ctx) }
  }))
  await test('discovery and PTC publication converge without rebuilding unchanged scoped tools', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      ctx.provide('ptcRuntime', { language: 'typescript' })
      await ctx.plugin(legacyComponent(ptc), { required: true })
      const native = await mint(ctx, 'discovery-coexist-native', dir)
      const code = await mint(ctx, 'discovery-coexist-ptc', dir)
      const lift = selectExecutor(code.ctx, 'ptc')
      await waitFor(async () => (await admittedNames(ctx, code)).includes(publicToolName('load_sdk')) && scopedToolNames(ctx, native).includes(DISCOVER))
      await call(ctx, native, 'discover_tools', { query: 'select:ops_stat' })
      await nextStep(ctx, native)
      await waitFor(async () => (await admittedNames(ctx, code)).includes(publicToolName('load_sdk')))
      const stable = ctx.get('tools').get(DISCOVER, native)
      for (let i = 0; i < 3; i++) await assemble(ctx, code)
      assert.equal(ctx.get('tools').get(DISCOVER, native), stable)
      assert.equal((await admittedNames(ctx, code)).includes(publicToolName('stat')), false)
      lift()
    } finally { await shutdown(ctx) }
  }))
  await test('a foreign ancestor source remains authoritative for a later discovery consumer', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      ctx.provide('ptcRuntime', { language: 'typescript' })
      const adapter = definition('stat', async () => ({ status: 'completed', owner: 'ptc-adapter' }))
      const dispose = ctx.tools.register(adapter)
      const code = await mint(ctx, 'discovery-sdk-code', dir)
      selectExecutor(code.ctx, 'ptc')
      const assembly = await assemble(ctx, code)
      assert.deepEqual(assembly.tools.map(tool => tool.name), ['run_code'])
      assert.equal(lookupOf(ctx.get('tools'), publicToolName('stat'), code), adapter)
      assert.equal((await admittedNames(ctx, code)).includes(DISCOVER), false)
      dispose()
    } finally { await shutdown(ctx) }
  }))
  await test('pure PTC presentation withdraws Native discovery and advanced registrations', () => withTempDir('discovery', async dir => {
    const { ctx } = await boot()
    try {
      const agent = await mint(ctx, 'discovery-mode', dir)
      await call(ctx, agent, 'discover_tools', { query: 'select:ops_stat' })
      await nextStep(ctx, agent)
      ctx.provide('ptcRuntime', { language: 'typescript' })
      const cached = lookupOf(ctx.get('tools'), publicToolName('stat'), agent)
      const lift = selectExecutor(agent.ctx, 'ptc')
      const immediate = assemble(ctx, agent)
      const cachedCall = cached.execute({ path: '.' }, { agent, signal: new AbortController().signal })
      const immediateResult = await immediate
      assert.ok(immediateResult.sections.every(section => !section.text.includes(publicToolName('stat'))), 'immediate PTC assembly must not expose a stale Native SDK')
      assert.equal((await cachedCall).status, 'rejected', 'cached Native definitions cannot execute during withdrawal')
      await waitFor(async () => !(await admittedNames(ctx, agent)).includes(DISCOVER))
      const result = await assemble(ctx, agent)
      assert.deepEqual(result.tools.map(tool => tool.name), ['run_code'])
      assert.ok(result.sections.every(section => !section.text.includes(publicToolName('stat'))))
      lift(); selectExecutor(agent.ctx, 'native')
      await waitFor(async () => (await admittedNames(ctx, agent)).includes(DISCOVER))
      assert.ok((await admittedNames(ctx, agent)).includes(publicToolName('stat')))
    } finally { await shutdown(ctx) }
  }))
}

export { boot as bootDiscoveryHost, mint as mintDiscoveryAgent, nextStep as discoveryNextStep }
