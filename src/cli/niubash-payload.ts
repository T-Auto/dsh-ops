/** Frozen complete Niubash distribution. Receipts describe bytes; only this manifest authorizes them. */
import { NIUBASH_FACES, NIUBASH_WINUXCMD, niubashFacePath } from '../niubash/faces.js'
import { unsealDirectorySync } from '../niubash/seal.js'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import manifest from './niubash-payload-manifest.json' with { type: 'json' }

Object.freeze(manifest.launcher)
Object.freeze(manifest.files)
Object.freeze(manifest.sizes)
Object.freeze(manifest.directories)
export const NIUBASH_PIN = Object.freeze(manifest)
export const NIUBASH_RECEIPT = 'provenance.json'
export const NIUBASH_PACKAGE_PATH = 'runtime/win32-x64/niubash'
export const NIUBASH_HOME_PATH = 'dsh-ops/shells/niubash'
/** One message from an unknown throwable; this module stays inside the release module closure, so it
 * borrows no host-side helper. */
const errorText = (error: unknown): string => (error instanceof Error && typeof error.message === 'string' ? error.message : String(error))
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const niubashFileHash = (file: string) => digest(fs.readFileSync(file))
const files: Readonly<Record<string, string>> = manifest.files
const sizes: Readonly<Record<string, number>> = manifest.sizes

/** argv0 faces the installation tree must carry beside winuxcmd.exe; generated once from the pin. */
export const NIUBASH_GENERATED_FACES: readonly string[] = Object.freeze(
  NIUBASH_FACES.map(niubashFacePath).filter(name => !Object.hasOwn(files, name)),
)
/** Upstream sibling aliases of winuxcmd.exe that sit in the same directory and dispatch cleanly
 * through the lightweight launcher instead of a 9.2 MiB copy. (`awk.exe` and `gawk.exe` keep their
 * upstream bytes because winuxcmd mis-parses their argv[0] when invoked through a launcher.) */
export const NIUBASH_UPSTREAM_WINUXCMD_ALIASES: readonly string[] = Object.freeze([
  'winuxcmd/usr/bin/env.exe',
])
const UPSTREAM_WINUXCMD_ALIAS_SET = new Set(NIUBASH_UPSTREAM_WINUXCMD_ALIASES)
/** Every argv0 face materialized with the lightweight launcher binary. */
export const NIUBASH_LAUNCHER_FACES: readonly string[] = Object.freeze([
  ...NIUBASH_UPSTREAM_WINUXCMD_ALIASES,
  ...NIUBASH_GENERATED_FACES,
])

/** One metadata-only member check. The name stays verbatim for diagnostics; the relative path is
 * normalized once from the frozen manifest and only joined with the live tree directory per call. */
interface NiubashMemberCheck {
  readonly name: string
  readonly relative: string
  readonly size: number
}
const memberCheck = (name: string, size: number): NiubashMemberCheck =>
  Object.freeze({ name, relative: path.join(name), size })
/** Immutable module-level checklist: no filesystem state is cached, every selection still lstats
 * every member. Covers the frozen upstream members except the sibling winuxcmd.exe aliases,
 * which are checked against the launcher size budget and uniform size in {@link inspectNiubashTree}. */
const NIUBASH_MEMBER_CHECKS: readonly NiubashMemberCheck[] = Object.freeze(
  Object.entries(sizes)
    .filter(([name]) => !UPSTREAM_WINUXCMD_ALIAS_SET.has(name))
    .map(([name, size]) => memberCheck(name, size)),
)
const NIUBASH_LAUNCHER_FACE_CHECKS: readonly { readonly name: string; readonly relative: string }[] = Object.freeze(
  NIUBASH_LAUNCHER_FACES.map(name => Object.freeze({ name, relative: path.join(name) })),
)

/** Digest of the compiled inventory; also the legacy prepared-cache version key used only by offline cleanup. */
export const NIUBASH_MANIFEST_SHA256 = createHash('sha256')
  .update(JSON.stringify({ directories: manifest.directories, launcher: manifest.launcher, files, sizes })).digest('hex')

type TarEntry = { name: string; type: string; bytes: Buffer; link: string }
const text = (bytes: Buffer) => bytes.toString('utf8').replace(/\0.*$/su, '')

