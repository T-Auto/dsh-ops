import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
/** The actual assembled file/discovery lane, with the full catalogue measured separately. */
import fs from 'node:fs'
import path from 'node:path'
import { getEncoding } from 'js-tiktoken'
import { applyComponent } from './lib/retired-rows.mjs'
import { publicToolName } from '../lib/policy.js'
import { NativeFileTools } from '../lib/projections/native/runtime.js'
import { NATIVE_FILE_TOOLS, NATIVE_RESIDENT_FILE_TOOLS } from '../lib/capabilities/registry.js'
import { DISCOVERABLE_TOOLS } from '../lib/discovery/config.js'
import { bashToolDefinition } from '../lib/shells/tool.js'
import { hostBashDefinition } from '../lib/shells/host-tool.js'
import { assert, test, report, withTempDir, waitFor } from './lib/harness.mjs'
import { bootDiscoveryHost, mintDiscoveryAgent, discoveryNextStep } from './lib/discovery.mjs'
import { shutdown, registryNames } from './lib/host.mjs'
import { definitionsOf, schemaNamesOf } from './lib/tools-service.mjs'
const file = { name: 'file-fixture', apply(ctx, config) { applyComponent(ctx, config, 'file') } }

const READ = publicToolName('read_files'), DISCOVER = publicToolName('discover_tools')
const DIRECTORY = 'Find on-demand tools with '
async function assembled(ctx, agent) { const captured = await prepareStep(ctx, agent); try { return captured.assembly } finally { captured.dispose() } }
async function admitted(ctx, agent) { const captured = await prepareStep(ctx, agent); try { return schemaNamesOf(ctx.tools, agent, captured.toolSet).sort() } finally { captured.dispose() } }
async function callTool(ctx, name, args, signal, agent) { const result = await executeCall(ctx, { name, arguments: args, signal, agent }); return { ...result, value: result.value?.data ?? result.value, text: result.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '' } }
async function assertDeferredDirectory(ctx, agent, assembly, eligible) {
  const callable = new Set(assembly.tools.map(tool => tool.name))
  const deferred = eligible.filter(raw => !callable.has(publicToolName(raw)))
  const directories = assembly.sections.filter(section => section.text.includes(DIRECTORY))
  assert.equal(directories.length, deferred.length ? 1 : 0)
  const pointer = directories[0]?.text.split(DIRECTORY)[1] ?? ''
  const guidance = assembly.sections.map(section => section.text.split(DIRECTORY)[0]).join('\n')
  assert.doesNotMatch(pointer, /^- ops_\w+:/m, 'the resident prompt no longer lists the deferred catalogue')
  for (const raw of DISCOVERABLE_TOOLS.filter(raw => publicToolName(raw) !== READ)) {
    const name = publicToolName(raw)
    assert.equal(callable.has(name), false, `${name} is not in the callable schema`)
    assert.equal((await admitted(ctx, agent)).includes(name), false, `${name} is not callable`)
    assert.equal(guidance.includes(name), false, `${name} is not action guidance`)
  }
  if (deferred.length) {
    assert.ok(pointer.includes(DISCOVER))
    assert.match(pointer, /task keywords/)
    assert.match(pointer, /select:exact_tool_name/)
    assert.equal(pointer.split('\n').length, 1, 'only a one-line loader pointer remains resident')
    const loader = assembly.tools.find(tool => tool.name === DISCOVER)
    assert.match(loader.description, /next model step.*no tool action/)
  }
}
const measure = tools => {
  const wire = JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters })))
  return { tokens: getEncoding('cl100k_base').encode(wire).length, bytes: Buffer.byteLength(wire) }
}
/**
 * Startup assessment: the exposed tools must be exactly the resident file tools, discovery and
 * (on win32) the full host-compatible Bash contract, and the file/discovery schemas alone must
 * stay within 400 tokens while Bash remains resident.
 */
