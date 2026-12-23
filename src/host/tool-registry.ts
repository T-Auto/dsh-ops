/**
 * DSH 0.3.0 tool-registry boundary.
 *
 * The plugin targets one host line. This module reads the installed 0.3.0
 * `ToolsService` and its root registries directly: it keeps no 0.2 readers,
 * no capability detection, and no message-text fallbacks. The host service
 * keeps per-scope registrations behind its scoped view; this boundary exposes
 * the same synchronous helpers every OPS product module consumes.
 *
 * @module dsh-ops/host/tool-registry
 */
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import type { Context, PtcToolRegistryOptions, ToolActivationContext, ToolDefinition, ToolRegistry, ToolsService } from './types.js'

/** The members of the DSH 0.3.0 tools service this boundary reads. */
type HostTools = Omit<ToolsService, 'register' | 'setHosts'> & {
  register(definition: ToolDefinition, options?: ToolConditionalOptions): () => void
  /** DSH 0.3.0 host registry selection; callers stage their own registry shape. */
  setHosts(registry: unknown): () => void
  registered?(name: string, scope?: object): ToolDefinition | undefined
  readonly registrations?: { getAll?(scope?: object): readonly ToolDefinition[] }
  names?(scope?: object): ToolNameView | undefined
  selectRoot?(scope?: object): SelectedToolRootLike | undefined
  /** Whole-catalog readers used by host implementations that predate the selected root. */
  definitions?(scope?: object, stepOrSet?: unknown): readonly ToolDefinition[]
  executable?(name: string, scope?: object, stepOrSet?: unknown): ToolDefinition | undefined
}

interface SelectedToolRootLike {
  readonly renderSdk?: unknown
  bindings?(scope: unknown, step: ToolStepLike): readonly ToolDefinition[]
  binding?(name: string, scope: unknown, step: ToolStepLike): ToolDefinition | undefined
  declaredBy?(step: ToolStepLike): boolean
}

/** One scope's name view as the host publishes it. */
export interface ToolNameView {
  readonly restrictable?: ReadonlySet<string>
  readonly known?: ReadonlySet<string>
}

/** Snapshot of the entries one model step declared. */
export interface ToolStepLike {
  readonly agent?: object
  readonly declarations?: readonly ToolDefinition[]
  declares?(definition: ToolDefinition): boolean
  /** Exact-scope admission projection carried by execution fixtures. */
  view?(scope?: object): ReadonlyMap<string, ToolDefinition>
}

export type ToolStepOrSet = ToolStepLike

/** Execution or prompt-assembly context carrying a model step. */
export interface ToolStepCarrier {
  readonly toolStep?: ToolStepLike
  readonly toolSet?: ToolStepLike
}

export interface ToolConditionalOptions {
  readonly whenSync?: (scope: object) => boolean
  /** Async admission for a direct registration; the 0.3.0 registry itself has no conditional registration. */
  readonly when?: (activation: ToolActivationContext) => boolean | Promise<boolean>
}

export interface ToolInclusionRegistry {
  get(name: string, scope?: object): ToolDefinition | undefined
  getAll(scope?: object): readonly ToolDefinition[]
}

export interface NativeRootOptions { readonly allow?: readonly string[] }

/** Mount a native root in the calling scope through the host's root-selection API. */
export function mountNativeRoot(ctx: Context, options: NativeRootOptions = {}): () => void {
  const root = new NativeToolRegistry()
  if (options.allow === undefined) return ctx.tools.setRoot(root)
  const allowed = new Set(options.allow)
  return ctx.tools.setRoot({
    register: root.register.bind(root),
    include: root.include.bind(root),
    get: (name, scope) => allowed.has(name) ? root.get(name, scope) : undefined,
    getAll: scope => root.getAll(scope).filter(tool => allowed.has(tool.name)),
  } as ToolRegistry)
}

/** Mount the PTC root in the calling scope. */
export function mountPtcRoot(ctx: Context, options: PtcToolRegistryOptions): () => void {
  return new PtcToolRegistry(ctx, options).mountRoot()
}

/** Include another registry's entries in the calling scope. */
export function includeRegistry(ctx: Context, registry: ToolInclusionRegistry): () => void {
  return ctx.tools.include(registry)
}

/** The tools service of one context, or undefined when the context carries none. */
export function getTools(ctx: unknown): HostTools | undefined {
  if (!ctx || typeof ctx !== 'object' || typeof (ctx as { get?: unknown }).get !== 'function') return undefined
  return (ctx as { get(name: 'tools'): HostTools | undefined }).get('tools')
}

