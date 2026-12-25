/** Targeted assertions for the manual Niubash packaging-size comparison tool. */
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { assert, report, test, withTempDir } from './lib/harness.mjs'
import { NIUBASH_GENERATED_FACES, NIUBASH_PACKAGE_PATH, NIUBASH_PIN, NIUBASH_RECEIPT } from '../lib/cli/niubash-payload.js'
import { NIUBASH_WINUXCMD } from '../lib/niubash/faces.js'
import { MAX_LAUNCHER_BYTES, sha256 } from '../bin/lib/niubash-launcher-build.mjs'
import { syntheticNiubashTree } from './lib/niubash-distribution-fixture.mjs'
import {
  assertGeneratedFaceLayout, buildLayoutEntries, createTarGzipStream, deriveLogicalBytes, measureTarGzip,
  normalizeExpectedDigest, parseOptions, runCli, verifyLauncherInput, verifyTreeInput,
} from './manual/niubash-pack-compare.mjs'

function peImage({ size = 1024, machine = 0x8664, magic = 0x20b, dll = false } = {}) {
  const bytes = Buffer.alloc(Math.max(size, 0x100))
  bytes.write('MZ', 0, 'latin1')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.write('PE\0\0', 0x80, 'latin1')
  bytes.writeUInt16LE(machine, 0x84)
  bytes.writeUInt16LE(1, 0x86)
  bytes.writeUInt16LE(0xf0, 0x94)
  bytes.writeUInt16LE(0x0002 | (dll ? 0x2000 : 0), 0x96)
  bytes.writeUInt16LE(magic, 0x98)
  return bytes
}

