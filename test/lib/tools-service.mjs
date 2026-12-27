/**
 * Dual-dialect reads of the DSH `tools` service for fixtures.
 *
 * DSH 0.2.x enumerates a scope's definitions with
 * `tools.definitions(scope, toolSet)` and admits a step through the resolved
 * set. DSH 0.3.0-alpha.1 removed those readers: the registry publishes the
 * scope's registrations (`registrations.getAll`) and the root's entries
 * (`getAll`), and a model step is a `ToolStep` snapshot. The repository gate
 * runs both dependency lines, so fixtures must never hard-code either dialect.
 *
 * The registered-view enumeration is `test/lib/host.mjs`'s `registryDefinitions`
 * — the single fixture reader the 0114 fixture convergence introduced — plus the
 * conditional registrations our bridge keeps in the registered-but-unadmitted
 * state. Step-scoped admission, lookups and callability delegate to
 * `lib/host/tool-registry.js`, which owns the dialect decision and throws
 * when the host exposes no reader at all: a fixture must not turn a missing read
 * into an empty definition list.
 *
 * @module dsh-ops/test/tools-service
 */
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { toolConditionalDefinitions, toolDefinitions, toolExecutable, toolLookup } from '../../lib/host/tool-registry.js'
import { registryDefinitions } from './host.mjs'

/**
 * Whether this host admits model steps through a registry `ToolStep` (0.3)
 * instead of the legacy resolved `toolSet` (0.2).
 *
 * The two dialects also differ in how a presentation predicate is evaluated:
 * the legacy step resolves every `when` asynchronously (each condition may
 * assemble a presentation probe), while the registry evaluates a synchronous
 * `whenSync`/`selectRoot` answer and never assembles. Fixtures that count
 * admission probes assert each dialect's real contract.
 * @param {unknown} tools - the `tools` service.
 * @returns {boolean} true on the registry dialect.
 */
export const isRegistryHost = tools => typeof tools?.resolve !== 'function'

/**
 * Enumerate the definitions a scope sees on either host dialect.
 * @param {unknown} input - the `tools` service (`ctx.get('tools')`) or the context.
 * @param {unknown} [scope] - the viewing scope (an agent or preset key).
 * @param {unknown} [stepOrSet] - the captured ToolStep or legacy ResolvedToolSet.
 * @returns {readonly object[]} the definitions.
 */
export function definitionsOf(input, scope, stepOrSet) {
  // A tools service carries `register`; a Cordis context carries `get` only.
  // (Both expose `get`, so the service must be told apart explicitly.)
  const tools = typeof input?.register === 'function' ? input : input?.get?.('tools')
  if (stepOrSet !== undefined) return toolDefinitions(tools, scope, stepOrSet)
  const ctx = typeof input?.register === 'function' ? { get: name => name === 'tools' ? input : undefined } : input
  const listed = registryDefinitions(ctx, scope)
  const extra = toolConditionalDefinitions(tools, scope).filter(definition => !listed.includes(definition))
  return extra.length === 0 ? listed : [...listed, ...extra]
}

/**
 * The names {@link definitionsOf} reports, in registry order.
 * @param {unknown} tools - the `tools` service.
 * @param {unknown} [scope] - the viewing scope.
 * @param {unknown} [stepOrSet] - the captured ToolStep or legacy ResolvedToolSet.
 * @returns {string[]} the names.
 */
export function definitionNamesOf(tools, scope, stepOrSet) {
  return definitionsOf(tools, scope, stepOrSet).map(definition => definition.name)
}

/**
 * The names a legacy `schemas(scope, toolSet)` projection would report.
 * Only names are consumed by the fixtures; the host's schema copy is the cost
 * the projection-count checks below care about, not the projected payload.
 * @param {unknown} tools - the `tools` service.
 * @param {unknown} [scope] - the viewing scope.
 * @param {unknown} [stepOrSet] - the captured ToolStep or legacy ResolvedToolSet.
 * @returns {string[]} the names.
 */
export function schemaNamesOf(tools, scope, stepOrSet) {
  return schemasOf(tools, scope, stepOrSet).map(schema => schema.name)
}

/**
 * Resolve the definition a call may execute in one scope and optional step.
 * @param {unknown} tools - the `tools` service.
 * @param {string} name - the tool name.
 * @param {unknown} [scope] - the viewing scope.
 * @param {unknown} [stepOrSet] - the captured ToolStep or legacy ResolvedToolSet.
 * @returns {object | undefined} the executable definition.
 */
export function executableOf(tools, name, scope, stepOrSet) {
  return toolExecutable(tools, name, scope, stepOrSet)
}

