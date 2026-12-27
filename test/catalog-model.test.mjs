/** Canonical catalog proposals: indexed protocol for extend/refresh + legacy flat organizer. */
import { assert, test, report } from './lib/harness.mjs'
import { collectCatalogProposal, proposeExtend, proposeRefresh, proposeFlatBatch, checkName, flatCheckName, DEFAULT_CATALOG_DRAFT, CATALOG_REASONING_EFFORTS } from '../lib/settings/catalog-model.js'

const tool = (name) => ({ name, description: name + ' does things', fingerprint: 'fp-' + name })
const llmWith = (args) => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); return (async function* () {
    if (args === undefined) throw new Error('bad args')
    const name = options.tools?.[0]?.name ?? checkName
    yield { type: 'block-end', block: { type: 'tool-call', name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })() } })

await test('tolerant proposal collector admits valid rows and refuses bad entries and groups individually', () => {
  const names = ['read_docs', 'search_web', 'other_tool']
  const result = collectCatalogProposal({
    entries: [
      { index: 0, name: 'Read docs', description: 'Read docs.' },
      { index: 1, name: 'two\nlines', description: 'Bad name.' },
      { index: 2, name: 'Other', description: 'x'.repeat(97) },
      { index: 2, name: 'Other again', description: 'Too long name already rejected.' },
      { index: 9, name: 'Ghost', description: 'Ghost.' },
      { index: 0, name: 'Read again', description: 'Duplicate target.' },
    ],
    groups: [
      { name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] },
      { name: 'Bad name', description: 'Bad\nname.', prefixes: ['bad_'] },
      { name: 'Bad prefix', description: 'Bad prefix.', prefixes: ['mcp__srv__*'] },
      { name: 'Overlap', description: 'Overlaps server.', prefixes: ['mcp__srv__a_'] },
    ],
  }, 'extend', names)
  assert.deepEqual(result.proposal.entries, [{ target: 'read_docs', name: 'Read docs', description: 'Read docs.' },
    { target: 'other_tool', name: 'Other again', description: 'Too long name already rejected.' }])
  assert.deepEqual(result.proposal.groups, [{ name: 'Server', description: 'Server tools.', prefixes: ['mcp__srv__'] }])
  assert.equal(result.rejected.length, 7, JSON.stringify(result.rejected))
  assert.ok(result.rejected.some(row => row.kind === 'entry' && row.target === 'search_web' && /entry name/u.test(row.reason)))
  assert.ok(result.rejected.some(row => row.kind === 'entry' && row.reason === 'entry index is not a supplied tool index'))
  assert.ok(result.rejected.some(row => row.kind === 'entry' && /duplicate target/u.test(row.reason)))
  assert.ok(result.rejected.some(row => row.kind === 'group' && /group description/u.test(row.reason)))
  assert.ok(result.rejected.some(row => row.kind === 'group' && /group prefix is not a valid/u.test(row.reason)))
  assert.ok(result.rejected.some(row => row.kind === 'group' && /overlap another proposed group/u.test(row.reason)))
})

await test('tolerant collector still fails structural errors and rejects every refresh group', () => {
  for (const raw of [null, [], { entries: 'bad' }, { entries: [], groups: {} }, { entries: [], groups: [] }]) {
    assert.throws(() => collectCatalogProposal(raw, 'extend', ['read_docs']), /Invalid catalog proposal/u)
  }
  const refresh = collectCatalogProposal({ entries: [{ index: 0, name: 'Read docs', description: 'Read docs.' }],
    groups: [{ name: 'G', description: 'Group.', prefixes: ['g_'] }] }, 'refresh', ['read_docs'])
  assert.equal(refresh.proposal.entries.length, 1)
  assert.equal(refresh.proposal.groups.length, 0)
  assert.ok(refresh.rejected.some(row => row.kind === 'group' && /refresh may only return entries/u.test(row.reason)))
})

