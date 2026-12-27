/**
 * DSH 0.3 step-based probe-isolation checks.
 *
 * Loaded by probe-isolation.test.mjs only after the live host exposes the full
 * 0.3 contract (setHosts/setRoot/include/getAll/get). The legacy suite's async
 * admission (tools.resolve) has no equivalent here: ToolStep.capture() is
 * synchronous and systemPrompt.assemble() does not observe the caller's
 * AbortSignal. Those legacy checks are recorded as gaps, never replaced with a
 * synchronous throw.
 *
 * Legacy 12-check map:
 * - 4x unanswered <mode> resolve with 1/2 components
 *   -> contract + four capture/root-vs-pool checks + cross-agent isolation;
 * - 2x late admission cannot overwrite a fresh executor selection
 *   -> current-step snapshot plus component/root replacement checks;
 * - 2x cancelled admission cannot withdraw newer authorization
 *   -> NO EQUIVALENT: capture has no signal and assemble ignores an aborted one
 *      (recorded by the gap check below);
 * - 2x parent and child resolve independently and late child admission cannot
 *   restore disposed grants
 *   -> parent/child capture plus disposed-child authorization check;
 * - 2x aborted admission preserves pending selection and aborted calls never
 *   queue a new selection
 *   -> NO EQUIVALENT for admission; execution cancellation is not faked here.
 */
import { createRequire } from 'node:module'
import { createScope } from '@deepseek-ai/dsh-scope'
import * as toolApi from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as ptcModule from '../lib/publication/ptc.js'
import * as discoveryModule from '../lib/discovery/index.js'
import { isPresentationProbe } from '../lib/publication/presentation.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { selectExecutor, prepareStep } from './lib/executor.mjs'
import { assert, test, report, TEST_HOME } from './lib/harness.mjs'
import { legacyComponent } from './lib/legacy-component.mjs'

const ptc = legacyComponent(ptcModule), discovery = legacyComponent(discoveryModule)
const require = createRequire(import.meta.url)
const HOST_VERSION = require('@deepseek-ai/dsh-tools/package.json').version

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function bounded(promise, label) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), 2000) })]) }
  finally { clearTimeout(timer) }
}
function mint(ctx, id, parent) {
  const agent = { id, session: { id, mode: 'danger-full-access', header: { cwd: TEST_HOME } } }
  agent.ctx = createScope(parent?.ctx ?? ctx, agent, parent ? { parent } : undefined).ctx
  return agent
}
async function services(ctx) {
  await ctx.plugin(inner => {
    inner.provide('subprocess', { spawn() { throw new Error('admission test must not execute a worker') } })
    inner.provide('sandboxPolicy', { resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: TEST_HOME, sessionId: session.id }) })
    inner.provide('ptcRuntime', { language: 'typescript' })
  })
}
function ownName(mode) { return mode === 'ptc' ? 'ops_load_sdk' : 'ops_discover_tools' }

/**
 * Require the live 0.3 contract. `selectRoot` is TypeScript-private in
 * dsh-tools 0.3.0-alpha.1 but present at runtime; it is the only scoped read
 * that exposes PTC bindings, and the production adapter uses it too. The check
 * fails by name rather than silently reading an empty root.
 */
function assertV030(ctx) {
  const tools = ctx.get('tools')
  const missing = ['setHosts', 'setRoot', 'include', 'getAll', 'get', 'selectRoot']
    .filter(name => typeof tools?.[name] !== 'function')
  if (missing.length) throw new Error(`probe-isolation-v0.3: the live host lacks the 0.3 tools contract (missing: ${missing.join(', ')})`)
  if (!/^0\.4\.0-rc\./.test(HOST_VERSION)) throw new Error(`probe-isolation-v0.3: expected a DSH 0.4.0 rc host, found @deepseek-ai/dsh-tools ${HOST_VERSION}`)
  if (typeof toolApi.ToolRegistryUnavailableError !== 'function') throw new Error('probe-isolation-v0.3: ToolRegistryUnavailableError is unavailable')
  return tools
}

/** The nearest root for the agent; a missing root is an explicit contract failure. */
function rootOf(tools, agent) {
  let root
  try { root = tools.selectRoot(agent) } catch (error) { throw new Error(`probe-isolation-v0.3: tools.selectRoot(agent) failed: ${error?.message ?? error}`) }
  if (root === undefined) throw new Error('probe-isolation-v0.3: tools.selectRoot(agent) returned no root')
  return root
}

/**
 * Step-owned entries. A step from another agent is never admitted. When the
 * selected root exposes PTC bindings, `declaredBy(step)` gates ownership and
 * `bindings(agent, step)` pins the exact step's scoped pool; otherwise the
 * native root's captured declarations are the step entries.
 */
