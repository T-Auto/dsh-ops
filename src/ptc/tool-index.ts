import fs from 'node:fs'
import path from 'node:path'
import { capability, FILE_TOOLS, PTC_TOOLS } from '../capabilities/registry.js'
import { isHostToolName } from './host-name.js'
import { dshHome } from '../paths.js'
import { PACKAGE_ROOT } from '../execution/runtime.js'

export interface ToolIndexConfig {
  userFile?: string
  /** Effective caps for the user document; omitted keeps the bundled 256-entry/256-KiB defaults. */
  limits?: CatalogLimits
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
 * 'user' means it was read from a file under the DSH home. The distinction stays
 * load-bearing even though the prompt directory no longer filters on it: a user
 * file holds data that anything able to write the DSH home can influence, so user
 * entries reach the directory only as one line of validated single-line printable
 * text whose name and description are still the parsed, bounded values — never as
 * raw file bytes and never as structure. Origin is what lets a later gate say
 * which trust domain a line came from without re-guessing which file it was read
 * from; making the field required means a new construction site cannot silently
 * drop the tag and erase that distinction.
 */
export type IndexedToolSource = 'ops' | 'user'
export interface IndexedTool { id: string; name: string; description: string; executor: string
  /**
   * Which mount point the entry names.
   *
   * 'executor' points at one of this package's own executors and is mounted by OPS.
   * 'host' names a tool another plugin registered with the host: selecting it lifts
   * the PTC surface lock for that name on the next model step, so the host's own
   * schema becomes visible instead of staying hidden behind the directory.
   */
  kind: 'executor' | 'host'
  /** Where the entry came from; the renderer validates user entries before it prints them. */
  source: IndexedToolSource }
/**
 * One catalog group entry. A group is a discovery entry, never a tool: its id
 * shares the catalog id namespace, while its members are derived at runtime from
 * the host tools whose names start with one of its prefixes.
 */
export interface IndexedGroup { id: string; name: string; description: string; prefixes: readonly string[] }
export interface ToolIndex { entries: readonly IndexedTool[]; groups: readonly IndexedGroup[]; sourceCount: number }
/** The parsed pieces of one catalog document. */
export interface ParsedToolIndex { entries: IndexedTool[]; groups: IndexedGroup[] }
/** A synthetic member selection key split back into its group and host target. */
export interface GroupSelection { group: IndexedGroup; target: string }
export const MAX_FILE_BYTES = 256 * 1024
export const DEFAULT_CATALOG_FILE = 'ops-tools.user.json'
/** Effective entry and byte caps for one user catalog. */
export interface CatalogLimits { maxEntries: number; maxFileBytes: number }
/** Bounds accepted for explicit `maxCatalogEntries` / `maxCatalogBytes` configuration. */
export { MAX_CATALOG_BYTES, MAX_CATALOG_ENTRIES, MIN_CATALOG_BYTES, MIN_CATALOG_ENTRIES } from './catalog-bounds.js'
export const MAX_ENTRIES = 256
export const DEFAULT_CATALOG_LIMITS: CatalogLimits = Object.freeze({ maxEntries: MAX_ENTRIES, maxFileBytes: MAX_FILE_BYTES })
/** Combine optional configured caps with the unchanged defaults. */
export function resolveCatalogLimits(maxEntries?: number, maxFileBytes?: number): CatalogLimits {
  return { maxEntries: maxEntries ?? MAX_ENTRIES, maxFileBytes: maxFileBytes ?? MAX_FILE_BYTES }
}
/** Render a byte cap for errors; the default 262144 reads as `256 KiB`. */
export function formatByteLimit(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`
  if (bytes % 1024 === 0) return `${bytes / 1024} KiB`
  return `${bytes} bytes`
}

/** Compare catalog notifications across macOS /var aliases and Windows short paths.
 * Resolve only the parent: the reader must still validate the final file itself.
 */
export function catalogEventPath(file: string): string {
  const absolute = path.resolve(file)
  try { return path.join(fs.realpathSync.native(path.dirname(absolute)), path.basename(absolute)) }
  catch (error) {
    // An unrelated row can point to a directory that has not been created yet.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return absolute
    throw error
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** A verified catalog save. Listeners reload only their own configured file. */
    'dsh-ops/catalog-saved'(absolute: string): void
  }
}
const EXECUTORS = new Set<string>([...FILE_TOOLS, ...PTC_TOOLS])

/** Every executor a catalog entry may name, in the order the registry declares them. */
export const CATALOG_EXECUTORS: readonly string[] = Object.freeze([...EXECUTORS])

/**
 * Whether one value is a valid catalog name or description.
 *
 * Exported for the catalog wizard, which validates a model's proposal with the same
 * grammar the reader will apply to the written file; a second copy of these limits
 * would let the wizard accept a line the row then refuses as a whole document.
 * @param value - the proposed value.
 * @param max - that field's character limit.
 * @returns true when the value may enter a catalog.
 */
export function isCatalogText(value: unknown, max: number): value is string {
  return printable(value, max)
}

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
 * The grammar a host entry's target must satisfy.
 *
 * A host entry names a tool some other plugin registered, so it has to accept the
 * host's own spelling (letters, digits, `_`, `-`, `.`). Two names are refused
 * regardless: `run_code` is the PTC presentation transport and `ops_` names belong
 * to this package — a catalog must never be able to address either.
 */
export { HOST_TOOL_NAME, isHostToolName } from './host-name.js'
/**
 * The grammar a group prefix must satisfy: a partial host tool name, never a
 * regex. Reserved names are refused for the same reason a host entry cannot
 * address them: a group can only fold real host tools.
 */
export const HOST_TOOL_PREFIX = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u
export function isHostToolPrefix(value: unknown): value is string {
  return typeof value === 'string' && HOST_TOOL_PREFIX.test(value) && value !== 'run_code' && !value.startsWith('ops_')
}
/**
 * Normalize one ignored-host prefix. A single trailing `*` is accepted as
 * notation for a prefix and removed; the rest must pass the shared host-prefix
 * grammar so ignored entries and group prefixes have exactly one matcher.
 */
export function normalizeHostPrefix(raw: string): string | undefined {
  const prefix = raw.endsWith('*') ? raw.slice(0, -1) : raw
  return isHostToolPrefix(prefix) ? prefix : undefined
}
/** Literal prefix match shared by groups and ignoredHostTools. */
export function matchesHostPrefix(name: string, prefixes: readonly string[]): boolean {
  return prefixes.some(prefix => name.startsWith(prefix))
}
/** Longest synthetic member selection key accepted by discovery and tool info. */
export const MAX_SELECTION_KEY_LENGTH = 80
/** One member selection key: `@<group-id>/<host-target>`, never a catalog id. */
export function memberSelectionKey(groupId: string, target: string): string | undefined {
  const key = '@' + groupId + '/' + target
  return key.length <= MAX_SELECTION_KEY_LENGTH && isGroupSelectionKey(key) ? key : undefined
}
export function isGroupSelectionKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_SELECTION_KEY_LENGTH
    && /^@[a-z][a-z0-9._-]{0,63}\/[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u.test(value)
}
/** Resolve a synthetic selection key against the current groups; undefined when absent or too long. */
export function resolveGroupSelection(groups: readonly IndexedGroup[], key: string): GroupSelection | undefined {
  if (!isGroupSelectionKey(key)) return undefined
  const slash = key.indexOf('/')
  const id = key.slice(1, slash), target = key.slice(slash + 1)
  if (!isHostToolName(target)) return undefined
  const group = groups.find(candidate => candidate.id === id)
  return group === undefined ? undefined : { group, target }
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
export function parseCatalog(value: unknown, label: string, origin: IndexedToolSource = 'ops', limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): ParsedToolIndex {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must contain a JSON object')
  const raw = value as Record<string, unknown>
  if ((raw.version !== 1 && raw.version !== 2 && raw.version !== 3) || !Array.isArray(raw.tools)) throw new Error(label + ' must use version 1, 2 or 3 and a tools array')
  const version = raw.version
  if (raw.groups !== undefined && version !== 3) throw new Error(label + ' groups need version 3')
  if (raw.groups !== undefined && !Array.isArray(raw.groups)) throw new Error(label + ' groups must be an array')
  const rawGroups = (raw.groups ?? []) as unknown[]
  if (raw.tools.length + rawGroups.length > limits.maxEntries) throw new Error(label + ' exceeds the ' + limits.maxEntries + '-entry limit')
  const ids = new Set<string>()
  const entries = raw.tools.map((item, index): IndexedTool => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(label + ' tools[' + index + '] must be an object')
    const entry = item as Record<string, unknown>
    const { id, name, description, executor, kind = 'executor', target } = entry
    if (Object.keys(entry).some(key => !['id', 'name', 'description', 'executor', 'kind', 'target'].includes(key))) throw new Error(label + ' tools[' + index + '] has unknown fields')
    if (!isIndexedToolId(id)) throw new Error(label + ' tools[' + index + '].id is invalid')
    if (ids.has(id)) throw new Error(label + ' contains duplicate id ' + id)
    if (!printable(name, 80)) throw new Error(label + ' tools[' + index + '].name must be one line of printable text')
    if (!printable(description, 96)) throw new Error(label + ' tools[' + index + '].description must be one line of printable text')
    if (kind !== 'executor' && kind !== 'host') throw new Error(label + ' tools[' + index + '].kind must be "executor" or "host"')
    if (kind === 'host') {
      // Version 2 is the version that introduced host entries. Accepting one in a
      // version 1 document would make the format number meaningless and contradict the
      // documented grammar, so the reader refuses rather than guessing the author's
      // intent.
      if (version === 1) throw new Error(label + ' tools[' + index + '] is a host entry, which needs version 2 or 3')
      if (executor !== undefined) throw new Error(label + ' tools[' + index + '] must use target, not executor, for a host entry')
      if (!isHostToolName(target)) throw new Error(label + ' tools[' + index + '].target is not a host tool name')
      ids.add(id)
      return { id, name, description, kind, executor: target, source: origin }
    }
    if (target !== undefined) throw new Error(label + ' tools[' + index + '] must use executor, not target, for an executor entry')
    if (typeof executor !== 'string' || !EXECUTORS.has(executor) || !capability(executor)) throw new Error(label + ' tools[' + index + '].executor is not a built-in OPS executor')
    ids.add(id)
    return { id, name, description, kind: 'executor', executor, source: origin }
  })
  const groups: IndexedGroup[] = []
  const prefixes: { prefix: string; group: string }[] = []
  rawGroups.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(label + ' groups[' + index + '] must be an object')
    const group = item as Record<string, unknown>
    if (Object.keys(group).some(key => !['id', 'name', 'description', 'prefixes'].includes(key))) throw new Error(label + ' groups[' + index + '] has unknown fields')
    if (!isIndexedToolId(group.id)) throw new Error(label + ' groups[' + index + '].id is invalid')
    if (ids.has(group.id)) throw new Error(label + ' contains duplicate id ' + group.id)
    if (!printable(group.name, 80)) throw new Error(label + ' groups[' + index + '].name must be one line of printable text')
    if (!printable(group.description, 96)) throw new Error(label + ' groups[' + index + '].description must be one line of printable text')
    if (!Array.isArray(group.prefixes) || group.prefixes.length === 0) throw new Error(label + ' groups[' + index + '].prefixes must be a non-empty array')
    const own = new Set<string>()
    for (const prefix of group.prefixes) {
      if (!isHostToolPrefix(prefix)) throw new Error(label + ' groups[' + index + '].prefixes contains an invalid host tool prefix')
      if (own.has(prefix)) throw new Error(label + ' groups[' + index + '].prefixes contains duplicate prefix ' + prefix)
      own.add(prefix)
      for (const prior of prefixes) {
        if (prior.group === group.id && (prior.prefix.startsWith(prefix) || prefix.startsWith(prior.prefix))) {
          throw new Error(label + ' groups[' + index + '].prefixes overlap ' + prior.prefix + ' and ' + prefix)
        }
        if (prior.group !== group.id && (prior.prefix.startsWith(prefix) || prefix.startsWith(prior.prefix))) {
          throw new Error(label + ' group prefix ' + prefix + ' overlaps ' + prior.prefix + ' from group ' + prior.group)
        }
      }
      prefixes.push({ prefix, group: group.id })
    }
    ids.add(group.id)
    groups.push({ id: group.id, name: group.name, description: group.description, prefixes: [...group.prefixes] as string[] })
  })
  for (const entry of entries) {
    if (entry.kind !== 'host') continue
    const conflict = prefixes.find(item => entry.executor.startsWith(item.prefix))
    if (conflict) throw new Error(label + ' group prefix ' + conflict.prefix + ' matches flattened host target ' + entry.executor)
  }
  return { entries, groups }
}

/**
 * Parse one catalog document's flat entries.
 *
 * Kept as the historical entry-level reader: callers that only render or edit
 * tools keep their old return shape, while {@link parseCatalog} exposes groups.
 */
export function parseToolIndex(value: unknown, label: string, origin: IndexedToolSource = 'ops', limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): IndexedTool[] {
  return parseCatalog(value, label, origin, limits).entries
}

/**
 * Re-run the prefix, flat-host and id checks over an already combined catalog.
 *
 * Single-document validation cannot see overlaps between the bundled file and
 * the appended user file; both sources must still form one single-membership
 * catalog after concatenation.
 */
export function validateToolIndexCombination(entries: readonly IndexedTool[], groups: readonly IndexedGroup[], label = 'combined tool index'): void {
  // Validate relations only. Each document keeps its own 256-entry cap; the
  // bundled file is appended on top of a full user catalog, so re-running the
  // per-document cap here would reject user catalogs the reader already accepted.
  const ids = new Set<string>()
  for (const item of [...entries, ...groups]) {
    if (ids.has(item.id)) throw new Error(label + ' contains duplicate id ' + item.id)
    ids.add(item.id)
  }
  const prefixes: { prefix: string; group: string }[] = []
  for (const group of groups) {
    for (const prefix of group.prefixes) {
      const prior = prefixes.find(item => item.prefix.startsWith(prefix) || prefix.startsWith(item.prefix))
      if (prior) throw new Error(label + ' group prefix ' + prefix + ' overlaps ' + prior.prefix + ' from group ' + prior.group)
      prefixes.push({ prefix, group: group.id })
    }
  }
  for (const entry of entries) {
    if (entry.kind !== 'host') continue
    const conflict = prefixes.find(item => entry.executor.startsWith(item.prefix))
    if (conflict) throw new Error(label + ' group prefix ' + conflict.prefix + ' matches flattened host target ' + entry.executor)
  }
}

/** Apply the same file and containment checks to reads for mounting and editing. */
export function readIndexText(file: string, label: string, root?: string, limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): string {
  const link = fs.lstatSync(file)
  if (link.isSymbolicLink()) throw new Error(label + ' must not be a symbolic link')
  if (!link.isFile() || link.size > limits.maxFileBytes) throw new Error(label + ' must be a regular JSON file no larger than ' + formatByteLimit(limits.maxFileBytes))
  const realFile = fs.realpathSync.native(file)
  if (root !== undefined) {
    const realRoot = fs.realpathSync.native(root)
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) throw new Error(label + ' must resolve within the DSH home')
  }
  return fs.readFileSync(file, 'utf8')
}

function readIndex(file: string, label: string, origin: IndexedToolSource, root?: string, limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): ParsedToolIndex {
  const text = readIndexText(file, label, root, limits)
  let raw: unknown
  try { raw = JSON.parse(text) }
  catch (error) { throw new Error(label + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error))) }
  return parseCatalog(raw, label, origin, limits)
}

/**
 * Load the bundled catalog, optionally followed by a user catalog.
 *
 * The bundled file is tagged source:'ops' on every branch, including the
 * no-user-file branch that used to return untagged entries. Both branches carry
 * the tag, so a consumer can always tell the two trust domains apart; the prompt
 * directory renders both, and it is the parser (one printable line per entry,
 * bounded name and description) rather than a source filter that keeps a user
 * entry from forging directory structure or speaking as an instruction. A user
 * catalog still appends entries that stay searchable and selectable by exact id.
 */
export function loadToolIndex(config: ToolIndexConfig = {}): ToolIndex {
  const bundledPath = path.join(PACKAGE_ROOT, 'catalogs', 'ops-tools.json')
  const bundled = readIndex(bundledPath, 'OPS bundled index', 'ops')
  if (!config.userFile) return { entries: bundled.entries, groups: bundled.groups, sourceCount: 1 }
  try {
    const home = dshHome()
    const userPath = path.resolve(home, config.userFile)
    if (userPath !== home && !userPath.startsWith(home + path.sep)) throw new Error('user tool index path must stay under the DSH home')
    const user = readIndex(userPath, 'user tool index', 'user', home, config.limits)
    const ids = new Set([...bundled.entries.map(entry => entry.id), ...bundled.groups.map(group => group.id)])
    for (const id of [...user.entries.map(entry => entry.id), ...user.groups.map(group => group.id)]) {
      if (ids.has(id)) throw new Error('user tool index cannot shadow OPS entry id ' + id)
    }
    const entries = [...bundled.entries, ...user.entries]
    const groups = [...bundled.groups, ...user.groups]
    validateToolIndexCombination(entries, groups, 'combined tool index')
    return { entries, groups, sourceCount: 2 }
  } catch (error) {
    // The bundled catalog is read above, outside this guard: a broken package is
    // never softened. Only the user document can degrade, and only when the caller
    // supplied a channel to report why.
    if (!config.onUserError) throw error
    config.onUserError(error instanceof Error ? error.message : String(error))
    return { entries: bundled.entries, groups: bundled.groups, sourceCount: 1 }
  }
}

// Kept compatible with the pre-stage-2 caller that still passes sourceCount.
export function searchToolIndex(index: Pick<ToolIndex, 'entries'> & { readonly sourceCount?: number }, query: string, limit = 8, available?: (entry: IndexedTool) => boolean): IndexedTool[] {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const ranked = index.entries.map(entry => {
    const text = (entry.id + ' ' + entry.name + ' ' + entry.description + ' ' + entry.executor).toLocaleLowerCase()
    return { entry, score: terms.reduce((score, term) => score + (text.includes(term) ? 1 : 0), 0) }
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
  // Stop after enough usable matches, not after enough potentially offline targets.
  const count = Math.max(1, Math.min(limit, 16))
  const matches: IndexedTool[] = []
  for (const { entry } of ranked) {
    if (available && !available(entry)) continue
    matches.push(entry)
    if (matches.length >= count) break
  }
  return matches
}
