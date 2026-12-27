import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { parseToolIndex, searchToolIndex, loadToolIndex } from '../lib/ptc/tool-index.js'

await test('OPS index rejects unknown executors, duplicate ids and oversized metadata', () => {
  const entry = { id: 'alpha', name: 'Alpha', description: 'Find files', executor: 'glob' }
  // parseToolIndex stamps the trust domain onto every entry, so the prompt renderer
  // can filter without re-guessing which document an entry came from.
  assert.deepEqual(parseToolIndex({ version: 1, tools: [entry] }, 'fixture'), [{ ...entry, kind: 'executor', source: 'ops' }])
  assert.equal(parseToolIndex({ version: 1, tools: [entry] }, 'fixture', 'user')[0].source, 'user')
  assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, executor: 'bash' }] }, 'fixture'), /built-in OPS executor/u)
  assert.throws(() => parseToolIndex({ version: 1, tools: [entry, entry] }, 'fixture'), /duplicate id/u)
  assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, description: 'two\nlines' }] }, 'fixture'), /one line/u)
  assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, name: 'two\nlines' }] }, 'fixture'), /one line/u)
  assert.deepEqual(parseToolIndex({ version: 3, tools: [] }, 'fixture'), [])
  assert.throws(() => parseToolIndex({ version: 4, tools: [] }, 'fixture'), /version 1, 2 or 3/u)
})

await test('OPS index search ranks matching entries and bounds result count', () => {
  const entries = parseToolIndex({ version: 1, tools: [
    { id: 'read', name: 'Read files', description: 'Read workspace text', executor: 'read_files' },
    { id: 'search', name: 'Search files', description: 'Search workspace text', executor: 'grep' },
    { id: 'list', name: 'List paths', description: 'Find workspace paths', executor: 'glob' },
  ] }, 'fixture')
  const result = searchToolIndex({ entries, sourceCount: 1 }, 'workspace files', 2)
  assert.deepEqual(result.map(item => item.id), ['read', 'search'])
  assert.deepEqual(searchToolIndex({ entries, sourceCount: 1 }, 'no-match'), [])
})

await test('a version 2 catalog may name a host tool, but never a reserved or OPS name', () => {
  // A host entry is how a profile's own plugin tools reach the directory: the
  // target is the name the host registered, and selecting it lifts the surface
  // lock for that name on the next model step.
  assert.deepEqual(parseToolIndex({ version: 2, tools: [{ id: 'webctl', name: 'webctl_tools', description: 'Fetch and search web pages', kind: 'host', target: 'webctl_tools' }] }, 'fixture'),
    [{ id: 'webctl', name: 'webctl_tools', description: 'Fetch and search web pages', kind: 'host', executor: 'webctl_tools', source: 'ops' }])
  // Version 1 catalogues keep parsing unchanged, so an operator file does not break.
  assert.equal(parseToolIndex({ version: 1, tools: [{ id: 'g', name: 'G', description: 'g', executor: 'glob' }] }, 'fixture')[0].kind, 'executor')
  const rejects = (entry, pattern) => assert.throws(() => parseToolIndex({ version: 2, tools: [{ id: 'x', name: 'X', description: 'x', ...entry }] }, 'fixture'), pattern)
  rejects({ kind: 'host' }, /target is not a host tool name/u)
  rejects({ kind: 'host', target: 'ops_grep' }, /target is not a host tool name/u)
  rejects({ kind: 'host', target: 'run_code' }, /target is not a host tool name/u)
  rejects({ kind: 'host', target: 'webctl_tools', executor: 'grep' }, /must use target, not executor/u)
  rejects({ kind: 'executor', target: 'webctl_tools', executor: 'grep' }, /must use executor, not target/u)
  rejects({ kind: 'sideways', target: 'webctl_tools' }, /kind must be "executor" or "host"/u)
  rejects({ kind: 'host', target: 'bad name' }, /target is not a host tool name/u)
  // Host entries arrived with version 2. Accepting one in a version 1 document would make
  // the format number meaningless and contradict the published grammar.
  assert.throws(() => parseToolIndex({ version: 1, tools: [
    { id: 'webctl', name: 'Web', description: 'x', kind: 'host', target: 'webctl_tools' },
  ] }, 'fixture'), /host entry, which needs version 2/u)
  assert.equal(parseToolIndex({ version: 2, tools: [
    { id: 'webctl', name: 'Web', description: 'x', kind: 'host', target: 'webctl_tools' },
  ] }, 'fixture')[0].kind, 'host')
})

