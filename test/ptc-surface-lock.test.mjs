import { bootHost } from './lib/host.mjs'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { onToolChange } from '../lib/publication/changes.js'
import { assert, test, report } from './lib/harness.mjs'
import { definitionsOf } from './lib/tools-service.mjs'
import {
  hostToolKnown,
  mountSurfaceLock,
  LOCK_ALWAYS_VISIBLE,
  LOCK_CORE_OFFICIAL_TOOLS,
  LOCK_RESTORED_OFFICIAL_TOOLS,
} from '../lib/ptc/surface-lock.js'

/** One inert definition: the surface lock filters names, never behaviour. */
const tool = name => ({ name, description: name, parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })

/** A real tool registry plus one agent scope, mirroring how the host mints an agent. */
async function scopeFixture(profileTools) {
  const { ctx, tools } = await bootHost({})
  for (const name of profileTools) tools.register(tool(name))
  const base = createScope(ctx, { preset: 'fixture' }).ctx
  const agent = { id: 'lock-1', session: { id: 'lock-1', mode: 'danger-full-access', header: { cwd: process.cwd(), agentPreset: 'fixture' } } }
  await base.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent, { parent: scopeOf(base) }).ctx } })
  return { ctx, agent, names: () => definitionsOf(tools, agent).map(definition => definition.name).sort() }
}

await test('the lock attributes its restriction and release to the owning scope', async () => {
  const { ctx, agent } = await scopeFixture(['webctl_tools'])
  const announced = []
  const stop = onToolChange(ctx, scopes => { announced.push(scopes) })
  try {
    const lock = mountSurfaceLock(agent, () => [], () => {})
    lock.dispose()
    assert.deepEqual(announced, [[agent], [agent]])
  } finally {
    stop()
    await ctx.fiber.dispose()
  }
})

await test('the lock hides every profile tool the keep list does not name', async () => {
  const { ctx, agent, names } = await scopeFixture(['webctl_tools', 'codeidx_tools'])
  assert.deepEqual(await names(), ['codeidx_tools', 'webctl_tools'])
  const warnings = []
  const hidden = []
  // The compact preset's contract: a third-party plugin has no surface at all until a
  // catalog entry describes its tool. An undescribed name is hidden too, which is the
  // deliberate consequence the docs state rather than an oversight.
  const lock = mountSurfaceLock(agent, () => [], message => warnings.push(message), names => hidden.push([...names]))
  assert.deepEqual(await names(), [], 'a bare keep list hides every profile tool')
  assert.deepEqual(hidden, [['codeidx_tools', 'webctl_tools']], 'the report is the truth about what was hidden')
  assert.deepEqual(warnings, [], 'a successful lock is silent')
  lock.dispose()
  assert.deepEqual(await names(), ['codeidx_tools', 'webctl_tools'], 'disposing restores the profile surface')
  await ctx.fiber.dispose()
})

