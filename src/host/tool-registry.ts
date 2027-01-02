/**
 * DSH 0.4 tool-registry boundary.
 *
 * The plugin targets the DSH 0.4.0 rc line. This module reads the installed 0.4
 * `ToolsService` and its root registries directly: it keeps no 0.2 readers,
 * no capability detection, and no message-text fallbacks. The host service
 * keeps per-scope registrations behind its scoped view; this boundary exposes
 * the same synchronous helpers every OPS product module consumes.
 *
 * @module dsh-ops/host/tool-registry
 */
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { registrationOf, registrationReader, type RegistrationLookup } from '../adapter/dsh/registration.js'
import type { Context, PtcToolRegistryOptions, ToolDefinition, ToolsService } from './types.js'

/** The members of the DSH 0.4 tools service this boundary reads. */
type HostTools = Omit<ToolsService, 'register'> & RegistrationLookup<ToolDefinition> & {
  register(definition: ToolDefinition): () => void
  readonly registrations?: { getAll?(scope?: object): readonly ToolDefinition[] }
  names?(scope?: object): ToolNameView | undefined
  selectRoot?(scope?: object): SelectedToolRootLike | undefined
}

interface SelectedToolRootLike {
  readonly renderSdk?: unknown
  getAll?(scope?: object): readonly ToolDefinition[]
  bindings?(scope: unknown, step: ToolStepLike): readonly ToolDefinition[]
  binding?(name: string, scope: unknown, step: ToolStepLike): ToolDefinition | undefined
  declaredBy?(step: ToolStepLike): boolean
}

/** One scope's name view as the host publishes it. */
export interface ToolNameView {
  readonly restrictable?: ReadonlySet<string>
  readonly known?: ReadonlySet<string>
}

/** Snapshot of the entries one model step declared (DSH 0.4 `ToolStep`). */
export interface ToolStepLike {
  readonly agent: object
  readonly declarations: readonly ToolDefinition[]
  declares(definition: ToolDefinition): boolean
}

/** Execution or prompt-assembly context carrying a model step. */
export interface ToolStepCarrier {
  readonly toolStep?: ToolStepLike
  /** Carrier name the shared harness uses for the same captured `ToolStep`. */
  readonly toolSet?: ToolStepLike
}

export interface ToolConditionalOptions {
  readonly whenSync?: (scope: object) => boolean
}

/** Mount the PTC root in the calling scope. */
export function mountPtcRoot(ctx: Context, options: PtcToolRegistryOptions): () => void {
  return new PtcToolRegistry(ctx, options).mountRoot()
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
  if (candidate === undefined) throw new Error('DSH 0.4 tools service is unavailable')
  return candidate
}

/** Read the model step one execution or assembly context carries. */
export function executionToolStep(carrier?: ToolStepCarrier | null): ToolStepLike | undefined {
  return carrier?.toolStep ?? carrier?.toolSet
}

/** Error raised when a caller needs a tools-service reader the host does not publish. */
export class MissingToolReaderError extends Error {}

function missingRead(api: string): MissingToolReaderError {
  return new MissingToolReaderError(`The DSH 0.4 tools service does not expose ${api}`)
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
  const known = key === undefined ? undefined : conditional.get(key)
  if (known === undefined) return listed
  // Every open session registers the same names, and a scope resolves a name to one definition:
  // ask once per name, not once per definition.
  const present = new Set(listed)
  const resolved = new Map<string, ToolDefinition | undefined>()
  const extra = [...known].filter(definition => {
    if (present.has(definition)) return false
    if (!resolved.has(definition.name)) resolved.set(definition.name, registrationOf(candidate, definition.name, scope))
    return resolved.get(definition.name) === definition
  })
  return extra.length === 0 ? listed : [...listed, ...extra]
}

/** Read a selected root without throwing when no root is mounted. */
function safeSelectRoot(tools: HostTools, scope?: object): SelectedToolRootLike | undefined {
  if (typeof tools.selectRoot !== 'function') return undefined
  try { return tools.selectRoot(scope) } catch { return undefined }
}

/** Entries the selected root offers, or undefined when no root can list them. */
function selectedRootEntries(root: SelectedToolRootLike, scope?: object): readonly ToolDefinition[] | undefined {
  const getAll = root.getAll
  if (typeof getAll !== 'function') return undefined
  try { return getAll.call(root, scope) } catch { return undefined }
}

/** Whether an entry, or any definition in its origin chain, is a registration. */
function derivesFromRegistration(entry: ToolDefinition, registered: ReadonlySet<ToolDefinition>): boolean {
  const seen = new Set<ToolDefinition>()
  for (let current: ToolDefinition | undefined = entry; current !== undefined && !seen.has(current); current = current.origin) {
    seen.add(current)
    if (registered.has(current)) return true
  }
  return false
}

/**
 * Registrations the current scope admits through the view its selected root
 * includes, or undefined when that view cannot be read.
 */
function admittedRegistrations(candidate: HostTools, scope?: object): readonly ToolDefinition[] | undefined {
  const registrations = candidate.registrations
  const getAll = registrations?.getAll
  if (typeof getAll !== 'function') return undefined
  try { return getAll.call(registrations, scope) } catch { return undefined }
}

