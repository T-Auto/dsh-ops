/** The catalog wizard's host half: routes, one call, and what may reach the disk. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { RUNTIME_DESCRIPTORS } from '../lib/settings/runtime-contract.js'
import { WizardActions } from '../lib/settings/wizard-actions.js'
import { MAX_ENTRIES, parseToolIndex } from '../lib/ptc/tool-index.js'

const catalog = JSON.stringify({ version: 2, tools: [
  { id: 'web', name: 'Web tools', description: 'Fetch and search web pages.', kind: 'host', target: 'webctl_tools' },
  { id: 'office', name: 'Office files', description: 'Read and write office documents.', kind: 'host', target: 'office_tools' },
  { id: 'bogus', name: 'Bogus', description: 'Refused target.', kind: 'host', target: 'ops_bash' },
] })
const answer = (body = catalog) => 'Here you go:\n\n' + body

/** One fake model service: every call is recorded so a test can prove none happened. */
const model = (chunks) => ({ calls: [], providers: [{ id: 'prov', name: 'Provider' }],
  listProviders() { return this.providers },
  async listModels() { return [{ id: 'model-a', name: 'Model A' }, { id: 'model-b' }] },
  stream(options) { this.calls.push(options); return (async function* () { for (const chunk of chunks) yield chunk })() },
})
const tools = (...names) => ({ getAll: () => names.map(name => ({ name, description: name + ' does things. More text.' })) })
const settings = () => ({ written: [], async update(namespace, value) { this.written.push({ namespace, value }) } })
const host = (home, overrides = {}) => new WizardActions({
  context: { get: () => undefined }, env: { DSH_HOME: home },
  config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } }),
  ...overrides,
})

await test('maintenance reads only the active catalog destination and reserved IDs', () => withTempDir('draft', async root => {
  const wizard = host(root, { config: () => ({}), llm: assert.fail, settings: assert.fail })
  const target = wizard.maintenanceTarget()
  assert.equal(target.file, 'ops-tools.user.json')
  assert.equal(target.configured, false)
  assert.ok(target.reservedIds.includes('stat'))
  assert.equal(host(root).maintenanceTarget().configured, true)
  assert.throws(() => host(root, { config: () => ({ 'ops-ptc': { toolIndexFile: '../outside.json' } }) }).maintenanceTarget(), /toolIndexFile/)
  assert.deepEqual(fs.readdirSync(root), [])
}))

await test('wizard RPCs accept only declared arguments without a caller signal', () => {
  for (const [name, wires] of Object.entries({ wizardTarget: [], wizardModels: [], wizardRun: ['choice'], wizardRemember: ['choice'], wizardPins: [], wizardSetPins: ['request'] })) {
    const descriptor = RUNTIME_DESCRIPTORS.find(row => row.method === name)
    assert.deepEqual(descriptor.parameters.map(parameter => parameter.wire), wires)
    assert.equal(descriptor.cancellation, undefined)
  }
  assert.equal(RUNTIME_DESCRIPTORS.some(row => row.method === 'wizardApply'), false, 'the obsolete preview RPC is gone')
  const pins = RUNTIME_DESCRIPTORS.find(row => row.method === 'wizardSetPins').parameters[0].codec.create()
  assert.deepEqual(pins.parse({ revision: 'a'.repeat(64), pinned: ['webctl_tools'] }), { revision: 'a'.repeat(64), pinned: ['webctl_tools'] })
  const maintain = RUNTIME_DESCRIPTORS.find(row => row.method === 'maintain').parameters[0].codec.create()
  assert.deepEqual(maintain.parse({ revision: 'a'.repeat(64), prune: true }), { revision: 'a'.repeat(64), prune: true })
  assert.throws(() => maintain.parse({ revision: 'a'.repeat(64), prune: true,
    route: { provider: 'prov', model: 'model-a' }, draft: 'Organize' }), /Invalid maintenance request/)
  assert.deepEqual(maintain.parse({ revision: 'a'.repeat(64), prune: false,
    route: { provider: 'prov', model: 'model-a' }, draft: 'Organize' }),
  { revision: 'a'.repeat(64), route: { provider: 'prov', model: 'model-a' }, draft: 'Organize' })
  for (const pinned of [['webctl_tools', 'webctl_tools'], ['ops_bash'], ['run_code'], ['bad name']]) {
    assert.throws(() => pins.parse({ revision: 'a'.repeat(64), pinned }), /Invalid pinned tools request/)
  }
  assert.throws(() => pins.parse({ revision: 'a'.repeat(64), pinned: [], path: 'elsewhere' }), /Invalid pinned tools request/)
})

await test('registry failures stop the wizard before a model call', () => withTempDir('wizard-registry', async root => {
  const llm = model([])
  // A missing reader is "unavailable"; a 0.3 root reader that is present but
  // throws is a failed enumeration.
  const registries = [
    [{}, 'unavailable'],
    [{ getAll() { throw new Error('offline') } }, 'failed'],
    [{ setHosts() {}, getAll() { throw new Error('offline') } }, 'failed'],
  ]
  for (const [registry, status] of registries) {
    const wizard = host(root, { llm: () => llm, tools: () => registry })
    const result = await wizard.run({ provider: 'prov', model: 'model-a' })
    assert.equal(result.status, status)
    assert.match(result.message, /registry/)
  }
  assert.equal(llm.calls.length, 0)
}))