function stepEntries(tools, agent, step) {
  if (!step || step.agent !== agent) return []
  if (!Array.isArray(step.declarations)) throw new Error('probe-isolation-v0.3: the captured step has no declarations')
  const root = rootOf(tools, agent)
  if (typeof root.bindings === 'function') {
    if (typeof root.declaredBy !== 'function') throw new Error('probe-isolation-v0.3: the PTC root lacks declaredBy(); cannot validate step ownership')
    if (!root.declaredBy(step)) return []
    const entries = root.bindings(agent, step)
    if (!Array.isArray(entries)) throw new Error('probe-isolation-v0.3: the PTC root bindings() did not return definitions')
    return entries
  }
  if (typeof root.renderSdk === 'function') throw new Error('probe-isolation-v0.3: the PTC root does not expose bindings(); cannot read the scoped pool')
  return step.declarations
}
function stepNames(tools, agent, step) { return stepEntries(tools, agent, step).map(definition => definition.name) }
function rootNames(tools, agent) {
  const entries = tools.getAll(agent)
  if (!Array.isArray(entries)) throw new Error('probe-isolation-v0.3: tools.getAll(agent) did not return definitions')
  return entries.map(definition => definition.name)
}

/**
 * Current authorization for a captured step. A PTC root checks the pinned
 * binding against the live pool; a native root checks the live registration
 * against the step declaration. Returning undefined is the expected answer for
 * a withdrawn entry, never a fallback to the step's snapshot.
 */
function currentDefinition(tools, name, agent, step) {
  if (step && step.agent !== agent) return undefined
  const root = rootOf(tools, agent)
  if (typeof root.binding === 'function') {
    if (step && typeof root.declaredBy !== 'function') throw new Error('probe-isolation-v0.3: the PTC root lacks declaredBy(); cannot validate step ownership')
    if (step && !root.declaredBy(step)) return undefined
    return root.binding(name, agent, step)
  }
  if (typeof root.renderSdk === 'function') throw new Error('probe-isolation-v0.3: the PTC root does not expose binding(); cannot read the scoped pool')
  const current = tools.get(name, agent)
  return current && (!step || step.declares?.(current)) ? current : undefined
}

/** Register a waterfall listener and return an idempotent disposer. */
function listen(ctx, event, handler) {
  const stop = ctx.on(event, handler)
  let active = true
  return () => { if (!active) return; active = false; if (typeof stop === 'function') stop() }
}

console.log(`dsh-ops probe-isolation-v0.3: @deepseek-ai/dsh-tools=${HOST_VERSION}; async admission cancellation has no equivalent (recorded, not faked)`)

await test(`v0.3 ${HOST_VERSION}: ToolStep.capture is synchronous, resolve is absent and no admission promise exists`, async () => {
  const { ctx } = await bootHost({ toolsMode: 'native' })
  try {
    const tools = assertV030(ctx)
    assert.equal(typeof tools.resolve, 'undefined', 'the 0.3 host must not expose the legacy async resolve')
    const agent = mint(ctx, 'contract')
    await ctx.serial('agent/created', { agent })
    let assemblies = 0
    const stop = listen(ctx, 'system-prompt/assemble', async (_assembly, _context, next) => { assemblies += 1; return next() })
    try {
      const step = ToolStep.capture(tools, agent)
      assert.ok(step instanceof ToolStep)
      assert.equal(typeof step.then, 'undefined', 'capture must return a ToolStep, not a promise')
      assert.ok(Array.isArray(step.declarations))
      assert.equal(typeof step.dispose, 'undefined', 'ToolStep has no disposal lifecycle')
      assert.equal(typeof step.view, 'undefined', 'ToolStep is not a ResolvedToolSet view')
      assert.equal(assemblies, 0, 'ToolStep.capture must not run the system-prompt waterfall')
    } finally { stop() }
  } finally { await shutdown(ctx) }
})