await test('proposeExtend sends indexed tools and maps returned indexes back to targets', async () => {
  const llm = llmWith({ entries: [{ index: 0, name: 'Read docs', description: 'Read docs.' }], groups: [] })
  const result = await proposeExtend(llm, { provider: 'p', model: 'm' }, [tool('read_docs')],
    { existingGroups: [{ id: 'srv', name: 'Server', description: 'Server tools', prefixes: ['mcp__srv__'] }], pinned: ['read_docs'] })
  assert.deepEqual(result.proposal.entries.map(row => row.target), ['read_docs'])
  assert.equal(llm.calls.length, 1)
  assert.equal(llm.calls[0].reasoningEffort, 'low')
  assert.match(llm.calls[0].system, /short verb phrase aiming for 50-80 characters/u)
  assert.match(llm.calls[0].system, /Prefer broad family prefixes/u)
  const schema = llm.calls[0].tools[0].parameters
  assert.equal(schema.properties.entries.items.properties.index.type, 'integer')
  assert.equal(schema.properties.entries.items.properties.target, undefined)
  const text = llm.calls[0].messages[0].content[0].text
  assert.ok(text.startsWith(DEFAULT_CATALOG_DRAFT + '\n'), text)
  assert.match(DEFAULT_CATALOG_DRAFT, /^Label each tool in English with a distinctive name and a concise description \(target 50-80 chars, max 96\)\.$/u)
  assert.match(text, /"index":0/u)
  assert.match(text, /read_docs/u)
  assert.match(text, /mcp__srv__/u)
})

await test('proposeRefresh uses indexes and maps them to stale flat targets', async () => {
  const llm = llmWith({ entries: [{ index: 1, name: 'Fresh docs', description: 'Fresh description.' }], groups: [] })
  const result = await proposeRefresh(llm, { provider: 'p', model: 'm' }, [
    { target: 'first_tool', name: 'First', description: 'First description.' },
    { target: 'read_docs', name: 'Read docs', description: 'Old description.' },
  ])
  assert.deepEqual(result.proposal.entries, [{ target: 'read_docs', name: 'Fresh docs', description: 'Fresh description.' }])
  assert.match(llm.calls[0].messages[0].content[0].text, /"index":1/u)
  assert.ok(llm.calls[0].messages[0].content[0].text.startsWith(DEFAULT_CATALOG_DRAFT + '\n'))
  assert.equal(llm.calls[0].reasoningEffort, 'none')
  assert.equal(llm.calls[0].reasoningEffort, CATALOG_REASONING_EFFORTS.refresh)
})

await test('proposeFlatBatch sends the optimized flat prompt, no reasoning and budget, and returns labels in order', async () => {
  const batch = Array.from({ length: 40 }, (_, index) => tool('mcp__srv__t' + index))
  const llm = llmWith({ entries: batch.map((item, index) => ({ index, name: 'N' + index, description: 'D' + index + '.' })).reverse() })
  const result = await proposeFlatBatch(llm, { provider: 'p', model: 'm' }, batch)
  assert.equal(llm.calls.length, 1)
  assert.equal(llm.calls[0].tools[0].name, flatCheckName)
  assert.equal(llm.calls[0].reasoningEffort, 'none')
  assert.equal(llm.calls[0].reasoningEffort, CATALOG_REASONING_EFFORTS.flat)
  assert.equal(llm.calls[0].maxTokens, 40 * 256 + 2048)
  assert.equal(llm.calls[0].tools[0].parameters.required.includes('entries'), true)
  assert.ok(llm.calls[0].messages[0].content[0].text.startsWith(DEFAULT_CATALOG_DRAFT + '\n'))
  assert.match(llm.calls[0].system, /Use the draft language/u)
  assert.match(llm.calls[0].system, /short verb phrase aiming for 50-80 characters/u)
  assert.match(llm.calls[0].system, /Each entry must have only index, name, and description \(no extra fields\)\./u)
  assert.equal(result.labels.size, 40)
  assert.equal(result.labels.get(0).name, 'N0')
  assert.equal(result.labels.get(39).name, 'N39')
  assert.equal(result.rejected.length, 0)
})

