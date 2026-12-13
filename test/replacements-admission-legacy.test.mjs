/**
 * The legacy half of the replacements-admission contract, driven end to end.
 *
 * DSH 0.2 admits calls through a resolved `toolSet`: `definitions()` and
 * `executable()` both take that set, `register(def, { when })` lets the host
 * evaluate a conditional once per activation, and a scope-linkage failure is
 * detected by comparing a descendant probe with the pending shadow. None of
 * those three contracts exists on the alpha.3 registry, so the checks that
 * depend on them live here instead of being skipped in the registry suite.
 *
 * The `tools` service below is a legacy-shaped fixture host, not the real 0.2
 * package: the locked devDependency ships the alpha.3 registry surface, so no
 * 0.2 host is installed. It registers as a Cordis `Service`, so every call sees
 * the calling scope exactly as the real service does, and it implements the
 * dialect the adapter branches on — `definitions`/`executable`/`resolve`/
 * `register({ when })` — faithfully enough to run the real controller,
 * registrar and plugin through `tools.execute`.
 *
 * @module dsh-ops/test/replacements-admission-legacy
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { createScope, scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { mountReplacements } from '../lib/publication/replacements.js'
import { acquire } from '../lib/publication/registrar.js'
import { OFFICIAL_REPLACEMENTS } from '../lib/official-tool-catalog.js'
import { assert, test, report } from './lib/harness.mjs'

const targets = new Map(Object.entries(OFFICIAL_REPLACEMENTS))
const tool = name => ({
  name, description: `fixture ${name}`, parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ran: name }),
})
const canonical = name => {
  const { execute, name: _name, ...rest } = tool(name)
  return rest
}
const missing = name => ({ isError: true, error: { info: { code: 'UNKNOWN_TOOL', name } } })

/**
 * The store behind the legacy fixture service: one global layer plus one layer
 * per agent scope, and a resolved set carrying exactly one step's admission.
 */
