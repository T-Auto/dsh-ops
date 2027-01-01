import type { Context } from '../../adapter/dsh/types.js'
import type { ToolDefinition } from '../../adapter/dsh/types.js'
import type { FileToolName } from '../../capabilities/registry.js'
import { WORKER_TIMEOUT_MS } from '../../execution/protocol.js'
import { publicToolName } from '../../policy.js'
import { definition } from './contract.js'
import { NATIVE_FILE_TOOLS } from '../../capabilities/registry.js'
import { resultDefinition, invokeResult } from './result.js'
import { loadScopes } from '../../adapter/dsh/host.js'
import { nativeProviderReady, registerNativeProviderAtScope } from '../../publication/providers.js'
import { publicationRegistration } from '../../publication/reentry.js'
import { safeDisposeAll } from '../../teardown.js'
import { invoke, failure } from '../../execution/files.js'
import { InvocationLifetime, InvocationNotStarted } from '../../lifecycle/invocations.js'
import { withJoinedRead } from '../ptc/joined.js'
import { canonicalOutput } from '../canonical-output.js'
import { canonicalOutput as canonicalSchema } from '../ptc/canonical-schema.js'
import type { NextStepSurface } from '../ptc/next-step.js'
import { visibleNames } from '../../publication/surface.js'
import { acquireResultAdmission } from '../../publication/result-admission.js'
import { createNativeReadDedup } from './read-dedup.js'
import { executionToolStep, getTools } from '../../adapter/dsh/tools-compat.js'

type Execution = Parameters<ToolDefinition['execute']>[1]
type NativeToolName = FileToolName | 'result'
export interface NativeRuntimeConfig { workerPath?: string; required?: boolean; denyCredentialReads?: boolean; toolCallTimeoutMs?: number }
type Reporter = (message: string, level?: string) => void
export class NativeFileTools {
  readonly ctx: Context
  readonly config: NativeRuntimeConfig
  readonly report: Reporter
  file: string | undefined
  readonly calls = new InvocationLifetime()
  readonly active = this.calls.active
  readonly disposers: (() => void)[]
  private stopped: boolean
  private readonly readDedup: ReturnType<typeof createNativeReadDedup>
  private readonly resultAdmission: ReturnType<typeof acquireResultAdmission>
  /** The step-reachable surface at dispatch time: exactly what the host admitted. */
  private readonly surfaceOf = (exec: Execution): NextStepSurface => {
    const tools = this.ctx.get('tools')
    const policy = this.ctx.get('sandboxPolicy')?.resolve({ session: exec.agent?.session })
    const stepOrSet = executionToolStep(exec)
    return { callable: new Set(tools !== undefined && exec.agent !== undefined && stepOrSet !== undefined
      ? visibleNames(tools, exec.agent, stepOrSet) : []), readOnly: policy?.mode === 'read-only' }
  }
  private unregisterProvider: (() => void) | undefined
  constructor({ ctx, config, report }: { ctx: Context; config: NativeRuntimeConfig; report?: Reporter }) {
    this.ctx = ctx
    this.config = config
    this.report = report ?? (() => {})
    this.file = undefined
    this.disposers = []
    this.stopped = false
    // Provider and execution events originate at root, not the agent source scope;
    // the observer therefore asks for `global` dispatch. It subscribes on this
    // caller's context rather than the root, because dsh-tui's root-capability
    // guard refuses `root.events.on` from a plugin activation. The runtime still
    // owns (and disposes) its independent evidence observer.
    this.readDedup = createNativeReadDedup(ctx)
    this.resultAdmission = acquireResultAdmission(ctx)
  }

  async start(names: readonly NativeToolName[] = NATIVE_FILE_TOOLS as readonly NativeToolName[]): Promise<string[]> {
    this.file = this.config.workerPath
    if (!this.file) {
      if (this.config.required) throw new Error('Native file worker path is unavailable.')
      return []
    }
    const definitions = names.map(rawName => this.definition(rawName))
    // Discovery starts a worker without a resident surface. Do not emit a
    // registry change for an empty provider on every newly attached agent.
    if (definitions.length) {
      const { scopeOf } = await loadScopes()
      if (this.stopped) throw new Error('Native file component is disposed.')
      // Own the withdrawal handle before waiting for deferred registry writes.
      const scope = scopeOf(this.ctx)
      const unregister = registerNativeProviderAtScope(this.ctx, scope, definitions, tool =>
        publicationRegistration(this.ctx, () => {
          if (this.stopped) throw new Error('Native file component is disposed.')
          const tools = getTools(this.ctx)
          if (typeof tools?.register !== 'function') throw new Error('Scoped tools.register unavailable')
          return tools.register(tool)
        }, scope))
      this.unregisterProvider = unregister
      try {
        await nativeProviderReady(unregister)
        if (this.stopped) throw new Error('Native file component is disposed.')
      } catch (error) {
        if (this.unregisterProvider === unregister) {
          this.unregisterProvider = undefined
          safeDisposeAll([unregister], message => this.report(String(message), 'warn'), 'native provider')
        }
        throw error
      }
    }
    return names.map(publicToolName)
  }

  definition(rawName: NativeToolName): ToolDefinition {
    const execute = withJoinedRead(rawName, (args, exec) => this.call(rawName, args, exec), true)
    const source = this.readDedup.wrap(rawName === 'result' ? resultDefinition(execute) : definition(rawName, execute))
    const typed = rawName === 'inspect_local_file' || rawName === 'glob' || rawName === 'grep' || rawName === 'read_files'
    return canonicalOutput(rawName, typed ? { ...source, output: { ...source.output, schema: canonicalSchema(rawName) } } : source, this.surfaceOf)
  }

  async call(tool: NativeToolName, args: unknown, exec: Execution): Promise<unknown> {
    if (this.stopped) return failure('POLICY_DENIED', 'Native file component is disposed.')
    if (!this.file) return failure('EXECUTOR_UNAVAILABLE', 'Native file worker path is unavailable.')
    try {
      return await this.calls.run(exec?.signal, signal => tool === 'result'
        ? invokeResult(this.ctx, this.file!, args, exec, signal, this.config, () => this.resultAdmission.authorize({ ...exec, signal }).catch(() => undefined))
        : invoke(this.ctx, this.file!, tool, args, exec, signal, this.config), undefined,
      Math.min(this.config.toolCallTimeoutMs ?? WORKER_TIMEOUT_MS, WORKER_TIMEOUT_MS))
    } catch (error) {
      if (error instanceof InvocationNotStarted) return failure('ABORTED', error.message)
      return failure('RESULT_UNKNOWN', 'Invocation did not settle; inspect postconditions before retrying.', 'execute', 'unknown')
    }
  }

  cancel(reason: string): void {
    this.calls.cancel(reason)
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.readDedup.dispose()
    this.resultAdmission.dispose()
    safeDisposeAll([this.unregisterProvider].filter((dispose): dispose is () => void => typeof dispose === 'function'), error => this.report('dsh-ops: Native pager teardown failed: ' + error, 'warn'), 'result provider')
    this.unregisterProvider = undefined
    await this.calls.stop('Native file component unloaded')
    // Isolate each teardown: one throwing worker registration must not strand the rest.
    safeDisposeAll(this.disposers.splice(0), (error, where) => {
      this.report(`dsh-ops: ${where} teardown failed: ${error instanceof Error ? error.message : String(error)}`, 'warn')
    }, 'file runtime stop')
  }
}
