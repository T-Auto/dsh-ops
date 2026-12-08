import type { ToolDefinition } from '../../adapter/dsh/types.js'
import { SDK_CAPABILITIES } from '../../capabilities/sdk.js'
import { TOOL_PREFIX, publicToolName } from '../../policy.js'
import { migrateRawName } from '../../compat/alias.js'
import { toOutcome } from './outcome.js'
import { outcomeSchema } from './schema.js'
import type { ApiName } from '../../ptc/config.js'
export function sdkDefinition(allowed: readonly ApiName[], execute: ToolDefinition['execute']): ToolDefinition {
  const entry = SDK_CAPABILITIES[0]
  const parameters = {
    ...entry.parameters,
    properties: {
      ...entry.parameters.properties,
      tools: {
        ...entry.parameters.properties.tools,
        description: `1-5 OPS API names from the allowed pool in this description (raw name <name> or ${TOOL_PREFIX}-prefixed name ${TOOL_PREFIX}<name>). Call loaded APIs as tools.${TOOL_PREFIX}<name>(args) on the next model step.`,
      },
    },
  }
  const description = `Load 1-5 named OPS APIs into this agent’s typed SDK on the next model step; call loaded bindings as tools.${TOOL_PREFIX}<name>(args) (never unprefixed tools.<name>). Accepts raw or ${TOOL_PREFIX}-prefixed names. The current run_code snapshot cannot call newly requested APIs. No file operation runs here. Native presentations do not expose this loader. Configured raw names (current authority may narrow this pool): ${(allowed.join(', ') || '(none)')}.`
  return { name: publicToolName(entry.rawName), description,
    parameters, output: { schema: outcomeSchema(entry.output), render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: async (args, exec) => {
      let value: unknown
      try { value = await execute(args, exec) }
      catch { value = { status: 'error', error: { code: 'EXECUTOR_UNAVAILABLE', effectState: 'none', message: 'SDK selection is unavailable; no file operation ran.' } } }
      const outcome = toOutcome('load_sdk', args, value)
      // Loader rejections have no execution data: keep its successful receipt schema exact.
      return 'error' in outcome ? { status: outcome.status, error: outcome.error } : outcome
    } }
}
export function requestedApis(args: unknown, allowed: readonly ApiName[]): ApiName[] | string {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'SDK arguments must be an object.'
  const input = args as Record<string, unknown>
  for (const key of Object.keys(input)) if (key !== 'tools') return 'Unknown SDK argument: ' + key
  if (!Array.isArray(input.tools) || input.tools.length < 1 || input.tools.length > 5) {
    return `tools must contain 1-5 API names (raw or ${TOOL_PREFIX}-prefixed).`
  }
  // Accept both raw names and public-prefixed bindings (`ops_*`) and normalize
  // once before alias migration, rejecting double-prefixed or non-pool names.
  const normalized: ApiName[] = []
  for (const raw of input.tools) {
    if (typeof raw !== 'string') return 'API is not in this scope’s allowed pool: ' + String(raw)
    const unprefixed = raw.startsWith(TOOL_PREFIX) ? raw.slice(TOOL_PREFIX.length) : raw
    const canonical = migrateRawName(unprefixed)
    if (!allowed.includes(canonical as ApiName)) return 'API is not in this scope’s allowed pool: ' + raw
    normalized.push(canonical as ApiName)
  }
  return [...new Set(normalized)]
}
