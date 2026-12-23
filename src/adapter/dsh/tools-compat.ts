/**
 * Dual-version adapter for the DSH `tools` service across 0.2.2 / 0.2.3-alpha.2
 * (`definitions` / `executable` / `resolve` / `schemas` / `view` / `{ when }` /
 * `toolSet`) and the registry dialect (`registered` / `registrations` / `include` /
 * `selectRoot` / `names` / `toolStep`, and 0.4's `getRegistration` replacement for
 * `registered`).
 *
 * On a registry host, `tools.get()` and `tools.getAll()` read only the selected
 * root registry (so under `PtcToolRegistry`, only `run_code` appears there),
 * whereas `tools.registered()` on 0.3 or `tools.getRegistration()` on 0.4 and
 * `tools.registrations.getAll()` resolve visible tool registrations across both
 * Native and PTC scopes.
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
  bindings?(scope: unknown, step: ToolStepOrSet): readonly ToolDefinition[]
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
  registered?(name: string, scope?: object): ToolDefinition | undefined
  /** DSH 0.4 registration lookup: the visible registration independent of the selected root. */
  getRegistration?(name: string, scope?: object): ToolDefinition | undefined
  readonly registrations?: {
    get?(name: string, scope?: object): ToolDefinition | undefined
    getAll?(scope?: object): readonly ToolDefinition[]
  }
  /** DSH 0.4 all-visible candidate map used when the registrations view is absent. */
  visible?(scope?: object): ReadonlyMap<string, ToolDefinition | { readonly definitions: readonly ToolDefinition[] }> | undefined
  selectBaseRoot?(scope?: object): SelectedToolRootLike | undefined
  selectRoot?(scope?: object): SelectedToolRootLike | undefined
  /** Present on the public 0.3/0.4 registry service; used to tell it from a bare root. */
  setHosts?(registry: ToolInclusionRegistry): () => void
  include?(registry: ToolInclusionRegistry): () => void
  names?(scope?: object): { readonly restrictable?: Set<string>; readonly known?: Set<string> } | undefined
  view?(scope?: object): { readonly restrictableNames?: Set<string>; readonly knownNames?: Set<string> } | undefined
  register(definition: ToolDefinition, options?: ToolConditionalOptions): () => void
  /** Legacy 0.2 step admission; absent on the 0.3 registry, which exposes scoped get/getAll only. */
  resolve?(request: ToolActivationContext): Promise<ResolvedToolSet>
  restrict?(restriction: { readonly deny?: readonly string[]; readonly allow?: readonly string[] }): () => void
  guard?(fn: unknown): () => void
}

/**
 * One scope's name view. Both sets are optional because a host may publish a
 * view that carries only one of them; a member the view does not publish stays
 * absent instead of being fabricated as an empty set.
 */
export interface ToolNameView {
  readonly restrictable?: ReadonlySet<string>
  readonly known?: ReadonlySet<string>
}

/**
 * The 0.2-style resolved set a fixture may hand a step-based host. Its `view`
 * map is the admission contract `ToolStep` replaced; reading it keeps the
 * fixture's exact-scope assertion rather than dropping the step.
 */
interface LegacyViewStep {
  view?(scope?: object): ReadonlyMap<string, ToolDefinition>
}

/** Marks the "no reader of this shape" outcome so a caller can report it as unavailable, not as a failed read. */
const MISSING_READER: unique symbol = Symbol('dsh-ops.tools.missing-reader')

/** Name the read a host lacks instead of degrading to an empty collection. */
function missingRead(api: string): Error {
  const error = new Error(`The host tools service does not expose ${api}; a caller that needs it cannot read the tool registry`)
  ;(error as Error & { [MISSING_READER]?: true })[MISSING_READER] = true
  return error
}

/**
 * Whether `error` reports a host that exposes no catalog reader, rather than a
 * reader that was present and failed while enumerating.
 * @param error - the value a catalog read threw.
 * @returns true only for {@link toolCatalog}'s missing-reader outcome.
 */
export function isMissingToolReader(error: unknown): boolean {
  return error instanceof Error && (error as Error & { [MISSING_READER]?: true })[MISSING_READER] === true
}

