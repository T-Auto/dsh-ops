import fs from 'node:fs'
import path from 'node:path'
import { admissionCarrier, selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
/** Real host/PTC loader integration; no native file operation is exercised here. */
import { createScope } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import { WizardActions } from '../lib/settings/wizard-actions.js'
import { mountPtc } from '../lib/publication/ptc.js'
import { withToolChange } from '../lib/publication/changes.js'
import { resolveModeConfig } from '../lib/presets/config.js'
import { publicToolName } from '../lib/policy.js'
import { toolDefinitions, toolExecutable, toolLookup } from '../lib/host/tool-registry.js'
import { renderSdkDirectory } from '../lib/projections/ptc/directory.js'
import { assert, test, report, TEST_HOME, waitFor, withTempDir } from './lib/harness.mjs'
import { toolInfoDefinition } from '../lib/projections/ptc/tool-info.js'
import { loadToolIndex } from '../lib/ptc/tool-index.js'
import { bootHost, shutdown } from './lib/host.mjs'

let sequence = 0
const loader = publicToolName('load_sdk')
const section = 'dsh-ops:repository-tooling:mode-ptc'
const step = (ctx, agent) => ctx.serial('session/event', agent.session, { type: 'step/end' })
async function assemblyFor(ctx, agent) { const step = await prepareStep(ctx, agent); try { return step.assembly } finally { step.dispose() } }
const text = async (ctx, agent) => (await assemblyFor(ctx, agent)).sections.filter(row => row.name.startsWith(section)).map(row => row.text).join('\n')
const configured = (ctx, agent) => toolLookup(ctx.get('tools'), loader, agent)?.description.split('): ')[1]?.replace(/\.$/, '').split(', ') ?? []
async function setup(root, config = {}, gate = { allows: () => true }, profile = []) {
  const { ctx, tools: hostTools } = await bootHost()
  // A profile plugin's tool is inherited by every agent scope, which is the only
  // kind the surface lock can restrict; register it before any agent exists.
  const lifts = profile.map(name => hostTools.register({ name, description: name, parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) }))
  const removeProfile = () => { for (const lift of lifts.splice(0)) lift() }
  const agents = []; ctx.provide('agents', { list: () => agents })
  const state = { available: true }
  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem)
  await ctx.plugin(inner => inner.provide('sandboxPolicy', { resolve: ({ session } = {}) => {
    if (!state.available) throw new Error('policy unavailable')
    return { mode: session?.mode ?? 'danger-full-access', workspaceRoot: root, sessionId: session?.id }
  } }))
  await ctx.plugin(NodePtc)
  const mount = () => ctx.plugin({ name: 'ptc-directory-fixture', apply(inner) {
    mountPtc(inner, { binaryPath: process.execPath, required: true, ...config }, gate)
  } })
  const component = await mount()
  // Cordis publishes asynchronous injected scopes after the plugin mount resolves.
  await new Promise(resolve => setImmediate(resolve))
  const mint = async (mode = 'ptc') => {
    const id = 'directory-' + ++sequence
    const agent = { id, session: { id, mode: 'danger-full-access', header: { cwd: root }, append() {}, read() { return [] } } }
    agent.ctx = createScope(ctx, agent).ctx
    agent.presentation = await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, mode) } })
    agents.push(agent); await ctx.serial('agent/created', { agent })
    return agent
  }
  return { ctx, component, mint, mount, state, hostTools, removeProfile }
}
async function code(ctx, agent, body) {
  const result = await executeCall(ctx, { name: 'run_code', callId: 'directory-call-' + ++sequence,
    agent, arguments: { description: 'Exercise PTC SDK selection', code: body } })
  assert.equal(result.isError, false, JSON.stringify(result))
  return result.value.result
}
async function visible(ctx, agent) {
  const captured = await prepareStep(ctx, agent)
  try { return toolDefinitions(ctx.get('tools'), agent, captured.toolSet).map(tool => tool.name).filter(name => name.startsWith('ops_')).sort() }
  finally { captured.dispose() }
}
async function direct(ctx, agent, name, args) {
  const captured = await prepareStep(ctx, agent)
  try {
    const tools = ctx.get('tools')
    const definition = toolExecutable(tools, name, agent, captured.toolSet)
    return await definition.execute(args, { agent, ...admissionCarrier(tools, captured.toolSet), signal: new AbortController().signal })
  } finally { captured.dispose() }
}
const callable = (ctx, agent, raw) => code(ctx, agent, `return typeof tools.${publicToolName(raw)}==='function';`)
const load = (ctx, agent, tools) => code(ctx, agent, `return await tools.${loader}({tools:${JSON.stringify(tools)}});`)