/** Reject Windows aliases, traversal, ADS, and absolute paths before any filesystem write. */
export function safeNiubashMember(name: string) {
  if (!name || /[\\:\x00-\x1f]/u.test(name) || name.startsWith('/')
    || name.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/u.test(part)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) {
    throw Error(`Unsafe Niubash archive member: ${name}`)
  }
  return name
}

/** Minimal strict ustar reader: no external extractor, symlinks, devices, PAX, or path rewriting. */
export function readNiubashTar(tar: Buffer): TarEntry[] {
  const entries: TarEntry[] = []
  const names = new Set<string>()
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) {
      if (tar.subarray(offset).some(byte => byte !== 0)) throw Error('Trailing data in Niubash tar')
      return entries
    }
    const octal = (start: number, end: number) => {
      const value = text(header.subarray(start, end)).trim()
      if (!/^[0-7]+$/u.test(value)) throw Error('Invalid Niubash tar numeric field')
      return Number.parseInt(value, 8)
    }
    const checksum = octal(148, 156)
    let actual = 0
    for (let index = 0; index < 512; index++) actual += index >= 148 && index < 156 ? 32 : header[index]
    if (checksum !== actual) throw Error('Niubash tar header checksum mismatch')
    const prefix = text(header.subarray(345, 500))
    const raw = `${prefix ? `${prefix}/` : ''}${text(header.subarray(0, 100))}`
    const name = safeNiubashMember(raw.replace(/\/$/u, ''))
    const key = name.toLowerCase()
    if (names.has(key)) throw Error(`Duplicate Niubash tar member: ${name}`)
    names.add(key)
    const type = text(header.subarray(156, 157)) || '0'
    if (!['0', '1', '5'].includes(type)) throw Error(`Unsupported Niubash tar member type: ${type}`)
    const size = octal(124, 136)
    if (!Number.isSafeInteger(size) || size < 0 || (type !== '0' && size !== 0)
      || offset + 512 + size > tar.length) throw Error('Truncated or invalid Niubash tar member')
    const link = text(header.subarray(157, 257))
    if (type === '1') safeNiubashMember(link)
    entries.push({ name, type, link, bytes: tar.subarray(offset + 512, offset + 512 + size) })
    offset += 512 + Math.ceil(size / 512) * 512
  }
  throw Error('Missing Niubash tar terminator')
}

/** The archive hash is checked before decompression; every file is checked against the frozen inventory. */
export function verifiedNiubashArchive(archive: string) {
  const bytes = fs.readFileSync(archive)
  if (bytes.length !== manifest.archiveBytes || digest(bytes) !== manifest.archiveSha256) {
    throw Error('Niubash archive checksum/size mismatch; refusing unpinned bytes')
  }
  const entries = readNiubashTar(gunzipSync(bytes, { maxOutputLength: 80 * 1024 * 1024 }))
  const contents = new Map<string, Buffer>()
  const directories = new Set<string>()
  for (const entry of entries) {
    if (entry.name === manifest.prefix.slice(0, -1) && entry.type === '5') continue
    if (!entry.name.startsWith(manifest.prefix)) throw Error(`Wrong Niubash archive root: ${entry.name}`)
    const relative = entry.name.slice(manifest.prefix.length)
    if (entry.type === '5') { directories.add(relative); continue }
    const data = entry.type === '1' ? contents.get(entry.link) : entry.bytes
    if (!data) throw Error(`Invalid Niubash hardlink: ${entry.name}`)
    if (!Object.hasOwn(files, relative) || data.length !== sizes[relative] || digest(data) !== files[relative]) throw Error(`Niubash member checksum mismatch: ${relative}`)
    contents.set(entry.name, data)
  }
  if (contents.size !== Object.keys(files).length || directories.size !== manifest.directories.length
    || manifest.directories.some(name => !directories.has(name))) throw Error('Incomplete Niubash archive tree')
  return contents
}

function noLinks(directory: string) {
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    // Only a genuinely absent path continues to its ancestors. Links, dangling links and
    // permission or I/O errors from lstatSync are refused instead of being skipped.
    const entry = fs.lstatSync(current, { throwIfNoEntry: false })
    if (entry?.isSymbolicLink()) throw Error(`Niubash path is a link: ${current}`)
    if (path.dirname(current) === current) break
  }
}

export const NIUBASH_EXECUTION_DIRECTORIES = ['winuxcmd/usr/local', 'winuxcmd/usr/local/bin', 'winuxcmd/etc', 'winuxcmd/var', 'winuxcmd/dev', 'winuxcmd/dev/shm']