/**
 * The stable service behind Cordis's per-context proxy.
 *
 * `ctx.get('tools')` resolves a fresh proxy in every scope, so the registered
 * bookkeeping must key off the object Cordis wraps or a read from another
 * context would miss the record.
 */
function canonicalService(tools: unknown): object | undefined {
  if (!tools || typeof tools !== 'object') return undefined
  const original = (tools as { [key: symbol]: unknown })[Symbol.for('cordis.original')]
  return original && typeof original === 'object' ? original : tools as object
}

/** Conditional registrations our bridge made, per service: the registered-but-unadmitted state. */
const conditional = new WeakMap<object, Set<ToolDefinition>>()
const conditionalOf = (service: object): Set<ToolDefinition> => {
  let set = conditional.get(service)
  if (set === undefined) { set = new Set(); conditional.set(service, set) }
  return set
}
function noteConditional(service: object, def: ToolDefinition): void { conditionalOf(canonicalService(service) ?? service).add(def) }
function forgetConditional(service: object, def: ToolDefinition): void {
  const key = canonicalService(service)
  const set = key === undefined ? undefined : conditional.get(key)
  if (key === undefined || set === undefined) return
  set.delete(def)
  if (set.size === 0) conditional.delete(key)
}


/**
 * Read one scope's visible registration, preferring the 0.3 `registered()` reader
 * and falling back to 0.4's `getRegistration()` / `registrations.get()`.
 * Returns `undefined` when the host publishes none of those readers.
 */
function registeredLookup(candidate: ToolsServiceCompat, name: string, scope?: object): ToolDefinition | undefined {
  if (typeof candidate.registered === 'function') return candidate.registered(name, scope)
  if (typeof candidate.getRegistration === 'function') return candidate.getRegistration(name, scope)
  if (typeof candidate.registrations?.get === 'function') return candidate.registrations.get(name, scope)
  return undefined
}

/** Flatten a 0.4 candidate map (plain definitions or ambiguous candidate records). */
function visibleDefinitions(candidate: ToolsServiceCompat, scope?: object): readonly ToolDefinition[] | undefined {
  if (typeof candidate.visible !== 'function') return undefined
  const candidates = candidate.visible(scope)
  if (!candidates || typeof candidates.values !== 'function') return undefined
  const out: ToolDefinition[] = []
  for (const value of candidates.values()) {
    if (value && typeof value === 'object' && 'definitions' in value && Array.isArray(value.definitions)) {
      out.push(...value.definitions)
    } else if (value && typeof value === 'object' && 'name' in value) {
      out.push(value as ToolDefinition)
    }
  }
  return out
}

/** Read definitions from the 0.3/0.4 registration view, falling back to the root only when that view is absent. */
function registeredDefinitions(candidate: ToolsServiceCompat, scope?: object): readonly ToolDefinition[] {
  const registered = candidate.registrations?.getAll
  if (typeof registered === 'function') return registered.call(candidate.registrations, scope)
  const visible = visibleDefinitions(candidate, scope)
  if (visible !== undefined) return visible
  if (typeof candidate.getAll === 'function') return candidate.getAll(scope)
  throw missingRead('registrations.getAll() or getAll()')
}

/**
 * The registered view without a step: the host's own enumeration plus the
 * conditional definitions our bridge registered. A gated include is invisible
 * to `getAll()`, which is what keeps it out of a step; the legacy
 * `definitions()` listed exactly these registrations.
 */
function registeredDefinitionsWithConditional(candidate: ToolsServiceCompat, scope?: object): readonly ToolDefinition[] {
  const listed = registeredDefinitions(candidate, scope)
  const key = canonicalService(candidate)
  const extra = [...key === undefined ? [] : conditional.get(key) ?? []].filter(definition => !listed.includes(definition)
    // Reachability comes from the host: an include belongs to the layer that
    // registered it, so `registered()` / `getRegistration()` resolves it for
    // that scope and its descendants only. A sibling scope, or the unscoped
    // view of a scoped registration, must not see it in its enumeration.
    && registeredLookup(candidate, definition.name, scope) === definition)
  return extra.length === 0 ? listed : [...listed, ...extra]
}

