import fs from 'node:fs'
import path from 'node:path'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { assert, test, report, TEST_HOME } from './lib/harness.mjs'
import { requireWorker } from './lib/boundary.mjs'
import { executeCall } from './lib/executor.mjs'
import { canonicalFixture } from './lib/canonical-file-runtime.mjs'
import { publicToolName } from '../lib/policy.js'
import { definition } from '../lib/projections/ptc/contract.js'
import { decodeContinuation } from '../lib/projections/ptc/continuation.js'
requireWorker('ptc-joined-read')

const one = 'inspect_local_file', many = 'read_files'
await test('real run_code keeps file facts, incomplete rows, failed siblings and Native output', async () => {
  const h = await canonicalFixture([many, 'write_file'])
  try {
    const agent = await h.agent('joined-ptc', 'ptc'), step = await h.step(agent)
    const file = path.join(TEST_HOME, 'mixed.txt'), empty = path.join(TEST_HOME, 'empty.txt')
    fs.writeFileSync(file, 'first\r\n中\rX\u2028Y\n\n')
    fs.writeFileSync(empty, '')
    let id = 0
    async function call(api, args) {
      const def = h.runtime.definition(api)
      assert.deepEqual(validateJsonSchemaValue(def.parameters, args), [])
      const result = await executeCall(h.ctx, { agent, toolSet: step.toolSet, callId: `joined-${++id}`, name: 'run_code',
        arguments: { description: api, code: `return await tools.${publicToolName(api)}(${JSON.stringify(args)});` } })
      assert.equal(result.isError, false, JSON.stringify(result))
      const value = result.value.result
      assert.deepEqual(validateJsonSchemaValue(def.output.schema, value), [])
      return value
    }
    for (const api of [one, many]) {
      const def = h.runtime.definition(api)
      assert.equal(def.parameters.properties.joined.type, 'boolean')
      for (const branch of def.output.schema.oneOf) {
        const data = branch.properties.data.properties
        const range = api === one ? data : data.items.items.properties
        assert.equal(range.text.type, 'string'); assert.equal(range.revision.type, 'string')
        assert.equal(range.skipped.type, 'integer'); assert.equal(range.items.items.properties.text.type, 'string')
      }
    }
    const plain = await call(one, { path: file, joined: false })
    assert.deepEqual(await call(one, { path: file, joined: false }), plain)
    assert.ok(!('text' in plain.data))
    const { items, ...facts } = plain.data
    assert.deepEqual(items.map(row => row.text), ['first', '中\rX\u2028Y', ''])
    const joined = await call(one, { path: file, joined: true })
    assert.deepEqual(joined, { status: 'completed', data: { ...facts, path: items[0].path, text: 'first\n中\rX\u2028Y\n' } })
    const defaulted = await call(one, { path: file })
    assert.deepEqual(defaulted, joined)
    const legacy = await call(one, { path: file, offset: 0, limit: 1, joined: true })
    const nextLine = decodeContinuation(legacy.continuation).args
    assert.equal(nextLine.offset, 2)
    assert.equal(legacy.status, 'partial'); assert.equal(legacy.data.text, 'first')
    assert.equal((await call(one, nextLine)).data.text, '中\rX\u2028Y')
    const suffix = await call(one, { path: file, offset: 2, joined: true })
    assert.equal(suffix.data.text, '中\rX\u2028Y\n')
    assert.equal(suffix.data.skipped, 1); assert.equal(suffix.data.revision, facts.revision)
    assert.equal((await call(one, { path: empty, joined: true })).data.text, '')
    for (const api of [one, many]) {
      const range = { path: file, limit: 1 }
      const page = await call(api, { ...(api === one ? range : { files: [range] }), joined: true })
      assert.equal(page.status, 'partial'); assert.equal(page.coverage.isComplete, false)
      const part = api === one ? page.data : page.data.items[0]
      assert.equal(part.text, 'first'); assert.equal(part.items[0].text, 'first')
      assert.equal(part.complete, false)
      assert.equal(part.nextOffset, 2); assert.equal(part.omitted, 2)
      const next = decodeContinuation(page.continuation)
      assert.equal(next.args.joined, true); assert.equal((next.args.files?.[0] ?? next.args).offset, 2)
    }
    const files = [{ path: file, offset: 2 }, { path: empty }, { path: file + '.missing' }]
    const base = await call(many, { files })
    assert.deepEqual(await call(many, { files, joined: false }), base)
    assert.ok(base.data.items.every(item => !('text' in item)))
    const mixed = await call(many, { files, joined: true })
    assert.equal(mixed.status, 'error'); assert.equal(mixed.error.code, 'RESULT_PARTIAL')
    assert.equal(mixed.data.failed, 1); assert.equal(mixed.data.complete, false)
    assert.deepEqual(mixed.data.items[2], base.data.items[2])
    for (const index of [0, 1]) {
      const { items: rows, ...meta } = base.data.items[index]
      assert.deepEqual(mixed.data.items[index], { ...meta, text: rows.map(row => row.text).join('\n') })
    }
    const hex = await call(one, { path: file, joined: false, view: 'hex' })
    assert.equal(hex.data.items[0].view, 'hex')
    const defaultHex = await call(one, { path: file, view: 'hex', limit: 1 })
    assert.equal(defaultHex.data.items[0].view, 'hex'); assert.ok(!('text' in defaultHex.data))
    const conflict = await call(one, { path: file, joined: true, view: 'hex' })
    assert.equal(conflict.error.code, 'INVALID_ARGUMENT'); assert.equal(conflict.error.effectState, 'none')
    const child = await h.agent('joined-native', 'native', agent), native = await h.step(child)
    const result = await executeCall(h.ctx, { agent: child, toolSet: native.toolSet, callId: 'native',
      name: publicToolName(one), arguments: { path: file, joined: true } })
    assert.deepEqual(result.value, plain)
    const nativeDefault = await executeCall(h.ctx, { agent: child, toolSet: native.toolSet, callId: 'native-default',
      name: publicToolName(one), arguments: { path: file } })
    assert.deepEqual(nativeDefault.value, plain)
    assert.match(result.content.map(block => block.text).join(''), /1(?: \| |\|)first/)
    fs.writeFileSync(file, 'newer')
    const stale = await call('write_file', { path: file, expectedRevision: joined.data.revision, content: 'older' })
    assert.equal(stale.status, 'conflict'); assert.equal(fs.readFileSync(file, 'utf8'), 'newer')
  } finally { await h.dispose() }
})