/** Verify a buffer is a non-DLL x64 PE32+ executable within the launcher size budget. */
export function assertLauncherPeBytes(bytes: Buffer): void {
  if (bytes.length === 0 || bytes.length > manifest.launcher.maxBytes) {
    throw Error(`Niubash launcher size ${bytes.length} is outside 1..${manifest.launcher.maxBytes} bytes`)
  }
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
    throw Error('Niubash launcher is not a PE image: missing MZ header')
  }
  const peOffset = bytes.readUInt32LE(0x3c)
  if (peOffset < 0x40 || peOffset + 26 > bytes.length) {
    throw Error('Niubash launcher has a truncated PE header')
  }
  if (bytes[peOffset] !== 0x50 || bytes[peOffset + 1] !== 0x45 || bytes[peOffset + 2] !== 0x00 || bytes[peOffset + 3] !== 0x00) {
    throw Error('Niubash launcher is not a PE image: missing PE signature')
  }
  if (bytes.readUInt16LE(peOffset + 4) !== 0x8664) {
    throw Error('Niubash launcher must be an x64 PE executable')
  }
  const characteristics = bytes.readUInt16LE(peOffset + 22)
  if ((characteristics & 0x0002) === 0 || (characteristics & 0x2000) !== 0) {
    throw Error('Niubash launcher must be an executable image, not a DLL')
  }
  if (bytes.readUInt16LE(peOffset + 24) !== 0x20b) {
    throw Error('Niubash launcher must use PE32+ optional header format')
  }
}

/** Verify the lightweight argv0 launcher bytes and, when present, the pinned launcher source. */
export function verifiedNiubashLauncher(launcherPath?: string): { bytes: Buffer; sha256: string; size: number } {
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const resolved = launcherPath ?? process.env.DSH_OPS_NIUBASH_LAUNCHER_BIN ?? path.join(packageRoot, manifest.launcher.file)
  const bytes = fs.readFileSync(resolved)
  assertLauncherPeBytes(bytes)
  const sourceFile = path.join(packageRoot, manifest.launcher.source)
  if (fs.existsSync(sourceFile) && digest(fs.readFileSync(sourceFile)) !== manifest.launcher.sourceSha256) {
    throw Error(`Niubash launcher source checksum mismatch: ${manifest.launcher.source}`)
  }
  return { bytes, sha256: digest(bytes), size: bytes.length }
}

/** The local receipt must restate the compiled inventory and launcher contract; it never authorizes bytes itself. */
function assertProvenanceReceipt(value: unknown): { sha256: string; bytes: number } {
  const receipt = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const launcher = (receipt.launcher !== null && typeof receipt.launcher === 'object'
    ? receipt.launcher : {}) as Record<string, unknown>
  const launcherBytes = launcher.bytes
  const launcherSha256 = launcher.sha256
  if (receipt.version !== 1 || receipt.archiveSha256 !== manifest.archiveSha256
    || receipt.executableSha256 !== manifest.executableSha256 || receipt.upstreamVersion !== manifest.upstreamVersion
    || launcher.file !== manifest.launcher.file
    || launcher.source !== manifest.launcher.source
    || launcher.sourceSha256 !== manifest.launcher.sourceSha256
    || launcher.maxBytes !== manifest.launcher.maxBytes
    || typeof launcherBytes !== 'number' || !Number.isSafeInteger(launcherBytes)
    || launcherBytes <= 0 || launcherBytes > manifest.launcher.maxBytes
    || typeof launcherSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(launcherSha256)
    || JSON.stringify(receipt.files) !== JSON.stringify(files)
    || JSON.stringify(receipt.sizes) !== JSON.stringify(sizes)) throw Error('Invalid Niubash provenance receipt')
  return { sha256: launcherSha256, bytes: launcherBytes }
}

/** Judge one regular file by metadata alone; the live path is joined on every call. */
function assertNiubashMember(directory: string, name: string, relative: string, size: number): void {
  let stat: fs.Stats
  try { stat = fs.lstatSync(path.join(directory, relative)) } catch { throw Error(`Incomplete Niubash payload: ${name} is missing`) }
  if (!stat.isFile()) throw Error(`Unsafe Niubash payload member: ${name}`)
  if (stat.size !== size) throw Error(`Niubash payload size mismatch: ${name}`)
}