/**
 * Names this plugin has masked for one scope, keyed by the host tools service.
 *
 * A registry host materializes a replacement as a scope restriction, and a captured
 * `ToolStep` is a snapshot: a step captured before the restriction landed keeps
 * declaring the official tool, so a reader that trusted the snapshot alone would
 * report a hidden tool as admitted until the next capture (#961). The mask set is
 * the controller's own decision — written where it is decided and cleared where it
 * is lifted — so the projection can follow it without a second registry query.
 */
const maskedNamesByService = new WeakMap<object, Map<object, ReadonlySet<string>>>()
const NO_NAMES: ReadonlySet<string> = new Set()

/**
 * Record (or replace) the names one scope currently masks.
 * @param tools - the host tools service.
 * @param scope - the masked scope (the Agent).
 * @param names - every name the mask hides; an empty list clears the record.
 * @returns {void}
 */
export function noteMaskedNames(tools: unknown, scope: object, names: readonly string[]): void {
  const candidate = asCompat(tools)
  const key = canonicalService(candidate)
  if (key === undefined || scope === undefined || scope === null) return
  let byScope = maskedNamesByService.get(key)
  if (byScope === undefined) {
    if (names.length === 0) return
    byScope = new Map()
    maskedNamesByService.set(key, byScope)
  }
  if (names.length === 0) byScope.delete(scope)
  else byScope.set(scope, new Set(names))
}

/**
 * The names one scope currently masks, as its own controller last decided.
 * @param tools - the host tools service.
 * @param scope - the viewing scope.
 * @returns {ReadonlySet<string>} the masked names, empty when nothing is masked.
 */
export function maskedNames(tools: unknown, scope?: object): ReadonlySet<string> {
  const candidate = asCompat(tools)
  const key = canonicalService(candidate)
  if (key === undefined || scope === undefined || scope === null) return NO_NAMES
  return maskedNamesByService.get(key)?.get(scope) ?? NO_NAMES
}

/**
 * Definitions this plugin has withdrawn from its conditional registrations,
 * keyed by the host tools service.
 *
 * A captured `ToolStep` is an admission snapshot: it keeps declaring the entries
 * the host admitted when it was captured, even after this plugin's own
 * conditional registration — an external provider, a mode row — is disposed. The
 * host publishes no reader for "what a step still declares but registration no
 * longer offers", and re-reading the live registry on every resolve is the second
 * admission read the lazy-notification contract forbids (#1103). The withdrawal
 * is the controller's own event, so it is recorded where it happens
 * ({@link registerConditional}'s disposer) and lifted where the exact definition
 * returns: a re-registration clears its own record, and
 * {@link buildToolStepSnapshot} clears every definition a freshly minted snapshot
 * declares. The record holds the withdrawn definition itself, not its name, so it
 * invalidates exactly the snapshots that declared that instance: another scope's
 * registration, or a later instance under the same name, still projects.
 */
const withdrawnByService = new WeakMap<object, WeakMap<ToolDefinition, true>>()

/** The withdrawal record of one host tools service, or undefined when nothing was withdrawn. */
function withdrawnDefinitions(tools: unknown): WeakMap<ToolDefinition, true> | undefined {
  const key = canonicalService(tools)
  return key === undefined ? undefined : withdrawnByService.get(key)
}

/**
 * Record one conditional definition as withdrawn from the host.
 * @param tools - the host tools service.
 * @param definition - the exact definition the host no longer offers.
 * @returns {void}
 */
function noteWithdrawn(tools: unknown, definition: ToolDefinition): void {
  const key = canonicalService(tools)
  if (key === undefined) return
  let withdrawn = withdrawnByService.get(key)
  if (withdrawn === undefined) {
    withdrawn = new WeakMap()
    withdrawnByService.set(key, withdrawn)
  }
  withdrawn.set(definition, true)
}

/**
 * Lift the record of one definition the host offers again, so a live admission is
 * never filtered.
 * @param tools - the host tools service.
 * @param definition - the definition a conditional registration or a fresh snapshot declares.
 * @returns {void}
 */
