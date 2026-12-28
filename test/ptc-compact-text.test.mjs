/** Search/read Outcomes carry compact relative-path text beside structured data. */
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { toOutcome } from '../lib/projections/ptc/outcome.js'
import { decodeContinuation } from '../lib/projections/ptc/continuation.js'
import { outcomeSchema } from '../lib/projections/ptc/schema.js'
import { canonicalOutput } from '../lib/projections/ptc/canonical-schema.js'
import { assert, test, report } from './lib/harness.mjs'

const root = '/work/repo'
const at = relative => `${root}/${relative}`
const validates = (tool, outcome) => assert.deepEqual(validateJsonSchemaValue(outcomeSchema(canonicalOutput(tool)), outcome), [])

await test('grep content defaults to grouped relative path:line | text while items stay structured', () => {
  const data = { status: 'completed', complete: true, scanComplete: true, pageComplete: true, matchedObserved: 3, matchedTotal: 3, total: 3,
    resolvedFrom: root, items: [
      { path: at('src/a.ts'), line: 2, text: 'alpha' },
      { path: at('src/b.ts'), line: 5, text: 'beta' },
      { path: at('src/a.ts'), line: 9, text: 'gamma' },
    ] }
  const before = structuredClone(data)
  const out = toOutcome('grep', { pattern: 'a' }, data)
  assert.equal(out.status, 'completed')
  assert.equal(out.text, 'src/a.ts\n2 | alpha\n9 | gamma\nsrc/b.ts\n5 | beta')
  assert.equal(out.text.split('src/a.ts').length - 1, 1, 'each path appears once as its group heading')
  assert.equal(out.data, data, 'canonical data keeps its identity and structured items')
  assert.deepEqual(data, before, 'canonical data is not mutated')
  assert.equal('text' in data, false, 'search items stay the structured programmatic view')
  validates('grep', out)
})

await test('grep context keeps physical line numbers and definitions keep their kind', () => {
  const data = { status: 'completed', complete: true, scanComplete: true, pageComplete: true, resolvedFrom: root,
    items: [{ path: at('src/a.ts'), line: 5, text: 'previous\nmatch' }] }
  const context = toOutcome('grep', { pattern: 'match', beforeContext: 2 }, data)
  assert.equal(context.text, 'src/a.ts\n3 | previous\n4 | match')
  const definitions = toOutcome('grep', { pattern: 'f', outputMode: 'definitions' },
    { ...data, items: [{ path: at('src/a.ts'), line: 1, text: 'function f() {}', kind: 'function' }] })
  assert.equal(definitions.text, 'src/a.ts\n1 | function function f() {}')
  const count = toOutcome('grep', { pattern: 'a', outputMode: 'count' },
    { ...data, items: [{ path: at('src/a.ts'), count: 4 }, { path: at('src/b.ts'), count: 0 }] })
  assert.equal(count.text, 'src/a.ts: 4\nsrc/b.ts: 0')
})

await test('glob defaults to relative paths and keeps details and outside paths truthful', () => {
  const paths = toOutcome('glob', {}, { complete: true, scanComplete: true, pageComplete: true, resolvedFrom: root,
    items: [at('src/b.ts'), at('README.md')] })
  assert.equal(paths.text, 'src/b.ts\nREADME.md')
  const details = toOutcome('glob', { path: 'src', outputMode: 'details' },
    { complete: true, scanComplete: true, pageComplete: true, resolvedFrom: root,
      items: [{ path: at('src/a.ts'), bytes: 12, modified: null, kind: 'file' }, { path: '/elsewhere/x.ts', bytes: 1, modified: 42 }] })
  assert.equal(details.text, 'src/a.ts: bytes=12; kind=file\n/elsewhere/x.ts: bytes=1; modified=42')
  validates('glob', details)
})

await test('inspect keeps structured rows, defaults to compact text and still reports partial paging', () => {
  const data = { status: 'completed', complete: false, truncated: true, nextOffset: 3, omitted: 2, path: at('src/a.ts'),
    resolvedFrom: root, lineCount: 4, revision: 'r', items: [
      { path: at('src/a.ts'), line: 1, text: 'one' },
      { path: at('src/a.ts'), line: 2, text: 'two' },
    ] }
  const out = toOutcome('inspect_local_file', { path: 'src/a.ts', offset: 1, limit: 2 }, data)
  assert.equal(out.status, 'partial'); assert.match(out.continuation, /^ops-next-v1:/)
  assert.equal(decodeContinuation(out.continuation).args.offset, 3)
  assert.equal(out.text, 'src/a.ts\n1 | one\n2 | two\n[Notice: complete=false; truncated=true; nextOffset=3; omitted=2.]')
  assert.equal(out.data.items.length, 2, 'structured rows stay available for program filtering')
  assert.equal('text' in data, false)
  validates('inspect_local_file', out)
  const complete = toOutcome('inspect_local_file', { path: 'src/a.ts' },
    { status: 'completed', complete: true, path: at('src/a.ts'), resolvedFrom: root, items: [{ path: at('src/a.ts'), line: 1, text: 'ok' }] })
  assert.equal(complete.text, 'src/a.ts\n1 | ok')
})

await test('read_files defaults to grouped relative text and explicit errors without dropping items', () => {
  const data = { status: 'partial', complete: false, truncated: true, failed: 1, total: 2, matched: 1, nextIndex: 2, pending: 0, resolvedFrom: root,
    items: [
      { path: at('src/a.ts'), status: 'completed', complete: true, items: [{ path: at('src/a.ts'), line: 1, text: 'a' }] },
      { path: at('missing.ts'), status: 'error', complete: false, items: [], error: { code: 'NOT_FOUND', effectState: 'none', message: 'missing' } },
    ] }
  const out = toOutcome('read_files', { files: [{ path: 'src/a.ts' }, { path: 'missing.ts' }] }, data)
  assert.equal(out.status, 'error'); assert.equal(out.error.code, 'RESULT_PARTIAL')
  assert.equal(out.text, 'src/a.ts\n1 | a\nmissing.ts: error NOT_FOUND missing\n[Notice: complete=false; truncated=true; nextIndex=2; pending=0; failed=1; total=2.]')
  assert.equal(out.data.items[0].items[0].text, 'a', 'structured rows remain for filtering')
  validates('read_files', out)
})

await test('compact text does not leak into non-search/read Outcomes', () => {
  const out = toOutcome('stat', { path: 'src/a.ts' }, { exists: true, revision: 'absent' })
  assert.equal('text' in out, false)
  const error = toOutcome('grep', { pattern: '[' }, { status: 'error', error: { code: 'INVALID_ARGUMENT', effectState: 'none', message: 'bad regex' } })
  assert.equal('text' in error, false)
})
await test('inspect hex groups paths once and keeps bare offsets', () => {
  const data = { status: 'completed', complete: true, path: at('src/a.bin'), resolvedFrom: root, items: [
    { path: at('src/a.bin'), view: 'hex', offset: 16, text: '00 ff' },
    { path: at('src/a.bin'), view: 'hex', offset: 32, text: '10 20' },
  ] }
  const out = toOutcome('inspect_local_file', { path: 'src/a.bin', view: 'hex' }, data)
  assert.equal(out.text, 'src/a.bin\n@16 | 00 ff\n@32 | 10 20')
  validates('inspect_local_file', out)
})
report('ptc-compact-text')
