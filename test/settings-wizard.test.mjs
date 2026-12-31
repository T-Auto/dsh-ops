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
  const pins = RUNTIME_DESCRIPTORS.find(row => row.method === 'wizardSetPins').parameters[0].codec.create()
  assert.deepEqual(pins.parse({ revision: 'a'.repeat(64), pinned: ['webctl_tools'] }), { revision: 'a'.repeat(64), pinned: ['webctl_tools'] })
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

await test('the 0.3 root view enumerates the profile and writes a validated catalog', () => withTempDir('wizard-run', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }])
  const store = settings()
  const { getAll } = tools('webctl_tools', 'office_tools')
  const registry = { setHosts() {}, registered() {}, getAll, get registrations() { throw new Error('private') } }
  const wizard = host(home, { llm: () => llm, tools: () => registry, settings: () => store })
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.file, 'ops-tools.user.json')
  assert.equal(result.kept, 2)
  assert.deepEqual(result.discarded.map(entry => entry.id), ['bogus'])
  // The document on disk is what the row will read, and the catalog parser accepts it.
  const text = fs.readFileSync(path.join(home, 'ops-tools.user.json'), 'utf8')
  assert.deepEqual(parseToolIndex(JSON.parse(text), 'written', 'user').map(entry => entry.id), ['web', 'office'])
  assert.equal(JSON.parse(text).version, 2)
  // Windows has no POSIX mode bits: an ordinary file always reports its owner read/write
  // mask (0666), so only the owner's access intent is observable there. The private mode
  // itself is asserted where the host can express it.
  const catalogMode = fs.statSync(path.join(home, 'ops-tools.user.json')).mode & 0o777
  if (process.platform === 'win32') assert.equal(catalogMode & 0o600, 0o600, 'the owner can read and write the catalog')
  else assert.equal(catalogMode, 0o600, 'the catalog is private: no group or other access')
  // The model saw the two enumerable tools and the rules, and the route it was told.
  assert.equal(llm.calls.length, 1)
  assert.equal(llm.calls[0].provider, 'prov')
  assert.equal(llm.calls[0].model, 'model-a')
  assert.match(llm.calls[0].system, /Do not invent|Never invent a tool name/u)
  assert.match(llm.calls[0].messages[0].content[0].text, /- webctl_tools:/u)
  assert.deepEqual(store.written, [], 'a configured row needs no settings write')
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'wizard.json'), 'utf8')).model, 'model-a')
  assert.equal((await wizard.models()).selected, 'prov\u0000model-a')
}))

await test('a second identical run reports unchanged and does not rewrite the file', () => withTempDir('wizard-same', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const chunks = () => [{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }]
  const wizard = host(home, { llm: () => model(chunks()), tools: () => tools('webctl_tools', 'office_tools') })
  assert.equal((await wizard.run({ provider: 'prov', model: 'model-a' })).status, 'written')
  const before = fs.statSync(path.join(home, 'ops-tools.user.json')).mtimeMs
  const again = host(home, { llm: () => model(chunks()), tools: () => tools('webctl_tools', 'office_tools') })
  assert.equal((await again.run({ provider: 'prov', model: 'model-a' })).status, 'unchanged')
  assert.equal(fs.statSync(path.join(home, 'ops-tools.user.json')).mtimeMs, before)
}))

await test('a failed call, an unusable answer and a missing tool list all write nothing', () => withTempDir('wizard-failures', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const file = path.join(home, 'ops-tools.user.json')
  const failing = host(home, { llm: () => model([{ type: 'finish', reason: { kind: 'error' } }]), tools: () => tools('webctl_tools') })
  const failed = await failing.run({ provider: 'prov', model: 'model-a' })
  assert.equal(failed.status, 'failed')
  assert.match(failed.message, /ended as error/u)
  assert.equal(fs.existsSync(file), false)
  const garbled = host(home, { llm: () => model([{ type: 'text-delta', text: 'no json at all' }, { type: 'finish', reason: { kind: 'stop' } }]), tools: () => tools('webctl_tools') })
  assert.match((await garbled.run({ provider: 'prov', model: 'model-a' })).message, /unusable/u)
  assert.equal(fs.existsSync(file), false)
  const empty = host(home, { llm: () => model([]), tools: () => tools() })
  const none = await empty.run({ provider: 'prov', model: 'model-a' })
  assert.equal(none.status, 'failed')
  assert.match(none.message, /no tool a catalog could describe/u)
  assert.equal(fs.existsSync(file), false)
}))