await test('resident directory is at most one pointer; the loader schema owns names and selection semantics', () => {
  assert.equal(renderSdkDirectory([], new Set()), '')
  assert.equal(renderSdkDirectory(['grep'], new Set([publicToolName('grep')])), '')
  const value = renderSdkDirectory(['grep', 'batch'], new Set())
  assert.match(value, /tools\.ops_load_sdk/)
  assert.equal(value.split('\n').length, 1)
  assert.doesNotMatch(value, /- grep:|- batch:|discover_tools|select:/)
})
await test('loader names replace the directory; Node dispatch preserves next-step selection and isolation', () => withTempDir('ptc-directory', async root => {
  const { ctx, mint } = await setup(root, { allowedTools: ['grep', 'stat'], alwaysLoaded: ['stat'] })
  try {
    const a = await mint(), b = await mint(), native = await mint('native')
    assert.deepEqual(configured(ctx, a), ['grep', 'stat', 'result'])
    assert.match(await text(ctx, a), /tools\.ops_load_sdk/)
    assert.equal(await text(ctx, native), '')
    assert.equal(await callable(ctx, a, 'stat'), true)
    assert.equal(await callable(ctx, a, 'result'), false)
    assert.equal((await load(ctx, a, ['batch'])).error.code, 'INVALID_ARGUMENT')
    const selected = await load(ctx, a, ['grep', 'result'])
    assert.equal(selected.status, 'completed'); assert.equal(selected.data.nextTurn, true)
    assert.equal(await callable(ctx, a, 'grep'), false)
    assert.equal(await callable(ctx, a, 'result'), false)
    await text(ctx, a) // assembly cannot commit pending requests
    assert.equal(await callable(ctx, a, 'grep'), false)
    await step(ctx, a)
    assert.equal(await callable(ctx, a, 'grep'), true)
    assert.equal(await callable(ctx, a, 'result'), true)
    assert.equal(await callable(ctx, b, 'grep'), false)
    assert.equal(await callable(ctx, b, 'result'), false)
    assert.doesNotMatch(await text(ctx, a), /For on-demand APIs/)
    assert.match(await text(ctx, b), /For on-demand APIs/)
    const sdk = (await assemblyFor(ctx, a)).sections.find(row => row.name === 'tools:sdk').text
    assert.match(sdk, /ops_result/); assert.match(sdk, /ttlMs/); assert.match(sdk, /maxBytes/)
    assert.match(sdk, /type OpsSdkOutcome</u, 'the ordinary loader also shares identical outcome types')
  } finally { await shutdown(ctx) }
}))
for (const resident of [true, false]) for (const allowedTools of [[], ['stat'], ['read_files']]) {
  await test(`resident=${resident} preserves configured pool ${JSON.stringify(allowedTools)} plus deferred result`, () => withTempDir('ptc-directory-pool', async root => {
    const { ctx, mint } = await setup(root, { allowedTools }, { allows: () => true, resident })
    try {
      const agent = await mint(), eligible = [...allowedTools, 'result']
      assert.deepEqual(configured(ctx, agent), eligible)
      assert.equal(await callable(ctx, agent, 'inspect_local_file'), resident)
      assert.equal(await callable(ctx, agent, 'result'), false)
      for (const raw of eligible) assert.equal(await callable(ctx, agent, raw), false)
      assert.equal((await load(ctx, agent, ['grep'])).error.code, 'INVALID_ARGUMENT')
      assert.equal((await load(ctx, agent, eligible)).status, 'completed')
      await step(ctx, agent)
      for (const raw of eligible) assert.equal(await callable(ctx, agent, raw), true)
      assert.doesNotMatch(await text(ctx, agent), /For on-demand APIs/)
    } finally { await shutdown(ctx) }
  }))
}
await test('current authority narrows configured names; unavailable policy does not publish a stale SDK', () => withTempDir('ptc-directory-policy', async root => {
  const { ctx, mint, state } = await setup(root, { allowedTools: ['grep', 'write_file', 'batch'] })
  try {
    const agent = await mint()
    agent.session.mode = 'read-only'; await ctx.serial('session/event', agent.session, { type: 'sandbox/mode' })
    // #997: a configured name the current authority forbids answers a permission
    // refusal, not a pool refusal — and it never points back at the loader.
    const forbidden = (await load(ctx, agent, ['write_file'])).error
    assert.equal(forbidden.code, 'POLICY_DENIED')
    assert.ok(!forbidden.message.includes('ops_load_sdk'), 'a permission refusal never points at the loader')
    assert.equal((await load(ctx, agent, ['batch'])).error.code, 'POLICY_DENIED')
    assert.equal((await load(ctx, agent, ['grep', 'result'])).status, 'completed')
    state.available = false
    // A host that wraps provider failures keeps its ToolActivationError; the 0.3
    // registry surfaces the same failure unwrapped. Each dialect keeps its own
    // exact shape — the wrapper name is asserted where it is part of the contract,
    // and never relaxed to a bare text match. Neither may publish the stale SDK.
    const legacyActivation = typeof ctx.get('tools').resolve === 'function'
    await assert.rejects(() => text(ctx, agent), error => legacyActivation
      ? error?.name === 'ToolActivationError' && error?.cause?.message === 'policy unavailable'
      : error?.message === 'policy unavailable')
    state.available = true
    await step(ctx, agent)
    assert.equal(await callable(ctx, agent, 'grep'), true)
  } finally { await shutdown(ctx) }
}))
await test('revocation before commit and ownership withdrawal discard pending selections; reload resets result', () => withTempDir('ptc-directory-life', async root => {
  let permitted = true, notify
  const gate = { allows: () => permitted, watch(callback) { notify = callback; return () => { notify = undefined } } }
  const { ctx, component, mint, mount } = await setup(root, { allowedTools: ['write_file'] }, gate)
  try {
    const agent = await mint()
    await load(ctx, agent, ['write_file', 'result'])
    agent.session.mode = 'read-only'; await step(ctx, agent)
    assert.equal(await callable(ctx, agent, 'write_file'), false)
    assert.equal(await callable(ctx, agent, 'result'), true)
    permitted = false; notify()
    assert.equal(await text(ctx, agent), '')
    await waitFor(() => toolLookup(ctx.get('tools'), loader, agent) === undefined)
    await component.dispose()
    permitted = true
    const reloaded = await mount()
    await waitFor(() => toolLookup(ctx.get('tools'), loader, agent) !== undefined)
    assert.equal(await callable(ctx, agent, 'result'), false)
    await reloaded.dispose()
  } finally { await shutdown(ctx) }
}))
await test('nearer scoped loader replaces only its agent pool and unload restores outer names', () => withTempDir('ptc-directory-scope', async root => {
  const { ctx, mint } = await setup(root, { allowedTools: ['grep'] })
  try {
    const owner = await mint(), other = await mint()
    const nearer = await owner.ctx.plugin({ name: 'scoped-directory-fixture', apply(inner) {
      mountPtc(inner, { binaryPath: process.execPath, required: true, allowedTools: ['stat'] })
    } })
    await waitFor(() => configured(ctx, owner).includes('stat'))
    assert.deepEqual(configured(ctx, owner), ['stat', 'result'])
    assert.deepEqual(configured(ctx, other), ['grep', 'result'])
    await nearer.dispose(); await waitFor(() => configured(ctx, owner).includes('grep'))
    assert.deepEqual(configured(ctx, owner), ['grep', 'result'])
  } finally { await shutdown(ctx) }
}))
await test('disabled guidance, dynamic selection and unavailable worker publish no directory', () => withTempDir('ptc-directory-off', async root => {
  for (const [config, gate] of [[{ binaryPath: root + '/missing', required: false }, { allows: () => true }], [{}, { allows: () => true, guidance: false }], [{}, { allows: () => true, dynamic: false }]]) {
    const { ctx, mint } = await setup(root, config, gate)
    try {
      const agent = await mint()
      assert.doesNotMatch(await text(ctx, agent), /For on-demand APIs/)
      if (gate.guidance === false) assert.equal(await text(ctx, agent), '')
      else assert.equal(toolLookup(ctx.get('tools'), loader, agent), undefined)
    } finally { await shutdown(ctx) }
  }
}))
await test('typed directory publishes only discovery and tool info, then mounts one exact selection next step', () => withTempDir('ptc-directory-catalog', async root => {
  const { ctx, mint } = await setup(root, {}, { directory: true, resident: false, allows: () => true, dynamic: true })
  try {
    const owner = await mint(), sibling = await mint()
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
    const receipt = await code(ctx, owner, `const matches = await tools.ops_discover_tool({query:'inspect file'});
      const searchMatches = await tools.ops_discover_tool({query:'workspace search'});
      const info = await tools.ops_tool_info({id:'stat'});
      const selected = await tools.ops_discover_tool({query:'id:stat'});
      return {matches, searchMatches, info, selected, mounted: Object.hasOwn(tools, 'ops_stat')};`)
    assert.ok(receipt.matches.data.matches.some(item => item.id === 'stat'))
    assert.ok(receipt.searchMatches.data.matches.some(item => item.id === 'search'))
    assert.equal(receipt.info.status, 'completed', JSON.stringify(receipt.info))
    assert.equal(receipt.info.data?.id, 'stat')
    assert.equal(receipt.info.data?.executor, 'stat')
    assert.equal(receipt.info.data?.status, 'completed')
    // C7: the unreachable 'not_found' status and the constant 'available' flag are gone.
    assert.equal('available' in receipt.info.data, false)
    assert.equal(receipt.selected.status, 'completed', JSON.stringify(receipt.selected))
    assert.equal(receipt.selected.data?.tool, 'ops_stat', JSON.stringify(receipt.selected))
    assert.equal(receipt.mounted, false, 'selection never binds in the current frozen SDK')
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
    await step(ctx, owner)
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_stat', 'ops_tool_info'])
    // C8: the answer must be the mounted executor's own description, not the one-line
    // catalog summary; a length check stayed green when the source reverted.
    const executorDescription = toolLookup(ctx.get('tools'), publicToolName('stat'), owner)?.description
    assert.equal(typeof executorDescription, 'string')
    assert.equal(receipt.info.data?.description, executorDescription)
    const catalogEntry = loadToolIndex().entries.find(item => item.id === 'stat')
    assert.ok(catalogEntry, 'the bundled catalog still lists stat')
    assert.notEqual(receipt.info.data?.description, catalogEntry.description)
    assert.deepEqual(await visible(ctx, sibling), ['ops_discover_tool', 'ops_tool_info'])
    sibling.session.mode = 'read-only'
    const blocked = await direct(ctx, sibling, 'ops_discover_tool', { query: 'id:write' })
    assert.equal(blocked.status, 'rejected')
    assert.equal(blocked.error.code, 'POLICY_DENIED')
  } finally { await shutdown(ctx) }
}))
await test('a validated user catalog entry is listed once, without paying for a schema', () => withTempDir('ptc-directory-user-catalog', async root => {
  // A user catalog lives under the DSH home; the suite's throwaway home is the only
  // place this file may be written.
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'user-probe.json'), JSON.stringify({ version: 1, tools: [
    // The probe token sits in the description, not the id: a query equal to an id
    // takes the exact-selection branch and would never exercise the search path.
    { id: 'zz-probe', name: 'zz probe entry', description: 'zz-inject-probe description', executor: 'grep' },
  ] }))
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/user-probe.json' }, { directory: true, resident: false, allows: () => true, dynamic: true })
  try {
    const owner = await mint()
    const guidance = await text(ctx, owner)
    // A user entry is one validated printable line, so it may be listed: the model
    // learns the tool exists and what it is for without paying for its schema. The
    // catalog parser is what keeps that line from forging structure or instructions.
    assert.match(guidance, /- zz-probe: zz probe entry — zz-inject-probe description/u)
    // ... while the bundled entries must still render (no empty-directory regression).
    assert.match(guidance, /### Available tools/u)
    assert.match(guidance, /- inspect: /u)
    const receipt = await code(ctx, owner, `const found = await tools.ops_discover_tool({query:'zz-inject-probe'});
      const picked = await tools.ops_discover_tool({query:'id:zz-probe'});
      return {found, picked};`)
    // A1: the same entry stays reachable through the two documented read paths.
    assert.ok(receipt.found.data.matches.some(item => item.id === 'zz-probe'), JSON.stringify(receipt.found))
    assert.equal(receipt.picked.status, 'completed', JSON.stringify(receipt.picked))
    assert.equal(receipt.picked.data.tool, publicToolName('grep'))
    // A1: a user entry must still mount on the next model step, not merely be listed.
    await step(ctx, owner)
    assert.equal(await callable(ctx, owner, 'grep'), true)
  } finally { await shutdown(ctx) }
}))

