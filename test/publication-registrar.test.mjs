import { createScope } from '@deepseek-ai/dsh-scope'
import { outcomeSchema } from '../lib/projections/ptc/schema.js'
import { acquire } from '../lib/publication/registrar.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { prepareStep, executeCall } from './lib/executor.mjs'
import { assert, test, report } from './lib/harness.mjs'

const name = 'registrar_fixture'
const canonical = { description: 'Registrar fixture', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] } }
const agentScope = (ctx, id, parent) => {
  const agent = { id, session: { id } }
  agent.ctx = createScope(ctx, agent, parent ? { parent } : undefined).ctx
  return agent
}
const grant = (agent, label, extra = {}) => {
  const token = {}
  return { consumer: {}, agent, token, entitled: true,
    dispatch: async () => ({ source: label }), ...extra }
}
const call = (ctx, agent, step) => executeCall(ctx, { agent, name, toolSet: step.toolSet, arguments: {}, callId: 'fixture' })
/**
 * Count `definitions()` reads on the underlying tools service.
 *
 * Wrapping the per-context proxy would miss the registrar's own proxy: every
 * `ctx.get('tools')` call resolves a new one, so only the service behind it is a
 * stable place to count (#1050).
 */
const countDefinitions = tools => {
  const service = tools[Symbol.for('cordis.original')] ?? tools
  const definitions = service.definitions
  let calls = 0
  service.definitions = function (...args) { ++calls; return definitions.apply(this, args) }
  return { calls: () => calls, reset: () => { calls = 0 } }
}
/**
 * Live listeners, counted through cordis's public effect labels.
 *
 * Both a `ctx.on` registration and the registry lease publish one, and only an
 * effect tree shows registration and removal alike: the count is what makes a
 * listener leaked by a closed publication visible (#1104).
 */
const effectLabels = metas => metas.flatMap(meta => [meta.label, ...effectLabels(meta.children ?? [])])
const liveEffects = (ctx, label) => effectLabels(ctx.fiber.getEffects()).filter(candidate => candidate === label).length
/** How many definitions of one name a scope can see: a leaked publication adds one. */
const definitionsNamed = (tools, view, tool) => tools.definitions(view).filter(candidate => candidate.name === tool).length

await test('shared canonical generation merges consumers and isolates exact agents', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const a = agentScope(ctx, 'a'), b = agentScope(ctx, 'b')
    const first = await acquire(ctx, undefined, name, canonical)
    const second = await acquire(ctx, undefined, name, canonical)
    first.grant(grant(a, 'a'))
    second.grant(grant(b, 'b'))
    const definition = tools.get(name)
    const sa = await prepareStep(ctx, a), sb = await prepareStep(ctx, b); steps.push(sa, sb)
    assert.equal(tools.definitions().filter(d => d.name === name).length, 1)
    assert.deepEqual((await call(ctx, a, sa)).value, { source: 'a' })
    assert.deepEqual((await call(ctx, b, sb)).value, { source: 'b' })
    const repeated = await prepareStep(ctx, a); steps.push(repeated)
    assert.equal(tools.get(name), definition, 'step selection must preserve owner identity')
    const revokeAmbiguous = second.grant(grant(a, 'ambiguous'))
    const ambiguous = await prepareStep(ctx, a); steps.push(ambiguous)
    assert.equal(tools.executable(name, a, ambiguous.toolSet), undefined)
    revokeAmbiguous()
    first.dispose(); second.dispose()
    assert.equal(tools.get(name), undefined)
    assert.equal(Object.hasOwn(tools, 'register'), false)
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})

await test('revocation and new token cannot empower an old captured handle', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const a = agentScope(ctx, 'a')
    const lease = await acquire(ctx, undefined, name, canonical)
    const old = grant(a, 'old')
    const revoke = lease.grant(old)
    const captured = await prepareStep(ctx, a); steps.push(captured)
    const oldDefinition = tools.get(name)
    revoke()
    lease.grant({ ...grant(a, 'new'), consumer: old.consumer })
    assert.equal(tools.executable(name, a, captured.toolSet), undefined)
    assert.equal((await call(ctx, a, captured)).isError, true)
    const direct = await oldDefinition.execute({}, { agent: a, toolSet: captured.toolSet })
    assert.equal(direct.error.code, 'PUBLICATION_IDENTITY_MISMATCH')
    assert.equal(direct.error.message, 'Publication definition is stale or is not admitted for this agent and tool set.')
    assert.equal(direct.error.effectState, 'none')
    const fresh = await prepareStep(ctx, a); steps.push(fresh)
    assert.deepEqual((await call(ctx, a, fresh)).value, { source: 'new' })
    lease.dispose()
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})

