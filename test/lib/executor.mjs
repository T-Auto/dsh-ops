/** Real DSH tool executor/registry and model-step preparation helpers. */
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import { nativeTools, ptcTools } from './executor-packages.mjs'
import { adaptPtcCode, capturePtcReturn } from './ptc-compat.mjs'

/**
 * Select the host's tool executor in the caller's scope.
 *
 * DSH 0.3 replaced the `ToolExecutor` classes with tool registries selected
 * through `tools.setRoot()`: `NativeToolRegistry` takes no constructor
 * arguments and `PtcToolRegistry` takes the owning context plus the program
 * entry it publishes, then mounts itself. Hosts before that split export
 * `NativeToolExecutor`/`PtcExecutor`, which take the context and are selected
 * through `tools.setExecutor()`.
 * @param {object} ctx - scope that owns the selection.
 * @param {'native'|'ptc'} mode - projection to select.
 * @returns {() => void} disposer that lifts the selection.
 */
export function selectExecutor(ctx, mode) {
  if (mode !== 'native' && mode !== 'ptc') throw new Error(`Unknown executor mode: ${mode}`)
  if (typeof ctx.tools.setRoot === 'function' && typeof nativeTools.NativeToolRegistry === 'function') {
    if (mode === 'native') return ctx.tools.setRoot(new nativeTools.NativeToolRegistry())
    return new ptcTools.PtcToolRegistry(ctx, { name: RUN_CODE_NAME, host: 'bound' }).mountRoot()
  }
  const Executor = mode === 'native' ? nativeTools.NativeToolExecutor : ptcTools.PtcExecutor
  return ctx.tools.setExecutor(new Executor(ctx))
}

/** The model selection a fixture step reports when its agent carries none. */
const modelSelectionOf = agent => agent?.model?.current?.() ?? { provider: 'fixture', model: 'scripted' }

/** Whether this host admits calls through a resolved tool set rather than a captured step. */
const legacyAdmission = tools => typeof tools?.resolve === 'function'

/**
 * Capture the entries one model step declares, through the reader this host
 * actually publishes.
 *
 * A 0.2 host resolves an asynchronously built `ResolvedToolSet`, which owns a
 * disposer. The 0.3 registry removed `resolve()`: a step is the synchronous
 * `ToolStep.capture()` snapshot of the root entries the agent selects, and it
 * holds no resources to release. Callers receive one captured admission either
 * way; {@link prepareStep} keeps naming it `toolSet` so every existing caller
 * threads the same value through a batch.
 * @param {object} ctx - the host context.
 * @param {object} agent - the agent whose model step is being prepared.
 * @param {AbortSignal} [signal] - the caller's cancellation signal (legacy `resolve()` only).
 * @param {object} [modelSelection] - the step's model selection; defaulted from the agent.
 * @returns {Promise<object>} the captured admission: `ResolvedToolSet` on 0.2, `ToolStep` on 0.3.
 */
export async function captureStep(ctx, agent, signal = new AbortController().signal, modelSelection = modelSelectionOf(agent)) {
  const tools = ctx.get('tools')
  if (legacyAdmission(tools)) return tools.resolve({ agent, modelSelection, signal })
  const { ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline')
  return ToolStep.capture(tools, agent)
}

/**
 * The carrier field this host names one captured admission with: `toolSet`
 * before 0.3, `toolStep` on the registry. Passing the right key is what makes
 * `execute()` and `systemPrompt.assemble()` admit the exact same step.
 * @param {object} tools - the host tools service.
 * @param {object} captured - the value returned by {@link captureStep}.
 * @returns {{toolSet?: object, toolStep?: object}} an object with the single carrier field this host reads.
 */
export function admissionCarrier(tools, captured) {
  return legacyAdmission(tools) ? { toolSet: captured } : { toolStep: captured }
}

/** Capture the same admission set used by the loop, without advancing a Session. */
export async function prepareStep(ctx, agent, signal = new AbortController().signal) {
  const modelSelection = modelSelectionOf(agent)
  const tools = ctx.get('tools')
  const toolSet = await captureStep(ctx, agent, signal, modelSelection)
  if (!legacyAdmission(tools)) {
    // A captured step owns no disposer; the returned handle keeps the legacy
    // shape so callers can release it unconditionally.
    const assembly = await ctx.get('systemPrompt').assemble({ scope: agent, modelSelection, signal, toolStep: toolSet })
    return { toolSet, assembly, dispose() {} }
  }
  try {
    const assembly = await ctx.get('systemPrompt').assemble({ scope: agent, modelSelection, signal, toolSet })
    return { toolSet, assembly, dispose: () => toolSet.dispose() }
  } catch (error) { toolSet.dispose(); throw error }
}

/** Execute one model call as a real batch, preserving an explicitly captured step set. */
export async function executeCall(ctx, request) {
  const { name, callId, arguments: originalArgs, agent, signal = new AbortController().signal, toolSet } = request
  const adapted = name === 'run_code' && typeof originalArgs?.code === 'string' ? adaptPtcCode(originalArgs.code) : undefined
  const args = adapted?.capturesReturn ? { ...originalArgs, code: adapted.code } : originalArgs
  const step = toolSet ? undefined : await prepareStep(ctx, agent, signal)
  try {
    const tools = ctx.get('tools')
    const batch = await tools.execute({ agent, signal, ...admissionCarrier(tools, toolSet ?? step.toolSet),
      calls: [{ type: 'tool-call', id: callId ?? 'fixture-call', name, arguments: JSON.stringify(args) }] })
    return capturePtcReturn(batch.results[0].result, adapted?.capturesReturn === true)
  } finally { step?.dispose() }
}
