/** Independent byte pins for the reviewed offline Niubash launcher candidate. This is a pure
 * in-memory verifier: every function takes raw bytes, none accepts a receipt, digest, path or
 * option object in their place, and the module neither reads nor writes anything at load time.
 * The pins come from Reports/LauncherBuild.md (TASK-0077), not from a caller-supplied build
 * receipt. A passing check only identifies a candidate; it never grants release trust. */
import {
  LAUNCHER_FILE, MAX_LAUNCHER_BYTES, assertLauncherArtifact, sha256,
} from './niubash-launcher-build.mjs'

/** Reviewed report that fixes the candidate identity. */
export const LAUNCHER_CANDIDATE_REPORT = 'Reports/LauncherBuild.md'

/** Source bytes pinned by that report: repository HEAD 432426bd, launcher.cpp commit c4732583. */
export const LAUNCHER_CANDIDATE_SOURCE = Object.freeze({
  file: 'native/niubash-launcher/launcher.cpp',
  version: '432426bd5cbcd7e8cb0287c78f92322fb57495ce',
  commit: 'c4732583f64ffbad8229838df762004dc51d8129',
  sha256: '222d5796ee84ad089caaad8ab3190b4d3858ffff10510c09c19a54e5913469c7',
  bytes: 22726,
})

/** Artifact bytes pinned by that report: an offline x64 candidate, not a published download. */
export const LAUNCHER_CANDIDATE_ARTIFACT = Object.freeze({
  file: LAUNCHER_FILE,
  sha256: '08fea4164902e7858f5796b928fd8738a2449a098a265a211e828187e773a0a9',
  bytes: 109568,
  maxBytes: MAX_LAUNCHER_BYTES,
})

/** Trust disclaimer carried by every candidate result. */
export const LAUNCHER_CANDIDATE_TRUST = Object.freeze({
  kind: 'offline-niubash-launcher-candidate',
  pinned: false,
  scope: 'Offline candidate byte check only; not a release pin, a manifest entry or a build receipt.',
})

function rawBytes(value, label) {
  if (!(value instanceof Uint8Array)) {
    throw new Error(`${label} must be raw bytes; receipts, digests and paths cannot substitute for bytes`)
  }
  return value
}

/** Verify the reviewed launcher source bytes against the fixed identity. */
export function verifyLauncherCandidateSource(bytes) {
  if (arguments.length !== 1) {
    throw new Error('candidate source verification accepts one raw byte input only; pins cannot be overridden')
  }
  const source = rawBytes(bytes, 'candidate source')
  if (source.byteLength !== LAUNCHER_CANDIDATE_SOURCE.bytes) {
    throw new Error(`candidate source is ${source.byteLength} bytes; the reviewed source is ${LAUNCHER_CANDIDATE_SOURCE.bytes} bytes`)
  }
  const digest = sha256(source)
  if (digest !== LAUNCHER_CANDIDATE_SOURCE.sha256) {
    throw new Error(`candidate source sha256 ${digest} does not match the reviewed ${LAUNCHER_CANDIDATE_SOURCE.sha256}`)
  }
  return Object.freeze({
    ...LAUNCHER_CANDIDATE_TRUST,
    report: LAUNCHER_CANDIDATE_REPORT,
    source: Object.freeze({
      file: LAUNCHER_CANDIDATE_SOURCE.file,
      version: LAUNCHER_CANDIDATE_SOURCE.version,
      commit: LAUNCHER_CANDIDATE_SOURCE.commit,
      sha256: digest,
      bytes: source.byteLength,
    }),
  })
}

/** Verify the reviewed launcher artifact bytes: PE shape, budget, size and digest must all match. */
export function verifyLauncherCandidateArtifact(bytes) {
  if (arguments.length !== 1) {
    throw new Error('candidate artifact verification accepts one raw byte input only; pins cannot be overridden')
  }
  const artifact = rawBytes(bytes, 'candidate artifact')
  const pe = assertLauncherArtifact(artifact)
  if (artifact.byteLength !== LAUNCHER_CANDIDATE_ARTIFACT.bytes) {
    throw new Error(`candidate artifact is ${artifact.byteLength} bytes; the reviewed artifact is ${LAUNCHER_CANDIDATE_ARTIFACT.bytes} bytes`)
  }
  const digest = sha256(artifact)
  if (digest !== LAUNCHER_CANDIDATE_ARTIFACT.sha256) {
    throw new Error(`candidate artifact sha256 ${digest} does not match the reviewed ${LAUNCHER_CANDIDATE_ARTIFACT.sha256}`)
  }
  return Object.freeze({
    ...LAUNCHER_CANDIDATE_TRUST,
    report: LAUNCHER_CANDIDATE_REPORT,
    artifact: Object.freeze({
      file: LAUNCHER_CANDIDATE_ARTIFACT.file,
      sha256: digest,
      bytes: artifact.byteLength,
      maxBytes: LAUNCHER_CANDIDATE_ARTIFACT.maxBytes,
      pe,
    }),
  })
}

/** Verify a complete candidate pair. Both inputs are raw bytes; neither may be a receipt or digest. */
export function verifyLauncherCandidate(sourceBytes, artifactBytes) {
  if (arguments.length !== 2) {
    throw new Error('candidate verification accepts raw source and artifact bytes only; pins cannot be overridden')
  }
  const source = verifyLauncherCandidateSource(sourceBytes)
  const artifact = verifyLauncherCandidateArtifact(artifactBytes)
  return Object.freeze({
    ...LAUNCHER_CANDIDATE_TRUST,
    report: LAUNCHER_CANDIDATE_REPORT,
    source: source.source,
    artifact: artifact.artifact,
  })
}