await test('standalone PTC defaults inspect to text and never joins clipped lines', async () => {
  const range = { status: 'completed', complete: true, items: [{ text: 'cut', truncatedInLine: true, bytesOmitted: 2 }] }
  let count = 0
  const api = definition(one, async args => {
    assert.deepEqual(args, { path: 'x' }); count++; return range
  })
  const clipped = await api.execute({ path: 'x', joined: true }, {})
  assert.equal(clipped.data.text, ''); assert.deepEqual(clipped.data.items, range.items)
  assert.equal((await api.execute({ path: 'x', joined: 'true' }, {})).error.code, 'INVALID_ARGUMENT')
  assert.equal(count, 1)
  const defaulted = await api.execute({ path: 'x' }, {})
  assert.equal(defaulted.data.text, ''); assert.deepEqual(defaulted.data.items, range.items)
  assert.equal(count, 2)
  const ok = definition(one, async () => ({ ...range, items: [{ text: 'plain' }] }))
  assert.equal((await ok.execute({ path: 'x', joined: true }, {})).data.text, 'plain')
  const plain = definition(one, async () => range)
  assert.ok(!('text' in (await plain.execute({ path: 'x', joined: false }, {})).data))
})
await test('partial pages keep complete-line text, clipped rows and honest facts', async () => {
  const value = { status: 'completed', complete: false, truncated: true, omitted: 2, nextOffset: 3, total: 5,
    revision: 'r', items: [{ line: 1, text: 'a' }, { line: 2, text: 'b' },
      { line: 3, text: 'cut', truncatedInLine: true, bytesOmitted: 2 }] }
  const api = definition(one, async () => structuredClone(value))
  const out = await api.execute({ path: 'x', joined: true }, {})
  assert.equal(out.status, 'partial')
  assert.equal(out.data.text, 'a\nb')
  assert.deepEqual(out.data.items, value.items)
  assert.equal(out.data.complete, false); assert.equal(out.data.truncated, true)
  assert.equal(out.data.omitted, 2); assert.equal(out.data.nextOffset, 3)
  assert.equal(decodeContinuation(out.continuation).args.joined, true)
})
report('ptc-joined-read')
