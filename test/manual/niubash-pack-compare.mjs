/**
 * Manual, offline packaging-size comparison for the Niubash 1.5.8 de-duplication candidate.
 *
 * The existing installation tree materializes one argv0 face per generated face beside
 * winuxcmd.exe (hardlinked while staging, independent regular files after publication).
 * The candidate keeps one winuxcmd.exe and puts a small launcher at every generated face.
 * This tool derives the current and candidate logical bytes from the frozen pin and the
 * generated face set, then streams a local ustar+gzip simulation of the Niubash subtree
 * as independent regular files for both layouts. It never creates a giant copy on disk,
 * performs no network access, executes no payload, and writes no file.
 *
 * Trust anchors:
 *  - niubash-payload.ts's verifyNiubashTree() rehashes the explicitly supplied --tree
 *    against the frozen pin and requires every generated face to hold the winuxcmd bytes.
 *  - The caller supplies the independently expected winuxcmd.exe SHA-256. It must equal the
 *    frozen pin, never a non-pin provenance receipt. The tree's provenance.json is streamed
 *    as payload only and is never consulted as a trust anchor.
 *  - The explicitly supplied launcher must be a regular x64 PE executable, be within the
 *    192 KiB (196608 byte) MAX_LAUNCHER_BYTES budget enforced by the existing launcher build
 *    helper, and match the caller's independently expected SHA-256.
 *
 * Upstream packaged members such as winuxcmd/usr/bin/env.exe are never replaced: only
 * NIUBASH_GENERATED_FACES (the existing generated set, which already excludes every
 * member present in the frozen inventory) are swapped between layouts.
 *
 * This is a simulation, not an npm pack result. The report names the differences from a
 * real npm tarball (outer package files/metadata, directory entries, tar ownership/mode/
 * mtime/ordering, hardlink representation before registry unpacking, gzip framing). It
 * exits with code 2 and prints no result when inputs are missing or fail verification;
 * without a real verified tree and a real launcher the tool never reports a measurement.
 *
 * Usage:
 *   node test/manual/niubash-pack-compare.mjs
 *     --tree <absolute verified Niubash installation tree>
 *     --launcher <absolute launcher.exe>
 *     --winuxcmd-sha256 <64-hex expected winuxcmd.exe digest == frozen pin>
 *     --launcher-sha256 <64-hex expected launcher.exe digest>
 *
 * Exit codes: 0 simulated comparison complete; 1 runtime/stream failure; 2 refused input.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import {
  NIUBASH_GENERATED_FACES, NIUBASH_PACKAGE_PATH, NIUBASH_PIN, NIUBASH_RECEIPT, verifyNiubashTree,
} from '../../lib/cli/niubash-payload.js'
import { NIUBASH_WINUXCMD } from '../../lib/niubash/faces.js'
import { MAX_LAUNCHER_BYTES, assertLauncherArtifact, sha256 } from '../../bin/lib/niubash-launcher-build.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const CHUNK_BYTES = 64 * 1024
const TREE_PREFIX = `package/${NIUBASH_PACKAGE_PATH}/`
const USAGE = `Niubash lightweight-entry packaging comparison (manual, offline, simulated)

Usage:
  node test/manual/niubash-pack-compare.mjs
    --tree <absolute verified Niubash installation tree>
    --launcher <absolute launcher.exe>
    --winuxcmd-sha256 <64-hex expected winuxcmd.exe digest == frozen pin>
    --launcher-sha256 <64-hex expected launcher.exe digest>

All four options are required and may appear once. --help prints this reminder and is
refused when combined with other arguments. The tool reads the tree and launcher only;
it writes no file, uses no network, and executes no payload. The tar.gz sizes are a local
simulation of the Niubash subtree as independent regular files, not an npm pack result.`

class Refusal extends Error {}

function refuse(message) {
  throw new Refusal(message)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function percent(part, total) {
  if (total <= 0) return 'n/a'
  return `${((part / total) * 100).toFixed(1)}%`
}

function byteView(value) {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  throw new Error('entry bytes must be a Buffer or Uint8Array')
}

export function parseOptions(argv) {
  if (argv.length === 1 && argv[0] === '--help') return { help: true }
  if (argv.includes('--help')) refuse('--help must be used alone')
  const known = new Set(['--tree', '--launcher', '--winuxcmd-sha256', '--launcher-sha256'])
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    if (!known.has(flag)) refuse(`unknown argument: ${flag}`)
    if (values.has(flag)) refuse(`duplicate option: ${flag}`)
    const value = argv[index + 1]
    if (value === undefined || value === '' || value.startsWith('--')) refuse(`missing value for ${flag}`)
    values.set(flag, value)
  }
  const required = ['--tree', '--launcher', '--winuxcmd-sha256', '--launcher-sha256']
  const missing = required.filter(flag => !values.has(flag))
  if (missing.length > 0) refuse(`missing required option(s): ${missing.join(', ')}`)
  return {
    help: false,
    tree: values.get('--tree'),
    launcher: values.get('--launcher'),
    winuxcmdSha256: values.get('--winuxcmd-sha256'),
    launcherSha256: values.get('--launcher-sha256'),
  }
}

/** A caller-supplied digest is an independent expectation, never a value read from a receipt. */
export function normalizeExpectedDigest(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{64}$/u.test(value)) {
    refuse(`${label} must be exactly 64 hexadecimal characters`)
  }
  return value.toLowerCase()
}