function asTools(tools: unknown): HostTools | undefined {
  return tools && typeof tools === 'object' ? tools as HostTools : undefined
}

function requireTools(tools: unknown): HostTools {
  const candidate = asTools(tools)
  if (candidate === undefined) throw new Error('DSH 0.3.0 tools service is unavailable')
  return candidate
}

/** Read the model step one execution or assembly context carries. */
export function executionToolStep(carrier?: ToolStepCarrier | null): ToolStepLike | undefined {
  return carrier?.toolStep ?? carrier?.toolSet
}

/** Error raised when a caller needs a tools-service reader the host does not publish. */
export class MissingToolReaderError extends Error {}

function missingRead(api: string): MissingToolReaderError {
  return new MissingToolReaderError(`The DSH 0.3.0 tools service does not expose ${api}`)
}

/** Whether `error` reports a missing host reader rather than a failed read. */
export function isMissingToolReader(error: unknown): boolean {
  return error instanceof MissingToolReaderError
}

/**
 * The stable service behind Cordis's per-context proxy.
 *
 * `ctx.get('tools')` resolves a fresh proxy in every scope, so per-service
 * bookkeeping must key off the object Cordis wraps.
 */
function canonicalService(tools: unknown): object | undefined {
  if (!tools || typeof tools !== 'object') return undefined
  const original = (tools as { [key: symbol]: unknown })[Symbol.for('cordis.original')]
  return original && typeof original === 'object' ? original : tools as object
}

/** Conditional registrations our boundary made: the registered-but-unadmitted state. */
const conditional = new WeakMap<object, Set<ToolDefinition>>()
function noteConditional(service: object, definition: ToolDefinition): void { conditionalOf(service).add(definition) }
function conditionalOf(service: object): Set<ToolDefinition> {
  const key = canonicalService(service) ?? service
  let set = conditional.get(key)
  if (set === undefined) { set = new Set(); conditional.set(key, set) }
  return set
}
function forgetConditional(service: object, definition: ToolDefinition): void {
  const key = canonicalService(service)
  const set = key === undefined ? undefined : conditional.get(key)
  if (set === undefined) return
  set.delete(definition)
  if (set.size === 0 && key !== undefined) conditional.delete(key)
}

/** Definitions this boundary withdrew from its conditional registrations. */
const withdrawnByService = new WeakMap<object, WeakMap<ToolDefinition, true>>()

function withdrawnDefinitions(tools: unknown): WeakMap<ToolDefinition, true> | undefined {
  const key = canonicalService(tools)
  return key === undefined ? undefined : withdrawnByService.get(key)
}

function noteWithdrawn(tools: unknown, definition: ToolDefinition): void {
  const key = canonicalService(tools)
  if (key === undefined) return
  let withdrawn = withdrawnByService.get(key)
  if (withdrawn === undefined) { withdrawn = new WeakMap(); withdrawnByService.set(key, withdrawn) }
  withdrawn.set(definition, true)
}

function clearWithdrawn(tools: unknown, definition: ToolDefinition): void {
  withdrawnDefinitions(tools)?.delete(definition)
}

/** Names this plugin has masked for one scope, keyed by the host tools service. */
const maskedNamesByService = new WeakMap<object, Map<object, ReadonlySet<string>>>()
const NO_NAMES: ReadonlySet<string> = new Set()

/**
 * Record (or replace) the names one scope currently masks.
 * @param tools - the host tools service.
 * @param scope - the masked scope.
 * @param names - every name the mask hides; an empty list clears the record.
 */
