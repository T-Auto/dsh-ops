/** File capability data; no host services or registration side effects. */
import type { JsonSchemaNode } from '../host/types.js'
import { DOCUMENT_PARAMETERS, DOCUMENT_DESCRIPTIONS, documentOutput } from './documents.js'
import { STORAGE_REFERENCE } from './result.js'
import type { ParameterSchema } from './types.js'

const string: JsonSchemaNode = { type: 'string' }
const integer: JsonSchemaNode = { type: 'integer', description: 'Nonnegative integer (0-based).' }
const range = (min: number, max: number, description = ''): JsonSchemaNode => ({ type: 'integer', description: `${min}-${max} inclusive.${description ? ` ${description}` : ''}` })
const bounded = (properties: Record<string, JsonSchemaNode>, required: string[] = []): ParameterSchema => ({ type: 'object', properties, required, additionalProperties: false })

// The pinned host SDK supports a schema subset: express bounds in descriptions;
// the native worker remains authoritative for validation, including raw PTC calls.
const revision: JsonSchemaNode = { type: 'string', description: 'Required: observed 64 lowercase hex SHA-256, or the literal string "absent" for create-only. Never omit or pass null/empty; never an overwrite wildcard.' }
const existingRevision: JsonSchemaNode = { type: 'string', description: 'Required observed 64 lowercase hex SHA-256 from inspect/stat; the literal "absent" is not accepted.' }
const filePath: JsonSchemaNode = { ...string, description: 'File path; relative to session cwd.' }
const searchPath: JsonSchemaNode = { ...string, description: 'Search root; relative to session cwd, default ".".' }
const globFilter: JsonSchemaNode = { type: 'array', description: 'Relative glob ARRAY; "*.md" matches the top level only, "!" excludes. Also *, ?, [a-z], [!a-z], {a,b}, \\ escapes; malformed is INVALID_ARGUMENT. Omitted means all eligible files.', items: string }
const joined: JsonSchemaNode = { type: 'boolean', description: 'PTC text: complete ranges use text instead of items (LF-joined, no added terminator).' }
const dryRun: JsonSchemaNode = { type: 'boolean', description: 'Preview without writing; default false.' }
const continuationParameter: JsonSchemaNode = { ...string, description: 'Continuation returned by a previous call of this same tool: an ops-next-v1 envelope (restores the full next call) or, for grep/glob, a raw cursor.' }
const searchContinuation: JsonSchemaNode = { ...string, description: 'Continuation returned by this tool: ops-next-v1 envelope (restores query and offset) or raw cursor. Keep query options unchanged; SEARCH_STALE requires a fresh query.' }

const edits = bounded({ path: filePath, expectedRevision: existingRevision, edits: { type: 'array', description: '1-100 nonoverlapping edits against the same original bytes.', items: bounded({ oldText: { ...string, description: 'Nonempty text that occurs exactly once in the original.' }, newText: { ...string, description: 'Literal replacement text; empty deletes the matched text.' } }, ['oldText', 'newText']) }, dryRun }, ['path', 'expectedRevision', 'edits'])