await test('the system-prompt directory follows the current sandbox authority', () => withTempDir('ptc-directory-authority', async root => {
  const { ctx, mint } = await setup(root, {}, { directory: true, resident: false, allows: () => true, dynamic: true })
  try {
    const owner = await mint()
    const writable = await text(ctx, owner)
    assert.match(writable, /- write: /u)
    assert.match(writable, /- remove: /u)
    owner.session.mode = 'read-only'
    await ctx.serial('session/event', owner.session, { type: 'sandbox/mode' })
    const readOnly = await text(ctx, owner)
    // D1: advertising a call the scope would refuse costs a whole round trip to POLICY_DENIED.
    assert.doesNotMatch(readOnly, /- write: /u)
    assert.doesNotMatch(readOnly, /- remove: /u)
    assert.match(readOnly, /- inspect: /u)
  } finally { await shutdown(ctx) }
}))

await test('a corrupt user catalog degrades to the bundled directory instead of vanishing', () => withTempDir('ptc-directory-corrupt', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'broken.json'), '{"version": 1, "tools": [')
  // D2: before the fallback the mount resolved but published nothing — the row
  // disappeared with no visible error, which is why degrading is the honest fix.
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/broken.json' }, { directory: true, resident: false, allows: () => true, dynamic: true })
  try {
    const owner = await mint()
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
    const guidance = await text(ctx, owner)
    assert.match(guidance, /### Available tools/u)
    assert.match(guidance, /- inspect: /u)
    const receipt = await code(ctx, owner, `return await tools.ops_discover_tool({query:'inspect file'});`)
    assert.ok(receipt.data.matches.some(item => item.id === 'inspect'))
  } finally { await shutdown(ctx) }
}))

