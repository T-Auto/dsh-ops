/**
 * The `ops_bash` tool definition, its rendered result shape, and the canonical
 * output contract it registers.
 *
 * The definition is authored through the host boundary's `defineTool` (no direct
 * `@deepseek-ai/*` import, at load time or later) and is registered through the
 * caller's own `ctx.tools.register`, never by rewriting the shared registry. Its
 * one host dependency, the subprocess service, is read with `ctx.get('subprocess')`:
 * reaching a host service through `ctx.get` needs no import, and it buys the
 * harness's real credential scrub and process governance instead of a
 * hand-rolled spawn.
 *
 * @module dsh-ops/shells/tool
 */

import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '../host/types.js'
import { defineTool } from '../host/tool-definition.js'
import type {
  ShellStream,
  ShellResult,
  SettledShellResult,
  ShellExecutorOptions,
  ShellExecutionSpec,
  ShellExecution,
  ShellCall,
  ExecutionOptions,
  LegacyShellDefinition,
} from './types.js'
import {
  BASH_ARGUMENTS,
  BASH_TOOL_NAME,
  DEFAULT_BASH_TIMEOUT_MS,
  DEFAULT_GRACE_MS,
  MAX_BASH_ARGS,
  MAX_BASH_STDIN_BYTES,
  MAX_BASH_TIMEOUT_MS,
} from './constants.js'
import { BashArgumentError } from './argument-error.js'
import { BASH_PARSE_CONTRACT } from './prompt.js'
import { startBashExecution } from './execution.js'

/**
 * Reject a value this tool cannot run with, naming the field.
 * @param {string} name - the argument name.
 * @param {number} value - the value to check.
 * @returns {void}
 * @throws {BashArgumentError} when the value is not a positive finite number.
 */
function assertPositiveFinite(name: string, value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new BashArgumentError(`invalid ${name}: expected a positive finite number, got ${JSON.stringify(value)}`, name)
  }
}

/**
 * Refuse arguments this tool does not declare.
 *
 * A first-party tool built with the harness's `defineTool` gets its declared
 * argument types checked before its body runs (`dsh-tools/lib/index.js`:
 * `validate(args)` → `ToolArgsError`), but the compiled parameter root is an
 * implicit open object: an undeclared key is not refused by the schema, and the
 * one-of `command`/`script_path` rule cannot be expressed as a JSON Schema
 * `required` list. Reading the known fields with `args?.name` would then drop an
 * undeclared key in silence — the call reports success while ignoring what the
 * caller asked for.
 *
 * `run_in_background` is the costly case, because the host's own `bash` and
 * `pwsh` tools really do accept it. A command that never exits (a server, a
 * watcher) then runs in the foreground and occupies the call for the whole
 * `timeoutMs`, which may be as much as {@link MAX_BASH_TIMEOUT_MS}.
 * @param {unknown} args - the model arguments.
 * @param {readonly string[]} known - the argument names the schema declares.
 * @returns {void}
 * @throws {BashArgumentError} when `args` is not an object, or carries an undeclared key.
 */
function assertKnownArguments(args: unknown, known: readonly string[]): asserts args is Record<string, unknown> | null | undefined {
  if (args === undefined || args === null) return
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new BashArgumentError(`invalid arguments: expected an object, got ${JSON.stringify(args)}`, 'arguments')
  }
  const unknown = Object.keys(args).filter(key => !known.includes(key))
  if (unknown.length === 0) return
  const names = unknown.map(key => JSON.stringify(key)).join(', ')
  // Host shell tools accept per-call escalation; say plainly that this one does not (#42).
  const escalation = unknown.some(key => key === 'sandbox_permissions' || key === 'justification')
    ? '. ops_bash has no per-call sandbox escalation; ask the user to change the session permission mode instead'
    : ''
  throw new BashArgumentError(`invalid arguments: unknown ${unknown.length === 1 ? 'key' : 'keys'} ${names}; `
    + `this tool accepts ${known.join(', ')}${escalation}`, unknown[0])
}