const sessionRoute = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
await test('each wizard model call sends a fresh session routing id', () => withTempDir('wizard-session', async home => {
  const llm = model([{ type: 'text-delta', text: JSON.stringify({ tools: [
    { id: 'fresh', name: 'fresh', description: 'fresh tool', kind: 'host', target: 'fresh' },
  ] }) }])
  const wizard = host(home, { llm: () => llm, tools: () => tools('fresh') })
  assert.equal((await wizard.run({ provider: 'prov', model: 'model-a' })).status, 'written')
  assert.match(llm.calls[0].sessionId, sessionRoute)
  assert.equal((await wizard.run({ provider: 'prov', model: 'model-a' })).status, 'unchanged')
  assert.equal(llm.calls.length, 2)
  assert.match(llm.calls[1].sessionId, sessionRoute)
  assert.notEqual(llm.calls[0].sessionId, llm.calls[1].sessionId)
}))

await test('a catalog path that would escape the DSH home is refused before any model call', () => withTempDir('wizard-escape', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = model([])
  for (const configured of ['../outside.json', '/etc/passwd', 'nested/../../up.json']) {
    const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home },
      config: () => ({ 'ops-ptc': { toolIndexFile: configured } }), llm: () => llm, tools: () => tools('webctl_tools') })
    const result = await wizard.run({ provider: 'prov', model: 'model-a' })
    assert.equal(result.status, 'failed', configured)
    // The row's own validation names the key; the wizard forwards it instead of
    // falling back to the default document, which the row would never read.
    assert.match(result.message, /toolIndexFile/u, result.message)
  }
  assert.equal(llm.calls.length, 0, 'no quota is spent on a request that cannot be written')
  assert.equal(fs.existsSync(path.join(root, 'outside.json')), false)
}))

await test('an unconfigured row gets the default catalog and the setting that reads it', () => withTempDir('wizard-default', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const store = settings()
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home }, config: () => ({}),
    llm: () => model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }]),
    tools: () => tools('webctl_tools', 'office_tools'), settings: () => store })
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.file, 'ops-tools.user.json')
  assert.ok(fs.existsSync(path.join(home, 'ops-tools.user.json')))
  assert.deepEqual(store.written, [{ namespace: 'dsh-ops', value: { 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } } }])
}))

await test('an id the bundled catalog already uses is refused instead of written', () => withTempDir('wizard-collision', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  // 'stat' ships with the package. The reader rejects a user document that shadows it,
  // so writing one would degrade the whole row while reporting success.
  const shadow = JSON.stringify({ tools: [
    { id: 'stat', name: 'Shadowed', description: 'Collides with the bundled catalog.', kind: 'host', target: 'webctl_tools' },
    { id: 'web', name: 'Web tools', description: 'Fetch web pages.', kind: 'host', target: 'webctl_tools' },
  ] })
  const wizard = host(home, { llm: () => model([{ type: 'text-delta', text: answer(shadow) }, { type: 'finish', reason: { kind: 'stop' } }]), tools: () => tools('webctl_tools') })
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.kept, 1)
  assert.deepEqual(result.discarded.map(entry => entry.id), ['stat'])
  const written = JSON.parse(fs.readFileSync(path.join(home, 'ops-tools.user.json'), 'utf8'))
  assert.deepEqual(written.tools.map(entry => entry.id), ['web'])
  assert.deepEqual(parseToolIndex(written, 'collision', 'user').map(entry => entry.id), ['web'])
  // A document made only of collisions would be rejected as a whole: refuse it.
  const onlyShadow = JSON.stringify({ tools: [
    { id: 'stat', name: 'Shadowed', description: 'Only a collision.', kind: 'host', target: 'webctl_tools' },
  ] })
  const second = host(home, { llm: () => model([{ type: 'text-delta', text: answer(onlyShadow) }, { type: 'finish', reason: { kind: 'stop' } }]), tools: () => tools('webctl_tools') })
  const refused = await second.run({ provider: 'prov', model: 'model-a' })
  assert.equal(refused.status, 'failed')
  assert.deepEqual(refused.discarded.map(entry => entry.id), ['stat'])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'ops-tools.user.json'), 'utf8')).tools.map(entry => entry.id), ['web'])
}))