await test('the OPS baseline remains when the row withholds loading', () => withTempDir('ptc-directory-no-loader', async root => {
  const { ctx, mint } = await setup(root, {}, { directory: true, allows: () => true, dynamic: false }, ['webctl_tools', 'read'])
  try {
    const owner = await mint()
    const surface = await visible(ctx, owner)
    assert.equal(surface.includes('ops_discover_tool'), false, JSON.stringify(surface))
    assert.equal(surface.includes('ops_tool_info'), false)
    assert.equal(toolDefinitions(ctx.get('tools'), owner).some(tool => tool.name === 'read'), false)
    assert.deepEqual(surface, ['inspect_local_file', 'grep', 'glob', 'read_files', 'write_file', 'edit_file', 'stat', 'remove', 'result'].map(publicToolName).sort())
    assert.doesNotMatch(await text(ctx, owner), /### Available tools/u)
    // An unselected profile tool stays visible instead of vanishing
    // with no directory line to select it by.
    const profile = toolDefinitions(ctx.get('tools'), owner).map(definition => definition.name)
    assert.ok(profile.includes('webctl_tools'), JSON.stringify(profile))
  } finally { await shutdown(ctx) }
}))

await test('the question tool reaches the PTC SDK without overriding host restrictions', () => withTempDir('ptc-ask', async root => {
  const toolIndexFile = 'questions.json'
  fs.writeFileSync(path.join(TEST_HOME, toolIndexFile), JSON.stringify({ version: 2, tools: [] }))
  const { ctx, mint, hostTools } = await setup(root, { toolIndexFile }, { directory: true, allows: () => true }, ['other_tool'])
  try {
    const unregister = hostTools.register({ name: 'ask_user_question', description: 'Ask the user',
      parameters: { type: 'object', properties: { questions: { type: 'array', items: { type: 'object' } } } },
      output: { schema: { type: 'object' }, render: () => [] },
      execute: async ({ questions: [q] }) => ({ answers: [{ id: q.id, selected: [q.options[0].label] }] }) })
    const agent = await mint()
    const question = { id: 'confirm', question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }
    const ask = `return await tools.ask_user_question({ questions: [${JSON.stringify(question)}] })`
    const sdk = (await assemblyFor(ctx, agent)).sections.find(row => row.name === 'tools:sdk').text
    assert.match(sdk, /\bask_user_question:/)
    assert.deepEqual(await code(ctx, agent, ask), { answers: [{ id: 'confirm', selected: ['Yes'] }] })
    const bindings = 'return [typeof tools.ask_user_question, typeof tools.other_tool]'
    assert.deepEqual(await code(ctx, agent, bindings), ['function', 'undefined'])
    for (const filter of [{ allow: ['other_tool'] }, { deny: ['ask_user_question'] }]) {
      const lift = agent.ctx.get('tools').restrict(filter)
      try { assert.deepEqual(await code(ctx, agent, bindings), ['undefined', 'undefined']) } finally { lift() }
    }
    const unguard = hostTools.guard(exec => exec.name === 'ask_user_question' ? 'Questions blocked by host' : undefined)
    try {
      assert.match(await code(ctx, agent, ask + '.catch(error => error.message)'), /Questions blocked by host/)
    } finally { unguard() }
    unregister()
    assert.deepEqual(await code(ctx, agent, bindings), ['undefined', 'undefined'])
  } finally { await shutdown(ctx) }
}))

await test('Team admission is independent of sibling host selections', () => withTempDir('team-admission', async root => {
  const file = 'team-admission.json', names = ['team_task_list', 'ordinary_probe']
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: names.map(name => ({
    id: name, name, description: name, kind: 'host', target: name,
  })) }))
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true, dynamic: true }, names)
  let enabled = false
  ctx.provide('agentTeams', { isEnabled: () => enabled })
  try {
    const agent = await mint()
    const select = name => direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:' + name })
    const [denied, allowed] = await Promise.all(names.map(select))
    assert.match(denied.error?.message ?? '', /Team mode is off/, JSON.stringify(denied))
    assert.equal(allowed.status, 'completed')
    await step(ctx, agent)
    assert.deepEqual(await code(ctx, agent, 'return [typeof tools.team_task_list, typeof tools.ordinary_probe]'), ['undefined', 'function'])
    enabled = true
    assert.equal((await select(names[0])).status, 'completed')
    await step(ctx, agent)
    assert.equal(await code(ctx, agent, 'return typeof tools.team_task_list'), 'function')
    enabled = false
    assert.match((await select(names[0])).error.message, /Team mode is off/)
    const restore = agent.ctx.get('tools').restrict({ deny: ['ordinary_probe'] })
    try {
      const unavailable = await select(names[1])
      assert.equal(unavailable.error?.code, 'POLICY_DENIED', JSON.stringify(unavailable))
      assert.match(unavailable.error.message, /not available in this scope or current policy/u)
    } finally { restore() }
    assert.equal(await code(ctx, agent, 'return typeof tools.ordinary_probe'), 'undefined',
      'host revocation clears the flat selection instead of restoring it later')
    assert.equal((await select(names[1])).status, 'completed')
    await step(ctx, agent)
    assert.equal(await code(ctx, agent, 'return typeof tools.ordinary_probe'), 'function')
  } finally { await shutdown(ctx) }
}))

await test('a catalog entry committed by maintenance becomes selectable without invoking it', () => withTempDir('maintenance', async root => {
  const file = 'maintenance.json'
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2,
      tools: [{ id: 'web', name: 'Web', description: 'Find pages', kind: 'host', target: 'webctl_tools' }] }))
    await ctx.serial('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    const receipt = await code(ctx, owner, `return await tools.ops_discover_tool({query:'id:web'})`)
    assert.equal(receipt.status, 'completed', JSON.stringify(receipt))
    await step(ctx, owner)
    assert.equal(await code(ctx, owner, 'return typeof tools.webctl_tools'), 'function')
  } finally { await shutdown(ctx) }
}))

const turnEvent = (ctx, agent, type, data) => ctx.serial('session/event', agent.session, { type, data })
async function beginTurn(ctx, agent, turn) {
  await turnEvent(ctx, agent, 'turn/start', { turn })
  await turnEvent(ctx, agent, 'user/message', { source: { kind: 'user' }, role: 'user' })
}
const finishTurn = (ctx, agent, turn, kind = 'completed') => turnEvent(ctx, agent, 'turn/end', { turn, reason: { kind } })

await test('host pins require a catalog and cannot name transport or OPS bindings', () => {
  const row = { toolIndexFile: 'tools.json' }
  for (const value of ['compress', ['run_code'], ['ops_remove'], ['*'], [null], null]) {
    assert.throws(() => resolveModeConfig({ ...row, pinnedHostTools: value }, 'ops-ptc'), /pinnedHostTools/)
  }
  assert.throws(() => resolveModeConfig({ pinnedHostTools: ['compress'] }, 'ops-ptc'), /toolIndexFile/)
  assert.throws(() => resolveModeConfig({ ...row, pinnedHostTools: ['compress'] }, 'ptc'), /ops-ptc/)
  assert.deepEqual(resolveModeConfig({ ...row, pinnedHostTools: ['compress', 'compress'] }, 'ops-ptc').pinnedHostTools, ['compress'])
})

await test('explicit pins follow host targets across turns and agents, never arbitrary names or catalog aliases', () => withTempDir('ptc-pin', async root => {
  const file = 'pinned.json', name = 'compress', other = 'search_context'
  const save = target => fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [
    { id: 'summary', name: 'Summary', description: 'Summarize text', kind: 'host', target },
    { id: 'find', name: 'Find', description: 'Find text', kind: 'host', target: other },
  ] }))
  save(name)
  const { ctx, mint, removeProfile } = await setup(root, { toolIndexFile: file, pinnedHostTools: [name, 'not_listed'] },
    { directory: true, allows: () => true, dynamic: true }, [name, other, 'not_listed'])
  try {
    const check = agent => code(ctx, agent, 'return [typeof tools.compress, typeof tools.search_context, typeof tools.not_listed].join("/")')
    const agent = await mint()
    assert.equal(await check(agent), 'function/undefined/undefined')
    assert.doesNotMatch(await text(ctx, agent), /- summary:/)
    await code(ctx, agent, 'return await tools.compress({})')
    await beginTurn(ctx, agent, 1); await finishTurn(ctx, agent, 1)
    assert.equal(await check(agent), 'function/undefined/undefined')
    assert.equal(await check(await mint()), 'function/undefined/undefined')
    save(other)
    await ctx.serial('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    assert.equal(await check(agent), 'undefined/undefined/undefined')
    save(name)
    await ctx.serial('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    assert.equal(await check(agent), 'function/undefined/undefined')
    removeProfile()
    assert.equal(await check(agent), 'undefined/undefined/undefined')
  } finally { await shutdown(ctx) }
}))