await test('identity diagnostics reject missing context and unadmitted agents without dispatch', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const a = agentScope(ctx, 'admitted'), b = agentScope(ctx, 'unadmitted')
    const lease = await acquire(ctx, undefined, name, canonical)
    let calls = 0
    lease.grant(grant(a, 'a', { dispatch: async () => { ++calls; return {} } }))
    const step = await prepareStep(ctx, a); steps.push(step)
    const definition = tools.get(name)
    for (const exec of [{ toolSet: step.toolSet }, { agent: a }, { agent: b, toolSet: step.toolSet }]) {
      const result = await definition.execute({}, exec)
      assert.equal(result.status, 'rejected')
      assert.equal(result.error.code, 'PUBLICATION_IDENTITY_MISMATCH')
      assert.equal(result.error.message, 'Publication definition is stale or is not admitted for this agent and tool set.')
      assert.equal(result.error.effectState, 'none')
      assert.equal(result.error.retry, 'never')
    }
    assert.equal(calls, 0)
    lease.dispose()
  } finally { steps.forEach(step => step.dispose()); await shutdown(ctx) }
})

await test('grant diagnostics distinguish missing or conflicting dispatch from identity rejection', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const a = agentScope(ctx, 'owner'), b = agentScope(ctx, 'no-grant')
    const lease = await acquire(ctx, undefined, name, canonical)
    let calls = 0
    lease.grant(grant(a, 'a', { dispatch: async () => { ++calls; return {} } }))
    const check = async agent => {
      const definition = tools.get(name)
      // Isolate the grant boundary: real step resolution excludes these agents.
      const toolSet = { view: () => new Map([[name, definition]]) }
      const result = await definition.execute({}, { agent, toolSet })
      assert.equal(result.status, 'rejected')
      assert.equal(result.error.code, 'PUBLICATION_GRANT_UNAVAILABLE')
      assert.equal(result.error.message, 'Publication has no eligible grant or has conflicting dispatch grants for this agent.')
      assert.equal(result.error.effectState, 'none')
      assert.equal(result.error.retry, 'never')
    }
    await check(b)
    lease.grant(grant(b, 'not-entitled', { entitled: false }))
    await check(b)
    lease.grant(grant(a, 'conflict', { dispatch: async () => { ++calls; return {} } }))
    await check(a)
    assert.equal(calls, 0)
    lease.dispose()
  } finally { await shutdown(ctx) }
})

await test('no-entitled advisors answer in grant order; undefined or throwing ones do not mask later guidance', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const a = agentScope(ctx, 'advised')
    const guidance = { status: 'error', error: { code: 'ADVISOR_GUIDANCE', effectState: 'none', retry: 'never',
      message: 'point at the loader', nextAction: 'load the API first' } }
    // One entry can hold several same-agent file grants (for example a PTC pool grant
    // and a discovery pool grant for the same public name). Consultation must cover
    // every grant in insertion order: an advisor that cannot help — by answering
    // undefined or by throwing — must not mask a later grant's pointer with the
    // generic retry-never denial (#968 review finding).
    const lease = await acquire(ctx, undefined, name, canonical)
    const consulted = []
    const silent = () => { consulted.push('silent'); return undefined }
    const broken = () => { consulted.push('broken'); throw new Error('advisor exploded') }
    const guiding = () => { consulted.push('guiding'); return guidance }
    lease.grant(grant(a, 'silent', { entitled: false, deferred: silent }))
    lease.grant(grant(a, 'broken', { entitled: false, deferred: broken }))
    lease.grant(grant(a, 'guiding', { entitled: false, deferred: guiding }))
    const definition = tools.get(name) ?? tools.definitions().find(candidate => candidate.name === name)
    assert.ok(definition, 'a lease whose grants are all not-entitled still registers')
    const result = await definition.execute({}, { agent: a, toolSet: { view: () => new Map([[name, definition]]) } })
    assert.deepEqual(result, guidance, 'the third advisor must answer instead of the generic denial')
    assert.deepEqual(consulted, ['silent', 'broken', 'guiding'], 'every advisor is consulted once, in grant order')
    // Control: the first advisor that answers wins; consultation never runs past it.
    const ordered = await acquire(ctx, undefined, name + '-order', canonical)
    const firstOutcome = { ...guidance, error: { ...guidance.error, code: 'FIRST_WINS' } }
    let later = 0
    ordered.grant(grant(a, 'answers-first', { entitled: false, deferred: () => firstOutcome }))
    ordered.grant(grant(a, 'never-asked', { entitled: false, deferred: () => { ++later; return guidance } }))
    const second = tools.get(name + '-order')
    assert.deepEqual(await second.execute({}, { agent: a, toolSet: { view: () => new Map([[name + '-order', second]]) } }), firstOutcome)
    assert.equal(later, 0, 'consultation stops at the first advisor that answers')
    // Control: no advisor able to help keeps the honest generic denial.
    const helpless = await acquire(ctx, undefined, name + '-silent', canonical)
    helpless.grant(grant(a, 'cannot-help', { entitled: false, deferred: () => undefined }))
    helpless.grant(grant(a, 'explodes', { entitled: false, deferred: () => { throw new Error('no guidance') } }))
    const third = tools.get(name + '-silent')
    const denied = await third.execute({}, { agent: a, toolSet: { view: () => new Map([[name + '-silent', third]]) } })
    assert.equal(denied.status, 'rejected')
    assert.equal(denied.error.code, 'PUBLICATION_GRANT_UNAVAILABLE')
    lease.dispose(); ordered.dispose(); helpless.dispose()
  } finally { await shutdown(ctx) }
})

