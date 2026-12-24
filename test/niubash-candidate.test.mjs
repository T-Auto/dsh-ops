/**
 * Real-input regression for the offline Niubash lightweight-entry candidate.
 *
 * Inputs are explicit and never synthesized for a passing result: the frozen official archive
 * comes from DSH_OPS_NIUBASH_ARCHIVE and the reviewed launcher artifact from
 * DSH_OPS_NIUBASH_LAUNCHER. The standard gate does not provide the launcher artifact, so the
 * input-dependent checks print an explicit note instead of claiming a verified candidate when
 * either input is absent. Negative cases mutate the genuinely staged candidate tree and restore
 * it; no binary is faked to stand in for a candidate that would otherwise verify.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { assert, test, report, withTempDir, scenarioDir, PACKAGE_ROOT } from './lib/harness.mjs'
import {
  NIUBASH_GENERATED_FACES, NIUBASH_PACKAGE_PATH, NIUBASH_PIN, NIUBASH_RECEIPT, verifyNiubashTree,
} from '../lib/cli/niubash-payload.js'
import {
  LAUNCHER_CANDIDATE_ARTIFACT, LAUNCHER_CANDIDATE_SOURCE, LAUNCHER_CANDIDATE_TRUST,
} from '../bin/lib/niubash-launcher-candidate.mjs'
import {
  checkNiubashCandidateTarball, stageNiubashCandidate, verifyNiubashCandidateTree,
} from '../scripts/lib/build/niubash-candidate.mjs'
import { checkNiubashTarball } from '../scripts/lib/build/niubash-tar.mjs'
import { tar } from '../scripts/lib/build/tar-modes.js'

const archive = process.env.DSH_OPS_NIUBASH_ARCHIVE
const launcher = process.env.DSH_OPS_NIUBASH_LAUNCHER
const note = '  note: real candidate checks need explicit DSH_OPS_NIUBASH_ARCHIVE and '
  + 'DSH_OPS_NIUBASH_LAUNCHER; not run here'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

let fixture
if (archive && launcher) {
  const scenario = scenarioDir('niubash-candidate')
  const packRoot = path.join(scenario, 'pack')
  fs.mkdirSync(path.join(packRoot, path.dirname(NIUBASH_PACKAGE_PATH)), { recursive: true })
  const candidateTree = path.join(packRoot, NIUBASH_PACKAGE_PATH)
  const staged = stageNiubashCandidate({ archive, launcher, target: candidateTree })
  const treeFile = name => path.join(candidateTree, name)
  const launcherBytes = fs.readFileSync(launcher)
  const winuxcmdName = 'winuxcmd/usr/bin/winuxcmd.exe'
  const winuxcmdBytes = fs.readFileSync(treeFile(winuxcmdName))
  fixture = { scenario, packRoot, candidateTree, staged, treeFile, launcherBytes, winuxcmdName, winuxcmdBytes }
}

await test('stage writes the frozen originals and 176 reviewed launcher faces without copying the engine', () => {
  if (!fixture) { console.log(note); return }
  const { candidateTree, staged, treeFile, launcherBytes, winuxcmdName, winuxcmdBytes } = fixture
  assert.equal(staged.target, candidateTree)
  assert.equal(staged.members, 340)
  assert.equal(staged.generated, 176)
  assert.equal(NIUBASH_GENERATED_FACES.length, 176)
  assert.equal(staged.launcher.sha256, LAUNCHER_CANDIDATE_ARTIFACT.sha256)
  assert.equal(staged.launcher.bytes, LAUNCHER_CANDIDATE_ARTIFACT.bytes)
  assert.equal(verifyNiubashCandidateTree(candidateTree), treeFile(NIUBASH_PIN.executable))

  assert.equal(launcherBytes.byteLength, LAUNCHER_CANDIDATE_ARTIFACT.bytes)
  assert.equal(sha256(launcherBytes), LAUNCHER_CANDIDATE_ARTIFACT.sha256)
  assert.equal(sha256(winuxcmdBytes), NIUBASH_PIN.files[winuxcmdName])
  assert.equal(winuxcmdBytes.equals(launcherBytes), false, 'the engine and launcher are different bytes')

  for (const name of NIUBASH_GENERATED_FACES) {
    const bytes = fs.readFileSync(treeFile(name))
    assert.equal(bytes.byteLength, LAUNCHER_CANDIDATE_ARTIFACT.bytes, name)
    assert.equal(bytes.equals(launcherBytes), true, `${name} must carry the reviewed launcher bytes`)
    assert.equal(bytes.equals(winuxcmdBytes), false, `${name} must not carry a winuxcmd.exe copy`)
  }
  for (const name of ['niu.exe', 'winuxcmd/usr/bin/env.exe', 'winuxcmd/opt/gawk/awk.exe',
    'winuxcmd/opt/niugit/mingw64/bin/git.exe']) {
    assert.equal(sha256(fs.readFileSync(treeFile(name))), NIUBASH_PIN.files[name], name)
  }

  const receipt = JSON.parse(fs.readFileSync(treeFile(NIUBASH_RECEIPT), 'utf8'))
  assert.equal(Object.keys(receipt.files).length, 340)
  assert.equal(Object.keys(receipt.sizes).length, 340)
  assert.equal(receipt.candidate.kind, LAUNCHER_CANDIDATE_TRUST.kind)
  assert.equal(receipt.candidate.pinned, false)
  assert.equal(receipt.candidate.source.sha256, LAUNCHER_CANDIDATE_SOURCE.sha256)
  assert.equal(receipt.candidate.artifact.sha256, LAUNCHER_CANDIDATE_ARTIFACT.sha256)
  assert.equal(receipt.candidate.artifact.bytes, LAUNCHER_CANDIDATE_ARTIFACT.bytes)
  const face = NIUBASH_GENERATED_FACES[0]
  assert.equal(receipt.files[face], LAUNCHER_CANDIDATE_ARTIFACT.sha256)
  assert.equal(receipt.sizes[face], LAUNCHER_CANDIDATE_ARTIFACT.bytes)
  assert.equal(receipt.files[winuxcmdName], NIUBASH_PIN.files[winuxcmdName])
  assert.equal(receipt.sizes[winuxcmdName], NIUBASH_PIN.sizes[winuxcmdName])

  assert.throws(() => verifyNiubashTree(candidateTree),
    /Niubash tree checksum mismatch|Unsafe Niubash tree member|checksum/u,
    'the ordinary release tree check must not accept the candidate layout')
})

await test('stage verifies before creating the target and refuses overwrite, links and formal outputs',
  () => withTempDir('niubash-candidate-refusals', dir => {
    if (!fixture) { console.log(note); return }
    const { launcherBytes } = fixture
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    const existing = path.join(dir, 'existing')
    fs.mkdirSync(existing)
    fs.writeFileSync(path.join(existing, 'sentinel.txt'), 'keep')
    assert.throws(() => stageNiubashCandidate({ archive, launcher, target: existing }), /already exists/u)
    assert.deepEqual(fs.readdirSync(existing), ['sentinel.txt'], 'an existing target is never overwritten')

    const existingFile = path.join(dir, 'existing-file')
    fs.writeFileSync(existingFile, 'keep')
    assert.throws(() => stageNiubashCandidate({ archive, launcher, target: existingFile }), /already exists/u)
    assert.equal(fs.readFileSync(existingFile, 'utf8'), 'keep')

    const realDir = path.join(dir, 'real')
    fs.mkdirSync(realDir)
    const linkedTarget = path.join(dir, 'linked-target')
    fs.symlinkSync(realDir, linkedTarget, linkType)
    assert.throws(() => stageNiubashCandidate({ archive, launcher, target: linkedTarget }), /is a link/u)
    assert.throws(() => stageNiubashCandidate({ archive, launcher, target: path.join(linkedTarget, 'candidate') }), /is a link/u)
    assert.deepEqual(fs.readdirSync(realDir), [])

    const formalStage = path.join(PACKAGE_ROOT, 'dist', 'stage', 'niubash-candidate-test')
    const formalRuntime = path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH, 'candidate-test')
    assert.throws(() => stageNiubashCandidate({ archive, launcher, target: formalStage }), /formal build output/u)
    assert.throws(() => stageNiubashCandidate({ archive, launcher, target: formalRuntime }), /formal build output/u)
    assert.equal(fs.existsSync(formalStage), false)
    assert.equal(fs.existsSync(formalRuntime), false)

    const tampered = Buffer.from(launcherBytes)
    tampered[tampered.byteLength - 1] ^= 0xff
    const tamperedLauncher = path.join(dir, 'tampered-launcher.exe')
    fs.writeFileSync(tamperedLauncher, tampered)
    const rejectedLauncherTarget = path.join(dir, 'rejected-launcher')
    assert.throws(() => stageNiubashCandidate({ archive, launcher: tamperedLauncher, target: rejectedLauncherTarget }),
      /sha256|does not match|artifact/u)
    assert.equal(fs.existsSync(rejectedLauncherTarget), false, 'a rejected launcher creates no target')

    const wrongArchive = path.join(PACKAGE_ROOT, 'native', 'niubash-launcher', 'launcher.cpp')
    const rejectedArchiveTarget = path.join(dir, 'rejected-archive')
    assert.throws(() => stageNiubashCandidate({ archive: wrongArchive, launcher, target: rejectedArchiveTarget }),
      /Niubash archive checksum\/size mismatch/u)
    assert.equal(fs.existsSync(rejectedArchiveTarget), false, 'a rejected archive creates no target')

    assert.throws(() => stageNiubashCandidate({
      archive: path.join(dir, 'missing-archive'), launcher, target: path.join(dir, 'missing-archive-target'),
    }), /Niubash archive not found/u)
    assert.throws(() => stageNiubashCandidate({
      archive, launcher: path.join(dir, 'missing-launcher'), target: path.join(dir, 'missing-launcher-target'),
    }), /Niubash launcher candidate not found/u)
  }))

await test('candidate verification rejects missing, extra, linked, misplaced, tampered and mixed layouts', () => {
  if (!fixture) { console.log(note); return }
  const { candidateTree, scenario, treeFile, winuxcmdBytes } = fixture
  const verify = () => verifyNiubashCandidateTree(candidateTree)
  const face = NIUBASH_GENERATED_FACES[0]
  const facePath = treeFile(face)
  const faceBytes = fs.readFileSync(facePath)
  const originalName = 'README.md'
  const originalPath = treeFile(originalName)
  const originalBytes = fs.readFileSync(originalPath)
  const receiptPath = treeFile(NIUBASH_RECEIPT)
  const receiptText = fs.readFileSync(receiptPath, 'utf8')

  // Missing member.
  fs.unlinkSync(facePath)
  try { assert.throws(verify, /Incomplete Niubash candidate payload/u) } finally {
    fs.writeFileSync(facePath, faceBytes, { flag: 'wx' })
  }

  // Missing receipt.
  fs.unlinkSync(receiptPath)
  try { assert.throws(verify, /Missing Niubash candidate receipt/u) } finally {
    fs.writeFileSync(receiptPath, receiptText, { flag: 'wx' })
  }

  // Extra member with the pinned launcher bytes at an unlisted face path.
  const extra = treeFile('winuxcmd/usr/bin/extra.exe')
  fs.writeFileSync(extra, faceBytes, { flag: 'wx' })
  try { assert.throws(verify, /Unexpected Niubash candidate member/u) } finally { fs.unlinkSync(extra) }

  // Extra directory.
  const extraDir = treeFile('unlisted-directory')
  fs.mkdirSync(extraDir)
  try { assert.throws(verify, /Unknown Niubash candidate directory/u) } finally { fs.rmdirSync(extraDir) }

  // A linked directory (junction on Windows) instead of the plain pinned directory.
  const assets = treeFile('assets')
  const assetsAside = path.join(scenario, 'assets-aside')
  fs.renameSync(assets, assetsAside)
  let linked = false
  try {
    fs.symlinkSync(assetsAside, assets, process.platform === 'win32' ? 'junction' : 'dir')
    linked = true
    assert.throws(verify, /Unsafe Niubash candidate member|is a link/u)
  } finally {
    if (linked) fs.unlinkSync(assets)
    fs.renameSync(assetsAside, assets)
  }

  // A hardlinked face carries the right bytes but is still a link, not an independent entry.
  const secondFace = NIUBASH_GENERATED_FACES[1]
  const secondFacePath = treeFile(secondFace)
  fs.unlinkSync(secondFacePath)
  fs.linkSync(facePath, secondFacePath)
  try {
    assert.throws(verify, /Linked Niubash candidate member/u, 'a hardlinked face must be refused')
  } finally {
    fs.unlinkSync(secondFacePath)
    fs.writeFileSync(secondFacePath, faceBytes, { flag: 'wx' })
  }

  // A real member copied to a path outside the inventory.
  const misplaced = treeFile('winuxcmd/bin/README.md')
  fs.writeFileSync(misplaced, originalBytes, { flag: 'wx' })
  try { assert.throws(verify, /Unexpected Niubash candidate member/u) } finally { fs.unlinkSync(misplaced) }

  // Same-size tampering of an upstream member.
  const tamperedOriginal = Buffer.from(originalBytes)
  tamperedOriginal[0] ^= 0xff
  fs.writeFileSync(originalPath, tamperedOriginal)
  try { assert.throws(verify, /Niubash candidate checksum mismatch/u) } finally { fs.writeFileSync(originalPath, originalBytes) }

  // Same-size tampering of a launcher face.
  const tamperedFace = Buffer.from(faceBytes)
  tamperedFace[tamperedFace.byteLength - 1] ^= 0xff
  fs.writeFileSync(facePath, tamperedFace)
  try { assert.throws(verify, /Niubash candidate checksum mismatch/u) } finally { fs.writeFileSync(facePath, faceBytes) }

  // Mixed layout: one face carries the engine bytes instead of the launcher bytes.
  fs.writeFileSync(facePath, winuxcmdBytes)
  try {
    assert.throws(verify, /Niubash candidate size mismatch|checksum mismatch/u,
      'a mixed release/candidate layout must be refused')
  } finally { fs.writeFileSync(facePath, faceBytes) }

  // A receipt that would describe another inventory is rejected even when the bytes are intact.
  const tamperedReceipt = JSON.parse(receiptText)
  tamperedReceipt.files[face] = '0'.repeat(64)
  fs.writeFileSync(receiptPath, `${JSON.stringify(tamperedReceipt, null, 2)}\n`)
  try { assert.throws(verify, /Invalid Niubash candidate receipt/u) } finally { fs.writeFileSync(receiptPath, receiptText) }

  assert.equal(verify(), treeFile(NIUBASH_PIN.executable), 'every mutation was restored')
})

await test('candidate tarball check accepts the real package; release check still rejects it', () => {
  if (!fixture) { console.log(note); return }
  const { scenario, packRoot } = fixture
  const tarball = path.join(scenario, 'niubash-candidate.tgz')
  tar.c({ file: tarball, gzip: true, sync: true, cwd: packRoot, prefix: 'package' }, [NIUBASH_PACKAGE_PATH])
  checkNiubashCandidateTarball(tarball)
  assert.throws(() => checkNiubashTarball(tarball), /Niubash/u,
    'the ordinary release package check must not accept the candidate layout')
})

await test('candidate tarball check rejects unknown members and a missing receipt', () =>
  withTempDir('niubash-candidate-tar-negatives', dir => {
    // Negative-only tiny package fixtures: text stands in for bytes and is never accepted.
    const small = path.join(dir, 'small-package')
    fs.mkdirSync(path.join(small, 'runtime/win32-x64/niubash/winuxcmd/bin'), { recursive: true })
    fs.writeFileSync(path.join(small, 'runtime/win32-x64/niubash/winuxcmd/bin/misplaced.exe'), 'not pinned bytes')
    const extraTarball = path.join(dir, 'small-extra.tgz')
    tar.c({ file: extraTarball, gzip: true, sync: true, cwd: small, prefix: 'package' }, ['runtime'])
    assert.throws(() => checkNiubashCandidateTarball(extraTarball),
      /Unexpected packed Niubash candidate member: winuxcmd\/bin\/misplaced\.exe/u)

    const empty = path.join(dir, 'empty-package')
    fs.mkdirSync(empty)
    fs.writeFileSync(path.join(empty, 'package.json'), '{}')
    const missingTarball = path.join(dir, 'missing-receipt.tgz')
    tar.c({ file: missingTarball, gzip: true, sync: true, cwd: empty, prefix: 'package' }, ['package.json'])
    assert.throws(() => checkNiubashCandidateTarball(missingTarball), /Missing packed Niubash candidate receipt/u)
  }))

report('niubash-candidate')