/**
 * Look up one registered definition across Native and PTC scopes.
 * @param {unknown} tools - the `tools` service.
 * @param {string} name - the tool name.
 * @param {unknown} [scope] - the viewing scope.
 * @returns {object | undefined} the visible definition.
 */
export function lookupOf(tools, name, scope) {
  return toolLookup(tools, name, scope)
}

/** The stable service behind Cordis's per-context proxy. */
const serviceOf = tools => tools?.[Symbol.for('cordis.original')] ?? tools

/**
 * Count calls to one read on the underlying service.
 * @param {object} owner - object owning the method.
 * @param {string} key - method name.
 * @returns {{calls: () => number, reset: () => void, restore: () => void}} the counter.
 */
function countReads(owner, key) {
  const original = owner[key]
  let calls = 0
  owner[key] = function (...args) {
    ++calls
    return original.apply(this, args)
  }
  return {
    calls: () => calls,
    reset: () => { calls = 0 },
    restore: () => { owner[key] = original },
  }
}

/**
 * Count the definition enumeration the production code performs.
 *
 * On 0.2 that read is `tools.definitions()`; on 0.3 it is the registration view
 * `tools.registrations.getAll()`. Counting the 0.3 read is what keeps the
 * "never rebuild the view per publication" assertion meaningful instead of
 * silently counting a method the host does not have.
 * @param {unknown} tools - the `tools` service.
 * @returns {{calls: () => number, reset: () => void, restore: () => void}} the counter.
 */
export function countDefinitionReads(tools) {
  const service = serviceOf(tools)
  if (typeof service?.definitions === 'function') return countReads(service, 'definitions')
  const registrations = service?.registrations
  if (typeof registrations?.getAll === 'function') return countReads(registrations, 'getAll')
  throw new Error('The host tools service exposes neither definitions() nor registrations.getAll(); a fixture cannot count enumeration')
}

/**
 * Count the schema projection a `schemas()`-shaped read would perform.
 *
 * 0.3 deleted `schemas()`. The equivalent cost is the registry's definition
 * enumeration the projection starts from, so a fixture that pins "assembly
 * must not project schemas" counts `registrations.getAll()` there.
 * @param {unknown} tools - the `tools` service.
 * @returns {{calls: () => number, reset: () => void, restore: () => void}} the counter.
 */
export function countSchemaReads(tools) {
  const service = serviceOf(tools)
  if (typeof service?.schemas === 'function') return countReads(service, 'schemas')
  // 0.3 publishes no `schemas()`. A schema-shaped projection there has to walk
  // the *unscoped* registration view to build the payload; a per-scope identity
  // read (`registered(name, scope)`) is the cheap path the guard is expected to
  // take. Counting only the unscoped read keeps the assertion about the
  // projection instead of forbidding the identity lookups the guard needs.
  // DSH 0.4 rc.1 renamed the reader to `getRegistration`; earlier wire builds used
  // `registered`. Both are the cheap per-scope identity path this counter ignores
  // when called with a scope, so fall back to counting only a schema projection.
  const reader = typeof service?.getRegistration === 'function' ? 'getRegistration'
    : typeof service?.registered === 'function' ? 'registered' : undefined
  if (reader !== undefined) {
    const registered = service[reader]
    let calls = 0
    service[reader] = function (name, scope, ...rest) {
      if (scope === undefined) ++calls
      return registered.call(this, name, scope, ...rest)
    }
    return {
      calls: () => calls,
      reset: () => { calls = 0 },
      restore: () => { service[reader] = registered },
    }
  }
  const registrations = service?.registrations
  if (typeof registrations?.getAll === 'function') return countReads(registrations, 'getAll')
  throw new Error('The host tools service exposes neither schemas() nor registered(); a fixture cannot count projections')
}

/**
 * The model-facing schema projection a scope publishes.
 *
 * 0.3 deleted `tools.schemas()` but still exports the projection the host used
 * (`projectToolSchema`). Applying it to the dialect-aware definition read
 * returns exactly the payload `schemas()` returned, so a fixture that compares
 * schema bytes keeps comparing schema bytes on both hosts instead of degrading
 * to a name list.
 * @param {unknown} tools - the `tools` service.
 * @param {unknown} [scope] - the viewing scope.
 * @param {unknown} [stepOrSet] - the captured ToolStep or legacy ResolvedToolSet.
 * @returns {readonly object[]} one projected schema per definition.
 */
export function schemasOf(tools, scope, stepOrSet) {
  return definitionsOf(tools, scope, stepOrSet).map(definition => projectToolSchema(definition, true))
}



/** A comparable snapshot of the scope's projected schema payload. */
export function schemaSnapshotOf(tools, scope, stepOrSet) {
  return JSON.stringify(schemasOf(tools, scope, stepOrSet))
}