await test('late ancestor source withdraws fallback on the next pass and unload stays conservative', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const parent = agentScope(ctx, 'parent'), child = agentScope(ctx, 'child', parent)
    const lease = await acquire(child.ctx, child, name, canonical)
    lease.grant(grant(child, 'fallback'))
    const before = await prepareStep(ctx, child); steps.push(before)
    let changes = 0
    const stop = ctx.on('tools/change', () => { ++changes; tools.definitions(child) }, { global: true })
    const source = { ...canonical, name, execute: async () => ({ source: 'ancestor' }) }
    const remove = parent.ctx.get('tools').register(source)
    // An unattributed tools/change no longer scans inside the dispatch; the
    // held fallback stays resolvable until the merged pass converges.
    assert.notEqual(tools.get(name, child), source)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(tools.get(name, child), source)
    assert.equal(tools.executable(name, child, before.toolSet), undefined)
    const inherited = await prepareStep(ctx, child); steps.push(inherited)
    assert.deepEqual((await call(ctx, child, inherited)).value, { source: 'ancestor' })
    remove()
    assert.equal(tools.get(name, child), undefined, 'source unload must not resurrect fallback')
    assert.ok(changes >= 2)
    lease.dispose(); stop()
    const next = await acquire(child.ctx, child, name, canonical)
    next.grant(grant(child, 'new-lifecycle'))
    assert.ok(tools.get(name, child))
    next.dispose()
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})


// #1050/#1104: the cost of one change must follow the number of viewing scopes, not
// the number of published tools. Reverting the shared cache reads once per publication.
await test('one tools/change reads definitions once per scope, not once per publication', async () => {
  const { ctx, tools } = await bootHost()
  const leases = []
  try {
    const a = agentScope(ctx, 'shared-cache')
    const counted = countDefinitions(tools)
    const solo = await acquire(ctx, undefined, name + '_solo', canonical)
    leases.push(solo)
    solo.grant(grant(a, 'solo'))
    counted.reset()
    ctx.emit('tools/change')
    // A bare change converges in one merged pass; the reads of that pass are the
    // cost this test measures (#1104).
    await new Promise(resolve => setImmediate(resolve))
    const soloCalls = counted.calls()
    assert.ok(soloCalls >= 1, 'the baseline publication must read definitions on a change')
    solo.dispose()
    leases.pop()
    for (let index = 0; index < 6; ++index) {
      const lease = await acquire(ctx, undefined, name + '_shared_' + index, canonical)
      leases.push(lease)
      lease.grant(grant(a, 'shared-' + index))
    }
    counted.reset()
    ctx.emit('tools/change')
    await new Promise(resolve => setImmediate(resolve))
    const sharedCalls = counted.calls()
    assert.ok(sharedCalls <= soloCalls + 1,
      'six publications on one scope cost one publication of reads: solo=' + soloCalls + ', shared=' + sharedCalls)
    assert.ok(sharedCalls < 6, 'definitions must not be rebuilt per publication: ' + sharedCalls)
  } finally {
    for (const lease of leases) lease.dispose()
    await shutdown(ctx)
  }
})

