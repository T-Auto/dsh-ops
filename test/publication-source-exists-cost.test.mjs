/**
 * #1301: answering "does a source exist for my name" must not cost a full tools
 * table enumeration.
 *
 * Every publication listens to the global `tools/change`, and `sourceExists()` used
 * to walk `toolDefinitions()` once per ancestor per publication:
 * `registeredDefinitionsWithConditional` rebuilt the complete visible table, scanned
 * every conditional registration and paid one Cordis-proxied `registered()` call for
 * each. Session creation publishes every selectable tool, so that made the change
 * cost O(publications x tools) and was the first profile entry in #1301. The two
 * replacements are pinned here:
 *
 * - a publication with no grant and no definition of its own returns before probing
 *   anything, because the retired latch is only consulted by a later refresh that
 *   asks again (the `publication-fail-open` permanent-suppression contract);
 * - a live publication asks the host about exactly one name per ancestor instead of
 *   rebuilding the table.
 */
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { acquire, publishedDefinition } from '../lib/publication/registrar.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { countDefinitionReads, lookupOf } from './lib/tools-service.mjs'
import { assert, test, report } from './lib/harness.mjs'

const name = 'source_cost_fixture'
const canonical = { description: 'Source cost fixture', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] } }
const agentScope = (ctx, id, parent) => {
  const agent = { id, session: { id } }
  agent.ctx = createScope(ctx, agent, parent ? { parent } : undefined).ctx
  return agent
}
const grant = (agent, label) => ({ consumer: {}, agent, token: {}, entitled: true,
  dispatch: async () => ({ source: label }) })
/** The stable service behind Cordis's per-context proxy. */
const serviceOf = tools => tools?.[Symbol.for('cordis.original')] ?? tools
/**
 * Count `registered(name, scope)` identity probes on the underlying service.
 *
 * Wrapping the per-context proxy would miss the registrar's own proxy: every
 * `ctx.get('tools')` resolves a fresh one, so only the service behind it is a
 * stable place to count, exactly like `countDefinitionReads`.
 * @param {unknown} tools - the `tools` service.
 * @returns {{calls: () => number, names: () => string[], reset: () => void, restore: () => void}} the counter.
 */
function countNameProbes(tools) {
  const service = serviceOf(tools)
  const original = service.registered
  if (typeof original !== 'function') throw new Error('this host exposes no registered(); a fixture cannot count name probes')
  let calls = 0, asked = []
  service.registered = function (tool, scope, ...rest) {
    ++calls
    asked.push(tool)
    return original.call(this, tool, scope, ...rest)
  }
  return {
    calls: () => calls,
    names: () => asked,
    reset: () => { calls = 0; asked = [] },
    restore: () => { service.registered = original },
  }
}

// The idle early return is the acquisition-time saving: every publication that is
// selectable but gated (the discovery rows #1301 counted as ~18 conditionals) has no
// grant, so its listener had nothing to publish and still rebuilt the table.
await test('a publication with no grant and no definition probes nothing on a change', async () => {
  const { ctx, tools } = await bootHost()
  const leases = []
  try {
    for (let index = 0; index < 6; ++index) leases.push(await acquire(ctx, undefined, name + '_idle_' + index, canonical))
    const counted = countDefinitionReads(tools), probes = countNameProbes(tools)
    for (let round = 0; round < 3; ++round) {
      counted.reset(); probes.reset()
      ctx.emit('tools/change')
      assert.equal(counted.calls(), 0, 'an idle publication must not enumerate the table: round ' + round)
      assert.equal(probes.calls(), 0, 'an idle publication must not probe for a source: round ' + round)
    }
  } finally {
    for (const lease of leases) lease.dispose()
    await shutdown(ctx)
  }
})

