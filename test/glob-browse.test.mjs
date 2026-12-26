import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { requireWorker, callTool, envelopeOf } from './lib/boundary.mjs'
import { canonicalFixture } from './lib/canonical-file-runtime.mjs'
import { executeCall } from './lib/executor.mjs'
import { publicToolName } from '../lib/policy.js'
requireWorker('glob-browse')

await test('Native and PTC list one level from session cwd; explicit patterns still search', async () => {
  await withTempDir('glob-cwd', async root => {
    const h = await canonicalFixture()
    try {
      const parent = await h.agent('glob-ptc', 'ptc'), child = await h.agent('glob-native', 'native', parent)
      parent.session.header.cwd = child.session.header.cwd = root
      const p = await h.step(parent), c = await h.step(child), name = publicToolName('glob')
      for (const dir of ['src', 'empty', '.private', '.dsh-ops', 'node_modules']) fs.mkdirSync(path.join(root, dir))
      for (const file of ['ls', 'src/中文.ts', '.dot', '.env']) fs.writeFileSync(path.join(root, file), 'x')
      if (process.platform !== 'win32') fs.symlinkSync('src', path.join(root, 'link'))
      const native = await executeCall(h.ctx, { agent: child, toolSet: c.toolSet, callId: 'list', name, arguments: {} })
      assert.equal(native.value.status, 'completed')
      assert.deepEqual(native.value.data.items, ['empty/', 'ls', 'src/'])
      assert.match(native.content.map(b => b.text).join(''), /empty\/\nls\nsrc\//)
      const ptc = await executeCall(h.ctx, { agent: parent, toolSet: p.toolSet, callId: 'program', name: 'run_code',
        arguments: { description: 'List the immediate directory entries', code: `inspect(JSON.stringify(await tools.${name}({})))` } })
      assert.deepEqual(JSON.parse(ptc.value.logs[0]), native.value)
      const run = args => h.runtime.call('glob', args, { agent: child, signal: new AbortController().signal })
      assert.deepEqual((await run({ path: 'src' })).items, ['中文.ts'])
      assert.deepEqual((await run({ path: 'empty' })).items, [])
      assert.deepEqual((await run({ kind: 'directory' })).items, ['empty/', 'src/'])
      assert.deepEqual((await run({ includeHidden: true })).items, ['.dot', '.private/', 'empty/', 'ls', 'src/'])
      assert.deepEqual((await run({ pattern: ['*'] })).items, [path.join(root, 'ls')])
      assert.deepEqual((await run({ pattern: ['**/*.ts'] })).items, [path.join(root, 'src', '中文.ts')])
      const two = await run({ limit: 2 })
      const next = await run({ limit: 2, continuation: two.continuation })
      assert.deepEqual([...two.items, ...next.items], native.value.data.items)
      assert.equal(next.complete, true)
      const paths = ['empty', 'ls', 'src'].map(x => path.join(root, x))
      assert.deepEqual((await run({ outputMode: 'paths' })).items, paths)
      const details = (await run({ outputMode: 'details' })).items
      assert.deepEqual(details.map(entry => entry.path), paths)
      assert.deepEqual(details.map(entry => entry.kind), ['directory', 'file', 'directory'])
      for (const pattern of [null, [], ['!src'], [''], '*', ['[a']]) {
        assert.equal((await run({ pattern })).error.code, 'INVALID_ARGUMENT')
      }
      assert.equal((await run({ path: 'absent' })).error.code, 'NOT_FOUND')
      assert.equal((await run({ path: 'ls' })).error.code, 'INVALID_ARGUMENT')
    } finally { await h.dispose() }
  })
})

const glob = async (root, args) => envelopeOf(await callTool('glob', { path: root, ...args }, { root, readOnly: true }), assert)
await test('file-only browsing does not scan a deep subtree', async () => {
  await withTempDir('glob-depth', async root => {
    const tree = path.join(root, 'sub', ...Array(130).fill('d'))
    fs.mkdirSync(tree, { recursive: true })
    fs.writeFileSync(path.join(root, 'sub', 'deep'), 'x')
    fs.writeFileSync(path.join(root, 'top'), 'x')
    for (const kind of ['all', 'file', 'directory']) {
      const page = await glob(root, { kind })
      assert.equal(page.scannedFiles, 1)
      assert.equal(page.scanComplete, true)
      assert.deepEqual(page.items, kind === 'all' ? ['sub/', 'top'] : kind === 'file' ? ['top'] : ['sub/'])
    }
    assert.equal((await glob(root, { pattern: ['**'] })).skipReasons['depth-limit'], 1)
  })
})

await test('long parents cannot consume the name budget or cause missing or repeated rows', async () => {
  await withTempDir('glob-pages', async root => {
    const dir = path.join(root, 'p'.repeat(100), 'q'.repeat(100))
    fs.mkdirSync(dir, { recursive: true })
    const names = Array.from({ length: 650 }, (_, i) => `${String(i).padStart(4, '0')}-${'a'.repeat(34)}`)
    for (const name of names) fs.writeFileSync(path.join(dir, name), '')
    const query = { limit: 10000 }
    const first = await glob(dir, query)
    assert.equal(first.matchedTotal, names.length)
    assert.equal(first.pageComplete, true)
    assert.equal(first.nextOffset, 476)
    assert.equal(Array.from(JSON.stringify(first.items)).length, 19993)
    assert.match(first.continuation, /^s1:/)
    const resume = { ...query, continuation: first.continuation }
    const last = await glob(dir, resume)
    assert.equal(last.complete, true)
    assert.deepEqual([...first.items, ...last.items], names)
    assert.equal((await glob(dir, { ...resume, pattern: ['*'] })).error.code, 'SEARCH_STALE')
    const details = { ...query, outputMode: 'details', kind: 'file' }
    const page = await glob(dir, details)
    assert.equal(page.pageComplete, true)
    assert.match(page.continuation, /^s1:/)
    assert.equal(page.items[0].kind, 'file')
    const more = await glob(dir, { ...details, continuation: page.continuation })
    assert.equal(more.items[0].path, path.join(dir, names[page.nextOffset]))
    fs.writeFileSync(path.join(dir, 'extra'), '')
    assert.equal((await glob(dir, resume)).error.code, 'SEARCH_STALE')
  })
})
report('glob-browse')