// #1050 correctness: a cache that a change does not discard hides a late ancestor
// source, and the pass's retirement below would then never happen.
await test('a change discards the cached view before the next pass can hide a late ancestor source', async () => {
  const { ctx, tools } = await bootHost()
  let lease, remove
  try {
    const parent = agentScope(ctx, 'cache-parent'), child = agentScope(ctx, 'cache-child', parent)
    const counted = countDefinitions(tools)
    lease = await acquire(child.ctx, child, name, canonical)
    lease.grant(grant(child, 'fallback'))
    assert.ok(tools.get(name, child), 'the fallback registers first')
    counted.reset()
    const source = { ...canonical, name, execute: async () => ({ source: 'ancestor' }) }
    remove = parent.ctx.get('tools').register(source)
    // The bare change defers to the merged pass; that pass must read a discarded
    // view, not the one the fallback warmed.
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(counted.calls() >= 1, 'a tool change must discard the cached view before the pass reads it')
    assert.equal(tools.get(name, child), source, 'the fallback retires on the next pass, not synchronously')
    assert.equal(definitionsNamed(tools, child, name), 1, 'the retired fallback is gone after the pass')
  } finally {
    remove?.()
    lease?.dispose()
    await shutdown(ctx)
  }
})

// The cache is invalidated by a change or by the close that kills its invalidation
// listener — never by an acquisition. Acquisition-time clearing would only evict
// entries a live sibling had just computed.
await test('an acquisition reuses a warm view instead of evicting it', async () => {
  const { ctx, tools } = await bootHost()
  let first, second
  try {
    const a = agentScope(ctx, 'warm-cache')
    const counted = countDefinitions(tools)
    first = await acquire(a.ctx, a, name + '_warm_one', canonical)
    counted.reset()
    second = await acquire(a.ctx, a, name + '_warm_two', canonical)
    assert.equal(counted.calls(), 0, 'acquiring must not evict a live publication view')
  } finally { second?.dispose(); first?.dispose(); await shutdown(ctx) }
})

// A change can arrive while no publication listens. The generation that closed must
// drop its view when it closes, because nothing would invalidate it afterwards.
await test('a change that happens while nothing listens is visible to the next generation', async () => {
  const { ctx, tools } = await bootHost()
  let lease, next, remove
  try {
    const parent = agentScope(ctx, 'unwatched-parent'), child = agentScope(ctx, 'unwatched-child', parent)
    const counted = countDefinitions(tools)
    lease = await acquire(child.ctx, child, name, canonical)
    lease.grant(grant(child, 'first'))
    assert.ok(tools.get(name, child), 'the first generation publishes its own fallback')
    lease.dispose()
    lease = undefined
    const source = { ...canonical, name, execute: async () => ({ source: 'ancestor' }) }
    remove = parent.ctx.get('tools').register(source)
    counted.reset()
    next = await acquire(child.ctx, child, name, canonical)
    const reads = counted.calls()
    next.grant(grant(child, 'second'))
    assert.ok(reads >= 1, 'acquisition must recompute after a change no publication watched: ' + reads)
    assert.equal(tools.get(name, child), source, 'a dead generation view cannot hide the new source')
  } finally {
    next?.dispose()
    remove?.()
    lease?.dispose()
    await shutdown(ctx)
  }
})

// The view key is the scope, never the service alone: one shared answer would let a
// sibling's own publication look like an ancestor source and retire the other.
await test('sibling scopes keep separate views and neither retires the other', async () => {
  const { ctx, tools } = await bootHost()
  const leases = []
  try {
    const a = agentScope(ctx, 'cache-sibling-a'), b = agentScope(ctx, 'cache-sibling-b')
    const counted = countDefinitions(tools)
    for (const [agent, label] of [[a, 'a'], [b, 'b']]) {
      const lease = await acquire(agent.ctx, agent, name, canonical)
      leases.push(lease)
      lease.grant(grant(agent, label))
    }
    const left = tools.get(name, a), right = tools.get(name, b)
    assert.ok(left, 'the first sibling registers')
    assert.ok(right, 'the second sibling registers')
    assert.notEqual(left, right, 'siblings own distinct definitions')
    counted.reset()
    ctx.emit('tools/change')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(tools.get(name, a), left, 'the first sibling keeps its own view')
    assert.equal(tools.get(name, b), right, 'the second sibling keeps its own view')
    assert.ok(counted.calls() >= 2, 'each distinct scope needs its own view: ' + counted.calls())
  } finally {
    for (const lease of leases) lease.dispose()
    await shutdown(ctx)
  }
})

