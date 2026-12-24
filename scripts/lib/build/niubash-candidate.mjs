/**
 * Offline assembly and independent verification of the Niubash lightweight-entry candidate.
 *
 * The release tree materializes one copy of winuxcmd.exe at every generated argv0 face. This
 * opt-in candidate keeps every frozen upstream member as-is and writes the reviewed small
 * launcher artifact at the existing 176 generated face paths instead, directly from verified
 * bytes. It never touches the release stage, the packaged runtime, the manifest or CI.
 *
 * Trust anchors:
 *  - The frozen archive is verified by the existing payload reader (`verifiedNiubashArchive`):
 *    every one of the 164 upstream members is checked by size and SHA-256 before any write.
 *  - The repository launcher source and the explicitly supplied local launcher artifact are
 *    checked together by `verifyLauncherCandidate`. Its compiled pins are the only identity;
 *    a receipt, digest or path string is never accepted in their place.
 *  - The candidate receipt is descriptive only. Verification pins every one of the 340 members
 *    to the frozen upstream inventory or to the compiled candidate artifact, then compares the
 *    receipt with that independently constructed inventory.
 *
 * Safety boundaries: only explicit local archive and launcher inputs are read; a brand-new
 * non-link target directory is required; an existing target is refused, never overwritten;
 * nothing is recursively deleted; and the formal stage and packaged runtime are refused as
 * targets. A failed write leaves the already-created fresh directory for inspection instead of
 * silently repairing it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  NIUBASH_GENERATED_FACES, NIUBASH_PIN, NIUBASH_PACKAGE_PATH, NIUBASH_RECEIPT,
  niubashFileHash, verifiedNiubashArchive,
} from '../../../lib/cli/niubash-payload.js'
import {
  LAUNCHER_CANDIDATE_ARTIFACT, LAUNCHER_CANDIDATE_REPORT, LAUNCHER_CANDIDATE_SOURCE,
  LAUNCHER_CANDIDATE_TRUST, verifyLauncherCandidate,
} from '../../../bin/lib/niubash-launcher-candidate.mjs'
import { tar } from './tar-modes.js'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const LAUNCHER_SOURCE_PATH = path.join(PACKAGE_ROOT, LAUNCHER_CANDIDATE_SOURCE.file)
/** Formal outputs this offline candidate must never write into. */
const PROTECTED_TARGETS = Object.freeze([
  path.join(PACKAGE_ROOT, 'dist', 'stage'),
  path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH),
])

// Complete candidate inventory: 164 pinned upstream members plus the existing 176 generated
// faces. Each generated face is fixed to the reviewed launcher artifact, never to winuxcmd.exe.
const CANDIDATE_FILES = Object.freeze({
  ...NIUBASH_PIN.files,
  ...Object.fromEntries(NIUBASH_GENERATED_FACES.map(name => [name, LAUNCHER_CANDIDATE_ARTIFACT.sha256])),
})
const CANDIDATE_SIZES = Object.freeze({
  ...NIUBASH_PIN.sizes,
  ...Object.fromEntries(NIUBASH_GENERATED_FACES.map(name => [name, LAUNCHER_CANDIDATE_ARTIFACT.bytes])),
})
const CANDIDATE_MEMBER_COUNT = Object.keys(CANDIDATE_FILES).length

const USAGE = `Niubash lightweight-entry candidate (offline, not a release build)

Usage:
  node scripts/lib/build/niubash-candidate.mjs stage --archive <archive> --launcher <launcher.exe> --target <new directory>
  node scripts/lib/build/niubash-candidate.mjs verify-tree --tree <candidate directory>
  node scripts/lib/build/niubash-candidate.mjs verify-tarball --tarball <candidate package .tgz>

stage reads only the explicit local frozen archive and the explicit local reviewed launcher.exe,
checks both against the compiled candidate pins together with the repository launcher source, and
writes the 164 verified upstream members plus 176 launcher faces into a brand-new directory. The
target's parent must already exist and the target must not exist, contain a link or sit below one.
An existing target is refused and never overwritten; nothing is deleted; the formal stage
(dist/stage) and packaged runtime (runtime/win32-x64/niubash) are refused as targets.
verify-tree and verify-tarball independently check all 340 members and the candidate receipt.
This candidate is not a release pin or an install layout and is not wired into the default build.`

