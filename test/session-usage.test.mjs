/** Local session usage collection: bounded scan, event filtering and LLM-facing usage document. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { collectSessionUsage, buildUsageInput } from '../lib/settings/session-usage.js'

const lines = (events) => events.map(event => JSON.stringify(event)).join('\n') + '\n'
const ev = (type, name, time, extra = {}) => ({ type, time, data: { name, ...extra } })

await test('collectSessionUsage counts leaf PTC/main tool calls and ignores run_code plus conversation content', async () => withTempDir('usage-basic', async home => {
  const file = path.join(home, 'sessions', 'proj', 'sess-a', 'session.v4.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines([
    { type: 'tool/call', time: 1000, data: { name: 'run_code', arguments: 'secret conversation' } },
    ev('tool/ptc-dispatch-start', 'mem_search', 2000),
    ev('tool/ptc-dispatch-start', 'mem_search', 3000),
    ev('tool/call', 'edit', 4000),
    ev('tool/call', 'ops_bash', 5000),
    { type: 'user/message', time: 6000, data: { text: 'private prompt' } },
  ]))
  const usage = collectSessionUsage(home, { now: 10_000_000 })
  assert.deepEqual(usage.tools.map(row => [row.name, row.calls, row.sessions]), [['mem_search', 2, 1], ['edit', 1, 1]])
  assert.equal(usage.filesScanned, 1)
  assert.equal(usage.tools.find(row => row.name === 'mem_search').lastUsedAt, new Date(3000).toISOString())
  const doc = buildUsageInput(usage, ['mem_search', 'edit', 'unused'], 10_000_000)
  assert.equal(doc.coverage.catalogTargets, 3)
  assert.equal(doc.coverage.targetsWithUsage, 2)
  assert.deepEqual(doc.usage.map(row => row.target), ['mem_search', 'edit'])
  assert.equal(JSON.stringify(doc).includes('private prompt'), false)
}))

await test('collectSessionUsage applies day, file count and size caps with explicit coverage', async () => withTempDir('usage-caps', async home => {
  const write = (name, time, content) => { const file = path.join(home, 'sessions', 'proj', name, 'session.v4.jsonl'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); fs.utimesSync(file, time / 1000, time / 1000) }
  const now = Date.now()
  write('old', now - 40 * 86400000, lines([ev('tool/ptc-dispatch-start', 'old_tool', 1)]))
  write('new-a', now - 1000, lines([ev('tool/ptc-dispatch-start', 'a', 1000)]))
  write('new-b', now - 500, lines([ev('tool/ptc-dispatch-start', 'b', 1000)]))
  write('new-c', now - 100, lines([ev('tool/ptc-dispatch-start', 'c', 1000)]))
  const capped = collectSessionUsage(home, { now, maxFiles: 2, days: 30 })
  assert.equal(capped.filesScanned, 2)
  assert.equal(capped.filesTruncated, 1)
  assert.equal(capped.truncatedBy, 'files')
  assert.deepEqual(capped.tools.map(row => row.name).sort(), ['b', 'c'])
  const small = collectSessionUsage(home, { now, maxFileDecompressedBytes: 10, days: 30 })
  assert.equal(small.filesScanned, 0)
  assert.ok(small.filesSkipped >= 3)
}))

report('session-usage')