export const PARAMETERS = Object.freeze({
  ...DOCUMENT_PARAMETERS,
  read_files: bounded({ joined, continuation: continuationParameter, files: { type: 'array', description: '1-32 file ranges; required unless continuation supplies the next page.', items: bounded({
    path: string, offset: { type: 'integer', description: 'Line >=1; default 1.' }, limit: range(1, 10000, 'Default 200.'),
  }, ['path']) } }),
  inspect_local_file: bounded({
    path: filePath, joined,
    offset: { type: 'integer', description: '1-based line or 16-byte hex row; default 1. Legacy 0 also reads the first unit.' },
    limit: range(1, 10000, 'Default 200. A hex window is capped at 1900 rows (30,400 bytes) per page.'),
    encoding: { type: 'string', enum: ['utf-8'], description: 'Text encoding; only utf-8 is supported.' },
    view: { type: 'string', enum: ['text', 'hex'], description: 'Text lines (default) or 16-byte hex rows.' },
    continuation: continuationParameter,
  }),
  glob: bounded({
    path: searchPath,
    kind: { type: 'string', enum: ['file', 'directory', 'all'], description: 'Without pattern: default all; with pattern: default file. directory includes empty directories.' },
    pattern: { type: 'array', description: 'Optional glob ARRAY, e.g. ["**/*.md","!vendor/**"]; at least one positive entry is required.', items: string },
    outputMode: { type: 'string', enum: ['paths', 'details'], description: 'Explicit paths or details return full paths. Details add byte sizes and modification times.' },
    sort: { type: 'string', enum: ['path', 'modified'], description: 'Path order (default) or newest modification first.' },
    offset: integer,
    limit: range(1, 10000, 'Default 100. Without pattern, pages also fit about 20k JSON characters.'),
    includeHidden: { type: 'boolean', description: 'Traverse dot-prefixed directories such as .github; default false. The plugin\'s own .dsh-ops sidecars stay excluded either way.' },
    continuation: searchContinuation,
  }),
  grep: bounded({
    path: searchPath,
    pattern: { ...string, description: 'One Rust regex STRING, e.g. "TODO|FIXME".' },
    glob: globFilter,
    outputMode: { type: 'string', enum: ['files_with_matches', 'content', 'count', 'summary', 'definitions'], description: 'Matching text (default), file paths, per-file counts, aggregate totals, or declaration lines for the matched identifier.' },
    caseInsensitive: { type: 'boolean', description: 'Ignore case; default false.' },
    lineNumbers: { type: 'boolean', description: 'Include 1-based line numbers; default true.' },
    beforeContext: range(0, 32, 'Lines before each match; default 0.'),
    afterContext: range(0, 32, 'Lines after each match; default 0.'),
    multiline: { type: 'boolean', description: 'Search whole-file text instead of individual lines; default false.' },
    offset: integer,
    limit: range(1, 10000, 'Default 100.'),
    exactTotal: { type: 'boolean', description: 'Default true. False stops at the row limit with lower bounds and no stable cursor; summary and continuation still scan fully.' },
    includeHidden: { type: 'boolean', description: 'Traverse dot-prefixed directories such as .github; default false. The plugin\'s own .dsh-ops sidecars stay excluded either way.' },
    continuation: searchContinuation,
  }, ['pattern']),
  stat: bounded({ path: filePath }, ['path']),
  diff: bounded({ path: filePath, content: { ...string, description: 'Complete proposed UTF-8 file content.' }, offset: integer, limit: range(1, 1000, 'Default 100.'), continuation: continuationParameter }, ['path', 'content']),
  write_file: bounded({ path: filePath, content: { ...string, description: 'Complete UTF-8 file content; empty writes an empty file.' }, expectedRevision: revision, dryRun }, ['path', 'content', 'expectedRevision']),
  edit_file: edits,
  copy: bounded({ path: filePath, to: { ...string, description: 'Absent destination file; relative to session cwd. Parents must exist.' }, expectedRevision: existingRevision }, ['path', 'to', 'expectedRevision']),
  move: bounded({ path: filePath, to: { ...string, description: 'Absent destination file on the same filesystem; relative to session cwd.' }, expectedRevision: existingRevision }, ['path', 'to', 'expectedRevision']),
  remove: bounded({ path: filePath, expectedRevision: existingRevision }, ['path', 'expectedRevision']),
  replace: bounded({
    path: searchPath,
    pattern: { ...string, description: 'Nonempty literal STRING, not a regex.' },
    replacement: { ...string, description: 'Literal replacement text; empty deletes matches.' },
    glob: globFilter,
    maxReplacements: range(1, 100000, 'Default 100.'),
    dryRun,
  }, ['pattern', 'replacement']),
})

