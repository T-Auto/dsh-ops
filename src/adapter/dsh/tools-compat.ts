/**
 * Compatibility adapter for the DSH `tools` service across 0.2.2 / 0.2.3-alpha.2
 * (`definitions` / `executable` / `resolve` / `schemas` / `view` / `{ when }` /
 * `toolSet`) and 0.2.3-alpha.3 (`registered` / `registrations` / `include` /
 * `selectRoot` / `names` / `toolStep`).
 *
 * On 0.2.3-alpha.3, `tools.get()` and `tools.getAll()` read only the selected
 * root registry (so under `PtcToolRegistry`, only `run_code` appears there),
 * whereas `tools.registered()` and `tools.registrations.getAll()` resolve
 * visible tool registrations across both Native and PTC scopes. In 0.3.0
 * only the filtered root view is public.
 */
import type { ResolvedToolSet, ToolActivationContext, ToolDefinition } from './types.js'

/** Step tool-binding snapshot passed by DSH 0.2.3-alpha.3 (`ToolStep`). */
export interface ToolStepLike {
  readonly agent?: object
  readonly declarations?: readonly ToolDefinition[]
  declares?(definition: ToolDefinition): boolean
}

export type ToolStepOrSet = ResolvedToolSet | ToolStepLike

/** Execution or prompt-assembly context carrying `toolStep` (alpha.3) or `toolSet` (legacy). */
export interface ToolStepCarrier {
  readonly toolStep?: ToolStepLike
  readonly toolSet?: ResolvedToolSet
}

export interface SelectedToolRootLike {
  readonly renderSdk?: unknown
  bindings?(scope: unknown, step?: ToolStepOrSet): readonly ToolDefinition[]
  binding?(name: string, scope: unknown, step: ToolStepOrSet): ToolDefinition | undefined
  declaredBy?(step: ToolStepOrSet): boolean
}

export interface ToolInclusionRegistry {
  get(name: string, scope?: object): ToolDefinition | undefined
  getAll(scope?: object): readonly ToolDefinition[]
}

export interface ToolConditionalOptions {
  readonly when?: (activation: ToolActivationContext) => boolean | Promise<boolean>
  readonly whenSync?: (scope: object) => boolean
}

export interface ToolsServiceCompat {
  definitions?(scope?: object, toolSet?: ResolvedToolSet): readonly ToolDefinition[]
  executable?(name: string, scope?: object, toolSet?: ResolvedToolSet): ToolDefinition | undefined
  get?(name: string, scope?: object): ToolDefinition | undefined
  getAll?(scope?: object): readonly ToolDefinition[]
  readonly setHosts?: unknown
  registered?(name: string, scope?: object): ToolDefinition | undefined
  readonly registrations?: { getAll?(scope?: object): readonly ToolDefinition[] }
  selectRoot?(scope?: object): SelectedToolRootLike | undefined
  include?(registry: ToolInclusionRegistry): () => void
  names?(scope?: object): { readonly restrictable?: Set<string>; readonly known?: Set<string> } | undefined
  register(definition: ToolDefinition, options?: ToolConditionalOptions): () => void
  /** Legacy 0.2 step admission; absent on the 0.3 registry, which exposes scoped get/getAll only. */
  resolve?(request: ToolActivationContext): Promise<ResolvedToolSet>
  restrict?(restriction: { readonly deny?: readonly string[]; readonly allow?: readonly string[] }): () => void
  guard?(fn: unknown): () => void
}

/**
 * Assert the host tools service speaks a supported dialect, and
 * return it typed. A service the adapter cannot recognize has no publishable
 * surface at all: failing here names the dialects the build bridges, where
 * the old code reached `tools.definitions()` on an alpha.3 host, threw a
 * TypeError from `sourceExists`, and resurfaced from `finish()` as
 * `AggregateError('Publication lifecycle cleanup failed')` (#1084).
 * @param tools - the value `ctx.get('tools')` returned.
 * @returns the same service, narrowed to {@link ToolsServiceCompat}.
 * @throws {Error} names the supported surfaces when none is present.
 */
export function assertToolDialect(tools: unknown): ToolsServiceCompat {
  const candidate = asCompat(tools)
  if (candidate && toolDialect(candidate) !== 'unknown') return candidate
  throw new Error('The host tools service exposes neither the alpha.3 registry (registered/registrations/include), the 0.3 registry (include/getAll), nor the '
    + 'legacy definition API (definitions/executable/get); dsh-ops cannot publish tools on this host')
}

type LegacyToolsWithView = ToolsServiceCompat & {
  view?(scope?: object): { readonly restrictableNames?: Set<string> } | undefined
}