await test('the dropdown lists every route the host offers and the row catalog path', () => withTempDir('wizard-routes', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const wizard = host(home, { llm: () => model([]), tools: () => tools('webctl_tools') })
  const listed = await wizard.models()
  assert.equal(listed.status, 'completed')
  assert.deepEqual(listed.models.map(entry => entry.provider + '/' + entry.model), ['prov/model-a', 'prov/model-b'])
  assert.equal(listed.target, 'ops-tools.user.json')
  assert.equal(listed.selected, undefined, 'nothing is remembered before the first run')
}))


const route = { provider: 'prov', model: 'model-a' }
const entry = (id, target = id) => ({ id, name: id, description: id + ' tool', kind: 'host', target })
const flatCheck = 'ops_submit_and_check_catalog'
const catalogFile = home => path.join(home, 'ops-tools.user.json')
const actualDoc = home => JSON.parse(fs.readFileSync(catalogFile(home), 'utf8'))
const actual = home => actualDoc(home).tools
const seed = (home, items, extra = {}) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(catalogFile(home), JSON.stringify({ ...extra, version: extra.version ?? 2, tools: items })) }
const writeDoc = (home, doc) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(catalogFile(home), JSON.stringify(doc, null, 2) + '\n') }
const flatBatch = options => JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
const layoutCatalog = options => JSON.parse(options.messages[0].content[0].text.split('Catalog:\n')[1].split('\n\nUsage:\n')[0])
const layeredModel = (respond = () => undefined) => ({
  calls: [],
  listProviders() { return [{ id: 'prov', name: 'Provider' }] },
  async listModels() { return [{ id: 'model-a', name: 'Model A' }, { id: 'model-b' }] },
  stream(options) {
    this.calls.push(options)
    const response = respond(options, this.calls.length)
    return (async function* () {
      if (response instanceof Error) throw response
      if (options.tools?.[0]?.name === flatCheck) {
        const batch = flatBatch(options)
        const entries = response === undefined ? batch.map(tool => ({ index: tool.index, name: tool.name, description: tool.name + ' description.' })) : response
        yield { type: 'block-end', block: { type: 'tool-call', name: flatCheck, arguments: JSON.stringify({ entries }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        const decision = response === undefined ? { groups: [], flat: layoutCatalog(options).tools.map(tool => tool.target) } : response
        yield { type: 'text-delta', text: typeof decision === 'string' ? decision : JSON.stringify(decision) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    })()
  },
})

await test('generate writes a version 3 layered catalog with groups and flat entries', () => withTempDir('wizard-layered', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const events = []
  const context = { get: () => undefined, emit: (event, file) => events.push({ event, file }) }
  const llm = layeredModel(options => options.tools?.[0]?.name === flatCheck ? undefined : {
    groups: [{ name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }],
    flat: ['office_tools', 'webctl_tools'],
  })
  const wizard = host(home, { context, llm: () => llm, tools: () => tools('webctl_tools', 'office_tools', 'mcp__srv__one', 'mcp__srv__two') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.file, 'ops-tools.user.json')
  assert.equal(result.kept, 2)
  assert.equal(result.groups, 1)
  const doc = actualDoc(home)
  assert.equal(doc.version, 3)
  assert.deepEqual(doc.groups.map(group => ({ name: group.name, prefixes: group.prefixes })), [{ name: 'Server tools', prefixes: ['mcp__srv__'] }])
  assert.deepEqual(doc.tools.map(item => item.target).sort(), ['office_tools', 'webctl_tools'])
  assert.equal(parseToolIndex(doc, 'written', 'user').length, 2)
  assert.equal(llm.calls.length, 2)
  assert.equal(llm.calls[0].provider, 'prov')
  assert.equal(llm.calls[0].model, 'model-a')
  assert.equal(llm.calls[0].tools[0].name, flatCheck)
  assert.equal(llm.calls[1].tools, undefined)
  assert.equal(events.length, 1)
  assert.equal(events[0].event, 'dsh-ops/catalog-saved')
  assert.equal(events[0].file, catalogFile(home))
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'wizard.json'), 'utf8')).model, 'model-a')
  assert.equal((await wizard.models()).selected, 'prov\u0000model-a')
  const mode = fs.statSync(catalogFile(home)).mode & 0o777
  if (process.platform === 'win32') assert.equal(mode & 0o600, 0o600, 'the owner can read and write the catalog')
  else assert.equal(mode, 0o600, 'the catalog is private: no group or other access')
}))

await test('an unconfigured row gets the default catalog and the setting that reads it', () => withTempDir('wizard-default', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const store = settings()
  const llm = layeredModel()
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home }, config: () => ({}),
    llm: () => llm, tools: () => tools('webctl_tools', 'office_tools'), settings: () => store })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.file, 'ops-tools.user.json')
  assert.equal(result.groups, 0)
  assert.ok(fs.existsSync(path.join(home, 'ops-tools.user.json')))
  assert.deepEqual(store.written, [{ namespace: 'dsh-ops', value: { 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } } }])
}))

