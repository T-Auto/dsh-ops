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
    const plain = await call(one, { path: file })
    assert.deepEqual(await call(one, { path: file, joined: false }), plain)
    assert.ok(!('text' in plain.data))
    assert.equal(typeof plain.text, 'string')
    assert.match(plain.text, /^mixed\.txt\n1 \| first/m)
    const { items, ...facts } = plain.data
    assert.deepEqual(items.map(row => row.text), ['first', '中\rX\u2028Y', ''])
    const joined = await call(one, { path: file, joined: true })
    assert.equal(joined.status, 'completed')
    assert.equal(joined.data.text, 'first\n中\rX\u2028Y\n')
    assert.equal(joined.data.path, items[0].path)
    assert.ok(!('items' in joined.data))
    for (const key of ['revision', 'bytes', 'lineCount', 'complete', 'truncated', 'nextOffset', 'skipped']) assert.deepEqual(joined.data[key], facts[key], key)
    assert.equal(typeof joined.text, 'string')
    const legacy = await call(one, { path: file, offset: 0, limit: 1, joined: true })
    assert.equal(legacy.status, 'partial'); assert.equal(legacy.data.text, 'first'); assert.equal(legacy.data.complete, false)
    const nextLine = decodeContinuation(legacy.continuation).args
    assert.equal(nextLine.offset, 2); assert.equal(nextLine.joined, true)
    const second = await call(one, nextLine)
    assert.equal(second.data.text, '中\rX\u2028Y'); assert.equal(second.data.complete, false)
    const suffix = await call(one, { path: file, offset: 2, joined: true })
    assert.equal(suffix.data.text, '中\rX\u2028Y\n')
    assert.equal(suffix.data.skipped, 1); assert.equal(suffix.data.revision, facts.revision)
    assert.equal((await call(one, { path: empty, joined: true })).data.text, '')
    for (const api of [one, many]) {
      const range = { path: file, limit: 1 }
      const page = await call(api, { ...(api === one ? range : { files: [range] }), joined: true })
      assert.equal(page.status, 'partial'); assert.equal(page.coverage.isComplete, false)
      const part = api === one ? page.data : page.data.items[0]
      assert.equal(typeof part.text, 'string'); assert.equal(part.text, 'first')
      assert.ok(!('items' in part))
      assert.equal(part.complete, false); assert.equal(part.nextOffset, 2); assert.equal(part.omitted, 2)
      assert.equal(typeof page.text, 'string'); assert.match(page.text, /mixed\.txt\n1 \| first/)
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
    assert.equal(typeof mixed.text, 'string'); assert.match(mixed.text, /mixed\.txt\n2 \| 中/)
    assert.match(mixed.text, /mixed\.txt\.missing: error NOT_FOUND/)
    for (const index of [0, 1]) {
      const raw = base.data.items[index], flat = mixed.data.items[index]
      assert.ok(!('items' in flat)); assert.equal(typeof flat.text, 'string')
      assert.equal(flat.text, raw.items.map(row => row.text).join('\n'))
      assert.equal(flat.complete, raw.complete); assert.equal(flat.nextOffset, raw.nextOffset)
      assert.equal(flat.path, raw.path); assert.equal(flat.revision, raw.revision)
    }
    const failed = mixed.data.items[2]
    assert.equal(failed.path, files[2].path); assert.equal(failed.text, ''); assert.equal(failed.complete, false)
    assert.equal(typeof failed.error, 'object'); assert.equal(failed.error.code, 'NOT_FOUND')
    const hex = await call(one, { path: file, joined: false, view: 'hex' })
    assert.equal(hex.data.items[0].view, 'hex')
    const conflict = await call(one, { path: file, joined: true, view: 'hex' })
    assert.equal(conflict.error.code, 'INVALID_ARGUMENT'); assert.equal(conflict.error.effectState, 'none')
    const child = await h.agent('joined-native', 'native', agent), native = await h.step(child)
    const result = await executeCall(h.ctx, { agent: child, toolSet: native.toolSet, callId: 'native',
      name: publicToolName(one), arguments: { path: file, joined: true } })
    assert.deepEqual(result.value, plain)
    assert.match(result.content.map(block => block.text).join(''), /1(?: \| |\|)first/)
    fs.writeFileSync(file, 'newer')
    const stale = await call('write_file', { path: file, expectedRevision: joined.data.revision, content: 'older' })
    assert.equal(stale.status, 'conflict'); assert.equal(fs.readFileSync(file, 'utf8'), 'newer')
  } finally { await h.dispose() }
})

