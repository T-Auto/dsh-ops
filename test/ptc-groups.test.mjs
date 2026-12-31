/** Runtime behavior of version 3 layered host tool groups in ops-ptc. */
import fs from 'node:fs'
import path from 'node:path'
import { admissionCarrier, selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
import { createScope } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import { mountPtc } from '../lib/publication/ptc.js'
import { publicToolName } from '../lib/policy.js'
import { toolDefinitions, toolExecutable } from '../lib/host/tool-registry.js'
import { assert, test, report, TEST_HOME, withTempDir } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'

let sequence = 0
const step = (ctx, agent) => ctx.serial('session/event', agent.session, { type: 'step/end' })
async function setup(root, config = {}, profile = []) {
  const { ctx, tools: hostTools } = await bootHost()
  const lifts = profile.map(name => hostTools.register({ name, description: name + ' live description', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ from: name }) }))
  const removeProfile = () => { for (const lift of lifts.splice(0)) lift() }
  const agents = []; ctx.provide('agents', { list: () => agents })
  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem)
  await ctx.plugin(inner => inner.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: root }) }))
  await ctx.plugin(NodePtc)
  await ctx.plugin({ name: 'ptc-groups-fixture', apply(inner) {
    mountPtc(inner, { binaryPath: process.execPath, required: true, ...config },
      { directory: true, allows: () => true, dynamic: true })
  } })
  await new Promise(resolve => setImmediate(resolve))
  const mint = async () => {
    const id = 'groups-' + ++sequence
    const agent = { id, session: { id, mode: 'danger-full-access', header: { cwd: root }, append() {}, read() { return [] } } }
    agent.ctx = createScope(ctx, agent).ctx
    agent.presentation = await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, 'ptc') } })
    agents.push(agent); await ctx.serial('agent/created', { agent })
    return agent
  }
  return { ctx, mint, hostTools, removeProfile }
}
async function code(ctx, agent, body) {
  const result = await executeCall(ctx, { name: 'run_code', callId: 'groups-call-' + ++sequence,
    agent, arguments: { description: 'Exercise grouped PTC catalog', code: body } })
  assert.equal(result.isError, false, JSON.stringify(result))
  return result.value.result
}
async function direct(ctx, agent, name, args) {
  const captured = await prepareStep(ctx, agent)
  try {
    const tools = ctx.get('tools')
    const definition = toolExecutable(tools, name, agent, captured.toolSet)
    return await definition.execute(args, { agent, ...admissionCarrier(tools, captured.toolSet), signal: new AbortController().signal })
  } finally { captured.dispose() }
}
async function text(ctx, agent) {
  const captured = await prepareStep(ctx, agent)
  try {
    return captured.assembly.sections.filter(row => row.name.startsWith('dsh-ops:repository-tooling:mode-ptc')).map(row => row.text).join('\n')
  } finally { captured.dispose() }
}
const names = (ctx, agent) => toolDefinitions(ctx.get('tools'), agent).map(definition => definition.name)
const writeCatalog = (file, doc) => fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify(doc))

const basic = {
  version: 3,
  tools: [{ id: 'web', name: 'Web fetch', description: 'Fetch one web page', kind: 'host', target: 'webctl_tools' }],
  groups: [
    { id: 'srv', name: 'Server tools', description: 'Tools registered by the local MCP server', prefixes: ['mcp__srv__'] },
    { id: 'readers', name: 'Read helpers', description: 'Should exclude fixed official tools', prefixes: ['create_'] },
    { id: 'opscheck', name: 'OPS helpers', description: 'Should exclude OPS-owned tools', prefixes: ['ops'] },
    { id: 'webhelpers', name: 'Web helpers', description: 'Should exclude restored official tools', prefixes: ['web_'] },
  ],
}

