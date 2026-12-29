/** Opening one session must not make every live session re-read the tool registry (#1143, #1301). */
import { createScope } from '@deepseek-ai/dsh-scope'
import { onToolChange, withToolChange } from '../lib/publication/changes.js'
import { publicationReady, publicationRegistration } from '../lib/publication/reentry.js'
import { acquire } from '../lib/publication/registrar.js'
import { mountReplacements } from '../lib/publication/replacements.js'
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

report('session-sibling-cost')