await test('proposeFlatBatch retries max-token exhaustion once with a larger output budget', async () => {
  const batch = [tool('a'), tool('b')]
  const entries = [{ index: 0, name: 'A', description: 'A.' }, { index: 1, name: 'B', description: 'B.' }]
  const retrying = { calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) { this.calls.push(options); const first = this.calls.length === 1; return (async function* () {
      if (first) { yield { type: 'finish', reason: { kind: 'max-tokens' } }; return }
      yield { type: 'block-end', block: { type: 'tool-call', name: flatCheckName, arguments: JSON.stringify({ entries }) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    })() } }
  const result = await proposeFlatBatch(retrying, { provider: 'p', model: 'm' }, batch)
  assert.equal(retrying.calls.length, 2)
  assert.equal(retrying.calls[0].maxTokens, 8192)
  assert.equal(retrying.calls[1].maxTokens, 16384)
  assert.equal(retrying.calls[0].reasoningEffort, 'none')
  assert.equal(retrying.calls[1].reasoningEffort, 'none')
  assert.equal(result.labels.get(0).name, 'A')
  assert.equal(result.labels.get(1).name, 'B')
  const exhausted = { calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) { this.calls.push(options); return (async function* () { yield { type: 'finish', reason: { kind: 'max-tokens' } } })() } }
  await assert.rejects(() => proposeFlatBatch(exhausted, { provider: 'p', model: 'm' }, batch), /No complete catalog proposal received \(finish: max-tokens/u)
  assert.equal(exhausted.calls.length, 2)
  assert.equal(exhausted.calls[1].maxTokens, 16384)
})

await test('proposeFlatBatch keeps valid labels and reports invalid, extra-field or missing rows individually', async () => {
  const batch = [tool('a'), tool('b'), tool('c')]
  const missing = llmWith({ entries: [{ index: 0, name: 'A', description: 'A.' }] })
  const partial = await proposeFlatBatch(missing, { provider: 'p', model: 'm' }, batch)
  assert.equal(partial.labels.size, 1)
  assert.equal(partial.labels.get(0).name, 'A')
  assert.deepEqual(partial.rejected.map(row => [row.index, row.target, row.reason]), [[1, 'b', 'missing label'], [2, 'c', 'missing label']])
  const invalid = llmWith({ entries: [{ index: 0, name: 'A', description: 'A.' },
    { index: 1, name: 'two\nlines', description: 'B.' }, { index: 2, name: 'C', description: 'x'.repeat(97) }] })
  const kept = await proposeFlatBatch(invalid, { provider: 'p', model: 'm' }, batch)
  assert.equal(kept.labels.size, 1)
  assert.deepEqual(kept.rejected.map(row => [row.index, row.reason]), [[1, 'invalid label'], [2, 'invalid label']])
  const extraFields = llmWith({ entries: [{ index: 0, name: 'A', description: 'A.' },
    { index: 1, name: 'B', description: 'B.', name_note: '' }, { index: 2, name: 'C', description: 'C.' }] })
  const tolerant = await proposeFlatBatch(extraFields, { provider: 'p', model: 'm' }, batch)
  assert.deepEqual([...tolerant.labels.entries()], [[0, { name: 'A', description: 'A.' }], [2, { name: 'C', description: 'C.' }]])
  assert.deepEqual(tolerant.rejected, [{ index: 1, target: 'b', reason: 'entry must have only index, name, and description' }])
  const missingField = llmWith({ entries: [{ index: 0, name: 'A' }, { index: 1, name: 'B', description: 'B.' }] })
  const missingKey = await proposeFlatBatch(missingField, { provider: 'p', model: 'm' }, batch)
  assert.deepEqual([...missingKey.labels.keys()], [1])
  assert.deepEqual(missingKey.rejected.map(row => [row.index, row.target, row.reason]), [[0, 'a', 'entry must have only index, name, and description'], [2, 'c', 'missing label']])
  const duplicate = llmWith({ entries: [{ index: 0, name: 'A', description: 'A.' }, { index: 0, name: 'B', description: 'B.' }] })
  await assert.rejects(() => proposeFlatBatch(duplicate, { provider: 'p', model: 'm' }, batch), /unexpected or duplicate index/u)
})

await test('indexed proposals report out-of-range, duplicate and legacy target-shaped entries per row', async () => {
  const outOfRange = llmWith({ entries: [{ index: 2, name: 'X', description: 'X.' }], groups: [] })
  const range = await proposeExtend(outOfRange, { provider: 'p', model: 'm' }, [tool('a')])
  assert.equal(range.proposal.entries.length, 0)
  assert.match(range.rejected[0].reason, /entry index is not a supplied tool index/u)
  const duplicate = llmWith({ entries: [{ index: 0, name: 'A', description: 'A.' }, { index: 0, name: 'B', description: 'B.' }], groups: [] })
  const duplicated = await proposeExtend(duplicate, { provider: 'p', model: 'm' }, [tool('a'), tool('b')])
  assert.deepEqual(duplicated.proposal.entries.map(row => row.name), ['A'])
  assert.match(duplicated.rejected[0].reason, /duplicate target a/u)
  const legacy = llmWith({ entries: [{ target: 'a', name: 'A', description: 'A.' }], groups: [] })
  const shaped = await proposeExtend(legacy, { provider: 'p', model: 'm' }, [tool('a')])
  assert.equal(shaped.proposal.entries.length, 0)
  assert.match(shaped.rejected[0].reason, /each entry needs exactly index, name and description/u)
})

await test('a valid empty proposal is still a structural error', async () => {
  const empty = llmWith({ entries: [], groups: [] })
  await assert.rejects(() => proposeExtend(empty, { provider: 'p', model: 'm' }, [tool('a')]), /does not contain|contains no entries or groups/u)
})

const unsupportedFailure = { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'provider "p" model "m" does not support reasoning effort "none"' } } }
const scriptedFallback = (successArgs) => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); const first = this.calls.length === 1; return (async function* () {
    if (first) { yield unsupportedFailure; return }
    yield { type: 'block-end', block: { type: 'tool-call', name: options.tools?.[0]?.name, arguments: JSON.stringify(successArgs) } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  })() } })
