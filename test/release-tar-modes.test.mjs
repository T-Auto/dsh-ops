import fs from 'node:fs'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { tar, UNIX_WORKERS, fixUnixWorkerModes, checkUnixWorkerModes } from '../scripts/lib/build/tar-modes.js'
import { packDirectory, writeReleaseRecords } from '../scripts/lib/build/pack.js'
import { bundledNpmCli, sha256File } from '../scripts/lib/build/util.js'
import { stepCheck } from '../scripts/lib/build/check.js'
import { copyFixtureModules, stageFixtureNiubashPackage } from './lib/niubash-distribution-fixture.mjs'
import { NIUBASH_PACKAGE_PATH } from '../lib/cli/niubash-payload.js'
import { pathToFileURL } from 'node:url'

await test('npm CLI resolver finds the bundled npm under the Node distribution lib tree', () => withTempDir('npm-resolver', root => {
  const node = path.join(root, 'bin', 'node')
  const unix = path.join(root, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const adjacent = path.join(root, 'bin', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const lifecycle = path.join(root, 'custom', 'npm-cli.js')
  const make = file => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '') }
  assert.equal(bundledNpmCli(node, ''), undefined)
  make(lifecycle)
  assert.equal(bundledNpmCli(node, lifecycle), lifecycle)
  make(unix)
  assert.equal(bundledNpmCli(node, lifecycle), unix)
  make(adjacent)
  assert.equal(bundledNpmCli(node, lifecycle), adjacent)
}))

const names = [...UNIX_WORKERS, 'package/runtime/win32-x64/dsh-ops-worker.exe', 'package/docs/中文.txt']
function archive(file, entries = names.map(name => ({ path: name }))) {
  const blocks = []
  for (const { body: content, ...entry } of entries) {
    const body = content === undefined ? Buffer.from([0, 255, 1, 2, 3, 10, 128]) : Buffer.from(content)
    const header = new tar.Header({ mode: 0o644, uid: 12, gid: 34, size: body.length,
      mtime: new Date(123456000), type: 'File', ...entry })
    header.encode()
    blocks.push(header.block, body, Buffer.alloc(512 - body.length))
  }
  fs.writeFileSync(file, gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])))
}

await test('0644 input becomes 0755 only for three Unix workers; every other tar byte survives', () =>
  withTempDir('tar-modes', async root => {
    const file = path.join(root, 'input.tgz')
    archive(file)
    await assert.rejects(checkUnixWorkerModes(file), /0755/u)
    const before = gunzipSync(fs.readFileSync(file))
    await fixUnixWorkerModes(file)
    await checkUnixWorkerModes(file)
    const after = gunzipSync(fs.readFileSync(file))
    assert.equal(after.length, before.length)
    for (let i = 0; i < 3; i++) {
      const offset = i * 1024
      assert.equal(new tar.Header(after.subarray(offset, offset + 512)).mode, 0o755)
      before.copy(after, offset + 100, offset + 100, offset + 108)
      before.copy(after, offset + 148, offset + 148, offset + 156)
    }
    assert.deepEqual(after, before)
    const fixed = fs.readFileSync(file)
    await fixUnixWorkerModes(file)
    assert.deepEqual(fs.readFileSync(file), fixed, 'repair must be idempotent')
  }))

await test('reject missing targets, duplicates, unknown runtime, traversal, links and corrupt archives without replacing input', () =>
  withTempDir('tar-invalid', async root => {
    const entries = names.map(name => ({ path: name }))
    const variants = [entries.slice(1), [...entries, entries[0]],
      [...entries, { path: 'package/runtime/linux-arm64/dsh-ops-worker' }],
      [...entries, { path: 'package/../escape' }],
      entries.map((e, i) => i === 0 ? { ...e, type: 'SymbolicLink', linkpath: 'elsewhere' } : e)]
    for (const variant of variants) {
      const file = path.join(root, 'bad.tgz')
      archive(file, variant)
      const before = fs.readFileSync(file)
      await assert.rejects(fixUnixWorkerModes(file))
      assert.deepEqual(fs.readFileSync(file), before)
    }
    const file = path.join(root, 'truncated.tgz')
    fs.writeFileSync(file, Buffer.from('not gzip'))
    await assert.rejects(fixUnixWorkerModes(file))
  }))

