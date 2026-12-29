/** Host stream shapes accepted by the batch maintenance proposal, including delta-only and text-only replies. */
import { assert, test, report } from './lib/harness.mjs'
import { propose, checkName } from '../lib/settings/maintenance-model.js'

const entries = [{ index: 0, name: 'Probe', description: 'Inspect one probe.' }]
const body = JSON.stringify({ entries })
const batch = [{ name: 'probe', description: 'Inspect one probe.' }]
const request = { route: { provider: 'prov', model: 'model-a' }, draft: 'Describe tools', revision: 'a'.repeat(64) }

function llm(chunks) {
  const calls = []
  return { calls, stream(options) {
    calls.push(options)
    return (async function* () { for (const chunk of chunks) yield chunk })()
  } }
}

await test('propose asks for the full ceiling with low reasoning effort', async () => {
  const chunks = [{ type: 'block-end', index: 0, block: { type: 'tool-call', name: checkName, arguments: body } },
    { type: 'finish', reason: { kind: 'tool-calls' } }]
  const service = llm(chunks)
  const result = await propose(service, request, batch, new AbortController().signal)
  assert.deepEqual([...result], [[0, { name: 'Probe', description: 'Inspect one probe.' }]])
  assert.equal(service.calls[0].maxTokens, 32768)
  assert.equal(service.calls[0].reasoningEffort, 'low')
  assert.equal(service.calls[0].tools[0].name, checkName)
  assert.ok(service.calls[0].sessionId)
})

await test('propose accepts split tool-call-delta chunks with no block-end', async () => {
  const chunks = [
    { type: 'tool-call-delta', index: 0, id: 'call-0', name: checkName, argumentsDelta: '{"ent' },
    { type: 'tool-call-delta', index: 0, id: 'call-0', argumentsDelta: 'ries":' + JSON.stringify(entries) + '}' },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
  const result = await propose(llm(chunks), request, batch, new AbortController().signal)
  assert.deepEqual([...result], [[0, { name: 'Probe', description: 'Inspect one probe.' }]])
})

await test('propose accepts a text-only JSON stop reply and keeps validation', async () => {
  const chunks = [
    { type: 'text-delta', index: 0, text: 'Here is the payload:\n' },
    { type: 'text-delta', index: 0, text: body },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const result = await propose(llm(chunks), request, batch, new AbortController().signal)
  assert.deepEqual([...result], [[0, { name: 'Probe', description: 'Inspect one probe.' }]])
  const bad = [{ type: 'text-delta', index: 0, text: JSON.stringify({ entries: [{ ...entries[0], index: 9 }] }) },
    { type: 'finish', reason: { kind: 'stop' } }]
  await assert.rejects(propose(llm(bad), request, batch, new AbortController().signal), /Unexpected or duplicate index/)
})

await test('propose names max-tokens truncation and provider error messages', async () => {
  const truncated = [{ type: 'finish', reason: { kind: 'max-tokens' } }]
  await assert.rejects(propose(llm(truncated), request, batch, new AbortController().signal),
    /No complete check call received \(finish: max-tokens\)/)
  const failed = [{ type: 'finish', reason: { kind: 'error', failure: { code: 'UNKNOWN', message: 'Upstream 503' } } }]
  await assert.rejects(propose(llm(failed), request, batch, new AbortController().signal),
    /No complete check call received \(finish: error; Upstream 503\)/)
})

report('settings-maintenance-model')
