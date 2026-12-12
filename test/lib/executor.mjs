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

/** Capture the same admission set used by the loop, without advancing a Session. */
export async function prepareStep(ctx, agent, signal = new AbortController().signal) {
  const modelSelection = agent?.model?.current?.() ?? { provider: 'fixture', model: 'scripted' }
  const toolSet = await ctx.get('tools').resolve({ agent, modelSelection, signal })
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
    const batch = await ctx.get('tools').execute({ agent, signal, toolSet: toolSet ?? step.toolSet,
      calls: [{ type: 'tool-call', id: callId ?? 'fixture-call', name, arguments: JSON.stringify(args) }] })
    return capturePtcReturn(batch.results[0].result, adapted?.capturesReturn === true)
  } finally { step?.dispose() }
}