/**
 * Cheap layout guard before full rehashing: every generated argv0 face must exist as one
 * regular, non-symlink file carrying the current winuxcmd.exe size. A same-size override is
 * caught by verifyNiubashTree() below; a missing, linked or resized face is an entry override.
 */
export function assertGeneratedFaceLayout(tree) {
  if (typeof tree !== 'string' || !path.isAbsolute(tree)) refuse('--tree must be an absolute path')
  let rootStat
  try {
    rootStat = fs.lstatSync(tree)
  } catch {
    refuse(`--tree is missing or inaccessible: ${tree}`)
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) refuse(`--tree must be a plain directory: ${tree}`)
  const winuxcmd = path.join(tree, NIUBASH_WINUXCMD)
  let winuxcmdStat
  try {
    winuxcmdStat = fs.lstatSync(winuxcmd)
  } catch {
    refuse(`winuxcmd.exe is missing from --tree: ${winuxcmd}`)
  }
  if (!winuxcmdStat.isFile() || winuxcmdStat.isSymbolicLink()) {
    refuse(`winuxcmd.exe must be a regular file: ${winuxcmd}`)
  }
  const faces = []
  for (const face of NIUBASH_GENERATED_FACES) {
    const file = path.join(tree, face)
    let stat
    try {
      stat = fs.lstatSync(file)
    } catch {
      refuse(`generated argv0 face is missing: ${face}`)
    }
    if (!stat.isFile() || stat.isSymbolicLink()) refuse(`generated argv0 face is not a regular file: ${face}`)
    if (stat.size !== winuxcmdStat.size) {
      refuse(`entry override: generated argv0 face ${face} is ${stat.size} bytes; winuxcmd.exe is ${winuxcmdStat.size} bytes`)
    }
    faces.push(face)
  }
  return { winuxcmdSize: winuxcmdStat.size, faces }
}