// #1104 listener hygiene: one shared subscription serves every publication of a
// root, and the last close must remove it; later changes must not reach a closed
// publication at all.
await test('a closed publication drops the shared listener and stops reading definitions', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const a = agentScope(ctx, 'closed-cache')
    const counted = countDefinitions(tools)
    const change = 'ctx.on("tools/change")', dispatch = 'ctx.on("internal/dispatch")'
    const lifetime = 'dsh-ops: registry publication lease'
    const listeners = () => [liveEffects(ctx, change), liveEffects(ctx, dispatch), liveEffects(ctx, lifetime)]
    counted.reset()
    ctx.emit('tools/change')
    const baselineReads = counted.calls()
    const before = listeners()
    const first = await acquire(ctx, undefined, name + '_first', canonical)
    first.grant(grant(a, 'closed'))
    assert.deepEqual(listeners(), [before[0], before[1] + 1, before[2] + 1], 'the first publication installs one shared subscription and one lease')
    const second = await acquire(ctx, undefined, name + '_second', canonical)
    second.grant(grant(a, 'closed-two'))
    assert.deepEqual(listeners(), [before[0], before[1] + 1, before[2] + 2], 'a second publication shares the subscription instead of adding one')
    ctx.emit('tools/change')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(listeners(), [before[0], before[1] + 1, before[2] + 2], 'a refresh must not register another listener')
    first.dispose()
    assert.deepEqual(listeners(), [before[0], before[1] + 1, before[2] + 1], 'the subscription outlives one closed publication')
    second.dispose()
    assert.deepEqual(listeners(), before, 'the last close removes the shared listener and the lease')
    counted.reset()
    ctx.emit('tools/change')
    assert.equal(counted.calls(), baselineReads, 'a closed publication must not read definitions on later changes')
  } finally { await shutdown(ctx) }
})

// The generation that retires at acquisition never registers, so no registration
// notification can invalidate its view: only its close can, and it must.
await test('a generation retired at acquisition still drops its view when it closes', async () => {
  const { ctx, tools } = await bootHost()
  let retire, next, remove
  try {
    const parent = agentScope(ctx, 'retired-parent'), child = agentScope(ctx, 'retired-child', parent)
    const source = { ...canonical, name, execute: async () => ({ source: 'ancestor' }) }
    remove = parent.ctx.get('tools').register(source)
    retire = await acquire(child.ctx, child, name, canonical)
    assert.equal(tools.get(name, child), source, 'the ancestor source wins at acquisition')
    retire.dispose()
    retire = undefined
    remove()
    remove = undefined
    next = await acquire(child.ctx, child, name, canonical)
    next.grant(grant(child, 'own'))
    assert.ok(tools.get(name, child), 'a closed generation cannot answer from a pre-removal view')
  } finally {
    next?.dispose(); remove?.(); retire?.dispose()
    await shutdown(ctx)
  }
})

// A consumer can release the last lease from inside the registration notification.
// The close cannot see the registration yet, so refresh must withdraw it afterwards
// and must not repopulate the view the close dropped.
await test('a registration closed from its own notification is withdrawn, not cached', async () => {
  const { ctx, tools } = await bootHost()
  let first, second, next, remove, stop
  try {
    const a = agentScope(ctx, 'postclose-a')
    const lifetime = 'dsh-ops: registry publication lease'
    const baseline = liveEffects(a.ctx, lifetime)
    first = await acquire(a.ctx, a, name, canonical)
    second = await acquire(a.ctx, a, name, canonical)
    const source = { ...canonical, name, execute: async () => ({ source: 'global' }) }
    let once = false
    stop = ctx.on('tools/change', () => {
      if (once) return
      once = true
      remove = tools.register(source)
      first.dispose(); second.dispose()
    }, { global: true, prepend: true })
    first.grant(grant(a, 'own'))
    stop(); stop = undefined
    assert.equal(liveEffects(a.ctx, lifetime), baseline, 'the lease of a closed generation is gone')
    assert.equal(definitionsNamed(tools, a, name), 1, 'the late registration was withdrawn, leaving only the source')
    remove(); remove = undefined
    const c = agentScope(ctx, 'postclose-c')
    next = await acquire(c.ctx, c, name, canonical)
    next.grant(grant(c, 'c'))
    assert.ok(tools.get(name, c), 'a stale view must not suppress the next generation')
  } finally {
    stop?.(); remove?.(); next?.dispose(); second?.dispose(); first?.dispose()
    await shutdown(ctx)
  }
})