function asCompat(tools: unknown): ToolsServiceCompat | undefined {
  return tools && typeof tools === 'object' ? tools as ToolsServiceCompat : undefined
}

/** Extract `toolStep` on 0.2.3-alpha.3 or `toolSet` on legacy hosts. */
export function executionToolStep(carrier?: ToolStepCarrier | null): ToolStepOrSet | undefined {
  return carrier?.toolStep ?? carrier?.toolSet
}

/** Prefer explicit version markers over methods shared by multiple registries. */
export function toolDialect(tools: unknown): 'legacy' | 'alpha3' | 'v030' | 'unknown' {
  const candidate = asCompat(tools)
  if (typeof candidate?.definitions === 'function') return 'legacy'
  // Both runtimes expose the TypeScript-private registered() method in JS.
  // setHosts is public starting with 0.3.0-alpha.1.
  if (typeof candidate?.setHosts === 'function' && typeof candidate.getAll === 'function'
    && typeof candidate.include === 'function') return 'v030'
  if (typeof candidate?.registered === 'function') return 'alpha3'
  if (typeof candidate?.include === 'function' && typeof candidate.getAll === 'function') return 'v030'
  return typeof candidate?.get === 'function' ? 'legacy' : 'unknown'
}

export function isAlpha3Tools(tools: unknown): boolean {
  return toolDialect(tools) === 'alpha3'
}

export function usesToolSteps(tools: unknown): boolean {
  const dialect = toolDialect(tools)
  return dialect === 'alpha3' || dialect === 'v030'
}

/**
 * Resolve the DSH `tools` service from a Cordis context via `ctx.get('tools')`
 * before falling back to `ctx.tools` (needed for injected or bare test contexts).
 */
export function getTools(ctx: unknown): ToolsServiceCompat | undefined {
  if (!ctx || typeof ctx !== 'object') return undefined
  const host = ctx as { get?(name: string): unknown; tools?: unknown }
  const viaGet = typeof host.get === 'function' ? host.get('tools') : undefined
  if (viaGet !== undefined) return viaGet as ToolsServiceCompat
  try { return host.tools as ToolsServiceCompat | undefined }
  catch { return undefined }
}

/** Resolve the selected root registry without throwing when none is mounted. */
export function safeSelectRoot(tools: unknown, scope?: object): SelectedToolRootLike | undefined {
  const candidate = asCompat(tools)
  if (typeof candidate?.selectRoot !== 'function') return undefined
  try { return candidate.selectRoot(scope) }
  catch { return undefined }
}

/**
 * Synchronously test whether `scope` currently selects a PTC root registry.
 * Returns `undefined` on legacy hosts lacking `selectRoot`, `false` on Native
 * roots or when `selectRoot` throws, and `true` on PTC roots. Never reads
 * `tools.visible` or `tools.registered`, so it is safe inside `whenSync`.
 */
export function isPtcScopeSync(tools: unknown, scope?: object): boolean | undefined {
  const candidate = asCompat(tools)
  if (typeof candidate?.selectRoot !== 'function') return undefined
  const root = safeSelectRoot(candidate, scope)
  if (root === undefined || root === null) return false
  return typeof root.renderSdk === 'function' || typeof root.bindings === 'function'
}

/** The 0.3 PTC root exposes only run_code via getAll. If the existing optional
 * root probe succeeds, use its public bindings, pinned to the declaring step. */
function programBindings(tools: ToolsServiceCompat, scope?: object, step?: ToolStepOrSet) {
  const root = safeSelectRoot(tools, scope)
  if (typeof root?.bindings !== 'function') return undefined
  if (step && !root.declaredBy?.(step)) return []
  return root.bindings(scope, step)
}

/** List tool definitions visible to `scope` (optionally pinned by `stepOrSet`). */
export function toolDefinitions(tools: unknown, scope?: object, stepOrSet?: ToolStepOrSet): readonly ToolDefinition[] {
  const candidate = asCompat(tools)
  if (!candidate) return []
  if (toolDialect(candidate) === 'v030') {
    const step = stepOrSet as ToolStepLike | undefined
    if (step?.agent && scope && step.agent !== scope) return []
    return programBindings(candidate, scope, step) ?? step?.declarations ?? candidate.getAll!(scope)
  }
  if (!isAlpha3Tools(candidate)) {
    return typeof candidate.definitions === 'function' ? candidate.definitions(scope, stepOrSet as ResolvedToolSet) : []
  }
  if (stepOrSet !== undefined) {
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.bindings === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(stepOrSet)) return []
      return root.bindings(scope, stepOrSet)
    }
    const step = stepOrSet as ToolStepLike
    if (Array.isArray(step.declarations)) return step.declarations
  }
  return candidate.registrations?.getAll?.(scope) ?? candidate.getAll?.(scope) ?? []
}

