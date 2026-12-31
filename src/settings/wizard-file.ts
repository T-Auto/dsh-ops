/**
 * Where the wizard's catalog lives, and how it reaches the disk.
 *
 * The document is operator data under the DSH home, so it is written the way every
 * other OPS-owned file is: a private directory, a temporary file beside the target, a
 * rename, and a read-back that runs the catalog parser over what actually landed.
 *
 * @module dsh-ops/settings/wizard-file
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_CATALOG_LIMITS, readIndexText, type CatalogLimits } from '../ptc/tool-index.js'

/** Temporary local copy for catalogDocument until phase 3 removes the legacy writer. */
type ProposedTool =
  | { id: string; name: string; description: string; kind: 'host'; target: string }
  | { id: string; name: string; description: string; kind: 'executor'; executor: string }

/** Missing is distinct from an existing document that cannot be validated. */
export function readExisting(file: string, home?: string, limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): string | undefined {
  try { return readIndexText(file, 'existing catalog', home, limits) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Where a catalog document resolves to. */
export interface CatalogTarget { relative: string; absolute: string }

/** One refusal, in the shape the caller reports instead of throwing at the page. */
export interface CatalogRefusal { reason: string }

/** OPS state files a catalog document must never overwrite. */
const INTERNAL_STATE_FILES = new Set(['dsh-ops/wizard.json', 'dsh-ops/catalog-state.json', 'dsh-ops/catalog-policy.json'])
const INTERNAL_STATE_PREFIXES = ['dsh-ops/catalog-versions/']

/**
 * Resolve the row's `toolIndexFile` against the DSH home.
 *
 * The same rules the reader applies, checked before a write instead of after: the
 * path is relative, has no empty or `..` segment, and cannot leave the home. A
 * configured value that fails here means the reader would refuse the file too, so
 * writing it would only produce a warning on the next mount.
 * @param userFile - the configured value.
 * @param home - the DSH home.
 * @returns the resolved target, or the reason it cannot be used.
 */
export function resolveCatalogTarget(userFile: string | undefined, home: string): CatalogTarget | CatalogRefusal {
  if (userFile === undefined || userFile.trim() === '') return { reason: 'the ops-ptc row has no toolIndexFile configured' }
  if (path.isAbsolute(userFile) || /^[A-Za-z]:/u.test(userFile)) return { reason: 'toolIndexFile must be relative to the DSH home' }
  const segments = userFile.split(/[\\/]+/u)
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    return { reason: 'toolIndexFile must not contain empty, "." or ".." segments' }
  }
  const absolute = path.resolve(home, userFile)
  const root = path.resolve(home)
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return { reason: 'toolIndexFile must stay inside the DSH home' }
  const normalized = process.platform === 'win32' ? segments.join('/').toLowerCase() : segments.join('/')
  if (INTERNAL_STATE_FILES.has(normalized) || INTERNAL_STATE_PREFIXES.some(prefix => normalized.startsWith(prefix))) {
    return { reason: 'toolIndexFile must not name an internal maintenance state file' }
  }
  return { relative: userFile, absolute }
}

/**
 * Render the catalog document for accepted entries.
 * @param tools - the entries to write, already reduced to their allowed keys.
 * @param metadata - preserve extra document fields accepted by the reader.
 * @returns the JSON text, newline-terminated.
 */
export function catalogDocument(tools: readonly ProposedTool[], metadata: Record<string, unknown> = {}): string {
  const version = metadata.version === 3 ? 3 : 2
  return JSON.stringify({ ...metadata, version, tools }, null, 2) + '\n'
}

/**
 * Write one file atomically: temporary sibling, then rename.
 *
 * A half-written catalog would be refused by the parser and degrade the whole row to
 * the bundled document, so the rename is what makes the write all-or-nothing.
 *
 * The literal path check in `resolveCatalogTarget` cannot see a symlink: a directory
 * under the home that points elsewhere would put the temporary file — and the rename
 * that follows it — outside the home, which is exactly the boundary the reader
 * enforces with `realpath`. The same boundary is therefore re-checked here, against
 * the resolved parent, after the directory exists.
 * @param absolute - the target file.
 * @param text - the exact contents.
 * @param root - the directory the write must stay inside; omitted by fixtures only.
 * @param expected - when provided, recheck the reviewed contents just before rename.
 */
export function writeCatalogAtomic(absolute: string, text: string, root?: string, expected?: { previous?: string }, limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): void {
  const directory = path.dirname(absolute)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (root !== undefined) {
    const realRoot = fs.realpathSync.native(root)
    const realDirectory = fs.realpathSync.native(directory)
    if (realDirectory !== realRoot && !realDirectory.startsWith(realRoot + path.sep)) {
      throw new Error('the catalog directory resolves outside the DSH home')
    }
    try {
      // A symlink here is replaced by the rename rather than followed, but the reader
      // refuses a symlinked document, so overwriting one silently would hide the fact
      // that the operator pointed the row somewhere it will never load.
      if (!fs.lstatSync(absolute).isFile()) throw new Error('the catalog path exists and is not a regular file')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const temporary = absolute + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 })
    if (root !== undefined) {
      // Re-check immediately before the rename. Node offers no openat-style write, so a
      // process that swaps a directory for a symlink between the first check and this one
      // cannot be excluded outright; re-resolving here narrows the window to the rename
      // itself, and the trust boundary is the operator's own home either way — the reader
      // makes the same assumption when it realpaths the document.
      const realRoot = fs.realpathSync.native(root)
      const realParent = fs.realpathSync.native(path.dirname(temporary))
      if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
        throw new Error('the catalog directory resolves outside the DSH home')
      }
    }
    if (expected) {
      const current = readExisting(absolute, root, limits)
      if (current !== expected.previous) throw new Error('the catalog changed before commit')
    }
    fs.renameSync(temporary, absolute)
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }) } catch { /* the rename never happened; nothing else to clean */ }
    throw error
  }
}

/**
 * Read the current document, if any.
 * @param absolute - the target file.
 * @returns the text, or undefined when the file does not exist.
 */
export function readCatalog(absolute: string): string | undefined {
  try { return fs.readFileSync(absolute, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