await test('standalone PTC folds complete lines on partial and clipped ranges with explicit facts', async () => {
  const partial = await definition(one, async () => ({ status: 'completed', complete: false, truncated: true, nextOffset: 3, omitted: 4, items: [{ text: 'a' }, { text: 'b' }] }))
    .execute({ path: 'x', joined: true }, {})
  assert.equal(partial.status, 'partial'); assert.equal(partial.data.text, 'a\nb')
  assert.equal(partial.data.complete, false); assert.equal(partial.data.nextOffset, 3); assert.equal(partial.data.omitted, 4)
  assert.ok(!('items' in partial.data)); assert.match(partial.continuation, /^ops-next-v1:/)
  const clipped = await definition(one, async () => ({ status: 'completed', complete: true, nextOffset: 2, omitted: 1,
    items: [{ line: 1, text: 'ok' }, { line: 2, text: 'cut', truncatedInLine: true, bytesTotal: 9, bytesOmitted: 6 }] }))
    .execute({ path: 'x', joined: true }, {})
  assert.equal(clipped.data.text, 'ok'); assert.equal(clipped.data.complete, false)
  assert.equal(clipped.data.reason, 'incomplete-line-omitted'); assert.equal(clipped.data.nextOffset, 2)
  const onlyClipped = await definition(one, async () => ({ status: 'completed', complete: true, items: [{ text: 'cut', truncatedInLine: true, bytesOmitted: 2 }] }))
    .execute({ path: 'x', joined: true }, {})
  assert.equal(onlyClipped.data.text, ''); assert.equal(onlyClipped.data.complete, false); assert.equal(onlyClipped.data.reason, 'incomplete-line-omitted')
  const error = await definition(one, async () => ({ status: 'error', error: { code: 'NOT_FOUND', message: 'missing' } }))
    .execute({ path: 'x', joined: true }, {})
  assert.equal(error.data.text, ''); assert.equal(error.data.reason, 'error')
})

await test('standalone PTC read_files joined returns flat per-file entries without nested rows', async () => {
  const receipt = {
    status: 'completed', complete: false, truncated: true, total: 3, matched: 2, failed: 1, nextIndex: 3, pending: 0, resolvedFrom: TEST_HOME,
    items: [
      { path: '/a', status: 'completed', complete: true, truncated: false, nextOffset: 2, omitted: 0, skipped: 0, revision: 'r1', bytes: 2, lineCount: 1,
        items: [{ path: '/a', line: 1, text: 'a' }] },
      { path: '/b', status: 'completed', complete: false, truncated: true, nextOffset: 3, omitted: 2, skipped: 1, revision: 'r2', bytes: 4, lineCount: 3, nextAction: 'Resume',
        items: [{ path: '/b', line: 2, text: 'b' }, { path: '/b', line: 3, text: 'c', truncatedInLine: true, bytesOmitted: 1 }] },
      { path: '/c', status: 'error', complete: false, items: [], error: { code: 'NOT_FOUND', effectState: 'none', message: 'missing' } },
    ],
  }
  const args = { files: [{ path: '/a' }, { path: '/b' }, { path: '/c' }], joined: true }
  const out = await definition(many, async () => structuredClone(receipt)).execute(args, {})
  assert.equal(out.status, 'error'); assert.equal(out.error.code, 'RESULT_PARTIAL')
  const [a, b, c] = out.data.items
  assert.ok(!('items' in a)); assert.ok(!('items' in b)); assert.ok(!('items' in c))
  assert.equal(a.path, '/a'); assert.equal(a.text, 'a'); assert.equal(a.complete, true); assert.equal(a.nextOffset, 2)
  assert.equal(b.path, '/b'); assert.equal(b.text, 'b'); assert.equal(b.complete, false); assert.equal(b.nextOffset, 3)
  assert.equal(b.omitted, 2); assert.equal(b.skipped, 1); assert.equal(b.truncated, true); assert.equal(b.revision, 'r2')
  assert.equal(b.nextAction, 'Resume'); assert.equal(b.reason, 'incomplete-line-omitted')
  assert.deepEqual(c, { path: '/c', text: '', complete: false, error: receipt.items[2].error })
  assert.equal(typeof out.text, 'string'); assert.match(out.text, /\/a\n1 \| a/); assert.match(out.text, /\/b\n2 \| b/)
  assert.match(out.text, /\/c: error NOT_FOUND missing/)
  assert.equal(JSON.stringify(out.data).includes('truncatedInLine'), false)
})
report('ptc-joined-read')
