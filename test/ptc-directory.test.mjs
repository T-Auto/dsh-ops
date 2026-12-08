import fs from 'node:fs'
import path from 'node:path'
import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
/** Real host/PTC loader integration; no native file operation is exercised here. */
import { createScope } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import { mountPtc } from '../lib/publication/ptc.js'
import { publicToolName } from '../lib/policy.js'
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
const configured = (ctx, agent) => ctx.get('tools').get(loader, agent)?.description.split('): ')[1]?.replace(/\.$/, '').split(', ') ?? []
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
  try { return ctx.get('tools').schemas(agent, captured.toolSet).map(tool => tool.name).filter(name => name.startsWith('ops_')).sort() }
  finally { captured.dispose() }
}
async function direct(ctx, agent, name, args) {
  const captured = await prepareStep(ctx, agent)
  try { return await ctx.get('tools').executable(name, agent, captured.toolSet).execute(args, { agent, toolSet: captured.toolSet, signal: new AbortController().signal }) }
  finally { captured.dispose() }
}
const callable = (ctx, agent, raw) => code(ctx, agent, `return typeof tools.${publicToolName(raw)}==='function';`)
const load = (ctx, agent, tools) => code(ctx, agent, `return await tools.${loader}({tools:${JSON.stringify(tools)}});`)