export const OUTPUT: JsonSchemaNode = {
  type: 'object',
  properties: {
    reference: STORAGE_REFERENCE, referenceRoot: string, root: string, source: { type: 'object' }, storageError: { type: 'object' }, nextAction: string,
    revision: string, bytes: { type: 'integer' }, lineCount: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    status: { type: 'string' }, phase: { type: 'string' }, changed: { type: 'integer' },
    matched: { type: 'integer' }, skipped: { type: 'integer' }, failed: { type: 'integer' },
    complete: { type: 'boolean' }, omitted: { type: 'integer' }, total: { type: 'integer' },
    nextOffset: { type: 'integer' }, truncated: { type: 'boolean' }, items: { type: 'array', items: {} },
    dryRun: { type: 'boolean' }, files: { type: 'integer' }, matches: { type: 'integer' },
    skippedFiles: { type: 'integer' },
    error: { type: 'object' },
  },
}

export const READ_FILES_OUTPUT: JsonSchemaNode = {
  type: 'object', properties: {
    reference: STORAGE_REFERENCE, referenceRoot: string, root: string, source: { type: 'object' }, storageError: { type: 'object' }, nextAction: string,
    status: string, complete: { type: 'boolean' }, nextIndex: { type: 'integer' }, pending: { type: 'integer' },
    total: { type: 'integer' }, failed: { type: 'integer' }, truncated: { type: 'boolean' }, effectState: string,
    items: { type: 'array', items: { ...OUTPUT, properties: { ...OUTPUT.properties, path: string } } }, error: { type: 'object' },
  },
}

export const SEARCH_OUTPUT: JsonSchemaNode = {
  ...OUTPUT, properties: {
    ...OUTPUT.properties,
    scanComplete: { type: 'boolean' }, pageComplete: { type: 'boolean' },
    scannedFiles: { type: 'integer' }, skippedFiles: { type: 'integer' },
    skipReasons: { type: 'object' }, matchedObserved: { type: 'integer' },
    matchedTotal: { type: 'integer', description: 'Present only after a complete scan.' },
    truncatedBy: { type: 'string', enum: ['scan-budget', 'output-budget', 'time', 'row-limit', 'none'] },
    continuation: string, nextAction: string,
  },
}

/** Every projection declares the same canonical execution shape. */
export function fileOutput(rawName: keyof typeof PARAMETERS): JsonSchemaNode {
  const document = documentOutput(rawName)
  if (document) return document
  if (rawName === 'read_files') return READ_FILES_OUTPUT
  if (rawName === 'glob' || rawName === 'grep') return SEARCH_OUTPUT
  return OUTPUT
}

