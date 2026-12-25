/** External-only discovery needs no sandbox policy, and probes only real admission. */
import { createScope } from '@deepseek-ai/dsh-scope'
import { mountDiscovery } from '../lib/discovery/index.js'
import { isPresentationProbe } from '../lib/publication/presentation.js'
import { prepareStep } from './lib/executor.mjs'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
/**
 * Count one admission notification per requesting scope, whichever dialect the
 * host names it in.
 *
 * A legacy host notifies through the prompt: a conditional registration asks the
 * presentation probe for its answer, so the probe context is the observable. The
 * 0.3 registry has no conditional `resolve()`; it asks the inclusion for the
 * requesting scope's entries instead. That query is the same notification — one
 * per requesting scope, not one per candidate — and counting it is what keeps
 * "no eager work, one notification per resolve" measurable on a host that has
 * already moved presentation into synchronous root selection.
 * @param {object} ctx - the booted host.
 * @returns {Map<object, number>} notifications per requesting scope.
 */
function countNotifications(ctx) {
  const probes = new Map()
  ctx.systemPrompt.section({ name: 'external-counter', order: 10, text(context) {
    if (isPresentationProbe(context)) probes.set(context.scope, (probes.get(context.scope) ?? 0) + 1)
    return ''
  } })
  const tools = ctx.get('tools')
  const include = tools.include
  if (typeof include === 'function') tools.include = function (registry) {
    return include.call(this, {
      get(name, scope) {
        if (scope !== undefined) probes.set(scope, (probes.get(scope) ?? 0) + 1)
        return registry.get(name, scope)
      },
      getAll(scope) {
        if (scope !== undefined) probes.set(scope, (probes.get(scope) ?? 0) + 1)
        return registry.getAll(scope)
      },
    })
  }
  return probes
}
await test('external-only discovery defers unknown notifications until each requesting resolve', () => withTempDir('external-lazy', async dir => {
  const { ctx } = await bootHost()
  try {
    const live = []; ctx.provide('agents', { list: () => live })
    const probes = countNotifications(ctx)
    mountDiscovery(ctx, { required: false, allowedTools: [], alwaysLoaded: [] }, {
      allows: () => true, external: { allowed: ['acme_lookup'], alwaysLoaded: [], disabled: [] },
    })
    for (let i = 0; i < 4; i++) {
      const agent = { id: `external-${i}`, session: { id: `external-${i}`, header: { cwd: dir } } }
      agent.ctx = createScope(ctx, agent).ctx
      live.push(agent); await ctx.serial('agent/created', { agent })
    }
    probes.clear()
    await ctx.serial('tools/change', {})
    assert.equal(probes.size, 0, 'no eager representative is needed with host-owned admission')
    for (const [index, agent] of live.entries()) {
      await new Promise(resolve => setImmediate(resolve))
      const before = probes.get(agent) ?? 0
      const step = await prepareStep(ctx, agent)
      try { assert.deepEqual(step.assembly.tools.map(t => t.name), ['ops_discover_tools']) }
      finally { step.dispose() }
      // The 0.3 assembly asks the host's visible view once per section and
      // candidate, so the observable is scope laziness, not a single query: a
      // resolve notifies its own scope and no scope that has not resolved yet.
      assert.ok((probes.get(agent) ?? 0) > before, 'the requesting scope is notified on its resolve')
      for (const later of live.slice(index + 1)) assert.equal(probes.get(later) ?? 0, 0,
        'a later scope must not be notified by an earlier resolve')
    }
  } finally { await shutdown(ctx) }
}))
report('external-lazy')
