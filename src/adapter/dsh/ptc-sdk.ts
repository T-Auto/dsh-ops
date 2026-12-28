/**
 * Lightweight DSH 0.4 SDK wire adapter.
 *
 * Scope: DSH 0.4.0 release candidates (rc.1 through rc.5), one patch line only.
 * The host's `tools:sdk` section is rendered as one prose-and-`tools.<name>`
 * signature section per tool. This adapter keeps the resident OPS prompt compact:
 * repeated three-branch Outcome envelopes are shared, and per-tool result types keep
 * only top-level key fields while nested detail and duplicated JSDoc leave the prompt.
 * Runtime schemas are unchanged; callers inspect actual returned `data` fields for
 * full nested shapes. Unknown layouts pass through untouched.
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
const directoryBindings = new Set(['ops_discover_tool', 'ops_tool_info'])
const sharedOutcome = [
  'type OpsSdkOutcome<Success = Record<string, JsonValue>, Failure = Success> = {',
  '  status: "completed";',
  '  data: Success;',
  '  coverage?: { scannedFiles: number; matchedCount: number; isComplete: true; truncatedBy?: string };',
  '  text?: string;',
  '} | {',
  '  status: "partial";',
  '  data: Success;',
  '  coverage: { scannedFiles: number; matchedCount: number; isComplete: false; truncatedBy?: string };',
  '  continuation: string;',
  '  nextAction?: string;',
  '  text?: string;',
  '} | {',
  '  status: "rejected" | "conflict" | "error" | "unknown";',
  '  error: { code: string; message: string; nextAction?: string; effectState: "none" | "applied" | "partial" | "unknown"; retry: "never" | "after-input-change" | "after-state-change" | "bounded-transient" };',
  '  data?: Failure;',
  '  text?: string;',
  '}',
].join('\n')
const sharedDirectoryOutcome = [
  'type OpsSdkDirectoryOutcome = {',
  '  status: "completed" | "rejected" | "conflict" | "error" | "unknown";',
  '  data?: { status?: "completed" | "not_found"; matches?: { id?: string; name?: string; description?: string; executor?: string }[]; id?: string; tool?: string; nextTurn?: boolean };',
  '  error?: { code: string; message: string; effectState: string; retry: string; nextAction?: string };',
  '}',
].join('\n')

/** Keep top-level result fields (and their descriptions), replacing nested detail. */
function compactShape(body: string): string {
  const lines = body.split('\n')
  const output: string[] = ['{']
  let docs: string[] = []
  let inDocs = false
  for (let index = 1; index < lines.length - 1; index++) {
    const line = lines[index]!
    if (inDocs || /^\s*\/\*\*/u.test(line)) {
      docs.push(line)
      inDocs = !line.includes('*/')
      continue
    }
    const property = /^  ([A-Za-z_$][\w$]*)(\??): (.*)$/u.exec(line)
    if (!property) continue
    const name = property[1]!, optional = property[2]!, type = property[3]!
    if (type.trimEnd().endsWith(';')) {
      output.push(...docs, line)
      docs = []
      continue
    }
    let next = index + 1
    while (next < lines.length - 1) {
      const candidate = lines[next]!
      next++
      if (/^ {0,2}\S/u.test(candidate) && candidate.trimEnd().endsWith(';')) break
    }
    const array = type.includes('[') || type.includes('(')
    output.push(...docs, `  ${name}${optional}: ${array ? 'JsonValue[]' : 'JsonValue'};`)
    docs = []
    index = next - 1
  }
  output.push('}')
  return output.join('\n')
}

interface OutcomeShape { envelope: string; success: string; failure: string }
/** Recognize the common three-branch Outcome union inside a per-tool signature. */
function outcomeShape(raw: string): OutcomeShape | undefined {
  if (!raw.startsWith('{\n') || !raw.includes('status: "completed";')) return undefined
  const fields: string[] = []
  const envelope = raw.replace(/^(  data\??: )(\{\n(?:    .*\n)+  \}(?: & Record<string, JsonValue>)?);$/gmu, (_, label: string, field: string) => {
    fields.push(field)
    return label + (fields.length === 3 ? 'Failure;' : 'Success;')
  })
  if (fields.length !== 3 || fields[0] !== fields[1]) return undefined
  const dedentBody = (text: string): string => text.replace(/\n( *)/gu, (_, spaces: string) => '\n' + ' '.repeat(Math.max(0, spaces.length - 2)))
  return { envelope, success: dedentBody(fields[0]!), failure: dedentBody(fields[2]!) }
}

function stripDocs(text: string): string {
  return text.replace(/^\s*\/\*\*[\s\S]*?\*\/\s*\n/gmu, '')
}

/** Compact the per-tool `tools:sdk` layout emitted by DSH 0.4.0 rc hosts. */
function compactPerToolSdk(text: string): string {
  if (text.includes('\ntype OpsSdkOutcome')) return text
  const signature = /^tools\.([A-Za-z_$][\w$]*): \(args: /gmu
  const edits: { start: number, end: number, replacement: string }[] = []
  let first = -1
  let wroteOutcome = false
  let wroteDirectory = false
  for (const match of text.matchAll(signature)) {
    const name = match[1]!
    const outcome = bindings.has(name)
    const directory = directoryBindings.has(name)
    if (!outcome && !directory) continue
    const arrow = text.indexOf(') => Promise<', match.index + match[0].length)
    if (arrow < 0) continue
    const start = arrow + ') => Promise<'.length
    const end = text.indexOf('\n```', start)
    if (end < 0) continue
    const raw = text.slice(start, end)
    if (outcome) {
      const shape = outcomeShape(raw)
      if (shape === undefined) continue
      const success = compactShape(shape.success)
      const failure = compactShape(shape.failure)
      edits.push({ start, end, replacement: `OpsSdkOutcome<${success}${shape.success === shape.failure ? '' : ', ' + failure}>` })
      wroteOutcome = true
    } else {
      if (!raw.includes('status: "completed"')) continue
      const codeStart = match.index
      const codeEnd = end + 4
      const original = text.slice(codeStart, codeEnd)
      const replaced = original.slice(0, start - codeStart) + 'OpsSdkDirectoryOutcome' + original.slice(end - codeStart)
      edits.push({ start: codeStart, end: codeEnd, replacement: stripDocs(replaced) })
      wroteDirectory = true
    }
    if (first < 0 || match.index < first) first = match.index
  }
  if (edits.length === 0 || first < 0) return text
  const declarations = [
    ...(wroteOutcome ? [sharedOutcome] : []),
    ...(wroteDirectory ? [sharedDirectoryOutcome] : []),
  ]
  const block = '```ts\n' + declarations.join('\n') + '\n```'
  const heading = text.lastIndexOf('\nAvailable `run_code` tool ', first) + 1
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
