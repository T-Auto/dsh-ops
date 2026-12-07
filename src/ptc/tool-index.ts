import fs from 'node:fs'
import path from 'node:path'
import { capability, FILE_TOOLS, PTC_TOOLS } from '../capabilities/registry.js'
import { dshHome } from '../paths.js'
import { PACKAGE_ROOT } from './runtime.js'

export interface ToolIndexConfig { userFile?: string
  /**
   * Optional fallback channel for an unreadable user catalog.
   *
   * When provided, a user catalog that cannot be read, parsed or trusted is
   * reported here and the bundled catalog is returned alone; when absent, the
   * error propagates. The caller decides, because only it knows whether losing the
   * whole directory is worse than losing the operator's extra entries.
   */
  onUserError?: (reason: string) => void }
/**
 * Which trust domain a catalog entry came from.
 *
 * 'ops' means the entry ships with this package (catalogs/ops-tools.json);
 * 'user' means it was read from a file under the DSH home. The distinction is
 * load-bearing: src/publication/ptc.ts renders the system-prompt directory from
 * 'ops' entries only, because a user file holds data that anything able to write
 * the DSH home can influence, and it must never reach a system prompt. Making the
 * field required — instead of optional — means a future construction site cannot
 * silently drop the tag and re-open that injection channel.
 */
export type IndexedToolSource = 'ops' | 'user'
export interface IndexedTool { id: string; name: string; description: string; executor: string
  /** Where the entry came from; only 'ops' entries may enter the system prompt. */
  source: IndexedToolSource }
export interface ToolIndex { entries: readonly IndexedTool[]; sourceCount: number }
const MAX_FILE_BYTES = 256 * 1024
const MAX_ENTRIES = 256
const EXECUTORS = new Set<string>([...FILE_TOOLS, ...PTC_TOOLS])

/**
 * The one id grammar for a catalog entry.
 *
 * Three surfaces accept an id: the catalog parser, the "id:" prefix of
 * ops_discover_tool and ops_tool_info. They used to carry three copies of this
 * literal; one exported source keeps them from drifting, which would otherwise
 * let discovery accept an id the parser rejects (or the reverse).
 */
export const INDEXED_TOOL_ID = /^[a-z][a-z0-9._-]{0,63}$/u
/** Narrow an unknown value to an id this catalog and its lookups both accept. */
export function isIndexedToolId(value: unknown): value is string {
  return typeof value === 'string' && INDEXED_TOOL_ID.test(value)
}

/**
 * Characters a catalog name or description may never contain.
 *
 * The previous guard covered C0 and DEL only, which still admitted U+2028 LINE
 * SEPARATOR, U+2029 PARAGRAPH SEPARATOR, U+0085 NEL, zero-width formatting
 * characters and bidi overrides. Both the system-prompt directory and a tool
 * result render such a value on a line of its own, so one attacker-supplied
 * description could produce an extra "- id: name — description" line: forged
 * catalog structure that reads as authoritative. Rejecting whole Unicode
 * categories closes the channel instead of enumerating today's known characters:
 * Cc covers C0/C1 controls (including U+0085), Cf covers format characters
 * (zero-width joiners/spaces, bidi overrides, BOM), and Zl/Zp cover the two line
 * and paragraph separators. Letters, digits, punctuation and symbols stay
 * allowed, so CJK and emoji-bearing user text still parse; the bundled catalog is
 * plain ASCII and validates unchanged.
 */
const NON_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
/** One bounded single-line printable value: no padding, no control or format letter. */
function printable(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim() === value && value.length >= 1
    && value.length <= max && !NON_PRINTABLE.test(value)
}

/**
 * Parse one catalog document.
 *
 * 'label' names the document in every error (the caller knows whether it is the
 * bundled or the user file); 'origin' is stamped onto every entry so downstream
 * code can separate OPS-authored entries from user JSON without re-guessing which
 * file an entry came from. Every field is validated before it can reach a prompt
 * or a search result, and any violation throws: whether a bad user catalog
 * degrades to the bundled one or aborts the mount is the caller's decision.
 */
