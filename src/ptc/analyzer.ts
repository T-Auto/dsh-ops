/**
 * Static shape of one `run_code` program.
 *
 * The analysis is text-only: a program is read into its executable tokens and
 * classified into the three independent batching categories. It never executes
 * a program and imports no host value, so a unit test can drive it with plain
 * strings.
 */
import { literalShellFileWork } from './shell-file-work.js'

/** A program shorter than this is treated as single-step unless it is structured. */
export const THIN_CODE_CHARS = 800

/** The directive every program opens with: its declared operation list. */
export const PLAN_DIRECTIVE = '// plan:'

/**
 * Only the first physical line may carry the plan comment.
 *
 * The rule is what makes the declaration binding: a comment parked further down
 * is written after the step was already decided, so it cannot constrain the step.
 */
const PLAN_LINE = /^[\t ]*\/\/\s*plan\s*:\s*(.*)$/u
/** Entries inside one plan line; the full-width semicolon separates them too. */
const PLAN_ENTRY_SEPARATOR = /[;；]/u
/** One dispatch site: dot access or bracket access on `tools`. */
export const DISPATCH = /\btools\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*['"]([^'"]+)['"]\s*\])\s*\(/gu
const BATCHED = /Promise\.all|Promise\.allSettled|\.map\s*\(|for\s*\(|while\s*\(|forEach\s*\(|\[\s*\.\.\./u
const BRANCHING = /\bif\s*\(|\btry\s*\{|\bswitch\s*\(|\?\s*[^:]{1,80}:/u
const WAITING = /\bwait\s*:\s*true\b/u
/** Tools whose call is itself a wait on other work, recognised only at a real dispatch site. */
const WAITING_TOOL = /^(?:wait_agent|job_output)$/u
const BYPASS = /node:fs|node:child_process|\bfs\./u
const SHELL_TOOL = /^(?:pwsh|bash|shell|ops_bash|pwsh_persistent|bash_persistent)$/u

/** Program text with comments and string bodies separated from executable tokens. */
interface ReadableProgram {
  /** Comments blanked; string bodies intact, so dispatch names and shell commands stay visible. */
  readonly code: string
  /** Comments blanked as well, with string bodies blanked except module specifiers and template expressions. */
  readonly bare: string
}

/**
 * Whether one string literal opens in a module-specifier position.
 *
 * A real import of `node:fs` must stay visible to the bypass rule, while the same
 * text inside a message or a comment must not.
 * @param code - the program text.
 * @param open - index of the opening quote.
 * @returns whether the quote follows `from`, `import`, `require(` or `import(`.
 */
function isModuleSpecifier(code: string, open: number): boolean {
  let index = open - 1
  while (index >= 0 && /\s/u.test(code[index]!)) index -= 1
  if (index < 0) return false
  if (code[index] === '(') {
    index -= 1
    while (index >= 0 && /\s/u.test(code[index]!)) index -= 1
    const end = index
    while (index >= 0 && /[\w$]/u.test(code[index]!)) index -= 1
    const callee = code.slice(index + 1, end + 1)
    return callee === 'require' || callee === 'import'
  }
  if (!/[\w$]/u.test(code[index]!)) return false
  const end = index
  while (index >= 0 && /[\w$]/u.test(code[index]!)) index -= 1
  const keyword = code.slice(index + 1, end + 1)
  return keyword === 'from' || keyword === 'import'
}

/**
 * Separate executable program text from comments and string bodies.
 *
 * A false bypass is worse than a missed one: a program that only mentions
 * `node:fs` in a comment or a message must not be accused of raw file IO. Module
 * specifiers and template expressions stay readable, so real imports and real
 * `fs.readFileSync(...)` calls still count.
 * @param code - the program text.
 * @returns the comment-free view and the comment-and-string-free view.
 */
function readProgram(code: string): ReadableProgram {
  const comments = [...code]
  const bare = [...code]
  const blank = (target: string[], from: number, to: number): void => {
    for (let index = from; index < to; index += 1) {
      const char = target[index]
      if (char !== '\n' && char !== '\r') target[index] = ' '
    }
  }
  const stringEnd = (open: number, quote: string): number => {
    let index = open + 1
    while (index < code.length) {
      const char = code[index]
      if (char === '\\') { index += 2; continue }
      if (char === quote) return index + 1
      if (char === '\n') return index
      index += 1
    }
    return code.length
  }
  const commentEnd = (open: number, block: boolean): number => {
    let end: number
    if (block) {
      const close = code.indexOf('*/', open + 2)
      end = close === -1 ? code.length : close + 2
    } else {
      end = code.indexOf('\n', open)
      if (end === -1) end = code.length
    }
    blank(comments, open, end)
    blank(bare, open, end)
    return end
  }
  const quotedEnd = (open: number, quote: string): number => {
    const end = stringEnd(open, quote)
    if (!isModuleSpecifier(code, open)) {
      const close = end > open && code[end - 1] === quote ? end - 1 : end
      blank(bare, open + 1, close)
    }
    return end
  }
  const templateEnd = (open: number): number => {
    let index = open + 1
    let literal = index
    while (index < code.length) {
      const char = code[index]
      if (char === '\\') { index += 2; continue }
      if (char === '\x60') { blank(bare, literal, index); return index + 1 }
      if (char === '$' && code[index + 1] === '{') {
        blank(bare, literal, index)
        index = expressionEnd(index + 2)
        literal = index
        continue
      }
      index += 1
    }
    blank(bare, literal, code.length)
    return code.length
  }
  const expressionEnd = (open: number): number => {
    let depth = 1
    let index = open
    while (index < code.length) {
      const char = code[index]
      if (char === '/' && code[index + 1] === '/') { index = commentEnd(index, false); continue }
      if (char === '/' && code[index + 1] === '*') { index = commentEnd(index, true); continue }
      if (char === "'" || char === '"') { index = quotedEnd(index, char); continue }
      if (char === '\x60') { index = templateEnd(index); continue }
      if (char === '{') depth += 1
      else if (char === '}' && --depth === 0) return index + 1
      index += 1
    }
    return code.length
  }
  let index = 0
  while (index < code.length) {
    const char = code[index]
    if (char === '/' && code[index + 1] === '/') { index = commentEnd(index, false); continue }
    if (char === '/' && code[index + 1] === '*') { index = commentEnd(index, true); continue }
    if (char === "'" || char === '"') { index = quotedEnd(index, char); continue }
    if (char === '\x60') { index = templateEnd(index); continue }
    index += 1
  }
  return { code: comments.join(''), bare: bare.join('') }
}

/** Features observable in the program text alone. */
export interface ProgramShape {
  /** Whether the first physical line carries a nonempty plan comment. */
  readonly hasFirstLinePlan: boolean
  /** Operations the plan line declares; 0 when there is no plan line. */
  readonly declaredOperations: number
  /** Static dispatch sites; a loop or map counts one, not its runtime fan-out. */
  readonly dispatchSites: number
  readonly hasBatchingStructure: boolean
  readonly hasBranching: boolean
  readonly isWaiting: boolean
  /** File work routed through the shell or raw Node IO instead of the OPS APIs. */
  readonly bypassesFileTools: boolean
  readonly chars: number
}

/**
 * Read the operations a program declared on its first line.
 * @param code - the `run_code` program text.
 * @returns the declared entries; empty when the first line carries no plan comment.
 */
export function parsePlan(code: unknown): string[] {
  if (typeof code !== 'string' || code.length === 0) return []
  // A leading BOM must not hide the first line from the anchor.
  const body = code.charCodeAt(0) === 0xfeff ? code.slice(1) : code
  const newline = body.search(/\r?\n/u)
  const firstLine = newline === -1 ? body : body.slice(0, newline)
  const match = PLAN_LINE.exec(firstLine)
  if (match === null) return []
  return match[1].split(PLAN_ENTRY_SEPARATOR).map(entry => entry.trim()).filter(entry => entry.length > 0)
}

/**
 * Read the static shape of one program.
 * @param code - the `run_code` program text, or anything that is not a string.
 * @returns the observable features; an absent program has zero of each.
 */
export function analyzeProgram(code: unknown): ProgramShape {
  if (typeof code !== 'string' || code.length === 0) {
    return { hasFirstLinePlan: false, declaredOperations: 0, dispatchSites: 0, hasBatchingStructure: false,
      hasBranching: false, isWaiting: false, bypassesFileTools: false, chars: 0 }
  }
  const readable = readProgram(code)
  // A commented-out call is not a call: dispatch sites are read from comment-free
  // text, which is also what lets a truly dispatch-free program earn no notice.
  const sites = [...readable.code.matchAll(DISPATCH)].filter(match => readable.bare.slice(match.index, match.index + 5) === 'tools')
  const plan = parsePlan(code)
  const shellForFiles = sites.some(match => SHELL_TOOL.test(match[1] ?? match[2] ?? '')
    && literalShellFileWork(readable.code, match.index + match[0].length))
  return {
    hasFirstLinePlan: plan.length > 0,
    declaredOperations: plan.length,
    dispatchSites: sites.length,
    hasBatchingStructure: BATCHED.test(code),
    hasBranching: BRANCHING.test(code),
    // Waiting on an agent or job is a dependency barrier; tool waits count only at a
    // real dispatch site and `wait: true` only in executable code, so comments and
    // strings never exempt a program.
    isWaiting: WAITING.test(readable.bare) || sites.some(match => WAITING_TOOL.test(match[1] ?? match[2] ?? '')),
    // Comments and message text are not file work; module specifiers stay readable
    // so a real import of node:fs still bypasses.
    bypassesFileTools: BYPASS.test(readable.bare) || shellForFiles,
    chars: code.length,
  }
}

/** Which of the three tracked categories one program breaks. */
export interface ProgramViolations {
  /** The first line declares no operations. */
  readonly plan: boolean
  /** File work bypassed the OPS APIs. */
  readonly bypass: boolean
  /** The program spent a round trip on one operation it could have batched. */
  readonly shape: boolean
}

/**
 * Classify one program into the three independently latched categories.
 *
 * They are kept separate on purpose: a write window or a single verdict would let
 * one category mask another, and the notice for each one names a different fix.
 * @param shape - the parsed shape of the program.
 * @returns whether each category was violated.
 */
export function violationsOf(shape: ProgramShape): ProgramViolations {
  // No dispatch site means there is no call shape to correct: a value program or a
  // comment-only program must never earn a plan, bypass or shape notice.
  if (shape.dispatchSites === 0) return { plan: false, bypass: false, shape: false }
  return {
    plan: !shape.hasFirstLinePlan,
    bypass: shape.bypassesFileTools,
    // Waiting on a job and branching are legitimate non-batched shapes, and a long
    // program is not judged from its text alone. The notice claims a single operation,
    // so it needs exactly one dispatch site: two sequential sites may be dependent, and
    // the text alone cannot prove they could have run in parallel.
    shape: shape.dispatchSites === 1 && !shape.hasBatchingStructure && !shape.hasBranching && !shape.isWaiting
      && shape.chars < THIN_CODE_CHARS,
  }
}