await test('large inventories are generated in batches and grouped without the old 20-tool limit', () => withTempDir('wizard-large', async home => {
  fs.mkdirSync(home, { recursive: true })
  const names = Array.from({ length: 80 }, (_, i) => 'mcp__srv__t' + String(i).padStart(2, '0'))
  const llm = layeredModel(options => options.tools?.[0]?.name === flatCheck ? undefined : {
    groups: [{ name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: [],
  })
  const wizard = host(home, { llm: () => llm, tools: () => tools(...names) })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.kept, 0)
  assert.equal(result.groups, 1)
  assert.equal(llm.calls.filter(call => call.tools?.[0]?.name === flatCheck).length, 2)
  assert.equal(llm.calls.length, 3)
  assert.equal(actualDoc(home).groups[0].prefixes[0], 'mcp__srv__')
}))

await test('failed model calls and unusable layout answers write nothing', () => withTempDir('wizard-failures', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const file = catalogFile(home)
  const failing = host(home, { llm: () => layeredModel(() => new Error('rate limited')), tools: () => tools('webctl_tools') })
  const failed = await failing.run(route)
  assert.equal(failed.status, 'failed')
  assert.match(failed.message, /rate limited/u)
  assert.equal(fs.existsSync(file), false)
  const badLayout = layeredModel(options => options.tools?.[0]?.name === flatCheck ? undefined : 'no json at all')
  const garbled = host(home, { llm: () => badLayout, tools: () => tools('webctl_tools') })
  const layoutFailed = await garbled.run(route)
  assert.equal(layoutFailed.status, 'failed')
  assert.match(layoutFailed.message, /Invalid catalog layout proposal/u)
  assert.equal(badLayout.calls.length, 3, 'one flat batch plus one layout repair')
  assert.equal(fs.existsSync(file), false)
  const empty = host(home, { llm: () => layeredModel(), tools: () => tools() })
  const none = await empty.run(route)
  assert.equal(none.status, 'written')
  assert.equal(actualDoc(home).version, 3)
}))

await test('a second click during a run is refused instead of racing the same document', () => withTempDir('wizard-concurrent', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  let release
  const gate = new Promise(resolve => { release = resolve })
  const slow = { calls: [], listProviders: () => [{ id: 'prov' }], async listModels() { return [{ id: 'model-a' }] },
    stream(options) { this.calls.push(options); return (async function* () {
      await gate
      if (options.tools?.[0]?.name === flatCheck) {
        const batch = flatBatch(options)
        yield { type: 'block-end', block: { type: 'tool-call', name: flatCheck, arguments: JSON.stringify({ entries: batch.map(tool => ({ index: tool.index, name: tool.name, description: tool.name + ' description.' })) }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        yield { type: 'text-delta', text: JSON.stringify({ groups: [], flat: ['webctl_tools'] }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    })() } }
  const wizard = host(home, { llm: () => slow, tools: () => tools('webctl_tools') })
  const first = wizard.run(route)
  const second = await wizard.run(route)
  assert.equal(second.status, 'failed')
  assert.match(second.message, /already in progress/u)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(slow.calls.length, 1, 'the second click never reaches the model')
  release()
  assert.equal((await first).status, 'written')
}))

await test('an unoffered route is refused before anything is streamed', async () => withTempDir('wizard-route', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = layeredModel()
  const wizard = host(home, { llm: () => llm, tools: () => tools('webctl_tools') })
  const refused = await wizard.run({ provider: 'elsewhere', model: 'model-z' })
  assert.equal(refused.status, 'failed', JSON.stringify(refused))
  assert.match(refused.message, /does not offer elsewhere · model-z/u)
  assert.equal(llm.calls.length, 0)
  assert.equal(fs.existsSync(path.join(home, 'ops-tools.user.json')), false)
}))

await test('a catalog path that would escape the DSH home is refused before any model call', () => withTempDir('wizard-escape', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = layeredModel()
  for (const configured of ['../outside.json', '/etc/passwd', 'nested/../../up.json']) {
    const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home },
      config: () => ({ 'ops-ptc': { toolIndexFile: configured } }), llm: () => llm, tools: () => tools('webctl_tools') })
    const result = await wizard.run(route)
    assert.equal(result.status, 'failed', configured)
    assert.match(result.message, /toolIndexFile/u, result.message)
  }
  assert.equal(llm.calls.length, 0, 'no quota is spent on a request that cannot be written')
  assert.equal(fs.existsSync(path.join(root, 'outside.json')), false)
}))

await test('a symlinked directory cannot carry the write outside the DSH home', () => withTempDir('wizard-symlink', async root => {
  const home = path.join(root, 'home')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(outside, { recursive: true })
  fs.symlinkSync(outside, path.join(home, 'nested'), 'dir')
  const llm = layeredModel()
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home },
    config: () => ({ 'ops-ptc': { toolIndexFile: 'nested/ops-tools.json' } }), llm: () => llm, tools: () => tools('webctl_tools') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message, /outside the DSH home/u)
  assert.deepEqual(fs.readdirSync(outside), [], 'nothing was written through the link')
}))

await test('a row that cannot be configured reports the failed settings update after writing', () => withTempDir('wizard-setting-failure', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const failing = { async update() { throw new Error('settings are read-only here') } }
  const llm = layeredModel()
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home }, config: () => ({}),
    llm: () => llm, tools: () => tools('webctl_tools'), settings: () => failing })
  const result = await wizard.run(route)
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.equal(result.file, 'ops-tools.user.json')
  assert.match(result.message, /toolIndexFile could not be configured/u)
  assert.match(result.message, /settings are read-only here/u)
  assert.equal(fs.existsSync(catalogFile(home)), true)
}))

