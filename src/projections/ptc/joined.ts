import type { ToolDefinition } from '../../host/types.js'
import { record, type CanonicalData, type JsonValue } from './outcome.js'

const numberOf = (value: JsonValue | undefined): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** Fold only complete physical text rows. Clipped or hex rows never leak into text. */
function foldLines(items: JsonValue[]): { text: string; clipped: number; path?: string } {
  const lines: string[] = []
  let clipped = 0
  let path: string | undefined
  for (const item of items) {
    const line = record(item)
    if (!line) { clipped++; continue }
    if (path === undefined && typeof line.path === 'string') path = line.path
    // A clipped line is not a returned complete line: keep it out of text and say why.
    if (typeof line.text !== 'string' || line.view === 'hex' || line.truncatedInLine === true || line.bytesOmitted !== undefined) {
      clipped++; continue
    }
    lines.push(line.text)
  }
  return { text: lines.join('\n'), clipped, ...(path === undefined ? {} : { path }) }
}

function addClipReason(result: CanonicalData, clipped: number): void {
  if (clipped <= 0) return
  if (typeof result.reason !== 'string') result.reason = 'incomplete-line-omitted'
  // A range that hid a clipped row is never a complete result, whatever the receipt claimed.
  if (result.complete !== false) result.complete = false
}

/** Single-file joined projection: always a string text, even for errors or clipped rows. */
function joinInspect(value: JsonValue): JsonValue {
  const file = record(value)
  if (!file) return value
  if (!Array.isArray(file.items)) {
    const result: CanonicalData = { ...file, text: '' }
    if (record(file.error)) result.reason ??= 'error'
    return result
  }
  const { items: rawItems, ...facts } = file
  const { text, clipped, path } = foldLines(rawItems)
  if (path !== undefined) facts.path ??= path
  const result: CanonicalData = { ...facts, text }
  addClipReason(result, clipped)
  return result
}

/** Flat per-file joined projection: {path,text,complete,nextOffset,error?} plus retained read facts. */
function joinFile(value: JsonValue, request: JsonValue | undefined): JsonValue {
  const file = record(value)
  if (!file) return value
  const asked = record(request)
  const requestedPath = asked && typeof asked.path === 'string' ? asked.path : undefined
  if (record(file.error)) {
    const failure: CanonicalData = {
      path: typeof file.path === 'string' ? file.path : requestedPath ?? '',
      text: '',
      complete: false,
      error: file.error,
    }
    if (numberOf(file.nextOffset)) failure.nextOffset = file.nextOffset
    if (typeof file.reason === 'string') failure.reason = file.reason
    return failure
  }
  const rawItems = Array.isArray(file.items) ? file.items : []
  const { text, clipped, path } = foldLines(rawItems)
  const result: CanonicalData = {
    path: typeof file.path === 'string' ? file.path : path ?? requestedPath ?? '',
    text,
    complete: file.complete === true,
  }
  if (numberOf(file.nextOffset)) result.nextOffset = file.nextOffset
  if (typeof file.revision === 'string') result.revision = file.revision
  if (typeof file.truncated === 'boolean') result.truncated = file.truncated
  if (numberOf(file.omitted)) result.omitted = file.omitted
  if (numberOf(file.skipped)) result.skipped = file.skipped
  if (typeof file.nextAction === 'string') result.nextAction = file.nextAction
  if (typeof file.reason === 'string') result.reason = file.reason
  addClipReason(result, clipped)
  return result
}

type Execute = ToolDefinition['execute']
/** Strip the projection flag before dispatch. Top-level Native calls still render numbered rows. */
export function withJoinedRead(tool: string, execute: Execute, shared = false): Execute {
  if (tool !== 'inspect_local_file' && tool !== 'read_files') return execute
  return async (args, exec) => {
    const input = record(args)
    if (!input || !Object.hasOwn(input, 'joined')) return execute(args, exec)
    const { joined, ...request } = input
    if (typeof joined !== 'boolean' || (joined && request.view === 'hex')) {
      return { status: 'error', error: { code: 'INVALID_ARGUMENT', effectState: 'none',
        message: 'joined must be boolean; joined=true requires text view.' } }
    }
    const receipt = await execute(request, exec)
    if (!joined || (shared && !exec?.parent)) return receipt
    const data = record(receipt)
    if (!data) return receipt
    if (tool === 'inspect_local_file') return joinInspect(data)
    if (!Array.isArray(data.items)) return { ...data, text: '' }
    const files = Array.isArray(request.files) ? request.files : []
    return { ...data, items: data.items.map((item, index) => joinFile(item, files[index])) }
  }
}
