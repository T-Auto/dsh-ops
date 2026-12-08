/** Real DSH 0.2.2 executor and model-step preparation helpers. */
import * as native from '@deepseek-ai/dsh-tool-executor-native'
import * as ptc from '@deepseek-ai/dsh-tool-executor-ptc'
import { adaptPtcCode, capturePtcReturn } from './ptc-compat.mjs'

/** Register a host executor in the caller's scope; its returned effect is disposable. */
export function selectExecutor(ctx, mode) {
  if (mode !== 'native' && mode !== 'ptc') throw new Error(`Unknown executor mode: ${mode}`)
  const Executor = mode === 'native' ? native.NativeToolExecutor : ptc.PtcExecutor
  return ctx.tools.setExecutor(new Executor(ctx))
}

/** Capture the same admission set used by the loop, without advancing a Session. */
export async function prepareStep(ctx, agent, signal = new AbortController().signal) {
  const modelSelection = agent?.model?.current?.() ?? { provider: 'fixture', model: 'scripted' }
  console.error('DBG step resolve-before')
  const toolSet = await ctx.get('tools').resolve({ agent, modelSelection, signal })
  console.error('DBG step resolve-after tools=' + (() => { try { return ctx.get('tools').definitions(agent, toolSet).map(d => d.name).sort().join(',') } catch (error) { return 'ERR:' + String(error) } })() + ' raw=' + (() => { try { return ctx.get('tools').definitions(agent).map(d => d.name).sort().join(',') } catch (error) { return 'ERR:' + String(error) } })())
  try {
    console.error('DBG step assemble-before')
    const assembly = await ctx.get('systemPrompt').assemble({ scope: agent, modelSelection, signal, toolSet })
    console.error('DBG step assemble-after')
    return { toolSet, assembly, dispose: () => toolSet.dispose() }
  } catch (error) { toolSet.dispose(); throw error }
}

/** Execute one model call as a real batch, preserving an explicitly captured step set. */
export async function executeCall(ctx, request) {
  const { name, callId, arguments: originalArgs, agent, signal = new AbortController().signal, toolSet } = request
  const adapted = name === 'run_code' && typeof originalArgs?.code === 'string' ? adaptPtcCode(originalArgs.code) : undefined
  const args = adapted?.capturesReturn ? { ...originalArgs, code: adapted.code } : originalArgs
  console.error('DBG call ' + name + ' prepare-before')
  const step = toolSet ? undefined : await prepareStep(ctx, agent, signal)
  console.error('DBG call ' + name + ' prepare-after')
  try {
    console.error('DBG call ' + name + ' execute-before')
    const batch = await ctx.get('tools').execute({ agent, signal, toolSet: toolSet ?? step.toolSet,
      calls: [{ type: 'tool-call', id: callId ?? 'fixture-call', name, arguments: JSON.stringify(args) }] })
    console.error('DBG call ' + name + ' execute-after result=' + JSON.stringify(batch.results[0].result).slice(0, 400))
    return capturePtcReturn(batch.results[0].result, adapted?.capturesReturn === true)
  } finally { step?.dispose() }
}