/** One regular file of the expected size, judged by metadata alone. */
export function expectNiubashFile(directory: string, name: string, size: number): void {
  assertNiubashMember(directory, name, name, size)
}

/**
 * Selection check: the pinned inventory is present with its pinned sizes. Reads metadata only.
 * Bytes are trusted at the point they enter this machine ({@link stageNiubashArchive} and the
 * package build); every later writer is the same account that could equally edit this module,
 * so rehashing here would add cost, not protection. Paths outside the inventory are not inspected.
 * The checklist is immutable module state derived from the frozen manifest; each call still checks
 * the live tree from the first member on, without retaining any disk state.
 * @returns the absolute `niu.exe` path.
 */
export function inspectNiubashTree(directory: string): string {
  noLinks(directory)
  for (const { name, relative, size } of NIUBASH_MEMBER_CHECKS) assertNiubashMember(directory, name, relative, size)
  let expectedFaceSize: number | undefined
  for (const { name, relative } of NIUBASH_LAUNCHER_FACE_CHECKS) {
    let stat: fs.Stats
    try { stat = fs.lstatSync(path.join(directory, relative)) } catch { throw Error(`Incomplete Niubash payload: ${name} is missing`) }
    if (!stat.isFile()) throw Error(`Unsafe Niubash payload member: ${name}`)
    if (stat.size <= 0 || stat.size > manifest.launcher.maxBytes) {
      throw Error(`Niubash payload size mismatch: ${name}`)
    }
    if (expectedFaceSize === undefined) expectedFaceSize = stat.size
    else if (stat.size !== expectedFaceSize) throw Error(`Niubash payload size mismatch: ${name}`)
  }
  return path.join(directory, manifest.executable)
}

/**
 * Installation verification: rehash every byte of a pristine tree against the compiled inventory,
 * require every launcher-backed argv0 face to match the recorded PE32+/x64 launcher, and reject
 * anything else except shell-written state directories. Used where bytes enter or leave this
 * machine, never on the command path (see {@link inspectNiubashTree}).
 */
export function verifyNiubashTree(directory: string) {
  noLinks(directory)
  const receipt = assertProvenanceReceipt(JSON.parse(fs.readFileSync(path.join(directory, NIUBASH_RECEIPT), 'utf8')))
  const seenFiles = new Set<string>()
  const seenFaces = new Set<string>()
  const generatedFaces = new Set(NIUBASH_GENERATED_FACES)
  const launcherFaces = new Set(NIUBASH_LAUNCHER_FACES)
  let checkedFacePe = false
  const walk = (relative: string) => {
    for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name
      const file = path.join(directory, name)
      if (entry.isDirectory()) {
        // State directories are written by the shell at run time; a directly used
        // installation tree acquires them and their contents are never payload.
        if (NIUBASH_EXECUTION_DIRECTORIES.includes(name)) continue
        if (!manifest.directories.includes(name)) throw Error(`Unknown Niubash directory: ${name}`)
        walk(name)
      }
      // pnpm may hardlink package members into its store; byte hashes remain the trust anchor.
      else if (!entry.isFile() || fs.lstatSync(file).isSymbolicLink()) throw Error(`Unsafe Niubash tree member: ${name}`)
      else if (name === NIUBASH_RECEIPT) continue
      else {
        if (launcherFaces.has(name)) {
          const stat = fs.statSync(file)
          if (stat.size !== receipt.bytes || niubashFileHash(file) !== receipt.sha256) {
            throw Error(`Niubash tree checksum mismatch: ${name}`)
          }
          if (!checkedFacePe) {
            assertLauncherPeBytes(fs.readFileSync(file))
            checkedFacePe = true
          }
          if (Object.hasOwn(files, name)) seenFiles.add(name)
          if (generatedFaces.has(name)) seenFaces.add(name)
        } else if (Object.hasOwn(files, name)) {
          if (fs.statSync(file).size !== sizes[name] || niubashFileHash(file) !== files[name]) {
            throw Error(`Niubash tree checksum mismatch: ${name}`)
          }
          seenFiles.add(name)
        } else {
          throw Error(`Niubash tree checksum mismatch: ${name}`)
        }
      }
    }
  }
  walk('')
  // npm omits empty directories; required parents are enforced by the complete file inventory.
  if (seenFiles.size !== Object.keys(files).length) throw Error('Incomplete Niubash payload tree')
  if (seenFaces.size !== generatedFaces.size) throw Error('Incomplete Niubash payload tree: generated argv0 faces are missing')
  return path.join(directory, manifest.executable)
}

