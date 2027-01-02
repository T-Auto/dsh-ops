/**
 * DSH 0.3 native publication contract for the release gate.
 *
 * The target host line is `>=0.3.0-rc.1 <0.3.1-0`. Publication is exercised
 * through the real tools service and the real PTC root: conditional grants,
 * scope restrictions, provider publication and the named rejection of an
 * incomplete tools service. It never runs a worker and never skips by platform.
 */
import { createScope } from '@deepseek-ai/dsh-scope'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { bootHost, mountExecutionHost, shutdown } from './lib/host.mjs'
import { assert, test, report, waitFor } from './lib/harness.mjs'
import { publicToolName } from '../lib/policy.js'
import { acquire, publishedDefinition } from '../lib/publication/registrar.js'
import { mountReplacements } from '../lib/publication/replacements.js'
import { registerNativeProvider } from '../lib/publication/providers.js'
import { buildToolStepSnapshot, isPtcScopeSync, sameOfferedDefinition, toolExecutable, toolLookup } from '../lib/host/tool-registry.js'

const tool = name => ({
  name,
  description: `fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({ ran: name }),
})

async function mint(ctx, id) {
  const agent = { id, session: { id, header: { cwd: process.cwd() } } }
  let scope
  const fiber = await ctx.plugin({ name: 'mint', inject: ['tools', 'systemPrompt'], apply(inner) { scope = createScope(inner, agent) } })
  agent.ctx = scope.ctx
  return { agent, dispose: async () => { await scope.dispose(); await fiber.dispose() } }
}

function mountPtcRoot(ctx) {
  return new PtcToolRegistry(ctx, { name: 'run_code', host: 'bound' }).mountRoot()
}

await test('native providers publish and withdraw an owned definition on the 0.3 registry', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'native-provider-owner')
  try {
    const counterpart = tool(publicToolName('inspect_local_file'))
    const stop = await registerNativeProvider(owner.agent.ctx, [counterpart],
      definition => owner.agent.ctx.get('tools').register(definition))
    assert.equal(toolLookup(tools, counterpart.name, owner.agent), counterpart)
    assert.equal(toolLookup(tools, counterpart.name), undefined, 'the provider publishes only in its own scope')
    stop()
    assert.equal(toolLookup(tools, counterpart.name, owner.agent), undefined)
  } finally {
    await owner.dispose()
    await shutdown(ctx)
  }
})

await test('published definitions track conditional grants and enforce the captured 0.3 step', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'published-grant-owner')
  let lift
  let lease
  try {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    lift = mountPtcRoot(owner.agent.ctx)
    let entitled = false
    const syncPresent = true
    const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] } }
    const name = publicToolName('glob')
    lease = await acquire(ctx, undefined, name, canonical)
    const revoke = lease.grant({
      consumer: {},
      agent: owner.agent,
      token: {},
      entitled: true,
      dispatch: async () => ({ status: 'completed', ok: true }),
      presentSync: () => entitled && syncPresent,
    })

    assert.equal(toolExecutable(tools, name, owner.agent), undefined, 'an unselected PTC binding is not admitted without a step')
    assert.equal(toolLookup(tools, name, owner.agent)?.name, name, 'the 0.3 registry keeps conditional identity readable')
    const liveDefinition = publishedDefinition(ctx, owner.agent, name)
    assert.ok(liveDefinition, 'the registrar still locates the live conditional definition')

    entitled = true
    assert.equal(toolLookup(tools, name, owner.agent), liveDefinition)
    const step = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(step)
    const result = await liveDefinition.execute({}, { agent: owner.agent, toolStep: step, signal: new AbortController().signal })
    assert.deepEqual(result, { status: 'completed', ok: true })
    const rejected = await liveDefinition.execute({}, {
      agent: owner.agent,
      toolStep: { agent: owner.agent, declarations: [], declares: () => false },
      signal: new AbortController().signal,
    })
    assert.equal(rejected.error.code, 'PUBLICATION_IDENTITY_MISMATCH')

    revoke()
    assert.equal(publishedDefinition(ctx, owner.agent, name), undefined)
    lease.dispose()
    lease = undefined
  } finally {
    lease?.dispose()
    lift?.()
    await owner.dispose()
    await shutdown(ctx)
  }
})

await test('synchronous admission reads only synchronous presentation predicates', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'sync-admission-owner')
  const outsider = await mint(ctx, 'sync-admission-outsider')
  const leases = []
  try {
    const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] } }
    const publish = async (api, grant) => {
      const name = publicToolName(api)
      const lease = await acquire(ctx, undefined, name, canonical)
      leases.push(lease)
      const revoke = lease.grant({ consumer: {}, agent: owner.agent, token: {}, entitled: true,
        dispatch: async () => ({ ran: name }), ...grant })
      return { name, lease, revoke }
    }

    let admitted = false, syncCalls = 0, asyncCalls = 0
    const paired = await publish('glob', {
      present: async () => { ++asyncCalls; return true },
      presentSync: () => { ++syncCalls; return admitted },
    })
    assert.equal(toolExecutable(tools, paired.name, owner.agent), undefined,
      'the explicit synchronous verdict denies admission')
    assert.equal(syncCalls, 1)
    assert.equal(asyncCalls, 0, 'admission must not start an asynchronous presentation')
    assert.equal(toolExecutable(tools, paired.name, outsider.agent), undefined,
      'another agent never inherits the admission')
    assert.equal(syncCalls, 1, 'a non-owning scope is rejected before presentation runs')

    admitted = true
    assert.equal(toolExecutable(tools, paired.name, owner.agent)?.name, paired.name,
      'the explicit synchronous verdict admits the definition')
    assert.equal(syncCalls, 2)
    assert.equal(asyncCalls, 0, 'an allowed admission must not run the asynchronous predicate')
    const live = publishedDefinition(ctx, owner.agent, paired.name)
    const step = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(live && step)
    const result = await live.execute({}, { agent: owner.agent, toolStep: step, signal: new AbortController().signal })
    assert.deepEqual(result, { ran: paired.name }, 'asynchronous dispatch semantics are preserved')
    assert.equal(asyncCalls, 0, 'dispatch never consults the asynchronous presentation predicate')

    const syncVisible = await publish('grep', { present: () => admitted })
    assert.equal(toolExecutable(tools, syncVisible.name, owner.agent)?.name, syncVisible.name,
      'a pure synchronous present predicate remains a valid admission test')

    const unconditional = await publish('inspect_local_file', {})
    assert.equal(toolExecutable(tools, unconditional.name, owner.agent)?.name, unconditional.name,
      'no presentation predicate remains unconditional admission')

    let asyncOnlyCalls = 0
    const asyncOnly = await publish('stat', {
      present: async () => { ++asyncOnlyCalls; return true },
    })
    assert.equal(toolExecutable(tools, asyncOnly.name, owner.agent), undefined,
      'an asynchronous present without an explicit synchronous verdict is not admissible')
    assert.equal(asyncOnlyCalls, 0, 'an inadmissible asynchronous predicate is never invoked to judge it')

    let conflictCalls = 0
    const revokeConflict = paired.lease.grant({ consumer: {}, agent: owner.agent, token: {}, entitled: true,
      dispatch: async () => ({ ran: 'conflicting-dispatch' }),
      presentSync: () => { ++conflictCalls; return true } })
    assert.equal(toolExecutable(tools, paired.name, owner.agent), undefined,
      'conflicting dispatch grants withdraw admission')
    assert.equal(conflictCalls, 0, 'the conflict is rejected before any presentation predicate runs')
    revokeConflict()
    assert.equal(toolExecutable(tools, paired.name, owner.agent)?.name, paired.name,
      'removing the conflicting grant restores the sole admission')
    assert.equal(conflictCalls, 0)

    paired.revoke()
    assert.equal(toolExecutable(tools, paired.name, owner.agent), undefined, 'revocation withdraws admission')
    assert.equal(asyncCalls, 0, 'revocation does not consult the asynchronous predicate')
  } finally {
    for (const lease of leases) lease.dispose()
    await outsider.dispose()
    await owner.dispose()
    await shutdown(ctx)
  }
})

await test('an execution host over a Native root admits wrapped published definitions and rejects revoked or foreign ones', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'native-host-owner')
  const outsider = await mint(ctx, 'native-host-outsider')
  let liftHost
  let lease
  try {
    liftHost = mountExecutionHost(owner.agent.ctx)
    const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] } }
    const name = publicToolName('status')
    lease = await acquire(owner.agent.ctx, owner.agent, name, canonical)
    let dispatchCalls = 0
    const revoke = lease.grant({
      consumer: {},
      agent: owner.agent,
      token: {},
      entitled: true,
      dispatch: async () => { ++dispatchCalls; return { status: 'completed', ok: true } },
      presentSync: activationScope => activationScope === owner.agent,
    })

    const step = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(step)
    const offered = tools.get(name, owner.agent)
    const live = publishedDefinition(ctx, owner.agent, name)
    assert.ok(offered && live, 'both wrapped offered copy and registered definition exist')
    assert.notEqual(offered, live, 'native execution host wraps the registered definition in a copy')
    assert.equal(offered.origin, live, 'wrapped copy traces back to the registered definition via origin')
    assert.equal(step.declares(offered), true)
    assert.equal(step.declares(live), false)
    assert.equal(sameOfferedDefinition(offered, live), true)
    assert.equal(sameOfferedDefinition(live, live), true)
    const nested = Object.create(offered, { origin: { value: offered } })
    assert.equal(sameOfferedDefinition(nested, live), true)
    const cyclic = { name: 'cycle' }
    cyclic.origin = cyclic
    assert.equal(sameOfferedDefinition(cyclic, live), false)

    const result = await offered.execute({}, { agent: owner.agent, toolStep: step, signal: new AbortController().signal })
    assert.deepEqual(result, { status: 'completed', ok: true })
    assert.equal(dispatchCalls, 1, 'wrapped native execution-host call dispatches once')

    // Outsider step or undeclared foreign step must still be rejected.
    const outsiderStep = buildToolStepSnapshot(tools, outsider.agent)
    const deniedOutsider = await offered.execute({}, { agent: outsider.agent, toolStep: outsiderStep, signal: new AbortController().signal })
    assert.equal(deniedOutsider.status, 'rejected')
    assert.equal(deniedOutsider.error.code, 'PUBLICATION_IDENTITY_MISMATCH')
    assert.equal(dispatchCalls, 1)

    // After revocation, the old captured step that declared the wrapped copy must no longer dispatch.
    revoke()
    const rejectedAfterRevoke = await offered.execute({}, { agent: owner.agent, toolStep: step, signal: new AbortController().signal })
    assert.equal(rejectedAfterRevoke.status, 'rejected')
    assert.equal(rejectedAfterRevoke.error.code, 'PUBLICATION_IDENTITY_MISMATCH')
    assert.equal(dispatchCalls, 1)
  } finally {
    lease?.dispose()
    liftHost?.()
    await outsider.dispose()
    await owner.dispose()
    await shutdown(ctx)
  }
})

await test('an execution host over a PTC root admits a published binding without synchronous reentry', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'host-publication-owner')
  let liftRoot
  let liftHost
  let lease
  try {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    liftRoot = mountPtcRoot(owner.agent.ctx)
    liftHost = mountExecutionHost(owner.agent.ctx)
    const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] } }
    const name = publicToolName('glob')
    lease = await acquire(owner.agent.ctx, owner.agent, name, canonical)
    let admitted = false
    let dispatchCalls = 0
    let admissionCalls = 0
    let ptcVerdicts = 0
    let presenting = false
    let reentered = false
    const revoke = lease.grant({
      consumer: {},
      agent: owner.agent,
      token: {},
      entitled: true,
      dispatch: async () => { ++dispatchCalls; return { status: 'completed', ok: true } },
      presentSync: activationScope => {
        ++admissionCalls
        if (presenting) { reentered = true; return false }
        presenting = true
        try {
          if (activationScope !== owner.agent || !admitted) return false
          const verdict = isPtcScopeSync(tools, activationScope) === true
          if (verdict) ++ptcVerdicts
          return verdict
        } finally { presenting = false }
      },
    })

    const before = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(before)
    assert.equal(toolExecutable(tools, name, owner.agent, before), undefined,
      'an unselected PTC binding is not admitted by the captured host step')
    assert.equal(toolExecutable(tools, name, owner.agent), undefined,
      'the host-wrapped PTC root exposes bindings only through an admitted step')

    admitted = true
    const step = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(step)
    assert.equal(step.agent, owner.agent)
    const entries = tools.getAll(owner.agent)
    assert.equal(entries.length, 1, 'the host-wrapped PTC root still offers only its program entry')
    const program = entries[0]
    assert.ok(program.origin, 'the execution host offers a derived program copy')
    assert.notEqual(program.origin, program)
    assert.equal(step.declares(program), true, 'the captured step declares the offered program copy')
    assert.equal(step.declares(program.origin), false, 'the root program entry is not the step identity')

    const live = publishedDefinition(ctx, owner.agent, name)
    assert.ok(live, 'the registrar locates its live definition under the execution host')
    assert.equal(toolLookup(tools, name, owner.agent), live, 'the host keeps the published registration identity')
    assert.equal(toolExecutable(tools, name, owner.agent, step), live,
      'the captured step admits the published binding through the host-wrapped PTC root')

    const result = await live.execute({}, { agent: owner.agent, toolStep: step, signal: new AbortController().signal })
    assert.deepEqual(result, { status: 'completed', ok: true })
    assert.equal(dispatchCalls, 1, 'a normal admitted call dispatches exactly once')
    assert.ok(admissionCalls > 0, 'synchronous admission consulted the real PTC scope predicate')
    assert.ok(ptcVerdicts > 0, 'the admission predicate read the real host-wrapped PTC root as PTC')
    assert.equal(reentered, false, 'synchronous admission never re-enters itself')

    revoke()
    assert.equal(publishedDefinition(ctx, owner.agent, name), undefined)
    assert.equal(toolExecutable(tools, name, owner.agent, step), undefined,
      'the same old step no longer admits the withdrawn definition')
    const rejected = await live.execute({}, {
      agent: owner.agent,
      toolStep: step,
      signal: new AbortController().signal,
    })
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.error.code, 'PUBLICATION_IDENTITY_MISMATCH')
    assert.equal(rejected.error.effectState, 'none')
    assert.equal(dispatchCalls, 1, 'a rejected call after revocation never dispatches')
    assert.equal(reentered, false, 'revocation does not introduce synchronous reentry')
  } finally {
    lease?.dispose()
    liftHost?.()
    liftRoot?.()
    await owner.dispose()
    await shutdown(ctx)
  }
})

await test('replacements mask official tools through a 0.3 scope restriction while PTC counterparts are conditional', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'replacement-owner')
  const agents = [owner.agent]
  ctx.provide('agents', { list: () => agents })
  ctx.provide('ptcRuntime', { language: 'typescript' })
  let lift
  let replacements
  const leases = []
  try {
    lift = mountPtcRoot(owner.agent.ctx)
    for (const official of ['read', 'glob', 'grep']) ctx.tools.register(tool(official))
    let keep = false
    const servable = new Set(['read_files', 'inspect_local_file', 'grep', 'glob'])
    for (const [api, resident] of [['inspect_local_file', true], ['glob', false], ['grep', false]]) {
      const pubName = publicToolName(api)
      const { name: _name, execute, ...canonical } = tool(pubName)
      const lease = await acquire(owner.agent.ctx, owner.agent, pubName, canonical)
      lease.grant({ consumer: {}, agent: owner.agent, token: {}, entitled: resident, dispatch: execute, presentSync: () => resident })
      leases.push(lease)
    }
    const declared = agent => agent === owner.agent
      ? [publicToolName('inspect_local_file'), publicToolName('glob'), publicToolName('grep')]
        .map(name => publishedDefinition(ctx, owner.agent, name))
        .filter(definition => definition !== undefined)
      : []
    replacements = await ctx.plugin(inner => mountReplacements(inner, {
      id: 'native-publication-fixture',
      targets: new Map([
        ['read', publicToolName('inspect_local_file')],
        ['glob', publicToolName('glob')],
        ['grep', publicToolName('grep')],
      ]),
      gate: { allows: () => true },
      keepOfficial: () => keep,
      ptc: { servable: () => servable, isPtc: async () => true, declared },
    }))
    await new Promise(resolve => setImmediate(resolve))
    await ctx.serial('agent/created', { agent: owner.agent })
    await waitFor(() => toolLookup(tools, 'glob', owner.agent) === undefined
      && toolLookup(tools, 'read', owner.agent) === undefined, {
      timeoutMs: 3000,
      what: 'PTC replacements restrict read, glob and grep even while glob/grep are unselected',
    })

    assert.equal(toolLookup(tools, publicToolName('glob'), owner.agent)?.name, publicToolName('glob'),
      'the unselected conditional keeps its registration identity')
    assert.equal(toolExecutable(tools, publicToolName('glob'), owner.agent), undefined,
      'the unselected conditional is not admitted without a step')
    assert.equal(toolLookup(tools, publicToolName('inspect_local_file'), owner.agent)?.name,
      publicToolName('inspect_local_file'))
    assert.deepEqual(declared(owner.agent).map(definition => definition.name),
      [publicToolName('inspect_local_file'), publicToolName('glob'), publicToolName('grep')],
      'the PTC fixture declares the live definitions, not an empty placeholder')
    assert.deepEqual(declared({ id: 'other-agent' }), [], 'declared definitions are scoped to their agent')

    const sections = (...names) => names.map(name => ({ name, text: name }))
    const assemble = async () => {
      let scopeRead = false
      const context = {
        get scope() { scopeRead = true; return owner.agent },
        agent: owner.agent,
        toolStep: buildToolStepSnapshot(tools, owner.agent),
      }
      let calls = 0
      const result = await ctx.waterfall('system-prompt/assemble', { sections: [] }, context, async () => {
        ++calls
        return {
          sections: sections('before', 'tool:read', 'tools:ptc-only', 'tool:glob', 'middle', 'tool:grep', 'after'),
          tools: tools.getAll(owner.agent),
        }
      })
      assert.equal(calls, 1)
      assert.equal(scopeRead, true)
      return result
    }
    const matched = await assemble()
    assert.deepEqual(matched.sections.map(section => section.name), ['before', 'tools:ptc-only', 'middle', 'after'])

    keep = true
    ctx.emit('tools/change', { scope: owner.agent })
    await waitFor(() => toolLookup(tools, 'read', owner.agent) !== undefined
      && toolLookup(tools, 'glob', owner.agent) !== undefined, {
      timeoutMs: 3000,
      what: 'keepOfficial lifts the 0.3 scope restriction',
    })
  } finally {
    await replacements?.dispose?.()
    for (const lease of leases) lease.dispose()
    lift?.()
    await owner.dispose()
    await shutdown(ctx)
  }
})

await test('publication rejects an unrecognizable tools service with one named error', async () => {
  const { ctx } = await bootHost({ withTools: false })
  try {
    ctx.provide('tools', { register: () => () => {} })
    const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] } }
    const outcome = await acquire(ctx, undefined, publicToolName('glob'), canonical).then(() => undefined, error => error)
    assert.ok(outcome instanceof Error, 'publication rejects a service it cannot publish through')
    assert.equal(outcome instanceof AggregateError, false, 'the failure is not a lifecycle AggregateError')
    assert.match(outcome.message, /tools service is unavailable or incomplete/)
  } finally { await shutdown(ctx) }
})

report('native-publication')