await test('step admission revalidates a stale fallback and withdraws it', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const parent = agentScope(ctx, 'parent-admission'), child = agentScope(ctx, 'child-admission', parent)
    const lease = await acquire(child.ctx, child, name, canonical)
    lease.grant(grant(child, 'fallback'))
    const source = { ...canonical, name, execute: async () => ({ source: 'ancestor' }) }
    const remove = parent.ctx.get('tools').register(source)
    // The bare change is still queued; assembling a step must not admit the
    // fallback on the strength of the view the change invalidated.
    assert.notEqual(tools.get(name, child), source)
    const step = await prepareStep(ctx, child); steps.push(step)
    assert.equal(tools.get(name, child), source, 'admission withdrew the stale fallback')
    assert.equal(tools.executable(name, child, step.toolSet), undefined, 'the fallback is not admitted')
    const fresh = await prepareStep(ctx, child); steps.push(fresh)
    assert.equal(tools.executable(name, child, fresh.toolSet), source, 'a fresh step admits the ancestor source')
    remove()
    await new Promise(resolve => setImmediate(resolve))
    lease.dispose()
  } finally { steps.forEach(step => step.dispose()); await shutdown(ctx) }
})
await test('hidden ancestor is discovered without bypassing child or parent deny', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const parent = agentScope(ctx, 'parent'), child = agentScope(ctx, 'child', parent)
    const source = { ...canonical, name, execute: async () => ({ source: 'global' }) }
    const remove = tools.register(source)
    const deny = parent.ctx.get('tools').restrict({ deny: [name] })
    const childDeny = child.ctx.get('tools').restrict({ deny: [name] })
    const lease = await acquire(child.ctx, child, name, canonical)
    lease.grant(grant(child, 'must-not-run'))
    const step = await prepareStep(ctx, child); steps.push(step)
    assert.equal(tools.executable(name, child, step.toolSet), undefined)
    assert.equal(tools.get(name, child), undefined)
    childDeny(); deny()
    assert.equal(tools.get(name, child), source)
    remove()
    assert.equal(tools.get(name, child), undefined)
    lease.dispose()
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})
await test('entitlement snapshots prevent silent A to B transfer and expansion', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const a = agentScope(ctx, 'a')
    const lease = await acquire(ctx, undefined, name, canonical)
    const A = grant(a, 'A'), B = grant(a, 'B', { entitled: false })
    const revokeA = lease.grant(A), revokeB = lease.grant(B)
    const old = await prepareStep(ctx, a); steps.push(old)
    A.entitled = false; B.entitled = true
    assert.deepEqual((await call(ctx, a, old)).value, { source: 'A' }, 'caller mutation cannot transfer entitlement')
    revokeA(); revokeB()
    lease.grant(B)
    assert.equal((await call(ctx, a, old)).isError, true)
    const fresh = await prepareStep(ctx, a); steps.push(fresh)
    assert.deepEqual((await call(ctx, a, fresh)).value, { source: 'B' })
    lease.dispose()
    const empty = await acquire(ctx, undefined, name, canonical)
    const denied = grant(a, 'denied', { entitled: false })
    const revoke = empty.grant(denied)
    const excluded = await prepareStep(ctx, a); steps.push(excluded)
    denied.entitled = true
    assert.equal(tools.executable(name, a, excluded.toolSet), undefined)
    revoke(); empty.grant(denied)
    assert.equal(tools.executable(name, a, excluded.toolSet), undefined)
    empty.dispose()
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})

