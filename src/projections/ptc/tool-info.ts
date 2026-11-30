import type { JsonSchemaNode } from '../../adapter/dsh/types.js'
import type { ParameterSchema } from '../../capabilities/types.js'
import type { ToolDefinition } from '../../adapter/dsh/types.js'
import { publicToolName } from '../../policy.js'
import { toOutcome } from './outcome.js'

export const TOOL_INFO_RAW_NAME = 'tool_info'
export const TOOL_INFO_DESCRIPTION = 'Return the original OPS description for one indexed tool id. Read-only: it never mounts or executes the tool.'
export const TOOL_INFO_PARAMETERS: ParameterSchema = { type: 'object', additionalProperties: false, required: ['id'], properties: {
  id: { type: 'string', description: 'Exact id from the OPS tool index.' },
} }
export const TOOL_INFO_OUTPUT: JsonSchemaNode = { type: 'object', additionalProperties: false, properties: {
  status: { type: 'string', enum: ['completed', 'rejected', 'conflict', 'error', 'unknown'] },
  data: { type: 'object', additionalProperties: false, properties: {
    status: { type: 'string', enum: ['completed', 'not_found'] },
    id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, executor: { type: 'string' }, available: { type: 'boolean' },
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
  if (typeof input.id !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(input.id)) return undefined
  return input.id
}