await test('grouped catalog renders group entries, keeps flat tools locked, and selects a member in one step', () => withTempDir('ptc-groups-basic', async root => {
  const file = 'groups-basic.json'
  writeCatalog(file, basic)
  const { ctx, mint } = await setup(root, { toolIndexFile: file },
    ['webctl_tools', 'mcp__srv__one', 'mcp__srv__two', 'create_goal', 'ops_probe', 'web_search'])
  try {
    const agent = await mint()
    const guidance = await text(ctx, agent)
    assert.match(guidance, /- web: Web fetch — Fetch one web page/u)
    assert.match(guidance, /- srv: Server tools — Tools registered by the local MCP server/u)
    assert.match(guidance, /- readers: Read helpers — Should exclude fixed official tools/u, 'groups stay listed even with no available members')
    assert.doesNotMatch(guidance, /mcp__srv__one|webctl_tools/u)
    assert.equal(names(ctx, agent).includes('webctl_tools'), false, 'flat host entries still start behind the surface lock')
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false)
    // Group entry search result carries enough troubleshooting detail and counts only eligible members.
    const groupResult = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'server tools' })
    const found = groupResult.data?.matches?.find(item => item.id === 'srv')
    assert.equal(found?.kind, 'group', JSON.stringify(groupResult))
    assert.deepEqual(found.prefixes, ['mcp__srv__'])
    assert.equal(found.memberCount, 2)
    assert.ok(groupResult.data.matches.some(item => item.kind === 'group-member' && item.groupId === 'srv'), 'group keywords reach members in one search')
    // Forbidden member classes never appear under matching groups.
    const readGroup = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'read helpers' })
    assert.equal(readGroup.data.matches.find(item => item.id === 'readers')?.memberCount, 0, JSON.stringify(readGroup))
    assert.equal(readGroup.data.matches.some(item => item.executor === 'create_goal'), false)
    const opsGroup = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'ops helpers' })
    assert.equal(opsGroup.data.matches.find(item => item.id === 'opscheck')?.memberCount, 0, JSON.stringify(opsGroup))
    assert.equal(opsGroup.data.matches.some(item => item.executor === 'ops_probe'), false)
    const webGroup = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'web helpers' })
    assert.equal(webGroup.data.matches.find(item => item.id === 'webhelpers')?.memberCount, 0, JSON.stringify(webGroup))
    assert.equal(webGroup.data.matches.some(item => item.executor === 'web_search'), false)
    // A group entry itself is not selectable and mounts nothing.
    const refusedGroup = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:srv' })
    assert.notEqual(refusedGroup.status, 'completed', JSON.stringify(refusedGroup))
    assert.match(refusedGroup.error?.message ?? '', /Group entries are discovery entries/u)
    await step(ctx, agent)
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false)
    assert.equal(names(ctx, agent).includes('mcp__srv__two'), false)
    // Exact member key selection commits at the step boundary; sibling members stay hidden.
    const member = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'mcp__srv__two' })
    const match = member.data.matches.find(item => item.kind === 'group-member' && item.executor === 'mcp__srv__two')
    assert.equal(match?.id, '@srv/mcp__srv__two', JSON.stringify(member))
    const picked = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@srv/mcp__srv__two' })
    assert.equal(picked.status, 'completed', JSON.stringify(picked))
    assert.equal(picked.data.id, '@srv/mcp__srv__two')
    assert.equal(picked.data.tool, 'mcp__srv__two')
    assert.equal(picked.data.groupId, 'srv')
    assert.equal(names(ctx, agent).includes('mcp__srv__two'), false, 'selection takes effect on the next step')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('mcp__srv__two'))
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false, 'selecting a member never mounts siblings')
    assert.equal(names(ctx, agent).includes('webctl_tools'), false, 'selecting a member never mounts flat entries')
    assert.deepEqual(await code(ctx, agent, "return await tools.mcp__srv__two({});"), { from: 'mcp__srv__two' })
    // Flat entries still need their own id selection before they leave the lock.
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:web' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('webctl_tools'))
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false)
    // tool_info answers for a group entry and a member key without mounting anything.
    const infoGroup = await direct(ctx, agent, publicToolName('tool_info'), { id: 'srv' })
    assert.equal(infoGroup.data?.kind, 'group')
    assert.equal(infoGroup.data?.memberCount, 2)
    assert.deepEqual(infoGroup.data?.prefixes, ['mcp__srv__'])
    const infoMember = await direct(ctx, agent, publicToolName('tool_info'), { id: '@srv/mcp__srv__one' })
    assert.equal(infoMember.data?.kind, 'group-member')
    assert.equal(infoMember.data?.executor, 'mcp__srv__one')
    assert.equal(infoMember.data?.description, 'mcp__srv__one live description')
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false, 'tool_info is read-only')
    // A raw @group/target key is accepted as an exact selection too.
    const rawKey = await direct(ctx, agent, publicToolName('discover_tool'), { query: '@srv/mcp__srv__one' })
    assert.equal(rawKey.status, 'completed', JSON.stringify(rawKey))
    assert.equal(rawKey.data.tool, 'mcp__srv__one')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('mcp__srv__one'))
  } finally { await shutdown(ctx) }
}))

