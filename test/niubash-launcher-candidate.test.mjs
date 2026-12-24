/** Independent byte pins for the reviewed offline Niubash launcher candidate. The artifact is not
 * committed, so this suite proves rejection of every substitute but never fabricates a passing
 * artifact. Genuine success is asserted only for the source bytes present in this checkout. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'
import { createLauncherProvenance, sha256 } from '../bin/lib/niubash-launcher-build.mjs'
import {
  LAUNCHER_CANDIDATE_ARTIFACT, LAUNCHER_CANDIDATE_REPORT, LAUNCHER_CANDIDATE_SOURCE,
  LAUNCHER_CANDIDATE_TRUST, verifyLauncherCandidate, verifyLauncherCandidateArtifact,
  verifyLauncherCandidateSource,
} from '../bin/lib/niubash-launcher-candidate.mjs'

const candidateModule = fs.readFileSync(path.join(PACKAGE_ROOT, 'bin/lib/niubash-launcher-candidate.mjs'), 'utf8')
const sourceFile = path.join(PACKAGE_ROOT, LAUNCHER_CANDIDATE_SOURCE.file)
const sourceBytes = fs.readFileSync(sourceFile)

/** A structurally valid x64 PE32+ executable of exactly `size` bytes, with no correct digest. */
function peImage(size) {
  const bytes = Buffer.alloc(size)
  bytes.write('MZ', 0, 'latin1')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.write('PE\0\0', 0x80, 'latin1')
  bytes.writeUInt16LE(0x8664, 0x84)
  bytes.writeUInt16LE(1, 0x86)
  bytes.writeUInt16LE(0xf0, 0x94)
  bytes.writeUInt16LE(0x0002, 0x96)
  bytes.writeUInt16LE(0x20b, 0x98)
  return bytes
}

await test('candidate pins mirror the reviewed report and stay immutable', () => {
  assert.equal(LAUNCHER_CANDIDATE_REPORT, 'Reports/LauncherBuild.md')
  assert.equal(LAUNCHER_CANDIDATE_SOURCE.file, 'native/niubash-launcher/launcher.cpp')
  assert.equal(LAUNCHER_CANDIDATE_SOURCE.version, '432426bd5cbcd7e8cb0287c78f92322fb57495ce')
  assert.equal(LAUNCHER_CANDIDATE_SOURCE.commit, 'c4732583f64ffbad8229838df762004dc51d8129')
  assert.equal(LAUNCHER_CANDIDATE_SOURCE.sha256, '222d5796ee84ad089caaad8ab3190b4d3858ffff10510c09c19a54e5913469c7')
  assert.equal(LAUNCHER_CANDIDATE_SOURCE.bytes, 22726)
  assert.equal(LAUNCHER_CANDIDATE_ARTIFACT.file, 'launcher.exe')
  assert.equal(LAUNCHER_CANDIDATE_ARTIFACT.sha256, '08fea4164902e7858f5796b928fd8738a2449a098a265a211e828187e773a0a9')
  assert.equal(LAUNCHER_CANDIDATE_ARTIFACT.bytes, 109568)
  assert.equal(LAUNCHER_CANDIDATE_ARTIFACT.maxBytes, 192 * 1024)
  assert.equal(LAUNCHER_CANDIDATE_TRUST.kind, 'offline-niubash-launcher-candidate')
  assert.equal(LAUNCHER_CANDIDATE_TRUST.pinned, false)
  assert.equal(Object.hasOwn(LAUNCHER_CANDIDATE_TRUST, 'pin'), false)
  assert.match(LAUNCHER_CANDIDATE_TRUST.scope, /not a release pin/u)
  assert.equal(Object.isFrozen(LAUNCHER_CANDIDATE_SOURCE), true)
  assert.equal(Object.isFrozen(LAUNCHER_CANDIDATE_ARTIFACT), true)
  assert.equal(Object.isFrozen(LAUNCHER_CANDIDATE_TRUST), true)
  assert.throws(() => { LAUNCHER_CANDIDATE_ARTIFACT.sha256 = '0'.repeat(64) }, TypeError)
  assert.throws(() => { LAUNCHER_CANDIDATE_SOURCE.version = '0'.repeat(40) }, TypeError)
  assert.equal(LAUNCHER_CANDIDATE_ARTIFACT.sha256, '08fea4164902e7858f5796b928fd8738a2449a098a265a211e828187e773a0a9')
  assert.equal(LAUNCHER_CANDIDATE_SOURCE.version, '432426bd5cbcd7e8cb0287c78f92322fb57495ce')
})

await test('the reviewed source bytes verify, while same-size and resized substitutes do not', () => {
  const result = verifyLauncherCandidateSource(sourceBytes)
  assert.equal(result.pinned, false)
  assert.equal(Object.hasOwn(result, 'pin'), false)
  assert.equal(result.report, 'Reports/LauncherBuild.md')
  assert.equal(result.source.file, LAUNCHER_CANDIDATE_SOURCE.file)
  assert.equal(result.source.version, '432426bd5cbcd7e8cb0287c78f92322fb57495ce')
  assert.equal(result.source.commit, 'c4732583f64ffbad8229838df762004dc51d8129')
  assert.equal(result.source.sha256, sha256(sourceBytes))
  assert.equal(result.source.bytes, sourceBytes.byteLength)
  assert.equal(Object.isFrozen(result), true)
  assert.equal(Object.isFrozen(result.source), true)

  const sameSize = Buffer.from(sourceBytes)
  sameSize[100] ^= 0xff
  assert.equal(sameSize.byteLength, LAUNCHER_CANDIDATE_SOURCE.bytes)
  assert.throws(() => verifyLauncherCandidateSource(sameSize), /sha256/u)
  assert.throws(() => verifyLauncherCandidateSource(Buffer.concat([sourceBytes, Buffer.from([0])])), /22726 bytes/u)
})