await test('actual npm pack hashes, provenance and SHA256SUMS describe repaired bytes', () =>
  withTempDir('tar-pack', async root => {
    const stage = path.join(root, 'stage')
    const dist = path.join(root, 'dist')
    fs.mkdirSync(stage)
    fs.mkdirSync(dist)
    fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({name:'dsh-ops',version:'0.0.0',type:'module',files:['runtime','lib']}))
    stageFixtureNiubashPackage(path.join(stage, NIUBASH_PACKAGE_PATH))
    copyFixtureModules(stage)
    for (const name of names.slice(0, 4)) {
      const file = path.join(stage, name.slice('package/'.length))
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'worker bytes', {mode:0o644})
    }
    const packed = await packDirectory(stage, dist)
    await checkUnixWorkerModes(packed.path)
    const extracted = path.join(root, 'unpacked')
    fs.mkdirSync(extracted)
    await tar.x({ file: packed.path, cwd: extracted, strict: true })
    const consumer = path.join(extracted, 'package')
    const { NIUBASH_HOME_PATH, verifyNiubashPackageDir, verifyNiubashTree } = await import(pathToFileURL(path.join(consumer, 'lib/cli/niubash-payload.js')).href)
    const { prepareNiubash, selectNiubash } = await import(pathToFileURL(path.join(consumer, 'lib/niubash/runtime.js')).href)
    const executable = verifyNiubashPackageDir(path.join(consumer, NIUBASH_PACKAGE_PATH))
    assert.equal(selectNiubash(executable), executable, 'selection names the packaged payload')
    const signal = new AbortController().signal
    const dshHome = path.join(root, 'dsh-home')
    fs.mkdirSync(dshHome)
    const savedHome = process.env.DSH_HOME
    // macOS aliases /var to /private/var; use a physical DSH_HOME under root so no-link ancestor checks pass.
    process.env.DSH_HOME = dshHome
    try {
      const prepared = await prepareNiubash(executable, '', signal)
      const expectedHomeExe = path.join(dshHome, NIUBASH_HOME_PATH, 'niu.exe')
      assert.equal(prepared.file, expectedHomeExe, 'archive layout extracts into DSH_HOME on first prepare')
      assert.equal((await prepareNiubash(executable, '', signal)).file, prepared.file, 'later commands reuse the extracted tree')
      assert.equal(verifyNiubashTree(path.dirname(prepared.file)), prepared.file)
    } finally {
      if (savedHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = savedHome
    }
    assert.equal(packed.sha256, await sha256File(packed.path))
    assert.equal(packed.bytes, fs.statSync(packed.path).size)
    await writeReleaseRecords({dist, packages:[], plan:{mainTarball:packed.path,
      mainTarballSha256:packed.sha256,mainTarballBytes:packed.bytes}}, [])
    const provenance = JSON.parse(fs.readFileSync(path.join(dist, 'provenance.json')))
    assert.equal(provenance.mainPackage.tarballSha256, packed.sha256)
    assert.equal(provenance.mainPackage.bytes, packed.bytes)
    assert.equal(fs.readFileSync(path.join(dist, 'SHA256SUMS'), 'utf8'), packed.sha256 + '  ' + packed.tarball + '\n')
  }))

await test('release check rejects 0644 even when SHA256SUMS matches the bad artifact', () =>
  withTempDir('tar-gate', async dist => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)))
    const name = manifest.name + '-' + manifest.version + '.tgz'
    const file = path.join(dist, name)
    archive(file)
    fs.writeFileSync(path.join(dist, 'SHA256SUMS'), await sha256File(file) + '  ' + name + '\n')
    const output = []
    const log = console.log
    console.log = (...args) => output.push(args.join(' '))
    try {
      assert.ok(await stepCheck({dist,packages:[]}) > 0)
    } finally { console.log = log }
    assert.ok(output.some(line => line.includes('MISSING modes') && line.includes('0755')), output.join('\n'))
  }))

await test('release check rejects packed JS drift even when SHA256SUMS matches the tarball', () =>
  withTempDir('js-gate', async dist => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)))
    const name = manifest.name + '-' + manifest.version + '.tgz'
    const publishDir = path.join(dist, 'publish', `${manifest.name}-${manifest.version}`)
    fs.mkdirSync(path.join(publishDir, 'lib'), { recursive: true })
    delete manifest.private
    fs.writeFileSync(path.join(publishDir, 'package.json'), JSON.stringify(manifest))
    const js = 'export const ok = true\n'
    fs.writeFileSync(path.join(publishDir, 'lib', 'index.js'), js)
    const file = path.join(dist, name)
    const entries = [...names.map(entry => ({ path: entry })), { path: 'package/lib/index.js', body: js }]
    archive(file, entries)
    await fixUnixWorkerModes(file)
    const context = { dist, packages: [], tarballs: {}, backend: 'git-bash' }
    await writeReleaseRecords(context, [])
    const output = []
    const log = console.log
    console.log = (...args) => output.push(args.join(' '))
    try {
      assert.equal(await stepCheck(context), 0, output.join('\n'))
      archive(file, entries.map(entry => entry.path === 'package/lib/index.js'
        ? { ...entry, body: 'export const ox = true\n' } : entry))
      await fixUnixWorkerModes(file)
      await writeReleaseRecords(context, [])
      assert.ok(await stepCheck(context) > 0)
    } finally { console.log = log }
    assert.ok(output.some(line => line.includes('MISSING js-integrity') && line.includes('sha256 mismatch')), output.join('\n'))
    fs.rmSync(publishDir, { recursive: true, force: true })
    const missingOutput = []
    console.log = (...args) => missingOutput.push(args.join(' '))
    try {
      assert.ok(await stepCheck(context) > 0)
    } finally { console.log = log }
    assert.ok(missingOutput.some(line => line.includes('MISSING js-integrity') && line.includes('cannot verify packed JS')), missingOutput.join('\n'))
  }))

report('release-tar-modes')