await test('failed refresh rolls back membership and throwing cancels do not stop cleanup', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const a = agentScope(ctx, 'a')
    let fail = true, canceled = 0
    const unstable = { ...canonical, get output() {
      if (fail) throw new Error('injected canonical failure')
      return canonical.output
    } }
    const lease = await acquire(ctx, undefined, name, unstable)
    const failed = grant(a, 'failed', { cancel: () => { ++canceled; throw new Error('failed cancel') } })
    assert.throws(() => lease.grant(failed), AggregateError)
    assert.equal(canceled, 1)
    assert.equal(tools.get(name), undefined)
    fail = false
    // The same consumer is reusable only if failed insertion really rolled back.
    lease.grant({ ...failed, cancel: () => { ++canceled; throw new Error('cancel A') } })
    lease.grant(grant(a, 'second', { cancel: () => { ++canceled; throw new Error('cancel B') } }))
    assert.throws(() => lease.dispose(), AggregateError)
    assert.equal(canceled, 3)
    assert.equal(tools.get(name), undefined)
    lease.dispose()
    const replacement = await acquire(ctx, undefined, name, canonical)
    replacement.grant(grant(a, 'replacement'))
    assert.ok(tools.get(name), 'closed entry and its listener must not interfere')
    replacement.dispose()
  } finally { await shutdown(ctx) }
})
await test('descendant leases retain their source owner, dispatch and ancestor restrictions', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const parent = agentScope(ctx, 'parent'), child = agentScope(ctx, 'child', parent)
    const first = await acquire(ctx, undefined, name, canonical)
    let executions = 0
    first.grant(grant(parent, 'parent', { dispatch: async () => { ++executions; return { source: 'parent' } } }))
    const second = await acquire(child.ctx, child, name, canonical)
    second.grant(grant(child, 'child', { dispatch: async () => { ++executions; return { source: 'child' } } }))
    const pa = await prepareStep(ctx, parent), ch = await prepareStep(ctx, child); steps.push(pa, ch)
    assert.equal(tools.get(name, parent), tools.get(name, child), 'one inherited source definition')
    assert.deepEqual((await call(ctx, parent, pa)).value, { source: 'parent' })
    assert.deepEqual((await call(ctx, child, ch)).value, { source: 'child' })
    const deny = parent.ctx.get('tools').restrict({ deny: [name] })
    const blocked = await prepareStep(ctx, child); steps.push(blocked)
    assert.equal((await call(ctx, child, blocked)).isError, true)
    assert.equal(executions, 2, 'ancestor deny must stop dispatch')
    deny()
    second.dispose()
    const fresh = await prepareStep(ctx, parent); steps.push(fresh)
    assert.deepEqual((await call(ctx, parent, fresh)).value, { source: 'parent' })
    const absent = await prepareStep(ctx, child); steps.push(absent)
    assert.equal(tools.executable(name, child, absent.toolSet), undefined)
    await assert.rejects(acquire(child.ctx, child, name, { ...canonical }), /Conflicting canonical/)
    first.dispose()
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})

