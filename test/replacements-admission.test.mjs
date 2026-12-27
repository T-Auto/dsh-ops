/** Replacement declarations share the source's exact DSH step admission. */
import { createScope } from '@deepseek-ai/dsh-scope'
import { mountReplacements } from '../lib/publication/replacements.js'
import { acquire } from '../lib/publication/registrar.js'
import { OFFICIAL_REPLACEMENTS } from '../lib/official-tool-catalog.js'
import { toolDefinitions, toolExecutable, toolLookup } from '../lib/host/tool-registry.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { assert, test, report, wait, waitFor } from './lib/harness.mjs'
import { admissionCarrier, captureStep, prepareStep, executeCall } from './lib/executor.mjs'
import ToolRuntime from '@deepseek-ai/dsh-tools'
const targets = new Map(Object.entries(OFFICIAL_REPLACEMENTS))
/** Which host dialect the installed packages speak, before any fixture boots. */
const legacyHost = typeof ToolRuntime?.prototype?.resolve === 'function'
const tool = name => ({ name, description: `fixture ${name}`, parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ran: name }) })
async function fixture(body, { unboundProbe = false } = {}) {
  const { ctx, tools } = await bootHost()
  let allowed = true, keep = false
  const agent = { id: 'replacement', session: { id: 'replacement' } }
  agent.ctx = createScope(ctx, agent).ctx
  const legacy = typeof tools.resolve === 'function'
  const warnings = []
  if (!legacy) {
    // A registry host publishes the same reads under different names. The fixture
    // exposes the legacy accessors the assertions are written against, backed by
    // the adapter's dual-dialect readers, so the checks keep their exact wording.
    // `definitions` is deliberately not added: the adapter detects the dialect by
    // its absence, and a shim there would make a registry host look legacy.
    tools.get = (name, scope) => toolLookup(tools, name, scope)
    tools.executable = (name, scope, set) => toolExecutable(tools, name, scope, set)
  }
  ctx.logger.exporter({ levels: { default: 4 }, export(message) {
    if (message.type === 'warn') warnings.push(message.args.join(' '))
  } })
  if (unboundProbe) {
    // A second dsh-scope copy binds a private WeakMap the host cannot see: probes
    // then read the root view, exactly as if bindScopeParent were a no-op.
    if (legacy) {
      const get = tools.get.bind(tools)
      tools.get = (name, scope, toolSet) => get(name, scope && scope !== agent ? undefined : scope, toolSet)
    } else {
      // A registry host resolves scope linkage through its registration reader
      // (rc.1: `getRegistration()`); an unlinked probe reads the root view for
      // this agent, so the controller's own restriction cannot be observed as
      // having landed on the agent's layer.
      const key = typeof tools.getRegistration === 'function' ? 'getRegistration' : 'registered'
      const registered = tools[key].bind(tools)
      tools[key] = (name, scope) => registered(name, scope === agent ? undefined : scope)
    }
  }
  const live = []
  ctx.provide('agents', { list: () => live })
  const officials = new Map([...targets.keys()].map(name => [name, tool(name)]))
  const removeOfficials = new Map([...officials].map(([name, definition]) => [name, tools.register(definition)]))
  // A production row learns about its own switch through `gate.watch`; the fixture
  // exposes that same notification as `refresh()` so a flip can be delivered the
  // way the shipped consumer row delivers it.
  let notify
  await ctx.plugin({ apply(inner) { mountReplacements(inner, { id: 'fixture', targets,
    gate: { allows: () => allowed, watch(callback) { notify = callback; return () => { notify = undefined } } },
    keepOfficial: () => keep }) } })
  const leases = []
  const publish = async present => {
    for (const name of targets.values()) {
      const { execute, name: _name, ...canonical } = tool(name)
      const lease = await acquire(ctx, undefined, name, canonical)
      lease.grant({ consumer: {}, agent, token: {}, entitled: true, dispatch: execute, present })
      leases.push(lease)
    }
  }
  try {
    // Cordis inject callbacks load scope helpers asynchronously, outside plugin readiness.
    await new Promise(resolve => setImmediate(resolve))
    live.push(agent)
    await ctx.serial('agent/created', { agent })
    await body({ ctx, tools, agent, officials, removeOfficials, publish, leases, warnings, legacy,
      refresh: () => notify?.(), revokeAuthority: () => { allowed = false }, keepOfficial: () => { keep = true } })
  } finally { leases.forEach(lease => lease.dispose()); await shutdown(ctx) }
}
const dispatch = (ctx, agent, step, name) => executeCall(ctx, { agent, name, arguments: {}, callId: name,
  signal: new AbortController().signal, toolSet: step.toolSet })
