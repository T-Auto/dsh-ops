import { publicToolName } from '../../policy.js'
import { PTC_API_TOOLS } from './contract.js'

const bindings = new Set(PTC_API_TOOLS.map(publicToolName))
// DSH emits each object field two spaces deeper than its parent. Match only
// whole output members, leaving parameter docs and other plugins byte-identical.
const member = /^  (\w+): (\{\n(?:    .*\n|  \} \| \{\n)+  \});$/gmu
const data = /^(    data\??: )(\{\n(?:      .*\n)+    \}(?: & Record<string, JsonValue>)?);$/gmu

/** Factor the rendered outcome, never the runtime schemas. Unknown layouts pass through. */
export function compactOpsSdk(text: string): string {
  const start = text.indexOf('\ninterface ToolOutputMap {\n')
  const end = text.indexOf('\n}\n\ntype ToolName = keyof ToolOutputMap', start)
  if (start < 0 || end < 0 || text.includes('OpsSdk')) return text
  const types = new Map<string, string>()
  const alias = (body: string): string => {
    if (!types.has(body)) types.set(body, `OpsSdkData${types.size + 1}`)
    return types.get(body)!
  }
  let envelope: string | undefined
  const outputs = text.slice(start, end).replace(member, (line, name: string, body: string) => {
    if (!bindings.has(name) || !body.includes('status: "completed";')) return line
    const fields: string[] = []
    const shape = body.replace(data, (_, label: string, field: string) => {
      fields.push(field)
      return label + (fields.length === 3 ? 'Failure;' : 'Success;')
    })
    if (fields.length !== 3 || fields[0] !== fields[1] || (envelope && envelope !== shape)) return line
    envelope = shape
    const success = alias(fields[0]), failure = alias(fields[2])
    return `  ${name}: OpsSdkOutcome<${success}${success === failure ? '' : ', ' + failure}>;`
  })
  if (!envelope) return text
  // Share the reference object only when its full declaration, including docs, matches.
  const reference = /^(      reference\??: )(\{\n(?:        .*\n)+      \} & Record<string, JsonValue>);$/gmu
  let shared: string | undefined
  const declarations = [...types].map(([body, name]) => {
    const value = body.replace(reference, (line, label: string, field: string) => {
      shared ??= field
      return shared === field ? label + 'OpsSdkReference;' : line
    })
    return `type ${name} = ${value}`
  })
  if (shared) declarations.unshift(`type OpsSdkReference = ${shared}`)
  declarations.push(`type OpsSdkOutcome<Success, Failure = Success> = ${envelope}`)
  const compact = '\n' + declarations.join('\n') + '\n' + outputs
  return compact.length < end - start ? text.slice(0, start) + compact + text.slice(end) : text
}