await test('a second click during a run is refused instead of racing the same document', () => withTempDir('wizard-concurrent', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  let release
  const gate = new Promise(resolve => { release = resolve })
  const slow = { calls: [], listProviders: () => [{ id: 'prov' }], async listModels() { return [{ id: 'model-a' }] },
    stream(options) { this.calls.push(options); return (async function* () { await gate; yield { type: 'text-delta', text: answer() } })() } }
  const wizard = host(home, { llm: () => slow, tools: () => tools('webctl_tools', 'office_tools') })
  const first = wizard.run({ provider: 'prov', model: 'model-a' })
  const second = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(second.status, 'failed')
  assert.match(second.message, /already in progress/u)
  // The flag is set before the first await, so the refusal does not depend on how far
  // the first run has got; the stream is reached once the route check resolves.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(slow.calls.length, 1, 'the second click never reaches the model')
  release()
  assert.equal((await first).status, 'written')
}))

await test('a symlinked directory cannot carry the write outside the DSH home', () => withTempDir('wizard-symlink', async root => {
  const home = path.join(root, 'home')
  const outside = path.join(root, 'outside')
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(outside, { recursive: true })
  fs.symlinkSync(outside, path.join(home, 'nested'), 'dir')
  const llm = model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }])
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home },
    config: () => ({ 'ops-ptc': { toolIndexFile: 'nested/ops-tools.json' } }), llm: () => llm, tools: () => tools('webctl_tools', 'office_tools') })
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  // The lexical path is inside the home; the resolved parent is not.
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message, /outside the DSH home/u)
  assert.deepEqual(fs.readdirSync(outside), [], 'nothing was written through the link')
}))

await test('a row that cannot be configured reports it instead of claiming a clean write', () => withTempDir('wizard-setting-failure', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const failing = { async update() { throw new Error('settings are read-only here') } }
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home }, config: () => ({}),
    llm: () => model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }]),
    tools: () => tools('webctl_tools', 'office_tools'), settings: () => failing })
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  // A written document the row will never read is not a success: the file is reported,
  // but the status says what still has to be fixed.
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.equal(result.file, 'ops-tools.user.json')
  assert.match(result.message, /still reads the bundled catalog/u, 'the operator learns the file is not read')
  assert.match(result.message, /settings are read-only here/u)
}))

await test('a stream that never ends still returns instead of holding the card', () => withTempDir('wizard-timeout', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  // An adapter that ignores the abort signal: only the raced deadline bounds the call.
  const hanging = { calls: [], listProviders: () => [{ id: 'prov' }], async listModels() { return [{ id: 'model-a' }] },
    stream(options) { this.calls.push(options); return { [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}) } } } } }
  const wizard = new WizardActions({ context: { get: () => undefined }, env: { DSH_HOME: home }, timeoutMs: 20,
    config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } }),
    llm: () => hanging, tools: () => tools('webctl_tools') })
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message, /timed out after 20ms/u)
  assert.equal(fs.existsSync(path.join(home, 'ops-tools.user.json')), false)
}))

await test('the host services are reached through context.get, not only through injected hooks', () => withTempDir('wizard-context', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }])
  const services = { llm, tools: tools('webctl_tools', 'office_tools'), settings: settings() }
  // No `llm`/`tools`/`settings` options: this is the shipped wiring, where the three
  // services are resolved from the live context by name.
  const wizard = new WizardActions({ context: { get: name => services[name] }, env: { DSH_HOME: home },
    config: () => ({ 'ops-ptc': { toolIndexFile: 'ops-tools.user.json' } }) })
  assert.equal((await wizard.models()).status, 'completed')
  const result = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(llm.calls.length, 1)
}))

