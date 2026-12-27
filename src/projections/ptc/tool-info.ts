import type { JsonSchemaNode } from '../../host/types.js'
import type { ParameterSchema } from '../../capabilities/types.js'
import type { ToolDefinition } from '../../host/types.js'
import { publicToolName } from '../../policy.js'
import { isGroupSelectionKey, isIndexedToolId } from '../../ptc/tool-index.js'
import { toOutcome } from './outcome.js'

const TOOL_INFO_RAW_NAME = 'tool_info'
const TOOL_INFO_DESCRIPTION = 'Return the current description for one indexed tool id, a group summary for one group id, or the live definition summary for one @group-id/target member key. Read-only: it never mounts or executes the tool.'
const TOOL_INFO_PARAMETERS: ParameterSchema = { type: 'object', additionalProperties: false, required: ['id'], properties: {
  id: { type: 'string', description: 'Exact id, group id, or @group-id/target member key from the OPS tool index.' },
} }
const TOOL_INFO_OUTPUT: JsonSchemaNode = { type: 'object', additionalProperties: false, properties: {
  status: { type: 'string', enum: ['completed', 'rejected', 'conflict', 'error', 'unknown'] },
  data: { type: 'object', additionalProperties: false, properties: {
    // Only the success shape is reachable: a missing id answers the top-level
    // failure('NOT_FOUND'), so a data.status of 'not_found' and an `available`
    // boolean could never be produced. A declared-but-impossible field is a dead
    // contract that invites callers to branch on a value that never arrives.
    status: { type: 'string', enum: ['completed'] },
    kind: { type: 'string', enum: ['executor', 'host', 'group', 'group-member'] },
    id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, executor: { type: 'string' },
    prefixes: { type: 'array', items: { type: 'string' } }, memberCount: { type: 'integer' }, groupId: { type: 'string' },
  } },
  error: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, message: { type: 'string' }, effectState: { type: 'string' }, retry: { type: 'string' }, nextAction: { type: 'string' } }, required: ['code', 'message', 'effectState', 'retry'] },
}, required: ['status'] }
export function toolInfoDefinition(execute: ToolDefinition['execute']): ToolDefinition {
  return { name: publicToolName(TOOL_INFO_RAW_NAME), description: TOOL_INFO_DESCRIPTION, parameters: TOOL_INFO_PARAMETERS as unknown as Record<string, unknown>,
    output: { schema: TOOL_INFO_OUTPUT, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: async (args, exec) => {
      const value = await execute(args, exec)
      const outcome = toOutcome(TOOL_INFO_RAW_NAME, args, value)
      return 'error' in outcome ? { status: outcome.status, error: outcome.error } : outcome
    } }
}
export function requestedToolInfoId(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const input = args as Record<string, unknown>
  if (Object.keys(input).some(key => key !== 'id')) return undefined
  // The catalog owns the id grammar; a local copy here would drift from it.
  if (!isIndexedToolId(input.id) && !isGroupSelectionKey(input.id)) return undefined
  return input.id
}
