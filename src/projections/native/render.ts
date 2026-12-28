import { Buffer } from 'node:buffer'
import path from 'node:path'
import { publicToolName } from '../../policy.js'
import { FILE_MUTATIONS } from '../../capabilities/registry.js'
import { compactRanges } from './ranges.js'
import { encodeSourceLine } from './line-encoding.js'
import { renderDocument } from './documents.js'
import { isDocumentTool } from '../../capabilities/documents.js'
import { renderResult } from './result-render.js'
import { errorPolicy } from '../../kernel/errors.js'
import type { EffectState } from '../../kernel/outcome.js'

export const NATIVE_OUTPUT_BYTES = 64 * 1024

type Row = Record<string, unknown>
const record = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value)
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(record) : []
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const label = (value: unknown): string => String(value ?? '').replace(/[\r\n\t\x00-\x1f\x7f]/g, char => JSON.stringify(char).slice(1, -1))
// Keep physical line labels intact without confusing literal backslashes with escapes.
const contentLine = (value: unknown): string => encodeSourceLine(String(value ?? ''))
const field = (value: unknown): string => typeof value === 'string' ? label(value) : JSON.stringify(value)
const encodedBytes = (text: string): number => Buffer.byteLength(JSON.stringify([{ type: 'text', text }]), 'utf8')

/** Bound the final escaped content blocks, not the unescaped source text. */
export function capNativeText(text: string, maxBytes = NATIVE_OUTPUT_BYTES, recovery = 'Re-read the original range with a smaller limit; do not advance past undisplayed content.'): string {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 512 || maxBytes > NATIVE_OUTPUT_BYTES) {
    throw new RangeError('Native output budget must be 512-65536 bytes')
  }
  if (encodedBytes(text) <= maxBytes) return text
  const notice = `\n[Notice: Display incomplete. TruncatedBy: output-budget. ${recovery}]`
  let low = 0
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (encodedBytes(text.slice(0, middle) + notice) <= maxBytes) low = middle
    else high = middle - 1
  }
  // Do not emit half of an astral Unicode character when the budget lands inside a pair.
  if (low > 0 && /[\uD800-\uDBFF]/u.test(text[low - 1]!)) low--
  return text.slice(0, low) + notice
}

function facts(value: Row, keys: string[]): string {
  return keys.filter(key => value[key] !== undefined).map(key => `${key}=${field(value[key])}`).join('; ')
}
function notices(value: Row, displayed: number, represented: readonly string[] = []): string[] {
  const incomplete = value.complete === false || value.truncated === true || value.status === 'partial'
    || value.scanComplete === false || value.pageComplete === false
  const nonDefault = incomplete || value.complete !== true
    || (count(value.failed) && value.failed > 0) || (count(value.pending) && value.pending > 0)
    || (count(value.omitted) && value.omitted > 0) || value.continuation !== undefined
    || (value.truncatedBy !== undefined && value.truncatedBy !== 'none')
  const output: string[] = []
  // A default complete result needs no metadata wrapper. Keep notices for partial,
  // failed, unspecified or otherwise non-default outcomes where recovery depends on them.
  if (nonDefault) {
    const details = [
      `${displayed} item${displayed === 1 ? '' : 's'} displayed`,
      `complete=${value.complete === undefined ? (incomplete ? 'false' : 'unspecified') : value.complete}`,
      `TruncatedBy: ${value.truncatedBy ?? (incomplete ? 'worker-limit' : 'none')}`,
      facts(value, ['nextOffset', 'nextIndex', 'pending', 'omitted', 'total', 'matched', 'files', 'matches', 'skippedFiles', 'skippedPaths', 'failed', 'continuation']
        .filter(key => !represented.includes(key))),
    ].filter(Boolean)
    output.push(`[Notice: ${details.join('; ')}.]`)
  }
  for (const item of rows(value.items)) {
    if (item.truncatedInLine === true) {
      // Bytes are the only unit a line offset cannot reach: the shown prefix is the
      // line's beginning, so the suffix — and often the match itself — is behind
      // `view=hex`. Name the row instead of asking the reader to derive it from a
      // budget it cannot see; a notice that says "smaller range" names no entry.
      const totalRaw = item.bytesTotal
      const omittedRaw = item.bytesOmitted
      const matchRaw = item.matchByte
      const total = count(totalRaw) ? totalRaw : undefined
      const omitted = count(omittedRaw) ? omittedRaw : undefined
      const suffix = total === undefined || omitted === undefined ? undefined : Math.max(0, total - omitted)
      // A hex row is 16 bytes and `offset` counts rows from 1, so the row holding the
      // first omitted byte is floor(suffix / 16) + 1. Print that arithmetic next to its
      // result: a bare number cannot be recomputed for the next item, and an entry the
      // model cannot recompute is the defect #1113 reports.
      const recovery = suffix === undefined
        ? 'Read the suffix with view=hex and page its 16-byte rows'
        : `Read the suffix with view=hex, offset=(bytesTotal-bytesOmitted)/16+1=${Math.floor(suffix / 16) + 1}; that row begins at or before the suffix, so the suffix is not 16-byte aligned`
      const found = count(matchRaw) ? `; the match starts at byte ${matchRaw}` : ''
      output.push(`[Notice: Line ${label(item.line)} in ${label(item.path)} is incomplete; ${facts(item, ['bytesTotal', 'bytesOmitted'])}${found}. ${recovery}; the next line offset does not recover the missing suffix.]`)
    }
    if (item.metadataWarnings !== undefined) output.push(`[Notice: ${label(item.path)} metadataWarnings=${field(item.metadataWarnings)}.]`)
  }
  return output
}

