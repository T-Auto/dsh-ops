/** Shared argument normalization; projections never own execution inputs. */
import { capability } from './registry.js'
import { decodeContinuation } from '../projections/ptc/continuation.js'
const ENVELOPE_PREFIX = 'ops-next-v1:'
export interface ContinuationResolution { args: unknown; error?: string }
/**
 * Accept the ops-next-v1 envelope a previous call returned in its `continuation`
 * field wherever a tool's `continuation` argument is accepted. The envelope
 * carries the whole next call; the inner raw cursor (grep/glob) is preserved.
 */
export function resolveContinuation(rawName: string, args: unknown): ContinuationResolution {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return { args }
  const token = (args as Record<string, unknown>).continuation
  if (typeof token !== 'string' || !token.startsWith(ENVELOPE_PREFIX)) return { args }
  const decoded = decodeContinuation(token)
  if (!decoded) return { args, error: 'continuation is not a valid ops-next-v1 continuation envelope.' }
  if (decoded.tool !== rawName) return { args, error: `continuation belongs to ops_${decoded.tool}, not ops_${rawName}.` }
  const { continuation: _envelope, ...explicit } = args as Record<string, unknown>
  return { args: { ...decoded.args, ...explicit } }
}
export function normalizeArguments(rawName: string, args: unknown): unknown {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return args
  const entry = capability(rawName)
  const schema = entry?.component === 'file' ? entry.parameters : undefined
  if (!schema) return { ...args }
  const required = new Set(schema.required)
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    // Only omission selects directory browsing. Preserve invalid patterns for worker validation.
    if (rawName === 'glob' && key === 'pattern') {
      result[key] = value ?? null
      continue
    }
    if (value === undefined || value === null) continue
    const field = schema.properties[key]
    if (field && !required.has(key)) {
      if (field.type === 'string' && typeof value === 'string' && value.trim() === '') continue
      if (field.type === 'array' && Array.isArray(value) && value.length === 0) continue
    }
    result[key] = value
  }
  return result
}
