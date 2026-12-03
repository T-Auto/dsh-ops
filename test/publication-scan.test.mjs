/** A tools/change dispatch must read each live view once, not once per publication (#1104). */
import { createScope, scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { acquire } from '../lib/publication/registrar.js'
import { withToolChange } from '../lib/publication/changes.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { probeDefinitions } from './lib/publication-scan-probe.mjs'
import { assert, test, report } from './lib/harness.mjs'

const canonical = { description: 'Scan fixture', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] } }
const agentScope = (ctx, id) => {
  const agent = { id, session: { id } }
  agent.ctx = createScope(ctx, agent).ctx
  return agent
}
const grantFor = agent => ({ consumer: {}, agent, token: {}, entitled: true, dispatch: async () => ({}) })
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

report('publication-scan')