/** Expand a `joined: true` text payload back into line rows so Native rendering shows the range. */
function joinedItems(args: Row, value: Row): Row[] {
  if (typeof value.text !== 'string') return []
  const lines = value.text.split('\n')
  const startLine = count(args.offset) && args.offset >= 1
    ? args.offset
    : count(value.nextOffset) && value.text.length > 0
      ? Math.max(1, value.nextOffset - lines.length)
      : 1
  if (value.text === '' && (value.lineCount === 0 || (count(value.nextOffset) && value.nextOffset <= startLine))) {
    return []
  }
  const filePath = typeof value.path === 'string' ? value.path : String(args.path ?? '(path unavailable)')
  return lines.map((text, index) => ({ path: filePath, line: startLine + index, text }))
}

function inspect(args: Row, value: Row, baseOverride?: string): string[] {
  const rawItems = rows(value.items)
  const items = rawItems.length === 0 && typeof value.text === 'string' ? joinedItems(args, value) : rawItems
  const textTotal = args.view !== 'hex' && !items.some(item => item.view === 'hex')
    ? count(value.lineCount) ? value.lineCount : count(value.total) ? value.total : undefined : undefined
  const output: string[] = []
  const groups = new Map<string, Row[]>()
  for (const item of items) {
    const path = typeof item.path === 'string' ? item.path : String(args.path ?? value.path ?? '(path unavailable)')
    const group = groups.get(path) ?? []
    group.push(item)
    groups.set(path, group)
  }
  if (groups.size === 0) groups.set(String(args.path ?? value.path ?? '(path unavailable)'), [])
  const base = baseOverride ?? (typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined)
  for (const [path, group] of groups) {
    const hex = group.some(item => item.view === 'hex') || args.view === 'hex'
    const numbers = group.map(item => item.line).filter(count)
    const span = numbers.length ? `${numbers[0]}-${numbers.at(-1)}` : 'none'
    const total = count(value.lineCount) ? value.lineCount : value.lineCount === null ? '?' : count(value.total) ? value.total : '?'
    output.push(`=== FILE: ${displayPath(path, base)} (${hex ? 'Hex' : `Lines ${span} of ${total}`}) ===`)
    for (const item of group) {
      if (hex) output.push(`${label(item.offset ?? '?')} | ${contentLine(item.text)}`)
      else output.push(`${count(item.line) ? item.line : '?'} | ${contentLine(item.text)}`)
    }
    if (!group.length) output.push(value.lineCount === 0 ? '(empty file)' : '(no lines in this range)')
    if (typeof value.revision === 'string') output.push(`[revision=${label(value.revision)}]`)
  }
  // Escaped display is a contract the model must be able to round-trip: say so
  // once per result, exactly when it matters (#939).
  const escaped = items.filter(item => typeof item.text === 'string' && contentLine(item.text) !== item.text)
  if (escaped.length) output.push(`[Notice: ${escaped.length} rendered line(s) use reversible escapes; ops_edit_file matches oldText as raw bytes first, then as this displayed form decoded.]`)
  output.push(...notices(value, items.length, textTotal !== undefined && value.total === textTotal ? ['total'] : []))
  return output
}

function failure(value: Row): string[] {
  const error = record(value.error) ? value.error : {}
  const code = typeof error.code === 'string' ? error.code : 'UNKNOWN_ERROR'
  const effect = ['none', 'applied', 'partial', 'unknown'].includes(String(error.effectState))
    ? error.effectState as EffectState : 'unknown'
  const advice = errorPolicy(code, effect)
  const status = value.status === 'rejected' && effect === 'none' ? 'rejected' : advice.status
  const output = [`${status}: ${label(code)}`,
    `[Notice: effectState=${effect}; retry=${advice.retry}; ${facts(error, ['phase', 'reason'])}.]`]
  if (typeof error.nextAction === 'string') output.push(`Next: ${label(error.nextAction)}`)
  if (error.message) output.push(label(error.message))
  if (rows(value.items).length) output.push(`Partial receipts: ${facts(value, ['changed', 'failed', 'pending'])}`, ...receiptItems(value, typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined))
  return output
}