// Failures are returned values, never thrown: a try/catch alone misses them (#44).
const REQUEST_LIMIT = ' Requests are limited to 2 MiB; split larger changes.'
const RESULT = ' Failures resolve as {status:"error"|"rejected", error.code}; they are not thrown.'
const EDIT_DESCRIPTION = 'Precisely patch one UTF-8 file. Overlapping edits reject all. Atomic CAS; dryRun previews. Darwin nonempty extended ACLs fail closed with METADATA_UNSUPPORTED. Preserve CRLF/BOM explicitly in text. Windows preserves available owner/group/ordered DACL and basic attributes/timestamps; volumes without stream/ACL support report metadataWarnings; readonly overwrite is refused and existing unsupported streams/EA/special storage fail with METADATA_UNSUPPORTED. SACL/audit labels are not preserved.' + REQUEST_LIMIT + RESULT
export const DESCRIPTIONS = Object.freeze({
  ...DOCUMENT_DESCRIPTIONS,
  read_files: 'UTF-8 ranges from session cwd. Check per-file complete/error; nextOffset: lines, nextIndex: pending files. Use a binary reader for binary. Failures return status:error|rejected and error.code, not exceptions.',
  inspect_local_file: 'Read bounded UTF-8 text lines or a hex view from path relative to the DSH session cwd. Directories are rejected; choose a file.' + RESULT,
  glob: '{} lists immediate names (directories end /); {path:"src"} lists src. Explicit patterns return full paths. Globs match paths relative to path: "*.md" matches the top level only, "!" excludes. Supports *, ?, [abc]/[!abc], {a,b} and \\ escapes; a malformed glob is INVALID_ARGUMENT, not an empty result. Symlinks, reparse points and dependency/build directories are excluded; so are dot-prefixed entries unless includeHidden is set, which lifts only that rule and never the plugin-owned .dsh-ops sidecars. Follow nextOffset; check scanComplete and pageComplete. matchedTotal exists only after a complete scan. Incomplete scans require a narrower query.' + RESULT,
  grep: 'Search UTF-8 files below path. glob filters paths relative to path ("!" excludes); there is no include field. It takes the same *, ?, [abc]/[!abc], {a,b} and \\ escapes, and a malformed glob is INVALID_ARGUMENT, not an empty result. Searches exclude symlinks, junctions, reparse points and .git; dot directories too unless includeHidden is set, which lifts only that rule and never the plugin-owned .dsh-ops sidecars. Use summary for aggregate file/match totals, count for per-file counts, files_with_matches for paths, content for text (default), or definitions for only the lines where the matched identifier is declared (function/method/type/variable/macro; lexical, not a parser; skips comment/string bodies; no multiline or context flags; matched counts all matching lines, total counts returned declarations). Follow nextOffset; each page rescans. Check scanComplete and pageComplete; matchedTotal exists only after a complete scan, matchedObserved is a lower bound otherwise. skipReasons explains gaps. Narrow incomplete scans instead of blindly paging.' + RESULT,
  stat: 'Inspect one regular file: SHA-256 revision, bytes, UTF-8 lineCount (null for binary), timestamps and permissions; no content. Missing paths return exists:false, revision:absent.' + RESULT,
  diff: 'Read-only comparison of one UTF-8 file with content. Returns one prefix/suffix-trimmed replacement hunk (not a minimal diff), paged with offset/limit. Includes old/new hashes and line counts; no publication.' + RESULT,
  write_file: 'Create or fully overwrite one UTF-8 file; parents must exist. Create-only requires expectedRevision: "absent". Atomic CAS, short receipt with new revision/bytes/lineCount; dryRun only previews. Darwin nonempty extended ACLs fail closed with METADATA_UNSUPPORTED. Read-only denies even dryRun. Windows preserves available owner/group/ordered DACL and basic attributes/timestamps; volumes without stream/ACL support report metadataWarnings; readonly overwrite is refused and existing unsupported streams/EA/special storage fail with METADATA_UNSUPPORTED. SACL/audit labels are not preserved.' + REQUEST_LIMIT + RESULT,
  edit_file: EDIT_DESCRIPTION,
  copy: 'Copy ONE regular file. expectedRevision checks source. Atomic no-clobber destination; preserves metadata or fails closed. Windows preserves available owner/group/ordered DACL and basic attributes/timestamps; volumes without stream/ACL support report metadataWarnings; readonly overwrite is refused and existing unsupported streams/EA/special storage fail with METADATA_UNSUPPORTED. SACL/audit labels are not preserved. Darwin requires APFS cloning and currently refuses nonempty extended ACLs with METADATA_UNSUPPORTED before staging; use a dedicated metadata-aware tool for ACL-bearing files. No directories/links; recursive work uses ops_batch when available.' + RESULT,
  move: 'Move ONE regular file. expectedRevision checks source. Atomic no-clobber destination then source unlink; failures after publication carry effectState:applied. No copy-delete fallback, directories or links.' + RESULT,
  remove: 'Unlink ONE regular file. No recursion/directories/links. Atomic unlink; no trash. Read-only denies all mutations.' + RESULT,
  replace: 'Replace text in UTF-8 files under path; glob filters files as in ops_grep. Writes use revision checks and atomic replacement. Read-only sessions are rejected. Darwin nonempty extended ACLs fail closed with METADATA_UNSUPPORTED. Windows preserves available owner/group/ordered DACL and basic attributes/timestamps; volumes without stream/ACL support report metadataWarnings; readonly overwrite is refused and existing unsupported streams/EA/special storage fail with METADATA_UNSUPPORTED. SACL/audit labels are not preserved.' + RESULT,
})