function clearWithdrawn(tools: unknown, definition: ToolDefinition): void {
  withdrawnDefinitions(tools)?.delete(definition)
}

/**
 * Conditional definitions this bridge registered that `scope` can reach.
 *
 * A gated include does not appear in the host's definition enumeration, yet the
 * legacy `definitions()` read listed exactly these registrations — the
 * registered half of registered/admitted/published. Reachability is answered by
 * the host itself (`registered()`), so a sibling scope never inherits another
 * scope's registration.
 * @param tools - the host tools service.
 * @param scope - the viewing agent or preset.
 * @returns the registered-but-unadmitted definitions of the dialect.
 */
export function toolConditionalDefinitions(tools: unknown, scope?: object): readonly ToolDefinition[] {
  const candidate = asCompat(tools)
  const key = canonicalService(candidate)
  if (!candidate || key === undefined) return []
  const set = conditional.get(key)
  if (set === undefined) return []
  return [...set].filter(definition => registeredLookup(candidate, definition.name, scope) === definition)
}

/**
 * Assert the host tools service speaks one of the two supported dialects, and
 * return it typed. A service the adapter cannot recognize has no publishable
 * surface at all: failing here names the two dialects the build bridges, where
 * the old code reached `tools.definitions()` on an alpha.3 host, threw a
 * TypeError from `sourceExists`, and resurfaced from `finish()` as
 * `AggregateError('Publication lifecycle cleanup failed')` (#1084).
 * @param tools - the value `ctx.get('tools')` returned.
 * @returns the same service, narrowed to {@link ToolsServiceCompat}.
 * @throws {Error} names both registry surfaces when neither is present.
 */
export function assertToolDialect(tools: unknown): ToolsServiceCompat {
  const candidate = asCompat(tools)
  if (candidate && (typeof candidate.registered === 'function' || typeof candidate.getRegistration === 'function'
    || typeof candidate.definitions === 'function' || typeof candidate.include === 'function'
    || typeof candidate.get === 'function')) return candidate
  throw new Error('The host tools service exposes neither the alpha.3 registry (registered/registrations/include) '
    + 'nor the 0.4 registry (getRegistration/registrations/include) nor the legacy definition API '
    + '(definitions/executable/get); dsh-ops cannot publish tools on this host')
}

function asCompat(tools: unknown): ToolsServiceCompat | undefined {
  return tools && typeof tools === 'object' ? tools as ToolsServiceCompat : undefined
}

/** Extract `toolStep` on 0.2.3-alpha.3 or `toolSet` on legacy hosts. */
export function executionToolStep(carrier?: ToolStepCarrier | null): ToolStepOrSet | undefined {
  return carrier?.toolStep ?? carrier?.toolSet
}

/** Detect the registry-style `ToolsService` surface (0.2.3-alpha.3 through 0.3, and 0.4). */
export function isAlpha3Tools(tools: unknown): boolean {
  const candidate = asCompat(tools)
  return typeof candidate?.definitions !== 'function'
    && (typeof candidate?.registered === 'function' || typeof candidate?.getRegistration === 'function')
}