await test('dynamic bindings persist across completed turns, preserving discovery and sibling scopes', () => withTempDir('idle', async root => {
  const file = 'idle-probe.json', name = 'weather_probe'
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [
    { id: name, name, description: 'Read the forecast; additional detail.', kind: 'host', target: name },
    { id: 'alias', name: 'Other forecast', description: 'Forecast alias', kind: 'host', target: name },
  ] }))
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true, dynamic: true }, [name])
  try {
    const a = await mint(), b = await mint()
    const select = (agent, id) => direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:' + id })
    const has = agent => code(ctx, agent, 'return typeof tools.weather_probe')
    const initial = await text(ctx, a)
    assert.match(initial, /weather_probe — Read the forecast/u)
    assert.doesNotMatch(initial, /weather_probe: weather_probe/u)
    await beginTurn(ctx, a, 1)
    for (const id of [name, 'alias', 'diff']) assert.equal((await select(a, id)).status, 'completed')
    await select(b, name); await step(ctx, b)
    for (let i = 0; i < 5; i++) await step(ctx, a)
    assert.equal(await has(a), 'function')
    const selected = await visible(ctx, a)
    assert.ok(selected.includes('ops_diff'))
    const sdk = (await assemblyFor(ctx, a)).sections.find(s => s.name === 'tools:sdk').text
    assert.doesNotMatch(sdk, /tools\.ops_load_sdk/u, 'catalog scopes do not expose a loader')
    await code(ctx, a, 'return await tools.weather_probe({})')
    await step(ctx, a); await finishTurn(ctx, a, 1)
    assert.equal(await has(a), 'function')
    assert.deepEqual(await visible(ctx, a), selected, 'a completed turn keeps every selected binding')
    for (const [n, kind] of [[2, 'aborted'], [3, 'error'], [4, 'max-tokens']]) {
      await beginTurn(ctx, a, n); await finishTurn(ctx, a, n, kind)
      assert.equal(await has(a), 'function')
      assert.deepEqual(await visible(ctx, a), selected)
    }
    await beginTurn(ctx, a, 5)
    await direct(ctx, a, publicToolName('tool_info'), { id: name })
    await step(ctx, a); await finishTurn(ctx, a, 5)
    assert.equal(await has(a), 'function', 'a completed turn without a call keeps the selection')
    assert.deepEqual(await visible(ctx, a), selected, 'the visible surface is unchanged, so no SDK replacement is forced')
    assert.equal(await has(b), 'function')
    assert.equal(await text(ctx, a), initial)
    const again = await select(a, name)
    assert.equal(again.error.code, 'POLICY_DENIED', 'an already-selected entry stays selected')
    assert.match(again.error.message, /already selected/u)
  } finally { await shutdown(ctx) }
}))

await test('the SDK loader keeps selections across completed user turns', () => withTempDir('loader-idle', async root => {
  const { ctx, mint } = await setup(root, { allowedTools: ['grep', 'stat'], alwaysLoaded: ['stat'] })
  try {
    const a = await mint()
    await beginTurn(ctx, a, 1); await load(ctx, a, ['grep']); await step(ctx, a)
    assert.equal(await callable(ctx, a, 'grep'), true)
    const selected = await visible(ctx, a)
    await finishTurn(ctx, a, 1)
    assert.equal(await callable(ctx, a, 'grep'), true, 'an idle completed turn keeps a loaded API')
    assert.deepEqual(await visible(ctx, a), selected)
    await beginTurn(ctx, a, 2); await step(ctx, a); await finishTurn(ctx, a, 2)
    assert.equal(await callable(ctx, a, 'grep'), true)
    assert.deepEqual(await visible(ctx, a), selected)
    await step(ctx, a); assert.equal(await callable(ctx, a, 'grep'), true)
  } finally { await shutdown(ctx) }
}))

await test('a host catalog entry is described but stays behind the lock until selected', () => withTempDir('ptc-directory-host-entry', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'host-probe.json'), JSON.stringify({ version: 2, tools: [
    { id: 'webctl', name: 'Web fetch and search', description: 'Fetch and search web pages', kind: 'host', target: 'webctl_tools' },
  ] }))
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/host-probe.json' }, { directory: true, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    const profile = () => toolDefinitions(ctx.get('tools'), owner).map(definition => definition.name)
    assert.ok((await visible(ctx, owner)).includes('ops_stat'))
    // Described, not published: the directory line is how the model learns it exists,
    // and paying for its schema before the model asks is the cost the lock removes.
    assert.match(await text(ctx, owner), /- webctl: Web fetch and search — Fetch and search web pages/u)
    assert.equal(profile().includes('webctl_tools'), false, JSON.stringify(profile()))
    const receipt = await code(ctx, owner, `return await tools.ops_discover_tool({query:'id:webctl'});`)
    assert.equal(receipt.status, 'completed', JSON.stringify(receipt))
    // A host target is already the host's own tool name; a prefixed one names a tool
    // that does not exist and that `tools.` cannot reach.
    assert.equal(receipt.data?.tool, 'webctl_tools', JSON.stringify(receipt.data))
    assert.equal(profile().includes('webctl_tools'), false, 'the selection takes effect on the next step')
    await step(ctx, owner)
    assert.ok(profile().includes('webctl_tools'), 'selecting a host entry lifts the lock for its target')
    // Visible is not the same as usable: the selection has to publish a binding the
    // program can actually call, or the entry's whole promise is cosmetic.
    const called = await code(ctx, owner, `return { kind: typeof tools.webctl_tools, value: await tools.webctl_tools({}) };`)
    assert.equal(called.kind, 'function', JSON.stringify(called))
    assert.deepEqual(called.value, {})
  } finally { await shutdown(ctx) }
}))