export function noteMaskedNames(tools: unknown, scope: object, names: readonly string[]): void {
  const candidate = asTools(tools)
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

/** The names one scope currently masks, as its controller last decided. */
export function maskedNames(tools: unknown, scope?: object): ReadonlySet<string> {
  const key = canonicalService(asTools(tools))
  if (key === undefined || scope === undefined || scope === null) return NO_NAMES
  return maskedNamesByService.get(key)?.get(scope) ?? NO_NAMES
}

/** Read the registered view across the Native and PTC roots. */
function registeredDefinitions(candidate: HostTools, scope?: object): readonly ToolDefinition[] {
  const registered = candidate.registrations?.getAll
  if (typeof registered === 'function') return registered.call(candidate.registrations, scope)
  // A host that exposes its root entries without the separate registration view
  // still offers one complete definition list for this scope.
  if (typeof candidate.getAll === 'function') return candidate.getAll(scope)
  throw missingRead('the registered tool view')
}

/**
 * The registered view plus conditional registrations our boundary added that
 * the host's enumeration does not include. Reachability comes from the host.
 */
function registeredDefinitionsWithConditional(candidate: HostTools, scope?: object): readonly ToolDefinition[] {
  const listed = registeredDefinitions(candidate, scope)
  const key = canonicalService(candidate)
  const extra = [...key === undefined ? [] : conditional.get(key) ?? []].filter(definition => !listed.includes(definition)
    && typeof candidate.registered === 'function' && candidate.registered(definition.name, scope) === definition)
  return extra.length === 0 ? listed : [...listed, ...extra]
}

/** Read a selected root without throwing when no root is mounted. */
function safeSelectRoot(tools: HostTools, scope?: object): SelectedToolRootLike | undefined {
  if (typeof tools.selectRoot !== 'function') return undefined
  try { return tools.selectRoot(scope) } catch { return undefined }
}

/**
 * Synchronously test whether `scope` currently selects a PTC root registry.
 * Reads only the host's selected-root state, so it is safe inside `whenSync`.
 */
export function isPtcScopeSync(tools: unknown, scope?: object): boolean {
  const candidate = asTools(tools)
  if (candidate === undefined) return false
  const root = safeSelectRoot(candidate, scope)
  if (root === undefined || root === null) return false
  return typeof root.renderSdk === 'function' || typeof root.bindings === 'function'
}

/**
 * List tool definitions visible to `scope` (optionally pinned by a model step).
 * A step's declarations are the host's own admission snapshot; masked and
 * withdrawn definitions are projected out without asking the host again.
 */
export function toolDefinitions(tools: unknown, scope?: object, stepOrSet?: ToolStepOrSet): readonly ToolDefinition[] {
  const candidate = asTools(tools)
  if (!candidate) throw missingRead('the tool registry')
  if (typeof candidate.definitions === 'function') return candidate.definitions(scope, stepOrSet)
  if (stepOrSet !== undefined) {
    const step = stepOrSet
    if (step.agent !== undefined && step.agent !== scope) return []
    const projection = step.view
    if (typeof projection === 'function' && typeof step.declares !== 'function') return [...projection.call(step, scope).values()]
    const project = (definitions: readonly ToolDefinition[]): readonly ToolDefinition[] => {
      const hidden = maskedNames(candidate, scope)
      const withdrawn = withdrawnDefinitions(candidate)
      if (hidden.size === 0 && withdrawn === undefined) return definitions
      return definitions.filter(definition => !hidden.has(definition.name) && withdrawn?.has(definition) !== true)
    }
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.bindings === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(step)) return []
      return project(root.bindings(scope, step))
    }
    if (Array.isArray(step.declarations)) return project(step.declarations)
  }
  return registeredDefinitionsWithConditional(candidate, scope)
}

/** Look up one registered/visible tool definition across Native and PTC roots. */
export function toolLookup(tools: unknown, name: string, scope?: object): ToolDefinition | undefined {
  const candidate = asTools(tools)
  if (!candidate) throw missingRead('registered()')
  if (typeof candidate.registered === 'function') return candidate.registered(name, scope)
  if (typeof candidate.get === 'function') return candidate.get(name, scope)
  throw missingRead('registered()')
}

/** Resolve the executable tool definition for `name` in `scope` and optional step. */
export function toolExecutable(tools: unknown, name: string, scope?: object, stepOrSet?: ToolStepOrSet): ToolDefinition | undefined {
  const candidate = asTools(tools)
  if (!candidate) throw missingRead('registered()')
  if (typeof candidate.registered !== 'function' && typeof candidate.executable === 'function') {
    return candidate.executable(name, scope, stepOrSet)
  }
  if (stepOrSet !== undefined) {
    const step = stepOrSet
    if (step.agent !== undefined && step.agent !== scope) return undefined
    const projection = step.view
    if (typeof projection === 'function' && typeof step.declares !== 'function') return projection.call(step, scope).get(name)
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.binding === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(step)) return undefined
      return root.binding(name, scope, step)
    }
    if (typeof candidate.registered !== 'function') throw missingRead('registered()')
    const definition = candidate.registered(name, scope)
    return definition !== undefined && step.declares?.(definition) === true ? definition : undefined
  }
  if (typeof candidate.registered !== 'function') throw missingRead('registered()')
  const registered = candidate.registered(name, scope)
  if (registered === undefined) return undefined
  const admitted = candidate.getAll(scope)
  return admitted.some(definition => definition.name === name) ? registered : undefined
}

