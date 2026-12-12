/** The catalog wizard's parser: what a model answer may and may not become. */
import { assert, test, report } from './lib/harness.mjs'
import { firstJsonObject, parseWizardAnswer } from '../lib/settings/wizard-parse.js'
import { CATALOG_EXECUTORS } from '../lib/ptc/tool-index.js'

const wrapped = body => 'Sure. Here is the catalog:\n\n```json\n' + body + '\n```\n\nLet me know.'

await test('a fenced answer with prose around it still parses', () => {
  const answer = wrapped(JSON.stringify({ tools: [
    { id: 'web', name: 'Web tools', description: 'Fetch and search web pages.', kind: 'host', target: 'webctl_tools' },
  ] }))
  const parsed = parseWizardAnswer(answer, CATALOG_EXECUTORS)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.tools, [{ id: 'web', name: 'Web tools', description: 'Fetch and search web pages.', kind: 'host', target: 'webctl_tools' }])
  assert.deepEqual(parsed.discarded, [])
})

await test('brace counting ignores a closing brace inside a quoted description', () => {
  // A naive regex stops at the first '}' and truncates the document.
  const document = firstJsonObject('{"tools":[{"id":"x","description":"use } carefully"}]}')
  assert.equal(document, '{"tools":[{"id":"x","description":"use } carefully"}]}')
})

await test('every refusal is named, and the accepted entries still survive', () => {
  const answer = JSON.stringify({ tools: [
    { id: 'ok', name: 'Fine', description: 'A fine entry.', kind: 'host', target: 'webctl_tools' },
    { id: 'Bad Id', name: 'Upper', description: 'x', kind: 'host', target: 'webctl_tools' },
    { id: 'opslike', name: 'Reserved', description: 'x', kind: 'host', target: 'ops_bash' },
    { id: 'nodash', name: 'Too long target', description: 'x', kind: 'host', target: 'not_a_tool?' },
    { id: 'twoline', name: 'Two\nlines', description: 'x', kind: 'host', target: 'webctl_tools' },
    { id: 'dupe', name: 'First', description: 'x', kind: 'host', target: 'webctl_tools' },
    { id: 'dupe', name: 'Second', description: 'x', kind: 'host', target: 'webctl_tools' },
    { id: 'unknown', name: 'Unknown executor', description: 'x', executor: 'not_an_executor' },
  ] })
  const parsed = parseWizardAnswer(answer, CATALOG_EXECUTORS)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.tools.map(tool => tool.id), ['ok', 'dupe'])
  assert.equal(parsed.discarded.length, 6, JSON.stringify(parsed.discarded))
  const refused = new Set(parsed.discarded.map(entry => entry.id))
  for (const id of ['Bad Id', 'opslike', 'nodash', 'twoline', 'dupe', 'unknown']) assert.ok(refused.has(id), id)
})

await test('an executor entry needs an implemented executor; a host entry needs the kind', () => {
  const answer = JSON.stringify({ tools: [
    { id: 'a', name: 'A', description: 'A.', target: 'webctl_tools' },
    { id: 'b', name: 'B', description: 'B.', executor: 'grep' },
    { id: 'c', name: 'C', description: 'C.', kind: 'executor', executor: 'grep', target: 'webctl_tools' },
  ] })
  const parsed = parseWizardAnswer(answer, CATALOG_EXECUTORS)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.tools, [{ id: 'b', name: 'B', description: 'B.', kind: 'executor', executor: 'grep' }])
  assert.deepEqual(parsed.discarded.map(entry => entry.id), ['a', 'c'])
})

await test('an unusable answer fails as a whole instead of writing nothing quietly', () => {
  assert.deepEqual(parseWizardAnswer('no json here', CATALOG_EXECUTORS), { ok: false, reason: 'the answer contained no JSON object' })
  assert.deepEqual(parseWizardAnswer('{"tools": [', CATALOG_EXECUTORS),
    { ok: false, reason: 'the answer was truncated before the JSON object closed' })
  const invalid = parseWizardAnswer('{"tools": [}', CATALOG_EXECUTORS)
  assert.equal(invalid.ok, false)
  assert.match(invalid.reason, /not valid JSON/u)
  const empty = parseWizardAnswer('{"tools": []}', CATALOG_EXECUTORS)
  assert.deepEqual(empty, { ok: false, reason: 'the tools array was empty' })
  const allRefused = parseWizardAnswer('{"tools": [{"id":"Z","name":"n","description":"d"}]}', CATALOG_EXECUTORS)
  assert.deepEqual(allRefused, { ok: false, reason: 'every proposed entry was refused' })
})

await test('extra fields never reach the written entry', () => {
  const answer = JSON.stringify({ tools: [
    { id: 'x', name: 'X', description: 'X.', kind: 'host', target: 'webctl_tools', extra: 'ignored', executor: 'grep' },
  ] })
  const parsed = parseWizardAnswer(answer, CATALOG_EXECUTORS)
  assert.equal(parsed.ok, true)
  assert.deepEqual(Object.keys(parsed.tools[0]).sort(), ['description', 'id', 'kind', 'name', 'target'])
})

await test('entries beyond the catalog cap are reported instead of dropped', () => {
  // 256 is the reader's hard limit. A silent break would make an answer with 300
  // proposals look like 256 clean writes, so each surplus entry keeps its own line.
  const tools = Array.from({ length: 260 }, (_, index) => ({
    id: 'tool-' + index, name: 'Tool ' + index, description: 'Does thing ' + index,
    kind: 'host', target: 'webctl_tools',
  }))
  const parsed = parseWizardAnswer(JSON.stringify({ tools }), ['glob'])
  assert.equal(parsed.ok, true)
  assert.equal(parsed.tools.length, 256)
  assert.equal(parsed.discarded.length, 4, JSON.stringify(parsed.discarded))
  assert.match(parsed.discarded[0].reason, /at most 256 entries/u)
  assert.equal(parsed.discarded[0].id, 'tool-256', 'the surplus keeps the id the model used')
})
report('wizard-parse')
