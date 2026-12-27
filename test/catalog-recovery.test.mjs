/** Row-tolerant catalog recovery: valid rows survive, only failed targets are retried once, old entries keep old values. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { CatalogMaintainer } from '../lib/settings/catalog-maintainer.js'
import { flatCheckName } from '../lib/settings/catalog-model.js'
import { writeLastRoute } from '../lib/settings/catalog-route.js'
import { writeAutoMaintenance } from '../lib/settings/catalog-policy.js'
import { parseCatalog } from '../lib/ptc/tool-index.js'
import { candidate } from '../lib/settings/maintenance-batch.js'

const tools = (...names) => ({ getAll: () => names.map(name => ({ name, description: name + ' live tool' })) })
const context = (events = []) => ({ get: () => undefined, emit: (event, file) => events.push({ event, file }), on: () => () => {} })
const fakeLlm = responses => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); const text = options.messages[0].content[0].text
    const next = typeof responses === 'function' ? responses(text, this.calls.length, options) : responses.shift()
    const toolName = options.tools?.[0]?.name
    return (async function* () { if (next instanceof Error) throw next; if (next === undefined) throw new Error('no scripted response')
      if (!toolName) { yield { type: 'text-delta', text: typeof next === 'string' ? next : JSON.stringify(next) }; yield { type: 'finish', reason: { kind: 'stop' } } }
      else { yield { type: 'block-end', block: { type: 'tool-call', name: toolName, arguments: JSON.stringify(next) } }; yield { type: 'finish', reason: { kind: 'tool-calls' } } } })() } })
const cover = (text) => { const batch = batchOf(text); return { entries: batch.map(tool => ({ index: tool.index, name: tool.name, description: 'description.' })) } }
const batchOf = text => JSON.parse(text.split('\n').at(-1))
const isFlatCall = options => options.tools?.[0]?.name === flatCheckName
const readDocsStamp = candidate({ name: 'read_docs', description: 'read_docs live tool' }, { name: 'read_docs', description: 'read_docs live tool' }).fingerprint
const doc = (extra = {}) => ({ version: 3, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }], groups: [{ id: 'srv', name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], opsToolRevisions: { read_docs: readDocsStamp }, ...extra })
const write = (home, file, value) => { const abs = path.join(home, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, JSON.stringify(value, null, 2) + '\n'); return abs }
const savedIn = home => JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8'))
const passVerifier = async (_ctx, items, report) => { for (const item of items) report.success.push(item.executor) }
const maintainerFor = (home, llm, names, extra = {}) => { writeAutoMaintenance(home, true); return new CatalogMaintainer({ context: context(), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
  llm: () => llm, tools: () => tools(...names), retryDelays: [], bindingVerifier: passVerifier, ...extra }) }

await test('extend keeps a valid row, retries only the failed tool once, and commits both', () => withTempDir('rec-extend-retry', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call) => {
    const batch = batchOf(text)
    if (call === 1) return { entries: [{ index: 0, name: 'New A', description: 'New A.' }, { index: 1, name: 'two\nlines', description: 'Bad.' }], groups: [] }
    assert.deepEqual(batch.map(tool => tool.name), ['new_b'])
    assert.deepEqual(batch.map(tool => tool.index), [0])
    return { entries: [{ index: 0, name: 'New B', description: 'New B.' }], groups: [] }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one', 'new_a', 'new_b'])
  await maintainer.start()
  try {
    const saved = savedIn(home)
    assert.equal(saved.tools.some(entry => entry.target === 'new_a' && entry.name === 'New A'), true)
    assert.equal(saved.tools.some(entry => entry.target === 'new_b' && entry.name === 'New B'), true)
    assert.equal(llm.calls.length, 2)
    assert.equal(maintainer.status().pending.length, 0)
    assert.equal(maintainer.status().failures.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('extend retry still failing keeps the valid row, leaves the bad tool pending and records it', () => withTempDir('rec-extend-still-bad', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call) => {
    const batch = batchOf(text)
    if (call === 1) return { entries: [{ index: 0, name: 'New A', description: 'New A.' }, { index: 1, name: 'New B', description: 'x'.repeat(97) }], groups: [] }
    assert.deepEqual(batch.map(tool => tool.name), ['new_b'])
    return { entries: [{ index: 0, name: 'two\nlines', description: 'Bad.' }], groups: [] }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one', 'new_a', 'new_b'])
  await maintainer.start()
  try {
    const saved = savedIn(home)
    assert.equal(saved.tools.some(entry => entry.target === 'new_a' && entry.name === 'New A'), true)
    assert.equal(saved.tools.some(entry => entry.target === 'new_b'), false)
    assert.equal(llm.calls.length, 2)
    assert.deepEqual(maintainer.status().pending, ['new_b'])
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'new_b' && /entry name/u.test(failure.reason)), JSON.stringify(maintainer.status().failures))
  } finally { await maintainer.dispose() }
}))

await test('extend accepts a valid group, refuses an invalid group alone, and retries its uncovered tools', () => withTempDir('rec-extend-group', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call) => {
    const batch = batchOf(text)
    if (call === 1) return { entries: [], groups: [{ name: 'AAA tools', description: 'AAA tools.', prefixes: ['mcp__aaa__'] },
      { name: 'Bad\nGroup', description: 'Bad group.', prefixes: ['zz_'] }] }
    assert.deepEqual(batch.map(tool => tool.name), ['zz_one'])
    return { entries: [{ index: 0, name: 'ZZ tool', description: 'ZZ tool.' }], groups: [] }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one', 'mcp__aaa__one', 'mcp__aaa__two', 'zz_one'])
  await maintainer.start()
  try {
    const saved = savedIn(home)
    assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__aaa__')), true)
    assert.equal(saved.tools.some(entry => entry.target === 'zz_one'), true)
    assert.equal(llm.calls.length, 2)
    assert.equal(maintainer.status().pending.length, 0)
    assert.equal(maintainer.status().failures.length, 0)
  } finally { await maintainer.dispose() }
}))

const staleDoc = (stamps = { read_docs: 'old-docs', notes_tool: 'old-notes' }) => doc({ tools: [
  { id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' },
  { id: 'notes', name: 'Notes', description: 'Old notes.', kind: 'host', target: 'notes_tool' },
], opsToolRevisions: stamps })

await test('refresh keeps a valid update, retries only the still-stale target once, and commits both', () => withTempDir('rec-refresh-retry', async home => {
  write(home, 'catalog.json', staleDoc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call) => {
    const batch = batchOf(text)
    if (call === 1) return { entries: batch.map(tool => tool.name === 'Read docs'
      ? { index: tool.index, name: 'Fresh docs', description: 'Fresh docs.' }
      : { index: tool.index, name: 'Notes fresh', description: 'x'.repeat(97) }), groups: [] }
    assert.deepEqual(batch.map(tool => tool.name), ['Notes'])
    assert.deepEqual(batch.map(tool => tool.index), [0])
    return { entries: [{ index: 0, name: 'Notes fresh', description: 'Fresh notes.' }], groups: [] }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'notes_tool', 'mcp__srv__one'])
  await maintainer.start()
  try {
    const saved = savedIn(home)
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').name, 'Fresh docs')
    assert.equal(saved.tools.find(entry => entry.target === 'notes_tool').name, 'Notes fresh')
    assert.equal(saved.tools.find(entry => entry.target === 'notes_tool').description, 'Fresh notes.')
    assert.equal(llm.calls.length, 2)
    assert.equal(maintainer.status().stale.length, 0)
    assert.equal(maintainer.status().failures.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('refresh retry still failing commits the valid update and keeps the old failed entry', () => withTempDir('rec-refresh-still-bad', async home => {
  write(home, 'catalog.json', staleDoc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call) => {
    const batch = batchOf(text)
    if (call === 1) return { entries: batch.map(tool => tool.name === 'Read docs'
      ? { index: tool.index, name: 'Fresh docs', description: 'Fresh docs.' }
      : { index: tool.index, name: 'Notes fresh', description: 'x'.repeat(97) }), groups: [] }
    assert.deepEqual(batch.map(tool => tool.name), ['Notes'])
    return { entries: [{ index: batch[0].index, name: 'two\nlines', description: 'Bad.' }], groups: [] }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'notes_tool', 'mcp__srv__one'])
  await maintainer.start()
  try {
    const saved = savedIn(home)
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').name, 'Fresh docs')
    const notes = saved.tools.find(entry => entry.target === 'notes_tool')
    assert.equal(notes.id, 'notes')
    assert.equal(notes.name, 'Notes')
    assert.equal(notes.description, 'Old notes.')
    assert.equal(saved.opsToolRevisions.notes_tool, 'old-notes')
    assert.equal(llm.calls.length, 2, 'the still-stale target is not retried again in later loop rounds')
    assert.deepEqual(maintainer.status().stale, ['notes_tool'])
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'notes_tool' && /entry name/u.test(failure.reason)))
  } finally { await maintainer.dispose() }
}))

await test('rebuild merges failed label rows across batches into one retry round containing only those rows', () => withTempDir('rec-rebuild-merged', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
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
  await maintainer.start()
  try {
    assert.equal(flatPasses, 3)
    assert.equal(llm.calls.length, 4)
    assert.equal(isFlatCall(llm.calls[2]), true)
    assert.deepEqual(batchOf(llm.calls[2].messages[0].content[0].text).map(tool => tool.name).sort(), ['mcp__srv__t05', 'mcp__srv__t55'])
    assert.equal(isFlatCall(llm.calls[3]), false)
    const saved = savedIn(home)
    assert.equal(saved.groups.some(group => group.prefixes.includes('mcp__srv__')), true)
    assert.equal(parseCatalog(saved, 'test').groups.length, 1)
    assert.equal(maintainer.status().pending.length, 0)
    assert.equal(maintainer.status().failures.length, 0)
  } finally { await maintainer.dispose() }
}))

await test('rebuild retry still failing keeps an old entry unchanged, leaves a new tool pending, and commits the valid rest', () => withTempDir('rec-rebuild-partial', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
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
  try {
    const result = await maintainer.rebuildNow()
    assert.equal(result.status, 'written', JSON.stringify(result))
    const status = maintainer.status()
    assert.deepEqual(status.records.filter(record => record.type === 'failure').map(record => record.key).sort(), ['new_tool', 'read_docs'])
    assert.equal(status.failures.some(failure => failure.target === 'old_tool'), false)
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
    assert.deepEqual(maintainer.status().pending, ['new_tool'])
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'new_tool'))
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'read_docs'))
  } finally { await maintainer.dispose() }
}))

await test('rebuild removes an old entry whose tool disappeared, without preserving it or reporting it pending', () => withTempDir('rec-rebuild-gone', async home => {
  write(home, 'catalog.json', doc({ tools: [{ id: 'gone', name: 'Gone tool', description: 'Old gone.', kind: 'host', target: 'old_tool' }], opsToolRevisions: { old_tool: 'old-stamp' } }))
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm((text, call, options) => isFlatCall(options) ? cover(text) : { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one'])
  try {
    const result = await maintainer.rebuildNow()
    assert.equal(result.status, 'written', JSON.stringify(result))
    assert.equal(result.message, undefined)
    assert.equal(maintainer.status().records.some(record => record.type === 'failure'), false)
    const saved = savedIn(home)
    assert.equal(saved.tools.some(entry => entry.target === 'old_tool'), false)
    assert.equal(saved.opsToolRevisions.old_tool, undefined)
    assert.equal(maintainer.status().pending.includes('old_tool'), false)
    assert.equal(maintainer.status().failures.some(failure => failure.target === 'old_tool'), false)
    assert.equal(llm.calls.length, 2)
  } finally { await maintainer.dispose() }
}))

await test('rebuild with candidates but no valid label at all keeps the old catalog and makes no layout call', () => withTempDir('rec-rebuild-none', async home => {
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let flatPasses = 0
  const llm = fakeLlm((text, call, options) => {
    assert.equal(isFlatCall(options), true)
    flatPasses++
    const batch = batchOf(text)
    return { entries: batch.map(tool => ({ index: tool.index, name: 'two\nlines', description: 'Bad.' })) }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs'])
  try {
    const result = await maintainer.rebuildNow()
    assert.equal(result.status, 'failed')
    assert.match(result.message, /No valid catalog labels were produced/u)
    assert.equal(flatPasses, 2)
    assert.equal(llm.calls.length, 2)
    assert.equal(fs.existsSync(path.join(home, 'catalog.json')), false)
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'rebuild' && /No valid catalog labels/u.test(failure.reason)))
  } finally { await maintainer.dispose() }
}))

await test('manual retry resends failed pending tools and force-refreshes a preserved failed old entry', () => withTempDir('rec-manual-retry', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let flatPasses = 0, retrying = false
  const llm = fakeLlm((text, call, options) => {
    if (!retrying && !isFlatCall(options)) return { groups: [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], flat: ['read_docs'] }
    const batch = batchOf(text)
    if (retrying) {
      if (text.includes('Supplied stale flat entries')) {
        assert.match(text, /"name":"Read docs"/u)
        return { entries: batch.map(item => ({ index: item.index, name: 'Retried docs', description: 'Retried docs description.' })), groups: [] }
      }
      assert.match(text, /Supplied new tools/u)
      assert.deepEqual(batch.map(item => item.name), ['new_tool'])
      return { entries: batch.map(item => ({ index: item.index, name: 'Retried tool', description: 'Retried tool description.' })), groups: [] }
    }
    flatPasses++
    return { entries: batch.map(tool => ({ index: tool.index, name: tool.name === 'read_docs' ? 'two\nlines' : tool.name,
      description: tool.name === 'new_tool' ? 'x'.repeat(97) : 'description.' })) }
  })
  const maintainer = maintainerFor(home, llm, ['read_docs', 'mcp__srv__one', 'new_tool'])
  try {
    const rebuilt = await maintainer.rebuildNow()
    assert.equal(rebuilt.status, 'written', JSON.stringify(rebuilt))
    assert.equal(flatPasses, 2)
    assert.deepEqual(maintainer.status().pending, ['new_tool'])
    assert.deepEqual(maintainer.status().stale, [])
    assert.ok(maintainer.status().failures.some(failure => failure.target === 'read_docs'))
    retrying = true
    const before = llm.calls.length
    const retried = await maintainer.retryFailedNow()
    assert.equal(llm.calls.length, before + 2)
    assert.deepEqual(retried.pending, [])
    assert.deepEqual(retried.stale, [])
    assert.deepEqual(retried.failures, [])
    const saved = savedIn(home)
    assert.equal(saved.tools.find(entry => entry.target === 'new_tool').name, 'Retried tool')
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').name, 'Retried docs')
    assert.equal(saved.tools.find(entry => entry.target === 'read_docs').description, 'Retried docs description.')
  } finally { await maintainer.dispose() }
}))

report('catalog-recovery')