/** Look up one registered/visible tool definition across Native and PTC roots. */
export function toolLookup(tools: unknown, name: string, scope?: object): ToolDefinition | undefined {
  const candidate = asCompat(tools)
  if (!candidate) return undefined
  if (isAlpha3Tools(candidate)) return candidate.registered!(name, scope)
  if (toolDialect(candidate) === 'v030') {
    const bindings = programBindings(candidate, scope)
    if (bindings) return bindings.find(def => def.name === name)
  }
  return typeof candidate.get === 'function' ? candidate.get(name, scope) : undefined
}

/** Resolve the executable tool definition for `name` in `scope` and optional step/set. */
export function toolExecutable(tools: unknown, name: string, scope?: object, stepOrSet?: ToolStepOrSet): ToolDefinition | undefined {
  const candidate = asCompat(tools)
  if (!candidate) return undefined
  if (toolDialect(candidate) === 'v030') {
    const step = stepOrSet as ToolStepLike | undefined
    if (step?.agent && scope && step.agent !== scope) return undefined
    const bindings = programBindings(candidate, scope, step)
    if (bindings) {
      const pinned = bindings.find(def => def.name === name)
      return !step || pinned === toolLookup(candidate, name, scope) ? pinned : undefined
    }
    const def = candidate.get?.(name, scope)
    if (!step || !def) return def
    return (step.declares?.(def) ?? step.declarations?.includes(def)) ? def : undefined
  }
  if (!isAlpha3Tools(candidate)) {
    return typeof candidate.executable === 'function' ? candidate.executable(name, scope, stepOrSet as ResolvedToolSet) : undefined
  }
  if (stepOrSet !== undefined) {
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.binding === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(stepOrSet)) return undefined
      return root.binding(name, scope, stepOrSet)
    }
    const def = candidate.registered!(name, scope)
    const step = stepOrSet as ToolStepLike
    return def !== undefined && step.declares?.(def) ? def : undefined
  }
  return candidate.registered!(name, scope)
}

/**
 * Register a conditionally visible tool across legacy (`register(def, { when })`)
 * and step-based hosts (`include({ get, getAll })` driven by `whenSync`).
 * `whenSync` must read only in-memory state and `isPtcScopeSync` — never
 * `tools.registered`, `tools.visible`, or `tools.getAll` — to avoid inclusion cycles.
 */
export function registerConditional(tools: unknown, def: ToolDefinition, options?: ToolConditionalOptions): () => void {
  const candidate = asCompat(tools)!
  if (usesToolSteps(candidate)) {
    if (toolDialect(candidate) === 'v030' && options?.when && !options.whenSync) {
      throw new Error('DSH 0.3 conditional registration requires whenSync')
    }
    if (typeof options?.whenSync === 'function' && typeof candidate.include === 'function') {
      const whenSync = options.whenSync
      return candidate.include({
        get: (name, scope) => name === def.name && scope !== undefined && whenSync(scope) ? def : undefined,
        getAll: scope => scope !== undefined && whenSync(scope) ? [def] : [],
      })
    }
    return candidate.register(def)
  }
  return options === undefined ? candidate.register(def) : candidate.register(def, options)
}

/**
 * Capture a synthetic `ToolStep`-compatible snapshot for `systemPrompt.assemble()`
 * probes on 0.2.3-alpha.3 so `PtcToolRegistry` renders `tools:ptc-only` and `tools:sdk`.
 */
export function buildToolStepSnapshot(tools: unknown, scope?: object): ToolStepLike | undefined {
  const candidate = asCompat(tools)
  if (!candidate || !usesToolSteps(candidate) || typeof candidate.getAll !== 'function') return undefined
  try {
    const declarations = candidate.getAll(scope)
    if (!Array.isArray(declarations)) return undefined
    const byName = new Map(declarations.map(definition => [definition.name, definition]))
    return {
      agent: scope,
      declarations,
      declares: definition => definition !== undefined && byName.get(definition.name) === definition,
    }
  } catch { return undefined }
}

/** Read inherited restrictable tool names across legacy `view()` and alpha.3 `names()`. */
export function toolRestrictableNames(tools: unknown, scope?: object): Set<string> | undefined {
  const candidate = tools as LegacyToolsWithView | null | undefined
  if (!candidate) return undefined
  if (isAlpha3Tools(candidate)) {
    try { return candidate.names?.(scope)?.restrictable }
    catch { return undefined }
  }
  try { return candidate.view?.(scope)?.restrictableNames }
  catch { return undefined }
}
