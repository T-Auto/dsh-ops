/** Auto-maintenance policy: opt-in switch, local-only enable, abort/retry budgets and background silence. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir, waitFor } from './lib/harness.mjs'
import { CatalogMaintainer } from '../lib/settings/catalog-maintainer.js'
import { flatCheckName } from '../lib/settings/catalog-model.js'
import { writeLastRoute } from '../lib/settings/catalog-route.js'
import { readAutoMaintenance, writeAutoMaintenance } from '../lib/settings/catalog-policy.js'
import { candidate } from '../lib/settings/maintenance-batch.js'

const tools = (...names) => ({ getAll: () => names.map(name => ({ name, description: name + ' live tool' })) })
const context = events => ({ get: () => undefined, emit: (event, file) => events.push({ event, file }), on: () => () => {} })
const fakeLlm = responses => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); const text = options.messages[0].content[0].text
    const next = typeof responses === 'function' ? responses(text, this.calls.length, options) : responses.shift()
    const toolName = options.tools?.[0]?.name
    return (async function* () { if (next instanceof Error) throw next; if (next === undefined) throw new Error('no scripted response')
      if (!toolName) { yield { type: 'text-delta', text: JSON.stringify(next) }; yield { type: 'finish', reason: { kind: 'stop' } } }
      else { yield { type: 'block-end', block: { type: 'tool-call', name: toolName, arguments: JSON.stringify(next) } }; yield { type: 'finish', reason: { kind: 'tool-calls' } } } })() } })
const readDocsStamp = candidate({ name: 'read_docs', description: 'read_docs live tool' }, { name: 'read_docs', description: 'read_docs live tool' }).fingerprint
const doc = (extra = {}) => ({ version: 3, tools: [{ id: 'docs', name: 'Read docs', description: 'Reads docs.', kind: 'host', target: 'read_docs' }], groups: [{ id: 'srv', name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }], opsToolRevisions: { read_docs: readDocsStamp }, ...extra })
const write = (home, file, value) => { const abs = path.join(home, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, JSON.stringify(value, null, 2) + '\n'); return abs }

await test('auto-maintenance permission defaults off, persists explicit opt-in and ignores corrupt data', () => withTempDir('maint-auto-policy', async home => {
  assert.equal(readAutoMaintenance(home), false)
  assert.equal(writeAutoMaintenance(home, true), undefined)
  assert.equal(readAutoMaintenance(home), true)
  fs.writeFileSync(path.join(home, 'dsh-ops', 'catalog-policy.json'), '{broken')
  assert.equal(readAutoMaintenance(home), false)
}))

class TestCatalogMaintainer extends CatalogMaintainer {
  constructor(options) {
    writeAutoMaintenance(options.env?.DSH_HOME, true)
    super({ bindingVerifier: async (_ctx, items, report) => { for (const item of items) report.success.push(item.executor) }, ...options })
  }
}

await test('auto maintenance defaults off: start, fallback, periodic rebuild and route memory call no model', () => withTempDir('maint-auto-off-silent', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm(['should not be called'])
  const maintainer = new CatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), localCheckMs: 15, rebuildMs: 20, retryDelays: [5, 5] })
  await maintainer.start()
  try {
    assert.equal(maintainer.status().autoMaintenance, false)
    assert.equal(maintainer.status().paused, undefined)
    await new Promise(resolve => setTimeout(resolve, 65))
    assert.equal(llm.calls.length, 0)
    const models = await maintainer.rememberRoute({ provider: 'p', model: 'm' })
    assert.equal(models.selected.includes('p'), true)
    await new Promise(resolve => setTimeout(resolve, 30))
    await maintainer.reconcile()
    assert.equal(llm.calls.length, 0)
    assert.equal(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8').includes('new_tool'), false)
    assert.deepEqual(maintainer.status().records, [])
  } finally { await maintainer.dispose() }
}))

await test('enabling auto maintenance only checks locally; a later tools/change event drives the model call', () => withTempDir('maint-auto-enable-local', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let listener
  const ctx = { get: () => undefined, emit: () => {}, on: (name, fn) => { if (name !== 'tools/change') return () => {}; listener = fn; return () => { listener = undefined } } }
  const names = ['read_docs', 'mcp__srv__one', 'new_tool']
  const llm = fakeLlm([{ entries: [{ index: 0, name: 'New tool', description: 'New tool.' }], groups: [] }])
  const maintainer = new CatalogMaintainer({ context: ctx, env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools(...names), debounceMs: 10, localCheckMs: 20, rebuildMs: 60_000, retryDelays: [] })
  await maintainer.start()
  try {
    const enabled = await maintainer.setAutoMaintenance(true)
    assert.equal(enabled.autoMaintenance, true)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(llm.calls.length, 0)
    assert.equal(typeof listener, 'function')
    listener()
    await waitFor(() => llm.calls.length === 1 && JSON.parse(fs.readFileSync(path.join(home, 'catalog.json'), 'utf8')).tools.some(entry => entry.target === 'new_tool'))
    assert.equal(maintainer.status().lastSuccess?.kind, 'extend')
    const off = await maintainer.setAutoMaintenance(false)
    assert.equal(off.autoMaintenance, false)
    assert.equal(off.paused, undefined)
  } finally { await maintainer.dispose() }
}))

await test('turning auto maintenance off aborts an in-flight background model call safely; manual rebuild still works', () => withTempDir('maint-auto-abort', async home => {
  const initial = write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  writeAutoMaintenance(home, true)
  const before = fs.readFileSync(initial, 'utf8')
  let mode = 'hang'
  const llm = {
    calls: 0, listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) {
      this.calls++
      if (mode === 'hang') {
        return (async function* () {
          await new Promise((_resolve, reject) => {
            const abort = () => reject(options.signal.reason ?? new Error('aborted'))
            if (options.signal.aborted) abort()
            else options.signal.addEventListener('abort', abort, { once: true })
          })
        })()
      }
      const name = options.tools?.[0]?.name
      if (!name) return (async function* () {
        yield { type: 'text-delta', text: JSON.stringify({ groups: [], flat: ['read_docs', 'mcp__srv__one', 'new_tool'] }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
      const batch = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
      const entries = batch.map(tool => ({ index: tool.index, name: tool.name, description: 'Manual label.' }))
      return (async function* () {
        yield { type: 'block-end', block: { type: 'tool-call', name, arguments: JSON.stringify({ entries }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const maintainer = new CatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), retryDelays: [10, 10] })
  const started = maintainer.start()
  try {
    await waitFor(() => llm.calls === 1)
    assert.equal(maintainer.status().autoMaintenance, true)
    assert.equal(maintainer.status().busy, 'reconcile')
    const stopped = await maintainer.setAutoMaintenance(false)
    await started
    assert.equal(stopped.autoMaintenance, false)
    assert.equal(stopped.busy, undefined)
    assert.equal(llm.calls, 1)
    assert.equal(fs.readFileSync(initial, 'utf8'), before)
    assert.equal(maintainer.status().records.length, 0)
    assert.equal(maintainer.status().failures.length, 0)
    mode = 'manual'
    const rebuilt = await maintainer.rebuildNow()
    assert.equal(rebuilt.status, 'written', JSON.stringify(rebuilt))
    assert.equal(JSON.parse(fs.readFileSync(initial, 'utf8')).tools.length, 3)
    assert.equal(maintainer.status().autoMaintenance, false)
    assert.equal(maintainer.status().lastSuccess?.kind, 'rebuild')
  } finally { await maintainer.dispose() }
}))

await test('background transient retries stop after two retries', () => withTempDir('maint-auto-retry-cap', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm(() => new Error('rate limited'))
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), retryDelays: [5, 5, 5] })
  await maintainer.start()
  try {
    await waitFor(() => llm.calls.length >= 3)
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(llm.calls.length, 3)
    assert.equal(maintainer.status().failures.some(failure => failure.target === 'extend' && /rate limited/u.test(failure.reason)), true, JSON.stringify(maintainer.status().failures))
    assert.equal(maintainer.status().records.filter(record => record.type === 'failure').length, 1)
  } finally { await maintainer.dispose() }
}))

await test('turning auto maintenance off cancels a queued transient retry before it calls again', () => withTempDir('maint-auto-retry-cancel', async home => {
  write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  const llm = fakeLlm(() => new Error('temporary outage'))
  const maintainer = new TestCatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), retryDelays: [40, 40] })
  await maintainer.start()
  try {
    await waitFor(() => llm.calls.length === 1)
    await maintainer.setAutoMaintenance(false)
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.equal(llm.calls.length, 1)
    assert.equal(maintainer.status().busy, undefined)
  } finally { await maintainer.dispose() }
}))

await test('turning auto maintenance off does not abort an in-flight manual rebuild', () => withTempDir('maint-auto-manual-unaffected', async home => {
  const initial = write(home, 'catalog.json', doc())
  writeLastRoute(home, { provider: 'p', model: 'm' })
  let release
  const gate = new Promise(resolve => { release = resolve })
  const llm = {
    calls: 0, listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) {
      this.calls++
      const name = options.tools?.[0]?.name
      if (name === flatCheckName) {
        const batch = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
        const entries = batch.map(tool => ({ index: tool.index, name: tool.name, description: 'Manual label.' }))
        return (async function* () {
          await gate
          yield { type: 'block-end', block: { type: 'tool-call', name, arguments: JSON.stringify({ entries }) } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', text: JSON.stringify({ groups: [], flat: ['read_docs', 'mcp__srv__one', 'new_tool'] }) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const maintainer = new CatalogMaintainer({ context: context([]), env: { DSH_HOME: home }, config: () => ({ 'ops-ptc': { toolIndexFile: 'catalog.json' } }),
    llm: () => llm, tools: () => tools('read_docs', 'mcp__srv__one', 'new_tool'), retryDelays: [] })
  try {
    const rebuilding = maintainer.rebuildNow()
    await waitFor(() => llm.calls === 1)
    assert.equal(maintainer.status().busy, 'rebuild')
    const off = await maintainer.setAutoMaintenance(false)
    assert.equal(off.autoMaintenance, false)
    assert.equal(off.busy, 'rebuild')
    release()
    const rebuilt = await rebuilding
    assert.equal(rebuilt.status, 'written', JSON.stringify(rebuilt))
    assert.equal(llm.calls, 2)
    assert.equal(JSON.parse(fs.readFileSync(initial, 'utf8')).tools.some(entry => entry.target === 'new_tool'), true)
  } finally { await maintainer.dispose() }
}))

report('catalog-auto-maintenance')