await test('a route the host does not offer is refused before anything is streamed', async () => withTempDir('wizard-route', async root => {
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const llm = model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'stop' } }])
  const wizard = host(home, { llm: () => llm, tools: () => tools('webctl_tools') })
  // The dropdown is a convenience: a remote caller can name any provider and model,
  // and spending the operator's quota on one the host does not serve is not allowed.
  const refused = await wizard.run({ provider: 'elsewhere', model: 'model-z' })
  assert.equal(refused.status, 'failed', JSON.stringify(refused))
  assert.match(refused.message, /does not offer elsewhere · model-z/u)
  assert.equal(llm.calls.length, 0, 'no model call is made for an unoffered route')
  assert.equal(fs.existsSync(path.join(home, 'ops-tools.user.json')), false)
  for (const [kind, text, problem] of [['max-tokens', '', 'budget'], ['stop', '  ', 'empty'], ['stop', 'no catalog', 'format']]) {
    const sample = model([{ type: 'reasoning-delta', text: answer() }, { type: 'text-delta', text }, { type: 'finish', reason: { kind } }])
    const result = await host(home, { llm: () => sample, tools: () => tools('webctl_tools') }).run({ provider: 'prov', model: 'model-a' })
    assert.equal(result.status, 'failed')
    assert.equal(result.answerProblem, problem)
    assert.equal(sample.calls.length, 1)
    assert.equal(sample.calls[0].maxTokens, 128_000)
    assert.equal(sample.calls[0].reasoningEffort, 'low')
    assert.equal(fs.existsSync(path.join(home, 'ops-tools.user.json')), false)
  }
  // A cap means the model ran out of room, not that the call failed: the parser decides.
  const capped = host(home, { llm: () => model([{ type: 'text-delta', text: answer() }, { type: 'finish', reason: { kind: 'max-tokens' } }]),
    tools: () => tools('webctl_tools') })
  assert.equal((await capped.run({ provider: 'prov', model: 'model-a' })).status, 'written')
  const toolsy = host(home, { llm: () => model([{ type: 'finish', reason: { kind: 'tool-calls' } }]), tools: () => tools('webctl_tools') })
  const asked = await toolsy.run({ provider: 'prov', model: 'model-a' })
  assert.equal(asked.status, 'failed')
  assert.match(asked.message, /asked for tools/u)
}))
await test('large legacy inventories require review before spending; batches are bounded', async () => withTempDir('wizard-large', async home => {
  const names = Array.from({ length: 132 }, (_, i) => 'rail_' + i)
  const llm = model([])
  const wizard = host(home, { tools: () => tools(...names), llm: () => llm })
  const outcome = await wizard.run({ provider: 'prov', model: 'model-a' })
  assert.equal(outcome.answerProblem, 'batch')
  assert.equal(llm.calls.length, 0)
  assert.equal(wizard.maintenanceTarget().batchSize, 50)
  assert.deepEqual(fs.readdirSync(home), [])
}))

const route = { provider: 'prov', model: 'model-a' }
const entry = (id, target = id) => ({ id, name: id, description: id + ' tool', kind: 'host', target })
const proposals = items => model([{ type: 'text-delta', text: JSON.stringify({ tools: items }) }])
const catalogFile = home => path.join(home, 'ops-tools.user.json')
const actual = home => JSON.parse(fs.readFileSync(catalogFile(home), 'utf8')).tools
const seed = (home, items) => fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 2, tools: items }))

await test('regeneration previews 13 renamed targets, 6 additions and 7 omissions without replacing the 20 originals', () => withTempDir('wizard-merge', async home => {
  const old = Array.from({ length: 20 }, (_, i) => entry('old_' + i))
  const next = old.slice(0, 13).map((item, i) => entry('new.' + i, item.target))
  const added = Array.from({ length: 6 }, (_, i) => entry('extra.' + i))
  seed(home, old)
  const llm = proposals([...next, ...added, entry('stat', 'old_1')])
  const wizard = host(home, { llm: () => llm, tools: () => tools(...[...next, ...added].map(t => t.target)) })
  const result = await wizard.run(route)
  assert.deepEqual(actual(home), old, 'a generated subset must never replace the file on its own')
  assert.equal(result.status, 'preview')
  assert.deepEqual(result.preview.added, added)
  assert.deepEqual(result.preview.omitted, old.slice(13))
  assert.deepEqual(result.preview.changed.map(pair => pair.before), old.slice(0, 13))
  assert.deepEqual(result.discarded.map(row => row.id), ['stat'])
  const choice = { id: result.preview.id, mode: 'merge' }
  const saved = await wizard.apply(choice)
  assert.equal(saved.status, 'written', JSON.stringify(saved))
  assert.equal(saved.kept, 26)
  assert.deepEqual(actual(home), [...old, ...added])
  assert.equal(llm.calls.length, 1)
  assert.equal((await wizard.apply(choice)).status, 'failed', 'a preview can only be used once')
}))

