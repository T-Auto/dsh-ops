/** A host that names the changed scope must not cost every live session a probe. */
import { prepareStep } from './lib/executor.mjs'
import { createScope } from '@deepseek-ai/dsh-scope'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import * as discoveryModule from '../lib/discovery/index.js'
import { legacyComponent } from './lib/legacy-component.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import { isPresentationProbe } from '../lib/presentation.js'
import { assert, test, report, wait, withTempDir } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'

const discovery = legacyComponent(discoveryModule)

const liveCount = 4
/**
 * Count one admission probe per requesting scope, in whichever dialect the host
 * names it. A legacy host asks the presentation probe; the 0.3 registry retired
 * that probe and asks the conditional inclusion for the requesting scope's
 * entries instead, which is the same notification — one per requesting scope,
 * never one per candidate.
 * @param {object} ctx - the booted host.
 * @returns {Map<object, number>} probes per requesting scope.
 */
function countProbes(ctx) {
  const probes = new Map()
  const bump = scope => probes.set(scope, (probes.get(scope) ?? 0) + 1)
  const prompt = ctx.get('systemPrompt'), assemble = prompt.assemble.bind(prompt)
  prompt.assemble = context => {
    if (isPresentationProbe(context)) bump(context.scope)
    return assemble(context)
  }
  const tools = ctx.get('tools')
  const include = tools.include
  if (typeof include === 'function') tools.include = function (registry) {
    return include.call(this, {
      get(name, scope) {
        // A per-name identity read is the registered view (`registered()`), not an
        // admission query: the host asks it for every candidate it already knows,
        // so counting it would measure registry traffic instead of this step's one
        // admission notification.
        return registry.get(name, scope)
      },
      getAll(scope) {
        if (scope !== undefined) bump(scope)
        return registry.getAll(scope)
      },
    })
  }
  return probes
}

requireWorker('tool-change-scopes')
await test('a host-attributed tools/change probes only the named scope, while a bare one stays conservative', () => withTempDir('tool-change-scopes', async dir => {
  const { ctx } = await bootHost()
  try {
    await ctx.plugin(Subprocess)
    await ctx.plugin(Sandbox, {})
    await ctx.plugin(inner => inner.provide('sandboxPolicy', {
      resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: session.header.cwd, sessionId: session.id }),
    }))
    const probes = countProbes(ctx)
    await ctx.plugin(discovery, { binaryPath: WORKER, required: true })
    await new Promise(resolve => setImmediate(resolve))

    const makeAgent = id => ({ id, session: { id, mode: 'danger-full-access', header: { cwd: dir } } })
    const live = []
    for (let index = 0; index < liveCount; index += 1) {
      const agent = makeAgent(`live-${index}`)
      agent.ctx = createScope(ctx, agent).ctx
      await ctx.serial('agent/created', { agent, source: 'startup' })
      await wait(60)
      live.push(agent)
    }
    const fresh = makeAgent('fresh')
    fresh.ctx = createScope(ctx, fresh).ctx
    await ctx.serial('agent/created', { agent: fresh, source: 'create' })
    await wait(200)

    const liveProbes = () => live.reduce((sum, agent) => sum + (probes.get(agent) ?? 0), 0)

    // A host that names the changed scope: only that scope may be re-probed.
    probes.clear()
    await ctx.serial('tools/change', { scope: fresh })
    await wait(250)
    assert.equal(liveProbes(), 0, 'a scope-attributed change must not re-probe sibling sessions')

    // A host that names nothing: every scope may have moved, so the cached verdicts
    // are all invalidated, but only one representative session pays a probe now.
    probes.clear()
    await ctx.serial('tools/change', {})
    await wait(250)
    assert.equal(liveProbes(), 0, 'unknown notifications do not eagerly traverse sessions')

    // A named scope that sits on no tracked session's chain still means the registry
    // moved. Dropping it would leave every cached verdict standing on a registry that
    // already changed, so it must fall back to the conservative path.
    probes.clear()
    const stranger = makeAgent('stranger')
    await ctx.serial('tools/change', { scope: stranger })
    await wait(250)
    assert.equal(liveProbes(), 0, 'unknown scope notification remains lazy')
    const step = await prepareStep(ctx, live[0])
    try { assert.ok(step.assembly.tools.some(t => t.name === 'ops_discover_tools')) } finally { step.dispose() }
    assert.equal(liveProbes(), 1, 'only an actual resolve pays its admission probe')

  } finally { await shutdown(ctx) }
}))

report('tool-change-scopes')
