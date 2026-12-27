/**
 * Lightweight DSH 0.4 SDK wire adapter.
 *
 * Scope: DSH 0.4.0 release candidates (rc.1 through rc.5), one patch line only.
 * The host's `tools:sdk` section is rendered as one prose-and-`tools.<name>`
 * signature section per tool. This adapter only factors repeated OPS Outcome
 * shapes out of that emitted text without changing any runtime schema. Unknown
 * layouts pass through untouched.
 *
 * It is deliberately NOT a place for heavy interfaces or behavioral rewrites.
 * Tool admission, registry semantics, publication, result admission, fallback
 * execution and other logic changes must stay in their product modules or a new
 * adapter generation; do not grow this file into a compatibility framework.
 *
 * @module dsh-ops/adapter/dsh/ptc-sdk
 */
import { publicToolName } from '../../policy.js'
import { PTC_API_TOOLS } from '../../projections/ptc/contract.js'

const bindings = new Set(PTC_API_TOOLS.map(publicToolName))

/** Remove a fixed indent from every continuation line of one captured value. */
function dedent(text: string, width: number): string {
  return text.replace(/\n( *)/gu, (_, spaces: string) => '\n' + ' '.repeat(Math.max(0, spaces.length - width)))
}

interface OutcomeShape {
  readonly envelope: string
  readonly success: string
  readonly failure: string
}

/** Recognize the common three-branch Outcome union inside a per-tool signature. */
function outcomeShape(raw: string): OutcomeShape | undefined {
  if (!raw.startsWith('{\n') || !raw.includes('status: "completed";')) return undefined
  const fields: string[] = []
  const shape = raw.replace(/^(  data\??: )(\{\n(?:    .*\n)+  \}(?: & Record<string, JsonValue>)?);$/gmu, (_, label: string, field: string) => {
    fields.push(field)
    return label + (fields.length === 3 ? 'Failure;' : 'Success;')
  })
  if (fields.length !== 3 || fields[0] !== fields[1]) return undefined
  // Alias bodies are emitted at top level, one indent step shallower than the raw value.
  return { envelope: shape, success: dedent(fields[0], 2), failure: dedent(fields[2], 2) }
}

/** Compact the per-tool `tools:sdk` layout emitted by DSH 0.4.0 rc hosts. */
function compactPerToolSdk(text: string): string {
  if (text.includes('\ntype OpsSdkOutcome<')) return text
  const signature = /^tools\.([A-Za-z_$][\w$]*): \(args: /gmu
  const edits: { start: number, end: number, replacement: string }[] = []
  const types = new Map<string, string>()
  let envelope: string | undefined
  const alias = (body: string): string => {
    if (!types.has(body)) types.set(body, `OpsSdkD${types.size + 1}`)
    return types.get(body)!
  }
  for (const match of text.matchAll(signature)) {
    const name = match[1]!
    if (!bindings.has(name)) continue
    const arrow = text.indexOf(') => Promise<', match.index + match[0].length)
    if (arrow < 0) continue
    const start = arrow + ') => Promise<'.length
    const end = text.indexOf('\n```', start)
    if (end < 0) continue
    const shape = outcomeShape(text.slice(start, end))
    if (shape === undefined || (envelope !== undefined && envelope !== shape.envelope)) continue
    envelope = shape.envelope
    const success = alias(shape.success), failure = alias(shape.failure)
    edits.push({ start, end, replacement: `OpsSdkOutcome<${success}${success === failure ? '' : ', ' + failure}>` })
  }
  if (edits.length === 0 || envelope === undefined) return text
  // Share the reference object only when its full declaration, including docs, matches.
  let shared: string | undefined
  const declarations = [...types].map(([body, name]) => {
    const value = body.replace(/^(  reference\??: )(\{\n(?:    .*\n)+  \} & Record<string, JsonValue>);$/gmu, (line, label: string, field: string) => {
      const normalized = dedent(field, 2)
      shared ??= normalized
      return shared === normalized ? label + 'OpsSdkRef;' : line
    })
    return `type ${name} = ${value}`
  })
  if (shared) declarations.unshift(`type OpsSdkRef = ${shared}`)
  declarations.push(`type OpsSdkOutcome<Success, Failure = Success> = ${envelope}`)
  const block = '```ts\n' + declarations.join('\n') + '\n```'
  // Insert the shared aliases before the first rewritten tool section, never inside its fence.
  const heading = text.lastIndexOf('\nAvailable `run_code` tool ', edits[0]!.start) + 1
  let compact = text
  for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
    compact = compact.slice(0, edit.start) + edit.replacement + compact.slice(edit.end)
  }
  return compact.slice(0, heading) + block + '\n\n' + compact.slice(heading)
}

/** Compact OPS's typed outcome declarations in a DSH 0.4 rendered SDK section. */
export function compactOpsSdk(text: string): string {
  return compactPerToolSdk(text)
}
