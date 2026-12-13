/** The loader schema owns the allowed names and next-step selection contract. */
import { TOOL_PREFIX, publicToolName } from '../../policy.js'
import type { ApiName } from '../../ptc/config.js'

export function renderSdkDirectory(allowed: readonly ApiName[], callable: ReadonlySet<string>): string {
  return allowed.some(raw => !callable.has(publicToolName(raw)))
    ? `For on-demand APIs, use tools.${publicToolName('load_sdk')} (accepts raw or ${TOOL_PREFIX}-prefixed names; call loaded bindings as tools.${TOOL_PREFIX}<name> on the next model step); its description lists the configured raw names.` : ''
}