await test('the artifact requires the pinned x64 PE bytes, not a same-size standalone PE', () => {
  const reviewed = peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes)
  assert.equal(reviewed.byteLength, 109568)
  assert.throws(() => verifyLauncherCandidateArtifact(reviewed), /sha256/u)
  assert.throws(() => verifyLauncherCandidateArtifact(peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes - 1)), /109568 bytes/u)
  assert.throws(() => verifyLauncherCandidateArtifact(peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes + 1)), /109568 bytes/u)
  assert.throws(() => verifyLauncherCandidateArtifact(Buffer.alloc(128)), /MZ/u)
  assert.throws(() => verifyLauncherCandidateArtifact(Buffer.alloc(0)), /empty/u)
  assert.throws(() => verifyLauncherCandidateArtifact(peImage(192 * 1024 + 1)), /192 KiB/u)
  // No artifact bytes exist in this checkout, so this suite never claims an artifact success.
})

await test('null, receipt, digest and option inputs cannot replace or override raw bytes', () => {
  for (const bad of [null, undefined, '', 'launcher.exe', 0, {}, [], new Uint16Array(4)]) {
    assert.throws(() => verifyLauncherCandidateSource(bad), /raw bytes/u)
    assert.throws(() => verifyLauncherCandidateArtifact(bad), /raw bytes/u)
  }
  assert.throws(() => verifyLauncherCandidate(null, peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes)), /raw bytes/u)
  assert.throws(() => verifyLauncherCandidate(sourceBytes, null), /raw bytes/u)

  const receipt = createLauncherProvenance({
    sources: { [LAUNCHER_CANDIDATE_SOURCE.file]: LAUNCHER_CANDIDATE_SOURCE.sha256 },
    artifactBytes: peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes),
  })
  assert.equal(receipt.pinned, false)
  assert.equal(receipt.artifact.sha256, sha256(peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes)))
  assert.throws(() => verifyLauncherCandidateSource(receipt), /raw bytes/u)
  assert.throws(() => verifyLauncherCandidateArtifact(receipt), /raw bytes/u)
  assert.throws(() => verifyLauncherCandidate(sourceBytes, receipt), /raw bytes/u)
  assert.throws(() => verifyLauncherCandidate(receipt, receipt), /raw bytes/u)

  const digestWrapper = { bytes: LAUNCHER_CANDIDATE_ARTIFACT.bytes, sha256: LAUNCHER_CANDIDATE_ARTIFACT.sha256 }
  assert.throws(() => verifyLauncherCandidateArtifact(digestWrapper), /raw bytes/u)
  assert.throws(() => verifyLauncherCandidateArtifact(JSON.stringify(receipt)), /raw bytes/u)
  assert.throws(() => verifyLauncherCandidateSource(JSON.stringify(LAUNCHER_CANDIDATE_SOURCE)), /raw bytes/u)
  const receiptBytes = Buffer.from(JSON.stringify(receipt))
  assert.throws(() => verifyLauncherCandidateArtifact(receiptBytes), /MZ|empty/u)

  assert.throws(() => verifyLauncherCandidateSource(sourceBytes, { sha256: '0'.repeat(64) }), /one raw byte input/u)
  assert.throws(() => verifyLauncherCandidateArtifact(peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes), { sha256: '0'.repeat(64) }), /one raw byte input/u)
  assert.throws(() => verifyLauncherCandidate(sourceBytes, peImage(LAUNCHER_CANDIDATE_ARTIFACT.bytes), { override: true }), /raw source and artifact bytes/u)
  assert.throws(() => verifyLauncherCandidate(sourceBytes), /raw source and artifact bytes/u)
})

await test('the verifier stays in memory and reuses the existing digest and PE checks', () => {
  assert.match(candidateModule, /from '\.\/niubash-launcher-build\.mjs'/u)
  assert.match(candidateModule, /\bsha256\b/u)
  assert.match(candidateModule, /\bassertLauncherArtifact\b/u)
  assert.equal(/from 'node:|require\(|import\(|child_process|\bfetch\s*\(|https?:\/\//u.test(candidateModule), false)
  assert.equal(/\b(?:readFile|writeFile|statSync|existsSync|spawn|exec)\s*\(/u.test(candidateModule), false)
  assert.equal(/\bprocess\.|__dirname|import\.meta\.url/u.test(candidateModule), false)
  assert.equal(/from '(?:node:)?(?:fs|path|net|http|https|child_process)'/u.test(candidateModule), false)
  assert.equal(/pinned:\s*false/u.test(candidateModule), true)
  assert.equal(/pinned:\s*true/u.test(candidateModule), false)
})

report('niubash-launcher-candidate')
