/** Stage-2 catalog layout prompt, validation and one-repair behavior. */
import { assert, test, report } from './lib/harness.mjs'
import { proposeCatalogLayout, validateLayoutDecision, buildLayoutUserMessage, LAYOUT_SYSTEM_PROMPT, LAYOUT_MAX_TOKENS } from '../lib/settings/catalog-layout.js'
import { CATALOG_REASONING_EFFORTS } from '../lib/settings/catalog-model.js'

const catalog = {
  version: 2,
  tools: [
    { id: 'edit', name: '编辑文件', description: '编辑文件。', kind: 'host', target: 'edit' },
    { id: 'mcp__rea__a', name: 'REA 一', description: '分析一。', kind: 'host', target: 'mcp__rea__a' },
    { id: 'mcp__rea__b', name: 'REA 二', description: '分析二。', kind: 'host', target: 'mcp__rea__b' },
  ],
}
const usage = {
  schema: 'ops-catalog-usage-input/1',
  generatedAt: '2026-12-25T00:00:00.000Z',
  window: { days: 30, from: '2026-11-25T00:00:00.000Z', to: '2026-12-25T00:00:00.000Z' },
  coverage: { catalogTargets: 3, filesScanned: 1, filesSkipped: 0, filesTruncated: 0, truncatedBy: null, targetsWithUsage: 1 },
  usage: [{ target: 'edit', calls: 10, sessions: 2, lastUsedAt: '2026-12-24T00:00:00.000Z' }],
}
const good = { groups: [{ name: 'REA 工具', description: 'REA 分析工具。', prefixes: ['mcp__rea__'] }], flat: ['edit'] }
const textLlm = (answers) => ({ calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
  stream(options) { this.calls.push(options); const answer = answers.shift(); return (async function* () {
    if (answer instanceof Error) throw answer
    yield { type: 'text-delta', text: typeof answer === 'string' ? answer : JSON.stringify(answer) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })() } })

await test('layout system prompt carries the optimized family-first English rules and no internal names', () => {
  assert.match(LAYOUT_SYSTEM_PROMPT, /Return one JSON object only \(no prose, no markdown fences, no extra keys\):/u)
  assert.match(LAYOUT_SYSTEM_PROMPT, /Write English single-line printable text/u)
  assert.match(LAYOUT_SYSTEM_PROMPT, /aim for 40-80 chars for descriptions \(hard limits: name <= 80, description <= 96\)/u)
  assert.match(LAYOUT_SYSTEM_PROMPT, /Prefer broad family prefixes/u)
  assert.match(LAYOUT_SYSTEM_PROMPT, /Work by prefix families rather than enumerating all targets one by one in reasoning/u)
  assert.doesNotMatch(LAYOUT_SYSTEM_PROMPT, /main language of the catalog names/u)
  assert.doesNotMatch(LAYOUT_SYSTEM_PROMPT, /ops_submit|run_code|ops_/u)
})

await test('layout validator checks coverage, prefix overlap, text and pinned targets', () => {
  const targets = catalog.tools.map(tool => tool.target)
  assert.equal(validateLayoutDecision(good, targets).ok, true)
  assert.equal(validateLayoutDecision({ groups: [{ name: 'X', description: 'X.', prefixes: ['mcp__rea__a'] }], flat: ['edit', 'mcp__rea__a', 'mcp__rea__b'] }, targets).ok, false)
  assert.equal(validateLayoutDecision({ groups: [{ name: 'X', description: 'X.', prefixes: ['mcp__rea__'] }], flat: ['edit', 'mcp__rea__a', 'mcp__rea__b'] }, targets).ok, false)
  assert.equal(validateLayoutDecision({ groups: [], flat: ['edit', 'mcp__rea__a'] }, targets).ok, false)
  assert.equal(validateLayoutDecision({ groups: [], flat: ['edit'] }, targets, ['edit']).ok, false)
  assert.equal(validateLayoutDecision({ groups: [{ name: 'X', description: 'X.', prefixes: ['mcp__rea__'] }, { name: 'Y', description: 'Y.', prefixes: ['mcp__rea__a'] }], flat: ['edit'] }, targets).ok, false)
  assert.equal(validateLayoutDecision(good, targets, ['mcp__rea__a']).ok, false, 'a pinned target inside a group is refused')
  assert.equal(validateLayoutDecision(good, targets, [], 2).ok, true)
  assert.equal(validateLayoutDecision(good, targets, [], 1).ok, false, 'capacity counts flat entries plus groups')
})

await test('layout user message carries pinned targets and the remaining capacity', () => {
  const message = buildLayoutUserMessage(catalog, usage, ['edit', 'not_in_catalog'], 2)
  assert.match(message, /Pinned targets[^\n]*edit/u)
  assert.doesNotMatch(message, /Pinned targets[^\n]*not_in_catalog/u)
  assert.match(message, /flat\.length \+ groups\.length must be <= 2 \(existing preserved entries reserve 254 of the 256 slots\)/u)
})

await test('proposeCatalogLayout sends low-effort bounded request and returns a valid decision', async () => {
  const llm = textLlm([good])
  const decision = await proposeCatalogLayout(llm, { provider: 'p', model: 'm' }, { catalog, usage, pinned: ['edit'] })
  assert.deepEqual(decision, good)
  assert.equal(llm.calls.length, 1)
  assert.equal(llm.calls[0].maxTokens, LAYOUT_MAX_TOKENS)
  assert.equal(llm.calls[0].reasoningEffort, 'low')
  assert.equal(llm.calls[0].reasoningEffort, CATALOG_REASONING_EFFORTS.layout)
  assert.equal(llm.calls[0].tools, undefined)
  assert.match(llm.calls[0].messages[0].content[0].text, /"usage"/u)
  assert.match(llm.calls[0].messages[0].content[0].text, /"coverage"/u)
})

await test('proposeCatalogLayout surfaces host stream failures with the low-effort request', async () => {
  const failing = { calls: [], listProviders: () => [{ id: 'p' }], async listModels() { return [{ id: 'm' }] },
    stream(options) { this.calls.push(options); return (async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'PROVIDER_DOWN', message: 'upstream unavailable' } } } })() } }
  await assert.rejects(() => proposeCatalogLayout(failing, { provider: 'p', model: 'm' }, { catalog, usage }),
    /The catalog layout answer was incomplete \(finish: error, failure: PROVIDER_DOWN: upstream unavailable\)/u)
  assert.equal(failing.calls.length, 1)
  assert.equal(failing.calls[0].reasoningEffort, 'low')
})
await test('proposeCatalogLayout repairs one invalid answer with the exact errors; a second failure is permanent', async () => {
  const bad = { groups: [], flat: ['edit'] }
  const llm = textLlm([bad, good])
  const decision = await proposeCatalogLayout(llm, { provider: 'p', model: 'm' }, { catalog, usage })
  assert.deepEqual(decision, good)
  assert.equal(llm.calls.length, 2)
  assert.match(llm.calls[1].messages[0].content[0].text, /Your previous answer was rejected/u)
  assert.match(llm.calls[1].messages[0].content[0].text, /uncovered target: mcp__rea__a/u)
  const broken = textLlm(['not json', good])
  assert.deepEqual(await proposeCatalogLayout(broken, { provider: 'p', model: 'm' }, { catalog, usage }), good)
  assert.match(broken.calls[1].messages[0].content[0].text, /not one valid JSON object/u)
  const twice = textLlm([bad, bad])
  await assert.rejects(() => proposeCatalogLayout(twice, { provider: 'p', model: 'm' }, { catalog, usage }), /Invalid catalog layout proposal/u)
})

report('catalog-layout')