/** Validate the explicit launcher path, size budget, PE identity and independent digest. */
export function verifyLauncherInput({ launcher, expectedSha256 }) {
  if (typeof launcher !== 'string' || !path.isAbsolute(launcher)) refuse('--launcher must be an absolute path')
  const expected = normalizeExpectedDigest(expectedSha256, '--launcher-sha256')
  let stat
  try {
    stat = fs.lstatSync(launcher)
  } catch {
    refuse(`--launcher is missing or inaccessible: ${launcher}`)
  }
  if (stat.isSymbolicLink()) refuse(`--launcher must not be a symbolic link: ${launcher}`)
  if (!stat.isFile()) refuse(`--launcher must be a regular file: ${launcher}`)
  if (stat.size === 0) refuse(`--launcher is empty: ${launcher}`)
  if (stat.size > MAX_LAUNCHER_BYTES) {
    refuse(`--launcher is ${stat.size} bytes; the limit is ${MAX_LAUNCHER_BYTES} bytes (192 KiB)`)
  }
  let bytes
  try {
    bytes = fs.readFileSync(launcher)
  } catch (error) {
    refuse(`--launcher cannot be read: ${launcher} (${errorMessage(error)})`)
  }
  if (bytes.length !== stat.size) refuse(`--launcher changed while it was being read: ${launcher}`)
  let pe
  try {
    pe = assertLauncherArtifact(bytes)
  } catch (error) {
    refuse(`--launcher is not a valid x64 PE executable: ${errorMessage(error)}`)
  }
  const actual = sha256(bytes)
  if (actual !== expected) refuse(`--launcher SHA-256 mismatch: expected ${expected}, got ${actual}`)
  return Object.freeze({ launcherBytes: bytes, sha256: actual, size: bytes.length, pe })
}

/**
 * Verify the explicit installation tree against the frozen pin and the caller's digest.
 * The tree's provenance.json is validated by verifyNiubashTree() for consistency and
 * read only as payload; it is never the source of an expected digest.
 */
export function verifyTreeInput({ tree, expectedWinuxcmdSha256 }) {
  if (typeof tree !== 'string' || !path.isAbsolute(tree)) refuse('--tree must be an absolute path')
  const expected = normalizeExpectedDigest(expectedWinuxcmdSha256, '--winuxcmd-sha256')
  const pinned = NIUBASH_PIN.files[NIUBASH_WINUXCMD]
  if (expected !== pinned) {
    refuse('--winuxcmd-sha256 must equal the frozen pin digest for winuxcmd.exe; non-pin provenance receipts are not trust anchors')
  }
  const layout = assertGeneratedFaceLayout(tree)
  try {
    verifyNiubashTree(tree)
  } catch (error) {
    refuse(`--tree did not verify against the frozen Niubash pin: ${errorMessage(error)}`)
  }
  let winuxcmdBytes
  try {
    winuxcmdBytes = fs.readFileSync(path.join(tree, NIUBASH_WINUXCMD))
  } catch (error) {
    refuse(`winuxcmd.exe cannot be read from --tree: ${errorMessage(error)}`)
  }
  if (winuxcmdBytes.length !== layout.winuxcmdSize) refuse('winuxcmd.exe changed while --tree was being verified')
  const actual = sha256(winuxcmdBytes)
  if (actual !== expected) refuse(`winuxcmd.exe SHA-256 mismatch: expected ${expected}, got ${actual}`)
  let receiptBytes
  try {
    receiptBytes = fs.readFileSync(path.join(tree, NIUBASH_RECEIPT))
  } catch (error) {
    refuse(`--tree is missing ${NIUBASH_RECEIPT}: ${errorMessage(error)}`)
  }
  return Object.freeze({
    tree, winuxcmdBytes, receiptBytes, winuxcmdSha256: actual, winuxcmdSize: winuxcmdBytes.length,
  })
}

/**
 * Current and candidate logical bytes derived from the existing frozen inventory and the
 * existing generated face set. The current layout stores one full winuxcmd.exe per generated
 * face; the candidate stores the supplied launcher bytes per generated face. Pinned upstream
 * members (env.exe and the other packaged files) contribute exactly once in both layouts.
 */