await test('source context unload cancels all leases even after parent lease release', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const parent = { id: 'parent', session: { id: 'parent' } }
    const source = createScope(ctx, parent); parent.ctx = source.ctx
    const child = agentScope(ctx, 'child', parent)
    const first = await acquire(parent.ctx, parent, name, canonical)
    let canceled = 0
    first.grant(grant(parent, 'parent', { cancel: () => { ++canceled } }))
    const second = await acquire(child.ctx, child, name, canonical)
    second.grant(grant(child, 'child', { cancel: () => { ++canceled; throw new Error('cancel child') } }))
    second.grant(grant(parent, 'parent-via-child', { cancel: () => { ++canceled; throw new Error('cancel parent') } }))
    first.dispose()
    assert.equal(canceled, 1)
    const pa = await prepareStep(ctx, parent), ch = await prepareStep(ctx, child); steps.push(pa, ch)
    assert.deepEqual((await call(ctx, child, ch)).value, { source: 'child' })
    await source.dispose()
    assert.equal(canceled, 3, 'throwing cancel must not prevent remaining cancellation')
    assert.equal(tools.get(name, parent), undefined)
    assert.equal(tools.get(name, child), undefined)
    assert.equal((await call(ctx, parent, pa)).isError, true)
    assert.equal((await call(ctx, child, ch)).isError, true)
    assert.throws(() => second.grant(grant(child, 'resurrection')), /disposed/)
    second.dispose()
    assert.equal(canceled, 3, 'lease release after source unload cannot cancel twice')
  } finally { steps.forEach(s => s.dispose()); await shutdown(ctx) }
})
const bounded = async work => {
  let timer
  try { return await Promise.race([work, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Cancellation did not settle within deadline')), 500)
  })]) } finally { clearTimeout(timer) }
}
await test('real host validates bounded cancellation of uncooperative dispatch and observes late rejection', async () => {
  const { ctx, tools } = await bootHost()
  const steps = [], unhandled = []
  const observe = error => unhandled.push(error)
  process.on('unhandledRejection', observe)
  try {
    for (const mode of ['revoke', 'caller', 'unload']) {
      const a = { id: mode, session: { id: mode } }
      const source = createScope(ctx, a); a.ctx = source.ctx
      const schema = { ...canonical, output: { schema: outcomeSchema({ type: 'object' }), render: () => [] } }
      const lease = await acquire(a.ctx, a, name, schema)
      let started, rejectLate, dispatchSignal, calls = 0
      const entered = new Promise(resolve => { started = resolve })
      const dispatch = (_args, exec) => {
        ++calls; dispatchSignal = exec.signal; started()
        return new Promise((_, reject) => { rejectLate = reject })
      }
      const revoke = lease.grant(grant(a, 'uncooperative', { dispatch }))
      const step = await prepareStep(ctx, a); steps.push(step)
      const caller = new AbortController()
      const work = executeCall(ctx, { agent: a, name, toolSet: step.toolSet, arguments: {}, callId: mode, signal: caller.signal })
      await entered
      if (mode === 'caller') caller.abort()
      else if (mode === 'unload') await bounded(source.dispose())
      else {
        revoke()
        lease.grant(grant(a, 'replacement', { dispatch: async () => { ++calls; return { status: 'completed', data: {} } } }))
      }
      const result = await bounded(work)
      if (mode === 'caller') {
        // The host owns the outer caller-abort receipt; registrar still bounds its handoff.
        assert.equal(result.isError, true)
        assert.equal(result.error.info.code, 'ABORTED')
      } else {
        assert.equal(result.isError, false, JSON.stringify(result))
        assert.equal(result.value.status, 'unknown')
        assert.equal(result.value.error.code, 'RESULT_UNKNOWN')
        assert.equal(result.value.error.effectState, 'unknown')
        assert.equal(result.value.error.retry, 'never')
      }
      assert.equal(dispatchSignal.aborted, true)
      assert.equal(calls, 1, 'new grant cannot take over or replay work')
      if (mode !== 'unload') {
        rejectLate(new Error('late provider rejection'))
        await new Promise(resolve => setImmediate(resolve))
        if (mode !== 'caller') assert.equal(result.value.status, 'unknown', 'late settlement cannot replace receipt')
      }
      lease.dispose()
      await bounded(source.dispose())
    }
    assert.deepEqual(unhandled, [])
  } finally {
    process.removeListener('unhandledRejection', observe)
    steps.forEach(step => step.dispose()); await shutdown(ctx)
  }
})
await test('already aborted real host call does not start dispatch', async () => {
  const { ctx } = await bootHost()
  let step
  try {
    const a = agentScope(ctx, 'pre-aborted')
    const schema = { ...canonical, output: { schema: outcomeSchema({ type: 'object' }), render: () => [] } }
    const lease = await acquire(ctx, undefined, name, schema)
    let calls = 0
    lease.grant(grant(a, 'never', { dispatch: async () => { ++calls; return { status: 'completed', data: {} } } }))
    step = await prepareStep(ctx, a)
    const caller = new AbortController(); caller.abort()
    const result = await executeCall(ctx, { agent: a, name, toolSet: step.toolSet, arguments: {}, callId: 'pre-aborted', signal: caller.signal })
    assert.equal(calls, 0)
    assert.notEqual(result.value?.error?.code, 'RESULT_UNKNOWN')
    assert.ok(result.isError || result.value?.error?.effectState === 'none')
    lease.dispose()
  } finally { step?.dispose(); await shutdown(ctx) }
})

await test('real membership change invalidates shared old steps without side effects and fresh resolve recovers', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    const a = agentScope(ctx, 'rotation-a'), b = agentScope(ctx, 'rotation-b')
    const lease = await acquire(ctx, undefined, name, canonical)
    let effects = 0
    const revoke = lease.grant(grant(a, 'old-a'))
    lease.grant(grant(b, 'b', { dispatch: async () => { ++effects; return { source: 'b' } } }))
    const oldA = await prepareStep(ctx, a), oldB = await prepareStep(ctx, b); steps.push(oldA, oldB)
    revoke(); lease.grant(grant(a, 'new-a'))
    for (const [agent, step] of [[a, oldA], [b, oldB]]) {
      assert.equal(tools.executable(name, agent, step.toolSet), undefined)
      const result = await call(ctx, agent, step)
      assert.equal(result.isError, true)
      assert.equal(result.error.info.code, 'UNKNOWN_TOOL')
    }
    assert.equal(effects, 0, 'no automatic replay or dispatch under invalidated step')
    const freshA = await prepareStep(ctx, a), freshB = await prepareStep(ctx, b); steps.push(freshA, freshB)
    assert.deepEqual((await call(ctx, a, freshA)).value, { source: 'new-a' })
    assert.deepEqual((await call(ctx, b, freshB)).value, { source: 'b' })
    assert.equal(effects, 1)
    lease.dispose()
  } finally { steps.forEach(step => step.dispose()); await shutdown(ctx) }
})

report('publication-registrar')
