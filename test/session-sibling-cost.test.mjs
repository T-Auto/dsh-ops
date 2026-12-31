/** Opening one session must not make every live session re-read the tool registry (#1143, #1301). */
import { createScope } from '@deepseek-ai/dsh-scope'
import { onToolChange, withToolChange } from '../lib/publication/changes.js'
import { publicationReady, publicationRegistration } from '../lib/publication/reentry.js'
import { acquire } from '../lib/publication/registrar.js'
import { mountReplacements } from '../lib/publication/replacements.js'
import { mountNative } from '../lib/publication/native.js'
import { resolveConfig } from '../lib/config.js'
import { surfaceOf } from '../lib/publication/surface.js'
import { installHostShellDenial } from '../lib/assembly/host-shell.js'
import { registerConditional, toolDefinitions } from '../lib/host/tool-registry.js'
import { publicToolName } from '../lib/policy.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { lookupOf } from './lib/tools-service.mjs'
import { assert, test, report } from './lib/harness.mjs'

const metadata = { description: 'fixture', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] } }
const tool = name => ({ ...metadata, name, execute: async () => ({}) })
const session = (ctx, id, parent) => {
  const agent = { id, session: { id } }
  agent.ctx = createScope(ctx, agent, parent ? { parent } : undefined).ctx
  return agent
}
const grantTo = agent => ({ consumer: {}, agent, token: {}, entitled: true, dispatch: async () => ({}) })
const settle = async () => { for (let i = 0; i < 4; ++i) await new Promise(resolve => setImmediate(resolve)) }

/** Record the viewing scope of every read that reaches the host's tools service. */
function recordRegistryReads(tools) {
  const service = tools[Symbol.for('cordis.original')] ?? tools
  const reads = []
  const wrap = (owner, key, scopeIndex) => {
    const original = owner[key]
    owner[key] = function (...args) { reads.push(args[scopeIndex]); return original.apply(this, args) }
  }
  wrap(service, 'getRegistration', 1)
  wrap(service, 'getAll', 0)
  wrap(service.registrations, 'getAll', 0)
  return { reset: () => { reads.length = 0 }, count: () => reads.length,
    of: scopes => reads.filter(scope => scopes.includes(scope)).length }
}

await test('publishing a tool in a new session reads nothing from the sessions already open', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const open = ['first', 'second', 'third'].map(id => session(ctx, id))
    for (const agent of open) (await acquire(agent.ctx, agent, 'sibling_fixture', metadata)).grant(grantTo(agent))
    const added = session(ctx, 'added')
    const reads = recordRegistryReads(tools)

    const lease = await acquire(added.ctx, added, 'sibling_fixture', metadata)
    lease.grant(grantTo(added))
    await lease.ready()

    assert.ok(lookupOf(tools, 'sibling_fixture', added), 'the new session publishes its tool')
    assert.equal(reads.of(open), 0)

    reads.reset()
    lease.dispose()
    assert.equal(lookupOf(tools, 'sibling_fixture', added), undefined, 'the new session withdraws its tool')
    assert.equal(reads.of(open), 0)
  } finally { await shutdown(ctx) }
})

await test('replacing an official tool in a new session reads nothing from the sessions already open', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const agents = ['first', 'second', 'third'].map(id => session(ctx, id))
    const open = [...agents]
    ctx.provide('agents', { list: () => agents })
    const counterpart = publicToolName('inspect_local_file')
    tools.register(tool('read'))
    tools.register(tool(counterpart))
    await ctx.plugin({ apply(inner) { mountReplacements(inner, { id: 'sibling-cost', targets: new Map([['read', counterpart]]),
      gate: { allows: () => true }, keepOfficial: () => false }) } })
    await settle()
    const added = session(ctx, 'added')
    agents.push(added)
    const reads = recordRegistryReads(tools)

    await ctx.serial('agent/created', { agent: added, source: 'create' })
    await settle()

    assert.equal(lookupOf(tools, 'read', added), undefined, 'the new session hides the official tool')
    assert.equal(reads.of(open), 0)
  } finally { await shutdown(ctx) }
})

await test('a scoped registration that lands from the retry queue still names its scope, and so does its withdrawal', async () => {
  const { ctx } = await bootHost()
  try {
    const agent = session(ctx, 'queued')
    const announced = []
    onToolChange(ctx, scopes => { announced.push(scopes) })
    let refusing = true
    const dispose = publicationRegistration(agent.ctx, () => {
      if (refusing) throw new Error('session append cannot reenter while another append is being published')
      return agent.ctx.get('tools').register(tool('queued_fixture'))
    }, agent)
    refusing = false
    await publicationReady(dispose)
    assert.deepEqual(announced, [[agent]])
    dispose()
    assert.deepEqual(announced, [[agent], [agent]])
  } finally { await shutdown(ctx) }
})