export function deriveLogicalBytes(launcherSize) {
  if (!Number.isSafeInteger(launcherSize) || launcherSize <= 0) {
    throw new Error('launcher size must be a positive integer')
  }
  const pinnedNames = Object.keys(NIUBASH_PIN.files)
  if (NIUBASH_GENERATED_FACES.some(name => Object.hasOwn(NIUBASH_PIN.files, name))) {
    refuse('generated argv0 face would override a pinned upstream member')
  }
  const winuxcmdSize = NIUBASH_PIN.sizes[NIUBASH_WINUXCMD]
  if (!Number.isSafeInteger(winuxcmdSize) || winuxcmdSize <= 0) throw new Error('frozen winuxcmd.exe size is invalid')
  const pinnedBytes = pinnedNames.reduce((total, name) => total + NIUBASH_PIN.sizes[name], 0)
  const faceCount = NIUBASH_GENERATED_FACES.length
  const currentFaceBytes = faceCount * winuxcmdSize
  const candidateFaceBytes = faceCount * launcherSize
  const currentBytes = pinnedBytes + currentFaceBytes
  const candidateBytes = pinnedBytes + candidateFaceBytes
  const upstreamMembers = pinnedNames
    .filter(name => name.startsWith('winuxcmd/usr/bin/') && name.endsWith('.exe'))
    .sort()
  return Object.freeze({
    pinnedFileCount: pinnedNames.length,
    pinnedBytes,
    winuxcmdSize,
    faceCount,
    currentFaceBytes,
    candidateFaceBytes,
    currentBytes,
    candidateBytes,
    savedBytes: currentBytes - candidateBytes,
    upstreamMembers: Object.freeze(upstreamMembers),
  })
}

/**
 * Build the regular-file entries for one simulated layout. Pinned members always stream
 * from the verified tree unchanged; only generated faces take the layout's face bytes.
 * The provenance.json receipt is payload in both layouts, never a trust anchor.
 */
export function buildLayoutEntries({ tree, winuxcmdBytes, launcherBytes, receiptBytes, layout }) {
  if (layout !== 'current' && layout !== 'candidate') throw new Error(`unknown layout: ${layout}`)
  if (typeof tree !== 'string' || !path.isAbsolute(tree)) throw new Error('entry tree must be an absolute path')
  const winuxcmd = byteView(winuxcmdBytes)
  const launcher = byteView(launcherBytes)
  const receipt = byteView(receiptBytes)
  const faceBytes = layout === 'current' ? winuxcmd : launcher
  const entries = []
  for (const name of Object.keys(NIUBASH_PIN.files)) {
    entries.push({
      name: `${TREE_PREFIX}${name}`,
      size: NIUBASH_PIN.sizes[name],
      source: { kind: 'file', file: path.join(tree, name), expectedSha256: NIUBASH_PIN.files[name] },
    })
  }
  for (const name of NIUBASH_GENERATED_FACES) {
    entries.push({ name: `${TREE_PREFIX}${name}`, size: faceBytes.length, source: { kind: 'bytes', bytes: faceBytes } })
  }
  entries.push({
    name: `${TREE_PREFIX}${NIUBASH_RECEIPT}`,
    size: receipt.length,
    source: { kind: 'bytes', bytes: receipt },
  })
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index].name === entries[index - 1].name) throw new Error(`duplicate layout entry: ${entries[index].name}`)
  }
  return entries
}

/** Split a member path into ustar's 100-byte name and 155-byte prefix fields. */
function splitUstarPath(name) {
  if (typeof name !== 'string' || name.length === 0 || name.includes('\\') || name.startsWith('/')
    || name.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`invalid tar member name: ${name}`)
  }
  if (Buffer.byteLength(name) <= 100) return { prefix: '', name }
  for (let index = name.length - 1; index > 0; index -= 1) {
    if (name[index] !== '/') continue
    const prefix = name.slice(0, index)
    const base = name.slice(index + 1)
    if (base.length === 0) continue
    if (Buffer.byteLength(base) > 100) continue
    if (Buffer.byteLength(prefix) > 155) continue
    return { prefix, name: base }
  }
  throw new Error(`tar member path cannot be represented in ustar: ${name}`)
}

function octalField(value, width) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('tar numeric field must be a non-negative safe integer')
  const text = value.toString(8)
  if (text.length > width - 1) throw new Error('tar numeric field overflow')
  return `${text.padStart(width - 1, '0')}\0`
}