const failingLlm = (code, message) => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); return (async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { code, message } } } })() } })

await test('unsupported none effort falls back to low once for flat labels and refresh', async () => {
  const flat = scriptedFallback({ entries: [{ index: 0, name: 'A', description: 'A.' }] })
  const labels = await proposeFlatBatch(flat, { provider: 'p', model: 'm' }, [tool('a')])
  assert.deepEqual(flat.calls.map(call => call.reasoningEffort), ['none', 'low'])
  assert.deepEqual(flat.calls.map(call => call.maxTokens), [8192, 8192])
  assert.equal(labels.labels.get(0).name, 'A')
  const refresh = scriptedFallback({ entries: [{ index: 0, name: 'Fresh', description: 'Fresh.' }] })
  const updated = await proposeRefresh(refresh, { provider: 'p', model: 'm' }, [{ target: 'a', name: 'A', description: 'Old.' }])
  assert.deepEqual(refresh.calls.map(call => call.reasoningEffort), ['none', 'low'])
  assert.equal(refresh.calls[0].tools[0].name, checkName)
  assert.deepEqual(updated.proposal.entries.map(row => [row.target, row.name]), [['a', 'Fresh']])
})

await test('incomplete proposal errors include host failure facts and low-effort errors are not retried', async () => {
  const flat = failingLlm('PROVIDER_DOWN', 'upstream unavailable')
  await assert.rejects(() => proposeFlatBatch(flat, { provider: 'p', model: 'm' }, [tool('a')]),
    /No complete catalog proposal received \(finish: error, arguments: missing, failure: PROVIDER_DOWN: upstream unavailable\)/u)
  assert.equal(flat.calls.length, 1)
  assert.equal(flat.calls[0].reasoningEffort, 'none')
  const extend = failingLlm('PROVIDER_DOWN', 'upstream unavailable')
  await assert.rejects(() => proposeExtend(extend, { provider: 'p', model: 'm' }, [tool('a')]), /failure: PROVIDER_DOWN: upstream unavailable/u)
  assert.equal(extend.calls.length, 1)
  assert.equal(extend.calls[0].reasoningEffort, 'low')
})
await test('a hanging model stream is bounded by the call deadline', async () => {
  const hanging = { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }],
    stream() { return (async function* () { await new Promise(() => {}) })() } }
  const started = Date.now()
  await assert.rejects(() => proposeExtend(hanging, { provider: 'p', model: 'm' }, [tool('a')], { timeoutMs: 30 }), /timed out/u)
  assert.ok(Date.now() - started < 2000)
})

await test('an incomplete model stream explains the finish reason and missing arguments', async () => {
  const stopped = { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }],
    stream() { return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })() } }
  await assert.rejects(() => proposeExtend(stopped, { provider: 'p', model: 'm' }, [tool('a')]),
    /No complete catalog proposal received \(finish: stop, arguments: missing\)/u)
})

report('catalog-model')