await test('a registration without a scope is announced as a change that may concern every session', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const announced = []
    onToolChange(ctx, scopes => { announced.push(scopes) })
    publicationRegistration(ctx, () => tools.register(tool('global_fixture')))
    assert.deepEqual(announced, [undefined])
  } finally { await shutdown(ctx) }
})

await test('listing one session costs the same number of reads however many sessions publish the same tools', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const names = ['listed_one', 'listed_two']
    const publish = agent => names.forEach(name => registerConditional(agent.ctx.get('tools'), tool(name), { whenSync: () => false }))
    const viewed = session(ctx, 'viewed')
    publish(viewed)
    const reads = recordRegistryReads(tools)
    assert.deepEqual(toolDefinitions(tools, viewed).map(definition => definition.name).sort(), names)
    const alone = reads.count()

    for (let i = 0; i < 5; ++i) publish(session(ctx, 'other-' + i))
    reads.reset()
    assert.deepEqual(toolDefinitions(tools, viewed).map(definition => definition.name).sort(), names)
    assert.equal(reads.count(), alone)
  } finally { await shutdown(ctx) }
})

await test('a scoped registration in a parent session still withdraws the fallback its child published', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const parent = session(ctx, 'parent'), child = session(ctx, 'child', parent)
    const lease = await acquire(child.ctx, child, 'inherited_fixture', metadata)
    lease.grant(grantTo(child))
    const source = tool('inherited_fixture')
    publicationRegistration(parent.ctx, () => parent.ctx.get('tools').register(source), parent)
    assert.equal(lookupOf(tools, 'inherited_fixture', child), source)
  } finally { await shutdown(ctx) }
})

for (const shared of ['every session', 'their parent session']) {
  await test(`a source registered for ${shared} withdraws the fallback of every session that published one`, async () => {
    const { ctx, tools } = await bootHost()
    try {
      const parent = shared === 'their parent session' ? session(ctx, 'parent') : undefined
      const open = ['first', 'second', 'third'].map(id => session(ctx, id, parent))
      for (const agent of open) (await acquire(agent.ctx, agent, 'shared_fixture', metadata)).grant(grantTo(agent))
      const source = tool('shared_fixture')
      // Another plugin registers directly, not through this package's queue, so each
      // session's withdrawal announces itself while the others still owe theirs.
      const register = () => (parent?.ctx ?? ctx).get('tools').register(source)
      if (parent) withToolChange([parent], register)
      else register()
      for (const agent of open) assert.equal(lookupOf(tools, 'shared_fixture', agent), source, agent.id)
    } finally { await shutdown(ctx) }
  })
}

await test('a counterpart withdrawn in another session while a new one hides its official tool gives the official tool back', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const counterpart = publicToolName('inspect_local_file')
    const open = session(ctx, 'open'), added = session(ctx, 'added'), agents = [open]
    ctx.provide('agents', { list: () => agents })
    tools.register(tool('read'))
    const withdraw = publicationRegistration(open.ctx, () => open.ctx.get('tools').register(tool(counterpart)), open)
    added.ctx.get('tools').register(tool(counterpart))
    await ctx.plugin({ apply(inner) { mountReplacements(inner, { id: 'nested-withdrawal', targets: new Map([['read', counterpart]]),
      gate: { allows: () => true }, keepOfficial: () => false }) } })
    await settle()
    assert.equal(lookupOf(tools, 'read', open), undefined, 'the open session starts with the official tool hidden')
    let withdrawn = false
    ctx.on('tools/change', () => {
      if (withdrawn || lookupOf(tools, 'read', added)) return
      withdrawn = true
      withdraw()
    }, { global: true })
    agents.push(added)

    await ctx.serial('agent/created', { agent: added, source: 'create' })
    await settle()

    assert.equal(withdrawn, true)
    assert.equal(lookupOf(tools, counterpart, open), undefined)
    assert.ok(lookupOf(tools, 'read', open), 'a session must never lose both tools')
  } finally { await shutdown(ctx) }
})