/** Detect the DSH 0.4 registry shape, which replaces `registered()` with `getRegistration()`. */
export function is04Tools(tools: unknown): boolean {
  const candidate = asCompat(tools)
  return typeof candidate?.definitions !== 'function' && typeof candidate?.getRegistration === 'function'
    && typeof candidate?.registered !== 'function'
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
  if (typeof candidate?.selectBaseRoot === 'function') {
    try { return candidate.selectBaseRoot(scope) }
    catch { return undefined }
  }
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

/**
 * List tool definitions visible to `scope` (optionally pinned by `stepOrSet`).
 *
 * On 0.3 the registered view (`registrations.getAll`) is the equivalent of the
 * legacy `definitions()` enumeration: it crosses Native and PTC scopes, while
 * `getAll()` only lists the selected root's entries. A missing reader throws so
 * a caller can never mistake an absent API for "this scope publishes nothing".
 * @param tools - the host tools service.
 * @param scope - the viewing agent or preset.
 * @param stepOrSet - a captured ToolStep (0.3) or ResolvedToolSet (0.2).
 * @returns the visible (or step-admitted) definitions.
 * @throws {Error} when the host exposes no definition reader for its dialect.
 */
export function toolDefinitions(tools: unknown, scope?: object, stepOrSet?: ToolStepOrSet): readonly ToolDefinition[] {
  const candidate = asCompat(tools)
  if (!candidate) throw missingRead('definitions() or registrations.getAll()')
  if (!isAlpha3Tools(candidate)) {
    if (typeof candidate.definitions === 'function') return candidate.definitions(scope, stepOrSet as ResolvedToolSet)
    throw missingRead('definitions()')
  }
  if (stepOrSet !== undefined) {
    const step = stepOrSet as ToolStepLike
    // A 0.2 resolved set admitted one exact scope; a 0.3 ToolStep names its agent.
    if (step.agent !== undefined && step.agent !== scope) return []
    // A legacy resolved set carries no `declares`; a registry step that also offers a
    // legacy-shaped `view()` projection is still read through its root bindings, so
    // the projection can never replace the admission the host actually declared.
    const legacyView = (stepOrSet as LegacyViewStep).view
    if (typeof legacyView === 'function' && typeof step.declares !== 'function') return [...legacyView.call(stepOrSet, scope).values()]
    /** Drop what this plugin's controller decided to hide or withdraw for this scope. */
    const project = (definitions: readonly ToolDefinition[]): readonly ToolDefinition[] => {
      const hidden = maskedNames(candidate, scope)
      const withdrawn = withdrawnDefinitions(candidate)
      if (hidden.size === 0 && withdrawn === undefined) return definitions
      return definitions.filter(definition => !hidden.has(definition.name) && withdrawn?.has(definition) !== true)
    }
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.bindings === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(stepOrSet)) return []
      // A PTC root binds the scope's registrations for its programs, so its binding
      // list carries the inherited native officials too: the mask this plugin
      // recorded must project through it exactly as it does through declarations.
      return project(root.bindings(scope, stepOrSet))
    }
    if (Array.isArray(step.declarations)) {
      // A ToolStep is the host's own admission snapshot: the host renders a step's
      // declared entries verbatim (`systemPrompt.tools()` reads `declarations`), so a
      // caller holding the step reads the exact same admission. Re-reading the live
      // registry here to "confirm" each entry cost one extra registry query per
      // resolve — on a host with a gated inclusion that is a second admission
      // notification, which the discovery guidance assembly must not produce (#1103
      // lazy-notification contract). The two things the snapshot cannot see are a mask
      // this plugin materialized *after* the capture and a conditional registration it
      // disposed after the capture; both are decisions recorded locally by their
      // controller (see {@link noteMaskedNames} and {@link withdrawnByService}), so
      // the projection follows them without asking the host again.
      return project(step.declarations)
    }
  }
  return registeredDefinitionsWithConditional(candidate, scope)
}

/** The names {@link toolDefinitions} reports, in registry order. */
export function toolNames(tools: unknown, scope?: object, stepOrSet?: ToolStepOrSet): string[] {
  return toolDefinitions(tools, scope, stepOrSet).map(definition => definition.name)
}

/** Look up one registered/visible tool definition across Native and PTC roots. */
export function toolLookup(tools: unknown, name: string, scope?: object): ToolDefinition | undefined {
  const candidate = asCompat(tools)
  if (!candidate) throw missingRead('get() or registered()')
  if (isAlpha3Tools(candidate)) {
    if (typeof candidate.registered !== 'function' && typeof candidate.getRegistration !== 'function') {
      throw missingRead('registered() or getRegistration()')
    }
    return registeredLookup(candidate, name, scope)
  }
  // A legacy service without `get()` cannot answer a lookup; say which reader is
  // missing rather than reporting "no such tool".
  if (typeof candidate.get !== 'function') throw missingRead('get()')
  return candidate.get(name, scope)
}