const isSameOrInside = (parent, child) => {
  const relative = path.relative(parent, child)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** The candidate receipt restates the complete candidate inventory; it never authorizes bytes. */
function candidateReceipt() {
  return {
    version: 1,
    backend: 'niubash',
    upstreamVersion: NIUBASH_PIN.upstreamVersion,
    archive: NIUBASH_PIN.archive,
    url: NIUBASH_PIN.url,
    archiveSha256: NIUBASH_PIN.archiveSha256,
    archiveBytes: NIUBASH_PIN.archiveBytes,
    executable: NIUBASH_PIN.executable,
    executableSha256: NIUBASH_PIN.executableSha256,
    candidate: {
      kind: LAUNCHER_CANDIDATE_TRUST.kind,
      pinned: false,
      report: LAUNCHER_CANDIDATE_REPORT,
      source: {
        file: LAUNCHER_CANDIDATE_SOURCE.file,
        version: LAUNCHER_CANDIDATE_SOURCE.version,
        commit: LAUNCHER_CANDIDATE_SOURCE.commit,
        sha256: LAUNCHER_CANDIDATE_SOURCE.sha256,
        bytes: LAUNCHER_CANDIDATE_SOURCE.bytes,
      },
      artifact: {
        file: LAUNCHER_CANDIDATE_ARTIFACT.file,
        sha256: LAUNCHER_CANDIDATE_ARTIFACT.sha256,
        bytes: LAUNCHER_CANDIDATE_ARTIFACT.bytes,
      },
    },
    files: CANDIDATE_FILES,
    sizes: CANDIDATE_SIZES,
  }
}

function assertCandidateReceipt(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw Error('Invalid Niubash candidate receipt: not JSON')
  }
  if (!isDeepStrictEqual(parsed, candidateReceipt())) throw Error('Invalid Niubash candidate receipt')
}

/** Reject a target, or any ancestor of it, that is a link. Missing ancestors mean no link. */
function assertNoLinks(directory, label = 'Niubash candidate path') {
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    const entry = fs.lstatSync(current, { throwIfNoEntry: false })
    if (entry?.isSymbolicLink()) throw Error(`${label} is a link: ${current}`)
    if (path.dirname(current) === current) break
  }
}

/**
 * Return the resolved target only when it is a brand-new path whose existing ancestors are
 * plain directories. Protected formal outputs are refused before any filesystem write.
 */
function resolveFreshTarget(target) {
  if (typeof target !== 'string' || target === '') throw Error('Niubash candidate target is required')
  const resolved = path.resolve(target)
  if (resolved === path.parse(resolved).root) throw Error(`Niubash candidate target must not be a filesystem root: ${resolved}`)
  for (const protectedPath of PROTECTED_TARGETS) {
    if (isSameOrInside(protectedPath, resolved)) {
      throw Error(`Niubash candidate target must stay outside the formal build output ${protectedPath}: ${resolved}`)
    }
  }
  let current = resolved
  let first = true
  for (;;) {
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) throw Error(`Niubash candidate path is a link: ${current}`)
    if (first) {
      if (stat !== undefined) throw Error(`Niubash candidate target already exists: ${resolved}`)
      first = false
    } else if (stat === undefined) {
      throw Error(`Niubash candidate parent is missing: ${current}`)
    } else if (!stat.isDirectory()) {
      throw Error(`Niubash candidate parent is not a directory: ${current}`)
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return resolved
}

/** Explicit input file: must exist as a regular, non-link file; no fallback or default path. */
function readExplicitFile(file, label) {
  if (typeof file !== 'string' || file === '') throw Error(`${label} is required`)
  const resolved = path.resolve(file)
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false })
  if (stat === undefined) throw Error(`${label} not found: ${resolved}`)
  if (stat.isSymbolicLink() || !stat.isFile()) throw Error(`${label} must be a regular non-link file: ${resolved}`)
  return { path: resolved, bytes: fs.readFileSync(resolved) }
}

/**
 * Assemble the offline candidate into a new directory. Verification of every input happens
 * before the target is created, so a rejected archive or launcher never leaves a partial tree.
 * @param {{ archive: string, launcher: string, target: string }} options
 * @returns {{ target: string, executable: string, members: number, generated: number,
 *   launcher: { sha256: string, bytes: number } }}
 */
