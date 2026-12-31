/** Exercise catalog capacity through the same inventory and submit paths as the UI. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { WizardActions } from '../lib/settings/wizard-actions.js'
import { parseToolIndex } from '../lib/ptc/tool-index.js'

const route = { provider: 'local', model: 'fake' }
const make = (count, fn) => Array.from({ length: count }, (_, i) => fn(i))
const rea = i => 'mcp__rea__tool_' + String(i).padStart(3, '0')
const catalog = count => make(count, i => ({
  id: 'alias_' + i, kind: 'host', target: 'old_' + i, name: 'Custom ' + i, description: 'Original',
}))

function setup(home, tools, names, stamps = {}, row = {}) {
  const file = path.join(home, 'tools.json')
  if (tools.length) fs.writeFileSync(file, JSON.stringify({ version: 2, tools, opsToolRevisions: stamps }))
  const calls = []
  const llm = {
    listProviders: () => [{ id: route.provider }], listModels: async () => [{ id: route.model }],
    stream(options) {
      const items = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
      calls.push(items.map(item => item.name))
      const entries = items.slice(0, llm.accept).map(({ index }) => ({ index, name: 'Label', description: 'Updated' }))
      const block = { type: 'tool-call', name: options.tools[0].name, arguments: JSON.stringify({ entries }) }
      return [{ type: 'block-end', block }, { type: 'finish', reason: { kind: 'tool-calls' } }]
    },
  }
  const wizard = new WizardActions({
    context: { get: () => undefined }, env: { DSH_HOME: home }, llm: () => llm,
    config: () => ({ 'ops-ptc': { toolIndexFile: 'tools.json', ...row } }),
    tools: () => ({ getAll: () => names.map(name => ({ name, description: 'Tool' })) }),
  })
  const preview = () => wizard.maintenanceTarget()
  const send = retry => wizard.maintain({ route, draft: 'Organize', revision: preview().revision, retry }, new AbortController().signal)
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8')).tools
  return { preview, send, calls, read, llm }
}

await test('oversized MCP source advances on explicit sends and stops at the catalog limit', () => withTempDir('capacity', async home => {
  const original = catalog(47), names = make(274, rea)
  const { preview, send, calls, read } = setup(home, original, [...names].reverse())
  let added = 0
  for (const size of [50, 50, 50, 50, 9]) {
    const target = preview()
    assert.equal(target.batchSize, size)
    assert.deepEqual(target.sources, [{ source: 'rea', inferred: false, count: size }])
    assert.deepEqual(target.capacity, { used: 47 + added, limit: 256, available: 209 - added, overflow: 65 })
    const answer = await send()
    assert.equal(answer.saved, true, answer.problem)
    added += size
    assert.equal(answer.remaining, 274 - added)
    assert.deepEqual(calls.flat(), names.slice(0, added))
    assert.deepEqual(read().slice(0, 47), original)
  }
  assert.equal(read().length, 256)
  assert.deepEqual(read().slice(47).map(item => item.target), names.slice(0, 209))
  assert.equal(preview().batchSize, 0)
  assert.equal(preview().pending.length, 65)
  const files = fs.readdirSync(home)
  await assert.rejects(send(), /catalog is full/i)
  assert.equal(calls.length, 5)
  assert.deepEqual(fs.readdirSync(home), files)
  assert.throws(() => parseToolIndex({ version: 2, tools: catalog(257) }, 'oversize'), /256-entry/)
}))

await test('a full catalog still admits updates behind a larger new source', () => withTempDir('updates', async home => {
  const rows = catalog(256)
  const { preview, send, calls, read } = setup(home, rows, [...make(274, rea), 'old_1'], { old_1: 'changed' })
  const answer = await send()
  assert.deepEqual(calls, [['old_1']])
  assert.equal(answer.remaining, 274)
  assert.equal(preview().batchSize, 0)
  assert.deepEqual(read(), rows.map((row, i) => i === 1 ? { ...row, description: 'Updated' } : row))
}))

await test('only additions consume slots even with aliases and a later update in the same source', () => withTempDir('mixed', async home => {
  const rows = catalog(255)
  rows[1].target = rows[0].target
  rows[2].target = rea(9)
  const { preview, send, calls, read } = setup(home, rows, [rea(0), rea(1), rea(9)], { [rea(9)]: 'changed' })
  assert.deepEqual(preview().capacity, { used: 255, limit: 256, available: 1, overflow: 1 })
  assert.equal(preview().batchSize, 2)
  assert.equal((await send()).remaining, 1)
  assert.deepEqual(calls, [[rea(0), rea(9)]])
  assert.deepEqual(read().slice(0, 2), rows.slice(0, 2))
  assert.deepEqual(read()[2], { ...rows[2], description: 'Updated' })
  assert.equal(read().length, 256)
}))

await test('configured capacity admits the existing catalog plus the overflow that did not fit at 256', () => withTempDir('configured-capacity', async home => {
  const original = catalog(256), names = [rea(0), rea(1), rea(2)]
  const defaults = setup(home, original, names)
  assert.deepEqual(defaults.preview().capacity, { used: 256, limit: 256, available: 0, overflow: 3 })
  assert.equal(defaults.preview().batchSize, 0)
  const { preview, send, calls, read } = setup(home, original, names, {}, { maxCatalogEntries: 512, maxCatalogBytes: 1024 * 1024 })
  assert.deepEqual(preview().capacity, { used: 256, limit: 512, available: 256, overflow: 0 })
  assert.equal(preview().batchSize, 3)
  const answer = await send()
  assert.equal(answer.saved, true, answer.problem)
  assert.equal(answer.remaining, 0)
  assert.deepEqual(calls, [names])
  assert.equal(read().length, 259)
  assert.deepEqual(read().slice(0, 256), original)
  assert.deepEqual(read().slice(256).map(item => item.target), names)
  assert.deepEqual(preview().capacity, { used: 259, limit: 512, available: 253, overflow: 0 })
}))

await test('configured capacity also lets the pin organizer read and save more than 256 host targets', () => withTempDir('configured-pins', async home => {
  const rows = catalog(300)
  fs.writeFileSync(path.join(home, 'tools.json'), JSON.stringify({ version: 2, tools: rows }))
  const written = []
  const wizard = new WizardActions({
    context: { get: () => undefined }, env: { DSH_HOME: home },
    config: () => ({ 'ops-ptc': { toolIndexFile: 'tools.json', maxCatalogEntries: 512, maxCatalogBytes: 1024 * 1024 } }),
    settings: () => ({ async update(namespace, value) { written.push({ namespace, value }) } }),
  })
  const view = wizard.pins()
  assert.equal(view.entries.length, 300)
  const pinned = view.entries.map(entry => entry.target)
  const saved = await wizard.setPins({ revision: view.revision, pinned })
  assert.equal(saved.pinned.length, 300)
  assert.deepEqual(written, [{ namespace: 'dsh-ops', value: { 'ops-ptc': { pinnedHostTools: [...pinned].sort() } } }])
}))

await test('partial proposals and failed-only retries leave unsaved tools pending', () => withTempDir('partial', async home => {
  const { preview, send, llm, calls } = setup(home, [], make(274, rea))
  llm.accept = 1
  const partial = await send()
  assert.equal(partial.remaining, 273)
  assert.deepEqual(partial.failed, calls[0].slice(1))
  llm.accept = 0
  const rejected = await send(partial.failed)
  assert.equal(rejected.saved, false)
  assert.equal(rejected.remaining, 273)
  llm.accept = 49
  const retry = await send(rejected.failed)
  assert.deepEqual(calls[2], calls[0].slice(1))
  assert.equal(retry.remaining, 224)
  assert.equal(preview().pending.length, 224)
}))

report('settings-wizard-capacity')