/** Resolve the executable tool definition for `name` in `scope` and optional step/set. */
export function toolExecutable(tools: unknown, name: string, scope?: object, stepOrSet?: ToolStepOrSet): ToolDefinition | undefined {
  const candidate = asCompat(tools)
  if (!candidate) throw missingRead('executable() or registered()')
  if (!isAlpha3Tools(candidate)) {
    // Callability reads a different legacy member than registration; a host
    // without it must not look like "this scope may not call anything".
    if (typeof candidate.executable !== 'function') throw missingRead('executable()')
    return candidate.executable(name, scope, stepOrSet as ResolvedToolSet)
  }
  if (stepOrSet !== undefined) {
    const step = stepOrSet as ToolStepLike
    if (step.agent !== undefined && step.agent !== scope) return undefined
    const legacyView = (stepOrSet as LegacyViewStep).view
    if (typeof legacyView === 'function' && typeof step.declares !== 'function') return legacyView.call(stepOrSet, scope).get(name)
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.binding === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(stepOrSet)) return undefined
      return root.binding(name, scope, stepOrSet)
    }
    if (typeof candidate.registered !== 'function' && typeof candidate.getRegistration !== 'function') {
      throw missingRead('registered() or getRegistration()')
    }
    const def = registeredLookup(candidate, name, scope)
    return def !== undefined && step.declares?.(def) ? def : undefined
  }
  if (typeof candidate.registered !== 'function' && typeof candidate.getRegistration !== 'function') {
    throw missingRead('registered() or getRegistration()')
  }
  // Without a step, callability is an admission question, not the registered
  // identity. The 0.3 registry consults a gated include twice: `get()` always
  // (the registered view {@link toolLookup} reports, which keeps the third state
  // readable) and `getAll(scope)` only while the condition holds — exactly the
  // entries a model step declares, and what the host itself reads when it names
  // the callable entries of a step-less execution. A caller that asks "may this
  // scope call the tool now" must read that scoped list; the registered answer
  // alone would report an unadmitted conditional as callable.
  const registered = registeredLookup(candidate, name, scope)
  if (registered === undefined) return undefined
  if (typeof candidate.getAll !== 'function') throw missingRead('getAll()')
  const admitted = candidate.getAll(scope)
  if (!Array.isArray(admitted)) return undefined
  return admitted.some(definition => definition.name === name) ? registered : undefined
}

/**
 * Enumerate the tools a settings catalog may describe.
 *
 * The 0.3 public service (`setHosts`) is read through its root `getAll()` view:
 * the wizard enumerates the deployment's public tool set, and the service is
 * deliberately not asked for its private registrations. Older shapes keep the
 * legacy `definitions()` enumeration.
 * @param tools - the host tools service.
 * @returns the catalog-visible definitions.
 * @throws {Error} when the host exposes no enumerable reader.
 */
export function toolCatalog(tools: unknown): readonly ToolDefinition[] {
  const candidate = asCompat(tools)
  if (!candidate) throw missingRead('definitions() or getAll()')
  if (!isAlpha3Tools(candidate)) {
    if (typeof candidate.definitions === 'function') return candidate.definitions()
    // The accepted catalog reader also served a host that exposes only getAll(),
    // before the alpha.3 registration view was required to identify the dialect.
    // Keep that fallback: such a host can enumerate its root view, and reporting
    // it as unreadable would hide a catalogue the operator can still receive.
    if (typeof candidate.getAll === 'function') return candidate.getAll()
    throw missingRead('definitions() or getAll()')
  }
  if (typeof candidate.setHosts === 'function' && typeof candidate.getAll === 'function') return candidate.getAll()
  return registeredDefinitions(candidate)
}

/**
 * Register a conditionally visible tool across legacy (`register(def, { when })`)
 * and 0.2.3-alpha.3 (`include({ get, getAll })` driven by `whenSync`).
 * `whenSync` must read only in-memory state and `isPtcScopeSync` — never
 * `tools.registered`, `tools.visible`, or `tools.getAll` — to avoid inclusion cycles.
 */
