import { bootHost } from './lib/host.mjs'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { assert, test, report } from './lib/harness.mjs'
import { definitionsOf } from './lib/tools-service.mjs'
import {
  hostToolKnown,
  mountSurfaceLock,
  LOCK_ALWAYS_VISIBLE,
  LOCK_COMPLEMENTARY_OFFICIAL_TOOLS,
  LOCK_CORE_OFFICIAL_TOOLS,
  LOCK_ON_DEMAND_OFFICIAL_TOOLS,
} from '../lib/ptc/surface-lock.js'

/** One inert definition: the surface lock filters names, never behaviour. */
const tool = name => ({ name, description: name, parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
const REPLACED = ['bash', 'edit', 'glob', 'grep', 'pwsh', 'pwsh_persistent', 'read', 'write']
const COMPLEMENTARY = ['job_kill', 'job_list', 'job_output', 'read_image', 'web_fetch', 'web_search']
const ON_DEMAND = ['cua_run_code', 'plugin_manager', 'schedule_create', 'schedule_delete', 'schedule_list', 'schedule_update']

/** A real tool registry plus one agent scope, mirroring how the host mints an agent. */
async function scopeFixture(profileTools) {
  const { ctx, tools } = await bootHost({})
  for (const name of profileTools) tools.register(tool(name))
  const base = createScope(ctx, { preset: 'fixture' }).ctx
  const agent = { id: 'lock-1', session: { id: 'lock-1', mode: 'danger-full-access', header: { cwd: process.cwd(), agentPreset: 'fixture' } } }
  await base.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent, { parent: scopeOf(base) }).ctx } })
  return { ctx, agent, names: () => definitionsOf(tools, agent).map(definition => definition.name).sort() }
}

await test('the catalog lock keeps research, job and image tools and defers low-frequency host tools', async () => {
  assert.deepEqual([...LOCK_COMPLEMENTARY_OFFICIAL_TOOLS].sort(), [...COMPLEMENTARY].sort())
  assert.deepEqual([...LOCK_ON_DEMAND_OFFICIAL_TOOLS].sort(), [...ON_DEMAND].sort())
  const profile = [...REPLACED, ...COMPLEMENTARY, ...ON_DEMAND, 'skill', 'ops_status', 'ops_bash', 'ops_inspect_local_file', 'webctl_tools', 'other_tool']
  const { ctx, agent, names } = await scopeFixture(profile)
  const warnings = [], hidden = []
  const lock = mountSurfaceLock(agent, () => [], message => warnings.push(message), names => hidden.push([...names]))
  const visible = await names()
  assert.deepEqual(visible, [...COMPLEMENTARY, 'ops_bash', 'ops_inspect_local_file', 'ops_status', 'skill'].sort())
  assert.deepEqual(hidden, [[...REPLACED, ...ON_DEMAND, 'other_tool', 'webctl_tools'].sort()], 'unselected low-frequency host and third-party profile tools stay behind the catalog lock')
  assert.deepEqual(warnings, [], 'a successful lock is silent')
  lock.dispose()
  assert.deepEqual(await names(), [...profile].sort(), 'disposing restores the whole inherited surface')
  await ctx.fiber.dispose()
})

await test('outside catalog mode replaced and low-frequency host tools are hidden while third-party tools stay', async () => {
  const profile = [...REPLACED, ...COMPLEMENTARY, ...ON_DEMAND, 'skill', 'ops_bash', 'ops_status', 'webctl_tools']
  const { ctx, agent, names } = await scopeFixture(profile)
  const hidden = []
  const lock = mountSurfaceLock(agent, () => [], () => {}, names => hidden.push([...names]), () => false)
  assert.deepEqual(await names(), [...COMPLEMENTARY, 'ops_bash', 'ops_status', 'skill', 'webctl_tools'].sort())
  assert.deepEqual(hidden, [[...REPLACED, ...ON_DEMAND].sort()], 'the report names replaced and deferred official tools')
  lock.dispose()
  assert.deepEqual(await names(), [...profile].sort())
  await ctx.fiber.dispose()
})