/**
 * Compose the model-facing text for one settled run.
 *
 * The shape matches the host's own bash tool
 * (`packages/shell/tool-bash/src/render.ts`): the body is stdout, then a marked
 * stderr section, then interruption markers, with `[exit code: N]` last so a
 * reader can anchor on it. A non-zero exit is reported rather than raised; only
 * an infrastructure failure (a spawn failure) rejects the call.
 * @param {object} value - the canonical result value.
 * @returns {string} the rendered text.
 */
export function renderBashResult(value: ShellResult) {
  const stream = (output: ShellStream) => (output.truncated
    ? `${output.text}\n[output truncated; full output: ${output.spillPath ?? '(unavailable)'}]`
    : output.text)
  const out = stream(value.stdout)
  const err = stream(value.stderr)
  let body = out
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'
  const markers = []
  if (value.cancelled === true) markers.push('[cancelled]')
  if (value.restriction) markers.push(`[${value.restriction.code}: ${value.restriction.message} ${value.restriction.nextAction}]`)
  if (value.permission) markers.push(`[${value.permission.code}: ${value.permission.message} ${value.permission.nextAction}]`)
  if (value.error !== undefined) markers.push(`[error: ${value.error}]`)
  if (value.timedOut === true) markers.push(`[timed out after ${value.timeoutMs}ms]`)
  if (value.signal !== undefined) markers.push(`[signal: ${value.signal}]`)
  if (value.exitCode !== undefined && value.exitCode !== 0) markers.push(`[exit code: ${value.exitCode}]`)
  return [body, ...markers].join('\n')
}

/**
 * The author-facing value schema of one output stream.
 *
 * DSH 0.3.0 tools are authored through `defineTool`, whose output schema is the
 * schema DSL rather than a raw JSON Schema document; the registry compiles it to
 * the enforced schema. Every `type` is a single scalar type because the runtime
 * rejects type arrays, and "nothing to report" stays an omitted key.
 */
const BASH_STREAM_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', required: true },
    truncated: { type: 'boolean', required: true },
    bytes: { type: 'integer' },
    bytesTotal: { type: 'integer' },
    lines: { type: 'integer' },
    spillPath: { type: 'string' },
  },
} as const

/** The canonical output contract of `ops_bash`, as a `defineTool` value schema. */
const BASH_OUTPUT_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['completed', 'failed'], required: true },
    exitCode: { type: 'integer' },
    signal: { type: 'string' },
    error: { type: 'string' },
    permission: { type: 'object', additionalProperties: true },
    restriction: { type: 'object', additionalProperties: true },
    sandbox: { type: 'object', additionalProperties: true },
    cancelled: { type: 'boolean' },
    diagnostics: { type: 'object', additionalProperties: true },
    timedOut: { type: 'boolean', required: true },
    timeoutMs: { type: 'number', required: true },
    stdout: { ...BASH_STREAM_SPEC, required: true },
    stderr: { ...BASH_STREAM_SPEC, required: true },
  },
} as const

/**
 * The canonical output contract of `ops_bash`, as the compiled JSON Schema the
 * host enforces on this tool.
 *
 * Exported beside the definition so a test can validate a wrapped value against
 * the very schema the registry enforces (#235): a refusal folded into a value
 * that does not satisfy it is what the host reports as "returned invalid
 * output".
 */
export const BASH_OUTPUT_SCHEMA: JsonSchemaNode = defineTool({
  name: BASH_TOOL_NAME,
  description: '',
  parameters: {},
  output: { schema: BASH_OUTPUT_SPEC, render: () => [] },
  execute: async () => ({} as never),
}).output.schema as JsonSchemaNode

/**
 * Stamp one settled result with its one-word outcome, so ops_bash shares the
 * `status` field the file tools use (#44). Only a clean zero exit is
 * `completed`; any error, restriction, signal, cancellation or timeout is `failed`.
 * @param {import('./types.js').ShellResult} value - the canonical result value, without `status`.
 * @returns {import('./types.js').SettledShellResult} the same value with `status` (re)computed.
 */
export function withBashStatus(value: ShellResult): SettledShellResult {
  const completed = value.exitCode === 0 && value.error === undefined && value.permission === undefined && value.restriction === undefined
    && value.signal == null && value.timedOut !== true && value.cancelled !== true
  return { ...value, status: completed ? 'completed' : 'failed' }
}