export function registerConditional(tools: unknown, def: ToolDefinition, options?: ToolConditionalOptions): () => void {
  const candidate = asCompat(tools)!
  if (isAlpha3Tools(candidate)) {
    if (typeof options?.whenSync === 'function' && typeof candidate.include === 'function') {
      const whenSync = options.whenSync
      // The alpha.3 registry uses get(name, scope) as an admission lookup, so gate
      // it by scope. The later public registry adds setHosts and keeps registration
      // identity visible through get() while getAll(scope) separately gates admission.
      // Keep this distinction here; the shared alpha.3-shaped methods are otherwise
      // present in both versions.
      const keepRegistered = typeof candidate.setHosts === 'function'
      const service = candidate as object
      noteConditional(service, def)
      // Registering the instance again revokes the withdrawal record a previous
      // dispose left behind: the host offers exactly this definition once more, so
      // a projection holding it must show it (the registrar re-publishes one
      // definition after withdrawing it for a `tools/change`).
      clearWithdrawn(service, def)
      const undo = candidate.include({
        get: (name, scope) => name === def.name && (keepRegistered || scope === undefined || whenSync(scope)) ? def : undefined,
        // `scope === undefined` is the unscoped query: the registry asks it while
        // deriving the restrictable name set, where a conditional registration
        // must be nameable (the 0.2 view listed it too). A concrete scope is an
        // admission query and stays gated.
        getAll: scope => scope === undefined || whenSync(scope) ? [def] : [],
      })
      return () => {
        undo()
        forgetConditional(service, def)
        // The snapshot a captured step holds can outlive this registration: record
        // the exact withdrawn instance so the step projection stops declaring it,
        // without asking the host for a second admission read.
        noteWithdrawn(service, def)
      }
    }
    // No synchronous equivalent exists: register unconditionally and keep the
    // async condition out of the host, as the older bridge did.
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
  if (!candidate || !isAlpha3Tools(candidate) || typeof candidate.getAll !== 'function') return undefined
  try {
    const declarations = candidate.getAll(scope)
    if (!Array.isArray(declarations)) return undefined
    // A freshly minted snapshot is captured from the live registry: everything it
    // declares is offered again, so a withdrawal recorded for those exact instances
    // is stale. Clearing here keeps the minted admission from being filtered by a
    // record that only the snapshots captured before it still need.
    const withdrawn = withdrawnDefinitions(candidate)
    if (withdrawn !== undefined) for (const definition of declarations) withdrawn.delete(definition)
    const byName = new Map(declarations.map(definition => [definition.name, definition]))
    return {
      agent: scope,
      declarations,
      declares: definition => definition !== undefined && byName.get(definition.name) === definition,
    }
  } catch { return undefined }
}

/**
 * Read one scope's inherited name view across legacy `view()` and 0.3 `names()`.
 * `undefined` means the host publishes neither reader; it is deliberately not
 * converted into an empty set, which a restriction could mistake for "nothing
 * is restrictable".
 * @param tools - the host tools service.
 * @param scope - the viewing agent or preset.
 * @returns the restrictable (and, when available, known) names, or undefined.
 */
export function toolNameView(tools: unknown, scope?: object): ToolNameView | undefined {
  const candidate = asCompat(tools)
  if (!candidate) return undefined
  const view = candidate.view?.(scope)
  if (view !== undefined) {
    const restrictable = view.restrictableNames
    const known = view.knownNames
    if (restrictable === undefined && known === undefined) return undefined
    return {
      ...restrictable === undefined ? {} : { restrictable },
      ...known === undefined ? {} : { known },
    }
  }
  const names = candidate.names?.(scope)
  if (names === undefined) return undefined
  const restrictable = names.restrictable
  const known = names.known
  if (restrictable === undefined && known === undefined) return undefined
  return {
    ...restrictable === undefined ? {} : { restrictable },
    ...known === undefined ? {} : { known },
  }
}

/** Read inherited restrictable tool names across legacy `view()` and alpha.3 `names()`. */
export function toolRestrictableNames(tools: unknown, scope?: object): ReadonlySet<string> | undefined {
  try { return toolNameView(tools, scope)?.restrictable }
  catch { return undefined }
}