await test('bundled OPS discovery preserves existing and late profile tools', () => withTempDir('ptc-directory-inherit', async root => {
  const { ctx, mint, hostTools } = await setup(root, {}, { directory: true, allows: () => true, dynamic: true }, ['github_help', 'read', 'mcp__local__ping'])
  try {
    const owner = await mint()
    assert.ok((await visible(ctx, owner)).includes('ops_stat'))
    assert.deepEqual(await code(ctx, owner, 'return await tools.github_help({});'), {})
    const sdk = (await assemblyFor(ctx, owner)).sections.find(row => row.name === 'tools:sdk').text
    assert.match(sdk, /github_help/)
    assert.match(sdk, /mcp__local__ping/)
    assert.match(await text(ctx, owner), /SDK bindings directly, including MCP and plugin tools/)
    assert.deepEqual(await code(ctx, owner, 'return [typeof tools.read, await tools.mcp__local__ping({})]'), ['undefined', {}])
    const search = await direct(ctx, owner, publicToolName('discover_tool'), { query: 'mcp__local' })
    assert.deepEqual(search.data.matches, [], 'the OPS directory is not an inventory of SDK bindings')
    const remove = hostTools.register({ name: 'late_tools', description: 'registered mid-session',
      parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
    assert.deepEqual(await code(ctx, owner, 'return await tools.late_tools({});'), {})
    remove()
    assert.equal(await code(ctx, owner, 'return typeof tools.late_tools;'), 'undefined')
  } finally { await shutdown(ctx) }
}))

await test('an explicit catalog also locks late profile tools', () => withTempDir('ptc-directory-late-tool', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'locked.json'), JSON.stringify({ version: 2, tools: [] }))
  const { ctx, mint, hostTools } = await setup(root, { toolIndexFile: 'catalogs/locked.json' },
    { directory: true, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    assert.ok((await visible(ctx, owner)).includes('ops_stat'))
    const names = () => toolDefinitions(ctx.get('tools'), owner).map(definition => definition.name)
    assert.equal(names().includes('webctl_tools'), false)
    hostTools.register({ name: 'late_tools', description: 'registered mid-session',
      parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
    // No step boundary is crossed between the registration and this read.
    assert.equal(names().includes('late_tools'), false, JSON.stringify(names()))
  } finally { await shutdown(ctx) }
}))

await test('a catalog entry for a tool that unregistered is refused, not mounted', () => withTempDir('ptc-directory-gone-tool', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'gone-probe.json'), JSON.stringify({ version: 2, tools: [
    { id: 'webctl', name: 'Web fetch', description: 'Fetch web pages', kind: 'host', target: 'webctl_tools' },
  ] }))
  const { ctx, mint, hostTools, removeProfile } = await setup(root, { toolIndexFile: 'catalogs/gone-probe.json' },
    { directory: true, resident: false, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
    removeProfile()
    const receipt = await code(ctx, owner, `return await tools.ops_discover_tool({query:'id:webctl'});`)
    // The scope knew the name at attach, but the tool is gone: listing it would promise
    // a schema the next step cannot publish.
    assert.notEqual(receipt.status, 'completed', JSON.stringify(receipt))
    assert.equal(receipt.error?.code, 'POLICY_DENIED', JSON.stringify(receipt))
    const listed = await code(ctx, owner, `return await tools.ops_discover_tool({query:'web fetch'});`)
    assert.equal(listed.data.matches.length, 0, JSON.stringify(listed.data.matches))
  } finally { await shutdown(ctx) }
}))

await test('two catalog ids may name one host target without fighting over the lock', () => withTempDir('ptc-directory-shared-target', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'shared-probe.json'), JSON.stringify({ version: 2, tools: [
    { id: 'web-fetch', name: 'Web fetch', description: 'Fetch one page', kind: 'host', target: 'webctl_tools' },
    { id: 'web-search', name: 'Web search', description: 'Search the web', kind: 'host', target: 'webctl_tools' },
  ] }))
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/shared-probe.json' },
    { directory: true, resident: false, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    const names = () => toolDefinitions(ctx.get('tools'), owner).map(definition => definition.name)
    assert.equal(names().includes('webctl_tools'), false)
    await code(ctx, owner, `return await tools.ops_discover_tool({query:'id:web-fetch'});`)
    await code(ctx, owner, `return await tools.ops_discover_tool({query:'id:web-search'});`)
    await step(ctx, owner)
    // The keep list is derived from the committed selections rather than accumulated
    // per entry, so two ids naming one target reveal it once and no single withdrawal
    // can take away the mount the other id still holds.
    assert.ok(names().includes('webctl_tools'), JSON.stringify(names()))
    assert.equal(names().filter(name => name === 'webctl_tools').length, 1)
  } finally { await shutdown(ctx) }
}))

await test('tool info declares only the reachable success shape', () => {
  const definition = toolInfoDefinition(async () => ({ status: 'completed' }))
  const data = definition.output.schema.properties.data.properties
  // C7: a missing id answers the top-level failure('NOT_FOUND'), so a data.status of
  // 'not_found' and an 'available' flag could never be produced by any branch.
  assert.equal('available' in data, false)
  assert.deepEqual(data.status.enum, ['completed'])
})
const route = { provider: 'p', model: 'm' }
function catalogWizard(ctx, file, proposed, options = {}) {
  return new WizardActions({ context: ctx, config: () => ({ 'ops-ptc': { toolIndexFile: file } }),
    llm: () => ({ listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }],
      async *stream(request) {
        if (request.tools?.[0]?.name === 'ops_submit_and_check_catalog') {
          const batch = JSON.parse(request.messages[0].content[0].text.split('\n').at(-1))
          const entries = batch.map(({ index, name }) => {
            const item = proposed.find(entry => entry.target === name)
            return { index, name: item.name, description: item.description }
          })
          yield { type: 'block-end', block: { type: 'tool-call', name: request.tools[0].name, arguments: JSON.stringify({ entries }) } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        } else {
          yield { type: 'text-delta', text: JSON.stringify({ groups: [], flat: proposed.map(item => item.target) }) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      } }), ...options })
}
const hostEntry = id => ({ id, kind: 'host', target: id + '_tools', name: id, description: id + ' fixture' })
await test('a late MCP registration is selectable only in catalogued, host-permitted scopes', () => withTempDir('ptc-late-mcp', async root => {
  const file = 'late-mcp.json', target = 'mcp__local__ping'
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [{ ...hostEntry('ping'), target }] }))
  const { ctx, mint, hostTools } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true }, ['other_tools'])
  try {
    const owner = await mint(), denied = await mint()
    denied.ctx.get('tools').restrict({ deny: [target] })
    const select = agent => direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:ping' })
    assert.equal((await select(owner)).error.code, 'POLICY_DENIED')
    const connect = () => hostTools.register({ name: target, description: 'Ping local server', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ok: true }) })
    const remove = connect()
    assert.match(await text(ctx, owner), /- ping — ping fixture/)
    assert.doesNotMatch(await text(ctx, denied), /ping fixture/)
    assert.equal((await select(denied)).error.code, 'POLICY_DENIED')
    assert.equal((await select(owner)).data.tool, target)
    assert.equal(await code(ctx, owner, 'return typeof tools.mcp__local__ping'), 'undefined')
    await step(ctx, owner)
    assert.deepEqual(await code(ctx, owner, 'return await tools.mcp__local__ping({})'), { ok: true })
    remove()
    assert.doesNotMatch(await text(ctx, owner), /ping fixture/)
    assert.equal((await select(owner)).error.code, 'POLICY_DENIED')
    const disconnect = connect()
    assert.equal(await code(ctx, owner, 'return typeof tools.mcp__local__ping'), 'undefined', 'no stale active selection')
    assert.equal((await select(owner)).status, 'completed')
    disconnect()
    connect()
    await step(ctx, owner)
    assert.equal(await code(ctx, owner, 'return typeof tools.mcp__local__ping'), 'undefined', 'no stale pending selection')
    assert.equal((await select(owner)).status, 'completed')
    await step(ctx, owner)
    assert.deepEqual(await code(ctx, owner, 'return await tools.mcp__local__ping({})'), { ok: true })
  } finally { await shutdown(ctx) }
}))