/**
 * The model-facing description of the bash rung.
 *
 * It states the rung's position in the ladder and the recovery step on failure,
 * so the model fixes the command instead of switching shells — the same contract
 * `lib/policy.js` renders into the prompt.
 * @returns {string} the description.
 */
export function bashToolDescription() {
  return 'Run general commands, builds, git/gh, pipelines and scripts in the local Bash environment. Use file '
    + 'tools for file operations. Each call uses a fresh non-login shell; set workdir explicitly. For Bash scripts '
    + 'longer than about 1 KB or containing heredocs, quotes, backslashes or non-ASCII text, write the script to '
    + 'a file first and pass script_path instead of embedding it in command. Use command for short commands and '
    + 'pipelines. Fix failed Bash commands here, do not mix shell syntax. ' + BASH_PARSE_CONTRACT + ' '
    + 'Verify absolute targets before delete/move. Foreground only: no run_in_background and no job id, so a '
    + 'server or watcher occupies the call until timeoutMs.'
}

/**
 * Drop optional fields filled with `null` or `undefined` placeholders before
 * `defineTool` validates the arguments.
 *
 * The command inputs and budgets have always treated `null` and an explicit
 * `undefined` like an omitted field: adapters that pad every optional key must
 * not turn a real command or script into "both inputs" or fail on a defaulted
 * budget. `defineTool` checks the declared scalar types and JSON losslessness
 * before its body runs, so it rejects both placeholders outright. Normalizing
 * them at this boundary keeps the published parameter schema strict. Every
 * other value stays verbatim for that validation and for
 * `resolveBashInvocation`'s per-argument diagnosis.
 * @param {unknown} args - the model arguments.
 * @returns {unknown} the same arguments without accepted empty placeholders.
 */
function dropOptionalEmptyPlaceholders(args: unknown): unknown {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return args
  const record = args as Record<string, unknown>
  let normalized: Record<string, unknown> | undefined
  for (const key of ['command', 'script_path', 'args', 'stdin', 'timeoutMs', 'graceMs']) {
    if (record[key] !== null && record[key] !== undefined) continue
    normalized ??= { ...record }
    delete normalized[key]
  }
  return normalized ?? args
}

/**
 * Validate and read the arguments of one `ops_bash` call.
 *
 * The definition is built through the DSH 0.3.0 `defineTool` pipeline, whose
 * generated `execute` validates model arguments against the declared schema
 * before the body runs. This checker remains the message-bearing layer for the
 * one-of `command`/`script_path` rule the schema cannot express and for the
 * platform-neutral diagnoses the tool has always returned.
 * @param {Record<string, unknown>} args - the model arguments.
 * @returns {import('./types.js').ShellExecutionSpec} the validated invocation.
 * @throws {BashArgumentError} when the arguments cannot run.
 */