await test('a kept selection reveals a replaced, deferred or cataloged tool and withdrawing it hides it again', async () => {
  const { ctx, agent, names } = await scopeFixture([...REPLACED, 'schedule_create', 'web_search', 'web_fetch', 'job_list', 'webctl_tools'])
  const kept = new Set(), lock = mountSurfaceLock(agent, () => [...kept], () => {})
  assert.deepEqual(await names(), ['job_list', 'web_fetch', 'web_search'])
  kept.add('read'); kept.add('schedule_create'); kept.add('webctl_tools')
  lock.refresh()
  assert.deepEqual(await names(), ['job_list', 'read', 'schedule_create', 'web_fetch', 'web_search', 'webctl_tools'])
  kept.delete('read'); kept.delete('schedule_create'); kept.delete('webctl_tools')
  lock.refresh()
  assert.deepEqual(await names(), ['job_list', 'web_fetch', 'web_search'], 'withdrawing selections hides the replaced, deferred and third-party tools again')
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('delegation, skills and restored core official tools stay visible beside replaced tools', async () => {
  const restored = ['create_goal', 'get_goal', 'update_goal', 'todo_write', 'present', 'exit_plan_mode', 'ask_user_question']
  assert.deepEqual([...LOCK_CORE_OFFICIAL_TOOLS].sort(), [...restored].sort(),
    'the lock allowlist covers every tool mounted by the restored upstream core rows (#1209)')
  const { ctx, agent, names } = await scopeFixture([...LOCK_ALWAYS_VISIBLE, ...restored, ...REPLACED, 'web_search', 'webctl_tools'])
  const lock = mountSurfaceLock(agent, () => [], () => {})
  assert.deepEqual(await names(), [...LOCK_ALWAYS_VISIBLE, ...restored, 'web_search'].sort())
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('a restriction that announces itself synchronously cannot recurse', async () => {
  const installs = [], lifts = [], kept = new Set()
  let lock
  const fake = {
    names: () => ({ restrictable: new Set(['read', 'webctl_tools']) }),
    restrict({ deny }) {
      installs.push([...deny])
      lock?.refresh()
      return () => { lifts.push([...deny]); lock?.refresh() }
    },
  }
  const agent = { id: 'lock-reentrant', ctx: { get: name => name === 'tools' ? fake : undefined } }
  lock = mountSurfaceLock(agent, () => [...kept], () => {}, undefined, () => false)
  assert.deepEqual(installs, [['read']], 'only the replaced official name is denied; the third-party tool stays visible')
  assert.deepEqual(lifts, [], 'nothing was lifted during the install')
  kept.add('read')
  lock.refresh()
  assert.deepEqual(lifts, [['read']], JSON.stringify(lifts))
  assert.deepEqual(installs, [['read']], 'revealing the last replaced name leaves no restriction to install')
  lock.dispose()
})

await test('a refused restriction degrades to no lock and says so once', async () => {
  const warnings = [], reports = []
  const fake = {
    names: () => ({ restrictable: new Set(['read', 'webctl_tools']) }),
    restrict() { throw new Error('restriction refused by the host') },
  }
  const agent = { id: 'lock-refused', ctx: { get: name => name === 'tools' ? fake : undefined } }
  const lock = mountSurfaceLock(agent, () => [], message => warnings.push(message), names => reports.push([...names]), () => false)
  assert.deepEqual(warnings.length, 1, JSON.stringify(warnings))
  assert.match(warnings[0], /surface lock was not installed/u)
  assert.deepEqual(reports, [], 'a refused filter never claims to have hidden anything')
  lock.refresh()
  assert.equal(warnings.length, 2, 'each attempt reports its own refusal')
  lock.dispose()
})

await test('registry names track late registration, removal and non-replaced tools without masking them', () => {
  const names = new Set(['read', 'run_code', 'extra'])
  let hidden = []
  const tools = {
    names(scope) { assert.equal(scope, agent); return { known: names, restrictable: names } },
    getAll: () => [{ name: 'run_code' }],
    restrict({ deny }) { hidden = deny; return () => { hidden = [] } },
  }
  const agent = { ctx: { get: () => tools } }
  const lock = mountSurfaceLock(agent, () => [], () => {}, undefined, () => false)
  assert.deepEqual(hidden, ['read'], 'extra and run_code are not replaced official tools')
  assert.equal(hostToolKnown(tools, agent, 'extra'), true)
  names.add('late')
  lock.refresh()
  assert.deepEqual(hidden, ['read'])
  names.delete('read')
  lock.refresh()
  assert.deepEqual(hidden, [])
  assert.equal(hostToolKnown(tools, agent, 'read'), false)
  lock.dispose()
  assert.deepEqual(hidden, [])
})

await test('missing name views, empty filters and failed cleanup are diagnosed', () => {
  const warnings = []
  const tools = { restrict: () => () => { throw new Error('cleanup') } }
  const lock = mountSurfaceLock({ ctx: { get: () => tools } }, () => [], message => warnings.push(message), undefined, () => false)
  lock.refresh()
  tools.names = () => ({ restrictable: new Set() })
  lock.refresh()
  tools.names = () => ({ restrictable: new Set(['read']) })
  lock.refresh()
  lock.dispose()
  assert.equal(warnings.length, 3)
  assert.match(warnings[0], /missing tools.names/)
  assert.match(warnings[1], /no inherited tools/)
  assert.match(warnings[2], /cleanup failed/)
})
report('ptc-surface-lock')
