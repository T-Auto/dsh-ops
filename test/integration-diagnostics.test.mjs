import { integration, registerNativeCapability, diagnose } from 'dsh-ops/integration'
import path from 'node:path'
import { createScope } from '@deepseek-ai/dsh-scope'
import { bootHost, shutdown, scopedToolNames } from './lib/host.mjs'
import { definitionNamesOf } from './lib/tools-service.mjs'
import { assert, test, report, waitFor, withTempDir } from './lib/harness.mjs'
import { executeCall, prepareStep } from './lib/executor.mjs'
const dispatch = async (ctx, request) => {
  const step = await prepareStep(ctx, request.agent)
  try { return await executeCall(ctx, { ...request, toolSet: step.toolSet }) }
  finally { step.dispose() }
}
await test('diagnostics distinguishes unselected, unavailable and ready publication states', () => withTempDir('diagnostics', async cwd => {
  const { ctx } = await bootHost()
  try {
    const agent = { id: 'diag', session: { id: 'diag', mode: 'read-only', header: { cwd, agentPreset: 'diag-preset' } } }
    await ctx.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent).ctx } })
    const unselected = await diagnose(ctx, agent)
    assert.equal(unselected.state, 'not-selected')
    assert.equal(unselected.runtimeVersion, 'unknown', 'a development dependency is not the running host version')
    await ctx.plugin(integration({ preset: 'diag-preset', profile: 'discovery', allowedTools: [], externalTools: ['diag_lookup'], externalAlwaysLoaded: ['diag_lookup'] }))
    const unavailable = await diagnose(ctx, agent)
    assert.equal(unavailable.external[0].state, 'unavailable')
    await registerNativeCapability(ctx, { search: 'diagnostic lookup', authorize: () => true, definition: {
      name: 'diag_lookup', description: 'Diagnostic lookup.', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ok: true }),
    } })
    await ctx.serial('agent/created', { agent })
    await waitFor(() => scopedToolNames(ctx, agent).includes('diag_lookup'))
    const result = await dispatch(ctx, { agent, name: 'ops_status', arguments: {}, callId: 'diag', signal: new AbortController().signal })
    assert.equal(result.isError, false); assert.equal(result.value.external[0].state, 'active')
    const ready = await diagnose(ctx, agent)
    assert.equal(ready.state, 'ready'); assert.equal(ready.external[0].state, 'active')
    assert.equal(scopedToolNames(ctx, agent).includes('diag_lookup'), true)
    const retained = ctx.get('tools').get('ops_status', agent)
    await ctx.serial('agent/disposed', { agent })
    assert.equal((await retained.execute({}, { agent })).status, 'rejected')
  } finally { await shutdown(ctx) }
}))
/** Capture host warnings without replacing the registry or the logger sink. */
function warningsFrom(ctx) {
  const warnings = []
  ctx.logger.exporter({
    levels: { default: 4 },
    export(message) { if (message.type === 'warn') warnings.push(message.args.join(' ')) },
  })
  return warnings
}
/** How many live registrations of `ops_status` this agent's scope exposes. */
const statusCount = (ctx, agent) => definitionNamesOf(ctx.get('tools'), agent).filter(name => name === 'ops_status').length
await test('ops_status survives two preset handoffs as one reused registration', () => withTempDir('diagnostics-handoff', async cwd => {
  const { ctx } = await bootHost()
  try {
    const warnings = warningsFrom(ctx)
    const agents = []; ctx.provide('agents', { list: () => agents })
    ctx.provide('agentPresets', { composedPreset: () => undefined })
    // Mounted in this order so `handoff-one` is the nearest owning row at start.
    await ctx.plugin(integration({ preset: 'handoff-two', profile: 'discovery', allowedTools: [] }))
    await ctx.plugin(integration({ preset: 'handoff-one', profile: 'discovery', allowedTools: [] }))
    const agent = { id: 'handoff', session: { id: 'handoff', mode: 'read-only', header: { cwd, agentPreset: 'handoff-one' } } }
    await ctx.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent).ctx } })
    agents.push(agent); await ctx.serial('agent/created', { agent })
    const call = callId => dispatch(ctx, { agent, name: 'ops_status', arguments: {}, callId, signal: new AbortController().signal })
    const handoff = async preset => {
      agent.session.header.agentPreset = preset
      await ctx.serial('session/event', agent.session, { type: 'agent-preset/selected' })
    }
    await waitFor(() => statusCount(ctx, agent) === 1, { what: 'the first ops_status publication' })
    const opening = await call('opening')
    assert.equal(opening.isError, false)
    assert.equal(opening.value.preset, 'handoff-one', 'the nearest owning row serves the first diagnosis')
    const first = ctx.get('tools').get('ops_status', agent)
    // A model step admitted before the handoff keeps the definition it saw.
    const admitted = await prepareStep(ctx, agent)
    try {
      await handoff('handoff-two')
      await waitFor(async () => {
        const served = await call('second')
        return served.isError === false && served.value.preset === 'handoff-two'
      }, { what: 'the handoff-two row serving ops_status' })
      assert.equal(statusCount(ctx, agent), 1, 'a handoff leaves exactly one ops_status registration')
      assert.notEqual(ctx.get('tools').get('ops_status', agent), undefined)
      // The outgoing row must not keep answering: a call routed through the step
      // admitted before the handoff either rejects (the definition rotated) or
      // reports the new owner — it can never report the retired preset.
      const stale = await executeCall(ctx, { agent, name: 'ops_status', arguments: {}, callId: 'stale',
        signal: new AbortController().signal, toolSet: admitted.toolSet })
      assert.ok(stale.isError === true || stale.value.preset === 'handoff-two', 'a pre-handoff step never serves the retired row')
    } finally { admitted.dispose() }
    await handoff('handoff-one')
    await waitFor(async () => {
      const served = await call('third')
      return served.isError === false && served.value.preset === 'handoff-one'
    }, { what: 'the handoff-one row serving ops_status again' })
    assert.equal(statusCount(ctx, agent), 1, 'the second handoff also leaves exactly one registration')
    const second = ctx.get('tools').get('ops_status', agent)
    assert.notEqual(second, undefined)
    // Leaving both rows withdraws the publication instead of stranding the last row.
    await handoff('handoff-retired')
    await waitFor(() => statusCount(ctx, agent) === 0, { timeoutMs: 10_000, what: 'the withdrawn ops_status publication' })
    assert.equal((await call('retired')).isError, true, 'a scope no row owns no longer answers ops_status')
    assert.equal((await first.execute({}, { agent })).status, 'rejected', 'the first row entry cannot execute after both handoffs')
    assert.equal((await second.execute({}, { agent })).status, 'rejected', 'the second row entry cannot execute after both handoffs')
    assert.deepEqual(warnings.filter(message => /diagnostics|already|duplicate/i.test(message)), [], 'no row reports a duplicate or failed publication')
  } finally { await shutdown(ctx) }
}))
await test('built-in discovery diagnoses missing runtime and missing scoped publication', () => withTempDir('diag-discovery', async cwd => {
  const { ctx } = await bootHost()
  try {
    const agents = []; ctx.provide('agents', { list: () => agents })
    ctx.provide('agentPresets', { composedPreset: () => undefined })
    await ctx.plugin(integration({ preset: 'broken-discovery', profile: 'discovery', binaryPath: path.join(cwd, 'missing-worker') }))
    const agent = { id: 'broken', session: { id: 'broken', mode: 'read-only', header: { cwd, agentPreset: 'broken-discovery' } } }
    await ctx.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent).ctx } })
    agents.push(agent); await ctx.serial('agent/created', { agent })
    const result = await diagnose(ctx, agent)
    assert.equal(result.state, 'degraded')
    assert.ok(result.issues.some(row => row.code === 'RUNTIME_UNAVAILABLE'))
    assert.ok(result.issues.some(row => row.code === 'HOST_SERVICE_UNAVAILABLE'))
    assert.ok(result.issues.some(row => row.code === 'PUBLICATION_UNAVAILABLE'))
  } finally { await shutdown(ctx) }
}))
await test('shell diagnostics require host authority and visible scoped bash publication', () => withTempDir('diag-shell', async cwd => {
  const { ctx } = await bootHost()
  try {
    ctx.provide('agentPresets', { composedPreset: () => undefined })
    await ctx.plugin(integration({ preset: 'shell-diag', profile: 'shell', bashPath: process.execPath }))
    const agent = { id: 'shell', session: { id: 'shell', mode: 'danger-full-access', header: { cwd, agentPreset: 'shell-diag' } } }
    await ctx.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent).ctx } })
    await ctx.serial('agent/created', { agent })
    const result = await diagnose(ctx, agent)
    assert.equal(result.state, 'degraded')
    assert.ok(result.issues.some(row => row.code === 'HOST_SERVICE_UNAVAILABLE'))
    assert.ok(result.issues.some(row => row.code === 'PUBLICATION_UNAVAILABLE'))
  } finally { await shutdown(ctx) }
}))
await test('external-only diagnostics need no worker and distinguish pending from active', () => withTempDir('diag-pending', async cwd => {
  const { ctx } = await bootHost()
  try {
    ctx.provide('agentPresets', { composedPreset: () => undefined })
    await ctx.plugin(integration({ preset: 'pending-diag', profile: 'discovery', allowedTools: [], externalTools: ['pending_lookup'] }))
    await registerNativeCapability(ctx, { search: 'pending lookup', authorize: () => true, definition: {
      name: 'pending_lookup', description: 'Lookup.', parameters: { type: 'object' },
      output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}),
    } })
    const agent = { id: 'pending', session: { id: 'pending', mode: 'read-only', header: { cwd, agentPreset: 'pending-diag' } } }
    await ctx.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent).ctx } })
    await ctx.serial('agent/created', { agent })
    assert.equal((await diagnose(ctx, agent)).external[0].state, 'available')
    await dispatch(ctx, { agent, name: 'ops_discover_tools', arguments: { query: 'select:pending_lookup' }, callId: 'select', signal: new AbortController().signal })
    const pending = await diagnose(ctx, agent)
    assert.equal(pending.state, 'ready'); assert.equal(pending.external[0].state, 'pending')
    await ctx.serial('session/event', agent.session, { type: 'step/end' })
    await ctx.get('systemPrompt').assemble({ scope: agent, agent })
    assert.equal((await diagnose(ctx, agent)).external[0].state, 'active')
  } finally { await shutdown(ctx) }
}))
/**
 * A publication is shared with the agents below the agent that published it.
 *
 * `acquire` routes a descendant to its ancestor's single definition, and any
 * grant rotates that definition outside step preparation. Admitting a descendant
 * would therefore retire the definition an ancestor's earlier step already holds,
 * so the row serves the outermost covered agent of a scope chain only. This
 * asserts both halves: the ancestor's admitted step keeps working after a
 * descendant appears, and the chain never grows a second registration.
 */
