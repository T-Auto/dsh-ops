/** Real worker search coverage, deterministic pages and state-bound cursor regressions. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { callWorker, request, envelopeOf, requireWorker } from './lib/boundary.mjs'
requireWorker('search-coverage')
const run = async (root, tool, args, authority = {}) => envelopeOf(await callWorker(JSON.stringify({
  ...request(tool, { path: root, ...args }, { root, ...authority }),
  ...(authority.denyRoots ? { deny_roots: authority.denyRoots } : {}),
})), assert)
const grep = (root, args = {}, authority = {}) => run(root, 'grep', { pattern: 'hit', limit: 2, ...args }, authority)
const stale = value => { assert.equal(value.status, 'error', JSON.stringify(value)); assert.equal(value.error.code, 'SEARCH_STALE'); assert.equal(value.error.effectState, 'none') }

await test('complete scans separate full totals from bounded pages and report declared exclusions', async () => {
  await withTempDir('search-complete', async root => {
    for (const file of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(root, file), 'hit one\nhit two\n')
    fs.writeFileSync(path.join(root, 'other.log'), 'hit ignored\n')
    fs.writeFileSync(path.join(root, '.hidden'), 'hit hidden\n')
    fs.mkdirSync(path.join(root, 'node_modules')); fs.writeFileSync(path.join(root, 'node_modules', 'module.txt'), 'hit module\n')
    const query = { glob: ['*.txt'] }
    const first = await grep(root, query)
    assert.equal(first.scanComplete, true); assert.equal(first.pageComplete, true)
    assert.equal(first.matchedObserved, 6); assert.equal(first.matchedTotal, 6)
    assert.equal(first.scannedFiles, 4); assert.equal(first.skippedFiles, 2)
    assert.equal(first.skipReasons.pattern, 1); assert.equal(first.skipReasons.excluded, 2)
    assert.equal(first.truncatedBy, 'row-limit'); assert.equal(first.complete, false)
    assert.equal(typeof first.continuation, 'string')
    assert.deepEqual(await grep(root, query), first, 'repeated observation yields the same first page and cursor')
    const all = [...first.items]; let page = first
    while (page.continuation) {
      page = await grep(root, { ...query, continuation: page.continuation })
      all.push(...page.items)
    }
    assert.equal(all.length, 6); assert.equal(new Set(all.map(item => `${item.path}:${item.line}`)).size, 6)
    assert.equal(page.complete, true); assert.equal(page.truncatedBy, 'none')
    assert.equal(fs.existsSync(path.join(root, '.dsh-ops')), false, 'search paging never creates audit or reference storage')
  })
})

await test('continuations reject altered query, paging token and current authority', async () => {
  await withTempDir('search-cursor-binding', async root => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'hit\nhit\nhit\n')
    const first = await grep(root)
    const token = first.continuation
    for (const change of [{ pattern: 'other' }, { limit: 1 }, { outputMode: 'count' }, { offset: 1 }]) {
      stale(await grep(root, { continuation: token, ...change }))
    }
    for (const authority of [{ scope: 'different' }, { readOnly: true }, { writeRoots: [root] }, { denyRoots: [path.join(root, 'other')] }]) {
      stale(await grep(root, { continuation: token }, authority))
    }
    stale(await grep(root, { continuation: `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}` }))
    stale(await grep(root, { continuation: 's1:broken' }))
    assert.equal((await grep(root, { continuation: token })).items.length, 1)
  })
})

await test('changed file bytes invalidate cursors even when size and timestamp are restored', async () => {
  await withTempDir('search-cursor-content', async root => {
    const file = path.join(root, 'a.txt'); fs.writeFileSync(file, 'hit\nhit\nhit\n')
    const first = await grep(root); const before = fs.statSync(file)
    fs.writeFileSync(file, 'hot\nhit\nhit\n'); fs.utimesSync(file, before.atime, before.mtime)
    assert.equal(fs.statSync(file).size, before.size)
    stale(await grep(root, { continuation: first.continuation }))
    const current = await grep(root)
    assert.equal(current.matchedTotal, 2); assert.equal(current.complete, true)
  })
})

await test('glob pages bind path membership and metadata while retaining deterministic ordering', async () => {
  await withTempDir('search-cursor-tree', async root => {
    for (const file of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(root, file), file)
    const query = { pattern: ['*.txt'], outputMode: 'details', limit: 1, sort: 'path' }
    const first = await run(root, 'glob', query)
    assert.equal(first.scanComplete, true); assert.equal(first.matchedTotal, 3)
    assert.equal(path.basename(first.items[0].path), 'a.txt')
    const second = await run(root, 'glob', { ...query, continuation: first.continuation })
    assert.equal(path.basename(second.items[0].path), 'b.txt')
    fs.renameSync(path.join(root, 'c.txt'), path.join(root, 'd.txt'))
    stale(await run(root, 'glob', { ...query, continuation: first.continuation }))
    assert.equal((await run(root, 'glob', query)).matchedTotal, 3)
  })
})

await test('oversized and non-UTF8 files are coverage gaps with no invented total or continuation', async () => {
  await withTempDir('search-gaps', async root => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'hit\nhit\nhit\n')
    fs.writeFileSync(path.join(root, 'binary.bin'), Buffer.from([0xff, 0xfe]))
    const fd = fs.openSync(path.join(root, 'large.txt'), 'w')
    try { fs.ftruncateSync(fd, 32 * 1024 * 1024 + 1) } finally { fs.closeSync(fd) }
    for (const outputMode of ['content', 'count', 'summary']) {
      const value = await grep(root, { outputMode })
      assert.equal(value.status, 'completed'); assert.equal(value.scanComplete, false)
      assert.equal(value.pageComplete, true); assert.equal(value.complete, false)
      assert.equal(value.matchedObserved, 3); assert.equal(value.matchedTotal, undefined)
      assert.equal(value.total, undefined); assert.equal(value.omitted, undefined)
      assert.equal(value.skippedFiles, 2); assert.equal(value.failed, 0)
      assert.equal(value.skipReasons.oversized, 1); assert.equal(value.skipReasons['invalid-encoding'], 1)
      assert.equal(value.continuation, undefined); assert.match(value.nextAction, /Narrow path to a smaller readable subdirectory/)
    }
    const filtered = await grep(root, { glob: ['a.txt'], outputMode: 'summary' })
    assert.equal(filtered.scanComplete, true); assert.equal(filtered.matchedTotal, 3)
    assert.equal(filtered.skipReasons.pattern, 2)
  })
})

await test('a gap introduced after observation invalidates a continuation instead of silently omitting it', async () => {
  await withTempDir('search-cursor-gap', async root => {
    const file = path.join(root, 'a.txt'); fs.writeFileSync(file, 'hit\nhit\nhit\n')
    const first = await grep(root)
    fs.writeFileSync(file, Buffer.from([0xff]))
    stale(await grep(root, { continuation: first.continuation }))
  })
})

await test('output truncation preserves scan totals but never advances beyond an undisplayed match suffix', async () => {
  await withTempDir('search-output-gap', async root => {
    fs.writeFileSync(path.join(root, 'a.txt'), `hit${'\0"\\😀'.repeat(50000)}`)
    const value = await grep(root)
    assert.equal(value.scanComplete, true); assert.equal(value.matchedTotal, 1)
    assert.equal(value.pageComplete, false); assert.equal(value.truncatedBy, 'output-budget')
    assert.equal(value.complete, false); assert.equal(value.nextOffset, 0)
    assert.equal(value.continuation, undefined); assert.equal(value.items[0].truncatedInLine, true)
    assert.ok(value.items[0].bytesOmitted > 0)
    // The match sits at byte 0 of an unreadable line: the item says where, and the
    // advice turns that offset into the one hex row a reader can jump to (#1113).
    assert.equal(value.items[0].matchByte, 0)
    assert.match(value.nextAction, /matchByte \/ 16 \+ 1/)
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < 128 * 1024)
    assert.match(value.nextAction, /nextOffset does not skip/)
  })
})

await test('streamed physical lines retain multiline anchors and before/after context', async () => {
  await withTempDir('search-context', async root => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'before\r\nhit one\r\nhit two\r\nafter\r\n')
    const value = await grep(root, { pattern: 'hit one\nhit two', multiline: true, beforeContext: 1, afterContext: 1 })
    assert.equal(value.matchedTotal, 0, 'literal LF never matches CRLF bytes')
    const whole = await grep(root, { pattern: 'hit one\r?\nhit two', multiline: true, beforeContext: 1, afterContext: 1 })
    assert.equal(whole.matchedTotal, 1); assert.equal(whole.items[0].line, 2)
    assert.equal(whole.items[0].text, 'before\nhit one\nhit two\nafter')
    const lines = await grep(root, { beforeContext: 1, afterContext: 1 })
    assert.equal(lines.matchedTotal, 2); assert.equal(lines.items[0].text, 'before\nhit one\nhit two')
    fs.writeFileSync(path.join(root, 'empty.txt'), '')
    const empty = await grep(root, { path: path.join(root, 'empty.txt'), pattern: '^', multiline: true })
    assert.equal(empty.matchedTotal, 0, 'an empty file has no physical line to match')
    const anchored = await grep(root, { pattern: '$', multiline: true, limit: 10 })
    assert.equal(anchored.matchedTotal, 4, 'a final LF never creates a phantom line')
  })
})
await test('brace alternation, character classes and escapes select exactly what separate entries select', async () => {
  await withTempDir('search-glob-syntax', async root => {
    const files = {
      'README.md': 'links one\nlinks two\n',
      'links.json': 'links three\n',
      'src/README.md': 'links four\n',
      'src/links.json': 'links five\n',
      'notes.md': 'no match here\n',
      'file1.txt': 'links six\n',
      'file2.txt': 'links seven\n',
      'filex.txt': 'links eight\n',
      '{braces}.txt': 'links nine\n',
    }
    for (const [name, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
      fs.writeFileSync(path.join(root, name), body)
    }
    // #1110: one brace entry must select what the split entries select. Before
    // the fix `{` and `}` were literal bytes, so this returned 0 with scanComplete.
    const braced = await run(root, 'glob', { pattern: ['**/{README*,links.json}'] })
    const split = await run(root, 'glob', { pattern: ['**/README*', '**/links.json'] })
    assert.equal(braced.status, 'completed', JSON.stringify(braced))
    assert.equal(braced.scanComplete, true)
    assert.equal(braced.matchedTotal, 4)
    assert.equal(braced.matchedTotal, split.matchedTotal)
    assert.deepEqual(braced.items, split.items)

    // #1110: the grep form of the same reproduction.
    const bracedGrep = await grep(root, { pattern: 'links', glob: ['**/{README.md,links.json}'], outputMode: 'summary', limit: 10 })
    const splitGrep = await grep(root, { pattern: 'links', glob: ['**/README.md', '**/links.json'], outputMode: 'summary', limit: 10 })
    assert.equal(bracedGrep.scanComplete, true)
    assert.equal(bracedGrep.files, 4)
    assert.equal(bracedGrep.matches, 5)
    assert.equal(bracedGrep.files, splitGrep.files)
    assert.equal(bracedGrep.matches, splitGrep.matches)

    // A branch may carry its own `/`, and a single branch is still a group.
    const branches = await run(root, 'glob', { pattern: ['{README.md,src/links.json}'] })
    assert.equal(branches.scanComplete, true)
    assert.deepEqual(branches.items.map(item => path.basename(item)), ['README.md', 'links.json'])
    assert.equal((await run(root, 'glob', { pattern: ['**/{braces}.txt'] })).matchedTotal, 0, 'a group is not a literal')

    // #1110: a branch may hold its own group, so expansion has to recurse.
    for (const name of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(root, name), 'links nested\n')
    const nested = await run(root, 'glob', { pattern: ['{a,{b,c}}.txt'] })
    assert.equal(nested.status, 'completed', JSON.stringify(nested))
    assert.equal(nested.scanComplete, true)
    assert.deepEqual(nested.items.map(item => path.basename(item)), ['a.txt', 'b.txt', 'c.txt'])
    assert.equal((await run(root, 'glob', { pattern: ['**/{a,{b,c}}.txt'] })).matchedTotal, 3)

    // A class consumes one byte, its negation excludes one, and a backslash is
    // how a caller asks for the syntax itself.
    assert.deepEqual((await run(root, 'glob', { pattern: ['**/file[0-9].txt'] })).items.map(item => path.basename(item)), ['file1.txt', 'file2.txt'])
    assert.deepEqual((await run(root, 'glob', { pattern: ['**/file[!0-9].txt'] })).items.map(item => path.basename(item)), ['filex.txt'])
    assert.deepEqual((await run(root, 'glob', { pattern: ['**/\\{braces\\}.txt'] })).items.map(item => path.basename(item)), ['{braces}.txt'])
    assert.equal((await run(root, 'glob', { pattern: ['**/FILE[0-9].TXT'] })).matchedTotal, 2, 'classes fold ASCII case like literals do')
    assert.equal((await run(root, 'grep', { pattern: 'links', glob: ['**/file[0-9].txt'], outputMode: 'summary' })).matches, 2)
  })
})