await test('only catalogued, explicitly pinned late tools become resident', () => withTempDir('ptc-late-pin', async root => {
  const file = 'late-pin.json'
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [hostEntry('pinned')] }))
  const { ctx, mint, hostTools } = await setup(root, { toolIndexFile: file, pinnedHostTools: ['pinned_tools', 'missing_tools'] },
    { directory: true, allows: () => true })
  try {
    const owner = await mint()
    for (const name of ['pinned_tools', 'missing_tools']) hostTools.register({ name, description: name,
      parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
    assert.deepEqual(await code(ctx, owner, 'return [typeof tools.pinned_tools, typeof tools.missing_tools]'), ['function', 'undefined'])
  } finally { await shutdown(ctx) }
}))

await test('saving a catalog can address a plugin registered after the original lock', () => withTempDir('ptc-late-save', async root => {
  const file = 'late-save.json'
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [] }))
  const { ctx, mint, hostTools } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true })
  try {
    const owner = await mint()
    hostTools.register({ name: 'fresh_tools', description: 'Fresh', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
    assert.equal(await code(ctx, owner, 'return typeof tools.fresh_tools'), 'undefined')
    fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [hostEntry('fresh')] }))
    await ctx.serial('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    const info = await direct(ctx, owner, publicToolName('tool_info'), { id: 'fresh' })
    assert.equal(info.data?.executor, 'fresh_tools', JSON.stringify(info))
    assert.equal(await code(ctx, owner, 'return typeof tools.fresh_tools'), 'undefined')
  } finally { await shutdown(ctx) }
}))

await test('unavailable host entries do not consume the search limit', () => withTempDir('ptc-index-limit', async root => {
  const file = 'search-limit.json'
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [hostEntry('aoffline'), hostEntry('zonline')] }))
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true }, ['zonline_tools'])
  try {
    const agent = await mint()
    const result = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'fixture', limit: 1 })
    assert.deepEqual(result.data.matches.map(item => item.id), ['zonline'])
  } finally { await shutdown(ctx) }
}))

await test('committing a first catalog refreshes the mounted directory without remounting or exposing a schema', () => withTempDir('ptc-directory-first', async root => {
  const file = 'catalogs/initial.json'
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true }, ['fresh_tools'])
  try {
    const a = await mint(), b = await mint()
    const info = () => direct(ctx, a, publicToolName('tool_info'), { id: 'fresh' })
    assert.equal((await info()).error.code, 'NOT_FOUND')
    const alias = { id: 'local-info', executor: 'stat', name: 'File', description: 'Stat alias' }
    fs.mkdirSync(path.dirname(path.join(TEST_HOME, file)), { recursive: true })
    fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 3, tools: [hostEntry('fresh'), alias], groups: [] }, null, 2) + '\n')
    await ctx.serial('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    assert.equal((await info()).data?.executor, 'fresh_tools', 'the existing agent sees the new index immediately')
    for (const agent of [a, b, await mint()]) {
      const directory = await text(ctx, agent)
      assert.match(directory, /- fresh — fresh fixture/u)
      assert.doesNotMatch(directory, /- (stat|local-info): /u)
      assert.equal((await direct(ctx, agent, publicToolName('tool_info'), { id: 'local-info' })).error.code, 'NOT_FOUND')
      assert.ok(await callable(ctx, agent, 'stat'))
    }
    const picked = await direct(ctx, a, publicToolName('discover_tool'), { query: 'id:fresh' })
    assert.equal(picked.data.tool, 'fresh_tools')
    const exposed = agent => toolDefinitions(ctx.get('tools'), agent).some(tool => tool.name === 'fresh_tools')
    assert.equal(exposed(a), false)
    await step(ctx, a)
    assert.equal(exposed(a), true)
    assert.equal(exposed(b), false)
    assert.deepEqual(await code(ctx, a, 'return await tools.fresh_tools({});'), {})
  } finally { await shutdown(ctx) }
}))

await test('replacing the directory revokes removed selections and preserves stable aliases, pending tools and policy', () => withTempDir('ptc-directory-refresh', async root => {
  const file = 'regenerate.json'
  const alias = { id: 'probe-alias', executor: 'grep', name: 'Alias', description: 'Existing alias' }
  const old = [hostEntry('old'), hostEntry('pending'), hostEntry('stay'), alias]
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: old }))
  const { ctx, mint } = await setup(root, { toolIndexFile: file, allowedTools: ['grep', 'stat', 'edit_file'] },
    { directory: true, resident: false, allows: () => true }, ['old_tools', 'pending_tools', 'stay_tools', 'new_tools'])
  try {
    const owner = await mint(), reader = await mint()
    reader.session.mode = 'read-only'
    await ctx.serial('session/event', reader.session, { type: 'sandbox/mode' })
    const profile = () => toolDefinitions(ctx.get('tools'), owner).map(item => item.name)
    const discover = query => direct(ctx, owner, publicToolName('discover_tool'), { query })
    for (const id of ['old', 'stay', 'probe-alias', 'search']) assert.equal((await discover('id:' + id)).status, 'completed')
    await step(ctx, owner)
    assert.ok(profile().includes('old_tools'))
    for (const id of ['pending', 'stat']) assert.equal((await discover('id:' + id)).status, 'completed')
    const proposed = [hostEntry('new'), hostEntry('stay'), { ...alias, id: 'writer', executor: 'edit_file' }]
    assert.doesNotMatch(await text(ctx, owner), /- new — new fixture/u)
    fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: proposed }, null, 2) + '\n')
    ctx.emit('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    assert.equal(profile().includes('old_tools'), false)
    assert.ok(profile().includes('stay_tools'))
    assert.equal(profile().includes('pending_tools'), false)
    assert.equal(profile().includes('new_tools'), false)
    assert.equal((await direct(ctx, owner, publicToolName('tool_info'), { id: 'old' })).error.code, 'NOT_FOUND')
    assert.ok((await discover('new_tools')).data.matches.some(item => item.id === 'new'))
    assert.match(await text(ctx, owner), /- writer: /u)
    assert.doesNotMatch(await text(ctx, reader), /- writer: |[-] old — /u)
    assert.equal(await callable(ctx, owner, 'grep'), true, 'losing an alias keeps the other selection')
    assert.equal(await callable(ctx, owner, 'stat'), false, 'a refresh is not a step boundary')
    await step(ctx, owner)
    assert.equal(await callable(ctx, owner, 'stat'), true)
    assert.equal(profile().includes('pending_tools'), false)
    assert.equal((await discover('id:new')).status, 'completed')
    await step(ctx, owner)
    assert.deepEqual(await code(ctx, owner, 'return await tools.new_tools({});'), {})
    assert.doesNotMatch(await text(ctx, await mint()), /- old — |[-] pending — /u)
  } finally { await shutdown(ctx) }
}))