export function stageNiubashCandidate({ archive, launcher, target } = {}) {
  const targetPath = resolveFreshTarget(target)
  const sourceInput = readExplicitFile(LAUNCHER_SOURCE_PATH, 'Niubash launcher source')
  const launcherInput = readExplicitFile(launcher, 'Niubash launcher candidate')
  const verified = verifyLauncherCandidate(sourceInput.bytes, launcherInput.bytes)
  if (verified.artifact.sha256 !== LAUNCHER_CANDIDATE_ARTIFACT.sha256
    || verified.artifact.bytes !== LAUNCHER_CANDIDATE_ARTIFACT.bytes) {
    throw Error('Niubash launcher candidate verification did not return the compiled candidate pin')
  }
  const archiveInput = readExplicitFile(archive, 'Niubash archive')
  const contents = verifiedNiubashArchive(archiveInput.path)
  const launcherBytes = launcherInput.bytes
  const receiptText = `${JSON.stringify(candidateReceipt(), null, 2)}\n`
  fs.mkdirSync(targetPath)
  // Parents before children, so no recursive mkdir or link-following directory creation is used.
  const directories = [...NIUBASH_PIN.directories].sort((left, right) => left.split('/').length - right.split('/').length)
  for (const directory of directories) fs.mkdirSync(path.join(targetPath, directory))
  for (const [entryName, bytes] of contents) {
    if (!entryName.startsWith(NIUBASH_PIN.prefix)) throw Error(`Unexpected Niubash archive member: ${entryName}`)
    const relative = entryName.slice(NIUBASH_PIN.prefix.length)
    if (!Object.hasOwn(NIUBASH_PIN.files, relative)) throw Error(`Unexpected Niubash archive member: ${relative}`)
    fs.writeFileSync(path.join(targetPath, relative), bytes, { flag: 'wx' })
  }
  // Only the existing generated face paths change layout; upstream members (including env, awk
  // and gawk) keep their verified bytes. Faces receive the launcher bytes, never a copy of
  // winuxcmd.exe, so no large engine is duplicated for a supplemental entry.
  for (const name of NIUBASH_GENERATED_FACES) {
    fs.writeFileSync(path.join(targetPath, name), launcherBytes, { flag: 'wx' })
  }
  fs.writeFileSync(path.join(targetPath, NIUBASH_RECEIPT), receiptText, { flag: 'wx' })
  const executable = verifyNiubashCandidateTree(targetPath)
  return Object.freeze({
    target: targetPath,
    executable,
    members: CANDIDATE_MEMBER_COUNT,
    generated: NIUBASH_GENERATED_FACES.length,
    launcher: Object.freeze({
      sha256: LAUNCHER_CANDIDATE_ARTIFACT.sha256,
      bytes: LAUNCHER_CANDIDATE_ARTIFACT.bytes,
    }),
  })
}

/**
 * Independent candidate-tree verification: all 164 upstream members are pinned by size and
 * SHA-256, all 176 generated faces are pinned to the reviewed launcher artifact, and the
 * receipt must restate exactly that inventory. Missing, extra, linked, misplaced, tampered and
 * mixed release/candidate layouts are refused. This never relaxes `verifyNiubashTree`.
 * @param {string} directory
 * @returns {string} the pinned `niu.exe` path inside the verified candidate tree.
 */
export function verifyNiubashCandidateTree(directory) {
  if (typeof directory !== 'string' || directory === '') throw Error('Niubash candidate tree directory is required')
  const root = path.resolve(directory)
  assertNoLinks(root)
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false })
  if (rootStat === undefined) throw Error(`Niubash candidate tree is missing: ${root}`)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw Error(`Niubash candidate tree is not a plain directory: ${root}`)
  const seen = new Set()
  let memberCount = 0
  let receiptText
  const walk = relative => {
    const entries = fs.readdirSync(relative === '' ? root : path.join(root, relative), { withFileTypes: true })
    for (const entry of entries) {
      const name = relative === '' ? entry.name : `${relative}/${entry.name}`
      const full = path.join(root, name)
      const stat = fs.lstatSync(full)
      if (stat.isSymbolicLink()) throw Error(`Unsafe Niubash candidate member: ${name}`)
      const key = name.toLowerCase()
      if (seen.has(key)) throw Error(`Duplicate Niubash candidate member: ${name}`)
      seen.add(key)
      if (stat.isDirectory()) {
        if (!NIUBASH_PIN.directories.includes(name)) throw Error(`Unknown Niubash candidate directory: ${name}`)
        walk(name)
        continue
      }
      if (!stat.isFile()) throw Error(`Unsafe Niubash candidate member: ${name}`)
      if (stat.nlink !== 1) throw Error(`Linked Niubash candidate member: ${name}`)
      if (name === NIUBASH_RECEIPT) {
        receiptText = fs.readFileSync(full, 'utf8')
        continue
      }
      if (!Object.hasOwn(CANDIDATE_FILES, name)) throw Error(`Unexpected Niubash candidate member: ${name}`)
      if (stat.size !== CANDIDATE_SIZES[name]) throw Error(`Niubash candidate size mismatch: ${name}`)
      if (niubashFileHash(full) !== CANDIDATE_FILES[name]) throw Error(`Niubash candidate checksum mismatch: ${name}`)
      memberCount += 1
    }
  }
  walk('')
  if (receiptText === undefined) throw Error('Missing Niubash candidate receipt')
  assertCandidateReceipt(receiptText)
  if (memberCount !== CANDIDATE_MEMBER_COUNT) throw Error('Incomplete Niubash candidate payload')
  return path.join(root, NIUBASH_PIN.executable)
}