await test('user catalog stays separate, cannot shadow OPS ids, and is loaded from DSH home', async () => {
  await withTempDir('tool-index', async home => {
    process.env.DSH_HOME = home
    const directory = path.join(home, 'catalogs')
    fs.mkdirSync(directory)
    const userFile = path.join(directory, 'custom.json')
    fs.writeFileSync(userFile, JSON.stringify({ version: 1, tools: [
      { id: 'my-search', name: 'My Search', description: 'Search code', executor: 'grep' },
    ] }))
    const loaded = loadToolIndex({ userFile: 'catalogs/custom.json' })
    assert.equal(loaded.sourceCount, 2)
    assert.ok(loaded.entries.some(item => item.id === 'inspect'))
    assert.ok(loaded.entries.some(item => item.id === 'my-search'))
    assert.equal(loaded.entries.find(item => item.id === 'inspect').source, 'ops')
    assert.equal(loaded.entries.find(item => item.id === 'my-search').source, 'user')
    fs.writeFileSync(userFile, JSON.stringify({ version: 1, tools: [
      { id: 'inspect', name: 'Override', description: 'No', executor: 'grep' },
    ] }))
    assert.throws(() => loadToolIndex({ userFile: 'catalogs/custom.json' }), /cannot shadow OPS/u)
    assert.throws(() => loadToolIndex({ userFile: '../outside.json' }), /under the DSH home/u)
  })
})
await test('OPS index enforces the exact name and description caps', () => {
  const entry = { id: 'alpha', name: 'Alpha', description: 'Find files', executor: 'glob' }
  // D8: the caps are 80 and 96 characters. The old fixture used 2049, so lowering the
  // limit left this suite green; the boundary itself has to be the assertion.
  assert.equal(parseToolIndex({ version: 1, tools: [{ ...entry, name: 'n'.repeat(80) }] }, 'fixture')[0].name.length, 80)
  assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, name: 'n'.repeat(81) }] }, 'fixture'), /name must be one line/u)
  assert.equal(parseToolIndex({ version: 1, tools: [{ ...entry, description: 'x'.repeat(96) }] }, 'fixture')[0].description.length, 96)
  assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, description: 'x'.repeat(97) }] }, 'fixture'), /description must be one line/u)
})

await test('OPS index rejects separators, format characters and bidi overrides', () => {
  const entry = { id: 'alpha', name: 'Alpha', description: 'Find files', executor: 'glob' }
  // C1: each of these renders as a line break or reorders the text around it, so a
  // value holding one can forge an extra "- id: name — description" line. They sit in
  // the middle of the value so trimming cannot mask the check.
  for (const [label, char] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['U+0085', '\u0085'], ['U+200B', '\u200b'], ['U+202E', '\u202e']]) {
    assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, name: 'Al' + char + 'pha' }] }, 'fixture'), /one line/u, 'name must reject ' + label)
    assert.throws(() => parseToolIndex({ version: 1, tools: [{ ...entry, description: 'Fi' + char + 'nd files' }] }, 'fixture'), /one line/u, 'description must reject ' + label)
  }
  // The wider classes must not reject legitimate text: CJK plus symbols stay valid.
  const cjk = parseToolIndex({ version: 1, tools: [{ ...entry, name: '查找文件', description: '在工作区中查找文件 ✨' }] }, 'fixture')
  assert.equal(cjk[0].name, '查找文件')
})

await test('the bundled catalog is tagged OPS-authored on the default branch', () => {
  // A1: the no-user-file branch used to return untagged entries. Filtering the prompt
  // by source was therefore unsafe: it would have emptied the default directory.
  const bundled = loadToolIndex()
  assert.equal(bundled.sourceCount, 1)
  assert.equal(bundled.entries.length, 17)
  assert.ok(bundled.entries.every(entry => entry.source === 'ops'))
})

await test('an unreadable user catalog can fall back to the bundled catalog with a reason', () => withTempDir('tool-index-fallback', async home => {
  process.env.DSH_HOME = home
  const directory = path.join(home, 'catalogs')
  fs.mkdirSync(directory)
  fs.writeFileSync(path.join(directory, 'broken.json'), '{"version": 1, "tools": [')
  // Without a fallback channel a malformed user file stays a hard error, and the
  // message names the document instead of a bare SyntaxError.
  assert.throws(() => loadToolIndex({ userFile: 'catalogs/broken.json' }), /user tool index is not valid JSON/u)
  // With one, the bundled catalog survives whole and the cause names the file.
  const reasons = []
  const loaded = loadToolIndex({ userFile: 'catalogs/broken.json', onUserError: reason => reasons.push(reason) })
  assert.equal(loaded.sourceCount, 1)
  assert.equal(loaded.entries.length, 17)
  assert.ok(loaded.entries.every(entry => entry.source === 'ops'))
  assert.equal(reasons.length, 1)
  assert.match(reasons[0], /user tool index is not valid JSON/u)
}))

await test('a full user catalog is not rejected by the combined 256-entry check', () => withTempDir('tool-index-combined-cap', async home => {
  process.env.DSH_HOME = home
  const directory = path.join(home, 'catalogs')
  fs.mkdirSync(directory)
  // 17 bundled entries + 240 user entries exceeds 256 overall, but each document
  // stays within its own documented capacity.
  const tools = Array.from({ length: 240 }, (_, index) => ({
    id: 'user.' + index, name: 'User tool ' + index, description: 'A user host tool.',
    kind: 'host', target: 'user_tool_' + index,
  }))
  fs.writeFileSync(path.join(directory, 'combined.json'), JSON.stringify({ version: 3, tools, groups: [] }))
  const loaded = loadToolIndex({ userFile: 'catalogs/combined.json' })
  assert.equal(loaded.sourceCount, 2)
  assert.equal(loaded.entries.length, 17 + 240)
  assert.equal(loaded.entries.filter(entry => entry.source === 'user').length, 240)
}))
report('tool-index')