await test('a different catalog, a failed reload and a reused ID never transfer a selection', () => withTempDir('ptc-directory-stale', async root => {
  const file = 'guarded.json', absolute = path.join(TEST_HOME, file)
  const save = item => fs.writeFileSync(absolute, JSON.stringify({ version: 2, tools: [item] }))
  save(hostEntry('old'))
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, { directory: true, allows: () => true }, ['old_tools', 'other_tools'])
  try {
    const a = await mint(), b = await mint()
    const pick = agent => direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:old' })
    for (const agent of [a, b]) assert.equal((await pick(agent)).status, 'completed')
    await step(ctx, a)
    fs.writeFileSync(absolute, '{')
    ctx.emit('dsh-ops/catalog-saved', path.join(TEST_HOME, 'another.json'))
    assert.throws(() => ctx.emit('dsh-ops/catalog-saved', absolute))
    assert.match(await text(ctx, a), /- old — old fixture/u)
    save({ ...hostEntry('other'), id: 'old' })
    ctx.emit('dsh-ops/catalog-saved', absolute)
    await step(ctx, b)
    for (const agent of [a, b]) {
      assert.match(await text(ctx, agent), /- old: other/u)
      assert.ok(!toolDefinitions(ctx.get('tools'), agent).some(item => ['old_tools', 'other_tools'].includes(item.name)))
    }
  } finally { await shutdown(ctx) }
}))

await test('a default catalog becomes visible only after its settings binding succeeds', () => withTempDir('ptc-directory-default', async root => {
  const { ctx, mint } = await setup(root, {}, { directory: true, allows: () => true }, ['default_tools'])
  try {
    const agent = await mint()
    let attempts = 0
    const wizard = catalogWizard(ctx, undefined, [hostEntry('default')], { config: () => ({}),
      settings: () => ({ async update() { if (++attempts === 1) throw new Error('unavailable') } }) })
    assert.equal((await wizard.run(route)).status, 'failed')
    assert.doesNotMatch(await text(ctx, agent), /- default_tools: default — default fixture/u)
    assert.equal((await wizard.run(route)).status, 'unchanged')
    assert.equal(attempts, 2)
    for (const current of [agent, await mint()]) {
      assert.match(await text(ctx, current), /- default_tools: default — default fixture/u)
      assert.equal(await code(ctx, current, 'return typeof tools.default_tools;'), 'undefined')
    }
  } finally { await shutdown(ctx) }
}))

await test('a wizard save through an aliased home refreshes the same physical catalog', () => withTempDir('catalog-alias', async root => {
  const home = path.join(root, 'home'), alias = path.join(root, 'alias')
  fs.mkdirSync(home)
  fs.symlinkSync(home, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const file = 'tools.json', absolute = path.join(home, file)
  const { ctx, mint } = await setup(root, { toolIndexFile: path.relative(TEST_HOME, path.join(alias, file)) },
    { directory: true, allows: () => true }, ['fresh_tools'])
  try {
    const agent = await mint()
    const events = []
    ctx.on('dsh-ops/catalog-saved', saved => events.push(saved))
    const wizard = catalogWizard(ctx, file, [hostEntry('fresh')], { env: { DSH_HOME: alias } })
    const result = await wizard.run(route)
    assert.equal(result.status, 'written', JSON.stringify(result))
    assert.deepEqual(events, [absolute])
    assert.match(await text(ctx, agent), /- fresh_tools: fresh — fresh fixture/u)
  } finally { await shutdown(ctx) }
}))

await test('configured capacity mounts and reloads a user catalog above the default 256 entries', () => withTempDir('ptc-directory-raised-capacity', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  const tools = Array.from({ length: 300 }, (_, i) => ({ id: 'alias-' + String(i).padStart(3, '0'), name: 'Alias ' + i, description: 'Stat alias ' + i, executor: 'stat' }))
  fs.writeFileSync(path.join(catalogs, 'raised.json'), JSON.stringify({ version: 1, tools }))
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/raised.json', maxCatalogEntries: 512, maxCatalogBytes: 1024 * 1024 },
    { directory: true, resident: false, allows: () => true, dynamic: true })
  try {
    const owner = await mint()
    const guidance = await text(ctx, owner)
    assert.match(guidance, /- alias-256: Alias 256 — Stat alias 256/u)
    assert.match(guidance, /- alias-299: Alias 299 — Stat alias 299/u)
    const info = id => direct(ctx, owner, publicToolName('tool_info'), { id })
    assert.equal((await info('alias-299')).status, 'completed')
    // Reload after a save must use the raised caps too, not fall back to 256.
    await ctx.serial('dsh-ops/catalog-saved', path.resolve(TEST_HOME, 'catalogs/raised.json'))
    const reloaded = await info('alias-299')
    assert.equal(reloaded.status, 'completed', JSON.stringify(reloaded))
    assert.match(await text(ctx, owner), /- alias-299: Alias 299 — Stat alias 299/u)
  } finally { await shutdown(ctx) }
}))

await test('a sibling session publication refreshes only its own surface lock', () => withTempDir('ptc-sibling-lock', async root => {
  const { ctx, mint, hostTools } = await setup(root, {}, { directory: true, allows: () => true }, ['profile_tools'])
  try {
    const first = await mint(), second = await mint()
    const service = hostTools[Symbol.for('cordis.original')] ?? hostTools
    const reads = []
    const original = service.names
    service.names = function (...args) { reads.push(args[0]); return original.apply(this, args) }
    try {
      reads.length = 0
      withToolChange([second], () => second.ctx.get('tools').register({
        name: 'second_extra', description: 'fixture', parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}),
      }))
      assert.ok(reads.includes(second), 'the changed session refreshes its surface lock')
      assert.equal(reads.includes(first), false, 'a sibling publication does not read another session\'s surface')
    } finally { service.names = original }
  } finally { await shutdown(ctx) }
}))

report('ptc-directory')