await test('only an explicit replacement removes omitted aliases and backs up the exact previous bytes', () => withTempDir('wizard-replace', async home => {
  const old = [entry('mine', 'web'), entry('alias', 'web'), entry('offline')]
  seed(home, old)
  const before = fs.readFileSync(catalogFile(home))
  const llm = proposals([entry('renamed', 'web')])
  const wizard = host(home, { llm: () => llm, tools: () => tools('web') })
  const pending = await wizard.run(route)
  assert.equal((await wizard.apply({ id: pending.preview.id, mode: 'merge' })).status, 'unchanged')
  assert.deepEqual(fs.readFileSync(catalogFile(home)), before)
  const again = await wizard.run(route)
  const saved = await wizard.apply({ id: again.preview.id, mode: 'replace' })
  assert.equal(saved.status, 'written')
  assert.deepEqual(actual(home), [entry('renamed', 'web')])
  assert.deepEqual(fs.readFileSync(path.join(home, saved.backup)), before)
  assert.equal(llm.calls.length, 2)
}))

await test('an identical retry repairs the row binding after settings failed', () => withTempDir('wizard-retry', async home => {
  let attempts = 0
  const wizard = host(home, { config: () => ({}), llm: () => proposals([entry('one')]), tools: () => tools('one'),
    settings: () => ({ async update() { if (++attempts === 1) throw new Error('unavailable') } }) })
  assert.equal((await wizard.run(route)).status, 'failed')
  assert.equal((await wizard.run(route)).status, 'unchanged')
  assert.equal(attempts, 2)
}))

await test('cancel, forged decisions, stale tabs, path changes and competing edits cannot overwrite operator data', () => withTempDir('wizard-stale', async home => {
  const file = catalogFile(home), old = [entry('mine')]
  seed(home, old)
  const llm = proposals([entry('other')])
  let toolIndexFile = path.basename(file)
  const wizard = host(home, { llm: () => llm, tools: () => tools('other'), config: () => ({ 'ops-ptc': { toolIndexFile } }) })
  const review = async () => (await wizard.run(route)).preview.id
  const decide = (id, mode) => wizard.apply({ id, mode })
  const id = await review()
  const codec = RUNTIME_DESCRIPTORS.find(row => row.method === 'wizardApply').parameters[0].codec.create()
  assert.throws(() => codec.parse({ id, mode: 'replace', tools: [] }))
  assert.throws(() => codec.parse({ id, mode: 'overwrite' }))
  assert.deepEqual(codec.parse({ id, mode: 'merge' }), { id, mode: 'merge' })
  assert.equal((await decide(id, 'cancel')).status, 'cancelled')
  assert.equal((await decide(id, 'replace')).status, 'failed')
  const previous = await review(), current = await review()
  assert.equal((await decide(previous, 'replace')).status, 'failed')
  toolIndexFile = 'elsewhere.json'
  assert.equal((await decide(current, 'merge')).status, 'failed')
  assert.deepEqual(actual(home), old)
  toolIndexFile = path.basename(file)
  const stale = await review()
  seed(home, [entry('edited')])
  assert.equal((await decide(stale, 'replace')).status, 'failed')
  assert.deepEqual(actual(home), [entry('edited')])
  assert.deepEqual(fs.readdirSync(home), [toolIndexFile])
}))

await test('a rejected proposal cannot retarget a manual ID or introduce an unknown host', () => withTempDir('wizard-ids', async home => {
  seed(home, [entry('mine')])
  const llm = proposals([entry('mine', 'other'), entry('missing'), entry('real')])
  const wizard = host(home, { llm: () => llm, tools: () => tools('other', 'real') })
  const result = await wizard.run(route)
  assert.deepEqual(result.discarded.map(item => item.id), ['mine', 'missing'])
  assert.deepEqual(result.preview.omitted, [entry('mine')])
  assert.deepEqual(result.preview.added, [entry('real')])
  assert.equal((await wizard.apply({ id: result.preview.id, mode: 'merge' })).kept, 2)
  assert.deepEqual(actual(home), [entry('mine'), entry('real')])
}))

