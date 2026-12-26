/** Empty placeholders strict adapters send for optional file-tool fields. */
import { normalizeArguments } from '../lib/projections/native/contract.js'
import { assert, report, test } from './lib/harness.mjs'

await test('grep drops empty optional placeholders but keeps false and 0', () => {
  const args = { pattern: 'x', path: '', glob: [], outputMode: '', caseInsensitive: false, offset: 0, lineNumbers: null }
  assert.deepEqual(normalizeArguments('grep', args), { pattern: 'x', caseInsensitive: false, offset: 0 })
})

await test('inspect_local_file drops empty encoding/view and keeps numeric bounds', () => {
  const args = { path: 'a.txt', encoding: '', view: '  ', offset: 0, limit: 0 }
  assert.deepEqual(normalizeArguments('inspect_local_file', args), { path: 'a.txt', offset: 0, limit: 0 })
})

await test('replace keeps an empty required replacement', () => {
  const args = { pattern: 'a', replacement: '', path: '', glob: [] }
  assert.deepEqual(normalizeArguments('replace', args), { pattern: 'a', replacement: '' })
})

await test('replace keeps an empty required pattern unchanged', () => {
  const args = { pattern: '', replacement: 'b' }
  assert.deepEqual(normalizeArguments('replace', args), { pattern: '', replacement: 'b' })
})

await test('glob distinguishes omission from invalid explicit patterns', () => {
  assert.deepEqual(normalizeArguments('glob', { path: '' }), {})
  for (const pattern of [[], null, '', false]) {
    assert.deepEqual(normalizeArguments('glob', { pattern, path: '' }), { pattern })
  }
})

await test('unknown keys pass through untouched', () => {
  assert.deepEqual(normalizeArguments('grep', { pattern: 'x', bogus: '' }), { pattern: 'x', bogus: '' })
})

await test('the caller object is never mutated and the result is a copy', () => {
  const args = { pattern: 'x', path: '', glob: [] }
  const snapshot = { ...args }
  const result = normalizeArguments('grep', args)
  assert.deepEqual(args, snapshot)
  assert.notEqual(result, args)
})

await test('non-object inputs and unknown tools are returned safely', () => {
  assert.equal(normalizeArguments('grep', null), null)
  assert.equal(normalizeArguments('grep', 'x'), 'x')
  assert.deepEqual(normalizeArguments('grep', [1]), [1])
  const args = { a: '' }
  const result = normalizeArguments('not_a_tool', args)
  assert.deepEqual(result, { a: '' })
  assert.notEqual(result, args)
})

report('file-args')