export function resolveBashInvocation(args: Record<string, unknown>): ShellExecutionSpec {
  assertKnownArguments(args, BASH_ARGUMENTS)
  // This internal validator throws typed argument errors. The session host projection returns
  // them as schema-valid failures, preserving the caller's diagnosis and no-effect facts.
  if (args?.description !== undefined && typeof args.description !== 'string') throw new BashArgumentError('invalid description: expected a string', 'description')
  const rawCommand = args?.command
  const rawScriptPath = args?.script_path
  for (const [name, value] of [['command', rawCommand], ['script_path', rawScriptPath]] as const) {
    if (value != null && typeof value !== 'string') {
      throw new BashArgumentError(`invalid ${name}: expected a string`, name)
    }
  }
  // Some model/tool adapters fill optional strings with "" or null rather
  // than omitting them. Treat those as absent, not as a second executor.
  // Never ignore two real inputs: choosing one would silently discard intent.
  const command = typeof rawCommand === 'string' && rawCommand.trim() !== '' ? rawCommand : undefined
  const scriptPath = typeof rawScriptPath === 'string' && rawScriptPath.trim() !== '' ? rawScriptPath : undefined
  const hasCommand = command !== undefined
  const hasScriptPath = scriptPath !== undefined
  if (!hasCommand && !hasScriptPath) {
    if (typeof rawCommand === 'string') throw new BashArgumentError('invalid command: expected a non-empty string; omit or leave script_path empty when using command', 'command')
    if (typeof rawScriptPath === 'string') throw new BashArgumentError('invalid script_path: expected a non-empty string; omit or leave command empty when using script_path', 'script_path')
    throw new BashArgumentError('invalid bash input: provide exactly one of command or script_path', 'command')
  }
  if (hasCommand && hasScriptPath) {
    throw new BashArgumentError('invalid bash input: provide exactly one of command or script_path; for commands omit script_path or set it to "", not /dev/null', 'script_path')
  }
  const timeoutMs = args?.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS
  assertPositiveFinite('timeoutMs', timeoutMs)
  if (timeoutMs > MAX_BASH_TIMEOUT_MS) {
    throw new BashArgumentError(`invalid timeoutMs: must be no greater than ${MAX_BASH_TIMEOUT_MS}, got ${timeoutMs}`, 'timeoutMs')
  }
  const graceMs = args?.graceMs ?? DEFAULT_GRACE_MS
  assertPositiveFinite('graceMs', graceMs)
  if (args?.includeDiagnostics !== undefined && typeof args.includeDiagnostics !== 'boolean') {
    throw new BashArgumentError('invalid includeDiagnostics: expected a boolean', 'includeDiagnostics')
  }
  const includeDiagnostics = args?.includeDiagnostics === true
  const workdir = args?.workdir
  if (workdir !== undefined && typeof workdir !== 'string') {
    throw new BashArgumentError('invalid workdir: expected a string', 'workdir')
  }
  // A missing cwd and a missing executable both surface as spawn ENOENT
  // (the host runner maps win32 file-/path-not-found onto one code), so the
  // cause cannot be recovered from the error; reject it before spawning or
  // the failure is misreported as a gone bash payload. The session layer
  // resolves omitted and placeholder workdirs to the session directory, so
  // a string that reaches here is a path the caller chose.
  if (workdir !== undefined) {
    let stat
    try {
      stat = fs.statSync(workdir, { throwIfNoEntry: false })
    } catch (error) {
      throw new BashArgumentError(`invalid workdir: cannot access directory (${typeof error === 'object' && error !== null && 'code' in error ? error.code ?? 'unknown error' : 'unknown error'}): ${workdir}`, 'workdir')
    }
    if (stat?.isDirectory() !== true) {
      throw new BashArgumentError(`invalid workdir: must be an existing directory, got ${workdir}`, 'workdir')
    }
  }

  const rawArgs = args?.args
  let extraArgs: string[] | undefined
  if (rawArgs !== undefined) {
    if (!Array.isArray(rawArgs)) {
      throw new BashArgumentError('invalid args: expected an array of strings', 'args')
    }
    if (rawArgs.length > MAX_BASH_ARGS) {
      throw new BashArgumentError(`invalid args: must have at most ${MAX_BASH_ARGS} entries`, 'args')
    }
    for (let i = 0; i < rawArgs.length; i++) {
      const item = rawArgs[i]
      if (typeof item !== 'string') {
        throw new BashArgumentError(`invalid args[${i}]: expected a string`, 'args')
      }
      if (item.includes('\0')) {
        throw new BashArgumentError(`invalid args[${i}]: NUL bytes are not allowed in argv`, 'args')
      }
    }
    if (rawArgs.length > 0) extraArgs = [...rawArgs]
  }
  const rawStdin = args?.stdin
  let stdin: string | undefined
  if (rawStdin !== undefined) {
    if (typeof rawStdin !== 'string') {
      throw new BashArgumentError('invalid stdin: expected a string', 'stdin')
    }
    if (Buffer.byteLength(rawStdin, 'utf8') > MAX_BASH_STDIN_BYTES) {
      throw new BashArgumentError(`invalid stdin: exceeds ${MAX_BASH_STDIN_BYTES} byte limit`, 'stdin')
    }
    stdin = rawStdin
  }
  return { command, scriptPath, ...(extraArgs ? { args: extraArgs } : {}), ...(stdin !== undefined ? { stdin } : {}), workdir, timeoutMs, graceMs, includeDiagnostics }
}

