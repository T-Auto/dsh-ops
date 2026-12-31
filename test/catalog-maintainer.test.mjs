/** Manual layered catalog generator: explicit rebuild through flat labels, layout and planner. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { CatalogMaintainer } from '../lib/settings/catalog-maintainer.js'
import { flatCheckName } from '../lib/settings/catalog-model.js'
import { writeLastRoute } from '../lib/settings/catalog-route.js'
import { parseCatalog } from '../lib/ptc/tool-index.js'
import { candidate } from '../lib/settings/maintenance-batch.js'

const tools = (...names) => ({ getAll: () => names.map(name => ({ name, description: name + ' live tool' })) })
const context = (events = []) => ({ get: () => undefined, emit: (event, file) => events.push({ event, file }) })
const fakeLlm = responses => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); const text = options.messages[0].content[0].text
    const next = typeof responses === 'function' ? responses(text, this.calls.length, options) : responses.shift()
    const toolName = options.tools?.[0]?.name
    return (async function* () { if (next instanceof Error) throw next; if (next === undefined) throw new Error('no scripted response')
      if (!toolName) { yield { type: 'text-delta', text: typeof next === 'string' ? next : JSON.stringify(next) }; yield { type: 'finish', reason: { kind: 'stop' } } }
      else { yield { type: 'block-end', block: { type: 'tool-call', name: toolName, arguments: JSON.stringify(next) } }; yield { type: 'finish', reason: { kind: 'tool-calls' } } } })() } })
const batchOf = text => JSON.parse(text.split('\n').at(-1))
const cover = text => ({ entries: batchOf(text).map(tool => ({ index: tool.index, name: tool.name, description: 'description.' })) })
const isFlatCall = options => options.tools?.[0]?.name === flatCheckName
const readDocsStamp = candidate({ name: 'read_docs', description: 'read_docs live tool' }, { name: 'read_docs', description: 'read_docs live tool' }).fingerprint
const doc = (extra = {}) => ({ version: 3, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }], groups: [{ id: 'srv', name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], opsToolRevisions: { read_docs: readDocsStamp }, ...extra })
const write = (home, file, value) => { const abs = path.join(home, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, JSON.stringify(value, null, 2) + '\n'); return abs }
const maintainerFor = (home, llm, names, extra = {}) => new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools(...names), ...extra })

await test('manual rebuild writes layered v3, remembers the chosen route and emits catalog-saved', () => withTempDir('gen-first', async home => {
  const events = []
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text)
    : { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] })
  const maintainer = new CatalogMaintainer({ context: context(events), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one') })
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
  const parsed = parseCatalog(saved, 'test')
  assert.equal(parsed.entries.some(entry => entry.executor === 'read_docs'), true)
  assert.equal(parsed.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
  assert.equal(events.filter(event => event.event === 'dsh-ops/catalog-saved').length, 1)
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'wizard.json'), 'utf8')).model, 'm')
  assert.equal(llm.calls.length, 2)
  assert.equal(llm.calls[0].reasoningEffort, 'none')
  assert.equal(llm.calls[1].reasoningEffort, 'low')
}))

await test('a rebuild without a route is unavailable and spends nothing', () => withTempDir('gen-no-route', async home => {
  const llm = fakeLlm([])
  const maintainer = maintainerFor(home, llm, ['read_docs'])
  const result = await maintainer.rebuildNow()
  assert.equal(result.status, 'unavailable')
  assert.match(result.message, /no model route/u)
  assert.equal(llm.calls.length, 0)
  assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
}))

await test('a remembered route is used when no explicit route is passed', () => withTempDir('gen-remembered', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [], flat: ['read_docs'] })
  const maintainer = maintainerFor(home, llm, ['read_docs'])
  const result = await maintainer.rebuildNow()
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(llm.calls.length, 2)
}))

await test('multi-batch rebuild commits nothing if a later batch fails', () => withTempDir('gen-batch-fail', async home => {
  const names = Array.from({ length: 80 }, (_, i) => 'mcp__srv__t' + String(i).padStart(2, '0'))
  const llm = fakeLlm((text, call) => call === 1 ? cover(text) : new Error('second batch failed'))
  const maintainer = maintainerFor(home, llm, names)
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'failed')
  assert.match(result.message, /second batch failed/u)
  assert.equal(llm.calls.length, 2)
  assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
}))

await test('rebuild merges failed label rows across batches into one retry round containing only those rows', () => withTempDir('gen-merged-retry', async home => {
  const names = Array.from({ length: 80 }, (_, i) => 'mcp__srv__t' + String(i).padStart(2, '0'))
  let flatPasses = 0
  const llm = fakeLlm((text, call, options) => {
    if (!isFlatCall(options)) return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: [] }
    flatPasses++
    const batch = batchOf(text)
    if (batch.length > 2) return { entries: batch.map(tool => {
      if (tool.name === 'mcp__srv__t05') return { index: tool.index, name: 'two\nlines', description: 'Bad.' }
      if (tool.name === 'mcp__srv__t55') return { index: tool.index, name: 'T55', description: 'x'.repeat(97) }
      return { index: tool.index, name: 'N' + tool.index, description: 'Description.' }
    }) }
    return cover(text)
  })
  const maintainer = maintainerFor(home, llm, names)
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(flatPasses, 3)
  assert.equal(llm.calls.length, 4)
  assert.equal(isFlatCall(llm.calls[2]), true)
  assert.deepEqual(batchOf(llm.calls[2].messages[0].content[0].text).map(tool => tool.name).sort(), ['mcp__srv__t05', 'mcp__srv__t55'])
  assert.equal(isFlatCall(llm.calls[3]), false)
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
  assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
  assert.equal(parseCatalog(saved, 'test').groups.length, 1)
}))

await test('rebuild retry still failing keeps an old entry unchanged and commits the valid rest', () => withTempDir('gen-partial', async home => {
  write(home, 'catalog.json', doc())
  let flatPasses = 0
  const llm = fakeLlm((text, call, options) => {
    if (!isFlatCall(options)) return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] }
    flatPasses++
    const batch = batchOf(text)
    if (flatPasses === 1) {
      assert.deepEqual(batch.map(tool => tool.name).sort(), ['mcp__srv__one', 'new_tool', 'read_docs'])
      return { entries: batch.map(tool => ({ index: tool.index,
        name: tool.name === 'read_docs' ? 'two\nlines' : 'Label ' + tool.name,
        description: tool.name === 'new_tool' ? 'x'.repeat(97) : 'description.' })) }
    }
    assert.deepEqual(batch.map(tool => tool.name).sort(), ['new_tool', 'read_docs'])
    return { entries: batch.map(tool => ({ index: tool.index,
      name: tool.name === 'read_docs' ? 'two\nlines' : tool.name,
      description: tool.name === 'new_tool' ? 'x'.repeat(97) : 'description.' })) }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one', 'new_tool'])
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(flatPasses, 2)
  assert.equal(llm.calls.filter(isFlatCall).length, 2)
  assert.equal(llm.calls.filter(call => !isFlatCall(call)).length, 1)
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
  const old = saved.tools.find(entry => entry.target === 'read_docs')
  assert.equal(old.id, 'docs')
  assert.equal(old.name, 'Read docs')
  assert.equal(old.description, 'Reads docs.')
  assert.equal(saved.opsToolRevisions.read_docs, readDocsStamp)
  assert.equal(saved.tools.some(entry => entry.target === 'new_tool'), false)
  assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
}))

await test('rebuild with candidates but no valid label at all keeps the old catalog and makes no layout call', () => withTempDir('gen-no-labels', async home => {
  let flatPasses = 0
  const llm = fakeLlm((text, call, options) => {
    assert.equal(isFlatCall(options), true)
    flatPasses++
    const batch = batchOf(text)
    return { entries: batch.map(tool => ({ index: tool.index, name: 'two\nlines', description: 'Bad.' })) }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs'])
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'failed')
  assert.match(result.message, /No valid catalog labels were produced/u)
  assert.equal(flatPasses, 2)
  assert.equal(llm.calls.length, 2)
  assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
}))

await test('an unavailable host tool registry fails the rebuild without writing or calling the model', () => withTempDir('gen-registry-unavailable', async home => {
  const registries = [
    [undefined, 'unavailable', /registry is unavailable/u],
    [{}, 'unavailable', /cannot list tools/u],
    [{ getAll() { throw new Error('offline') } }, 'failed', /could not list its tools: offline/u],
  ]
  for (const [registry, status, pattern] of registries) {
    const llm = fakeLlm([])
    const maintainer = new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
      llm: () => llm, tools: () => registry })
    const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
    assert.equal(result.status, status)
    assert.match(result.message, pattern)
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    assert.equal(llm.calls.length, 0)
  }
}))

await test('an empty enumeration never replaces an existing host catalog', () => withTempDir('gen-empty-registry', async home => {
  const v2 = { version: 2, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }] }
  const file = write(home, 'catalog.json', v2)
  const before = fs.readFileSync(file, 'utf8')
  const llm = fakeLlm([])
  const maintainer = new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => ({ getAll: () => [] }) })
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'failed')
  assert.match(result.message, /published no tool a catalog could describe/u)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  assert.equal(llm.calls.length, 0)
  fs.writeFileSync(file, JSON.stringify(doc(), null, 2) + '\n')
  const before3 = fs.readFileSync(file, 'utf8')
  const second = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(second.status, 'failed')
  assert.equal(fs.readFileSync(file, 'utf8'), before3)
}))

await test('a hanging model call times out without writing', () => withTempDir('gen-timeout', async home => {
  const hanging = { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }], stream() { return (async function* () { await new Promise(() => {}) })() } }
  const maintainer = new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => hanging, tools: () => tools('read_docs'), timeoutMs: 30 })
  const started = Date.now()
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.ok(Date.now() - started < 2000)
  assert.equal(result.status, 'failed')
  assert.match(result.message, /timed out after 30ms/u)
  assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
}))

await test('rebuild labels every tool flat first, then repairs one invalid layout decision', () => withTempDir('gen-layout-repair', async home => {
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
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one'])
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
  assert.equal(saved.tools.some(entry => entry.target === 'read_docs'), true)
  assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
  assert.equal(layouts.length, 2)
  assert.equal(llm.calls.length, 3)
}))

await test('a tool appearing during rebuild layout discards the stale catalog', () => withTempDir('gen-revision', async home => {
  let names = ['read_docs', 'mcp__srv__one']
  const registry = { getAll: () => names.map(name => ({ name, description: name + ' live tool' })) }
  const llm = fakeLlm((text, call, options) => {
    if (isFlatCall(options)) return cover(text)
    names = [...names, 'late_tool']
    return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] }
  })
  const maintainer = new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => registry })
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'failed')
  assert.match(result.message, /changed during the model call/u)
  assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
}))

await test('manual rebuild reports failure when the host settings service is unavailable', () => withTempDir('gen-settings-unavailable', async home => {
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [], flat: ['notes_tool'] })
  const maintainer = new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': {} }), llm: () => llm, tools: () => tools('notes_tool') })
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message ?? '', /settings service is unavailable/u)
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'ops-tools.user.json'), 'utf8'))
  assert.equal(saved.tools.some(entry => entry.target === 'notes_tool'), true)
}))

await test('a failed rebuild reports the refused reason rather than a preserved-entry note', () => withTempDir('gen-refused-reason', async home => {
  const previousDoc = { version: 3,
    tools: [
      { id: 'keep', name: 'Old tool', description: 'Old description.', kind: 'host', target: 'old_tool' },
      { id: 'native', name: 'Native', description: 'Existing executor.', executor: 'glob' },
    ],
    groups: [],
    marker: 'x'.repeat(250 * 1024),
  }
  write(home, 'catalog.json', previousDoc)
  const names = ['old_tool', ...Array.from({ length: 60 }, (_, index) => 'new_tool_' + index)]
  const llm = fakeLlm((text, call, options) => {
    if (isFlatCall(options)) {
      const batch = batchOf(text)
      return { entries: batch.map(tool => tool.name === 'old_tool'
        ? { index: tool.index, name: 'bad\nname', description: 'bad' }
        : { index: tool.index, name: 'New ' + tool.index, description: 'New tool description.' }) }
    }
    return { groups: [], flat: names }
  })
  const result = await maintainerFor(home, llm, names).rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'failed', JSON.stringify(result))
  assert.match(result.message, /256 KiB/u)
}))

report('catalog-maintainer')
