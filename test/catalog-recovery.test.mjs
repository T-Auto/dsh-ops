/** Row-tolerant catalog generation: valid labels survive, only failed targets are retried once, old entries keep old values. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { CatalogMaintainer } from '../lib/settings/catalog-maintainer.js'
import { flatCheckName } from '../lib/settings/catalog-model.js'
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
const savedIn = home => JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
const maintainerFor = (home, llm, names) => new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }), llm: () => llm, tools: () => tools(...names) })

await test('rebuild merges failed label rows across batches into one retry round containing only those rows', () => withTempDir('rec-rebuild-merged', async home => {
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
  const saved = savedIn(home)
  assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
  assert.equal(parseCatalog(saved, 'test').groups.length, 1)
}))

await test('rebuild retry still failing keeps an old entry unchanged, leaves a new tool out, and commits the valid rest', () => withTempDir('rec-rebuild-partial', async home => {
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
  const saved = savedIn(home)
  const old = saved.tools.find(entry => entry.target === 'read_docs')
  assert.equal(old.id, 'docs')
  assert.equal(old.name, 'Read docs')
  assert.equal(old.description, 'Reads docs.')
  assert.equal(saved.opsToolRevisions.read_docs, readDocsStamp)
  assert.equal(saved.tools.some(entry => entry.target === 'new_tool'), false)
  assert.equal(saved.opsToolRevisions.new_tool, undefined)
  assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
}))

await test('rebuild removes an old entry whose tool disappeared', () => withTempDir('rec-rebuild-gone', async home => {
  write(home, 'catalog.json', doc({ tools: [{ id: 'gone', name: 'Gone tool', description: 'Old gone.', kind: 'host', target: 'old_tool' }], opsToolRevisions: { old_tool: 'old-stamp' } }))
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one'])
  const result = await maintainer.rebuildNow({ provider: 'p', model: 'm' })
  assert.equal(result.status, 'written', JSON.stringify(result))
  assert.equal(result.message, undefined)
  const saved = savedIn(home)
  assert.equal(saved.tools.some(entry => entry.target === 'old_tool'), false)
  assert.equal(saved.opsToolRevisions.old_tool, undefined)
  assert.equal(llm.calls.length, 2)
}))

await test('rebuild with candidates but no valid label at all keeps the old catalog and makes no layout call', () => withTempDir('rec-rebuild-none', async home => {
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

report('catalog-recovery')