await test('a registration without a scope that lands inside another session\'s change still reaches every session', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const writer = session(ctx, 'writer'), open = session(ctx, 'open')
    ;(await acquire(open.ctx, open, 'queued_global_fixture', metadata)).grant(grantTo(open))
    const source = tool('queued_global_fixture')
    let queued = false
    ctx.on('tools/change', () => {
      if (queued) return
      queued = true
      publicationRegistration(ctx, () => tools.register(source))
    }, { global: true })
    withToolChange([writer], () => publicationRegistration(writer.ctx, () => writer.ctx.get('tools').register(tool('unrelated')), writer))
    await settle()
    assert.equal(lookupOf(tools, 'queued_global_fixture', open), source)
  } finally { await shutdown(ctx) }
})

await test('a refresh that failed is retried on the next change, whichever session it names', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const open = session(ctx, 'open'), other = session(ctx, 'other')
    ;(await acquire(open.ctx, open, 'retried_fixture', metadata)).grant(grantTo(open))
    let failing = false
    tools.include({ get: () => undefined, getAll: () => { if (failing) throw new Error('transient registry failure'); return [] } })
    failing = true
    assert.throws(() => ctx.emit('tools/change'))
    failing = false
    assert.equal(lookupOf(tools, 'retried_fixture', open), undefined, 'the failed refresh withdrew the tool')
    withToolChange([other], () => other.ctx.get('tools').register(tool('unrelated')))
    assert.ok(lookupOf(tools, 'retried_fixture', open))
  } finally { await shutdown(ctx) }
})

await test('another session withdrawing a tool leaves the listing of an open session in the same order', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const publish = (agent, name) => registerConditional(agent.ctx.get('tools'), tool(name), { whenSync: () => false })
    const other = session(ctx, 'other'), open = session(ctx, 'open')
    const withdraw = publish(other, 'order_one')
    publish(other, 'order_two')
    publish(open, 'order_one')
    publish(open, 'order_two')
    const before = surfaceOf(tools, open)
    withdraw()
    assert.equal(surfaceOf(tools, open), before)
  } finally { await shutdown(ctx) }
})

await test('denying a host shell tool in a new session names that session', async () => {
  const { ctx, tools } = await bootHost()
  try {
    tools.register(tool('bash'))
    await ctx.plugin({ inject: ['tools'], apply(inner) { installHostShellDenial(inner, { deniedHostTools: ['bash'] }) } })
    const added = session(ctx, 'added')
    const announced = []
    onToolChange(ctx, scopes => { announced.push(scopes) })
    await ctx.serial('agent/created', { agent: added, source: 'create' })
    assert.equal(lookupOf(tools, 'bash', added), undefined)
    assert.deepEqual(announced, [[added]])
  } finally { await shutdown(ctx) }
})

await test('a scoped registration inside another session\'s window names only its own session', async () => {
  const { ctx } = await bootHost()
  try {
    const first = session(ctx, 'first'), second = session(ctx, 'second')
    const announced = []
    onToolChange(ctx, scopes => { announced.push(scopes) })
    withToolChange([first], () => {
      publicationRegistration(second.ctx, () => second.ctx.get('tools').register(tool('isolated_fixture')), second)
    })
    assert.deepEqual(announced, [[second]])
  } finally { await shutdown(ctx) }
})

await test('a non-shared resident native tool names its session when published and withdrawn', async () => {
  const { ctx } = await bootHost()
  try {
    const agents = [], announced = []
    ctx.provide('agents', { list: () => agents })
    ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: process.cwd() }) })
    ctx.provide('subprocess', { spawn() { throw new Error('fixture never executes') } })
    await ctx.plugin({ apply(inner) {
      mountNative(inner, resolveConfig({ binaryPath: process.execPath, required: true }), {
        id: 'non-shared-resident', tools: ['replace'], section: null, gate: { allows: () => true },
      })
    } })
    const added = session(ctx, 'added')
    onToolChange(ctx, scopes => { announced.push(scopes) })
    agents.push(added)
    await ctx.serial('agent/created', { agent: added })
    await settle()
    assert.ok(lookupOf(ctx.get('tools'), publicToolName('replace'), added), 'the non-shared resident tool is published')
    assert.ok(announced.length > 0 && announced.every(scopes => scopes?.length === 1 && scopes[0] === added),
      'publishing a non-shared resident names only its session')
    announced.length = 0
    await ctx.serial('agent/disposed', { agent: added })
    await settle()
    assert.ok(announced.length > 0 && announced.every(scopes => scopes?.length === 1 && scopes[0] === added),
      'withdrawing a non-shared resident names only its session')
  } finally { await shutdown(ctx) }
})

report('session-sibling-cost')
