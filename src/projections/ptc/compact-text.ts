/** Compact plain-text view rendered beside search/read Outcomes. Canonical data stays untouched. */
import path from 'node:path'
import { encodeSourceLine } from '../native/line-encoding.js'
import type { CanonicalData, JsonValue } from './outcome.js'

const record = (value: unknown): CanonicalData | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as CanonicalData : undefined
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** Workspace-relative display path; paths outside the resolved cwd stay absolute. */
function displayPath(raw: string, base: unknown): string {
  if (typeof base === 'string' && path.isAbsolute(base) && path.isAbsolute(raw)) {
    const relative = path.relative(base, raw)
    if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return encodeSourceLine(relative.replaceAll('\\', '/'))
  }
  return encodeSourceLine(raw)
}

function notice(out: string[], data: CanonicalData, keys: readonly string[]): void {
  const failed = typeof data.failed === 'number' && data.failed > 0
  const incomplete = data.complete === false || data.truncated === true
    || data.scanComplete === false || data.pageComplete === false
  if (!failed && !incomplete && !record(data.error)) return
  const facts = keys.filter(key => data[key] !== undefined && data[key] !== null)
    .map(key => key + '=' + (typeof data[key] === 'object' ? JSON.stringify(data[key]) : String(data[key])))
  if (facts.length) out.push('[Notice: ' + facts.join('; ') + '.]')
}

/** Emit each file path once as a group heading, then bare numbered physical lines. */
function renderRows(out: string[], rows: JsonValue[], fallbackPath: string | undefined, base: unknown): void {
  let current: string | undefined
  let shown = ''
  for (const raw of rows) {
    const row = record(raw)
    if (!row) continue
    const rawPath = typeof row.path === 'string' ? row.path : fallbackPath
    if (rawPath !== current) {
      current = rawPath
      shown = rawPath === undefined ? '(path unavailable)' : displayPath(rawPath, base)
      out.push(shown)
    }
    const text = typeof row.text === 'string' ? encodeSourceLine(row.text) : ''
    if (row.view === 'hex') out.push('@' + (integer(row.offset) ? row.offset : '?') + ' | ' + text)
    else out.push((integer(row.line) ? row.line : '?') + ' | ' + text)
  }
}

