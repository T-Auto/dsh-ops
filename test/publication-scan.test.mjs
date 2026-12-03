/** A tools/change dispatch must read each live view once, not once per publication (#1104). */
import { createScope, scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { acquire } from '../lib/publication/registrar.js'
import { withToolChange } from '../lib/publication/changes.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { prepareStep } from './lib/executor.mjs'
import { probeDefinitions } from './lib/publication-scan-probe.mjs'
import { assert, test, report } from './lib/harness.mjs'

const canonical = { description: 'Scan fixture', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] } }
const agentScope = (ctx, id, parent) => {
  const agent = { id, session: { id } }
  agent.ctx = createScope(ctx, agent, parent ? { parent } : undefined).ctx
  return agent
}
const grantFor = (agent, dispatch = async () => ({})) =>
  ({ consumer: {}, agent, token: {}, entitled: true, dispatch })
const chainOf = scope => [...scopeChainOf(scope), undefined]
const padding = name => ({ name, description: 'scan padding', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })

async function publish(agent, count, prefix) {
  const leases = []
  for (let index = 0; index < count; ++index) {
    const lease = await acquire(agent.ctx, agent, `${prefix}_${index}`, canonical)
    lease.grant(grantFor(agent))
    leases.push(lease)
  }
  return leases
}

await test('one attributed change reads each live view once regardless of publication count', async () => {
  const measure = async count => {
    const { ctx, tools } = await bootHost()
    try {
      const agent = agentScope(ctx, `scan-${count}`)
      const leases = await publish(agent, count, 'scan_fixture')
      const probe = probeDefinitions(tools)
      try {
        probe.reset()
        // A local write names its scope; only entries on that chain owe a pass.
        const undo = withToolChange([scopeOf(agent.ctx)], () => agent.ctx.get('tools').register(padding('scan_padding')))
        const scopes = probe.scopes()
        undo()
        return { calls: scopes.length, scopes, chain: chainOf(scopeOf(agent.ctx)) }
      } finally { probe.restore(); leases.forEach(lease => lease.dispose()) }
    } finally { await shutdown(ctx) }
  }
  const one = await measure(1), many = await measure(20)
  assert.equal(one.calls, one.chain.length, 'one change reads each view of its chain exactly once')
  assert.ok(many.calls <= many.chain.length * many.chain.length,
    `a change costs at most one read per affected view: ${many.calls} calls for ${many.chain.length} scopes`)
  assert.ok(Math.abs(many.calls - one.calls) <= 1,
    `cost must not grow with the publication count: ${one.calls} with 1 publication, ${many.calls} with 20`)
  assert.ok(one.scopes.every(scope => one.chain.includes(scope)), 'every read belongs to the changed chain')
  assert.ok(many.scopes.every(scope => many.chain.includes(scope)), 'every read belongs to the changed chain')
})

await test('a local registration does not scan entries on unrelated chains', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const writer = agentScope(ctx, 'writer'), bystander = agentScope(ctx, 'bystander')
    const bystanderLeases = await publish(bystander, 2, 'bystander_fixture')
    const writerScope = scopeOf(writer.ctx), bystanderScope = scopeOf(bystander.ctx)
    const probe = probeDefinitions(tools)
    try {
      probe.reset()
      // Every registration below is a local write attributed to the writer scope.
      const writerLeases = await publish(writer, 20, 'writer_fixture')
      const scopes = probe.scopes()
      try {
        assert.ok(scopes.every(scope => scope === writerScope || scope === undefined),
          `a writer-scope registration must only read its own chain, saw ${scopes.map(scope => scope === undefined ? 'global' : String(scope)).join(', ')}`)
        assert.equal(scopes.filter(scope => scope === bystanderScope).length, 0,
          'the bystander entry must not rebuild its view')
      } finally { writerLeases.forEach(lease => lease.dispose()) }
    } finally { probe.restore(); bystanderLeases.forEach(lease => lease.dispose()) }
  } finally { await shutdown(ctx) }
})

await test('unattributed changes converge in one merged pass per tick', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const agent = agentScope(ctx, 'merged')
    const leases = await publish(agent, 1, 'merge_fixture')
    const chain = chainOf(scopeOf(agent.ctx))
    const probe = probeDefinitions(tools)
    try {
      probe.reset()
      const undo = []
      for (let index = 0; index < 100; ++index) {
        undo.push(agent.ctx.get('tools').register(padding(`merge_padding_${index}`)))
      }
      assert.equal(probe.count(), 0, 'an unattributed change must not scan inside its dispatch')
      await new Promise(resolve => setImmediate(resolve))
      const calls = probe.count()
      assert.ok(calls >= chain.length && calls <= 2 * chain.length,
        `100 unattributed events must converge in one merged pass, saw ${calls} view reads`)
      undo.forEach(remove => remove())
      await new Promise(resolve => setImmediate(resolve))
    } finally { probe.restore(); leases.forEach(lease => lease.dispose()) }
  } finally { await shutdown(ctx) }
})

await test('a stale fallback rejects execution instead of serving the window', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const parent = agentScope(ctx, 'fallback-parent'), child = agentScope(ctx, 'fallback-child', parent)
    const lease = await acquire(child.ctx, child, 'stale_fallback', canonical)
    let dispatched = 0
    lease.grant(grantFor(child, async () => { ++dispatched; return { source: 'fallback' } }))
    const step = await prepareStep(ctx, child); steps.push(step)
    assert.ok(step.assembly.tools.some(tool => tool.name === 'stale_fallback'), 'the fallback is listed in the prepared step')
    const fallback = tools.get('stale_fallback', child)
    assert.ok(fallback, 'the fallback is the resolved definition before the source appears')
    const source = { ...canonical, name: 'stale_fallback', execute: async () => ({ source: 'ancestor' }) }
    const remove = parent.ctx.get('tools').register(source)
    // Same tick: the merged pass has not run and the captured step still
    // admits the fallback, so the reject must come from the fresh check.
    assert.equal(tools.executable('stale_fallback', child, step.toolSet), fallback)
    const result = await fallback.execute({}, { agent: child, toolSet: step.toolSet })
    assert.equal(result.status, 'rejected')
    assert.equal(result.error.code, 'PUBLICATION_IDENTITY_MISMATCH')
    assert.equal(dispatched, 0, 'the window must reject explicitly instead of running the fallback')
    assert.equal(tools.get('stale_fallback', child), source, 'the stale fallback is withdrawn')
    remove()
    await new Promise(resolve => setImmediate(resolve))
    lease.dispose()
  } finally { steps.forEach(step => step.dispose()); await shutdown(ctx) }
})

report('publication-scan')