/**
 * Independent candidate-package verification for a `.tgz`/tar produced from the candidate tree.
 * Every one of the 340 expected members must be an ordinary file with the pinned size and
 * SHA-256; links, duplicates, unknown or misplaced paths, missing members and a mismatched
 * receipt are refused. The ordinary release `checkNiubashTarball` remains unchanged and still
 * rejects this layout.
 * @param {string} file
 * @returns {void}
 */
export function checkNiubashCandidateTarball(file) {
  if (typeof file !== 'string' || file === '') throw Error('Niubash candidate tarball is required')
  const prefix = `package/${NIUBASH_PACKAGE_PATH}/`
  const seen = new Set()
  let memberCount = 0
  let receiptText
  tar.list({ file: path.resolve(file), sync: true, strict: true, onentry(entry) {
    const raw = entry.path
    if (!raw.startsWith(prefix)) return
    if (raw.includes('\\') || raw.split('/').some(part => part === '.' || part === '..')) {
      throw Error(`Unsafe packed Niubash candidate member: ${raw}`)
    }
    const name = raw.slice(prefix.length).replace(/\/$/u, '')
    if (name === '') {
      if (entry.type !== 'Directory') throw Error(`Unexpected packed Niubash candidate root: ${raw}`)
      return
    }
    const key = name.toLowerCase()
    if (seen.has(key)) throw Error(`Duplicate packed Niubash candidate member: ${name}`)
    seen.add(key)
    if (entry.type === 'Directory') {
      if (!NIUBASH_PIN.directories.includes(name)) throw Error(`Unknown packed Niubash candidate directory: ${name}`)
      return
    }
    if (entry.type === 'Link' || entry.type === 'SymbolicLink') {
      throw Error(`Linked packed Niubash candidate member: ${name}`)
    }
    if (entry.type !== 'File') throw Error(`Unexpected packed Niubash candidate member type: ${String(entry.type)} for ${name}`)
    if (name === NIUBASH_RECEIPT) {
      const chunks = []
      entry.on('data', chunk => chunks.push(chunk))
      entry.on('end', () => { receiptText = Buffer.concat(chunks).toString('utf8') })
      return
    }
    if (!Object.hasOwn(CANDIDATE_FILES, name)) throw Error(`Unexpected packed Niubash candidate member: ${name}`)
    if (entry.size !== CANDIDATE_SIZES[name]) throw Error(`Packed Niubash candidate size mismatch: ${name}`)
    const hash = createHash('sha256')
    entry.on('data', chunk => hash.update(chunk))
    entry.on('end', () => {
      if (hash.digest('hex') !== CANDIDATE_FILES[name]) throw Error(`Packed Niubash candidate checksum mismatch: ${name}`)
    })
    memberCount += 1
  } })
  if (receiptText === undefined) throw Error('Missing packed Niubash candidate receipt')
  assertCandidateReceipt(receiptText)
  if (memberCount !== CANDIDATE_MEMBER_COUNT) throw Error('Incomplete packed Niubash candidate payload')
}

function parseOptions(args, flags) {
  if (args.length % 2 !== 0) throw Error(`every option needs a value: ${args.join(' ')}`)
  const values = new Map()
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]
    if (!flags.includes(flag)) throw Error(`unknown option: ${flag}`)
    if (values.has(flag)) throw Error(`duplicate option: ${flag}`)
    const value = args[index + 1]
    if (value === undefined || value === '' || value.startsWith('--')) throw Error(`missing value for ${flag}`)
    values.set(flag, value)
  }
  const missing = flags.filter(flag => !values.has(flag))
  if (missing.length > 0) throw Error(`missing required option(s): ${missing.join(', ')}`)
  return values
}

function main(argv) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(USAGE)
    return
  }
  if (argv.includes('--help') || argv.includes('-h')) throw Error('--help must be used alone')
  if (argv.length === 0) throw Error('missing command; use --help for usage')
  const [command, ...rest] = argv
  if (command === 'stage') {
    const values = parseOptions(rest, ['--archive', '--launcher', '--target'])
    const result = stageNiubashCandidate({
      archive: values.get('--archive'), launcher: values.get('--launcher'), target: values.get('--target'),
    })
    console.log(`Niubash candidate: ${result.target} (${result.members} members, ${result.generated} launcher faces, ${result.launcher.bytes} bytes each)`)
    return
  }
  if (command === 'verify-tree') {
    const values = parseOptions(rest, ['--tree'])
    console.log(`Niubash candidate tree verified: ${verifyNiubashCandidateTree(values.get('--tree'))}`)
    return
  }
  if (command === 'verify-tarball') {
    const values = parseOptions(rest, ['--tarball'])
    checkNiubashCandidateTarball(values.get('--tarball'))
    console.log('Niubash candidate tarball verified')
    return
  }
  throw Error(`unknown command: ${command}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`niubash-candidate: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
