/**
 * Creating one session must not re-resolve authority for every already-live session (#1143).
 *
 * The suite drives the real Cordis host, the real tool registry and `mountSessionBash`.
 * It does not need the native worker: the scenario only publishes `ops_bash` and counts the
 * authority lookups caused by creating the 13th session after twelve are live.
 *
 * Negative control: with the pre-fix reconcile scanning every entry on `agent/created`,
 * the 13th creation resolves `sandboxPolicy` once per live session (13 lookups, 12 of which
 * name the already-live sessions) and this test fails. It must pass without that scan.
 */
import { createScope } from '@deepseek-ai/dsh-scope'
import { mountSessionBash } from '../lib/session-shells.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { assert, test, report, TEST_HOME } from './lib/harness.mjs'

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }
const LIVE = 12

/** Boot the real host with the authority services the bash row resolves through. */
async function setup() {
  const host = await bootHost()
  const agents = []
  const resolved = []
  host.ctx.provide('agents', { list: () => agents })
  await host.ctx.plugin(inner => {
    inner.provide('subprocess', { spawn() { throw new Error('the cost test must not execute tools') } })
    inner.provide('sandboxPolicy', { resolve: ({ session }) => {
      resolved.push(session.id)
      return { mode: session.mode, workspaceRoot: TEST_HOME }
    } })
  })
  await host.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
    mountSessionBash(inner, { publishBashTool: true }, { bash: { available: true, file: process.execPath, source: 'explicit' } })
  } })
  return { ...host, agents, resolved }
}

/** Bind a real session to a fresh agent the way the host creates one. */
function mint(ctx, session) {
  const agent = { id: session.id, session }
  agent.ctx = createScope(ctx, agent).ctx
  return agent
}

await test('the 13th session creation does not re-resolve authority for the 12 live sessions (#1143)', async () => {
  const { ctx, tools, agents, resolved } = await setup()
  try {
    const create = async index => {
      const session = { id: 'create-cost-' + index, mode: 'danger-full-access' }
      const agent = mint(ctx, session)
      agents.push(agent)
      await ctx.serial('agent/created', { agent })
      await flush()
      return agent
    }
    for (let i = 0; i < LIVE; i++) await create(i)
    const oldIds = new Set(agents.map(agent => agent.session.id))
    const before = resolved.length
    const thirteenth = await create(LIVE)
    const during = resolved.slice(before)
    const relooked = during.filter(id => oldIds.has(id))
    assert.deepEqual(relooked, [],
      'creating one session must not re-resolve the authority of the already-live sessions')
    assert.ok(during.length <= 2,
      'creating the 13th session resolves authority a bounded number of times, not once per live session: ' + during.length)
    assert.ok(tools.get('ops_bash', thirteenth), 'the new session still receives its bash layer')
    for (const older of agents.slice(0, LIVE)) {
      assert.ok(tools.get('ops_bash', older), 'narrowing the reconcile must not clear an older bash layer: ' + older.id)
    }
  } finally { await shutdown(ctx) }
})

report('session-create-cost')
