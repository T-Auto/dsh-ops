/**
 * DSH 0.3 native tool-registration contract for the release gate.
 *
 * The target host line is `>=0.3.0-rc.1 <0.3.1-0`. This suite selects the real
 * `NativeToolRegistry` / `PtcToolRegistry` roots and reads the live tools
 * service through `lib/host/tool-registry.js`; it has no legacy host branch and
 * cannot skip on a platform.
 */
import { createScope } from '@deepseek-ai/dsh-scope'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { bootHost, mountExecutionHost, shutdown } from './lib/host.mjs'
import { assert, test, report } from './lib/harness.mjs'
import { publicToolName } from '../lib/policy.js'
import {
  assertToolsService,
  buildToolStepSnapshot,
  executionToolStep,
  isPtcScopeSync,
  registerConditional,
  toolDefinitions,
  toolExecutable,
  toolLookup,
  toolNameView,
  toolRestrictableNames,
} from '../lib/host/tool-registry.js'
import { inspectPresentation, activationIsPtc, isNativePresentation, isPresentationProbe } from '../lib/publication/presentation.js'

const tool = (name, extra = {}) => ({
  name,
  description: `fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({ ok: name }),
  ...extra,
})

async function mint(ctx, id) {
  const agent = { id, session: { id, header: { cwd: process.cwd() } } }
  let scope
  const fiber = await ctx.plugin({ name: 'mint', inject: ['tools', 'systemPrompt'], apply(inner) { scope = createScope(inner, agent) } })
  agent.ctx = scope.ctx
  return { agent, dispose: async () => { await scope.dispose(); await fiber.dispose() } }
}

function mountPtcRoot(ctx) {
  const root = new PtcToolRegistry(ctx, { name: 'run_code', host: 'bound' })
  return root.mountRoot()
}

await test('native and PTC roots are selected synchronously through the real 0.3 registries', async () => {
  const { ctx: nativeCtx, tools: nativeTools } = await bootHost()
  try {
    for (const reader of ['resolve', 'definitions', 'schemas', 'executable']) {
      assert.equal(typeof nativeTools[reader], 'undefined', `the 0.3 tools service must not expose legacy ${reader}()`)
    }
    const { agent, dispose } = await mint(nativeCtx, 'native-root-agent')
    try {
      assert.equal(isPtcScopeSync(nativeTools, agent), false)
      const root = nativeTools.selectRoot(agent)
      assert.ok(root, 'a native scope selects its root synchronously')
      assert.equal(typeof root.renderSdk, 'undefined', 'a native root carries no PTC SDK renderer')
    } finally { await dispose() }
  } finally { await shutdown(nativeCtx) }

  const { ctx: ptcCtx, tools: ptcTools } = await bootHost()
  try {
    const { agent, dispose } = await mint(ptcCtx, 'ptc-root-agent')
    let lift
    try {
      ptcCtx.provide('ptcRuntime', { language: 'typescript' })
      lift = mountPtcRoot(agent.ctx)
      assert.equal(isPtcScopeSync(ptcTools, agent), true)
      const entries = ptcTools.getAll(agent)
      assert.equal(entries.length, 1, 'a PTC root declares only its program entry')
      assert.equal(entries[0].name, 'run_code')
      const captured = buildToolStepSnapshot(ptcTools, agent)
      assert.ok(captured && captured.declares(entries[0]))
      assert.equal(executionToolStep({ toolStep: captured }), captured)
    } finally { lift?.(); await dispose() }
  } finally { await shutdown(ptcCtx) }
})

for (const mode of ['native', 'ptc']) await test(`conditional ${mode} registrations stay per-scope and keep registered identity separate from admission`, async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, `conditional-${mode}-owner`)
  const sibling = await mint(ctx, `conditional-${mode}-sibling`)
  let lift
  try {
    if (mode === 'ptc') {
      ctx.provide('ptcRuntime', { language: 'typescript' })
      lift = mountPtcRoot(owner.agent.ctx)
    }
    const conditionalName = publicToolName('read_files')
    const definition = tool(conditionalName)
    let active = false
    const undo = registerConditional(tools, definition, {
      whenSync: scope => active && scope === owner.agent,
    })

    // Registered identity stays readable while the definition is not admitted.
    assert.equal(toolLookup(tools, conditionalName, owner.agent), definition)
    assert.equal(toolDefinitions(tools, owner.agent).some(item => item.name === conditionalName), true)
    assert.equal(toolExecutable(tools, conditionalName, owner.agent), undefined)
    assert.equal(tools.getAll(owner.agent).some(item => item.name === conditionalName), false)
    assert.equal(toolExecutable(tools, conditionalName, sibling.agent), undefined, 'a sibling scope cannot admit the conditional binding')

    active = true
    const admitted = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(admitted)
    const declared = tools.getAll(owner.agent)
    assert.ok(declared.some(item => admitted.declares(item)), 'the captured step declares the selected root entries')
    assert.equal(toolExecutable(tools, conditionalName, owner.agent, admitted), definition)
    if (mode === 'native') assert.equal(toolExecutable(tools, conditionalName, owner.agent), definition)
    else assert.equal(toolExecutable(tools, conditionalName, owner.agent), undefined, 'a PTC root admits bindings only through a step')

    const stale = { agent: owner.agent, declarations: [], declares: () => false }
    assert.equal(toolExecutable(tools, conditionalName, owner.agent, stale), undefined, 'a stale step cannot adopt a later binding')
    assert.deepEqual(toolDefinitions(tools, owner.agent, stale), [])

    active = false
    assert.equal(toolLookup(tools, conditionalName, owner.agent), definition)
    assert.equal(toolExecutable(tools, conditionalName, owner.agent), undefined)
    assert.equal(toolExecutable(tools, conditionalName, owner.agent, admitted), definition,
      'a captured step keeps the admission it snapshotted while it is in flight')

    undo()
    assert.equal(toolLookup(tools, conditionalName, owner.agent), undefined)
    assert.equal(toolDefinitions(tools, owner.agent).some(item => item.name === conditionalName), false)
  } finally {
    lift?.()
    await owner.dispose()
    await sibling.dispose()
    await shutdown(ctx)
  }
})

await test('an execution host keeps the offered native entry as the step identity', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'host-native-owner')
  const sibling = await mint(ctx, 'host-native-sibling')
  try {
    const definition = tool('host_native')
    const removeDefinition = ctx.tools.register(definition)
    const beforeHost = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(beforeHost?.declares(definition))
    assert.equal(toolExecutable(tools, definition.name, owner.agent, beforeHost), definition,
      'the ordinary native root admits its registered definition')
    const liftHost = mountExecutionHost(owner.agent.ctx)
    try {
      const offered = tools.getAll(owner.agent).find(item => item.name === definition.name)
      assert.ok(offered)
      assert.notEqual(offered, definition, 'the execution host offers a derived copy')
      assert.equal(offered.origin, definition, 'origin names the root definition, not the step identity')
      const step = buildToolStepSnapshot(tools, owner.agent)
      assert.ok(step)
      assert.equal(step.declares(offered), true)
      assert.equal(step.declares(definition), false, 'a step admits its offered copy, never its origin')
      assert.equal(toolExecutable(tools, definition.name, owner.agent, step), offered)
      assert.deepEqual(toolDefinitions(tools, owner.agent, step).map(item => item.name), [definition.name])
      assert.equal(toolExecutable(tools, definition.name, owner.agent, beforeHost), undefined,
        'a step captured before the host selection cannot adopt the offered copy')
      assert.equal(toolExecutable(tools, definition.name, sibling.agent, step), undefined,
        'a step never applies to another agent')
      const restriction = owner.agent.ctx.tools.restrict({ deny: [definition.name] })
      try {
        assert.equal(toolExecutable(tools, definition.name, owner.agent, step), undefined,
          'a masked inherited tool is not executable')
        assert.deepEqual(toolDefinitions(tools, owner.agent, step), [],
          'a masked inherited tool leaves the captured projection')
      } finally { restriction() }
      assert.equal(toolExecutable(tools, definition.name, owner.agent, step), offered)
      removeDefinition()
      assert.equal(toolExecutable(tools, definition.name, owner.agent, step), undefined)
      assert.deepEqual(toolDefinitions(tools, owner.agent, step), [])
    } finally { liftHost() }
  } finally {
    await owner.dispose()
    await sibling.dispose()
    await shutdown(ctx)
  }
})

await test('an execution host over a PTC root keeps its program entry and pins bindings to the step', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'host-ptc-owner')
  const sibling = await mint(ctx, 'host-ptc-sibling')
  let liftRoot
  try {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    const binding = tool(publicToolName('read_files'))
    const removeBinding = ctx.tools.register(binding)
    const beforePtc = buildToolStepSnapshot(tools, owner.agent)
    liftRoot = mountPtcRoot(owner.agent.ctx)
    const direct = buildToolStepSnapshot(tools, owner.agent)
    const directProgram = tools.getAll(owner.agent)[0]
    assert.ok(direct && directProgram)
    assert.equal(toolExecutable(tools, directProgram.name, owner.agent, direct), directProgram,
      'the ordinary PTC root admits its program entry')
    assert.equal(toolExecutable(tools, binding.name, owner.agent, direct), binding,
      'the ordinary PTC root admits its declared binding')
    const liftHost = mountExecutionHost(owner.agent.ctx)
    try {
      const entries = tools.getAll(owner.agent)
      assert.equal(entries.length, 1, 'the execution host still offers only the program entry')
      const program = entries[0]
      assert.ok(program.origin, 'the host rewrites the program entry as a copy')
      assert.notEqual(program.origin, program)
      const step = buildToolStepSnapshot(tools, owner.agent)
      assert.ok(step)
      assert.equal(step.declares(program), true)
      assert.equal(step.declares(program.origin), false, 'origin identity is not step identity')
      assert.equal(toolExecutable(tools, program.name, owner.agent, step), program)
      assert.equal(toolExecutable(tools, program.name, owner.agent, direct), undefined,
        'a PTC step captured before the host selection cannot adopt the program copy')
      assert.equal(toolExecutable(tools, binding.name, owner.agent, step), binding,
        'the host-wrapped PTC root still exposes its bindings to the declared step')
      assert.deepEqual(toolDefinitions(tools, owner.agent, step).map(item => item.name), [binding.name],
        'the step projection lists bindings, not the model-only program entry')
      assert.equal(toolExecutable(tools, binding.name, owner.agent, beforePtc), undefined,
        'a step captured before the PTC root cannot adopt its bindings')
      assert.equal(toolExecutable(tools, binding.name, sibling.agent, step), undefined,
        'a PTC step never applies to another scope')
      const restriction = owner.agent.ctx.tools.restrict({ deny: [binding.name] })
      try {
        assert.equal(toolExecutable(tools, binding.name, owner.agent, step), undefined,
          'a masked inherited binding is not executable')
        assert.deepEqual(toolDefinitions(tools, owner.agent, step), [],
          'a masked inherited binding leaves the host-wrapped projection')
      } finally { restriction() }
      assert.equal(toolExecutable(tools, binding.name, owner.agent, step), binding)
      removeBinding()
      assert.equal(toolExecutable(tools, binding.name, owner.agent, step), undefined)
      assert.deepEqual(toolDefinitions(tools, owner.agent, step), [])
    } finally { liftHost() }
  } finally {
    liftRoot?.()
    await owner.dispose()
    await sibling.dispose()
    await shutdown(ctx)
  }
})

await test('an execution host over a PTC root admits conditional bindings only under current scope admission', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'host-conditional-ptc-owner')
  const sibling = await mint(ctx, 'host-conditional-ptc-sibling')
  let liftRoot
  let liftHost
  let liftBinding
  let liftSibling
  try {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    liftRoot = mountPtcRoot(owner.agent.ctx)
    const beforeHost = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(beforeHost)
    liftHost = mountExecutionHost(owner.agent.ctx)
    const name = publicToolName('read_files')
    const binding = tool(name)
    const siblingBinding = tool(name)
    liftSibling = sibling.agent.ctx.tools.register(siblingBinding)
    let admitted = false
    let activationCalls = 0
    let ptcVerdicts = 0
    let deciding = false
    let reentered = false
    liftBinding = registerConditional(owner.agent.ctx.tools, binding, {
      whenSync: scope => {
        ++activationCalls
        if (deciding) { reentered = true; return false }
        deciding = true
        try {
          if (scope !== owner.agent || !admitted) return false
          const verdict = isPtcScopeSync(tools, scope)
          assert.equal(typeof verdict, 'boolean', 'the synchronous predicate resolves to a boolean')
          if (verdict) ++ptcVerdicts
          return verdict
        } finally { deciding = false }
      },
    })

    const entries = tools.getAll(owner.agent)
    assert.equal(entries.length, 1, 'the execution host still offers only the PTC program entry')
    const program = entries[0]
    assert.ok(program.origin)
    assert.notEqual(program.origin, program)
    assert.equal(beforeHost.declares(program.origin), true, 'the pre-host step declared the original program entry')
    assert.equal(beforeHost.declares(program), false, 'the host copy has the same name but a different identity')
    assert.equal(toolExecutable(tools, program.name, owner.agent, beforeHost), undefined,
      'a step captured before the host cannot execute the offered program copy')

    const blocked = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(blocked)
    assert.equal(blocked.declares(program), true, 'the host step declares the offered program copy')
    assert.equal(blocked.declares(program.origin), false, 'origin identity is not step identity')
    assert.equal(toolLookup(tools, name, owner.agent), binding,
      'the conditional binding stays registered while the scope does not admit it')
    assert.deepEqual(toolDefinitions(tools, owner.agent, blocked).map(item => item.name), [],
      'the captured step projection omits a binding the current scope does not admit')
    assert.equal(toolExecutable(tools, name, owner.agent, blocked), undefined,
      'a host-wrapped PTC binding is not executable merely because it is registered')
    assert.equal(toolExecutable(tools, name, owner.agent), undefined,
      'the host-wrapped PTC root never exposes a binding without a model step')
    assert.equal(toolExecutable(tools, program.name, owner.agent, blocked), program,
      'withholding one binding does not withhold the program entry')

    admitted = true
    const allowed = buildToolStepSnapshot(tools, owner.agent)
    assert.ok(allowed)
    assert.equal(allowed.declares(program), true)
    assert.equal(toolLookup(tools, name, owner.agent), binding)
    const beforeRead = activationCalls
    const projected = toolDefinitions(tools, owner.agent, allowed)
    assert.ok(activationCalls > beforeRead, 'the same read evaluates the synchronous admission predicate')
    assert.deepEqual(projected.map(item => item.name), [name])
    assert.equal(projected[0], binding, 'the step projection lists the admitted binding identity')
    assert.equal(toolExecutable(tools, name, owner.agent, allowed), binding,
      'an admitted conditional binding is executable through the host-wrapped root')
    assert.equal(toolExecutable(tools, program.name, owner.agent, allowed), program)
    assert.equal(toolExecutable(tools, name, owner.agent), undefined,
      'even an admitted host-wrapped PTC binding needs a model step')
    assert.equal(toolExecutable(tools, name, owner.agent, beforeHost), undefined,
      'a step captured before the host selection cannot adopt a later admitted binding')
    assert.deepEqual(toolDefinitions(tools, owner.agent, beforeHost).map(item => item.name), [])
    assert.ok(ptcVerdicts > 0, 'the admission predicate read the host-wrapped PTC root as PTC')

    const siblingStep = buildToolStepSnapshot(tools, sibling.agent)
    assert.ok(siblingStep)
    assert.notEqual(siblingBinding, binding)
    assert.equal(toolLookup(tools, name, sibling.agent), siblingBinding,
      'the sibling keeps its own same-name registration')
    assert.equal(siblingStep.declares(siblingBinding), true)
    assert.equal(siblingStep.declares(binding), false, 'a same-name definition from another scope is not the sibling binding')
    assert.equal(toolExecutable(tools, name, sibling.agent, siblingStep), siblingBinding,
      'a same-name binding in another scope executes only its own definition')
    assert.deepEqual(toolDefinitions(tools, sibling.agent, siblingStep).map(item => item.name), [name])
    assert.equal(toolExecutable(tools, name, sibling.agent, allowed), undefined,
      'an owner step never applies to a sibling scope')
    assert.equal(toolExecutable(tools, name, owner.agent, siblingStep), undefined,
      'a sibling step never applies to the owner scope')

    admitted = false
    assert.equal(toolExecutable(tools, name, owner.agent, allowed), undefined,
      'an old admitted step stops executing once current scope admission is withdrawn')
    assert.deepEqual(toolDefinitions(tools, owner.agent, allowed).map(item => item.name), [],
      'the old step projection no longer lists a binding the current scope withholds')
    assert.equal(toolLookup(tools, name, owner.agent), binding,
      'withdrawing admission never removes the registered identity')
    assert.equal(toolExecutable(tools, name, owner.agent, blocked), undefined)

    liftBinding()
    liftBinding = undefined
    assert.equal(toolLookup(tools, name, owner.agent), undefined)
    assert.equal(toolExecutable(tools, name, owner.agent, allowed), undefined)
    assert.deepEqual(toolDefinitions(tools, owner.agent, allowed).map(item => item.name), [])

    assert.equal(reentered, false, 'the admission predicate never re-enters while it calls isPtcScopeSync')
  } finally {
    liftBinding?.()
    liftSibling?.()
    liftHost?.()
    liftRoot?.()
    await owner.dispose()
    await sibling.dispose()
    await shutdown(ctx)
  }
})

await test('an execution host preserves PTC root detection inside a registry walk', async () => {
  const { ctx, tools } = await bootHost()
  const owner = await mint(ctx, 'host-kind-owner')
  let liftRoot
  try {
    ctx.provide('ptcRuntime', { language: 'typescript' })
    const liftHost = mountExecutionHost(owner.agent.ctx)
    try {
      assert.equal(isPtcScopeSync(tools, owner.agent), false, 'the host over a native root is not PTC')
      const nativeProbe = tools.include({ get: () => undefined, getAll: scope => {
        if (scope !== undefined) {
          assert.equal(isPtcScopeSync(tools, scope), false,
            'a native host root is not PTC while inclusions are being walked')
        }
        return []
      } })
      try { tools.registrations.getAll(owner.agent) } finally { nativeProbe() }
    } finally { liftHost() }
    liftRoot = mountPtcRoot(owner.agent.ctx)
    const liftHostPtc = mountExecutionHost(owner.agent.ctx)
    try {
      assert.equal(isPtcScopeSync(tools, owner.agent), true,
        'the host over a PTC root is PTC even though its bindings API is hidden')
      const ptcProbe = tools.include({ get: () => undefined, getAll: scope => {
        if (scope !== undefined) {
          assert.equal(isPtcScopeSync(tools, scope), true,
            'PTC remains detectable while inclusions are being walked')
        }
        return []
      } })
      try { tools.registrations.getAll(owner.agent) } finally { ptcProbe() }
    } finally { liftHostPtc() }
  } finally {
    liftRoot?.()
    await owner.dispose()
    await shutdown(ctx)
  }
})

for (const mode of ['native', 'ptc']) await test(`${mode} presentation probes inspect the captured 0.3 step without re-resolving a scope`, async () => {
  const { ctx, tools } = await bootHost()
  const { agent, dispose } = await mint(ctx, `presentation-${mode}`)
  let lift
  try {
    if (mode === 'ptc') {
      ctx.provide('ptcRuntime', { language: 'typescript' })
      lift = mountPtcRoot(agent.ctx)
    } else tools.register(tool('fixture_present'))
    const rootEntries = tools.getAll(agent)
    assert.ok(rootEntries.length > 0)
    const entry = rootEntries[0]
    const contexts = []
    const prompt = {
      async assemble(context) {
        contexts.push({ context, probe: isPresentationProbe(context) })
        const declared = mode === 'ptc' && Boolean(context.toolStep?.declares?.(entry))
        return {
          tools: declared ? [entry] : [],
          sections: declared ? [{ name: 'tools:ptc-only', text: 'PTC enabled' }] : [],
        }
      },
    }
    const assembled = await inspectPresentation(prompt, agent, undefined, undefined, tools)
    assert.equal(contexts.length, 1)
    assert.equal(contexts[0].probe, true, 'the assembly runs under the marked inspection context')
    assert.equal(isPresentationProbe(contexts[0].context), false, 'the completed probe loses its exemption')
    assert.equal(contexts[0].context.toolStep?.agent, agent)
    if (mode === 'ptc') {
      assert.ok(assembled.sections.some(section => section.name === 'tools:ptc-only'))
      assert.equal(await activationIsPtc(prompt, { agent }, tools), true)
      assert.equal(await isNativePresentation(prompt, agent, undefined, tools), false)
    } else {
      assert.equal(await isNativePresentation(prompt, agent, undefined, tools), true)
    }
  } finally {
    lift?.()
    await dispose()
    await shutdown(ctx)
  }
})

await test('assertToolsService accepts only the complete 0.3 tools surface', async () => {
  const { ctx, tools } = await bootHost()
  try {
    assert.equal(assertToolsService(tools), tools)
    const incomplete = { register: () => () => {} }
    assert.throws(() => assertToolsService(incomplete), /tools service is unavailable or incomplete/)
    assert.throws(() => assertToolsService(undefined), /tools service is unavailable or incomplete/)
    // A legacy-looking service is not a fallback: the required 0.3 members are checked by name.
    const legacyOnly = { register: () => () => {}, get: () => undefined, getAll: () => [], definitions: () => [], schemas: () => [] }
    assert.throws(() => assertToolsService(legacyOnly), /tools service is unavailable or incomplete/)
    let thrown
    try { assertToolsService(incomplete) } catch (error) { thrown = error }
    assert.equal(thrown instanceof AggregateError, false, 'an incomplete service is never a lifecycle AggregateError')
  } finally { await shutdown(ctx) }
})

await test('scope name views expose inherited restrictable names on the 0.3 registry', async () => {
  const { ctx, tools } = await bootHost()
  const { agent, dispose } = await mint(ctx, 'name-view-agent')
  try {
    ctx.tools.register(tool('global_tool'))
    const removeOwn = agent.ctx.tools.register(tool('own_tool'))
    const view = toolNameView(tools, agent)
    assert.ok(view?.restrictable?.has('global_tool'), 'an inherited registration is restrictable')
    assert.equal(view?.restrictable?.has('own_tool'), false, 'an own-scope registration is not restrictable from its own layer')
    assert.ok(view?.known?.has('own_tool'))
    assert.equal(toolRestrictableNames(tools, agent)?.has('global_tool'), true)

    const lift = agent.ctx.tools.restrict({ deny: ['global_tool'] })
    try {
      assert.equal(toolLookup(tools, 'global_tool', agent), undefined)
      assert.equal(toolLookup(tools, 'own_tool', agent)?.name, 'own_tool', 'restriction never hides own-scope tools')
    } finally { lift() }
    assert.equal(toolLookup(tools, 'global_tool', agent)?.name, 'global_tool')
    removeOwn()
  } finally {
    await dispose()
    await shutdown(ctx)
  }
})

report('native-tools-registration')