function collect(stream) {
  return new Promise((resolve, reject) => {
    const chunks = []
    stream.on('data', chunk => chunks.push(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

/** Minimal reader for the fixed-metadata ustar stream this tool emits. */
function parseRegularTar(tar) {
  const entries = []
  const field = (header, start, end) => header.subarray(start, end).toString('ascii').replace(/\0.*$/su, '').trim()
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) {
      assert.equal(tar.subarray(offset).every(byte => byte === 0), true, 'only zero terminator blocks follow')
      return entries
    }
    assert.equal(header.subarray(257, 262).toString('ascii'), 'ustar')
    assert.equal(header.subarray(263, 265).toString('ascii'), '00')
    assert.equal(header[156], 0x30, 'regular-file typeflag')
    assert.equal(header.subarray(100, 108).toString('ascii'), '0000644\0')
    assert.equal(header.subarray(136, 148).toString('ascii'), '00000000000\0')
    const storedChecksum = field(header, 148, 156)
    assert.match(storedChecksum, /^[0-7]{6}$/u)
    let checksum = 0
    for (let index = 0; index < 512; index += 1) {
      checksum += index >= 148 && index < 156 ? 0x20 : header[index]
    }
    assert.equal(Number.parseInt(storedChecksum, 8), checksum)
    const name = field(header, 0, 100)
    const prefix = field(header, 345, 500)
    const fullName = prefix === '' ? name : `${prefix}/${name}`
    const size = Number.parseInt(field(header, 124, 136), 8)
    const data = tar.subarray(offset + 512, offset + 512 + size)
    assert.equal(data.length, size)
    entries.push({ name: fullName, size, data })
    offset += 512 + Math.ceil(size / 512) * 512
  }
  throw new Error('missing ustar terminator')
}

await test('logical bytes derive from the loaded pin and generated set without replacing upstream members', () => {
  const launcherSize = 4096
  const derived = deriveLogicalBytes(launcherSize)
  const pinnedBytes = Object.values(NIUBASH_PIN.sizes).reduce((total, size) => total + size, 0)
  const winuxcmdSize = NIUBASH_PIN.sizes[NIUBASH_WINUXCMD]
  assert.equal(derived.pinnedFileCount, Object.keys(NIUBASH_PIN.files).length)
  assert.equal(derived.pinnedBytes, pinnedBytes)
  assert.equal(derived.winuxcmdSize, winuxcmdSize)
  assert.equal(derived.faceCount, NIUBASH_GENERATED_FACES.length)
  assert.equal(derived.currentBytes, pinnedBytes + NIUBASH_GENERATED_FACES.length * winuxcmdSize)
  assert.equal(derived.candidateBytes, pinnedBytes + NIUBASH_GENERATED_FACES.length * launcherSize)
  assert.equal(derived.savedBytes, derived.currentBytes - derived.candidateBytes)
  assert.equal(derived.faceCount, derived.currentFaceBytes / winuxcmdSize)
  // The upstream env face is packaged by the pin itself and must never become a generated face.
  assert.equal(Object.hasOwn(NIUBASH_PIN.files, 'winuxcmd/usr/bin/env.exe'), true)
  assert.equal(NIUBASH_GENERATED_FACES.includes('winuxcmd/usr/bin/env.exe'), false)
  assert.equal(derived.upstreamMembers.includes('winuxcmd/usr/bin/env.exe'), true)
  for (const face of NIUBASH_GENERATED_FACES) assert.equal(Object.hasOwn(NIUBASH_PIN.files, face), false)
  assert.throws(() => deriveLogicalBytes(0), /positive integer/u)
  assert.throws(() => deriveLogicalBytes(1.5), /positive integer/u)
})

await test('options are exact and refuse missing, unknown, duplicate, empty and combined help arguments', () => {
  assert.deepEqual(parseOptions(['--help']), { help: true })
  assert.throws(() => parseOptions(['--help', '--tree', 'D:\\tree']), /alone/u)
  assert.throws(() => parseOptions([]), /missing required/u)
  const valid = ['--tree', 'D:\\tree', '--launcher', 'D:\\launcher.exe',
    '--winuxcmd-sha256', 'a'.repeat(64), '--launcher-sha256', 'b'.repeat(64)]
  const parsed = parseOptions(valid)
  assert.equal(parsed.tree, 'D:\\tree')
  assert.equal(parsed.launcher, 'D:\\launcher.exe')
  assert.equal(parsed.winuxcmdSha256, 'a'.repeat(64))
  assert.equal(parsed.launcherSha256, 'b'.repeat(64))
  assert.throws(() => parseOptions([...valid, '--extra', 'x']), /unknown argument/u)
  assert.throws(() => parseOptions([...valid.slice(0, 2), '--tree', 'D:\\two', ...valid.slice(2)]), /duplicate option/u)
  assert.throws(() => parseOptions(['--tree', '', ...valid.slice(2)]), /missing value/u)
  assert.throws(() => parseOptions(['--tree', '--launcher', ...valid.slice(2)]), /missing value/u)
  assert.equal(normalizeExpectedDigest('A'.repeat(64), '--launcher-sha256'), 'a'.repeat(64))
  assert.throws(() => normalizeExpectedDigest('z'.repeat(64), '--launcher-sha256'), /64 hexadecimal/u)
  assert.throws(() => normalizeExpectedDigest('a'.repeat(63), '--launcher-sha256'), /64 hexadecimal/u)
})

await test('launcher input must be an explicit x64 PE within 192 KiB and match the independent digest',
  () => withTempDir('pack-launcher', root => {
    assert.equal(MAX_LAUNCHER_BYTES, 192 * 1024)
    const bytes = peImage({ size: 4096 })
    const launcher = path.join(root, 'launcher.exe')
    fs.writeFileSync(launcher, bytes)
    const digest = sha256(bytes)
    const verified = verifyLauncherInput({ launcher, expectedSha256: digest.toUpperCase() })
    assert.equal(verified.size, bytes.length)
    assert.equal(verified.sha256, digest)
    assert.deepEqual(verified.pe, { format: 'PE32+', machine: 'x64' })
    assert.throws(() => verifyLauncherInput({ launcher, expectedSha256: '0'.repeat(64) }), /SHA-256 mismatch/u)
    const plainBytes = Buffer.from('not a PE')
    const plain = path.join(root, 'plain.exe')
    fs.writeFileSync(plain, plainBytes)
    assert.throws(() => verifyLauncherInput({ launcher: plain, expectedSha256: sha256(plainBytes) }), /PE|MZ/u)
    const bigBytes = peImage({ size: MAX_LAUNCHER_BYTES + 1 })
    const big = path.join(root, 'big.exe')
    fs.writeFileSync(big, bigBytes)
    assert.throws(() => verifyLauncherInput({ launcher: big, expectedSha256: sha256(bigBytes) }), /192 KiB/u)
    assert.throws(() => verifyLauncherInput({ launcher: path.join(root, 'missing.exe'), expectedSha256: digest }),
      /missing or inaccessible/u)
    assert.throws(() => verifyLauncherInput({ launcher: 'relative.exe', expectedSha256: digest }), /absolute path/u)
  }))

await test('a zero tree fails verification and generated-face overrides or missing faces are refused',
  () => withTempDir('pack-tree', root => {
    const tree = path.join(root, 'tree')
    syntheticNiubashTree(tree)
    // This comparison fixture models the historical layout where every generated face
    // matched winuxcmd.exe in size.
    const winuxcmd = path.join(tree, NIUBASH_WINUXCMD)
    for (const faceName of NIUBASH_GENERATED_FACES) {
      const target = path.join(tree, faceName)
      fs.rmSync(target)
      try { fs.linkSync(winuxcmd, target) } catch { fs.copyFileSync(winuxcmd, target) }
    }
    const layout = assertGeneratedFaceLayout(tree)
    assert.equal(layout.winuxcmdSize, NIUBASH_PIN.sizes[NIUBASH_WINUXCMD])
    assert.equal(layout.faces.length, NIUBASH_GENERATED_FACES.length)
    // Matching metadata alone is never enough: the zero-filled sparse tree fails the pin hashes.
    assert.throws(() => verifyTreeInput({ tree, expectedWinuxcmdSha256: NIUBASH_PIN.files[NIUBASH_WINUXCMD] }),
      /did not verify|checksum mismatch/u)
    // The caller's digest must be the frozen pin, not an arbitrary receipt-provided value.
    assert.throws(() => verifyTreeInput({ tree, expectedWinuxcmdSha256: 'f'.repeat(64) }), /frozen pin|non-pin/u)
    // Removing the hardlink before writing simulates a face overridden with different bytes.
    const face = path.join(tree, NIUBASH_GENERATED_FACES[0])
    fs.rmSync(face)
    fs.writeFileSync(face, 'override')
    assert.throws(() => assertGeneratedFaceLayout(tree), /entry override/u)
    fs.rmSync(face)
    assert.throws(() => assertGeneratedFaceLayout(tree), /face is missing/u)
    assert.throws(() => assertGeneratedFaceLayout(path.join(root, 'absent')), /missing or inaccessible/u)
  }))

await test('candidate replaces only generated faces and keeps pinned upstream members such as env unchanged',
  () => withTempDir('pack-layout', root => {
    const tree = path.join(root, 'tree')
    syntheticNiubashTree(tree)
    const winuxcmdBytes = Buffer.from('verified-winuxcmd-placeholder')
    const launcherBytes = Buffer.from('launcher')
    const receiptBytes = Buffer.from('{"version":1}\n')
    const common = { tree, winuxcmdBytes, launcherBytes, receiptBytes }
    const current = buildLayoutEntries({ ...common, layout: 'current' })
    const candidate = buildLayoutEntries({ ...common, layout: 'candidate' })
    const pinnedCount = Object.keys(NIUBASH_PIN.files).length
    assert.equal(current.length, pinnedCount + NIUBASH_GENERATED_FACES.length + 1)
    assert.equal(candidate.length, current.length)
    assert.deepEqual(current.map(entry => entry.name), candidate.map(entry => entry.name))
    assert.deepEqual(current.map(entry => entry.name), [...current.map(entry => entry.name)].sort())
    const prefix = `package/${NIUBASH_PACKAGE_PATH}/`
    const currentByName = new Map(current.map(entry => [entry.name, entry]))
    const candidateByName = new Map(candidate.map(entry => [entry.name, entry]))
    for (const face of NIUBASH_GENERATED_FACES) {
      const name = `${prefix}${face}`
      assert.equal(currentByName.get(name).size, winuxcmdBytes.length)
      assert.equal(currentByName.get(name).source.bytes, winuxcmdBytes)
      assert.equal(candidateByName.get(name).size, launcherBytes.length)
      assert.equal(candidateByName.get(name).source.bytes, launcherBytes)
    }
    const envName = `${prefix}winuxcmd/usr/bin/env.exe`
    assert.equal(currentByName.get(envName).source.kind, 'file')
    assert.equal(candidateByName.get(envName).source.kind, 'file')
    assert.equal(candidateByName.get(envName).source.file, currentByName.get(envName).source.file)
    assert.equal(candidateByName.get(envName).size, NIUBASH_PIN.sizes['winuxcmd/usr/bin/env.exe'])
    assert.equal(candidateByName.get(envName).source.expectedSha256, NIUBASH_PIN.files['winuxcmd/usr/bin/env.exe'])
    assert.equal(currentByName.get(`${prefix}${NIUBASH_RECEIPT}`).source.bytes, receiptBytes)
    assert.throws(() => buildLayoutEntries({ ...common, layout: 'other' }), /unknown layout/u)
  }))

await test('streaming tar.gz emits deterministic independent regular ustar files without writing a copy', async () => {
  const body = Buffer.from(Array.from({ length: 2048 }, (_, index) => (index * 131 + 17) % 251))
  const launcherBytes = Buffer.from('small-launcher')
  const receiptBytes = Buffer.from('{"version":1}\n')
  const prefix = `package/${NIUBASH_PACKAGE_PATH}/`
  const longName = `${prefix}winuxcmd/opt/niugit/mingw64/share/git-core/templates/hooks/sendemail-validate.sample`
  assert.equal(Buffer.byteLength(longName) > 100, true, 'the fixture must exercise the ustar prefix field')
  const baseEntries = [
    { name: longName, size: body.length, source: { kind: 'bytes', bytes: body } },
    { name: `${prefix}${NIUBASH_WINUXCMD}`, size: body.length, source: { kind: 'bytes', bytes: body } },
    { name: `${prefix}${NIUBASH_RECEIPT}`, size: receiptBytes.length, source: { kind: 'bytes', bytes: receiptBytes } },
  ]
  const faceName = `${prefix}winuxcmd/usr/bin/true.exe`
  const currentEntries = [...baseEntries,
    { name: faceName, size: body.length, source: { kind: 'bytes', bytes: body } }]
  const candidateEntries = [...baseEntries,
    { name: faceName, size: launcherBytes.length, source: { kind: 'bytes', bytes: launcherBytes } }]

  const gzBuffer = await collect(createTarGzipStream(currentEntries))
  const parsed = parseRegularTar(gunzipSync(gzBuffer))
  assert.equal(parsed.length, currentEntries.length)
  for (const expected of currentEntries) {
    const found = parsed.find(entry => entry.name === expected.name)
    assert.ok(found, `missing ${expected.name}`)
    assert.equal(found.size, expected.size)
    assert.equal(found.data.equals(expected.source.bytes), true)
  }
  assert.ok(parsed.some(entry => entry.name === longName), 'long ustar path reconstructs through prefix/name')

  const current = await measureTarGzip(currentEntries)
  const candidate = await measureTarGzip(candidateEntries)
  assert.equal(current.tarBytes, 1024 + currentEntries.reduce((total, entry) =>
    total + 512 + Math.ceil(entry.size / 512) * 512, 0))
  assert.equal(current.gzipBytes, gzBuffer.length)
  assert.equal(candidate.gzipBytes < current.gzipBytes, true, 'candidate simulated tar.gz must be smaller')
  assert.equal((await measureTarGzip(currentEntries)).gzipBytes, current.gzipBytes, 'streaming is deterministic')

  assert.throws(() => createTarGzipStream([...currentEntries, currentEntries[0]]), /duplicate/u)
  assert.throws(() => createTarGzipStream([{ name: '../escape', size: 0, source: { kind: 'bytes', bytes: Buffer.alloc(0) } }]),
    /invalid tar member name/u)
  assert.throws(() => createTarGzipStream([{ name: 'a', size: 1, source: { kind: 'bytes', bytes: Buffer.alloc(2) } }]),
    /size mismatch/u)
})

await test('no measurement is reported without real verified inputs and help documents the tool',
  () => withTempDir('pack-cli', async root => {
    const tree = path.join(root, 'tree')
    syntheticNiubashTree(tree)
    const launcherBytes = peImage({ size: 2048 })
    const launcher = path.join(root, 'launcher.exe')
    fs.writeFileSync(launcher, launcherBytes)

    const logged = []
    const failed = []
    const codeMissing = await runCli([], { log: line => logged.push(line), error: line => failed.push(line) })
    assert.equal(codeMissing, 2)
    assert.match(failed.join('\n'), /missing required/u)
    assert.equal(logged.join('\n').includes('Result:'), false)

    logged.length = 0
    failed.length = 0
    const codeSynthetic = await runCli([
      '--tree', tree, '--launcher', launcher,
      '--winuxcmd-sha256', NIUBASH_PIN.files[NIUBASH_WINUXCMD],
      '--launcher-sha256', sha256(launcherBytes),
    ], { log: line => logged.push(line), error: line => failed.push(line) })
    assert.equal(codeSynthetic, 2)
    assert.match(failed.join('\n'), /REFUSED/u)
    assert.equal(logged.join('\n').includes('Result:'), false)

    const helpLines = []
    assert.equal(await runCli(['--help'], { log: line => helpLines.push(line), error: () => {} }), 0)
    assert.match(helpLines.join('\n'), /--tree/u)
    assert.match(helpLines.join('\n'), /not an npm pack result|offline, simulated/u)
  }))

await test('the tool is offline, read-only and documents the simulated npm difference', () => {
  const source = fs.readFileSync(new URL('./manual/niubash-pack-compare.mjs', import.meta.url), 'utf8')
  assert.match(source, /not an npm pack result/iu)
  assert.match(source, /SIMULATION CAVEAT/u)
  assert.match(source, /createGzip/u)
  assert.match(source, /verifyNiubashTree/u)
  assert.match(source, /assertLauncherArtifact/u)
  assert.match(source, /MAX_LAUNCHER_BYTES/u)
  assert.match(source, /NIUBASH_GENERATED_FACES/u)
  assert.match(source, /non-pin provenance receipts are not trust anchors/u)
  assert.doesNotMatch(source, /node:child_process|node:http|node:https|node:net/u)
  assert.doesNotMatch(source, /\b(?:spawn|execFile|execSync|fetch)\s*\(/u)
  assert.doesNotMatch(source, /writeFile|createWriteStream|copyFile|mkdtemp|rmSync|renameSync/u)
  assert.doesNotMatch(source, /Date\.now|Math\.random|randomUUID/u)
})

report('niubash-pack-compare')