await test('resident directory is at most one pointer; the loader schema owns names and selection semantics', () => {
  assert.equal(renderSdkDirectory([], new Set()), '')
  assert.equal(renderSdkDirectory(['grep'], new Set([publicToolName('grep')])), '')
  const value = renderSdkDirectory(['grep', 'batch'], new Set())
  assert.match(value, /tools\.ops_load_sdk/)
  assert.match(value, /tools\.ops_<name>/)
  assert.match(value, /next model step/)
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
    assert.equal((await load(ctx, agent, ['ops_write_file'])).error.code, 'POLICY_DENIED')
    assert.equal((await load(ctx, agent, ['batch'])).error.code, 'POLICY_DENIED')
    assert.equal((await load(ctx, agent, ['grep', 'result'])).status, 'completed')
    state.available = false
    await assert.rejects(() => text(ctx, agent), error => error.name === 'ToolActivationError' && error.cause?.message === 'policy unavailable')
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
    await waitFor(() => ctx.get('tools').get(loader, agent) === undefined)
    await component.dispose()
    permitted = true
    const reloaded = await mount()
    await waitFor(() => ctx.get('tools').get(loader, agent) !== undefined)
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
      else assert.equal(ctx.get('tools').get(loader, agent), undefined)
    } finally { await shutdown(ctx) }
  }
}))
await test('typed directory publishes only discovery and tool info, then mounts one exact selection next step', () => withTempDir('ptc-directory-catalog', async root => {
  const { ctx, mint } = await setup(root, {}, { typedDiscovery: true, allows: () => true, dynamic: true })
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
    const executorDescription = ctx.get('tools').get(publicToolName('stat'), owner)?.description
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
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/user-probe.json' }, { typedDiscovery: true, allows: () => true, dynamic: true })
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
  const { ctx, mint } = await setup(root, {}, { typedDiscovery: true, allows: () => true, dynamic: true })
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
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/broken.json' }, { typedDiscovery: true, allows: () => true, dynamic: true })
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

await test('typed discovery degrades to the ordinary tier when the row withholds loading', () => withTempDir('ptc-directory-no-loader', async root => {
  // The directory tier publishes its two APIs, its prompt and the surface lock under
  // one gate. Shipping the lock without them hid every profile tool behind a
  // directory the model could never read.
  const { ctx, mint } = await setup(root, {}, { typedDiscovery: true, allows: () => true, dynamic: false }, ['webctl_tools'])
  try {
    const owner = await mint()
    const surface = await visible(ctx, owner)
    assert.equal(surface.includes('ops_discover_tool'), false, JSON.stringify(surface))
    assert.equal(surface.includes('ops_tool_info'), false)
    // The ordinary tier, not a shell of one: exactly the resident API this row publishes.
    assert.deepEqual(surface, ['ops_inspect_local_file'])
    assert.doesNotMatch(await text(ctx, owner), /### Available tools/u)
    // No lock either: an unselected profile tool stays visible instead of vanishing
    // with no directory line to select it by.
    const profile = ctx.get('tools').definitions(owner).map(definition => definition.name)
    assert.ok(profile.includes('webctl_tools'), JSON.stringify(profile))
  } finally { await shutdown(ctx) }
}))

await test('a host catalog entry is described but stays behind the lock until selected', () => withTempDir('ptc-directory-host-entry', async root => {
  const catalogs = path.join(TEST_HOME, 'catalogs')
  fs.mkdirSync(catalogs, { recursive: true })
  fs.writeFileSync(path.join(catalogs, 'host-probe.json'), JSON.stringify({ version: 2, tools: [
    { id: 'webctl', name: 'Web fetch and search', description: 'Fetch and search web pages', kind: 'host', target: 'webctl_tools' },
  ] }))
  const { ctx, mint } = await setup(root, { toolIndexFile: 'catalogs/host-probe.json' }, { typedDiscovery: true, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    const profile = () => ctx.get('tools').definitions(owner).map(definition => definition.name)
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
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

await test('a tool registered after the lock installs never reaches the surface', () => withTempDir('ptc-directory-late-tool', async root => {
  // The deny list can only name what the registry shows when it is derived. A plugin or
  // MCP server that connects while the session is idle would therefore appear on its
  // own unless the lock re-derives on the host's registry change event.
  const { ctx, mint, hostTools } = await setup(root, {}, { typedDiscovery: true, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
    const names = () => ctx.get('tools').definitions(owner).map(definition => definition.name)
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
    { typedDiscovery: true, allows: () => true, dynamic: true }, ['webctl_tools'])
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
    { typedDiscovery: true, allows: () => true, dynamic: true }, ['webctl_tools'])
  try {
    const owner = await mint()
    const names = () => ctx.get('tools').definitions(owner).map(definition => definition.name)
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
await test('live run_code accepts ops_grep, returns data.bindings, rejects double prefix, and binds ops_<name> next step', () => withTempDir('ptc-directory-bindings', async root => {
  const { ctx, mint } = await setup(root, { allowedTools: ['grep', 'stat'] })
  try {
    const agent = await mint()
    const first = await code(ctx, agent, `const loaded = await tools.${loader}({ tools: ['ops_grep', 'stat', 'grep'] });
      const doublePrefixed = await tools.${loader}({ tools: ['${publicToolName('ops_grep')}'] });
      return {
        loaded,
        doublePrefixed,
        sameStep: {
          opsGrep: typeof tools.${publicToolName('grep')},
          opsStat: typeof tools.${publicToolName('stat')},
          bareGrep: typeof tools.grep,
        },
      };`)
    assert.equal(first.loaded.status, 'completed', JSON.stringify(first.loaded))
    assert.deepEqual(first.loaded.data.tools, ['grep', 'stat'])
    assert.deepEqual(first.loaded.data.bindings, [publicToolName('grep'), publicToolName('stat')])
    assert.equal(first.loaded.data.nextTurn, true)
    assert.deepEqual(first.sameStep, { opsGrep: 'undefined', opsStat: 'undefined', bareGrep: 'undefined' })
    assert.equal(first.doublePrefixed.status, 'error', JSON.stringify(first.doublePrefixed))
    assert.equal(first.doublePrefixed.error.code, 'INVALID_ARGUMENT')
    await step(ctx, agent)
    const next = await code(ctx, agent, `return {
      opsGrep: typeof tools.${publicToolName('grep')},
      opsStat: typeof tools.${publicToolName('stat')},
      bareGrep: typeof tools.grep,
    };`)
    assert.deepEqual(next, { opsGrep: 'function', opsStat: 'function', bareGrep: 'undefined' })
  } finally { await shutdown(ctx) }
}))
report('ptc-directory')