/**
 * Root entries that the scope's registrations do not own.
 *
 * DSH 0.4 builds a native root from the scope's registrations. A PTC root
 * instead offers its program entry, which no registration owns; an execution
 * host wraps that entry in a copy whose `origin` names it. Ownership therefore
 * follows the origin chain, but step identity stays with the offered copy.
 */
function rootOnlyEntries(candidate: HostTools, root: SelectedToolRootLike | undefined, scope?: object): readonly ToolDefinition[] | undefined {
  if (root === undefined) return undefined
  const entries = selectedRootEntries(root, scope)
  if (entries === undefined) return undefined
  const listed = admittedRegistrations(candidate, scope)
  if (listed === undefined) return undefined
  const registered = new Set(listed)
  return entries.filter(entry => !derivesFromRegistration(entry, registered))
}

/**
 * Synchronously test whether `scope` currently selects a PTC root registry.
 *
 * A selected-root read of a native root resolves the service's registrations,
 * which cannot re-enter while `ctx.tools` is already walking inclusions. A PTC
 * root answers its program entry without that re-entry, so a successful entry
 * list while the registration view is busy proves the PTC root even when an
 * execution-host registry wraps it and hides its `bindings()` method.
 */
export function isPtcScopeSync(tools: unknown, scope?: object): boolean {
  const candidate = asTools(tools)
  if (candidate === undefined) return false
  const root = safeSelectRoot(candidate, scope)
  if (root === undefined || root === null) return false
  if (typeof root.renderSdk === 'function' || typeof root.bindings === 'function') return true
  const entries = selectedRootEntries(root, scope)
  if (entries === undefined || entries.length === 0) return false
  const registrations = candidate.registrations
  if (registrations === undefined) return false
  const getAll = registrations.getAll
  if (typeof getAll !== 'function') return false
  let listed: readonly ToolDefinition[]
  try { listed = getAll.call(registrations, scope) } catch (error) {
    return isInclusionCycle(error)
  }
  const registered = new Set(listed)
  return entries.some(entry => !derivesFromRegistration(entry, registered))
}

/** Whether a read failed because `ctx.tools` is already walking inclusions. */
function isInclusionCycle(error: unknown): boolean {
  const failure = error as { code?: unknown; message?: unknown } | null | undefined
  return failure !== null && failure !== undefined
    && failure.code === 'INVALID_TOOL_COMPOSITION' && String(failure.message).includes('inclusion cycle')
}

/**
 * List tool definitions visible to `scope` (optionally pinned by a model step).
 * A step's declarations are the host's own admission snapshot; the selected
 * root still decides whether each offered entry is the exact object the step
 * declared, and masked and withdrawn definitions are projected out.
 */
export function toolDefinitions(tools: unknown, scope?: object, stepOrSet?: ToolStepLike): readonly ToolDefinition[] {
  const candidate = asTools(tools)
  if (!candidate) throw missingRead('the tool registry')
  if (stepOrSet !== undefined) {
    const step = stepOrSet
    if (step.agent !== scope) return []
    if (!Array.isArray(step.declarations) || typeof step.declares !== 'function') return []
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
    // A selected execution-host registry hides the PTC root's bindings API.
    // The step still declares the host's program-entry copy, which proves the
    // PTC root; its bindings are the registrations the root included.
    const rootOnly = rootOnlyEntries(candidate, root, scope)
    if (rootOnly !== undefined && rootOnly.length > 0) {
      return rootOnly.some(entry => step.declares(entry))
        ? project(registeredDefinitions(candidate, scope))
        : []
    }
    // A selected root that cannot prove it owns no root-only entry (an
    // unloaded or re-entering registry) is not a native projection to guess.
    if (root !== undefined && rootOnly === undefined) return []
    const get = candidate.get
    if (typeof get === 'function') {
      return project(step.declarations.filter(definition => {
        const offered = get.call(candidate, definition.name, scope)
        return offered !== undefined && step.declares(offered)
      }))
    }
    const readRegistration = registrationReader(candidate)
    if (readRegistration !== undefined) {
      return project(step.declarations.filter(definition => {
        const registered = readRegistration(definition.name, scope)
        return registered !== undefined && step.declares(registered)
      }))
    }
    throw missingRead('registration lookup')
  }
  return registeredDefinitionsWithConditional(candidate, scope)
}

/** Look up one registered/visible tool definition across Native and PTC roots. */
export function toolLookup(tools: unknown, name: string, scope?: object): ToolDefinition | undefined {
  const candidate = asTools(tools)
  const read = registrationReader(candidate)
  if (read === undefined) throw missingRead('registration lookup')
  return read(name, scope)
}

