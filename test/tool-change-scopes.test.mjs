/** A host that names the changed scope must not cost every live session a probe. */
import { prepareStep } from './lib/executor.mjs'
import { createScope } from '@deepseek-ai/dsh-scope'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import * as discoveryModule from '../lib/discovery/index.js'
import { legacyComponent } from './lib/legacy-component.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import { isPresentationProbe } from '../lib/publication/presentation.js'
import { assert, test, report, wait, withTempDir } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { isRegistryHost } from './lib/tools-service.mjs'

const discovery = legacyComponent(discoveryModule)

const liveCount = 4

requireWorker('tool-change-scopes')
await test('a host-attributed tools/change probes only the named scope, while a bare one stays conservative', () => withTempDir('tool-change-scopes', async dir => {
  const { ctx } = await bootHost()
  try {
    await ctx.plugin(Subprocess)
    await ctx.plugin(Sandbox, {})
    await ctx.plugin(inner => inner.provide('sandboxPolicy', {
      resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: session.header.cwd, sessionId: session.id }),
    }))
    await ctx.plugin(discovery, { binaryPath: WORKER, required: true })
    await new Promise(resolve => setImmediate(resolve))

    const prompt = ctx.get('systemPrompt'), assemble = prompt.assemble.bind(prompt)
    const probes = new Map()
    prompt.assemble = context => {
      if (isPresentationProbe(context)) probes.set(context.scope, (probes.get(context.scope) ?? 0) + 1)
      return assemble(context)
    }
    const tools = ctx.get('tools')
    if (isRegistryHost(tools) && typeof tools.getAll === 'function') {
      const getAll = tools.getAll.bind(tools)
      tools.getAll = scope => {
        if (scope !== undefined) probes.set(scope, (probes.get(scope) ?? 0) + 1)
        return getAll(scope)
      }
    }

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