const names = step => step.assembly.tools.map(t => t.name).sort()

await test('conditional read/glob/grep replacements are mutually exclusive with official declarations', () => fixture(async ({ ctx, tools, agent, officials, publish, refresh }) => {
  let enabled = false
  await publish(() => enabled)
  const held = await prepareStep(ctx, agent)
  try {
    assert.deepEqual(names(held), [...targets.keys()].sort())
    for (const name of targets.keys()) {
      const fallback = tools.get(name, agent)
      assert.deepEqual(fallback, officials.get(name), 'the fallback preserves every official schema and callback')
      assert.equal(fallback.execute, officials.get(name).execute)
    }
    enabled = true
    // Inspecting a prompt must not change shared registrations or the held admission.
    let changes = 0
    const unwatch = ctx.on('tools/change', () => { ++changes }, { global: true })
    await ctx.get('systemPrompt').assemble({ scope: agent })
    unwatch()
    assert.equal(changes, 0)
    for (const name of targets.keys()) {
      const result = await dispatch(ctx, agent, held, name)
      assert.equal(result.isError, false); assert.equal(result.value.ran, name)
    }
    refresh()
    const next = await prepareStep(ctx, agent)
    try {
      assert.deepEqual(names(next), [...targets.values()].sort())
      for (const [official, counterpart] of targets) {
        assert.equal(tools.executable(official, agent, next.toolSet), undefined)
        const absent = await dispatch(ctx, agent, next, official)
        assert.equal(absent.error.info.code, 'UNKNOWN_TOOL', 'no pre-execute replacement refusal remains')
        assert.equal((await dispatch(ctx, agent, next, counterpart)).isError, false)
      }
    } finally { next.dispose() }
    enabled = false
    refresh()
    const fallback = await prepareStep(ctx, agent)
    try {
      assert.deepEqual(names(fallback), [...targets.keys()].sort())
      for (const name of targets.keys()) assert.equal((await dispatch(ctx, agent, fallback, name)).value.ran, name)
    } finally { fallback.dispose() }
  } finally { held.dispose() }
}))

// [C2] An alpha.3 registry evaluates a conditional include on every listing, and this
// package's own publication diagnostics read that same uncached predicate, so a counting
// predicate can never observe "once per step" there and the attempt re-enters without
// settling. The contract is expressible — and verified — on the legacy host
// (`test/replacements-admission-legacy.test.mjs`), and recorded as the upstream gap
// "Needs upstream per-step memoization" in docs/TASK-0115-B1.3-4套复跑证据.md §4.5.
// On a registry host the check is reported as not applicable; it is never counted as a
// pass, and the tally above it therefore reads 11 executed checks.
if (legacyHost) {
  await test('each condition is evaluated once even when the official shadow resolves first', () => fixture(async ({ ctx, agent, publish }) => {
    let evaluations = 0
    await publish(() => { ++evaluations; return evaluations % 2 === 1 })
    for (let i = 0; i < 2; ++i) {
      const before = evaluations
      const step = await prepareStep(ctx, agent)
      try {
        assert.equal(evaluations - before, targets.size)
        const selected = new Set(names(step))
        for (const [official, counterpart] of targets) assert.notEqual(selected.has(official), selected.has(counterpart))
      } finally { step.dispose() }
    }
  }))
} else {
  console.log('  n/a  each condition is evaluated once even when the official shadow resolves first\n'
    + '       [C2] upstream: Needs upstream per-step memoization; verified on the legacy host instead')
}