// #1110: a pattern the compiler cannot parse is refused before any path is
// opened. The bug was the silence: a literal "{" matched no name, so the call
// completed with matchedTotal 0 and scanComplete true, which reads as an empty
// tree rather than as a bad request.
await test('a malformed glob is refused as INVALID_ARGUMENT, never as an empty complete scan', async () => {
  await withTempDir('search-glob-malformed', async root => {
    fs.writeFileSync(path.join(root, 'a.txt'), 'hit\n')
    fs.writeFileSync(path.join(root, 'b.txt'), 'hit\n')
    const cases = [
      ['glob', { pattern: ['**/{a'] }, 'pattern[0] has an unclosed "{"'],
      ['glob', { pattern: ['ok*', '**/[a'] }, 'pattern[1] has an unclosed "["'],
      ['glob', { pattern: ['[z-a]'] }, 'pattern[0] has an invalid character range "z-a"'],
      ['grep', { pattern: 'hit', glob: ['**/a\\'] }, 'glob[0] ends with a dangling "\\"'],
      ['glob', { pattern: [Array.from({ length: 9 }, () => '{a,b}').join('')] }, 'expands to more than 256 alternatives'],
    ]
    for (const [tool, args, message] of cases) {
      const refused = await run(root, tool, args)
      assert.equal(refused.status, 'error', `${tool} accepted ${JSON.stringify(args)}: ${JSON.stringify(refused)}`)
      assert.equal(refused.error.code, 'INVALID_ARGUMENT')
      assert.equal(refused.error.phase, 'preflight', 'the pattern is compiled before any path is opened')
      assert.equal(refused.error.effectState, 'none')
      assert.ok(refused.error.message.includes(message), refused.error.message)
      assert.match(refused.error.nextAction, /Escape a literal/)
      // A refusal is not a scan: nothing here may claim a total or completeness.
      assert.equal(refused.scanComplete, undefined)
      assert.equal(refused.matchedTotal, undefined)
      assert.equal(refused.items, undefined)
    }
    // The same shapes stay usable when well formed: the refusal is about syntax.
    const accepted = await run(root, 'glob', { pattern: ['{a,b}.txt'] })
    assert.equal(accepted.status, 'completed')
    assert.equal(accepted.matchedTotal, 2)
  })
})

report('search-coverage')
