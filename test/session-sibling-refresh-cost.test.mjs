/** Opening one session must not rebuild the tool table once per already-open session (#1301). */
import { createScope } from '@deepseek-ai/dsh-scope'
import { acquire } from '../lib/publication/registrar.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { countDefinitionReads, lookupOf } from './lib/tools-service.mjs'
import { assert, test, report } from './lib/harness.mjs'

const canonical = { description: 'Sibling fixture', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] } }
const agentScope = (ctx, id) => {
  const agent = { id, session: { id } }
  agent.ctx = createScope(ctx, agent).ctx
  return agent
}
const grantFor = agent => ({ consumer: {}, agent, token: {}, entitled: true, dispatch: async () => ({}) })
const settle = async () => { for (let i = 0; i < 6; ++i) await new Promise(resolve => setImmediate(resolve)) }

await test('adding one session rebuilds the table a bounded number of times and preserves sibling tools', async () => {
  const { ctx, tools } = await bootHost()
  const leases = []
  try {
    const open = Array.from({ length: 12 }, (_, i) => agentScope(ctx, `s${i}`))
    for (const agent of open) {
      const lease = await acquire(agent.ctx, agent, 'sibling_probe', canonical)
      lease.grant(grantFor(agent))
      leases.push(lease)
    }
    await settle()
    const added = agentScope(ctx, 'added')
    const counter = countDefinitionReads(tools)
    const lease = await acquire(added.ctx, added, 'sibling_probe', canonical)
    leases.push(lease)
    lease.grant(grantFor(added))
    await settle()
    counter.restore()

    assert.ok(lookupOf(tools, 'sibling_probe', added), 'the added session sees the published tool')
    for (const agent of open) assert.ok(lookupOf(tools, 'sibling_probe', agent), `sibling ${agent.id} keeps the tool`)
    assert.ok(counter.calls() <= 8,
      `opening one session must not rebuild the table once per open session (got ${counter.calls()} rebuilds for 12 open sessions)`)
  } finally {
    for (const lease of leases) lease.dispose()
    await shutdown(ctx)
  }
})

report('session-sibling-refresh-cost')