/** Enumerate the tools a settings catalog may describe. */
export function toolCatalog(tools: unknown): readonly ToolDefinition[] {
  const candidate = asTools(tools)
  if (!candidate) throw missingRead('the tool catalog')
  if (typeof candidate.definitions === 'function') return candidate.definitions()
  if (typeof candidate.setHosts === 'function' && typeof candidate.getAll === 'function') return candidate.getAll()
  if (typeof candidate.registrations?.getAll === 'function') return candidate.registrations.getAll()
  if (typeof candidate.getAll === 'function') return candidate.getAll()
  throw missingRead('the tool catalog')
}

/**
 * Register a conditionally visible tool through the host's inclusion API.
 * `whenSync` must read only in-memory state and the selected-root state; the
 * included view is re-read on every query, so the host gates admission itself.
 */
export function registerConditional(tools: unknown, definition: ToolDefinition, options?: ToolConditionalOptions): () => void {
  const candidate = requireTools(tools)
  const whenSync = options?.whenSync
  noteConditional(candidate, definition)
  clearWithdrawn(candidate, definition)
  const undo = candidate.include({
    // The public 0.3.0 registry keeps registration identity visible through get()
    // while getAll(scope) gates admission of the concrete scope.
    get: name => name === definition.name ? definition : undefined,
    getAll: scope => whenSync === undefined || scope === undefined || whenSync(scope) ? [definition] : [],
  })
  return () => {
    undo()
    forgetConditional(candidate, definition)
    noteWithdrawn(candidate, definition)
  }
}

/**
 * Capture the host's own admission snapshot for one Agent for presentation
 * probes. The returned `ToolStep` declares exactly the entries the selected
 * root offers now; the record of withdrawn conditional definitions is lifted
 * for those entries because the host offers them again.
 */
export function buildToolStepSnapshot(tools: unknown, scope?: object): ToolStepLike | undefined {
  const candidate = asTools(tools)
  if (!candidate || scope === undefined || scope === null) return undefined
  try {
    const declarations = candidate.getAll(scope)
    if (!Array.isArray(declarations)) return undefined
    const withdrawn = withdrawnDefinitions(candidate)
    if (withdrawn !== undefined) for (const definition of declarations) withdrawn.delete(definition)
    return ToolStep.capture({ getAll: candidate.getAll.bind(candidate) }, scope as never)
  } catch { return undefined }
}

/** Read one scope's inherited name view. `undefined` means the host publishes none. */
export function toolNameView(tools: unknown, scope?: object): ToolNameView | undefined {
  const candidate = asTools(tools)
  if (!candidate || typeof candidate.names !== 'function') return undefined
  const view = candidate.names(scope)
  if (view === undefined) return undefined
  const restrictable = view.restrictable
  const known = view.known
  if (restrictable === undefined && known === undefined) return undefined
  return {
    ...restrictable === undefined ? {} : { restrictable },
    ...known === undefined ? {} : { known },
  }
}

/** Read inherited restrictable tool names. */
export function toolRestrictableNames(tools: unknown, scope?: object): ReadonlySet<string> | undefined {
  try { return toolNameView(tools, scope)?.restrictable }
  catch { return undefined }
}

/** Conditional definitions this boundary registered that `scope` can reach. */
export function toolConditionalDefinitions(tools: unknown, scope?: object): readonly ToolDefinition[] {
  const candidate = asTools(tools)
  const key = canonicalService(candidate)
  if (!candidate || key === undefined) return []
  const set = conditional.get(key)
  if (set === undefined) return []
  return [...set].filter(definition => typeof candidate.registered === 'function'
    && candidate.registered(definition.name, scope) === definition)
}

/** Assert the host exposes a tools service before a publication lifecycle uses it. */
export function assertToolsService(tools: unknown): HostTools {
  const candidate = asTools(tools)
  if (candidate === undefined
    || typeof candidate.get !== 'function'
    || typeof candidate.getAll !== 'function'
    || typeof candidate.register !== 'function'
    || typeof candidate.include !== 'function') {
    throw new Error('The DSH 0.3.0 tools service is unavailable or incomplete')
  }
  return candidate
}