const mutations = new Set<string>(FILE_MUTATIONS)
function receiptItems(value: Row, base?: string): string[] {
  return rows(value.items).map(item => `${typeof item.path === 'string' ? displayPath(item.path, base) : '(path unavailable)'}: ${facts(item, [
    'status', 'removed', 'changed', 'revision', 'revisionBefore', 'revisionAfter', 'bytes', 'bytesBefore', 'bytesAfter',
    'lineCountBefore', 'lineCount', 'replacements', 'renderedMatches', 'metadata', 'metadataWarnings', 'error',
  ])}`)
}
function receipts(tool: string, value: Row): string[] {
  const base = typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined
  const output = [`${label(tool)}: ${value.dryRun === true ? 'preview' : label(value.status ?? 'unknown')}; ${facts(value, ['changed', 'matched', 'skipped', 'failed', 'revisionBefore'])}`,
    ...receiptItems(value, base)]
  output.push(...notices(value, rows(value.items).length))
  return output
}
function stat(args: Row, value: Row): string[] {
  const base = typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined
  const pathArg = typeof value.path === 'string' ? value.path : typeof args.path === 'string' ? args.path : undefined
  return [`${pathArg === undefined ? '(path unavailable)' : displayPath(pathArg, base)}: ${facts(value, [
    'exists', 'revision', 'bytes', 'lineCount', 'readonly', 'modifiedMs', 'mode',
  ])}`, ...notices(value, rows(value.items).length)]
}
function diff(args: Row, value: Row): string[] {
  const base = typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined
  const pathArg = typeof args.path === 'string' ? args.path : typeof value.path === 'string' ? value.path : undefined
  const output = [`=== DIFF: ${pathArg === undefined ? '(path unavailable)' : displayPath(pathArg, base)} ===`]
  for (const key of ['before', 'after', 'hunk']) {
    if (record(value[key])) output.push(`[Notice: ${key}: ${facts(value[key], Object.keys(value[key]))}.]`)
  }
  for (const item of rows(value.items)) {
    const sign = item.kind === 'remove' ? '-' : item.kind === 'add' ? '+' : '?'
    output.push(`${sign} ${label(item.line ?? '?')} | ${contentLine(String(item.text ?? '').replace(/\r?\n$/, ''))}`)
  }
  output.push(...notices(value, rows(value.items).length))
  return output
}

function displayPath(raw: string, base: string | undefined): string {
  if (typeof base !== 'string' || !path.isAbsolute(base) || !path.isAbsolute(raw)) return label(raw)
  const rel = path.relative(base, raw)
  if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return label(rel.replaceAll('\\', '/'))
  return label(raw)
}

function listing(tool: string, args: Row, value: Row): string[] {
  const output: string[] = []
  const represented: string[] = []
  const base = typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined
  // These aliases are established by the search kernel, not inferred from equal-looking counts.
  if ((tool === 'glob' || tool === 'grep') && value.scanComplete !== undefined) {
    represented.push('skippedFiles')
    if (count(value.matchedObserved) && value.matched === value.matchedObserved) represented.push('matched')
    // Grep's total counts output rows, which can differ from regex matches.
    if (tool === 'glob' && value.scanComplete === true && count(value.matchedTotal) && value.total === value.matchedTotal) represented.push('total')
  }
  if (value.scanComplete === false || value.pageComplete === false || value.complete === false
    || value.continuation !== undefined || (value.truncatedBy !== undefined && value.truncatedBy !== 'none')) {
    output.push(`[Notice: ${facts(value, ['scanComplete', 'pageComplete', 'scannedFiles', 'skippedFiles', 'skipReasons', 'matchedObserved', 'matchedTotal', 'truncatedBy'])}.]`)
  }
  if (typeof value.nextAction === 'string' && (!record(value.error) || value.error.nextAction !== value.nextAction)) output.push(`Next: ${label(value.nextAction)}`)
  const items = Array.isArray(value.items) ? value.items : []
  let grepPath: string | undefined
  for (const item of items) {
    if (typeof item === 'string') { output.push(displayPath(item, base)); continue }
    if (!record(item)) continue
    const itemPath = typeof item.path === 'string' ? displayPath(item.path, base) : label(item.path ?? '(path unavailable)')
    if (tool === 'grep' && typeof item.text === 'string') {
      const numbered = count(item.line) && item.line > 0
      const start = numbered ? Math.max(1, Number(item.line) - (count(args.beforeContext) ? args.beforeContext : 0)) : 0
      if (numbered && start !== item.line) output.push(`[Notice: Match starts at ${itemPath}:${item.line}; context follows.]`)
      if (grepPath !== itemPath) { grepPath = itemPath; output.push(itemPath) }
      const kind = typeof item.kind === 'string' ? `${item.kind} ` : ''
      for (const [index, line] of item.text.split('\n').entries()) output.push(`${numbered ? (start + index) + ' | ' : '| '}${kind}${contentLine(line)}`)
    } else {
      grepPath = undefined
      const rest = { ...item }
      delete rest.path
      output.push(`${itemPath}${Object.keys(rest).length ? `: ${facts(rest, Object.keys(rest))}` : ''}`)
    }
  }
  const omitZeroChange = (tool === 'glob' || tool === 'grep') && value.status === 'completed' && value.changed === 0
    && !value.error && value.scanComplete !== false && (value.failed === undefined || value.failed === 0)
  const summary = facts(value, ['exists', 'revision', 'bytes', 'lineCount', 'metadata', 'revisionBefore', 'revisionAfter', 'changed', 'dryRun']
    .filter(key => key !== 'changed' || !omitZeroChange))
  if (summary) output.unshift(summary)
  output.push(...notices(value, items.length, represented))
  return output
}

