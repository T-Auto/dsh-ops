import type { JsonSchemaNode } from '../adapter/dsh/types.js'
import type { ParameterSchema, SchemaCapability } from './types.js'
export const SDK_PARAMETERS: ParameterSchema = { type: 'object', properties: {
  tools: { type: 'array', items: { type: 'string' },
    description: '1-5 OPS API names from the allowed pool in this description (raw name or public-prefixed binding name). Call loaded APIs under their public-prefixed binding name on the next model step.' },
}, required: ['tools'], additionalProperties: false }
export const SDK_OUTPUT: JsonSchemaNode = { type: 'object', properties: {
  status: { type: 'string', const: 'completed' },
  tools: { type: 'array', items: { type: 'string' } },
  bindings: { type: 'array', items: { type: 'string' }, description: 'Public run_code binding names admitted on the next model step.' },
  nextTurn: { type: 'boolean', const: true },
}, required: ['status', 'tools', 'bindings', 'nextTurn'], additionalProperties: false }
export const SDK_CAPABILITIES = Object.freeze([Object.freeze({
  rawName: 'load_sdk', component: 'ptc', presentations: Object.freeze(['ptc'] as const), availability: 'resident', ptcAvailability: 'resident',
  mutates: false, concurrencySafe: false, parameters: SDK_PARAMETERS, output: SDK_OUTPUT,
  description: 'Load 1-5 named OPS APIs into this agent’s typed SDK on the next model step; call loaded bindings under their public-prefixed name (never unprefixed). Accepts raw or public-prefixed names. The current run_code snapshot cannot call newly requested APIs. No file operation runs here. Native presentations do not expose this loader.',
} as const satisfies SchemaCapability)])