export function parseToolIndex(value: unknown, label: string, origin: IndexedToolSource = 'ops'): IndexedTool[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must contain a JSON object')
  const raw = value as Record<string, unknown>
  if (raw.version !== 1 || !Array.isArray(raw.tools)) throw new Error(label + ' must use version 1 and a tools array')
  if (raw.tools.length > MAX_ENTRIES) throw new Error(label + ' exceeds the 256-entry limit')
  const ids = new Set<string>()
  return raw.tools.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(label + ' tools[' + index + '] must be an object')
    const entry = item as Record<string, unknown>
    const { id, name, description, executor } = entry
    if (Object.keys(entry).some(key => !['id', 'name', 'description', 'executor'].includes(key))) throw new Error(label + ' tools[' + index + '] has unknown fields')
    if (!isIndexedToolId(id)) throw new Error(label + ' tools[' + index + '].id is invalid')
    if (ids.has(id)) throw new Error(label + ' contains duplicate id ' + id)
    if (!printable(name, 80)) throw new Error(label + ' tools[' + index + '].name must be one line of printable text')
    if (!printable(description, 96)) throw new Error(label + ' tools[' + index + '].description must be one line of printable text')
    if (typeof executor !== 'string' || !EXECUTORS.has(executor) || !capability(executor)) throw new Error(label + ' tools[' + index + '].executor is not a built-in OPS executor')
    ids.add(id)
    return { id, name, description, executor, source: origin }
  })
}

/**
 * Read one catalog document as JSON.
 *
 * JSON.parse reports a SyntaxError that names neither the file nor the catalog,
 * which made a malformed user catalog indistinguishable from a package bug. The
 * label is prepended here so every failure downstream can say which document it
 * came from.
 */
function readJson(file: string, label: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (error) { throw new Error(label + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error))) }
}

function readIndex(file: string, label: string, origin: IndexedToolSource, root?: string): IndexedTool[] {
  const link = fs.lstatSync(file)
  if (link.isSymbolicLink()) throw new Error(label + ' must not be a symbolic link')
  if (!link.isFile() || link.size > MAX_FILE_BYTES) throw new Error(label + ' must be a regular JSON file no larger than 256 KiB')
  const realFile = fs.realpathSync.native(file)
  if (root !== undefined) {
    const realRoot = fs.realpathSync.native(root)
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) throw new Error(label + ' must resolve within the DSH home')
  }
  return parseToolIndex(readJson(file, label), label, origin)
}

/**
 * Load the bundled catalog, optionally followed by a user catalog.
 *
 * The bundled file is tagged source:'ops' on every branch, including the
 * no-user-file branch that used to return untagged entries. That asymmetry is
 * exactly why filtering the prompt by source was unsafe before: filtering an
 * untagged default branch would have emptied the default directory instead of
 * closing the injection. Both branches now carry the tag, so the renderer may
 * filter unconditionally, and a user catalog still appends entries that remain
 * searchable and selectable by exact id.
 */
export function loadToolIndex(config: ToolIndexConfig = {}): ToolIndex {
  const bundledPath = path.join(PACKAGE_ROOT, 'catalogs', 'ops-tools.json')
  const bundled = readIndex(bundledPath, 'OPS bundled index', 'ops')
  if (!config.userFile) return { entries: bundled, sourceCount: 1 }
  try {
    const home = dshHome()
    const userPath = path.resolve(home, config.userFile)
    if (userPath !== home && !userPath.startsWith(home + path.sep)) throw new Error('user tool index path must stay under the DSH home')
    const user = readIndex(userPath, 'user tool index', 'user', home)
    const ids = new Set(bundled.map(entry => entry.id))
    for (const entry of user) if (ids.has(entry.id)) throw new Error('user tool index cannot shadow OPS entry id ' + entry.id)
    return { entries: [...bundled, ...user], sourceCount: 2 }
  } catch (error) {
    // The bundled catalog is read above, outside this guard: a broken package is
    // never softened. Only the user document can degrade, and only when the caller
    // supplied a channel to report why.
    if (!config.onUserError) throw error
    config.onUserError(error instanceof Error ? error.message : String(error))
    return { entries: bundled, sourceCount: 1 }
  }
}

export function searchToolIndex(index: ToolIndex, query: string, limit = 8): IndexedTool[] {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const ranked = index.entries.map(entry => {
    const text = (entry.id + ' ' + entry.name + ' ' + entry.description + ' ' + entry.executor).toLocaleLowerCase()
    return { entry, score: terms.reduce((score, term) => score + (text.includes(term) ? 1 : 0), 0) }
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
  return ranked.slice(0, Math.max(1, Math.min(limit, 16))).map(item => item.entry)
}