for (const [mode, plugins] of [['native', [discovery]], ['ptc', [ptc]], ['native', [discovery, ptc]], ['ptc', [discovery, ptc]]]) await test(`v0.3 ${mode} capture with ${plugins.length} component(s): root and scoped pool stay distinct`, async () => {
  const { ctx } = await bootHost({ toolsMode: mode })
  const components = []
  try {
    const tools = assertV030(ctx)
    await services(ctx)
    for (const plugin of plugins) components.push(await ctx.plugin(plugin, { binaryPath: process.execPath, required: true }))
    await flush()
    const agent = mint(ctx, `capture-${mode}-${plugins.length}`)
    await ctx.serial('agent/created', { agent })
    const own = ownName(mode)
    let assemblies = 0
    const stop = listen(ctx, 'system-prompt/assemble', async (_assembly, _context, next) => { assemblies += 1; return next() })
    try {
      const step = ToolStep.capture(tools, agent)
      const root = rootNames(tools, agent)
      const pool = stepNames(tools, agent, step)
      if (mode === 'ptc') {
        assert.deepEqual(root, ['run_code'], 'the PTC root exposes only its program entry')
        assert.equal(root.includes(own), false, 'a PTC pool tool must not be read as a root entry')
        assert.ok(pool.includes(own), 'the scoped pool exposes the authorized loader binding')
        assert.ok(step.declarations.some(definition => definition.name === 'run_code'))
      } else {
        assert.ok(root.includes(own), 'the Native root exposes the authorized loader entry')
        assert.ok(pool.includes(own))
      }
      assert.equal(assemblies, 0, 'capture must not assemble the prompt')
    } finally { stop() }
    const captured = await prepareStep(ctx, agent)
    try {
      assert.ok(stepNames(tools, agent, captured.toolSet).includes(own))
      assert.ok(currentDefinition(tools, own, agent, captured.toolSet), 'the captured step authorizes the loader')
    } finally { captured.dispose() }
  } finally {
    for (const component of components) await component.dispose()
    await shutdown(ctx)
  }
})

for (const [mode, module] of [['native', discoveryModule], ['ptc', ptcModule]]) await test(`v0.3 ${mode} current step stays a snapshot across component unload and restore`, async () => {
  const { ctx } = await bootHost({ toolsMode: mode })
  let component
  try {
    const tools = assertV030(ctx)
    await services(ctx)
    const mount = () => ctx.plugin(legacyComponent(module), { binaryPath: process.execPath, required: true })
    component = await mount()
    await flush()
    const agent = mint(ctx, `snapshot-${mode}`)
    await ctx.serial('agent/created', { agent })
    const own = ownName(mode)
    const first = await prepareStep(ctx, agent)
    try {
      assert.ok(stepNames(tools, agent, first.toolSet).includes(own))
      assert.ok(currentDefinition(tools, own, agent, first.toolSet))
      await component.dispose(); component = undefined; await flush()
      assert.ok(stepNames(tools, agent, first.toolSet).includes(own), 'the captured step keeps its snapshot')
      assert.equal(currentDefinition(tools, own, agent, first.toolSet), undefined, 'a later read checks current authorization, not the snapshot')
      const second = await prepareStep(ctx, agent)
      try { assert.equal(stepNames(tools, agent, second.toolSet).includes(own), false) } finally { second.dispose() }
      component = await mount(); await flush()
      await ctx.serial('agent/created', { agent })
      const third = await prepareStep(ctx, agent)
      try {
        assert.ok(stepNames(tools, agent, third.toolSet).includes(own))
        assert.ok(currentDefinition(tools, own, agent, third.toolSet))
      } finally { third.dispose() }
    } finally { first.dispose() }
  } finally {
    await component?.dispose()
    await shutdown(ctx)
  }
})

for (const [mode, plugin] of [['native', discovery], ['ptc', ptc]]) await test(`v0.3 ${mode} parent and child captures are independent; a disposed child cannot be re-authorized`, async () => {
  const { ctx } = await bootHost({ toolsMode: mode })
  try {
    const tools = assertV030(ctx)
    await services(ctx)
    await ctx.plugin(plugin, { binaryPath: process.execPath, required: true })
    await flush()
    const parent = mint(ctx, 'parent')
    await ctx.serial('agent/created', { agent: parent })
    const child = mint(ctx, 'child', parent)
    await ctx.serial('agent/created', { agent: child })
    const own = ownName(mode)
    const childStep = await prepareStep(ctx, child)
    try {
      assert.ok(stepNames(tools, child, childStep.toolSet).includes(own))
      const retained = currentDefinition(tools, own, child, childStep.toolSet)
      assert.ok(retained)
      await bounded(ctx.serial('agent/disposed', { agent: child }), 'child disposal waited for a foreign step')
      assert.equal(currentDefinition(tools, own, child, childStep.toolSet), undefined, 'a disposed child cannot be re-authorized by its old step')
      const parentStep = await prepareStep(ctx, parent)
      try { assert.ok(stepNames(tools, parent, parentStep.toolSet).includes(own)) } finally { parentStep.dispose() }
      const outcome = await retained.execute({}, { agent: child, toolStep: childStep.toolSet, signal: new AbortController().signal })
      assert.equal(outcome.error?.code, 'POLICY_DENIED')
    } finally { childStep.dispose() }
  } finally { await shutdown(ctx) }
})