await test('late host registrations join matching groups; disconnects clear selection and hidden scopes see no members', () => withTempDir('ptc-groups-late', async root => {
  const file = 'groups-late.json'
  writeCatalog(file, { version: 3, tools: [], groups: [{ id: 'local', name: 'Local MCP', description: 'Local server tools', prefixes: ['mcp__local__'] }] })
  const { ctx, mint, hostTools } = await setup(root, { toolIndexFile: file }, ['other_tools'])
  try {
    const owner = await mint(), denied = await mint()
    const target = 'mcp__local__ping'
    denied.ctx.get('tools').restrict({ deny: [target] })
    assert.match(await text(ctx, owner), /- local: Local MCP — Local server tools/u)
    const empty = await direct(ctx, owner, publicToolName('discover_tool'), { query: 'mcp__local' })
    assert.equal(empty.data.matches.find(item => item.id === 'local')?.memberCount, 0)
    const connect = () => hostTools.register({ name: target, description: 'Ping local server', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ok: true }) })
    const remove = connect()
    const ownerSearch = await direct(ctx, owner, publicToolName('discover_tool'), { query: target })
    const member = ownerSearch.data.matches.find(item => item.kind === 'group-member')
    assert.equal(member?.id, '@local/' + target, JSON.stringify(ownerSearch))
    const deniedSearch = await direct(ctx, denied, publicToolName('discover_tool'), { query: target })
    assert.equal(deniedSearch.data.matches.some(item => item.kind === 'group-member'), false, JSON.stringify(deniedSearch))
    assert.equal((await direct(ctx, denied, publicToolName('discover_tool'), { query: 'id:@local/' + target })).status, 'rejected')
    assert.equal((await direct(ctx, owner, publicToolName('discover_tool'), { query: 'id:@local/' + target })).status, 'completed')
    await step(ctx, owner)
    assert.deepEqual(await code(ctx, owner, 'return await tools.mcp__local__ping({});'), { ok: true })
    remove()
    assert.equal(names(ctx, owner).includes(target), false, 'disconnect clears the active selection and refreshes the lock')
    assert.equal((await direct(ctx, owner, publicToolName('discover_tool'), { query: target })).data.matches.some(item => item.kind === 'group-member'), false)
    assert.notEqual((await direct(ctx, owner, publicToolName('discover_tool'), { query: 'id:@local/' + target })).status, 'completed')
    assert.notEqual((await direct(ctx, owner, publicToolName('tool_info'), { id: '@local/' + target })).status, 'completed')
  } finally { await shutdown(ctx) }
}))

await test('flat host entries follow the live host-visible snapshot across revocation and restore', () => withTempDir('ptc-groups-flat-revoke', async root => {
  const file = 'groups-flat-revoke.json'
  writeCatalog(file, { version: 3, tools: [{ id: 'web', name: 'Web fetch', description: 'Fetch one web page', kind: 'host', target: 'webctl_tools' }],
    groups: [{ id: 'srv', name: 'Server tools', description: 'Server tools by prefix', prefixes: ['mcp__srv__'] }] })
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, ['webctl_tools', 'mcp__srv__two'])
  try {
    const agent = await mint()
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:web' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('webctl_tools'))
    const lift = agent.ctx.get('tools').restrict({ deny: ['webctl_tools'] })
    assert.equal(names(ctx, agent).includes('webctl_tools'), false)
    const search = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'web fetch' })
    assert.equal(search.data.matches.some(item => item.id === 'web'), false, JSON.stringify(search))
    const select = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:web' })
    assert.equal(select.status, 'rejected')
    assert.equal(select.error?.code, 'POLICY_DENIED')
    assert.notEqual((await direct(ctx, agent, publicToolName('tool_info'), { id: 'web' })).status, 'completed')
    lift()
    assert.equal(names(ctx, agent).includes('webctl_tools'), false, 'a revoked flat selection is not restored automatically')
    const restored = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'web fetch' })
    assert.ok(restored.data.matches.some(item => item.id === 'web' && item.kind === 'host'), JSON.stringify(restored))
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:web' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('webctl_tools'))
    assert.deepEqual(await code(ctx, agent, 'return await tools.webctl_tools({});'), { from: 'webctl_tools' })
  } finally { await shutdown(ctx) }
}))