await test('the lock keeps skills, OPS tools and read_image but hides other inherited official file tools', async () => {
  const { ctx, agent, names } = await scopeFixture(['read', 'read_image', 'grep', 'glob', 'edit', 'write', 'apply_patch', 'skill', 'webctl_tools', 'ops_status', 'ops_bash'])
  const lock = mountSurfaceLock(agent, () => [], () => {})
  const visible = await names()
  assert.deepEqual(visible, ['read_image', 'skill', 'ops_bash', 'ops_status'].sort())
  assert.ok(visible.includes('ops_bash'), 'the PTC scope lock never hides the published Bash tool')
  assert.equal(visible.includes('apply_patch'), false, 'the official patch tool stays hidden from ops-ptc')
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('refresh reveals a mounted selection and hides it again when withdrawn', async () => {
  const { ctx, agent, names } = await scopeFixture(['webctl_tools', 'codeidx_tools'])
  const kept = new Set()
  const lock = mountSurfaceLock(agent, () => [...kept], () => {})
  assert.deepEqual(await names(), [])
  // Selecting one directory entry lifts the lock for that name only: this is the
  // mount semantics of a host catalog entry.
  kept.add('webctl_tools')
  lock.refresh()
  assert.deepEqual(await names(), ['webctl_tools'])
  kept.add('codeidx_tools')
  lock.refresh()
  assert.deepEqual(await names(), ['codeidx_tools', 'webctl_tools'])
  kept.delete('webctl_tools')
  lock.refresh()
  assert.deepEqual(await names(), ['codeidx_tools'], 'withdrawing a selection hides the tool again')
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('the delegation and model-discovery tools stay visible under their real names', async () => {
  const retained = ['subagent', 'subagent_fork', 'list_agents', 'send_message', 'wait_agent', 'list_subagent_models', 'skill']
  assert.deepEqual([...LOCK_ALWAYS_VISIBLE].sort(), [...retained].sort(),
    'the lock names the real host tools, not the plugin row id')
  assert.equal(LOCK_ALWAYS_VISIBLE.includes('subagent-control'), false, 'a plugin row id is not a tool name')
  assert.equal(LOCK_ALWAYS_VISIBLE.includes('interrupt_agent'), false, 'upstream disables interrupt_agent in this preset')
  const { ctx, agent, names } = await scopeFixture([...retained, 'interrupt_agent', 'webctl_tools'])
  const lock = mountSurfaceLock(agent, () => [], () => {})
  // #1139's contract: the compact preset keeps delegation, so a lockdown that only
  // targets plugins must not quietly take it away again.
  assert.deepEqual(await names(), [...retained].sort())
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('the restored official capability tools survive the strict directory lock', async () => {
  const restored = [
    'job_output', 'job_list', 'job_kill',
    'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit',
    'web_search', 'web_fetch',
    'document_convert', 'document_recalculate', 'document_render',
    'plugin_manager', 'read_image',
  ]
  assert.deepEqual([...LOCK_RESTORED_OFFICIAL_TOOLS].sort(), [...restored].sort(),
    'every restored official tool has an exemption from the directory lock')
  const hidden = ['read', 'write', 'edit', 'grep', 'glob', 'apply_patch', 'webctl_tools']
  const { ctx, agent, names } = await scopeFixture([...restored, ...hidden])
  const lock = mountSurfaceLock(agent, () => [], () => {})
  assert.deepEqual(await names(), [...restored].sort(),
    'restored official tools stay callable without catalog entries; OPS-owned replacements stay hidden')
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('non-strict surfaces hide only replaced official file tools and keep read_image', async () => {
  const { ctx, agent, names } = await scopeFixture([
    'read', 'read_image', 'grep', 'glob', 'edit', 'write', 'apply_patch', 'skill', 'webctl_tools', 'ops_status', 'ops_bash',
  ])
  const lock = mountSurfaceLock(agent, () => [], () => {}, undefined, () => false)
  assert.deepEqual(await names(),
    ['ops_bash', 'ops_status', 'read_image', 'skill', 'webctl_tools'].sort(),
    'without a catalog the lock hides replaced official files but keeps read_image and unrelated profile tools')
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('the official goal, todo, present, plan-mode and question tools survive the lockdown', async () => {
  const restored = ['create_goal', 'get_goal', 'update_goal', 'todo_write', 'present', 'exit_plan_mode', 'ask_user_question']
  assert.deepEqual([...LOCK_CORE_OFFICIAL_TOOLS].sort(), [...restored].sort(),
    'the lock allowlist covers every tool mounted by the restored upstream core rows (#1209)')
  const { ctx, agent, names } = await scopeFixture([...restored, 'webctl_tools', 'codeidx_tools'])
  const hidden = []
  const lock = mountSurfaceLock(agent, () => [], () => {}, names => hidden.push([...names]))
  // The JSON directory has no replacement for these official tools, so mounting
  // their upstream rows is only useful if the lock keeps them visible (#1209).
  assert.deepEqual(await names(), [...restored].sort())
  assert.deepEqual(hidden, [['codeidx_tools', 'webctl_tools']], 'other profile tools stay hidden')
  lock.dispose()
  await ctx.fiber.dispose()
})

await test('a restriction that announces itself synchronously cannot recurse', async () => {
  // The host emits `tools/change` from inside restrict() and from the disposer, before
  // the caller has stored anything. A refresh wired to that event re-enters the lock;
  // the guard has to swallow the change our own install caused.
  const installs = []
  const lifts = []
  const kept = new Set()
  let lock
  const fake = {
    names: () => ({ restrictable: new Set(['webctl_tools', 'codeidx_tools']) }),
    restrict({ deny }) {
      installs.push([...deny])
      // Exactly what dsh-tools does: announce synchronously, then return the disposer.
      lock?.refresh()
      return () => { lifts.push([...deny]); lock?.refresh() }
    },
  }
  const agent = { id: 'lock-reentrant', ctx: { get: name => name === 'tools' ? fake : undefined } }
  lock = mountSurfaceLock(agent, () => [...kept], () => {})
  assert.deepEqual(installs, [['codeidx_tools', 'webctl_tools']], 'the first install denies both names')
  assert.deepEqual(lifts, [], 'nothing was lifted during the install')
  // Keeping one name changes the deny list: the old filter is lifted, the new one
  // installed, and each of those announces a change the guard must swallow.
  kept.add('codeidx_tools')
  lock.refresh()
  assert.deepEqual(lifts, [['codeidx_tools', 'webctl_tools']], JSON.stringify(lifts))
  assert.deepEqual(installs, [['codeidx_tools', 'webctl_tools'], ['webctl_tools']], JSON.stringify(installs))
  lock.dispose()
})
await test('a refused restriction degrades to no lock and says so once', async () => {
  // The contract the docs promise: a host that refuses the filter leaves every profile
  // tool visible and logs one warning, instead of taking the row down.
  const warnings = []
  const reports = []
  const fake = {
    names: () => ({ restrictable: new Set(['webctl_tools', 'codeidx_tools']) }),
    restrict() { throw new Error('restriction refused by the host') },
  }
  const agent = { id: 'lock-refused', ctx: { get: name => name === 'tools' ? fake : undefined } }
  const lock = mountSurfaceLock(agent, () => [], message => warnings.push(message), names => reports.push([...names]))
  assert.deepEqual(warnings.length, 1, JSON.stringify(warnings))
  assert.match(warnings[0], /surface lock was not installed/u)
  assert.deepEqual(reports, [], 'a refused filter never claims to have hidden anything')
  lock.refresh()
  assert.equal(warnings.length, 2, 'each attempt reports its own refusal')
  lock.dispose()
})
await test('registry names survive masking and track late registration and removal', () => {
  const names = new Set(['read', 'run_code', 'extra'])
  let hidden = []
  const tools = {
    names(scope) { assert.equal(scope, agent); return { known: names, restrictable: names } },
    getAll: () => [{ name: 'run_code' }],
    restrict({ deny }) { hidden = deny; return () => { hidden = [] } },
  }
  const agent = { ctx: { get: () => tools } }
  const lock = mountSurfaceLock(agent, () => [], assert.fail)
  assert.deepEqual(hidden, ['extra', 'read'])
  assert.equal(hostToolKnown(tools, agent, 'extra'), true)
  names.add('late')
  lock.refresh()
  assert.deepEqual(hidden, ['extra', 'late', 'read'])
  names.delete('extra')
  lock.refresh()
  assert.deepEqual(hidden, ['late', 'read'])
  assert.equal(hostToolKnown(tools, agent, 'extra'), false)
  lock.dispose()
  assert.deepEqual(hidden, [])
})

await test('missing name views, empty filters and failed cleanup are diagnosed', () => {
  const warnings = []
  const tools = { restrict: () => () => { throw new Error('cleanup') } }
  const lock = mountSurfaceLock({ ctx: { get: () => tools } }, () => [], message => warnings.push(message))
  lock.refresh()
  tools.names = () => ({ restrictable: new Set() })
  lock.refresh()
  tools.names = () => ({ restrictable: new Set(['hidden']) })
  lock.refresh()
  lock.dispose()
  assert.equal(warnings.length, 3)
  assert.match(warnings[0], /missing tools.names/)
  assert.match(warnings[1], /no inherited tools/)
  assert.match(warnings[2], /cleanup failed/)
})
report('ptc-surface-lock')