await test('a stream that never ends is bounded by the configured timeout', () => withTempDir('wizard-timeout', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const hanging = { calls: [], listProviders: () => [{ id: 'prov' }], async listModels() { return [{ id: 'model-a' }] },
    stream(options) { this.calls.push(options); return { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}) } } } } }
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home }, timeoutMs: 20,
    config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } }), llm: () => hanging, tools: () => tools('webctl_tools') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message, /timed out after 20ms/u)
  assert.equal(fs.existsSync(catalogFile(home)), false)
}))

await test('the host services are reached through context.get, not only through injected hooks', () => withTempDir('wizard-context', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = layeredModel()
  const services = { llm, tools: tools('webctl_tools'), settings: settings() }
  const wizard = new WizardActions({ context: { get: name => services[name] }, env: { DSH_HOME: home },
    config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } }) })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(llm.calls.length >= 2, true)
}))

await test('bundled ids are reserved while regenerating, and the previous document is backed up', () => withTempDir('wizard-backup-v3', async home => {
  const previousDoc = { version: 3, tools: [{ ...entry('docs', 'read_docs') }], groups: [{ id: 'old', name: 'Old', description: 'Old.', prefixes: ['old_'] }], marker: 'keep-metadata' }
  writeDoc(home, previousDoc)
  const before = fs.readFileSync(catalogFile(home), 'utf8')
  const llm = layeredModel(options => options.tools?.[0]?.name === flatCheck ? undefined : {
    groups: [{ name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs', 'stat'],
  })
  const wizard = host(home, { llm: () => llm, tools: () => tools('read_docs', 'stat', 'mcp__srv__one') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.kept, 2)
  assert.equal(result.groups, 1)
  const doc = actualDoc(home)
  assert.equal(doc.version, 3)
  assert.equal(doc.marker, 'keep-metadata')
  assert.notEqual(doc.tools.find(item => item.target === 'stat').id, 'stat', 'the bundled id is never shadowed')
  assert.deepEqual(doc.groups.map(group => group.id), doc.groups.map(group => group.id))
  assert.equal(doc.groups.some(group => group.prefixes.includes('old_')), false)
  const backups = fs.readdirSync(home).filter(name => name.startsWith('ops-tools.user.json.bak-'))
  assert.equal(backups.length, 1)
  assert.equal(fs.readFileSync(path.join(home, backups[0]), 'utf8'), before)
}))

const sessionRoute = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
await test('each layered model call sends a fresh session routing id', () => withTempDir('wizard-session', async home => {
  fs.mkdirSync(home, { recursive: true })
  const llm = layeredModel()
  const wizard = host(home, { llm: () => llm, tools: () => tools('webctl_tools') })
  await wizard.run(route)
  await wizard.run(route)
  const ids = llm.calls.map(call => call.sessionId)
  assert.equal(ids.length >= 4, true)
  for (const id of ids) assert.match(id, sessionRoute)
  assert.equal(new Set(ids).size, ids.length)
}))

await test('maintenance reports only currently available plugin tools, without writes', () => withTempDir('draft-pending', async root => {
  fs.mkdirSync(root, { recursive: true })
  const wizard = host(root, { config: () => ({}), llm: assert.fail, settings: assert.fail, tools: () => tools('webctl_tools', 'office_tools', 'ops_search', 'run_code', 'skill', 'todo_write') })
  const target = wizard.maintenanceTarget()
  assert.deepEqual(target.pending, ['office_tools: office_tools does things.', 'webctl_tools: webctl_tools does things.'])
  assert.deepEqual(fs.readdirSync(root), [])
  const disabled = host(root, { config: () => ({ 'ops-ptc': { enabled: false } }), llm: assert.fail, settings: assert.fail, tools: () => tools('webctl_tools') }).maintenanceTarget()
  assert.equal(disabled.pending, undefined)
}))

await test('maintenance excludes restored always-visible official tools from pending suggestions', () => withTempDir('draft-restored', async root => {
  fs.mkdirSync(root, { recursive: true })
  const restored = [
    'job_output', 'job_list', 'job_kill',
    'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit',
    'web_search', 'web_fetch',
    'document_convert', 'document_recalculate', 'document_render',
    'plugin_manager', 'read_image',
  ]
  const wizard = host(root, { config: () => ({}), llm: assert.fail, settings: assert.fail, tools: () => tools(...restored, 'webctl_tools') })
  const target = wizard.maintenanceTarget()
  assert.deepEqual(target.pending, ['webctl_tools: webctl_tools does things.'],
    'always-visible official tools are not unindexed catalog candidates')
  assert.equal(target.pending.some(line => /^(job_output|read_image):/.test(line)), false)
}))

const proposal = (entries, name = 'ops_submit_and_check_catalog') => [
  { type: 'block-end', block: { type: 'tool-call', name, arguments: JSON.stringify({ entries }) } },
  { type: 'finish', reason: { kind: 'tool-calls' } },
]
const label = { index: 0, name: 'Probe', description: 'Test tool' }
await test('refuse unrelated calls, injected targets, duplicate indices and stale drafts', () => withTempDir('bad-turn', async home => {
  seed(home, [entry('mine')])
  for (const chunks of [proposal([label], 'bash'), proposal([{ ...label, target: 'other' }]), proposal([label, label]), [], proposal([])]) {
    const llm = model(chunks)
    const wizard = host(home, { llm: () => llm, tools: () => tools('probe', 'other') })
    const req = { route, draft: 'go', revision: wizard.maintenanceTarget().revision }
    const signal = new AbortController().signal
    await assert.rejects(wizard.maintain({ ...req, retry: ['other'] }, signal), /failed targets/)
    await assert.rejects(wizard.maintain({ ...req, revision: 'a'.repeat(64) }, signal), /changed/)
    await assert.rejects(wizard.maintain({ ...req, path: 'elsewhere' }, signal), /Invalid/)
    assert.equal((await wizard.maintain(req, signal)).saved, false)
    assert.equal(llm.calls.length, 1)
    assert.deepEqual(actual(home), [entry('mine')])
  }
}))
await test('preserve aliases and reserve bundled IDs, no false success without a scope', () => withTempDir('alias', async home => {
  seed(home, [entry('mine', 'office')])
  const llm = model(proposal([label]))
  const wizard = host(home, { llm: () => llm, tools: () => tools('office', 'skill', 'stat', 'web') })
  const req = { route, draft: 'go', revision: wizard.maintenanceTarget().revision }
  const signal = new AbortController().signal
  const first = wizard.maintain(req, signal)
  await assert.rejects(wizard.maintain(req, signal), /progress/)
  const result = await first
  assert.deepEqual(result.success, [])
  assert.deepEqual(result.unverified, ['stat'])
  assert.deepEqual(wizard.maintenanceTarget().collected, ['office', 'stat'])
  assert.deepEqual(wizard.maintenanceTarget().lastCheck, { success: 0, failed: 1, unverified: 1 })
  assert.deepEqual(result.failed, ['web'])
  assert.equal(actual(home)[1].target, 'stat')
  assert.notEqual(actual(home)[1].id, 'stat')
  assert.deepEqual(actual(home)[0], entry('mine', 'office'))
  assert.equal(fs.readdirSync(home).length, 2)
  await wizard.maintain({ ...req, revision: wizard.maintenanceTarget().revision, retry: result.failed }, signal)
  assert.equal(actual(home)[2].target, 'web')
  assert.equal(llm.calls.length, 2)
  assert.deepEqual(wizard.maintenanceTarget().collected, ['office', 'stat', 'web'])
  const partial = host(home, { tools: () => tools('office', 'web') }).maintenanceTarget()
  assert.deepEqual(partial.notListed, ['stat'])
  assert.equal(partial.lastCheck, undefined)
  seed(home, [entry('mine', 'office')])
  assert.equal(wizard.maintenanceTarget().lastCheck, undefined, 'do not attribute stale counts to a replaced catalog')
}))
await test('prune removes only unlisted host entries without a model call', () => withTempDir('prune-unlisted', async home => {
  const previous = JSON.stringify({ version: 2, tools: [
    entry('web', 'webctl_tools'),
    entry('gone', 'gone_tool'),
    entry('gone_alias', 'gone_tool'),
    entry('kept_skill', 'skill'),
    { id: 'local_stat', name: 'Local stat', description: 'Local stat tool', kind: 'executor', executor: 'stat' },
  ], opsToolRevisions: { kept_marker: 'keep', gone_tool: 'drop' } })
  fs.writeFileSync(catalogFile(home), previous)
  const llm = model([])
  const wizard = host(home, { llm: () => llm, tools: () => tools('webctl_tools', 'skill') })
  const before = wizard.maintenanceTarget()
  assert.deepEqual(before.notListed, ['gone_tool'])
  assert.equal(before.batchSize, 0)
  const signal = new AbortController().signal
  await assert.rejects(wizard.maintain({ revision: before.revision, prune: true, retry: ['gone_tool'] }, signal),
    /Invalid maintenance request/)
  const report = await wizard.maintain({ revision: before.revision, prune: true }, signal)
  assert.equal(report.saved, true, report.problem)
  assert.deepEqual(report.removed, ['gone_tool'])
  assert.equal(llm.calls.length, 0)
  const written = JSON.parse(fs.readFileSync(catalogFile(home), 'utf8'))
  assert.deepEqual(written.tools.map(row => row.id), ['web', 'kept_skill', 'local_stat'])
  assert.ok(written.tools.every(row => row.target !== 'gone_tool'))
  assert.ok(written.tools.some(row => row.target === 'skill'), 'a locked tool the organizer never offers is still live')
  assert.deepEqual(written.tools.find(row => row.id === 'local_stat'), { id: 'local_stat', name: 'Local stat',
    description: 'Local stat tool', kind: 'executor', executor: 'stat' })
  assert.deepEqual(written.opsToolRevisions, { kept_marker: 'keep' })
  const backups = fs.readdirSync(home).filter(name => name.startsWith('ops-tools.user.json.bak-wizard-'))
  assert.equal(backups.length, 1)
  assert.equal(fs.readFileSync(path.join(home, backups[0]), 'utf8'), previous, 'the backup is the exact previous document')
  const after = wizard.maintenanceTarget()
  assert.deepEqual(after.notListed, [])
  assert.equal(after.batchSize, 0)
  await assert.rejects(wizard.maintain({ revision: after.revision, prune: true }, signal), /No unlisted tools/)
}))
await test('prune stale entries and add pending tools as separate explicit mixed-step actions', () => withTempDir('prune-mixed', async home => {
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 2, tools: [entry('web', 'webctl_tools'), entry('gone', 'gone_tool')] }))
  const llm = model(proposal([label]))
  const wizard = host(home, { llm: () => llm, tools: () => tools('webctl_tools', 'fresh_tool') })
  const signal = new AbortController().signal
  const before = wizard.maintenanceTarget()
  assert.deepEqual(before.notListed, ['gone_tool'])
  assert.equal(before.batchSize, 1)
  const pruned = await wizard.maintain({ revision: before.revision, prune: true }, signal)
  assert.equal(pruned.saved, true, pruned.problem)
  assert.deepEqual(pruned.removed, ['gone_tool'])
  assert.equal(pruned.remaining, 1)
  assert.equal(llm.calls.length, 0)
  const after = wizard.maintenanceTarget()
  assert.deepEqual(after.notListed, [])
  assert.equal(after.batchSize, 1)
  assert.deepEqual(after.pending, ['fresh_tool: fresh_tool does things.'])
  const added = await wizard.maintain({ route, draft: 'Describe tools', revision: after.revision }, signal)
  assert.equal(added.saved, true, added.problem)
  assert.deepEqual(added.failed, [])
  assert.deepEqual(added.unverified, ['fresh_tool'])
  assert.equal(llm.calls.length, 1)
  assert.deepEqual(actual(home).map(row => row.id), ['web', 'fresh_tool'])
}))
await test('a conditional host tool whose service is absent is never pruned', () => withTempDir('prune-conditional', async home => {
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 2, tools: [
    entry('team', 'team_task_create'), entry('gone', 'gone_tool')] }))
  const wizard = host(home, { llm: assert.fail, tools: () => tools('webctl_tools') })
  const before = wizard.maintenanceTarget()
  assert.deepEqual(before.collected, ['team_task_create', 'gone_tool'])
  assert.deepEqual(before.notListed, ['gone_tool'], 'the Team board lists its tools only while its services load')
  const report = await wizard.maintain({ revision: before.revision, prune: true }, new AbortController().signal)
  assert.equal(report.saved, true, report.problem)
  assert.deepEqual(report.removed, ['gone_tool'])
  assert.deepEqual(actual(home).map(row => row.target), ['team_task_create'])
}))
await test('whole plugin batches, manual sends, and changed definitions', () => withTempDir('batches', async home => {
  const group = (pluginName, count) => Array.from({ length: count }, (_, i) => ({
    pluginName, name: `action_${i}_${pluginName}`, description: `Read ${i}.`, parameters: { type: 'object' },
  }))
  const defs = [...group('alpha', 20), ...group('beta', 12), ...group('gamma', 25)]
  const llm = model([]), sent = [], routed = []
  llm.stream = options => {
    const items = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
    assert.equal(options.tools[0].parameters.properties.entries.maxItems, items.length)
    assert.equal(items.some(item => 'fingerprint' in item), false)
    assert.match(options.sessionId, sessionRoute)
    routed.push(options.sessionId)
    sent.push(items.length)
    return proposal(items.map(({ index }) => ({ ...label, index, description: 'Round ' + sent.length })))
  }
  const wizard = host(home, { llm: () => llm, tools: () => ({ getAll: () => defs }) })
  const send = async count => {
    const { revision, batchSize } = wizard.maintenanceTarget()
    assert.equal(batchSize, count)
    const answer = await wizard.maintain({ route, revision, draft: 'Describe tools' }, new AbortController().signal)
    assert.equal(answer.saved, true, answer.problem)
    assert.equal(answer.failed.length, 0)
  }
  assert.deepEqual(wizard.maintenanceTarget().sources.map(g => g.source), ['gamma', 'alpha'])
  await send(45)
  assert.deepEqual(sent, [45])
  await send(12)
  defs.push(...group('giant', 54))
  await send(54)
  assert.deepEqual(wizard.maintenanceTarget().pending, [])
  const rows = actual(home), edited = rows.find(row => row.target === defs[0].name)
  edited.name = 'Custom label'; const id = edited.id; seedWithMeta()
  function seedWithMeta() {
    const doc = JSON.parse(fs.readFileSync(catalogFile(home), 'utf8'))
    fs.writeFileSync(catalogFile(home), JSON.stringify({ ...doc, tools: rows }))
  }
  defs[0].parameters = { type: 'object', required: ['query'] }
  assert.equal(wizard.maintenanceTarget().updates, 1)
  await send(1)
  const updated = actual(home).find(row => row.id === id)
  assert.equal(updated.name, 'Custom label')
  assert.equal(updated.description, 'Round 4')
  assert.equal(new Set(routed).size, routed.length)
  assert.deepEqual(wizard.maintenanceTarget().pending, [])
  assert.deepEqual(sent, [45, 12, 54, 1])
}))
await test('organizer pins only known host targets and rejects a stale or invented list', () => withTempDir('pinned-list', async home => {
  seed(home, [entry('web', 'webctl_tools'), entry('office', 'office_tools')])
  let pins = ['office_tools', 'gone_tool']
  const config = () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json', ...(pins.length ? { pinnedHostTools: pins } : {}) } })
  const written = []
  const store = { async update(namespace, value) { written.push({ namespace, value }); pins = value['ops-ptc'].pinnedHostTools } }
  const wizard = host(home, { config, settings: () => store })
  const first = wizard.pins()
  assert.deepEqual(first.entries.map(row => row.target), ['webctl_tools', 'office_tools'])
  assert.deepEqual(first.pinned, ['gone_tool', 'office_tools'])
  assert.deepEqual(first.orphan, ['gone_tool'])
  assert.equal(first.active, true)
  await assert.rejects(wizard.setPins({ revision: first.revision, pinned: ['invented'] }), /cataloged or currently pinned/)
  const saved = await wizard.setPins({ revision: first.revision, pinned: ['webctl_tools', 'gone_tool'] })
  assert.deepEqual(saved.pinned, ['gone_tool', 'webctl_tools'])
  assert.deepEqual(saved.orphan, ['gone_tool'])
  assert.deepEqual(written, [{ namespace: 'dsh-ops', value: { 'ops-ptc': { pinnedHostTools: ['gone_tool', 'webctl_tools'] } } }])
  await assert.rejects(wizard.setPins({ revision: first.revision, pinned: ['webctl_tools'] }), /changed\. Reopen/)
  const cleared = await wizard.setPins({ revision: saved.revision, pinned: [] })
  assert.deepEqual(cleared.pinned, []); assert.deepEqual(cleared.orphan, [])
  await assert.rejects(wizard.setPins({ revision: cleared.revision, pinned: ['gone_tool'] }), /cataloged or currently pinned/)
  assert.equal(pins.length, 0)
  const noIndex = host(home, { config: () => ({}), settings: assert.fail })
  assert.equal(noIndex.pins().configured, false)
  await assert.rejects(noIndex.setPins({ revision: noIndex.pins().revision, pinned: ['webctl_tools'] }), /toolIndexFile/)
  assert.deepEqual(wizard.pins().entries.length, 2, 'reads never rewrite the catalog')
}))