await test('a pinned target covered only by a group prefix stays visible without a flat entry', () => withTempDir('ptc-groups-pin', async root => {
  const file = 'groups-pin.json'
  writeCatalog(file, { version: 3, tools: [],
    groups: [{ id: 'srv', name: 'Server tools', description: 'Server tools by prefix', prefixes: ['mcp__srv__'] }] })
  const { ctx, mint } = await setup(root, { toolIndexFile: file, pinnedHostTools: ['mcp__srv__one'] },
    ['mcp__srv__one', 'mcp__srv__two'])
  try {
    const agent = await mint()
    assert.ok(names(ctx, agent).includes('mcp__srv__one'), 'pinned group-covered target stays on the surface')
    assert.equal(names(ctx, agent).includes('mcp__srv__two'), false)
    const search = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'server tools' })
    assert.equal(search.data.matches.find(item => item.id === 'srv')?.memberCount, 1, 'pinned target is not counted as a group member')
    assert.equal(search.data.matches.some(item => item.executor === 'mcp__srv__one'), false)
    assert.ok(search.data.matches.some(item => item.executor === 'mcp__srv__two'))
    assert.deepEqual(await code(ctx, agent, 'return await tools.mcp__srv__one({});'), { from: 'mcp__srv__one' })
  } finally { await shutdown(ctx) }
}))

await test('a host restriction after registration removes live group membership and a lifted restriction restores it', () => withTempDir('ptc-groups-revoke', async root => {
  const file = 'groups-revoke.json'
  writeCatalog(file, { version: 3, tools: [],
    groups: [{ id: 'srv', name: 'Server tools', description: 'Server tools by prefix', prefixes: ['mcp__srv__'] }] })
  const { ctx, mint } = await setup(root, { toolIndexFile: file }, ['mcp__srv__one', 'mcp__srv__two'])
  try {
    const agent = await mint()
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@srv/mcp__srv__one' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('mcp__srv__one'))
    const lift = agent.ctx.get('tools').restrict({ deny: ['mcp__srv__one'] })
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false, 'host revocation hides the selected member')
    const search = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'mcp__srv__one' })
    assert.equal(search.data.matches.some(item => item.kind === 'group-member'), false, JSON.stringify(search))
    assert.notEqual((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@srv/mcp__srv__one' })).status, 'completed')
    assert.notEqual((await direct(ctx, agent, publicToolName('tool_info'), { id: '@srv/mcp__srv__one' })).status, 'completed')
    const group = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'server tools' })
    assert.equal(group.data.matches.find(item => item.id === 'srv')?.memberCount, 1)
    lift()
    const restored = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'server tools' })
    assert.equal(restored.data.matches.find(item => item.id === 'srv')?.memberCount, 2)
    assert.equal(restored.data.matches.some(item => item.executor === 'mcp__srv__one'), true)
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@srv/mcp__srv__one' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('mcp__srv__one'))
  } finally { await shutdown(ctx) }
}))

