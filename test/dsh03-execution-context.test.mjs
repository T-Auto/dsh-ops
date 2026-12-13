/** DSH 0.3 carries the model step and the parent execution in new shapes. */
import { createScope } from '@deepseek-ai/dsh-scope'
import { mountReplacements } from '../lib/publication/replacements.js'
import { acquire } from '../lib/publication/registrar.js'
import { OFFICIAL_REPLACEMENTS } from '../lib/official-tool-catalog.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { prepareStep } from './lib/executor.mjs'
import { assert, test, report } from './lib/harness.mjs'

const targets = new Map(Object.entries(OFFICIAL_REPLACEMENTS))
const tool = name => ({ name, description: `fixture ${name}`, parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ran: name }) })

/**
 * One real registry with the official replacements registered and their OPS
 * counterparts published after the fixture starts. The prompt is a synthetic
 * presentation so the assertion reads the waterfall's own retirement decision
 * rather than the host's section rendering.
 */
async function fixture(body) {
  const { ctx, tools } = await bootHost()
  const agent = { id: 'dsh03-step', session: { id: 'dsh03-step' } }
  agent.ctx = createScope(ctx, agent).ctx
  const live = []
  ctx.provide('agents', { list: () => live })
  const officials = new Map([...targets.keys()].map(name => [name, tool(name)]))
  for (const [name, definition] of officials) tools.register(definition)
  await ctx.plugin({ apply(inner) {
    mountReplacements(inner, { id: 'dsh03-step', targets, gate: { allows: () => true }, keepOfficial: () => false })
  } })
  const leases = []
  const publish = async () => {
    for (const name of targets.values()) {
      const { execute, name: _name, ...canonical } = tool(name)
      const lease = await acquire(ctx, undefined, name, canonical)
      lease.grant({ consumer: {}, agent, token: {}, entitled: true, dispatch: execute, present: () => true })
      leases.push(lease)
    }
  }
  try {
    // Cordis inject callbacks load scope helpers asynchronously, outside plugin readiness.
    await new Promise(resolve => setImmediate(resolve))
    live.push(agent)
    await ctx.serial('agent/created', { agent })
    await body({ ctx, tools, agent, officials, publish })
  } finally { leases.forEach(lease => lease.dispose()); await shutdown(ctx) }
}

const presentation = () => ({
  tools: [],
  sections: [
    { name: 'tool:read', text: 'Read a file with the read tool.' },
    { name: 'dsh-ops:fixture', text: '' },
  ],
})

const assemble = (ctx, agent, context) => {
  const base = presentation()
  return ctx.waterfall('system-prompt/assemble', base, { scope: agent, agent, ...context }, async () => base)
}
const retired = result => result.sections.every(section => section.name !== 'tool:read')
const replacementNote = result => result.sections.find(section => section.name.startsWith('dsh-ops:replaced-official'))

await test('the 0.3 toolStep carries the same step admission as the legacy toolSet', () => fixture(async ({ ctx, agent, publish }) => {
  const before = await prepareStep(ctx, agent)
  try {
    assert.ok(before.assembly.tools.some(item => item.name === 'read'), 'the fixture starts with the official reader admitted')
    await publish()
    const after = await prepareStep(ctx, agent)
    try {
      assert.ok(!after.assembly.tools.some(item => item.name === 'read'), 'the published counterpart hides the official reader')
      for (const [field, context] of [
        ['toolStep', { toolStep: after.toolSet }],
        ['toolSet', { toolSet: after.toolSet }],
      ]) {
        const result = await assemble(ctx, agent, context)
        assert.equal(retired(result), true, `the ${field} carrier retires the admitted official section`)
        assert.match(replacementNote(result)?.text ?? '', /call ops_inspect_local_file instead/, `the ${field} note names the counterpart`)
      }
      // 0.3 takes precedence when a host bridges both fields: the held pre-publication
      // step still admits `read`, so reading `toolSet` first would keep the dead pointer.
      const bridged = await assemble(ctx, agent, { toolStep: after.toolSet, toolSet: before.toolSet })
      assert.equal(retired(bridged), true, 'toolStep wins over a stale toolSet')
      // No step evidence means a registry inspection, not a model step: retire nothing.
      const inspection = await assemble(ctx, agent, {})
      assert.equal(retired(inspection), false, 'an assembly without a step retires nothing')
      assert.equal(replacementNote(inspection), undefined)
    } finally { after.dispose() }
  } finally { before.dispose() }
}))

report('dsh03-execution-context')
