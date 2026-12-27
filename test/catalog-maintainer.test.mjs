/** Background maintainer: first-run rebuild, auto extend/refresh, retries, manual rebuild and undo. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir, waitFor } from './lib/harness.mjs'
import { CatalogMaintainer } from '../lib/settings/catalog-maintainer.js'
import { checkName, flatCheckName } from '../lib/settings/catalog-model.js'
import { writeLastRoute } from '../lib/settings/catalog-route.js'
import { parseCatalog } from '../lib/ptc/tool-index.js'
import { candidate } from '../lib/settings/maintenance-batch.js'
import { writeAutoMaintenance } from '../lib/settings/catalog-policy.js'

const tools = (...names) => ({ getAll: () => names.map(name => ({ name, description: name + ' live tool' })) })
const context = (events, services = {}) => ({ get: name => services[name], emit: (event, file) => events.push({ event, file }), on: () => () => {} })
const fakeLlm = responses => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); const text = options.messages[0].content[0].text
    const next = typeof responses === 'function' ? responses(text, this.calls.length, options) : responses.shift()
    const toolName = options.tools?.[0]?.name
    return (async function* () { if (next instanceof Error) throw next; if (next === undefined) throw new Error('no scripted response')
      if (!toolName) { yield { type: 'text-delta', text: typeof next === 'string' ? next : JSON.stringify(next) }; yield { type: 'finish', reason: { kind: 'stop' } } }
      else { yield { type: 'block-end', block: { type: 'tool-call', name: toolName, arguments: JSON.stringify(next) } }; yield { type: 'finish', reason: { kind: 'tool-calls' } } } })() } })
const cover = (text, prefix = '') => { const batch = JSON.parse(text.split('\n').at(-1)); return { entries: batch.map(tool => ({ index: tool.index, name: prefix + tool.name, description: prefix + 'description.' })) } }
const isFlatCall = options => options.tools?.[0]?.name === flatCheckName
const readDocsStamp = candidate({ name: 'read_docs', description: 'read_docs live tool' }, { name: 'read_docs', description: 'read_docs live tool' }).fingerprint
const doc = (extra = {}) => ({ version: 3, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }], groups: [{ id: 'srv', name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], opsToolRevisions: { read_docs: readDocsStamp }, ...extra })
const write = (home, file, value) => { const abs = path.join(home, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, JSON.stringify(value, null, 2) + '\n'); return abs }

class TestCatalogMaintainer extends CatalogMaintainer {
  constructor(options) {
    if (options.auto !== false) writeAutoMaintenance(options.env?.DSH_HOME, true)
    super({ bindingVerifier: async (_ctx, items, report) => { for (const item of items) report.success.push(item.executor) }, ...options })
  }
}

await test('first run rebuilds a missing catalog, emits catalog-saved and keeps the route', () => withTempDir('maint-first', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text)
    : { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] })
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    const parsed = parseCatalog(saved, 'test')
    assert.equal(parsed.entries.some(entry => entry.executor === 'read_docs'), true)
    assert.equal(parsed.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
    assert.equal(events.filter(event => event.event === 'dsh-ops/catalog-saved').length >= 1, true)
    assert.equal(maintainer.status().records.some(record => record.type === 'version' && record.kind === 'rebuild'), true)
    assert.deepEqual(maintainer.status().counts, { tools: 1, groups: 1 })
    assert.deepEqual(maintainer.status().lastSuccess ? { kind: maintainer.status().lastSuccess.kind, added: maintainer.status().lastSuccess.added, changed: maintainer.status().lastSuccess.changed } : undefined, { kind: 'rebuild', added: 2, changed: 0 })
    assert.equal(maintainer.status().pending.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('a new tool matching an existing group prefix is covered without a model call', () => withTempDir('maint-group', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try { assert.equal(llm.calls.length, 0); assert.equal(maintainer.status().pending.length, 0) } finally { await maintainer.dispose() }
}))

await test('an uncovered new tool is evaluated and appended automatically, then pending clears', () => withTempDir('maint-extend', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([{ entries: [{ index: 0, name: 'Search web', description: 'Searches the web.' }], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'search_web') })
  await maintainer.start()
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'search_web'), true)
    assert.equal(saved.groups.some(group => group.id === 'srv'), true)
    assert.equal(llm.calls.length, 1)
    assert.equal(maintainer.status().pending.length, 0)
    assert.equal(maintainer.status().failures.length, 0)
    assert.deepEqual(maintainer.status().counts, { tools: 2, groups: 1 })
    assert.deepEqual(maintainer.status().lastSuccess ? { kind: maintainer.status().lastSuccess.kind, added: maintainer.status().lastSuccess.added, changed: maintainer.status().lastSuccess.changed } : undefined, { kind: 'extend', added: 1, changed: 0 })
  } finally { await maintainer.dispose() }
}))

await test('a refused proposal keeps the tool pending, records a reason and does not change the file', () => withTempDir('maint-refuse', async home => {
  const file = write(home, 'catalog.json', doc())
  const before = fs.readFileSync(file, 'utf8')
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([{ entries: [], groups: [{ name: 'Bad', description: 'Matches existing flat.', prefixes: ['read_'] }] }])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  await maintainer.start()
  try {
    assert.equal(fs.readFileSync(file, 'utf8'), before)
    assert.equal(maintainer.status().pending.includes('new_tool'), true)
    assert.ok(maintainer.status().failures.some(failure => /flat host target/u.test(failure.reason)))
  } finally { await maintainer.dispose() }
}))

await test('a transient failure schedules a bounded retry and then succeeds', () => withTempDir('maint-retry', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([new Error('rate limited'), { entries: [{ index: 0, name: 'New tool', description: 'New tool.' }], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), retryDelays: [10, 20] })
  await maintainer.start()
  try {
    assert.equal(llm.calls.length, 1)
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal(llm.calls.length, 2)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'new_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('missing route pauses automatic maintenance; remembering a route alone does not call the model', () => withTempDir('maint-route', async home => {
  write(home, 'catalog.json', doc())
  const events = [], llm = fakeLlm([{ entries: [{ index: 0, name: 'New tool', description: 'New tool.' }], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  await maintainer.start()
  try {
    assert.equal(llm.calls.length, 0)
    assert.match(maintainer.status().paused ?? '', /no model route/u)
    const models = await maintainer.rememberRoute({ provider: 'p', model: 'm' })
    assert.equal(models.selected.includes('p'), true)
    assert.equal(llm.calls.length, 0)
    await maintainer.reconcile()
    assert.equal(llm.calls.length, 1)
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8')).tools.some(entry => entry.target === 'new_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('multi-batch rebuild commits nothing if a later batch fails', () => withTempDir('maint-rebuild-batch', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const names = Array.from({ length: 80 }, (_, i) => 'mcp__srv__t' + String(i).padStart(2, '0'))
  const events = []
  const llm = fakeLlm((text, call) => call === 1 ? cover(text) : new Error('second batch failed'))
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools(...names), retryDelays: [] })
  await maintainer.start()
  try {
    assert.equal(llm.calls.length, 2)
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    assert.equal(maintainer.status().progress, undefined)
    assert.ok(maintainer.status().failures.some(failure => /second batch failed/u.test(failure.reason)))
  } finally { await maintainer.dispose() }
}))

await test('a multi-batch rebuild exposes batch progress while running and clears it afterwards', () => withTempDir('maint-progress', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const names = Array.from({ length: 80 }, (_, i) => 'mcp__srv__t' + String(i).padStart(2, '0'))
  let maintainer
  const seen = []
  let layoutProgress
  const llm = fakeLlm((text, call, options) => {
    if (isFlatCall(options)) { seen.push(maintainer.status().progress); return cover(text) }
    layoutProgress = maintainer.status().progress
    return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: [] }
  })
  maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools(...names) })
  await maintainer.start()
  try {
    assert.equal(seen.length, 2)
    assert.deepEqual({ phase: seen[0].phase, batchIndex: seen[0].batchIndex, batchTotal: seen[0].batchTotal, batchSize: seen[0].batchSize, processed: seen[0].processed, total: seen[0].total },
      { phase: 'rebuild', batchIndex: 1, batchTotal: 2, batchSize: 50, processed: 0, total: 80 })
    assert.deepEqual({ batchIndex: seen[1].batchIndex, batchSize: seen[1].batchSize, processed: seen[1].processed }, { batchIndex: 2, batchSize: 30, processed: 50 })
    assert.equal(layoutProgress.phase, 'layout')
    assert.equal(layoutProgress.total, 80)
    assert.equal(layoutProgress.batchIndex, 2)
    assert.equal(maintainer.status().progress, undefined)
  } finally { await maintainer.dispose() }
}))

await test('manual rebuild records a version and restoreVersion switches back to an older recorded version', () => withTempDir('maint-manual', async home => {
  const original = doc({ tools: [{ id: 'notes', name: 'Notes', description: 'Old notes.', kind: 'host', target: 'notes_tool' }] })
  const file = write(home, 'ops-tools.user.json', original)
  const updates = []
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let generation = 0
  const events = [], llm = fakeLlm((text, call, options) => isFlatCall(options)
    ? { entries: [{ index: 0, name: generation === 0 ? 'Fresh notes' : 'Second notes', description: 'Description.' }] }
    : { groups: [], flat: ['notes_tool'] })
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': {} }),
    llm: () => llm, tools: () => tools('notes_tool'), settings: () => ({ update: async (ns, value) => { updates.push({ ns, value }) } }) })
  try {
    const firstResult = await maintainer.rebuildNow()
    assert.equal(firstResult.status, 'written', JSON.stringify(firstResult))
    await waitFor(() => maintainer.status().busy === undefined)
    assert.deepEqual(maintainer.status().lastSuccess ? { kind: maintainer.status().lastSuccess.kind, added: maintainer.status().lastSuccess.added, changed: maintainer.status().lastSuccess.changed } : undefined, { kind: 'rebuild', added: 0, changed: 1 })
    assert.equal(updates.length, 1)
    assert.equal(updates[0].value['ops-ptc'].toolIndexFile, 'ops-tools.user.json')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tools.find(entry => entry.target === 'notes_tool').name, 'Fresh notes')
    const firstId = maintainer.status().records.find(record => record.type === 'version' && record.current)?.id
    assert.ok(firstId)
    generation = 1
    const second = await maintainer.rebuildNow()
    assert.equal(second.status, 'written', JSON.stringify(second))
    await waitFor(() => maintainer.status().busy === undefined)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tools.find(entry => entry.target === 'notes_tool').name, 'Second notes')
    assert.equal(maintainer.status().records.filter(record => record.type === 'version').length, 2)
    const restored = await maintainer.restoreVersion(firstId)
    assert.equal(restored.status, 'written', JSON.stringify(restored))
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tools.find(entry => entry.target === 'notes_tool').name, 'Fresh notes')
    const status = maintainer.status()
    assert.equal(status.records.find(record => record.type === 'version' && record.current)?.id, firstId)
    assert.equal(status.records.some(record => record.type === 'switch' && record.toVersionId === firstId), true)
    assert.equal(status.records.filter(record => record.type === 'version').length, 2)
    assert.equal(status.lastSuccess?.kind, 'rebuild')
  } finally { await maintainer.dispose() }
}))

await test('a drifted flat entry is refreshed in place while structure stays unchanged', () => withTempDir('maint-refresh', async home => {
  write(home, 'catalog.json', doc({ opsToolRevisions: { read_docs: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([{ entries: [{ index: 0, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    const entry = saved.tools.find(item => item.target === 'read_docs')
    assert.equal(entry.id, 'docs')
    assert.equal(entry.kind, 'host')
    assert.equal(entry.name, 'Fresh docs')
    assert.equal(saved.groups[0].prefixes[0], 'mcp__srv__')
    assert.notEqual(saved.opsToolRevisions.read_docs, 'old-stamp')
    assert.equal(llm.calls.length, 1)
    assert.equal(maintainer.status().stale.length, 0)
    assert.deepEqual(maintainer.status().lastSuccess ? { kind: maintainer.status().lastSuccess.kind, added: maintainer.status().lastSuccess.added, changed: maintainer.status().lastSuccess.changed } : undefined, { kind: 'refresh', added: 0, changed: 1 })
  } finally { await maintainer.dispose() }
}))

await test('an unavailable host tool registry fails the rebuild without writing or calling the model', () => withTempDir('maint-registry-unavailable', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const registries = [
    [undefined, 'unavailable', /registry is unavailable/u],
    [{}, 'unavailable', /cannot list tools/u],
    [{ getAll() { throw new Error('offline') } }, 'failed', /could not list its tools: offline/u],
  ]
  for (const [registry, status, pattern] of registries) {
    const events = [], llm = fakeLlm([])
    const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
      llm: () => llm, tools: () => registry })
    await maintainer.start()
    try {
      assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
      assert.equal(llm.calls.length, 0)
      assert.ok(maintainer.status().failures.some(failure => pattern.test(failure.reason)), JSON.stringify(maintainer.status().failures))
      const result = await maintainer.rebuildNow()
      assert.equal(result.status, status)
      assert.match(result.message, pattern)
      assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    } finally { await maintainer.dispose() }
  }
}))

await test('a registry that becomes available later lets reconcile rebuild the missing catalog', () => withTempDir('maint-registry-late', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let registry
  const events = [], llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [], flat: ['read_docs'] })
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => registry })
  await maintainer.start()
  try {
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    assert.equal(llm.calls.length, 0)
    registry = tools('read_docs')
    await maintainer.reconcile()
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), true)
    assert.equal(llm.calls.length, 2)
  } finally { await maintainer.dispose() }
}))

await test('an empty enumeration never replaces an existing host catalog', () => withTempDir('maint-empty-registry', async home => {
  const v2 = { version: 2, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }] }
  const file = write(home, 'catalog.json', v2)
  const before = fs.readFileSync(file, 'utf8')
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => ({ getAll: () => [] }) })
  await maintainer.start()
  try {
    assert.equal(fs.readFileSync(file, 'utf8'), before)
    assert.equal(llm.calls.length, 0)
    assert.ok(maintainer.status().failures.some(failure => /published no tool a catalog could describe/u.test(failure.reason)))
    const v3 = doc()
    fs.writeFileSync(file, JSON.stringify(v3, null, 2) + '\n')
    const before3 = fs.readFileSync(file, 'utf8')
    const result = await maintainer.rebuildNow()
    assert.equal(result.status, 'failed')
    assert.match(result.message, /published no tool a catalog could describe/u)
    assert.equal(fs.readFileSync(file, 'utf8'), before3)
    assert.equal(llm.calls.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('reconcile is event-driven and the fallback check only runs locally', () => withTempDir('maint-event-driven', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const names = ['read_docs', 'mcp__srv__one']
  const llm = fakeLlm(text => {
    const batch = JSON.parse(text.split('\n').at(-1))
    return { entries: batch.map(tool => ({ index: tool.index, name: 'New tool', description: 'Added tool.' })), groups: [] }
  })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools(...names), localCheckMs: 25, retryDelays: [] })
  await maintainer.start()
  try {
    assert.equal(llm.calls.length, 0)
    names.push('new_tool')
    await new Promise(resolve => setTimeout(resolve, 70))
    assert.equal(llm.calls.length, 0)
    assert.equal(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8').includes('new_tool'), false)
    await maintainer.reconcile()
    assert.equal(llm.calls.length, 1)
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8')).tools.some(entry => entry.target === 'new_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('periodic rebuild reschedules after a disabled cycle and runs once enabled', () => withTempDir('maint-periodic-rebuild', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let enabled = false
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [], flat: ['read_docs'] })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { enabled, toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs'), rebuildMs: 25 })
  await maintainer.start()
  try {
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    enabled = true
    await waitFor(() => fs.existsSync(path.join(home, 'catalog.json')))
    assert.ok(llm.calls.length >= 1)
  } finally { await maintainer.dispose() }
}))

await test('a reconcile trigger that arrives while busy runs after the current operation', () => withTempDir('maint-busy-rerun', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let release
  const gate = new Promise(resolve => { release = resolve })
  const calls = []
  const llm = { listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) {
      const call = calls.length + 1
      calls.push(options)
      const batch = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
      return (async function* () {
        if (call === 1) await gate
        yield { type: 'block-end', block: { type: 'tool-call', name: checkName, arguments: JSON.stringify({ entries: batch.map(tool => ({ index: tool.index, name: tool.name, description: 'Auto.' })), groups: [] }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    } }
  const names = ['read_docs', 'new_tool']
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools(...names) })
  const running = maintainer.reconcile()
  try {
    await waitFor(() => calls.length === 1)
    names.push('later_tool')
    await maintainer.reconcile()
    release()
    await running
    await waitFor(() => JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8')).tools.some(entry => entry.target === 'later_tool'))
    assert.equal(calls.length, 2)
  } finally { await maintainer.dispose() }
}))

await test('a hanging model call times out and releases the maintainer', () => withTempDir('maint-timeout', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const hanging = { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }], stream() { return (async function* () { await new Promise(() => {}) })() } }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => hanging, tools: () => tools('read_docs'), timeoutMs: 30, retryDelays: [] })
  const started = Date.now()
  await maintainer.start()
  try {
    assert.ok(Date.now() - started < 2000)
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    assert.equal(maintainer.status().busy, undefined)
    assert.ok(maintainer.status().failures.some(failure => /timed out/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
    assert.ok(maintainer.status().records.some(record => record.type === 'failure' && /timed out/u.test(record.reason)), JSON.stringify(maintainer.status().records))
  } finally { await maintainer.dispose() }
  const slow = { listProviders: () => [{ id: 'p' }], listModels: () => new Promise(() => {}), stream() { throw new Error('unused') } }
  const lister = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => slow, tools: () => tools('read_docs'), timeoutMs: 30 })
  try {
    const view = await lister.models()
    assert.equal(view.status, 'unavailable')
    assert.match(view.note, /timed out/u)
  } finally { await lister.dispose() }
}))

await test('a flat host entry without a revision stamp is refreshed', () => withTempDir('maint-stale-missing-stamp', async home => {
  const file = write(home, 'catalog.json', doc({ opsToolRevisions: undefined }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([{ entries: [{ index: 0, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').name, 'Fresh docs')
    assert.equal(typeof saved.opsToolRevisions.read_docs, 'string')
    assert.equal(llm.calls.length, 1)
  } finally { await maintainer.dispose() }
}))

await test('a transient refresh failure retries and then updates the entry', () => withTempDir('maint-refresh-retry', async home => {
  const file = write(home, 'catalog.json', doc({ opsToolRevisions: { read_docs: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm([new Error('rate limited'), { entries: [{ index: 0, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one'), retryDelays: [10, 20] })
  await maintainer.start()
  try {
    await waitFor(() => llm.calls.length === 2 && JSON.parse(fs.readFileSync(file, 'utf8')).tools.find(entry => entry.target === 'read_docs').name === 'Fresh docs')
  } finally { await maintainer.dispose() }
}))

await test('a transient rebuild failure retries and then writes the catalog', () => withTempDir('maint-rebuild-retry', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let flatCalls = 0
  const llm = fakeLlm((text, call, options) => {
    if (!isFlatCall(options)) return { groups: [], flat: ['read_docs'] }
    flatCalls++
    return flatCalls === 1 ? new Error('rate limited') : cover(text)
  })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs'), retryDelays: [10, 20] })
  await maintainer.start()
  try {
    await waitFor(() => llm.calls.length === 3 && fs.existsSync(path.join(home, 'catalog.json')))
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8')).tools.some(entry => entry.target === 'read_docs'), true)
  } finally { await maintainer.dispose() }
}))

await test('a permanent failure is persisted as a history record and survives a reload', () => withTempDir('maint-failure-notice', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm([{ entries: [], groups: [] }, { entries: [], groups: [] }])
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  await maintainer.start()
  try {
    assert.ok(maintainer.status().records.some(record => record.type === 'failure' && record.key === 'extend'), JSON.stringify(maintainer.status().records))
  } finally { await maintainer.dispose() }
  const reloaded = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => fakeLlm([]), tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  try {
    assert.ok(reloaded.status().records.some(record => record.type === 'failure' && record.key === 'extend'))
  } finally { await reloaded.dispose() }
}))

await test('exclusive operator actions are refused while maintenance is busy and block new maintenance', () => withTempDir('maint-exclusive', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let release
  const gate = new Promise(resolve => { release = resolve })
  const llm = { calls: 0, listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) {
      this.calls++
      const batch = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
      return (async function* () {
        await gate
        yield { type: 'block-end', block: { type: 'tool-call', name: checkName, arguments: JSON.stringify({ entries: batch.map(tool => ({ index: tool.index, name: tool.name, description: 'Auto.' })), groups: [] }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    } }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  const running = maintainer.reconcile()
  try {
    await waitFor(() => llm.calls === 1)
    assert.equal((await maintainer.exclusive(async () => 'x')).ran, false)
    release()
    await running
    await waitFor(() => maintainer.status().busy === undefined)
    let releaseExclusive
    const exclusiveRun = maintainer.exclusive(async () => { await new Promise(resolve => { releaseExclusive = resolve }); return 'z' })
    assert.equal((await maintainer.rebuildNow()).status, 'busy')
    releaseExclusive()
    assert.deepEqual(await exclusiveRun, { ran: true, value: 'z' })
  } finally { await maintainer.dispose() }
}))

await test('a structural model output error enters repair instead of transient retry', () => withTempDir('maint-repair-structural', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const calls = []
  const llm = { listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) {
      calls.push(options)
      const batch = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
      return (async function* () {
        if (calls.length === 1) {
          yield { type: 'block-end', block: { type: 'tool-call', name: checkName, arguments: 'not json' } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'block-end', block: { type: 'tool-call', name: checkName, arguments: JSON.stringify({ entries: batch.map(tool => ({ index: tool.index, name: tool.name, description: 'Auto.' })), groups: [] }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    } }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), retryDelays: [] })
  await maintainer.start()
  try {
    assert.equal(calls.length, 2)
    assert.match(calls[1].messages[0].content[0].text, /not valid JSON/u)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'new_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('a refresh response with an unknown index is rejected and records the reason', () => withTempDir('maint-refresh-partial', async home => {
  const file = write(home, 'catalog.json', doc({ opsToolRevisions: { read_docs: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const bad = { entries: [{ index: 5, name: 'Ghost', description: 'Ghost description.' }], groups: [] }
  const llm = fakeLlm([bad, bad])
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').name, 'Read docs')
    assert.ok(maintainer.status().failures.some(failure => /entry index is not a supplied tool index/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
  } finally { await maintainer.dispose() }
}))

await test('a permanently rejected extend batch does not starve another pending source', () => withTempDir('maint-extend-starvation', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const aaa = Array.from({ length: 40 }, (_, index) => 'mcp__aaa__t' + String(index).padStart(2, '0'))
  const zz = Array.from({ length: 15 }, (_, index) => 'zz_tool' + String(index).padStart(2, '0'))
  const llm = fakeLlm((text, call) => call <= 2 ? { entries: [], groups: [] } : cover(text))
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', ...aaa, ...zz), retryDelays: [] })
  await maintainer.start()
  try {
    assert.equal(llm.calls.length, 3)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'zz_tool00'), true)
    assert.ok(maintainer.status().pending.includes('mcp__aaa__t00'))
    assert.ok(maintainer.status().records.some(record => record.type === 'failure' && /proposal contains no entries or groups/u.test(record.reason)), JSON.stringify(maintainer.status().records))
  } finally { await maintainer.dispose() }
}))

await test('models reads the host model catalog once and reports failures without fallback', () => withTempDir('maint-host-catalog', async home => {
  const services = { modelController: { catalog: async () => ({ groups: [{ id: 'p', name: 'Provider', models: [{ id: 'm', name: 'Model' }] }], failures: [] }) } }
  let listCalls = 0
  const llm = { listProviders() { listCalls++; return [{ id: 'p' }] }, async listModels() { listCalls++; return [{ id: 'm' }] }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => ({ getAll: () => [] }) })
  try {
    const view = await maintainer.models()
    assert.equal(view.status, 'completed')
    assert.deepEqual(view.models.map(item => item.provider + '/' + item.model), ['p/m'])
    assert.equal(listCalls, 0)
    services.modelController.catalog = async () => { throw new Error('catalog offline') }
    const failed = await maintainer.models()
    assert.equal(failed.status, 'unavailable')
    assert.match(failed.note, /catalog offline/u)
    assert.equal(listCalls, 0)
  } finally { await maintainer.dispose() }
}))

await test('a hanging host model catalog times out once without falling back', () => withTempDir('maint-host-catalog-timeout', async home => {
  let catalogCalls = 0, listCalls = 0
  const services = { modelController: { catalog: () => { catalogCalls++; return new Promise(() => {}) } } }
  const llm = { listProviders() { listCalls++; return [{ id: 'p' }] }, async listModels() { listCalls++; return [{ id: 'm' }] }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': {} }), llm: () => llm, timeoutMs: 30 })
  try {
    const started = Date.now()
    const view = await maintainer.models()
    assert.ok(Date.now() - started < 2000)
    assert.equal(view.status, 'unavailable')
    assert.match(view.note, /timed out/u)
    assert.equal(catalogCalls, 1)
    assert.equal(listCalls, 0)
  } finally { await maintainer.dispose() }
}))

await test('rememberRoute rejects a route the host catalog does not offer and saves none', () => withTempDir('maint-remember-catalog', async home => {
  const services = { modelController: { catalog: async () => ({ groups: [{ id: 'p', models: [{ id: 'm' }] }] }) } }
  let listCalls = 0
  const llm = { listProviders() { listCalls++; return [{ id: 'p' }] }, async listModels() { listCalls++; return [{ id: 'm' }] }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools('read_docs') })
  try {
    const rejected = await maintainer.rememberRoute({ provider: 'p', model: 'other' })
    assert.equal(rejected.status, 'unavailable')
    assert.match(rejected.note, /does not offer/u)
    assert.equal(fs.existsSync(path.join(home, 'dsh-ops', 'wizard.json')), false)
    assert.equal(listCalls, 0)
    const accepted = await maintainer.rememberRoute({ provider: 'p', model: 'm' })
    assert.equal(accepted.selected, 'p\0m')
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'wizard.json'), 'utf8')).model, 'm')
    assert.equal(listCalls, 0)
  } finally { await maintainer.dispose() }
}))

await test('a remembered route missing from the host catalog pauses without calling the model', () => withTempDir('maint-route-not-offered', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const services = { modelController: { catalog: async () => ({ groups: [{ id: 'p', models: [{ id: 'other' }] }] }) } }
  let calls = 0
  const llm = { listProviders: () => { calls++; return [{ id: 'p' }] }, async listModels() { calls++; return [{ id: 'm' }] }, stream() { calls++; throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  await maintainer.start()
  try {
    assert.equal(calls, 0)
    assert.match(maintainer.status().paused ?? '', /not offered by the host model catalog/u)
    assert.equal(maintainer.status().pending.includes('new_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('a successful enumeration whose tools are all ignored still allows rebuild to clean the layout', () => withTempDir('maint-rebuild-ignored-all', async home => {
  const file = write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json', ignoredHostTools: ['read_'] } }),
    llm: () => llm, tools: () => tools('read_docs') })
  try {
    const result = await maintainer.rebuildNow()
    assert.equal(result.status, 'written', JSON.stringify(result))
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(saved.tools.some(entry => entry.kind === 'host'), false)
    assert.equal(saved.groups.length, 0)
    assert.equal(llm.calls.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('a snapshot enumeration failure is recorded as a durable notice', () => withTempDir('maint-snapshot-notice', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const events = [], llm = fakeLlm([])
  const maintainer = new TestCatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => ({ getAll() { throw new Error('registry offline') } }) })
  await maintainer.start()
  try {
    assert.ok(maintainer.status().records.some(record => record.type === 'failure' && record.key === 'extend' && /registry could not list its tools: registry offline/u.test(record.reason)), JSON.stringify(maintainer.status().records))
  } finally { await maintainer.dispose() }
  const reloaded = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => fakeLlm([]), tools: () => tools('read_docs', 'mcp__srv__one') })
  try {
    assert.ok(reloaded.status().records.some(record => record.type === 'failure' && record.key === 'extend' && /registry offline/u.test(record.reason)))
  } finally { await reloaded.dispose() }
}))

await test('a host model catalog failure records a route notice', () => withTempDir('maint-route-notice', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const services = { modelController: { catalog: async () => { throw new Error('catalog offline') } } }
  const llm = { listProviders: () => { throw new Error('fallback') }, listModels: () => { throw new Error('fallback') }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  await maintainer.start()
  try {
    assert.match(maintainer.status().paused ?? '', /host model catalog is unavailable/u)
    assert.ok(maintainer.status().records.some(record => record.type === 'failure' && /host model catalog is unavailable: catalog offline/u.test(record.reason)), JSON.stringify(maintainer.status().records))
  } finally { await maintainer.dispose() }
}))

await test('the compatibility catalog keeps successful providers when another provider fails', () => withTempDir('maint-fallback-partial', async home => {
  const llm = { listProviders: () => [{ id: 'p1' }, { id: 'p2' }], async listModels(provider) { if (provider === 'p1') throw new Error('p1 offline'); return [{ id: 'm2', name: 'M2' }] }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => ({ getAll: () => [] }) })
  try {
    const view = await maintainer.models()
    assert.equal(view.status, 'completed')
    assert.deepEqual(view.models.map(option => option.provider + '/' + option.model), ['p2/m2'])
  } finally { await maintainer.dispose() }
}))

await test('when every fallback provider fails the catalog is unavailable, not route not offered', () => withTempDir('maint-fallback-all-failed', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = { listProviders: () => [{ id: 'p', name: 'P' }], async listModels() { throw new Error('p offline') }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  try {
    const view = await maintainer.models()
    assert.equal(view.status, 'unavailable')
    assert.match(view.note, /^p: p offline$/u)
    await maintainer.start()
    assert.match(maintainer.status().paused ?? '', /host model catalog is unavailable: p: p offline/u)
    assert.ok(maintainer.status().records.some(record => record.type === 'failure' && /host model catalog is unavailable: p: p offline/u.test(record.reason)), JSON.stringify(maintainer.status().records))
    assert.equal(maintainer.status().records.some(record => record.type === 'failure' && /not offered/u.test(record.reason)), false)
    const remembered = await maintainer.rememberRoute({ provider: 'p', model: 'm' })
    assert.equal(remembered.status, 'unavailable')
    assert.match(remembered.note, /host model catalog is unavailable: p: p offline/u)
    assert.doesNotMatch(remembered.note, /does not offer/u)
  } finally { await maintainer.dispose() }
}))

await test('disposing during a host catalog lookup does not persist a failure notice', () => withTempDir('maint-dispose-catalog-notice', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let called = false
  const services = { modelController: { catalog: () => { called = true; return new Promise(() => {}) } } }
  const llm = { listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool') })
  const running = maintainer.start()
  await waitFor(() => called)
  await maintainer.dispose()
  await running
  assert.equal(maintainer.status().records.some(record => record.type === 'failure' && /maintenance stopped/u.test(record.reason)), false, JSON.stringify(maintainer.status().records))
}))

await test('rebuild labels every tool flat first, then repairs one invalid layout decision', () => withTempDir('maint-two-stage-repair', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const layouts = []
  const llm = fakeLlm((text, call, options) => {
    if (isFlatCall(options)) {
      assert.equal(options.reasoningEffort, 'none')
      return cover(text)
    }
    assert.equal(options.reasoningEffort, 'low')
    layouts.push(text)
    if (layouts.length === 1) return { groups: [], flat: ['read_docs'] }
    assert.match(text, /Your previous answer was rejected/u)
    assert.match(text, /uncovered target: mcp__srv__one/u)
    return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] }
  })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'read_docs'), true)
    assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
    assert.equal(layouts.length, 2)
    assert.equal(llm.calls.length, 3)
  } finally { await maintainer.dispose() }
}))

await test('rememberRoute reports a route-memory write failure and keeps the failure', () => withTempDir('maint-remember-write-fails', async home => {
  fs.writeFileSync(path.join(home, 'dsh-ops'), 'not a directory')
  const services = { modelController: { catalog: async () => ({ groups: [{ id: 'p', models: [{ id: 'm' }] }] }) } }
  const llm = { listProviders() { throw new Error('unused') }, async listModels() { throw new Error('unused') }, stream() { throw new Error('unused') } }
  const maintainer = new TestCatalogMaintainer({ context: context([], services), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools('read_docs') })
  try {
    const reply = await maintainer.rememberRoute({ provider: 'p', model: 'm' })
    assert.equal(reply.status, 'unavailable', JSON.stringify(reply))
    assert.match(reply.note ?? '', /route could not be remembered/u)
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'route' && /route could not be remembered/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
    assert.equal(maintainer.status().route, undefined)
  } finally { await maintainer.dispose() }
}))

await test('manual rebuild reports failure when the host settings service is unavailable', () => withTempDir('maint-settings-unavailable', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [], flat: ['notes_tool'] })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': {} }), llm: () => llm, tools: () => tools('notes_tool') })
  try {
    const result = await maintainer.rebuildNow()
    assert.equal(result.status, 'failed', JSON.stringify(result))
    assert.match(result.message ?? '', /settings service is unavailable/u)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'ops-tools.user.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'notes_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('a saved catalog whose refresh fails records a warning instead of reporting a clean write', () => withTempDir('maint-refresh-warning', async home => {
  write(home, 'catalog.json', doc({ opsToolRevisions: { read_docs: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm([{ entries: [{ index: 0, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] }])
  let emitCalls = 0
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), emit: () => { emitCalls++; throw new Error('refresh broke') }, llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  await maintainer.start()
  try {
    assert.ok(emitCalls >= 1)
    const status = maintainer.status()
    assert.ok(status.failures.some(failure => failure.target === 'refresh' && /catalog saved but refresh failed: refresh broke/u.test(failure.reason)), JSON.stringify(status.failures))
    assert.ok(status.records.some(record => record.type === 'failure' && record.key === 'refresh' && /catalog saved but refresh failed: refresh broke/u.test(record.reason)), JSON.stringify(status.records))
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8')).tools[0].name, 'Fresh docs')
  } finally { await maintainer.dispose() }
}))

await test('a tool registry change during extend discards the stale model reply', () => withTempDir('maint-extend-revision', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let names = ['read_docs', 'mcp__srv__one', 'new_tool']
  const registry = { getAll: () => names.map(name => ({ name, description: name + ' live tool' })) }
  let calls = 0
  const llm = fakeLlm(text => {
    calls++
    names = [...names, 'late_tool']
    const batch = JSON.parse(text.split('\n').at(-1))
    return { entries: batch.map(tool => ({ index: tool.index, name: 'New tool', description: 'Added tool.' })) }
  })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => registry, retryDelays: [] })
  await maintainer.start()
  try {
    assert.equal(calls, 1)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'new_tool'), false)
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'extend' && /changed during the model call/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
    assert.equal(maintainer.status().pending.includes('new_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('a live tool change during refresh discards the stale model reply', () => withTempDir('maint-refresh-revision', async home => {
  write(home, 'catalog.json', doc({ opsToolRevisions: { read_docs: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let readDescription = 'read_docs live tool'
  const registry = { getAll: () => [{ name: 'read_docs', description: readDescription }, { name: 'mcp__srv__one', description: 'mcp__srv__one live tool' }] }
  let calls = 0
  const llm = fakeLlm(() => {
    calls++
    readDescription = 'changed while the model was answering'
    return { entries: [{ index: 0, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] }
  })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => registry, retryDelays: [] })
  await maintainer.start()
  try {
    assert.equal(calls, 1)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools[0].name, 'Read docs')
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'refresh' && /changed during the model call/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
  } finally { await maintainer.dispose() }
}))

await test('a tool appearing during rebuild layout discards the stale catalog', () => withTempDir('maint-rebuild-revision', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let names = ['read_docs', 'mcp__srv__one']
  const registry = { getAll: () => names.map(name => ({ name, description: name + ' live tool' })) }
  const llm = fakeLlm((text, call, options) => {
    if (isFlatCall(options)) return cover(text)
    names = [...names, 'late_tool']
    return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] }
  })
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => registry })
  await maintainer.start()
  try {
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'rebuild' && /changed during the model call/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
    assert.equal(maintainer.status().pending.includes('late_tool'), true)
  } finally { await maintainer.dispose() }
}))

await test('full rebuild verifies flat and group bindings; only failed results become failures', () => withTempDir('maint-bindings-full', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let names = ['read_docs', 'mcp__srv__one', 'mcp__srv__two']
  const registry = { getAll: () => names.map(name => ({ name, description: name + ' live tool' })) }
  const inspected = []
  let mode = 'mixed'
  const llm = fakeLlm((text, call, options) => {
    if (isFlatCall(options)) return cover(text)
    if (!options.tools?.length) return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] }
    const batch = JSON.parse(text.split('\n').at(-1))
    return { entries: batch.map(tool => ({ index: tool.index, name: 'New tool', description: 'Added tool.' })) }
  })
  const verifier = async (_ctx, items, report) => {
    inspected.push(items.map(item => item.executor).sort())
    if (mode === 'mixed') for (const item of items) { if (item.executor === 'read_docs') report.failed.push(item.executor); else if (item.executor === 'mcp__srv__one') report.unverified.push(item.executor); else report.missing.push(item.executor) }
    else for (const item of items) report.success.push(item.executor)
  }
  const maintainer = new TestCatalogMaintainer({ context: context([], { agentTeams: {}, subagents: {} }), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => registry, retryDelays: [], bindingVerifier: verifier })
  await maintainer.start()
  try {
    assert.deepEqual(inspected[0], ['mcp__srv__one', 'mcp__srv__two', 'read_docs'])
    let status = maintainer.status()
    const failed = status.failures.find(failure => failure.target === 'verify:read_docs')
    assert.ok(failed && /binding verification failed for read_docs$/u.test(failed.reason), JSON.stringify(status.failures))
    assert.equal(status.failures.some(failure => failure.target === 'verify:mcp__srv__one'), false, JSON.stringify(status.failures))
    assert.equal(status.failures.some(failure => failure.target === 'verify:mcp__srv__two'), false, JSON.stringify(status.failures))
    assert.ok(status.records.some(record => record.type === 'failure' && record.key === 'verify:read_docs' && /binding verification failed for read_docs/u.test(record.reason)), JSON.stringify(status.records))
    assert.equal(status.records.some(record => record.type === 'failure' && String(record.key).startsWith('verify:mcp__srv__')), false, JSON.stringify(status.records))
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'read_docs'), true)
    assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
    assert.equal(saved.tools.some(entry => String(entry.target).startsWith('team_task_')), false)
    const callsBefore = llm.calls.length
    mode = 'success'
    const retried = await maintainer.retryFailedNow()
    assert.equal(retried.failures.some(failure => failure.target?.startsWith('verify:')), false, JSON.stringify(retried.failures))
    assert.equal(inspected.length, 2)
    assert.deepEqual(inspected[1], ['read_docs'])
    assert.equal(llm.calls.length, callsBefore)
    names = [...names, 'new_tool']
    await maintainer.reconcile()
    assert.equal(inspected.length, 3)
    assert.deepEqual(inspected[2], ['new_tool'])
    status = maintainer.status()
    assert.equal(status.failures.some(failure => failure.target?.startsWith('verify:')), false, JSON.stringify(status.failures))
    assert.equal(status.pending.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('extend verifies only new flat entries and members of newly accepted groups', () => withTempDir('maint-bindings-extend-group', async home => {
  const names = ['read_docs', 'mcp__srv__one', 'new_outside', 'mcp__new__one', 'mcp__new__two']
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const inspected = []
  const llm = fakeLlm((text, call, options) => {
    const batch = JSON.parse(text.split('\n').at(-1))
    const outside = batch.find(tool => tool.name === 'new_outside')
    assert.ok(outside, JSON.stringify(batch))
    return { entries: [{ index: outside.index, name: 'New outside', description: 'Outside tool.' }], groups: [{ name: 'New family', description: 'New family tools.', prefixes: ['mcp__new__'] }] }
  })
  const verifier = async (_ctx, items, report) => { inspected.push(items.map(item => item.executor).sort()); for (const item of items) report.success.push(item.executor) }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm,
    tools: () => ({ getAll: () => names.map(name => ({ name, description: name + ' live tool' })) }), retryDelays: [], bindingVerifier: verifier })
  await maintainer.start()
  try {
    assert.equal(inspected.length, 1)
    assert.deepEqual(inspected[0], ['mcp__new__one', 'mcp__new__two', 'new_outside'])
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.some(entry => entry.target === 'new_outside'), true)
    assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__new__')), true)
    assert.equal(maintainer.status().pending.length, 0)
    assert.equal(llm.calls.length, 1)
  } finally { await maintainer.dispose() }
}))

await test('refresh verifies only the flat entries updated by that commit', () => withTempDir('maint-bindings-refresh', async home => {
  write(home, 'catalog.json', doc({ opsToolRevisions: { read_docs: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const inspected = []
  const llm = fakeLlm(text => {
    const batch = JSON.parse(text.split('\n').at(-1))
    assert.deepEqual(batch.map(tool => tool.name), ['Read docs'])
    return { entries: [{ index: 0, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] }
  })
  const verifier = async (_ctx, items, report) => { inspected.push(items.map(item => item.executor).sort()); for (const item of items) report.success.push(item.executor) }
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm,
    tools: () => ({ getAll: () => ['read_docs', 'mcp__srv__one'].map(name => ({ name, description: name + ' live tool' })) }), retryDelays: [], bindingVerifier: verifier })
  await maintainer.start()
  try {
    assert.equal(inspected.length, 1)
    assert.deepEqual(inspected[0], ['read_docs'])
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').description, 'Fresh description.')
    assert.equal(maintainer.status().stale.length, 0)
    assert.equal(llm.calls.length, 1)
  } finally { await maintainer.dispose() }
}))

report('catalog-maintainer')