await test('pin saves reject a legacy lean-ptc row before shadowing it', () => withTempDir('pinned-legacy', async home => {
  seed(home, [entry('web', 'webctl_tools')])
  const wizard = host(home, { config: () => ({ 'lean-ptc': { toolIndexFile: 'ops-tools.user.json' } }),
    settings: () => { throw new Error('legacy row must not be written') } })
  const view = wizard.pins()
  assert.equal(view.configured, true)
  await assert.rejects(wizard.setPins({ revision: view.revision, pinned: ['webctl_tools'] }), /legacy lean-ptc/)
}))

await test('pin revisions cover pin-affecting gates and aliases share one target row', () => withTempDir('pinned-gates', async home => {
  seed(home, [entry('web', 'webctl_tools'), entry('web_alias', 'webctl_tools'), entry('office', 'office_tools')])
  let dynamic = true
  const wizard = host(home, {
    config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json', dynamicTools: dynamic } }),
    settings: () => { throw new Error('stale revision must not be written') },
  })
  const view = wizard.pins()
  assert.deepEqual(view.entries.map(row => row.target), ['webctl_tools', 'office_tools'])
  assert.equal(view.active, true)
  dynamic = false
  const inactive = wizard.pins()
  assert.equal(inactive.active, false)
  assert.notEqual(inactive.revision, view.revision)
  await assert.rejects(wizard.setPins({ revision: view.revision, pinned: ['office_tools'] }), /changed\. Reopen/)
}))

