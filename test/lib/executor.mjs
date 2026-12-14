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
  const captured = ToolStep.capture(tools, agent)
  // The legacy resolved set answers `view(scope)` with the entries that scope
  // admits, and a step only ever admits its own exact scope. A registry step is
  // bound to one agent already, so the same projection is derived here: suites
  // that assert exact-scope admission keep their wording on both dialects
  // instead of branching on which field the host reads.
  Object.defineProperty(captured, 'view', {
    value: scope => new Map(scope === agent ? captured.declarations.map(definition => [definition.name, definition]) : []),
    enumerable: false,
  })
  return captured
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

/**
 * Whether this host publishes an admission a fixture can capture at all.
 *
 * Both dialects publish one — `resolve()` before 0.3, the registry's `getAll()`
 * after it. A drift fixture that provides an incomplete tools service publishes
 * neither, and that absence must stay observable instead of turning into a
 * `TypeError` from the capture itself.
 * @param {object} tools - the host tools service.
 * @returns {boolean} whether {@link captureToolSet} can capture here.
 */
export function hasAdmission(tools) {
  return legacyAdmission(tools) || typeof tools?.getAll === 'function'
}

/**
 * Capture one step's admission without assembling a prompt.
 *
 * This is the dispatch half of {@link prepareStep}: a scope blocked by its own
 * readiness verdict refuses to assemble by design, so a fixture that must
 * observe the dispatch guard needs the admission on its own. The result carries
 * exactly one dialect carrier field plus a matching disposer, and is undefined —
 * never an empty admission — when the host publishes no admission at all.
 * @param {object} ctx - the host context.
 * @param {object} agent - the agent whose model step is being prepared.
 * @param {AbortSignal} [signal] - the caller's cancellation signal (legacy `resolve()` only).
 * @returns {Promise<{toolSet?: object, toolStep?: object, dispose: () => void}|undefined>} the captured admission.
 */
export async function captureToolSet(ctx, agent, signal = new AbortController().signal) {
  const tools = ctx.get('tools')
  if (!hasAdmission(tools)) return undefined
  const captured = await captureStep(ctx, agent, signal)
  return { ...admissionCarrier(tools, captured), dispose: legacyAdmission(tools) ? () => captured.dispose() : () => {} }
}

/**
 * Assemble one model step's prompt from a captured admission.
 *
 * The registry renders its PTC sections from the step a caller declared, so a
 * fixture that wants the loop's exact presentation must pass the step it
 * captured rather than let the assembly re-resolve one. Without an admission
 * (a drift fixture) this assembles the scope's registrations, which is what those
 * fixtures assert about.
 * @param {object} ctx - the host context.
 * @param {object} agent - the agent whose prompt is assembled.
 * @param {{toolSet?: object, toolStep?: object}} [admission] - the value returned by {@link captureToolSet}.
 * @returns {Promise<object>} the assembled prompt presentation.
 */
export async function assembleStep(ctx, agent, admission) {
  const { dispose: _dispose, ...carrier } = admission ?? {}
  return ctx.get('systemPrompt').assemble({ scope: agent, ...carrier })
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
