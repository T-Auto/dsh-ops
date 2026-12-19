import type { ToolDefinition } from '../../adapter/dsh/types.js'
import { record, type JsonValue } from './outcome.js'

/** Only replace complete physical lines. A ranged suffix is not a byte-exact file image. */
function joinRange(value: JsonValue): JsonValue {
  const file = record(value)
  if (!file || file.status !== 'completed' || file.complete !== true || file.truncated || file.error || !Array.isArray(file.items)) return value
  const { items, ...facts } = file
  const lines: string[] = []
  for (const item of items) {
    const line = record(item)
    if (!line || typeof line.text !== 'string' || line.view === 'hex' || line.truncatedInLine || line.bytesOmitted) return value
    // Single-file inspection carries the resolved path only on its rows.
    if (typeof line.path === 'string') facts.path ??= line.path
    lines.push(line.text)
  }
  return { ...facts, text: lines.join('\n') }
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
    if (!data || !Array.isArray(data.items)) return receipt
    return tool === 'read_files' ? { ...data, items: data.items.map(joinRange) } : joinRange(data)
  }
}