await test('catalog-saved hot reload retargets groups, prunes unmatched member selections, and preserves pinned targets', () => withTempDir('ptc-groups-reload', async root => {
  const file = 'groups-reload.json'
  const doc = prefixes => ({ version: 3,
    tools: [{ id: 'web', name: 'Web fetch', description: 'Fetch one page', kind: 'host', target: 'webctl_tools' }],
    groups: [{ id: 'family', name: 'Family tools', description: 'Family grouped by prefix', prefixes }] })
  writeCatalog(file, doc(['mcp__srv__']))
  const { ctx, mint } = await setup(root, { toolIndexFile: file, pinnedHostTools: ['webctl_tools'] },
    ['webctl_tools', 'mcp__srv__one', 'mcp__alt__one'])
  try {
    const agent = await mint()
    assert.ok(names(ctx, agent).includes('webctl_tools'), 'pinned flat target stays visible without selection')
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@family/mcp__srv__one' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('mcp__srv__one'))
    // Same group id, new prefix: the old member is no longer a member and loses its selection.
    writeCatalog(file, doc(['mcp__alt__']))
    ctx.emit('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(names(ctx, agent).includes('mcp__srv__one'), false, 'unmatched selected member is pruned on catalog save')
    assert.ok(names(ctx, agent).includes('webctl_tools'), 'pinned host target survives the reload')
    assert.match(await text(ctx, agent), /- family: Family tools — Family grouped by prefix/u)
    const alt = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'mcp__alt__one' })
    assert.ok(alt.data.matches.some(item => item.id === '@family/mcp__alt__one'), JSON.stringify(alt))
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@family/mcp__srv__one' })).status, 'rejected')
    // Removing the group entirely hides the group row and again prunes its member selection.
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@family/mcp__alt__one' })).status, 'completed')
    await step(ctx, agent)
    assert.ok(names(ctx, agent).includes('mcp__alt__one'))
    writeCatalog(file, { version: 3, tools: doc([]).tools, groups: [] })
    ctx.emit('dsh-ops/catalog-saved', path.resolve(TEST_HOME, file))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(names(ctx, agent).includes('mcp__alt__one'), false)
    const guidance = await text(ctx, agent)
    assert.doesNotMatch(guidance, /- family:/u)
    assert.equal(guidance.includes('Fetch one page'), false, 'pinned flat entries stay outside the rendered directory')
    assert.equal((await direct(ctx, agent, publicToolName('tool_info'), { id: 'family' })).error?.code, 'NOT_FOUND')
    assert.ok(names(ctx, agent).includes('webctl_tools'))
  } finally { await shutdown(ctx) }
}))

await test('ignoredHostTools prefixes hide group members and flat entries even when a prefix matches', () => withTempDir('ptc-groups-ignored', async root => {
  const file = 'groups-ignored.json'
  writeCatalog(file, { version: 3,
    tools: [{ id: 'web', name: 'Web fetch', description: 'Fetch one page', kind: 'host', target: 'webctl_tools' }],
    groups: [{ id: 'srv', name: 'Server tools', description: 'Server tools by prefix', prefixes: ['mcp__srv__'] }] })
  const { ctx, mint } = await setup(root, { toolIndexFile: file, ignoredHostTools: ['mcp__srv__*', 'webctl_tools'] },
    ['webctl_tools', 'mcp__srv__one', 'mcp__srv__two'])
  try {
    const agent = await mint()
    const guidance = await text(ctx, agent)
    assert.match(guidance, /- srv: Server tools — Server tools by prefix/u, 'ignored groups keep their row')
    assert.doesNotMatch(guidance, /- web:/u, 'ignored flat entries are not rendered')
    assert.equal(names(ctx, agent).includes('webctl_tools'), false)
    const group = await direct(ctx, agent, publicToolName('discover_tool'), { query: 'server tools' })
    assert.equal(group.data.matches.find(item => item.id === 'srv')?.memberCount, 0)
    assert.equal(group.data.matches.some(item => item.executor === 'mcp__srv__one'), false)
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'mcp__srv__one' })).data.matches.some(item => item.id === '@srv/mcp__srv__one'), false)
    assert.equal((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:@srv/mcp__srv__one' })).status, 'rejected')
    assert.notEqual((await direct(ctx, agent, publicToolName('tool_info'), { id: '@srv/mcp__srv__one' })).status, 'completed')
    assert.notEqual((await direct(ctx, agent, publicToolName('discover_tool'), { query: 'id:web' })).status, 'completed')
  } finally { await shutdown(ctx) }
}))

report('ptc-groups')