await test('a descendant agent never retires the ancestor step that already holds ops_status', () => withTempDir('diagnostics-descendant', async cwd => {
  const { ctx } = await bootHost()
  try {
    const agents = []; ctx.provide('agents', { list: () => agents })
    ctx.provide('agentPresets', { composedPreset: () => undefined })
    await ctx.plugin(integration({ preset: 'chain-one', profile: 'discovery', allowedTools: [] }))
    const parent = { id: 'chain-parent', session: { id: 'chain-parent', mode: 'read-only', header: { cwd, agentPreset: 'chain-one' } } }
    await ctx.plugin({ inject: ['tools'], apply(inner) { parent.ctx = createScope(inner, parent).ctx } })
    agents.push(parent); await ctx.serial('agent/created', { agent: parent })
    await waitFor(() => statusCount(ctx, parent) === 1, { what: 'the ancestor ops_status publication' })
    const step = await prepareStep(ctx, parent)
    try {
      // The descendant is created while the ancestor's step is still admitted.
      const child = { id: 'chain-child', session: { id: 'chain-child', mode: 'read-only', header: { cwd, agentPreset: 'chain-one' } } }
      await parent.ctx.plugin({ inject: ['tools'], apply(inner) { child.ctx = createScope(inner, child, { parent }).ctx } })
      agents.push(child); await ctx.serial('agent/created', { agent: child })
      const served = await executeCall(ctx, { agent: parent, name: 'ops_status', arguments: {}, callId: 'ancestor-step',
        signal: new AbortController().signal, toolSet: step.toolSet })
      assert.equal(served.isError, false, 'a descendant agent never retires the definition its ancestor already admitted')
      assert.equal(served.value.preset, 'chain-one')
      assert.equal(statusCount(ctx, parent), 1, 'the ancestor keeps exactly one registration')
      assert.ok(statusCount(ctx, child) <= 1, 'a descendant scope inherits the registration instead of adding one')
      assert.equal(statusCount(ctx, child), 1)
    } finally { step.dispose() }
  } finally { await shutdown(ctx) }
}))
report('integration-diagnostics')