/** Build in a fresh sibling, verify before rename, and preserve the previous payload on failure. */
export function stageNiubashArchive(archive: string, target: string, options?: { launcher?: string }) {
  const contents = verifiedNiubashArchive(archive)
  const launcher = verifiedNiubashLauncher(options?.launcher)
  noLinks(target)
  // A previous execution sealed the shared inodes read-only; clear that before the
  // target is replaced or its previous tree is removed.
  unsealDirectorySync(target)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const scratch = fs.mkdtempSync(`${target}.stage-`)
  const previous = `${target}.previous-${randomUUID()}`
  let moved = false
  try {
    for (const directory of manifest.directories) fs.mkdirSync(path.join(scratch, directory), { recursive: true })
    for (const [name, bytes] of contents) {
      const relative = name.slice(manifest.prefix.length)
      if (UPSTREAM_WINUXCMD_ALIAS_SET.has(relative)) continue
      fs.writeFileSync(path.join(scratch, relative), bytes)
    }
    // Materialize every winuxcmd.exe argv0 face (including the 3 sibling upstream aliases)
    // using the lightweight launcher as independent regular files; no 9.2 MiB copies or hardlinks.
    for (const name of NIUBASH_LAUNCHER_FACES) {
      const face = path.join(scratch, name)
      fs.mkdirSync(path.dirname(face), { recursive: true })
      fs.writeFileSync(face, launcher.bytes)
    }
    fs.writeFileSync(path.join(scratch, NIUBASH_RECEIPT), `${JSON.stringify({
      version: 1, backend: 'niubash', upstreamVersion: manifest.upstreamVersion,
      archive: manifest.archive, url: manifest.url, archiveSha256: manifest.archiveSha256,
      archiveBytes: manifest.archiveBytes, executable: manifest.executable,
      executableSha256: manifest.executableSha256,
      launcher: { ...manifest.launcher, sha256: launcher.sha256, bytes: launcher.size },
      files, sizes,
    }, null, 2)}\n`)
    verifyNiubashTree(scratch)
    if (fs.existsSync(target)) { fs.renameSync(target, previous); moved = true }
    try { fs.renameSync(scratch, target) } catch (error) {
      if (moved) { fs.renameSync(previous, target); moved = false }
      throw error
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
  // Cleanup is diagnostic only: a refused removal must never turn a completed
  // install into a reported failure, and the sibling it leaves behind is
  // reclaimed by the next provision after the tree verifies.
  if (moved) {
    try {
      unsealDirectorySync(previous)
      fs.rmSync(previous, { recursive: true, force: true })
    } catch (error) {
      console.error('dsh-ops: could not remove the previous Niubash tree ' + previous + ': ' + errorText(error))
    }
  }
  return path.join(target, manifest.executable)
}

/** What one staged sibling of the fixed Niubash target is, and what a reclaim did with it. */
export interface NiubashSiblingDecision {
  /** The decision, in the order a reclaim applies it. */
  action: 'reused' | 'restored' | 'removed' | 'kept'
  /** The sibling this decision is about. */
  path: string
  /** Bytes the sibling occupies. */
  bytes: number
  /** Why it was kept; absent for a decision that changed the filesystem. */
  detail?: string
}

/** Bytes and files below one tree, without following links out of it. */
function treeSize(directory: string): { bytes: number, files: number } {
  let bytes = 0, files = 0
  const walk = (current: string): void => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const file = path.join(current, entry.name)
      let stat
      try { stat = fs.lstatSync(file) } catch { continue }
      if (stat.isSymbolicLink()) continue
      if (entry.isDirectory()) walk(file)
      else { bytes += stat.size; files += 1 }
    }
  }
  walk(directory)
  return { bytes, files }
}