await test('an unloaded conditional counterpart restores official tools on the next step', () => fixture(async ({ ctx, agent, publish, leases }) => {
  await publish(() => true)
  const step = await prepareStep(ctx, agent)
  try {
    assert.deepEqual(names(step), [...targets.values()].sort())
    leases.forEach(lease => lease.dispose())
    await wait(30)
    const fallback = await prepareStep(ctx, agent)
    try {
      assert.deepEqual(names(fallback), [...targets.keys()].sort())
      for (const name of targets.keys()) assert.equal((await dispatch(ctx, agent, fallback, name)).value.ran, name)
    } finally { fallback.dispose() }
  } finally { step.dispose() }
}))

await test('official restrictions before and after shadow installation are never bypassed', () => fixture(async ({ ctx, agent, publish }) => {
  const liftBefore = agent.ctx.get('tools').restrict({ deny: ['read'] })
  await publish(() => false)
  for (const denied of ['read', 'glob']) {
    const liftAfter = denied === 'glob' ? agent.ctx.get('tools').restrict({ deny: [denied] }) : () => {}
    const step = await prepareStep(ctx, agent)
    try {
      assert.equal(names(step).includes(denied), false)
      assert.equal((await dispatch(ctx, agent, step, denied)).error.info.code, 'UNKNOWN_TOOL')
    } finally { step.dispose(); liftAfter() }
  }
  liftBefore()
}))

await test('a denied counterpart leaves official tools declared and callable', () => fixture(async ({ ctx, agent, publish }) => {
  await publish(() => true)
  const lift = agent.ctx.get('tools').restrict({ deny: [...targets.values()] })
  try {
    const step = await prepareStep(ctx, agent)
    try {
      assert.deepEqual(names(step), [...targets.keys()].sort())
      for (const name of targets.keys()) assert.equal((await dispatch(ctx, agent, step, name)).value.ran, name)
    } finally { step.dispose() }
  } finally { lift() }
}))

await test('unconditional counterpart withdrawal restores the next step without waiting for registry reconciliation', () => fixture(async ({ ctx, tools, agent }) => {
  const removals = [...targets.values()].map(name => tools.register(tool(name)))
  const replaced = await prepareStep(ctx, agent)
  try { assert.deepEqual(names(replaced), [...targets.values()].sort()) } finally { replaced.dispose() }
  removals.forEach(remove => remove())
  const fallback = await prepareStep(ctx, agent)
  try {
    assert.deepEqual(names(fallback), [...targets.keys()].sort())
    for (const name of targets.keys()) assert.equal((await dispatch(ctx, agent, fallback, name)).value.ran, name)
  } finally { fallback.dispose() }
}))

await test('a new official restriction revokes an already admitted fallback step', () => fixture(async ({ ctx, agent, publish }) => {
  await publish(() => false)
  const held = await prepareStep(ctx, agent)
  const lift = agent.ctx.get('tools').restrict({ deny: ['read'] })
  try {
    assert.equal((await dispatch(ctx, agent, held, 'read')).error.info.code, 'UNKNOWN_TOOL')
  } finally { lift(); held.dispose() }
}))

await test('original source unload revokes held callbacks and a new source is selected immediately', () => fixture(async ({ ctx, tools, agent, removeOfficials, publish, refresh }) => {
  let enabled = false
  await publish(() => enabled)
  const held = await prepareStep(ctx, agent)
  try {
    removeOfficials.get('read')()
    assert.equal((await dispatch(ctx, agent, held, 'read')).error.info.code, 'UNKNOWN_TOOL')
    const replacement = { ...tool('read'), description: 'new official schema', execute: async () => ({ ran: 'new-read' }) }
    const removeNew = tools.register(replacement)
    try {
      const fallback = await prepareStep(ctx, agent)
      try {
        assert.equal(fallback.assembly.tools.find(t => t.name === 'read').description, replacement.description)
        assert.equal((await dispatch(ctx, agent, fallback, 'read')).value.ran, 'new-read')
      } finally { fallback.dispose() }
      enabled = true
      refresh()
      const replaced = await prepareStep(ctx, agent)
      try { assert.deepEqual(names(replaced), [...targets.values()].sort()) } finally { replaced.dispose() }
    } finally { removeNew() }
  } finally { held.dispose() }
}))

