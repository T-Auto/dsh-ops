/**
 * #1340: the packed tarball is the shipped unit. Every JS member must be an
 * ordinary, non-empty file whose size and sha256 match the pre-pack tree, and
 * the archive must carry no hard-link members. These suites build small
 * archives with the same tar implementation npm packs with and check the
 * verifier's verdicts; they need no runtime and skip nothing.
 */

import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { tar } from '../scripts/lib/build/tar-modes.js'
import { checkPackedJsIntegrity } from '../scripts/lib/build/js-integrity.mjs'

const SOURCES = {
  'package.json': '{"name":"fixture","version":"0.0.0","type":"module"}',
  'lib/index.js': 'export const ok = true\n',
  'lib/util.mjs': 'export const util = 1\n',
  'bin/tool.cjs': 'module.exports = {}\n',
  // Empty on purpose: only JS members are held to the non-empty rule.
  'README.md': '',
}

/** Build a minimal gzipped tar from `{ path, body, ...header }` entries. */
function archive(file, entries) {
  const blocks = []
  for (const { body = '', ...header } of entries) {
    const payload = Buffer.from(body, 'utf8')
    const entry = new tar.Header({ mode: 0o644, uid: 0, gid: 0, mtime: new Date(123456000),
      type: 'File', size: payload.length, ...header })
    entry.encode()
    blocks.push(entry.block, payload, Buffer.alloc(512 - payload.length))
  }
  fs.writeFileSync(file, gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])))
}

const member = (name, body, header = {}) => ({ path: `package/${name}`, body, ...header })
const faithful = () => Object.keys(SOURCES).map(name => member(name, SOURCES[name]))

/** Write the pre-pack tree the archives are checked against. */
function stage(root) {
  const directory = path.join(root, 'stage')
  for (const [name, body] of Object.entries(SOURCES)) {
    const file = path.join(directory, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }
  return directory
}

await test('a faithful archive passes and counts every JS member', () => withTempDir('js-integrity-ok', async root => {
  const directory = stage(root)
  const file = path.join(root, 'fixture.tgz')
  archive(file, faithful())
  assert.equal(await checkPackedJsIntegrity(file, directory), 3)
}))

await test('a 0-byte JS member is rejected the way #1340 unpacked it', () => withTempDir('js-integrity-empty', async root => {
  const directory = stage(root)
  const file = path.join(root, 'empty.tgz')
  archive(file, faithful().map(entry => entry.path === 'package/lib/index.js' ? member('lib/index.js', '') : entry))
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /0 bytes/u)
}))

await test('JS bytes that differ from the pre-pack tree are rejected', () => withTempDir('js-integrity-digest', async root => {
  const directory = stage(root)
  const sameLength = path.join(root, 'digest.tgz')
  archive(sameLength, faithful().map(entry => entry.path === 'package/lib/index.js'
    ? member('lib/index.js', 'export const ox = true\n') : entry))
  await assert.rejects(() => checkPackedJsIntegrity(sameLength, directory), /sha256 mismatch/u)
  const otherLength = path.join(root, 'size.tgz')
  archive(otherLength, faithful().map(entry => entry.path === 'package/lib/index.js'
    ? member('lib/index.js', 'x\n') : entry))
  await assert.rejects(() => checkPackedJsIntegrity(otherLength, directory), /size mismatch/u)
}))

await test('a hard-link member is rejected even beside otherwise valid JS', () => withTempDir('js-integrity-link', async root => {
  const directory = stage(root)
  const file = path.join(root, 'linked.tgz')
  archive(file, [...faithful(), member('lib/alias.js', '', { type: 'Link', linkpath: 'package/lib/index.js' })])
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /hard-link member/u)
}))

await test('a JS member with no pre-pack source is rejected', () => withTempDir('js-integrity-orphan', async root => {
  const directory = stage(root)
  const file = path.join(root, 'orphan.tgz')
  archive(file, [...faithful(), member('lib/extra.js', 'export const extra = true\n')])
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /no pre-pack source/u)
}))

await test('an archive with no JS members is rejected', () => withTempDir('js-integrity-none', async root => {
  const directory = stage(root)
  const file = path.join(root, 'no-js.tgz')
  archive(file, [member('package.json', SOURCES['package.json']), member('README.md', '')])
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /no JS members/u)
}))

await test('a hard-link member outside package/ is rejected', () => withTempDir('js-integrity-link-outside', async root => {
  const directory = stage(root)
  const file = path.join(root, 'outside-link.tgz')
  archive(file, [...faithful(), { path: 'outside/alias.js', body: '', type: 'Link', linkpath: 'package/lib/index.js' }])
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /hard-link member/u)
}))

await test('a duplicate JS member is rejected', () => withTempDir('js-integrity-duplicate', async root => {
  const directory = stage(root)
  const file = path.join(root, 'duplicate.tgz')
  archive(file, [...faithful(), member('lib/index.js', SOURCES['lib/index.js'])])
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /duplicate member/u)
}))

await test('a traversal JS member path is rejected', () => withTempDir('js-integrity-traversal', async root => {
  const directory = stage(root)
  const file = path.join(root, 'traversal.tgz')
  archive(file, [...faithful(), { path: 'package/../escape.js', body: 'export const escape = true\n' }])
  await assert.rejects(() => checkPackedJsIntegrity(file, directory), /unsafe member path/u)
}))

await test('a corrupt archive is rejected', () => withTempDir('js-integrity-corrupt', async root => {
  const directory = stage(root)
  const file = path.join(root, 'corrupt.tgz')
  fs.writeFileSync(file, Buffer.from('not a gzip archive'))
  await assert.rejects(() => checkPackedJsIntegrity(file, directory))
}))

report('js-integrity')