await test('v1 executor aliases survive a v2 merge, while invalid, shadowing or full catalogs fail closed', () => withTempDir('wizard-bounds', async home => {
  const file = catalogFile(home)
  const llm = proposals([entry('fresh')])
  const wizard = host(home, { llm: () => llm, tools: () => tools('fresh') })
  const alias = { id: 'private', executor: 'grep', name: 'Local', description: 'My search' }
  fs.writeFileSync(file, JSON.stringify({ version: 1, tools: [alias] }))
  const first = await wizard.run(route)
  assert.equal((await wizard.apply({ id: first.preview.id, mode: 'merge' })).status, 'written')
  assert.deepEqual(actual(home), [alias, entry('fresh')])
  assert.equal(JSON.parse(fs.readFileSync(file)).version, 2)
  const full = Array.from({ length: 256 }, (_, i) => entry('keep.' + i))
  for (const data of ['{', ' '.repeat(262145), JSON.stringify({ version: 2, tools: [entry('stat')] }),
    JSON.stringify({ version: 2, tools: full }), JSON.stringify({ version: 2, tools: [alias], extra: 'x'.repeat(262000) })]) {
    fs.writeFileSync(file, data)
    assert.equal((await wizard.run(route)).status, 'failed')
    assert.equal(fs.readFileSync(file, 'utf8'), data)
  }
}))

await test('replacement cannot proceed when the private backup cannot be created', () => withTempDir('wizard-backup', async home => {
  seed(home, [entry('old')])
  const wizard = host(home, { llm: () => proposals([entry('new')]), tools: () => tools('new') })
  const { preview } = await wizard.run(route)
  const conflict = catalogFile(home) + '.bak-wizard-' + preview.id
  fs.writeFileSync(conflict, 'occupied')
  assert.equal((await wizard.apply({ id: preview.id, mode: 'replace' })).status, 'failed')
  assert.equal(fs.readFileSync(conflict, 'utf8'), 'occupied')
  assert.deepEqual(actual(home), [entry('old')])
  assert.equal(fs.readdirSync(home).length, 2, 'the failed write cleaned its own temporary file')
}))

await test('a failed refresh is visible and an identical retry notifies the publisher again', () => withTempDir('wizard-notify', async home => {
  let notifications = 0
  const context = { get: () => undefined, emit(event, file) {
    assert.equal(event, 'dsh-ops/catalog-saved')
    assert.equal(file, catalogFile(home))
    if (++notifications === 1) throw new Error('observer failed')
  } }
  const wizard = host(home, { context, llm: () => proposals([entry('fresh')]), tools: () => tools('fresh') })
  const first = await wizard.run(route)
  assert.equal(first.status, 'failed')
  assert.match(first.message, /refresh/)
  assert.deepEqual(actual(home), [entry('fresh')])
  assert.equal((await wizard.run(route)).status, 'unchanged')
  assert.equal(notifications, 2)
}))

await test('a ten-minute-old preview cannot authorize replacement or spend quota again', () => withTempDir('wizard-expired', async home => {
  seed(home, [entry('mine')])
  let now = 0
  const llm = proposals([entry('other')])
  const wizard = host(home, { llm: () => llm, tools: () => tools('other'), now: () => now })
  const { preview } = await wizard.run(route)
  now += 600_000
  const failed = await wizard.apply({ id: preview.id, mode: 'replace' })
  assert.equal(failed.status, 'failed')
  assert.equal(llm.calls.length, 1)
  assert.deepEqual(actual(home), [entry('mine')])
  assert.equal(fs.readdirSync(home).length, 1)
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

await test('legacy wizard edits flat tools while preserving v3 groups', () => withTempDir('wizard-groups-save', async home => {
  const groups = [{ id: 'srv', name: 'Server tools', description: 'Server tools.', prefixes: ['mcp__srv__'] }]
  fs.writeFileSync(catalogFile(home), JSON.stringify({ version: 3, tools: [entry('docs', 'read_docs')], groups }, null, 2) + '\n')
  const llm = proposals([entry('docs', 'read_docs'), entry('fresh', 'new_tool')])
  const wizard = host(home, { llm: () => llm, tools: () => tools('read_docs', 'new_tool') })
  const result = await wizard.run(route)
  assert.equal(result.status, 'preview', JSON.stringify(result))
  assert.ok(result.preview)
  const saved = await wizard.apply({ id: result.preview.id, mode: 'merge' })
  assert.equal(saved.status, 'written', JSON.stringify(saved))
  const doc = JSON.parse(fs.readFileSync(catalogFile(home), 'utf8'))
  assert.equal(doc.version, 3)
  assert.deepEqual(doc.groups, groups)
  assert.equal(doc.tools.some(item => item.target === 'new_tool'), true)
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