await test('unlinked probe scopes keep official tools visible and callable with one warning', () => fixture(async ({ ctx, tools, agent, officials, publish, warnings }) => {
  await publish(() => false)
  tools.register(tool('unrelated-probe'))
  for (let i = 0; i < 2; ++i) {
    const step = await prepareStep(ctx, agent)
    try {
      for (const name of targets.keys()) {
        assert.ok(names(step).includes(name))
        assert.equal(tools.get(name, agent), officials.get(name), 'an unlinked scope must not keep an official shadow')
        assert.equal((await dispatch(ctx, agent, step, name)).value.ran, name)
      }
    } finally { step.dispose() }
  }
  assert.equal(warnings.filter(message => message.includes('scope linkage unavailable')).length, 1)
}, { unboundProbe: true }))

for (const change of ['revokeAuthority', 'keepOfficial']) await test(`${change} leaves official fallback callable without a guard`, () => fixture(async f => {
  await f.publish(() => true)
  f[change]()
  f.refresh()
  const step = await prepareStep(f.ctx, f.agent)
  try {
    for (const name of targets.keys()) {
      assert.ok(names(step).includes(name))
      assert.equal((await dispatch(f.ctx, f.agent, step, name)).value.ran, name)
    }
  } finally { step.dispose() }
}))

await test('replacement assembly uses only the captured step for its exact scope', () => fixture(async ({ ctx, tools, agent, officials }) => {
  const counterpart = targets.get('read')
  const officialRead = officials.get('read')
  const removeCounterpart = tools.register(tool(counterpart))
  const other = { id: 'replacement-foreign-step', session: { id: 'replacement-foreign-step' } }
  const otherScope = createScope(ctx, other)
  other.ctx = otherScope.ctx
  const legacy = typeof tools.resolve === 'function'
  const carrier = captured => admissionCarrier(tools, captured)
  let ownSet, otherSet
  const sectionNames = ['before', 'tool:read', 'middle']
  const present = () => ({ tools: [], sections: sectionNames.map(name => ({ name, text: name })) })
  const assemble = (context) => ctx.waterfall('system-prompt/assemble', present(), context, async () => present())
  try {
    // The shadow is visible before its admission settles; the matching step needs it live.
    // A registry host installs no shadow: it denies the official through a scope
    // restriction, so the same readiness is "the official left this agent's entries".
    await waitFor(() => legacy
      ? tools.get('read', agent) !== undefined && tools.get('read', agent) !== officialRead
      : tools.executable('read', agent) === undefined,
    { what: legacy ? 'the replacement shadow of read' : 'the replacement restriction of read' })
    const modelSelection = { provider: 'fixture', model: 'scripted' }
    const signal = new AbortController().signal
    ownSet = await captureStep(ctx, agent, signal, modelSelection)
    otherSet = await captureStep(ctx, other, signal, modelSelection)
    assert.ok(otherSet.declarations.some(definition => definition.name === counterpart), 'the foreign step really admitted the global counterpart')
    assert.equal(otherSet.agent, other, 'a captured step is bound to the scope that captured it')

    const inspection = await assemble({ scope: agent })
    assert.deepEqual(inspection.sections.map(section => section.name), sectionNames,
      'an assembly without a step keeps every host section')

    const foreign = await assemble({ scope: agent, ...carrier(otherSet) })
    assert.deepEqual(foreign.sections.map(section => section.name), sectionNames,
      'a foreign step cannot retire this agent\'s guidance')

    const matching = await assemble({ scope: agent, ...carrier(ownSet) })
    assert.deepEqual(matching.sections.map(section => section.name), [
      'before', 'dsh-ops:replaced-official:fixture', 'middle',
    ], 'a matching step retires only its admitted replacement section in place')
  } finally {
    ownSet?.dispose?.(); otherSet?.dispose?.(); await otherScope.dispose(); removeCounterpart()
  }
}))
report('replacements-admission')