function legacyStore() {
  const layers = new Map()
  const layer = key => {
    let entries = layers.get(key)
    if (!entries) { entries = new Map(); layers.set(key, entries) }
    return entries
  }
  const chain = scope => scope === undefined ? [undefined] : [...scopeChainOf(scope), undefined]
  const entryFor = (name, scope) => {
    for (const cursor of chain(scope)) {
      const entry = layers.get(cursor)?.get(name)
      if (entry !== undefined) return entry
    }
    return undefined
  }
  const definitionFor = (name, scope) => entryFor(name, scope)?.definition
  const register = (scope, definition, options) => {
    const entries = layer(scope)
    if (entries.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered in this scope`)
    entries.set(definition.name, { definition, when: options?.when })
    return () => { entries.delete(definition.name) }
  }
  const inspection = scope => {
    const found = []
    for (const cursor of chain(scope)) {
      for (const entry of (layers.get(cursor) ?? new Map()).values()) {
        if (!found.some(definition => definition.name === entry.definition.name)) found.push(entry.definition)
      }
    }
    return found
  }
  /**
   * Resolve one model step. A nearer registration shadows a farther one of the
   * same name whether or not its condition admits it — that is how the legacy
   * shadow hides the official fallback — and each conditional is evaluated
   * exactly once for this activation.
   */
  const resolve = async agent => {
    const activation = { agent }
    const admitted = []
    for (const name of new Set([...chain(agent)].flatMap(cursor => [...(layers.get(cursor)?.keys() ?? [])]))) {
      const entry = entryFor(name, agent)
      if (entry === undefined) continue
      if (entry.when === undefined) { admitted.push(entry.definition); continue }
      if (await entry.when(activation)) admitted.push(entry.definition)
    }
    return { list: admitted, view: () => new Map(admitted.map(definition => [definition.name, definition])), dispose() {} }
  }
  return {
    register, definitionFor, inspection, resolve,
    execute: async ({ agent, toolSet, calls }) => {
      const results = []
      for (const call of calls) {
        const definition = toolSet === undefined
          ? definitionFor(call.name, agent)
          : toolSet.list.find(candidate => candidate.name === call.name)
        if (definition === undefined) { results.push({ callId: call.id, result: missing(call.name) }); continue }
        results.push({ callId: call.id, result: { isError: false, value: await definition.execute() } })
      }
      return { results, additionalContexts: [], concluded: false }
    },
  }
}

/** The legacy `tools` service: a Cordis service, so `this.ctx` is the caller's scope. */
class LegacyToolsService extends Service {
  constructor(ctx, store) {
    super(ctx, 'tools')
    this.store = store
  }
  register(definition, options) { return this.store.register(scopeOf(this.ctx), definition, options) }
  definitions(scope) { return this.store.inspection(scope ?? scopeOf(this.ctx)) }
  executable(name, scope, set) {
    const viewer = scope ?? scopeOf(this.ctx)
    return set === undefined ? this.store.definitionFor(name, viewer) : set.list.find(definition => definition.name === name)
  }
  get(name, scope) { return this.store.definitionFor(name, scope ?? scopeOf(this.ctx)) }
  resolve(request) { return this.store.resolve(request.agent) }
  execute(input) { return this.store.execute(input) }
  restrict() { return () => {} }
  guard() { return () => {} }
}

/** Boot a legacy fixture host, mount the controller, and expose one agent. */
async function fixture(body, { unlinkedProbe = false } = {}) {
  const ctx = new Context()
  ctx.logger.level = 0
  const store = legacyStore()
  const warnings = []
  ctx.logger.exporter({ levels: { default: 4 }, export(message) {
    if (message.type === 'warn') warnings.push(message.args.join(' '))
  } })
  const service = new LegacyToolsService(ctx, store)
  const agent = { id: 'legacy-replacement', session: { id: 'legacy-replacement' } }
  if (unlinkedProbe) {
    // A descendant probe that the host never linked reads the root view, exactly
    // as if bindScopeParent were a no-op.
    const get = service.get.bind(service)
    service.get = (name, scope) => get(name, scope === agent || scope === undefined ? scope : undefined)
  }
  agent.ctx = createScope(ctx, agent).ctx
  const live = []
  ctx.provide('agents', { list: () => live })
  const officials = new Map([...targets.keys()].map(name => [name, tool(name)]))
  for (const definition of officials.values()) store.register(undefined, definition)
  await ctx.plugin({ apply(inner) { mountReplacements(inner, { id: 'legacy', targets,
    gate: {
      allows: () => true,
      // The unlinked case never re-binds a descendant probe to this scope, so the
      // controller's linkage check reads the root view instead of the shadow.
      watch() { return () => {} },
    },
    keepOfficial: () => false }) } })
  const leases = []
  let evaluations = 0
  const publish = async present => {
    for (const name of targets.values()) {
      const { execute, name: _name, ...rest } = tool(name)
      const lease = await acquire(ctx, undefined, name, rest)
      lease.grant({ consumer: {}, agent, token: {}, entitled: true, dispatch: execute,
        present: activation => { ++evaluations; return present(activation) } })
      leases.push(lease)
    }
  }
  const step = async () => {
    const toolSet = await service.resolve({ agent })
    return { toolSet, declared: () => toolSet.list.map(definition => definition.name).sort() }
  }
  try {
    await new Promise(resolve => setImmediate(resolve))
    live.push(agent)
    await ctx.serial('agent/created', { agent })
    await body({ ctx, service, store, agent, officials, publish, leases, warnings, step,
      evaluations: () => evaluations })
  } finally {
    leases.forEach(lease => lease.dispose())
    await ctx.fiber.dispose()
  }
}

await test('a held legacy step keeps executing its official tools after the condition turns true', () => fixture(async ({ service, agent, publish, step }) => {
  let enabled = false
  await publish(() => enabled)
  const held = await step()
  assert.deepEqual(held.declared(), [...targets.keys()].sort(), 'the held step admits the official tools')
  enabled = true
  const names = [...targets.keys()]
  const batch = await service.execute({ agent, toolSet: held.toolSet,
    calls: names.map((name, index) => ({ type: 'tool-call', id: `held-${index}`, name, arguments: '{}' })) })
  for (const [index, name] of names.entries()) {
    assert.equal(batch.results[index].result.isError, false, `the held step still runs ${name}`)
    assert.equal(batch.results[index].result.value.ran, name)
  }
  const next = await step()
  assert.deepEqual(next.declared(), [...targets.values()].sort(), 'the next step admits only the counterparts')
  const refused = await service.execute({ agent, toolSet: next.toolSet,
    calls: [{ type: 'tool-call', id: 'next-read', name: 'read', arguments: '{}' }] })
  assert.equal(refused.results[0].result.error.info.code, 'UNKNOWN_TOOL', 'the next step no longer admits the official name')
}))

await test('each condition is evaluated once per step even when the official shadow resolves first', () => fixture(async ({ evaluations, publish, step }) => {
  let enabled = false
  await publish(() => enabled)
  for (let round = 0; round < 2; ++round) {
    const before = evaluations()
    const captured = await step()
    assert.equal(evaluations() - before, targets.size, 'one evaluation per conditional for this step')
    const selected = new Set(captured.declared())
    for (const [official, counterpart] of targets) assert.notEqual(selected.has(official), selected.has(counterpart))
  }
}))

await test('an unlinked probe scope keeps official tools and warns exactly once', () => fixture(async ({ service, agent, officials, publish, warnings, step }) => {
  await publish(() => false)
  const captured = await step()
  assert.deepEqual(captured.declared(), [...targets.keys()].sort(), 'official tools stay admitted')
  for (const name of targets.keys()) assert.equal(service.get(name, agent), officials.get(name))
  assert.equal(warnings.filter(message => message.includes('scope linkage unavailable')).length, 1,
    'an unlinked probe is reported once, not per tool')
}, { unlinkedProbe: true }))

report('replacements-admission-legacy')