for (const [mode, plugin] of [['native', discovery], ['ptc', ptc]]) await test(`v0.3 ${mode} root unload fails explicitly and a fresh root restores capture`, async () => {
  const { ctx } = await bootHost({ toolsMode: mode })
  try {
    const tools = assertV030(ctx)
    await services(ctx)
    await ctx.plugin(plugin, { binaryPath: process.execPath, required: true })
    await flush()
    const agent = mint(ctx, `root-${mode}`)
    await ctx.serial('agent/created', { agent })
    let lift
    await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { lift = selectExecutor(inner, mode) } })
    const own = ownName(mode)
    const step = ToolStep.capture(tools, agent)
    assert.ok(stepNames(tools, agent, step).includes(own))
    lift(); lift = undefined; await flush()
    await assert.rejects(async () => ToolStep.capture(tools, agent), toolApi.ToolRegistryUnavailableError)
    await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, mode) } })
    const restored = ToolStep.capture(tools, agent)
    assert.ok(stepNames(tools, agent, restored).includes(own))
  } finally { await shutdown(ctx) }
})

await test('v0.3 cross-agent isolation: one held assembly never blocks another capture or assembly', async () => {
  const { ctx } = await bootHost({ toolsMode: 'native' })
  const held = deferred(), entered = deferred()
  let blocked = true, stop, pendingA
  try {
    const tools = assertV030(ctx)
    await services(ctx)
    await ctx.plugin(discovery, { binaryPath: process.execPath, required: true })
    await flush()
    const a = mint(ctx, 'held-a'), b = mint(ctx, 'held-b')
    await ctx.serial('agent/created', { agent: a })
    await ctx.serial('agent/created', { agent: b })
    const own = ownName('native')
    stop = listen(ctx, 'system-prompt/assemble', async (_assembly, context, next) => {
      if (blocked && context.scope === a) {
        entered.resolve()
        assert.equal(isPresentationProbe(context), false, 'the 0.3 hold is a top-level assembly, not the legacy nested probe')
        await held.promise
      }
      return next()
    })
    const stepA = ToolStep.capture(tools, a)
    assert.ok(stepA.declarations.length > 0, 'capture must complete synchronously before its assembly is held')
    pendingA = prepareStep(ctx, a)
    await bounded(entered.promise, 'the controlled top-level assembly was not reached')
    const stepB = ToolStep.capture(tools, b)
    assert.ok(stepNames(tools, b, stepB).includes(own), 'another agent captures while the first assembly is held')
    const preparedB = await bounded(prepareStep(ctx, b), 'a held assembly serialized another agent')
    try { assert.ok(stepNames(tools, b, preparedB.toolSet).includes(own)) } finally { preparedB.dispose() }
    await bounded(ctx.serial('agent/disposed', { agent: b }), 'teardown waited for a foreign assembly')
    blocked = false; held.resolve()
    const preparedA = await bounded(pendingA, 'the held assembly did not settle')
    preparedA.dispose()
  } finally {
    blocked = false; held.resolve()
    if (typeof stop === 'function') stop()
    await pendingA?.catch(() => {})
    await shutdown(ctx)
  }
})

await test('v0.3 async cancellation has no admission equivalent: capture takes no signal and assemble ignores an aborted one', async () => {
  const { ctx } = await bootHost({ toolsMode: 'native' })
  const held = deferred(), entered = deferred()
  let stop
  try {
    const tools = assertV030(ctx)
    await services(ctx)
    const agent = mint(ctx, 'cancel-gap')
    await ctx.serial('agent/created', { agent })
    assert.equal(typeof tools.resolve, 'undefined')
    const controller = new AbortController()
    controller.abort(new Error('cancelled admission'))
    const step = ToolStep.capture(tools, agent)
    assert.ok(Array.isArray(step.declarations), 'capture cannot observe an aborted step signal')
    stop = listen(ctx, 'system-prompt/assemble', async (_assembly, context, next) => {
      if (context.signal === controller.signal) { entered.resolve(); await held.promise }
      return next()
    })
    const pending = ctx.get('systemPrompt').assemble({ scope: agent, signal: controller.signal, modelSelection: { provider: 'fixture', model: 'scripted' } })
    await bounded(entered.promise, 'the aborted assembly was not reached')
    held.resolve()
    const assembly = await bounded(pending, 'the aborted assembly did not settle')
    assert.ok(Array.isArray(assembly.sections), 'assemble resolves despite the aborted signal; there is no admission rejection to fake')
    const fresh = ToolStep.capture(tools, agent)
    assert.ok(Array.isArray(fresh.declarations), 'an aborted signal cannot withdraw a fresh capture')
  } finally {
    held.resolve()
    if (typeof stop === 'function') stop()
    await shutdown(ctx)
  }
})

report('probe-isolation-v0.3')