function joinedLines(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

function compactGrep(args: CanonicalData, data: CanonicalData): string | undefined {
  if (!Array.isArray(data.items)) return undefined
  const base = data.resolvedFrom
  const out: string[] = []
  const before = integer(args.beforeContext) ? args.beforeContext : 0
  const groups = new Map<string, CanonicalData[]>()
  for (const raw of data.items) {
    const item = record(raw)
    if (!item) continue
    if (typeof item.path !== 'string') continue
    if (typeof item.text === 'string') {
      const group = groups.get(item.path) ?? []
      group.push(item)
      groups.set(item.path, group)
    } else if (typeof item.count === 'number') {
      out.push(displayPath(item.path, base) + ': ' + item.count)
    } else {
      out.push(displayPath(item.path, base))
    }
  }
  for (const [rawPath, group] of groups) {
    const shown = displayPath(rawPath, base)
    let heading = false
    for (const item of group) {
      const lineNumber = integer(item.line) && item.line > 0 ? item.line : 0
      const start = lineNumber > 0 ? Math.max(1, lineNumber - before) : 0
      const kind = typeof item.kind === 'string' ? item.kind + ' ' : ''
      const text = item.text as string
      for (const [index, line] of text.split('\n').entries()) {
        if (!heading) { out.push(shown); heading = true }
        const content = kind + encodeSourceLine(line)
        out.push(lineNumber > 0 ? (start + index) + ' | ' + content : '| ' + content)
      }
    }
  }
  if (Array.isArray(data.items) && data.items.length === 0) {
    const summary: string[] = []
    if (typeof data.files === 'number') summary.push('files=' + data.files)
    if (typeof data.matches === 'number') summary.push('matches=' + data.matches)
    if (summary.length) out.push(summary.join('; '))
  }
  notice(out, data, ['complete', 'scanComplete', 'pageComplete', 'nextOffset', 'truncatedBy', 'scannedFiles', 'matchedObserved', 'matchedTotal', 'failed', 'skippedFiles'])
  return out.join('\n')
}

function compactGlob(data: CanonicalData): string | undefined {
  if (!Array.isArray(data.items)) return undefined
  const base = data.resolvedFrom
  const out: string[] = []
  for (const raw of data.items) {
    if (typeof raw === 'string') { out.push(displayPath(raw, base)); continue }
    const item = record(raw)
    if (!item || typeof item.path !== 'string') continue
    const facts = ['bytes', 'modified', 'kind'].filter(key => item[key] !== undefined && item[key] !== null)
      .map(key => key + '=' + (typeof item[key] === 'object' ? JSON.stringify(item[key]) : String(item[key])))
    out.push(displayPath(item.path, base) + (facts.length ? ': ' + facts.join('; ') : ''))
  }
  notice(out, data, ['complete', 'scanComplete', 'pageComplete', 'nextOffset', 'truncatedBy', 'scannedFiles', 'matchedObserved', 'matchedTotal', 'failed', 'skippedFiles'])
  return out.join('\n')
}

function compactInspect(args: CanonicalData, data: CanonicalData): string | undefined {
  if (!Array.isArray(data.items) && typeof data.text !== 'string') return undefined
  const base = data.resolvedFrom
  const out: string[] = []
  const rawPath = typeof data.path === 'string' ? data.path : undefined
  if (Array.isArray(data.items)) renderRows(out, data.items, rawPath ?? (typeof args.path === 'string' ? args.path : undefined), base)
  else if (typeof data.text === 'string') {
    const shown = rawPath === undefined ? (typeof args.path === 'string' ? displayPath(args.path, base) : '(path unavailable)') : displayPath(rawPath, base)
    const skipped = integer(data.skipped) ? data.skipped : integer(args.offset) && args.offset > 1 ? args.offset - 1 : 0
    out.push(shown)
    joinedLines(data.text).forEach((line, index) => out.push((skipped + index + 1) + ' | ' + encodeSourceLine(line)))
  }
  notice(out, data, ['complete', 'truncated', 'nextOffset', 'omitted', 'skipped', 'reason', 'truncatedBy', 'failed'])
  return out.join('\n')
}

function compactReadFiles(args: CanonicalData, data: CanonicalData): string | undefined {
  if (!Array.isArray(data.items)) return undefined
  const base = data.resolvedFrom
  const requests = Array.isArray(args.files) ? args.files : []
  const out: string[] = []
  for (const [index, raw] of data.items.entries()) {
    const item = record(raw)
    if (!item) continue
    const request = record(requests[index])
    const requestedPath = request && typeof request.path === 'string' ? request.path : undefined
    const rawPath = typeof item.path === 'string' ? item.path : requestedPath
    const shown = rawPath === undefined ? '(path unavailable)' : displayPath(rawPath, base)
    const error = record(item.error)
    if (error) {
      const code = typeof error.code === 'string' ? error.code : 'UNKNOWN_ERROR'
      const message = typeof error.message === 'string' ? ' ' + encodeSourceLine(error.message) : ''
      out.push(shown + ': error ' + code + message)
      continue
    }
    if (Array.isArray(item.items)) {
      renderRows(out, item.items, rawPath, base)
      continue
    }
    if (typeof item.text === 'string') {
      const requestedOffset = request && integer(request.offset) && request.offset > 0 ? request.offset : 1
      const skipped = integer(item.skipped) ? item.skipped : requestedOffset - 1
      out.push(shown)
      joinedLines(item.text).forEach((line, lineIndex) => out.push((skipped + lineIndex + 1) + ' | ' + encodeSourceLine(line)))
      if (typeof item.reason === 'string') out.push('[Notice: reason=' + item.reason + '.]')
    }
  }
  notice(out, data, ['complete', 'truncated', 'nextIndex', 'pending', 'failed', 'total'])
  return out.join('\n')
}

/** Returns undefined when the tool has no compact text projection for this data. */
export function compactOutputText(tool: string, args: CanonicalData, data: CanonicalData): string | undefined {
  if (tool === 'grep') return compactGrep(args, data)
  if (tool === 'glob') return compactGlob(data)
  if (tool === 'inspect_local_file') return compactInspect(args, data)
  if (tool === 'read_files') return compactReadFiles(args, data)
  return undefined
}
