/** Search queries tokenize separators the same way as candidate metadata (#1336). */
import { ranked } from '../lib/discovery/ranking.js'
import { assert, test, report } from './lib/harness.mjs'

const pool = [
  { name: 'ops_read_pdf', text: 'read pdf pages and text' },
  { name: 'ops_edit_file', text: 'edit file in place' },
  { name: 'acme_lookup', text: 'lookup acme customer record' },
]
const names = query => ranked(query, pool, item => item.name, item => item.text, 5).map(item => item.name)

await test('underscore-separated names and uppercase queries match candidate words', () => {
  assert.deepEqual(names('ops_read_pdf'), ['ops_read_pdf', 'ops_edit_file'])
  assert.deepEqual(names('read_pdf'), ['ops_read_pdf'])
  assert.deepEqual(names('ops_edit_file'), ['ops_edit_file', 'ops_read_pdf'])
  assert.deepEqual(names('acme_lookup'), ['acme_lookup'])
  assert.deepEqual(names('READ PDF'), ['ops_read_pdf'])
})

await test('select: exact selection remains exact and accepts uppercase names', () => {
  assert.deepEqual(names('select:ops_read_pdf'), ['ops_read_pdf'])
  assert.deepEqual(names('select:OPS_READ_PDF'), ['ops_read_pdf'])
  assert.deepEqual(names('select:read_pdf'), [])
})

report('discovery-ranking')