await test('maintenance counts groups and keeps group-covered tools out of pending', () => withTempDir('wizard-groups-inventory', async home => {
  const groups = [{ id: 'srv', name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }]
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 3, tools: [entry('docs', 'read_docs')], groups }, null, 2) + '\n')
  const wizard = host(home, { llm: assert.fail, settings: assert.fail, tools: () => tools('read_docs', 'mcp__srv__one', 'mcp__srv__two', 'new_tool') })
  const target = wizard.maintenanceTarget()
  assert.equal(target.groups, 1)
  assert.deepEqual(target.collected, ['read_docs'])
  assert.deepEqual(target.pending?.map(item => item.split(':')[0]), ['new_tool'])
  assert.deepEqual(target.capacity, { used: 2, limit: 256, available: 254, overflow: 0 })
  assert.equal(target.batchSize, 1)
}))


await test('generate excludes restored official always-visible tools', () => withTempDir('wizard-restored-tools', async home => {
  const llm = layeredModel()
  const wizard = host(home, { llm: () => llm, tools: () => tools('read_image', 'job_output', 'webctl_tools') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.deepEqual(flatBatch(llm.calls[0]).map(tool => tool.name), ['webctl_tools'])
  assert.deepEqual(actualDoc(home).tools.map(item => item.target), ['webctl_tools'])
}))

await test('the layout prompt names pinned targets and reports the capacity reserved by executor entries', () => withTempDir('wizard-layout-context', async home => {
  writeDoc(home, { version: 3, tools: [{ id: 'glob', name: 'Glob files', description: 'Find files by pattern.', executor: 'glob' }], groups: [] })
  const llm = layeredModel(options => options.tools?.[0]?.name === flatCheck ? undefined : { groups: [], flat: ['webctl_tools'] })
  const wizard = host(home, { config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json', pinnedHostTools: ['webctl_tools'] } }),
    llm: () => llm, tools: () => tools('webctl_tools') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'written', JSON.stringify(result))
  const layoutCall = llm.calls.find(call => call.tools === undefined)
  const prompt = layoutCall.messages[0].content[0].text
  assert.match(prompt, /Pinned targets[^\n]*webctl_tools/u)
  assert.match(prompt, /flat\.length \+ groups\.length must be <= 255 \(existing preserved entries reserve 1 of the 256 slots\)/u)
  const doc = actualDoc(home)
  assert.ok(doc.tools.some(item => item.executor === 'glob'), 'executor entry is preserved')
  assert.ok(doc.tools.some(item => item.target === 'webctl_tools'))
}))

await test('a failed refresh reports failure, keeps the write and returns the backup path', () => withTempDir('wizard-refresh-failure', async home => {
  writeDoc(home, { version: 2, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }] })
  const llm = layeredModel(options => options.tools?.[0]?.name === flatCheck ? undefined : { groups: [], flat: ['read_docs'] })
  const wizard = host(home, { context: { get: () => undefined, emit: () => { throw new Error('refresh offline') } },
    llm: () => llm, tools: () => tools('read_docs') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message, /refresh failed: refresh offline/u)
  assert.match(result.backup ?? '', /^ops-tools\.user\.json\.bak-/u)
  assert.equal(result.file, 'ops-tools.user.json')
  assert.equal(result.kept, 1)
  assert.equal(actualDoc(home).tools.some(item => item.target === 'read_docs'), true)
}))

const maintenanceModel = () => {
  const sent = []
  const llm = model([])
  llm.stream = options => {
    const items = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
    sent.push(items.length)
    const entries = items.map(({ index }) => ({ index, name: 'Probe', description: 'Test tool' }))
    return (async function* () {
      yield { type: 'block-end', block: { type: 'tool-call', name: 'ops_submit_and_check_catalog', arguments: JSON.stringify({ entries }) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    })()
  }
  return { llm, sent }
}

await test('maintenance counts groups toward capacity and adds only the remaining slots', () => withTempDir('wizard-groups-capacity', async home => {
  const groups = [{ id: 'srv', name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }]
  const flat = Array.from({ length: MAX_ENTRIES - 2 }, (_, index) => entry('t' + index, 'old_' + index))
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 3, tools: flat, groups }, null, 2) + '\n')
  const { llm, sent } = maintenanceModel()
  const wizard = host(home, { llm: () => llm, tools: () => tools('extra_one', 'extra_two', 'mcp__srv__covered') })
  const target = wizard.maintenanceTarget()
  assert.equal(target.groups, 1)
  assert.deepEqual(target.capacity, { used: MAX_ENTRIES - 1, limit: MAX_ENTRIES, available: 1, overflow: 1 })
  assert.equal(target.batchSize, 1)
  assert.equal(target.pending?.length, 2)
  const result = await wizard.maintain({ route, draft: 'go', revision: target.revision }, new AbortController().signal)
  assert.equal(result.saved, true, result.problem)
  assert.deepEqual(sent, [1], 'the group must consume one of the 256 slots')
  const doc = JSON.parse(fs.readFileSync(catalogFile(home), 'utf8'))
  assert.equal(doc.version, 3)
  assert.deepEqual(doc.groups, groups)
  assert.equal(doc.tools.length, MAX_ENTRIES - 1)
  assert.equal(doc.tools.filter(item => item.target === 'extra_one' || item.target === 'extra_two').length, 1)
}))

await test('maintenance reserves existing group ids when generating a tool id', () => withTempDir('wizard-groups-id', async home => {
  const groups = [{ id: 'srv', name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }]
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 3, tools: [], groups }, null, 2) + '\n')
  const { llm, sent } = maintenanceModel()
  const wizard = host(home, { llm: () => llm, tools: () => tools('srv') })
  const target = wizard.maintenanceTarget()
  assert.equal(target.batchSize, 1)
  const result = await wizard.maintain({ route, draft: 'go', revision: target.revision }, new AbortController().signal)
  assert.equal(result.saved, true, result.problem)
  assert.deepEqual(sent, [1])
  const doc = JSON.parse(fs.readFileSync(catalogFile(home), 'utf8'))
  assert.deepEqual(doc.groups, groups)
  assert.equal(doc.tools.length, 1)
  assert.equal(doc.tools[0].target, 'srv')
  assert.notEqual(doc.tools[0].id, 'srv', 'a generated id must not collide with an existing group id')
}))

await test('pin view treats group-covered targets as known and reserves bundled group ids', () => withTempDir('wizard-groups-pins', async home => {
  const groups = [{ id: 'srv', name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }]
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 3, tools: [], groups }, null, 2) + '\n')
  const wizard = host(home, { config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json', pinnedHostTools: ['mcp__srv__one'] } }) })
  const view = wizard.pins()
  assert.deepEqual(view.pinned, ['mcp__srv__one'])
  assert.deepEqual(view.orphan, [], 'a group-covered target is a valid pin target')
  const shadow = [{ id: 'search', name: 'Shadow', description: 'Shadow group.', prefixes: ['mcp__shadow__'] }]
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 3, tools: [], groups: shadow }, null, 2) + '\n')
  assert.throws(() => wizard.pins(), /shadows a bundled tool ID/)
}))

report('settings-wizard')