/** Fixed-metadata ustar header for one regular file; both layouts use identical headers. */
function regularFileHeader(name, size) {
  const split = splitUstarPath(name)
  const header = Buffer.alloc(512)
  header.write(split.name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(octalField(size, 12), 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header.write('0', 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write(octalField(0, 8), 329, 8, 'ascii')
  header.write(octalField(0, 8), 337, 8, 'ascii')
  if (split.prefix !== '') header.write(split.prefix, 345, 155, 'utf8')
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

function validateEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('tar simulation needs at least one regular-file entry')
  const seen = new Set()
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') throw new Error('tar simulation entry must be an object')
    splitUstarPath(entry.name)
    if (seen.has(entry.name)) throw new Error(`duplicate tar member: ${entry.name}`)
    seen.add(entry.name)
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(`invalid tar member size: ${entry.name}`)
    if (entry.source === null || typeof entry.source !== 'object') throw new Error(`missing tar member source: ${entry.name}`)
    if (entry.source.kind === 'bytes') {
      const bytes = byteView(entry.source.bytes)
      if (bytes.length !== entry.size) throw new Error(`tar member size mismatch: ${entry.name}`)
    } else if (entry.source.kind === 'file') {
      if (typeof entry.source.file !== 'string' || entry.source.file === '') throw new Error(`invalid tar member file: ${entry.name}`)
      if (entry.source.expectedSha256 !== undefined && !/^[0-9a-f]{64}$/u.test(entry.source.expectedSha256)) {
        throw new Error(`invalid tar member checksum expectation: ${entry.name}`)
      }
    } else {
      throw new Error(`unknown tar member source kind: ${String(entry.source.kind)}`)
    }
  }
}

/**
 * A gzip stream over a ustar stream of the supplied regular-file entries. File entries are
 * read in bounded chunks, byte entries are yielded in reused 64 KiB views, and a file entry
 * whose size or expected SHA-256 changes while streaming fails the pipeline.
 */
export function createTarGzipStream(entries) {
  validateEntries(entries)
  async function* generate() {
    for (const entry of entries) {
      yield regularFileHeader(entry.name, entry.size)
      if (entry.source.kind === 'bytes') {
        const bytes = byteView(entry.source.bytes)
        for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
          yield bytes.subarray(offset, Math.min(offset + CHUNK_BYTES, bytes.length))
        }
      } else {
        const digest = entry.source.expectedSha256 === undefined ? null : createHash('sha256')
        const stream = fs.createReadStream(entry.source.file, { highWaterMark: CHUNK_BYTES })
        let written = 0
        for await (const chunk of stream) {
          const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          written += data.length
          if (written > entry.size) {
            throw new Error(`tar simulation input grew beyond its verified size: ${entry.name}`)
          }
          if (digest !== null) digest.update(data)
          yield data
        }
        if (written !== entry.size) throw new Error(`tar simulation input size changed: ${entry.name}`)
        if (digest !== null && digest.digest('hex') !== entry.source.expectedSha256) {
          throw new Error(`tar simulation input checksum changed: ${entry.name}`)
        }
      }
      const padding = (512 - (entry.size % 512)) % 512
      if (padding > 0) yield Buffer.alloc(padding)
    }
    yield Buffer.alloc(1024)
  }
  const source = Readable.from(generate(), { objectMode: false })
  const gzip = createGzip()
  // Errors are propagated to the returned gzip stream (pipeline destroys it on failure).
  void pipeline(source, gzip).catch(() => {})
  return gzip
}

class ByteCounter extends Writable {
  constructor() {
    super()
    this.bytes = 0
  }

  _write(chunk, _encoding, callback) {
    this.bytes += chunk.length
    callback()
  }
}

/** Count the compressed bytes without materializing the tar or gzip stream. */
export async function measureTarGzip(entries) {
  const stream = createTarGzipStream(entries)
  const tarBytes = 1024 + entries.reduce((total, entry) => total + 512 + Math.ceil(entry.size / 512) * 512, 0)
  const counter = new ByteCounter()
  await pipeline(stream, counter)
  return { tarBytes, gzipBytes: counter.bytes }
}

function logInputs(log, options, launcher, verified, derived, entriesCount) {
  log('Niubash lightweight-entry packaging comparison (manual, offline, simulated)')
  log(`frozen pin: Niubash ${NIUBASH_PIN.upstreamVersion}; winuxcmd.exe ${derived.winuxcmdSize} bytes; ${derived.pinnedFileCount} pinned files`)
  log(`--tree verified against the frozen pin: ${verified.tree}`)
  log(`winuxcmd.exe SHA-256 (caller expectation equals frozen pin): ${verified.winuxcmdSha256}`)
  log(`--launcher verified x64 PE: ${options.launcher}`)
  log(`launcher bytes: ${launcher.size}; limit ${MAX_LAUNCHER_BYTES} bytes (192 KiB)`)
  log('')
  log(`generated argv0 faces derived from the existing face set: ${derived.faceCount}`)
  log(`upstream members retained unchanged (never overridden): ${derived.upstreamMembers.length} [${derived.upstreamMembers.join(', ')}]`)
  log('logical bytes derived from the frozen inventory and generated face set (receipt, tar and gzip framing excluded):')
  log(`  current (every generated face is a full winuxcmd.exe): ${derived.currentBytes}`)
  log(`  candidate (every generated face is the supplied launcher): ${derived.candidateBytes}`)
  log(`  saved logical bytes: ${derived.savedBytes} (${percent(derived.savedBytes, derived.currentBytes)})`)
  log('')
  log(`streaming local tar.gz simulation of the Niubash subtree as independent regular files (${entriesCount} entries):`)
}

export async function runCli(argv, io = {}) {
  const log = io.log ?? console.log
  const error = io.error ?? console.error
  try {
    const options = parseOptions(argv)
    if (options.help) {
      log(USAGE)
      return 0
    }
    const launcher = verifyLauncherInput({ launcher: options.launcher, expectedSha256: options.launcherSha256 })
    const verified = verifyTreeInput({ tree: options.tree, expectedWinuxcmdSha256: options.winuxcmdSha256 })
    const derived = deriveLogicalBytes(launcher.size)
    const common = {
      tree: verified.tree,
      winuxcmdBytes: verified.winuxcmdBytes,
      launcherBytes: launcher.launcherBytes,
      receiptBytes: verified.receiptBytes,
    }
    const currentEntries = buildLayoutEntries({ ...common, layout: 'current' })
    const candidateEntries = buildLayoutEntries({ ...common, layout: 'candidate' })
    logInputs(log, options, launcher, verified, derived, currentEntries.length)
    const current = await measureTarGzip(currentEntries)
    log(`  current simulated tar.gz: ${current.gzipBytes} bytes (tar ${current.tarBytes} bytes)`)
    const candidate = await measureTarGzip(candidateEntries)
    log(`  candidate simulated tar.gz: ${candidate.gzipBytes} bytes (tar ${candidate.tarBytes} bytes)`)
    const savedGzip = current.gzipBytes - candidate.gzipBytes
    log(`  saved simulated tar.gz bytes: ${savedGzip} (${percent(savedGzip, current.gzipBytes)})`)
    log('')
    log('SIMULATION CAVEAT: this is not an npm pack result. It is a local ustar+gzip stream of only the Niubash')
    log('subtree as independent regular files. A real npm tarball also carries outer package files and metadata,')
    log('directory entries, npm tar ordering/ownership/mode/mtime/PAX choices and gzip framing; npm pack may')
    log('encode staging hardlinks as TAR links before registry unpacking. Compare the two layouts above only')
    log('with each other; neither number is a published npm tarball size.')
    log(`${NIUBASH_RECEIPT} is streamed as payload only and is never used as a trust anchor or expected digest.`)
    log('No network, no payload execution, no file writes and no input modification.')
    log('Result: SIMULATED comparison complete (exit 0), not a real npm package measurement.')
    return 0
  } catch (cause) {
    if (cause instanceof Refusal) {
      error(`REFUSED: ${errorMessage(cause)}`)
      return 2
    }
    error(`FAILED: ${errorMessage(cause)}`)
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }, (cause) => {
    console.error(`FAILED: ${errorMessage(cause)}`)
    process.exitCode = 1
  })
}
