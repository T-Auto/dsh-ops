/**
 * DSH 0.2.3-alpha.3 is within the supported 0.2.3 host line. This suite
 * exercises its registered/callable contract and must remain in the release gate.
 *
 * End-to-end compatibility regression suite simulating DSH 0.2.3-alpha.3 `ToolsService`
 * (`registered`, `registrations.getAll`, `include` with cycle detection, `selectRoot`
 * for `PtcToolRegistry` vs `NativeToolRegistry`, `restrict({ deny })`, `toolStep`) and
 * Cordis 4.2 strict contexts across registrar, replacements, official-tool-hiding,
 * discovery, native, and ptc controllers.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createScope, scopeChainOf } from '@deepseek-ai/dsh-scope'
import { acquire, publishedDefinition } from '../lib/publication/registrar.js'
import { mountReplacements } from '../lib/publication/replacements.js'
import { apply as applyHideOfficial } from '../lib/official-tool-hiding.js'
import { mountPtc } from '../lib/publication/ptc.js'
import { mountNative } from '../lib/publication/native.js'
import { registerNativeProvider } from '../lib/publication/providers.js'
import { mountDiscovery } from '../lib/discovery/controller.js'
import { publicToolName } from '../lib/policy.js'
import { buildToolStepSnapshot, toolExecutable } from '../lib/host/tool-registry.js'
import { assert, test, report, waitFor } from './lib/harness.mjs'
import { legacyComponent } from './lib/legacy-component.mjs'

const assembleEvent = 'system-prompt/assemble'
const sections = (...names) => names.map(name => ({ name, text: name }))

// The fixture's systemPrompt returns canned data. Exercise the registered listeners
// with a distinct downstream result so returning the initial assembly cannot pass.
async function checkAssembly(ctx, host, agent, names, expected = names) {
  let scopeRead = false
  const context = { get scope() { scopeRead = true; return agent }, agent, toolStep: buildToolStepSnapshot(host.tools, agent) }
  let calls = 0
  const result = await ctx.waterfall(assembleEvent, { sections: [] }, context, async () => {
    ++calls
    return { sections: sections(...names), tools: host.tools.registrations.getAll(agent) }
  })
  assert.equal(calls, 1)
  assert.ok(scopeRead, 'the listener reads scope from the second argument')
  assert.deepEqual(result.sections, sections(...expected))
  return result
}

const makeTool = (name, value = { official: name }) => ({
  name,
  description: `fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => value,
})

function strictScopeCtx(inner, scopedTools) {
  return new Proxy(inner, {
    get(target, prop) {
      if (prop === 'tools') throw new Error('cannot get property "tools" without inject')
      if (prop === 'root') throw new Error('cannot get property "root" without inject')
      if (prop === 'get') return name => name === 'tools' ? scopedTools : target.get(name)
      if (prop === 'plugin') return (p, config) => target.plugin(
        typeof p === 'function'
          ? (child, cfg) => p(strictScopeCtx(child, scopedTools), cfg)
          : { ...p, apply: (child, cfg) => p.apply(strictScopeCtx(child, scopedTools), cfg) },
        config,
      )
      const val = Reflect.get(target, prop, target)
      return typeof val === 'function' ? val.bind(target) : val
    },
  })
}

function createAlpha3Host(ctx, { ptc = false } = {}) {
  const base = [] // { def, scope }
  const included = [] // { reg, scope }
  const restrictions = [] // { scope, deny: Set<string> }
  const runCodeDef = makeTool('run_code', { ran: 'run_code' })
  let rootMode = ptc
  let viewing = false

  const emitChange = scope => {
    try { ctx.emit('tools/change', scope ? { scope } : undefined) } catch {}
  }

  const deniedFor = (scope, ownerScope) => {
    if (!scope || ownerScope === scope) return false
    const chain = scopeChainOf(scope)
    return restrictions.some(r => (!r.scope || chain.includes(r.scope)) && r.deny)
  }

  const isDeniedInScope = (name, scope, ownerScope) => {
    if (!scope || ownerScope === scope) return false
    const chain = scopeChainOf(scope)
    return restrictions.some(r => (!r.scope || chain.includes(r.scope)) && r.deny.has(name))
  }

  const inScopeChain = (ownerScope, queryScope) => {
    if (ownerScope === undefined) return true
    if (queryScope === undefined) return false
    return scopeChainOf(queryScope).includes(ownerScope)
  }

  const guardViewing = () => {
    if (viewing) throw new Error('tool registry inclusion cycle reaches ctx.tools')
  }

  const collectAll = scope => {
    guardViewing()
    const out = []
    const byName = new Map()
    for (const item of base) {
      if (!inScopeChain(item.scope, scope) || isDeniedInScope(item.def.name, scope, item.scope)) continue
      byName.set(item.def.name, item.def)
    }
    for (const item of included) {
      if (!inScopeChain(item.scope, scope)) continue
      viewing = true
      try {
        for (const def of item.reg.getAll(scope)) {
          if (!isDeniedInScope(def.name, scope, item.scope)) byName.set(def.name, def)
        }
      } finally { viewing = false }
    }
    for (const def of byName.values()) out.push(def)
    return out
  }

  const ptcRoot = {
    renderSdk: () => '',
    declaredBy: step => Boolean(step?.declares?.(runCodeDef)),
    bindings: (scope, step) => {
      if (step && typeof step.declares === 'function' && !step.declares(runCodeDef)) return []
      return collectAll(scope)
    },
    binding: (name, scope, step) => {
      if (step && typeof step.declares === 'function' && !step.declares(runCodeDef)) return undefined
      return tools.registered(name, scope)
    },
  }
  const nativeRoot = {}

  const scopeOfCtx = scopeCtx => scopeCtx?.scope ?? scopeCtx

  const makeScopedView = (ownerScope) => ({
    register(def) {
      const rec = { def, scope: ownerScope }
      base.push(rec)
      emitChange(ownerScope)
      return () => { const i = base.indexOf(rec); if (i >= 0) { base.splice(i, 1); emitChange(ownerScope) } }
    },
    include(reg) {
      const rec = { reg, scope: ownerScope }
      included.push(rec)
      emitChange(ownerScope)
      return () => { const i = included.indexOf(rec); if (i >= 0) { included.splice(i, 1); emitChange(ownerScope) } }
    },
    restrict({ deny = [] }) {
      const rec = { scope: ownerScope, deny: new Set(deny) }
      restrictions.push(rec)
      emitChange(ownerScope)
      return () => { const i = restrictions.indexOf(rec); if (i >= 0) { restrictions.splice(i, 1); emitChange(ownerScope) } }
    },
    selectRoot: () => rootMode ? ptcRoot : nativeRoot,
    registered(name, scope) {
      guardViewing()
      const chain = scope ? scopeChainOf(scope) : []
      for (const layer of [...chain, undefined]) {
        for (const item of base) {
          if (item.scope === layer && item.def.name === name && !isDeniedInScope(name, scope, layer)) return item.def
        }
        for (const item of included) {
          if (item.scope !== layer) continue
          viewing = true
          try {
            const def = item.reg.get(name, scope)
            if (def && !isDeniedInScope(name, scope, layer)) return def
          } finally { viewing = false }
        }
      }
      return undefined
    },
    registrations: { getAll: scope => collectAll(scope) },
    get: (name, scope) => rootMode ? (name === 'run_code' ? runCodeDef : undefined) : tools.registered(name, scope),
    getAll: scope => rootMode ? [runCodeDef] : collectAll(scope),
    names: scope => {
      const own = new Set([
        ...base.filter(i => i.scope === scope).map(i => i.def.name),
        ...included.filter(i => i.scope === scope).flatMap(i => { viewing = true; try { return i.reg.getAll(scope).map(d => d.name) } finally { viewing = false } }),
      ])
      const restrictable = new Set(collectAll(scope).map(d => d.name).filter(n => !own.has(n)))
      return { restrictable, known: new Set(collectAll(scope).map(d => d.name)) }
    },
    guard: () => () => {},
  })

  const tools = {
    ...makeScopedView(undefined),
    forScope: scope => makeScopedView(scope),
    setPtc: next => { rootMode = next },
    runCodeDef,
  }
  return { tools, deniedFor }
}

function attachAgent(ctx, host, id, preset = 'ops-ptc') {
  const agent = { id, session: { id, mode: 'danger-full-access', header: { cwd: process.cwd(), agentPreset: preset } } }
  const scoped = createScope(ctx, agent)
  const scopedTools = host.tools.forScope(agent)
  agent.ctx = strictScopeCtx(scoped.ctx, scopedTools)
  return { agent, dispose: () => scoped.dispose() }
}

await test('registrar publishedDefinition tracks un-entitled alpha.3 conditional grants and enforces toolStep', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const host = createAlpha3Host(ctx, { ptc: true })
  ctx.provide('tools', host.tools)
  const { agent, dispose } = attachAgent(ctx, host, 'reg-a3')
  try {
    let entitled = false
    let syncPresent = true
    const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] } }
    const globName = publicToolName('glob')
    const lease = await acquire(ctx, undefined, globName, canonical)
    const revoke = lease.grant({
      consumer: {},
      agent,
      token: {},
      entitled: true,
      dispatch: async () => ({ status: 'completed', ok: true }),
      presentSync: () => entitled && syncPresent,
    })
    assert.equal(toolExecutable(host.tools, globName, agent), undefined, 'unselected binding is not admitted')
    assert.equal(host.tools.registered(globName, agent)?.name, globName, 'the public 0.3 registry keeps conditional identity readable')
    const liveDef = publishedDefinition(ctx, agent, globName)
    assert.ok(liveDef, 'publishedDefinition still locates the live conditional registration')

    entitled = true
    assert.equal(host.tools.registered(globName, agent), liveDef)
    const step = buildToolStepSnapshot(host.tools, agent)
    const res = await liveDef.execute({}, { agent, toolStep: step, signal: new AbortController().signal })
    assert.deepEqual(res, { status: 'completed', ok: true })
    const bad = await liveDef.execute({}, { agent, toolStep: { agent, declarations: [], declares: () => false }, signal: new AbortController().signal })
    assert.equal(bad.error.code, 'PUBLICATION_IDENTITY_MISMATCH')

    revoke()
    assert.equal(publishedDefinition(ctx, agent, globName), undefined)
    lease.dispose()
  } finally {
    await dispose()
    await ctx.fiber.dispose()
  }
})

await test('replacements hides glob/grep in alpha.3 on-demand PTC before ops_load_sdk via restrict + publishedDefinition', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const host = createAlpha3Host(ctx, { ptc: true })
  ctx.provide('tools', host.tools)
  ctx.provide('systemPrompt', {
    async assemble(context) {
      const isPtc = Boolean(context.toolStep?.declares?.(host.tools.runCodeDef))
      return {
        tools: isPtc ? [host.tools.runCodeDef] : host.tools.registrations.getAll(context.scope),
        sections: isPtc ? [{ name: 'tools:ptc-only', text: 'PTC' }] : [{ name: 'tool:read', text: 'read' }, { name: 'tool:glob', text: 'glob' }, { name: 'tool:grep', text: 'grep' }],
      }
    },
  })
  for (const name of ['read', 'glob', 'grep']) host.tools.register(makeTool(name))
  const { agent, dispose } = attachAgent(ctx, host, 'ptc-hide', 'ops-ptc')
  const agents = [agent]
  ctx.provide('agents', { list: () => agents })

  let keep = false
  const servableSet = new Set(['read_files', 'inspect_local_file', 'grep', 'glob'])
  const leases = []
  try {
    for (const [official, api, resident] of [
      ['read', 'inspect_local_file', true],
      ['glob', 'glob', false],
      ['grep', 'grep', false],
    ]) {
      const pubName = publicToolName(api)
      const { name: _n, execute, ...canonical } = makeTool(pubName)
      const lease = await acquire(agent.ctx, agent, pubName, canonical)
      lease.grant({
        consumer: {},
        agent,
        token: {},
        entitled: resident,
        dispatch: execute,
        presentSync: () => resident,
      })
      leases.push(lease)
    }

    await ctx.plugin(inner => mountReplacements(inner, {
      id: 'ops-ptc',
      targets: new Map([['read', publicToolName('inspect_local_file')], ['glob', publicToolName('glob')], ['grep', publicToolName('grep')]]),
      gate: { allows: () => true },
      keepOfficial: () => keep,
      ptc: { servable: () => servableSet, isPtc: async () => true },
    }))
    await ctx.serial('agent/created', { agent })
    await waitFor(() => host.tools.registered('glob', agent) === undefined && host.tools.registered('read', agent) === undefined,
      { timeoutMs: 3000, what: 'alpha.3 PTC replacements restrict read, glob, and grep even when glob/grep are unselected' })
    assert.equal(host.tools.registered(publicToolName('glob'), agent)?.name, publicToolName('glob'), 'the unselected conditional keeps its registration identity on the public 0.3 registry')
    assert.equal(toolExecutable(host.tools, publicToolName('glob'), agent), undefined, 'the unselected conditional is not admitted')
    assert.equal(host.tools.registered(publicToolName('inspect_local_file'), agent)?.name, publicToolName('inspect_local_file'))

    await checkAssembly(ctx, host, agent,
      ['before', 'tool:read', 'tools:ptc-only', 'tool:glob', 'middle', 'tool:grep', 'after'],
      ['before', 'tools:ptc-only', 'middle', 'after'])

    // Keep official tools -> restriction lifts cleanly.
    keep = true
    ctx.emit('tools/change', { scope: agent })
    await waitFor(() => host.tools.registered('read', agent) !== undefined && host.tools.registered('glob', agent) !== undefined,
      { timeoutMs: 3000, what: 'keepOfficial lifts alpha.3 restriction' })
  } finally {
    for (const l of leases) l.dispose()
    await dispose()
    await ctx.fiber.dispose()
  }
})

await test('official-tool-hiding works on alpha.3 without tools.schemas() or tools.executable()', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const host = createAlpha3Host(ctx, { ptc: false })
  ctx.provide('tools', host.tools)
  ctx.provide('systemPrompt', {
    async assemble(context) {
      return { tools: host.tools.registrations.getAll(context.scope), sections: [] }
    },
  })
  host.tools.register(makeTool('read'))
  const { agent, dispose } = attachAgent(ctx, host, 'hide-a3', 'standard')
  ctx.provide('agents', { list: () => [agent] })
  let stopProvider
  try {
    stopProvider = await registerNativeProvider(agent.ctx, [makeTool(publicToolName('inspect_local_file'))], def => agent.ctx.get('tools').register(def))
    await ctx.plugin(legacyComponent({ apply: applyHideOfficial }), { replaceTools: ['read'] })
    await ctx.serial('agent/created', { agent })
    await waitFor(() => host.tools.registered('read', agent) === undefined, { timeoutMs: 3000, what: 'hide-official restricts read on alpha.3' })
    const assembled = await checkAssembly(ctx, host, agent, ['before', 'provider', 'after'])
    assert.equal(assembled.tools.some(t => t.name === 'read'), false, 'assembled step omits hidden read')
    const denied = await ctx.serial('tools/pre-execute', { name: 'read', agent, toolStep: buildToolStepSnapshot(host.tools, agent) })
    assert.equal(denied.kind, 'deny')
  } finally {
    stopProvider?.()
    await dispose()
    await ctx.fiber.dispose()
  }
})

await test('ptc, native, and discovery controllers publish via include() + whenSync without cycles on alpha.3', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-a3-ctrl-'))
  const ctx = new Context(); ctx.logger.level = 0
  const host = createAlpha3Host(ctx, { ptc: true })
  const events = []
  ctx.on('tools/change', () => { events.push('tools/change') }, { global: true })
  ctx.provide('tools', host.tools)
  ctx.provide('ptcRuntime', { executionInstructions: 'Use inspect(value).' })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: dir, sessionId: 'ctrl' }) })
  ctx.provide('subprocess', { spawn: () => { throw new Error('unexpected spawn') } })
  ctx.provide('systemPrompt', {
    section: () => () => {},
    async assemble(context) {
      const step = context.toolStep
      const isPtc = Boolean(step?.declares?.(host.tools.runCodeDef))
      return {
        tools: isPtc ? [host.tools.runCodeDef] : host.tools.registrations.getAll(context.scope),
        sections: isPtc ? [{ name: 'tools:ptc-only', text: 'PTC' }, { name: 'dsh-ops:ptc-guidance', text: '' }] : [],
      }
    },
  })
  const ptcEntry = attachAgent(ctx, host, 'ptc-a3', 'ops-ptc')
  const nativeEntry = attachAgent(ctx, host, 'native-a3', 'standard')
  const agents = [ptcEntry.agent, nativeEntry.agent]
  ctx.provide('agents', { list: () => agents })

  try {
    await ctx.plugin(inner => { mountPtc(inner, { binaryPath: process.execPath, disclosurePolicy: 'on-demand' },
      { allows: a => a === ptcEntry.agent, resident: true, dynamic: true }) })
    await ctx.plugin(inner => { mountNative(inner, { binaryPath: process.execPath, required: true, denyCredentialReads: true, promptPolicy: true, extraGuidance: '' },
      { id: 'standard', tools: ['inspect_local_file', 'read_files'], section: 'standard', gate: { allows: a => a === nativeEntry.agent } }) })
    await ctx.plugin(inner => { mountDiscovery(inner, { binaryPath: process.execPath, enabled: true, allowedTools: ['grep'] },
      { allows: a => a === nativeEntry.agent, residentTools: () => [publicToolName('inspect_local_file'), publicToolName('read_files')] }) })

    await ctx.serial('agent/created', { agent: ptcEntry.agent })
    await waitFor(() => Boolean(host.tools.registered(publicToolName('load_sdk'), ptcEntry.agent)), { timeoutMs: 4000, what: 'alpha.3 ptc load_sdk registration' })
    // Check each callback independently: a pass-through from a sibling must not
    // hide a missing listener or one that ignores the assembly context.
    const listeners = ctx.events.dispatch('waterfall', [assembleEvent])
    assert.equal(listeners.length, 3, 'PTC, native and discovery each register one listener')
    const agent = nativeEntry.agent
    const step = buildToolStepSnapshot(host.tools, agent)
    const names = ['before', 'tools:ptc-only', 'after']
    for (const listener of listeners) {
      let read = false, calls = 0
      const context = {
        agent,
        get scope() { read = true; return agent },
        get toolStep() { read = true; return step },
      }
      const result = await listener({ sections: [] }, context, async () => {
        ++calls
        return { sections: sections(...names) }
      })
      assert.ok(read, 'listener consumes the second argument')
      assert.equal(calls, 1)
      assert.deepEqual(result.sections, sections(...names))
    }
    const loaderDef = host.tools.registered(publicToolName('load_sdk'), ptcEntry.agent)
    const loadResult = await loaderDef.execute({ tools: ['grep'] }, { agent: ptcEntry.agent, toolStep: buildToolStepSnapshot(host.tools, ptcEntry.agent), signal: new AbortController().signal })
    assert.equal(loadResult.status, 'completed')
    const countBefore = events.length
    await ctx.serial('session/event', ptcEntry.agent.session, { type: 'step/end' })
    assert.ok(host.tools.registered(publicToolName('grep'), ptcEntry.agent), 'step/end admits pending PTC API')
    assert.ok(events.length > countBefore, 'step/end emits tools/change after admission change')

    host.tools.setPtc(false)
    await ctx.serial('agent/created', { agent: nativeEntry.agent })
    await waitFor(() => Boolean(host.tools.registered(publicToolName('discover_tools'), nativeEntry.agent)),
      { timeoutMs: 4000, what: 'alpha.3 native + discovery registration' })
    assert.ok(host.tools.registered(publicToolName('read_files'), nativeEntry.agent))
  } finally {
    await ptcEntry.dispose()
    await nativeEntry.dispose()
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('publication on an unrecognizable tools service rejects with one named error, never an AggregateError', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  // Neither dialect: no registered/include (alpha.3) and no definitions/get (legacy).
  // Removing the named guard makes publication silently succeed here, on a surface
  // that can never admit the tool; the #1084 shape it replaces read
  // tools.definitions() directly and let finish() report the TypeError as
  // AggregateError('Publication lifecycle cleanup failed').
  ctx.provide('tools', { register: () => () => {} })
  const canonical = { description: 'fixture', parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] } }
  try {
    const outcome = await acquire(ctx, undefined, publicToolName('glob'), canonical).then(() => undefined, error => error)
    assert.ok(outcome instanceof Error, 'publication rejects on a host it cannot bridge')
    assert.equal(outcome instanceof AggregateError, false, 'the failure is not a lifecycle AggregateError')
    assert.match(outcome.message, /tools service is unavailable or incomplete/)
  } finally { await ctx.fiber.dispose() }
})

await test('Native replacement assembly rejects alpha.3 steps from another agent or scope', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const host = createAlpha3Host(ctx, { ptc: false })
  ctx.provide('tools', host.tools)
  const originalNames = ['before', 'tool:read', 'middle']
  const presentation = () => ({ tools: [], sections: sections(...originalNames) })
  ctx.provide('systemPrompt', { async assemble() { return presentation() } })
  const { agent, dispose } = attachAgent(ctx, host, 'replacement-step-agent', 'standard')
  const foreign = attachAgent(ctx, host, 'replacement-foreign-agent', 'standard')
  const foreignAgent = foreign.agent
  ctx.provide('agents', { list: () => [agent, foreignAgent] })
  const counterpart = publicToolName('inspect_local_file')
  const removeRead = host.tools.register(makeTool('read'))
  const removeCounterpart = host.tools.register(makeTool(counterpart))
  let replacementsFiber
  const assemble = context => ctx.waterfall(assembleEvent, presentation(), context, async () => presentation())
  try {
    replacementsFiber = await ctx.plugin(inner => mountReplacements(inner, {
      id: 'fixture', targets: new Map([['read', counterpart]]), gate: { allows: () => true }, keepOfficial: () => false,
    }))
    await new Promise(resolve => setImmediate(resolve))
    await ctx.serial('agent/created', { agent })
    await ctx.serial('agent/created', { agent: foreignAgent })
    await waitFor(() => host.tools.registered('read', agent) === undefined,
      { timeoutMs: 3000, what: 'alpha.3 Native replacement hides read in the target agent' })
    await waitFor(() => host.tools.registered('read', foreignAgent) === undefined,
      { timeoutMs: 3000, what: 'alpha.3 Native replacement hides read in the second agent' })

    const step = buildToolStepSnapshot(host.tools, agent)
    const foreignStep = buildToolStepSnapshot(host.tools, foreignAgent)
    assert.ok(step && foreignStep)
    assert.equal(step.agent, agent)
    assert.equal(foreignStep.agent, foreignAgent)
    for (const snapshot of [step, foreignStep]) {
      assert.equal(snapshot.declarations.some(def => def.name === 'read'), false, 'the snapshot is a replacement step')
      assert.equal(snapshot.declarations.some(def => def.name === counterpart), true, 'the snapshot admits the replacement')
    }

    const inspection = await assemble({ scope: agent })
    assert.deepEqual(inspection.sections.map(section => section.name), originalNames,
      'a registry inspection without a step keeps every host section')

    const foreignOwner = await assemble({ scope: agent, toolStep: foreignStep })
    assert.deepEqual(foreignOwner.sections.map(section => section.name), originalNames,
      'a step owned by another agent cannot retire this scope\'s guidance')
    assert.equal(foreignOwner.sections.find(section => section.name === 'tool:read').text, 'tool:read',
      'the official sentence stays intact instead of falling back to the global registry')

    const foreignScope = await assemble({ scope: foreignAgent, toolStep: step })
    assert.deepEqual(foreignScope.sections.map(section => section.name), originalNames,
      'a step resolved for another scope cannot retire this scope\'s guidance')

    const matching = await assemble({ scope: agent, toolStep: step })
    assert.deepEqual(matching.sections.map(section => section.name), [
      'before', 'dsh-ops:replaced-official:fixture', 'middle',
    ], 'the matching Native step retires its admitted replacement section in place')
    assert.match(matching.sections[1].text, new RegExp(`^Official read is hidden in this scope; call ${counterpart} instead`),
      'the note names the admitted counterpart, not a registry fallback')
  } finally {
    await replacementsFiber?.dispose()
    removeCounterpart(); removeRead(); await dispose(); await foreign.dispose()
    await ctx.fiber.dispose()
  }
})

report('alpha3-publication-compat')
