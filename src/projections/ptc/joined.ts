import type { ToolDefinition } from '../../host/types.js'
import { record, type JsonValue } from './outcome.js'

/**
 * Join complete physical lines that this page actually returned.
 *
 * A complete, unclipped range keeps the historical shape where `text` replaces
 * `items`. Partial or clipped ranges retain their rows and incompleteness facts
 * (`complete`, `truncated`, `omitted`, `nextOffset`) next to the joined text, so
 * callers can split `text` without mistaking it for the whole file.
 */
function joinRange(value: JsonValue): JsonValue {
  const file = record(value)
  if (!file || !Array.isArray(file.items) || file.error) return value
  const { items, ...facts } = file
  const lines: string[] = []
  let completeRows = true
  let textRows = 0
  for (const item of items) {
    const line = record(item)
    if (!line || typeof line.text !== 'string' || line.view === 'hex' || line.truncatedInLine || line.bytesOmitted) {
      completeRows = false
      continue
    }
    // Single-file inspection carries the resolved path only on its rows.
    if (typeof line.path === 'string') facts.path ??= line.path
    lines.push(line.text)
    ++textRows
  }
  // A failed sibling has no text view; leave its error receipt untouched.
  if (textRows === 0 && items.some(item => record(item)?.error !== undefined)) return value
  const complete = file.status === 'completed' && file.complete === true && !file.truncated && !file.error
  const text = lines.join('\n')
  return complete && completeRows ? { ...facts, text } : { ...facts, items, text }
}

type Execute = ToolDefinition['execute']
/** Strip the projection flag before dispatch. Top-level Native calls still render numbered rows. */
export function withJoinedRead(tool: string, execute: Execute, shared = false): Execute {
  if (tool !== 'inspect_local_file' && tool !== 'read_files') return execute
  return async (args, exec) => {
    const input = record(args)
    if (!input) return execute(args, exec)
    // The shared Native definition serves PTC nested calls through `exec.parent`.
    // Only those calls default inspect to text; a direct Native call keeps rows.
    const ptc = !shared || exec?.parent !== undefined
    const defaultJoined = tool === 'inspect_local_file' && ptc && input.view !== 'hex'
    if (!Object.hasOwn(input, 'joined') && !defaultJoined) return execute(args, exec)
    const { joined = defaultJoined, ...request } = input
    if (typeof joined !== 'boolean' || (joined && request.view === 'hex')) {
      return { status: 'error', error: { code: 'INVALID_ARGUMENT', effectState: 'none',
        message: 'joined must be boolean; joined=true requires text view.' } }
    }
    const receipt = await execute(request, exec)
    if (!joined || (shared && !exec?.parent)) return receipt
    const data = record(receipt)
    if (!data || !Array.isArray(data.items)) return receipt
    return tool === 'read_files' ? { ...data, items: data.items.map(joinRange) } : joinRange(data)
  }
}