/** Native presentation is independent of the canonical execution value returned to PTC. */
export function renderNative(tool: string, args: unknown, result: unknown): string {
  if (!record(result)) return capNativeText('[Notice: No structured result was returned.]')
  const input = record(args) ? args : {}
  let lines: string[]
  if (isDocumentTool(tool)) lines = renderDocument(tool, input, result)
  else if (record(result.error) || ['error', 'rejected', 'conflict', 'unknown', 'failed'].includes(String(result.status))) {
    // Failed searches still own observations; they are not mutation receipts.
    lines = (tool === 'glob' || tool === 'grep') && result.scanComplete !== undefined
      ? [...failure({ ...result, items: [] }), ...listing(tool, input, result)] : failure(result)
  }
  else if (tool === 'result') return capNativeText(renderResult(input, result), NATIVE_OUTPUT_BYTES, 'Repeat the same offset with smaller limit/maxBytes; do not advance past undisplayed rows.')
  else if (tool === 'read_files') lines = compactRanges(input, result) ?? readMany(result)
  else if (tool === 'inspect_local_file') lines = inspect(input, result)
  else if (mutations.has(tool)) lines = receipts(tool, result)
  else if (tool === 'stat') lines = stat(input, result)
  else if (tool === 'diff') lines = diff(input, result)
  else lines = listing(tool, input, result)
  // Keep the locator ahead of potentially clipped model text so its omitted suffix stays recoverable.
  if (record(result.reference)) lines.unshift('[Stored reference: ' + facts(result.reference, ['refId', 'producerTool', 'totalItems', 'totalBytes'])
    + '; referenceRoot=' + field(result.referenceRoot) + `. Page via ${publicToolName('result')} (discover with query "select:${publicToolName('result')}" if absent); inspect source capture/coverage facts before claiming completeness.]`)
  if (record(result.storageError)) lines.unshift('[Storage: ' + facts(result.storageError, ['code', 'message', 'effectState']) + '. Cache effects are separate from business effects.]')
  if (typeof result.resolvedFrom === 'string' && result.cwdSource !== 'workingDirectory') lines.unshift('[cwd: ' + facts(result, ['resolvedFrom', 'cwdSource']) + '.]')
  return capNativeText(lines.join('\n'), NATIVE_OUTPUT_BYTES, mutations.has(tool)
    ? 'Inspect current state before another mutation; do not repeat the write to recover undisplayed receipts.'
    : isDocumentTool(tool) ? 'Use the stored reference when available; otherwise repeat this range with a smaller limit or use a dedicated reader for a large record. Do not advance past undisplayed content.' : undefined)
}

function readMany(value: Row): string[] {
  const output: string[] = []
  const base = typeof value.resolvedFrom === 'string' ? value.resolvedFrom : undefined
  for (const item of rows(value.items)) {
    if (record(item.error)) {
      const shown = typeof item.path === 'string' ? displayPath(item.path, base) : '(path unavailable)'
      output.push(`=== FILE: ${shown} ===`, ...failure(item))
    } else output.push(...inspect(item, item, base))
  }
  output.push(...notices(value, rows(value.items).length))
  return output
}