/**
 * Whether a caller's model step admits exactly `definition`.
 *
 * The host registry answers through the selected root: a native entry or an
 * admitted PTC binding, and `toolExecutable` is the normal check. A host that
 * dispatches a declared conditional definition while ignoring its current scope
 * admission (#934 shape) still names that definition in the step; that direct
 * declaration is the same step identity, and the projection's own refusal then
 * decides between deferred selection and denial instead of reading as an
 * unrelated registration.
 * @param tools - the host tools service.
 * @param name - the definition's public name.
 * @param scope - the agent whose step is executing.
 * @param stepOrSet - the captured model step on the execution context.
 * @param definition - the exact definition the caller is about to run.
 * @returns whether this step names that definition.
 */
/**
 * Whether `offered` is `expected` itself or a host-wrapped copy whose `origin`
 * chain traces back to `expected` (e.g., `@deepseek-ai/dsh-exec-host-policy`).
 */
export function sameOfferedDefinition(
  offered: ToolDefinition | undefined,
  expected: ToolDefinition | undefined,
): boolean {
  if (offered === undefined || expected === undefined) return false
  if (offered === expected) return true
  const seen = new Set<ToolDefinition>()
  for (let current: ToolDefinition | undefined = offered; current !== undefined && !seen.has(current); current = current.origin) {
    if (current === expected) return true
    seen.add(current)
  }
  return false
}

export function stepAdmitsDefinition(
  tools: unknown,
  name: string,
  scope: object | undefined,
  stepOrSet: ToolStepLike | undefined,
  definition: ToolDefinition | undefined,
): boolean {
  if (definition === undefined || stepOrSet === undefined) return false
  if (sameOfferedDefinition(toolExecutable(tools, name, scope, stepOrSet), definition)) return true
  return stepOrSet.agent === scope && stepOrSet.declares(definition) === true
}

/** Resolve the executable tool definition for `name` in `scope` and optional step. */
export function toolExecutable(tools: unknown, name: string, scope?: object, stepOrSet?: ToolStepLike): ToolDefinition | undefined {
  const candidate = asTools(tools)
  if (!candidate) throw missingRead('registration lookup')
  if (stepOrSet !== undefined) {
    const step = stepOrSet
    if (step.agent !== scope) return undefined
    if (!Array.isArray(step.declarations) || typeof step.declares !== 'function') return undefined
    if (maskedNames(candidate, scope).has(name)) return undefined
    // The root's offered entry is the step identity. An execution-host copy is
    // admitted by the step that declared that copy, never by its `origin`.
    const get = candidate.get
    if (typeof get === 'function') {
      const offered = get.call(candidate, name, scope)
      if (offered !== undefined) return step.declares(offered) ? offered : undefined
    }
    const root = safeSelectRoot(candidate, scope)
    if (typeof root?.binding === 'function') {
      if (typeof root.declaredBy === 'function' && !root.declaredBy(step)) return undefined
      return root.binding(name, scope, step)
    }
    // The host-wrapped PTC root has no public bindings() lookup. Its root-only
    // program entry must be the exact entry the step declared; then the
    // bindings are the registrations the root included. A binding is executable
    // only while the current scope's synchronous admission still includes that
    // same registration; a registered definition a predicate withholds remains
    // queryable through registered()/toolLookup() but is absent here.
    const rootOnly = rootOnlyEntries(candidate, root, scope)
    if (rootOnly !== undefined && rootOnly.length > 0) {
      if (!rootOnly.some(entry => step.declares(entry))) return undefined
      const registeredOfRootOnly = registrationReader(candidate)
      if (registeredOfRootOnly === undefined) throw missingRead('registration lookup')
      const definition = registeredOfRootOnly(name, scope)
      if (definition === undefined) return undefined
      const admitted = admittedRegistrations(candidate, scope)
      return admitted !== undefined && admitted.includes(definition) ? definition : undefined
    }
    if (root !== undefined && rootOnly === undefined) return undefined
    const registeredOf = registrationReader(candidate)
    if (registeredOf === undefined) throw missingRead('registration lookup')
    const definition = registeredOf(name, scope)
    return definition !== undefined && step.declares(definition) ? definition : undefined
  }
  const read = registrationReader(candidate)
  if (read === undefined) throw missingRead('registration lookup')
  const registered = read(name, scope)
  if (registered === undefined) return undefined
  const admitted = candidate.getAll(scope)
  return admitted.some(definition => definition.name === name) ? registered : undefined
}

/** Enumerate the tools a settings catalog may describe. */
export function toolCatalog(tools: unknown): readonly ToolDefinition[] {
  const candidate = asTools(tools)
  if (!candidate || typeof candidate.getAll !== 'function') throw missingRead('getAll()')
  return candidate.getAll()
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
    // The public 0.4 registry keeps registration identity visible through get()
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
  return [...set].filter(definition => registrationOf(candidate, definition.name, scope) === definition)
}

/** Assert the host exposes a tools service before a publication lifecycle uses it. */
export function assertToolsService(tools: unknown): HostTools {
  const candidate = asTools(tools)
  if (candidate === undefined
    || typeof candidate.get !== 'function'
    || typeof candidate.getAll !== 'function'
    || typeof candidate.register !== 'function'
    || typeof candidate.include !== 'function') {
    throw new Error('The DSH 0.4 tools service is unavailable or incomplete')
  }
  return candidate
}