/**
 * Reclaim the siblings an interrupted or failed Niubash install left beside the
 * fixed target: "niubash.stage-*" and "niubash.previous-*".
 *
 * The target is the only authority on what may be reused, restored or removed:
 *  - a complete staged tree is renamed into place when the target is missing
 *    (reuse, which also saves another 108 MiB copy) and removed when it is not;
 *  - a complete previous tree is renamed back when the target is missing
 *    (restore after a failed replacement) and removed when it is not;
 *  - anything that does not verify stays where it is and is reported as kept.
 *
 * Only direct children of the target's own directory are considered, links are
 * never followed, and every deletion is a rename to an aside name first so a
 * refused remove can be retried. A dry run reports the same decisions without
 * changing the filesystem.
 * @param target - the fixed Niubash tree path the sibling names extend.
 * @param options - verification, filesystem and clock injection for tests.
 * @returns one decision per sibling, newest first.
 */
export function reclaimNiubashSiblings(target: string, {
  dryRun = false,
  verify = verifyNiubashTree,
  rename = (from: string, to: string): void => { fs.renameSync(from, to) },
  remove = (aside: string): void => { fs.rmSync(aside, { recursive: true, force: true }) },
  now = Date.now(),
  log = (message: string): void => { console.error(message) },
}: {
  dryRun?: boolean
  verify?: (directory: string) => string
  rename?: (from: string, to: string) => void
  remove?: (aside: string) => void
  now?: number
  log?: (message: string) => void
} = {}): NiubashSiblingDecision[] {
  const parent = path.dirname(target)
  const base = path.basename(target)
  let entries
  try { entries = fs.readdirSync(parent, { withFileTypes: true }) } catch { return [] }
  const stages: { path: string, bytes: number }[] = []
  const previous: { path: string, bytes: number }[] = []
  const decisions: NiubashSiblingDecision[] = []
  for (const entry of entries) {
    if (entry.name === base) continue
    const full = path.join(parent, entry.name)
    if (entry.name.startsWith(base + '.stage-') || entry.name.startsWith(base + '.previous-')) {
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        decisions.push({ action: 'kept', path: full, bytes: 0, detail: 'the sibling is not a plain directory' })
        continue
      }
      const size = treeSize(full)
      if (entry.name.startsWith(base + '.stage-')) stages.push({ path: full, bytes: size.bytes })
      else previous.push({ path: full, bytes: size.bytes })
    }
  }
  const verifyQuietly = (directory: string): boolean => {
    try { verify(directory); return true } catch { return false }
  }
  const moveAsideAndRemove = (full: string, bytes: number): NiubashSiblingDecision => {
    if (dryRun) return { action: 'removed', path: full, bytes }
    const aside = full + '.reclaim-' + now.toString(36)
    try { rename(full, aside) } catch (error) {
      return { action: 'kept', path: full, bytes, detail: 'could not move it aside: ' + errorText(error) }
    }
    try { remove(aside) } catch (error) {
      return { action: 'kept', path: aside, bytes, detail: 'could not remove it: ' + errorText(error) }
    }
    return { action: 'removed', path: full, bytes }
  }
  for (const staged of stages) {
    if (!verifyQuietly(staged.path)) {
      decisions.push({ action: 'kept', path: staged.path, bytes: staged.bytes, detail: 'the staged tree does not verify' })
      continue
    }
    if (!fs.existsSync(target)) {
      if (!dryRun) {
        try { rename(staged.path, target) } catch (error) {
          decisions.push({ action: 'kept', path: staged.path, bytes: staged.bytes, detail: 'could not reuse it: ' + errorText(error) })
          continue
        }
      }
      decisions.push({ action: 'reused', path: staged.path, bytes: staged.bytes })
      log('dsh-ops: reused a complete staged Niubash tree as ' + target)
      continue
    }
    decisions.push(moveAsideAndRemove(staged.path, staged.bytes))
  }
  for (const kept of previous) {
    if (!verifyQuietly(kept.path)) {
      decisions.push({ action: 'kept', path: kept.path, bytes: kept.bytes, detail: 'the previous tree does not verify' })
      continue
    }
    if (!fs.existsSync(target)) {
      if (!dryRun) {
        try { rename(kept.path, target) } catch (error) {
          decisions.push({ action: 'kept', path: kept.path, bytes: kept.bytes, detail: 'could not restore it: ' + errorText(error) })
          continue
        }
      }
      decisions.push({ action: 'restored', path: kept.path, bytes: kept.bytes })
      log('dsh-ops: restored the previous Niubash tree to ' + target)
      continue
    }
    decisions.push(moveAsideAndRemove(kept.path, kept.bytes))
  }
  return decisions
}