// Retiring early must not weaken the contract the latch exists for: a source that
// appeared while the publication was idle permanently suppresses its fallback, and a
// later withdrawal must not resurrect it.
await test('a source installed while a publication is idle still permanently suppresses its fallback', async () => {
  const { ctx, tools } = await bootHost()
  let remove
  const parent = agentScope(ctx, 'latch-parent'), child = agentScope(ctx, 'latch-child', parent)
  const idle = await acquire(child.ctx, child, name + '_latch', canonical)
  try {
    const probes = countNameProbes(tools)
    ctx.emit('tools/change')
    assert.equal(probes.calls(), 0, 'the idle change must not probe: ' + probes.calls())
    const source = { ...canonical, name: name + '_latch', execute: async () => ({ source: 'ancestor' }) }
    remove = parent.ctx.get('tools').register(source)
    assert.equal(publishedDefinition(child.ctx, child, name + '_latch'), undefined, 'a grantless publication publishes nothing')
    idle.grant(grant(child, 'fallback'))
    assert.equal(lookupOf(tools, name + '_latch', child), source, 'the grant-time re-check retires the fallback')
    assert.equal(publishedDefinition(child.ctx, child, name + '_latch'), undefined, 'the fallback is never published')
    remove(); remove = undefined
    assert.equal(lookupOf(tools, name + '_latch', child), undefined, 'retirement is permanent: no fallback resurrection')
  } finally {
    remove?.()
    idle.dispose()
    await shutdown(ctx)
  }
})

// The narrow read: one identity probe per ancestor, and the visible table is never
// rebuilt. The probe count is the #1301 measurement itself — it follows the scope
// chain, not the size of the table the change used to walk.
await test('one change asks one name per ancestor instead of enumerating the table', async () => {
  const { ctx, tools } = await bootHost()
  const a = agentScope(ctx, 'probe-scope')
  const leases = [], expected = []
  try {
    for (let index = 0; index < 5; ++index) {
      const label = name + '_live_' + index
      expected.push(label)
      const lease = await acquire(a.ctx, a, label, canonical)
      leases.push(lease)
      lease.grant(grant(a, 'live-' + index))
    }
    const counted = countDefinitionReads(tools), probes = countNameProbes(tools)
    ctx.emit('tools/change')
    assert.equal(counted.calls(), 0, 'no publication may rebuild the visible table: ' + counted.calls())
    // A root agent scope has two ancestors: the agent itself and the global view.
    assert.equal(probes.calls(), expected.length * 2, 'one probe per publication per ancestor: ' + probes.calls())
    const asked = new Set(probes.names())
    assert.ok([...asked].every(tool => expected.includes(tool)), 'probes ask only for the publication name: ' + [...asked].join(','))
  } finally {
    for (const lease of leases) lease.dispose()
    await shutdown(ctx)
  }
})

// The narrow read is a dialect path, not a behavior change: a host that exposes no
// single-name reader (the 0.2 definition API) must still find a source that only an
// ancestor view can answer, so the fallback enumerates instead of reporting none.
await test('a host without the single-name reader still finds the source through the ancestor views', async () => {
  const ctx = new Context()
  const parent = agentScope(ctx, 'legacy-parent'), child = agentScope(ctx, 'legacy-child', parent)
  const source = { ...canonical, name: name + '_legacy', execute: async () => ({ source: 'ancestor' }) }
  const views = new Map([[child, []], [parent, [source]], [undefined, []]])
  let enumerations = 0
  ctx.provide('tools', {
    definitions: (scope) => { ++enumerations; return views.get(scope) ?? [] },
    register: () => () => {},
  })
  const lease = await acquire(child.ctx, child, name + '_legacy', canonical)
  try {
    // The source can only be answered by a view read; neither the acquisition nor the
    // grant may resolve it any other way, so the total read count must be positive.
    lease.grant(grant(child, 'fallback'))
    assert.ok(enumerations > 0, 'without registered() the source must be answered by enumeration: ' + enumerations)
    assert.equal(publishedDefinition(child.ctx, child, name + '_legacy'), undefined, 'the ancestor source retires the fallback')
  } finally {
    lease.dispose()
    await shutdown(ctx)
  }
})

report('publication-source-exists-cost')