function startupAssessment(tools, platform = process.platform) {
  const expected = [...NATIVE_RESIDENT_FILE_TOOLS, 'discover_tools', ...(platform === 'win32' ? ['bash'] : [])].map(publicToolName).sort()
  const names = tools.map(tool => tool.name), actual = new Set(names)
  const missing = expected.filter(name => !actual.has(name)), unexpected = names.filter(name => !expected.includes(name))
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index)
  const bash = tools.find(tool => tool.name === publicToolName('bash'))
  const shellReady = platform !== 'win32' || Boolean(bash?.parameters?.required?.includes('description')
    && bash.parameters.properties?.run_in_background?.type === 'boolean')
  const ready = missing.length === 0 && unexpected.length === 0 && duplicates.length === 0 && shellReady
  const gatedTools = tools.filter(tool => tool.name !== publicToolName('bash'))
  return {
    status: !ready ? 'blocked' : measure(gatedTools).tokens <= 400 ? 'passed' : 'failed',
    measurement: measure(tools), gatedMeasurement: measure(gatedTools),
  }
}
async function mount(config) {
  const host = await bootDiscoveryHost(config)
  const fileFiber = await host.ctx.plugin(file, { required: true })
  await waitFor(() => registryNames(host.ctx).includes(READ))
  return { ...host, fileFiber }
}
await test('the resident file row publishes one bounded reader even with the discovery entry disabled', () => withTempDir('resident', async dir => {
  const { ctx } = await mount({ enabled: false })
  try {
    const agent = await mintDiscoveryAgent(ctx, 'resident-disabled', dir)
    assert.deepEqual(await admitted(ctx, agent), [READ])
    assert.deepEqual(definitionsOf(ctx.get('tools')).map(tool => tool.name), [READ], 'the legacy file row keeps only its one global resident definition')
    fs.writeFileSync(path.join(dir, 'read.txt'), 'bounded reader')
    fs.writeFileSync(path.join(dir, 'second.txt'), 'second file')
    const read = await callTool(ctx, READ, { files: [{ path: 'read.txt' }, { path: 'second.txt' }] }, undefined, agent)
    assert.equal(read.value.status, 'completed')
    assert.match(read.text, /1\|bounded reader/); assert.match(read.text, /1\|second file/)
    const absent = await executeCall(ctx, { agent, name: publicToolName('stat'), arguments: { path: 'read.txt' }, callId: 'absent', signal: new AbortController().signal })
    assert.equal(absent.isError, true)
  } finally { await shutdown(ctx) }
}))
await test('gate the approved file/discovery budget and separately retain full startup Bash cost', () => withTempDir('resident', async dir => {
  const { ctx } = await mount()
  try {
    const agent = await mintDiscoveryAgent(ctx, 'resident-budget', dir)
    const assembly = await assembled(ctx, agent)
    assert.deepEqual(assembly.tools.map(tool => tool.name).sort(), [READ, DISCOVER].sort())
    const core = measure(assembly.tools)
    const discovery = assembly.tools.find(tool => tool.name === DISCOVER)
    const full = measure([...NATIVE_FILE_TOOLS.map(raw => new NativeFileTools({ctx,config:{}}).definition(raw)), discovery])
    const base = bashToolDefinition({ file: 'fixture', source: 'test', subprocess: {} })
    const shell = hostBashDefinition({ get: () => undefined }, base,
      () => { throw new Error('Schema measurement must not execute a command') }, () => dir, {})
    assert.deepEqual(shell.parameters.required, ['description'])
    assert.ok(shell.parameters.properties.run_in_background)
    const withShell = measure([...assembly.tools, shell])
    console.log('  cl100k_base/js-tiktoken1.0.21 compact host-schema JSON:', JSON.stringify({ core, fullFileCatalogue: full, hostBash: measure([shell]), corePlusBash: withShell }))
    // The shared read_files contract includes the optional PTC joined projection and its flat result description.
    assert.deepEqual(core, { tokens: 306, bytes: 1381 })
    assert.ok(core.tokens <= 400, JSON.stringify(core))
    assert.ok(full.tokens > 400 && full.tokens > core.tokens, 'retain honest full-surface measurement')
    assert.ok(withShell.tokens > 400, 'the complete startup surface remains separately reported')
    const assessed = startupAssessment([...assembly.tools, shell], 'win32')
    assert.equal(assessed.status, 'passed')
    assert.equal(assessed.gatedMeasurement.tokens, core.tokens)
    assert.equal(assessed.measurement.tokens, withShell.tokens)
    assert.equal(startupAssessment(assembly.tools, 'win32').status, 'blocked', 'missing Bash cannot pass a narrower budget')
    await assertDeferredDirectory(ctx, agent, assembly, DISCOVERABLE_TOOLS)
    const selected = await callTool(ctx, DISCOVER, { query: 'select:ops_stat' }, undefined, agent)
    assert.deepEqual(selected.value.activated, [publicToolName('stat')])
    assert.equal((await admitted(ctx, agent)).includes(publicToolName('stat')), false)
    await discoveryNextStep(ctx, agent)
    const active = await assembled(ctx, agent)
    assert.ok(active.tools.some(tool => tool.name === publicToolName('stat')))
    assert.ok(active.sections.some(section => section.text.split(DIRECTORY)[0].includes(publicToolName('stat'))))
    assert.equal(active.sections.some(section => section.text.split(DIRECTORY)[1]?.includes(publicToolName('stat'))), false)
  } finally { await shutdown(ctx) }
}))
await test('the assembled directory excludes disallowed, unavailable and read-only mutation capabilities', () => withTempDir('resident-directory', async dir => {
  const { ctx } = await mount({ allowedTools: ['stat', 'write_file'] })
  try {
    const writer = await mintDiscoveryAgent(ctx, 'directory-writer', dir)
    await assertDeferredDirectory(ctx, writer, await assembled(ctx, writer), ['stat', 'write_file'])
    const reader = await mintDiscoveryAgent(ctx, 'directory-reader', dir, undefined, 'read-only')
    await assertDeferredDirectory(ctx, reader, await assembled(ctx, reader), ['stat'])
    // Eligibility is proved through the actual loader, not names embedded in prompt text.
    for (const [agent, writes] of [[writer, true], [reader, false]]) {
      assert.deepEqual((await callTool(ctx, DISCOVER, { query: 'metadata revision hash', max_results: 1 }, undefined, agent)).value.activated, [publicToolName('stat')])
      assert.deepEqual((await callTool(ctx, DISCOVER, { query: 'select:ops_write_file' }, undefined, agent)).value.activated, writes ? [publicToolName('write_file')] : [])
      assert.deepEqual((await callTool(ctx, DISCOVER, { query: 'select:ops_glob' }, undefined, agent)).value.activated, [], 'disallowed tools cannot be discovered')
      assert.equal((await admitted(ctx, agent)).includes(publicToolName('stat')), false, 'selection waits for the next model step')
    }
    reader.session.mode = 'unavailable'
    // A SessionEvent must be appended through the log so the host can stamp it;
    // the sanitized `ctx.serial` shape has no seq and fails the 0.3 session data.
    reader.session.append('sandbox/mode', { mode: 'unavailable' })
    const unavailable = await assembled(ctx, reader)
    await assertDeferredDirectory(ctx, reader, unavailable, [])
    assert.equal(unavailable.tools.some(tool => tool.name === DISCOVER), false)
  } finally { await shutdown(ctx) }
}))
await test('always-loaded choices explicitly expand the initial budget and survive file-row unload', () => withTempDir('resident', async dir => {
  const { ctx, fileFiber } = await mount({ allowedTools: ['glob', 'grep'], alwaysLoaded: ['glob', 'grep'] })
  try {
    const agent = await mintDiscoveryAgent(ctx, 'resident-expanded', dir)
    const assembly = await assembled(ctx, agent)
    assert.deepEqual(assembly.tools.map(tool => tool.name).sort(), [READ, DISCOVER, publicToolName('glob'), publicToolName('grep')].sort())
    assert.ok(measure(assembly.tools).tokens > 400)
    await fileFiber.dispose()
    assert.deepEqual((await admitted(ctx, agent)), [DISCOVER, publicToolName('glob'), publicToolName('grep')].sort())
  } finally { await shutdown(ctx) }
}))
report('resident-tools')