/**
 * One `ops_bash` tool definition, bound to the resolved bash executable.
 *
 * The definition is built through the DSH 0.3.0 `defineTool` pipeline, so the
 * model-facing parameters and output schema are compiled by the host from the
 * one authored description and the host validates every call before the body
 * runs. It is registered through the caller's own `ctx.tools.register`, never
 * by rewriting the shared registry; its subprocess dependency is read with
 * `ctx.get('subprocess')`.
 * @param {import('./types.js').ShellExecutorOptions} options - the typed host executor inputs.
 * @returns {import('./types.js').LegacyShellDefinition} the host-pipeline definition with its invocation helpers.
 */
export function bashToolDefinition({ file, source, subprocess, prepareArgv, env = {}, projectResult = withBashStatus }: ShellExecutorOptions): LegacyShellDefinition {
  const start = (args: Record<string, unknown>, exec: ShellCall = {}, options: ExecutionOptions = {}): ShellExecution => {
    const spec = resolveBashInvocation(args)
    return startBashExecution({ file, source, subprocess, prepareArgv, env, projectResult }, { ...spec, onExpiry: options.onExpiry }, exec)
  }
  const base = defineTool({
    name: BASH_TOOL_NAME,
    description: bashToolDescription(),
    parameters: {
      command: {
        type: 'string',
        description: 'Bash command or pipeline; omit when using script_path.',
      },
      description: {
        type: 'string',
        description: 'Short human-readable description of the command; accepted for compatibility with the host shell tool.',
      },
      script_path: {
        type: 'string',
        description: 'Existing script path, always run by Bash regardless of extension; omit when using command, never /dev/null. PowerShell scripts need host pwsh.',
      },
      args: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional positional arguments ($1, $2, ...) passed as separate argv entries without shell interpolation.',
      },
      stdin: {
        type: 'string',
        description: 'Optional UTF-8 text passed verbatim to standard input (no newline added, no shell expansion).',
      },
      workdir: {
        type: 'string',
        description: 'Working directory relative to the session workspace (default).',
      },
      timeoutMs: {
        type: 'number',
        description: 'Timeout in milliseconds; the command is killed on expiry. '
          + `Defaults to ${DEFAULT_BASH_TIMEOUT_MS}.`,
      },
      graceMs: {
        type: 'number',
        description: 'Grace ms between termination and forced kill. '
          + `Defaults to ${DEFAULT_GRACE_MS}.`,
      },
      includeDiagnostics: {
        type: 'boolean',
        description: 'Include timing and executor diagnostics.',
      },
    },
    output: {
      schema: BASH_OUTPUT_SPEC,
      render: (_args, value) => [{ type: 'text', text: renderBashResult(value as unknown as ShellResult) }],
    },
    /**
     * Run one command through the harness subprocess service.
     *
     * The service owns credential scrubbing, output spilling, and process-range
     * termination; this body supplies only the argv, the directory, the budgets,
     * the terminal overrides, and its cancellation.
     * @param {Record<string, unknown>} args - the model arguments.
     * @param {ToolRunContext} exec - the host execution context.
     * @returns {Promise<ShellResult>} the canonical result value.
     */
    async execute(args, exec) {
      // The executor's projection stamps `status` on every settled value; the
      // static `ShellResult` type keeps it optional because it also models the
      // pre-projection stream.
      return await start(args as Record<string, unknown>, exec as ShellCall).result() as never
    },
  })
  const validatedExecute: ToolDefinition['execute'] = base.execute
  return {
    ...base,
    parameters: base.parameters as LegacyShellDefinition['parameters'],
    async execute(args: unknown, exec: Parameters<ToolDefinition['execute']>[1]) {
      try {
        return await validatedExecute(dropOptionalEmptyPlaceholders(args), exec)
      } catch (error) {
        // `defineTool` refuses a non-object body or a wrongly typed field with the
        // generic host INVALID_ARGS text before the body runs. Re-running the
        // product validator translates that refusal into the established
        // per-argument diagnosis the tool has always returned.
        if (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'ToolArgsError') {
          resolveBashInvocation(args as Record<string, unknown>)
        }
        throw error
      }
    },
    resolve: resolveBashInvocation,
    start,
  }
}
