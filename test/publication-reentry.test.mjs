import { createScope } from '@deepseek-ai/dsh-scope'
import { sessionPlugins, createSession, appendPluginRecord } from './lib/sessions.mjs'
import { publicationRegistration, publicationReady, publicationPending, appendReentry } from '../lib/publication/reentry.js'
import { acquire } from '../lib/publication/registrar.js'
import { publicToolName } from '../lib/policy.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { prepareStep } from './lib/executor.mjs'
import { definitionsOf, executableOf } from './lib/tools-service.mjs'
import { assert, test, report } from './lib/harness.mjs'

const refusal = () => new Error('session append cannot reenter while another append is being published')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const ready = async dispose => {
  let timer
  try {
    await Promise.race([publicationReady(dispose), new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('publication did not settle within 4s')), 4000)
    })])
  } finally { clearTimeout(timer) }
}
const definition = name => ({ name, description: name, parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })

await test('classification is total and ordinary errors remain synchronous without retries', async () => {
  const { ctx } = await bootHost()
  try {
    assert.equal(appendReentry(refusal()), true)
    assert.equal(appendReentry({ cause: refusal() }), false)
    const hostile = { get message() { throw new Error('getter must be contained') } }
    assert.equal(appendReentry(hostile), false)
    let attempts = 0
    assert.throws(() => publicationRegistration(ctx, () => { ++attempts; throw hostile }), error => error === hostile)
    await wait(100)
    assert.equal(attempts, 1)
  } finally { await shutdown(ctx) }
})

await test('two hundred scopes share one bounded refusal queue and recover without another event', async () => {
  const { ctx, tools } = await bootHost()
  let locked = true, attempts = 0
  const messages = [], leases = [], scopes = []
  ctx.logger.warn = message => messages.push(message)
  try {
    for (let i = 0; i < 200; ++i) {
      const agent = { id: `queued-${i}` }, scope = createScope(ctx, agent)
      scopes.push({ agent, scope })
      leases.push(publicationRegistration(scope.ctx, () => {
        ++attempts
        if (locked) throw refusal()
        return scope.ctx.get('tools').register(definition('queue-fixture'))
      }))
    }
    assert.equal(attempts, 1, 'new sessions must not bypass the shared cooldown')
    await wait(1150)
    assert.ok(attempts <= 5, `held window made ${attempts} registry attempts`)
    assert.ok(messages.length <= 2, messages.join('\n'))
    for (const { agent } of scopes) assert.equal(tools.get('queue-fixture', agent), undefined)
    locked = false
    await Promise.all(leases.map(ready))
    for (const { agent } of scopes) assert.ok(tools.get('queue-fixture', agent))
    const recovery = messages.find(message => message.includes('recovered after'))
    assert.match(recovery, /\d+ refusal\(s\) \([1-9]\d* suppressed\)/)
  } finally { leases.forEach(dispose => dispose()); await shutdown(ctx) }
})

await test('an owed retry keeps the event loop alive until its registration lands', async () => {
  const { ctx, tools } = await bootHost()
  const agent = { id: 'keepalive' }, scope = createScope(ctx, agent)
  let locked = true
  const timers = () => process.getActiveResourcesInfo().filter(type => type === 'Timeout').length
  try {
    // An unref'd retry timer leaves a process whose only outstanding work is the
    // retry with an empty loop, so Node reports an unsettled top-level await and
    // exits 13 before the owed write can land (#1098).
    const before = timers()
    const dispose = publicationRegistration(scope.ctx, () => {
      if (locked) throw refusal()
      return scope.ctx.get('tools').register(definition('keepalive-fixture'))
    })
    assert.equal(publicationPending(dispose), true)
    assert.equal(timers(), before + 1, 'an owed retry must hold a ref\'d timer')
    locked = false
    await ready(dispose)
    assert.ok(tools.get('keepalive-fixture', agent))
    dispose()
  } finally { locked = false; await shutdown(ctx) }
})

await test('refused withdrawal retains its undo and precedes a queued replacement', async () => {
  const { ctx, tools } = await bootHost()
  const agent = { id: 'withdraw-queue' }, scope = createScope(ctx, agent)
  let locked = false, removals = 0
  try {
    const original = publicationRegistration(scope.ctx, () => {
      const undo = scope.ctx.get('tools').register(definition('queue-fixture'))
      return () => { ++removals; if (locked) throw refusal(); undo() }
    })
    locked = true
    original()
    assert.ok(tools.get('queue-fixture', agent), 'refused pre-mutation cleanup must retain the actual layer')
    const replacement = publicationRegistration(scope.ctx, () => scope.ctx.get('tools').register(definition('queue-fixture')))
    assert.equal(removals, 1, 'queued replacement cannot inline-retry an owed withdrawal')
    locked = false
    await ready(replacement)
    assert.equal(removals, 2)
    assert.ok(tools.get('queue-fixture', agent))
    replacement()
    assert.equal(tools.get('queue-fixture', agent), undefined)
  } finally { await shutdown(ctx) }
})

await test('scope teardown cancels pending publication and automatic host effects leave no residue', async () => {
  const { ctx, tools } = await bootHost()
  let locked = true, attempts = 0
  const agent = { id: 'cancel-queue' }, scope = createScope(ctx, agent)
  try {
    const pending = publicationRegistration(scope.ctx, () => {
      ++attempts
      if (locked) throw refusal()
      return scope.ctx.get('tools').register(definition('queue-fixture'))
    })
    await scope.dispose()
    await assert.rejects(publicationReady(pending), /cancelled/)
    locked = false
    await wait(100)
    assert.equal(attempts, 1)
    assert.deepEqual(definitionsOf(tools, agent), [])
    const other = { id: 'automatic-cleanup' }, otherScope = createScope(ctx, other)
    publicationRegistration(otherScope.ctx, () => {
      const undo = otherScope.ctx.get('tools').register(definition('automatic-fixture'))
      return () => { if (locked) throw refusal(); undo() }
    })
    locked = true
    await otherScope.dispose()
    locked = false
    await wait(100)
    assert.deepEqual(definitionsOf(tools, other), [], 'the host-owned effect and queued wrapper must both settle')
  } finally { await shutdown(ctx) }
})

await test('a permanent error after cooldown rejects readiness once and never retries', async () => {
  const { ctx } = await bootHost()
  let locked = true, failures = 0
  const messages = []
  ctx.logger.warn = message => messages.push(message)
  try {
    const blocker = publicationRegistration(ctx, () => { if (locked) throw refusal(); return () => {} })
    const failed = publicationRegistration(ctx, () => { ++failures; throw new Error('permanent configuration error') })
    locked = false
    await ready(blocker)
    await assert.rejects(publicationReady(failed), /permanent configuration error/)
    assert.equal(publicationPending(failed), false, 'permanent failure must not freeze controller reconciliation as pending')
    await wait(150)
    assert.equal(failures, 1)
    assert.equal(messages.filter(message => message.includes('permanent configuration error')).length, 1)
  } finally { await shutdown(ctx) }
})

await test('shared lease readiness follows a queued grant generation replaced by another consumer', async () => {
  const { ctx, tools } = await bootHost()
  const agent = { id: 'shared-ready-generation' }, scope = createScope(ctx, agent)
  const name = publicToolName('stat'), { name: _name, execute: _execute, ...canonical } = definition(name)
  let locked = true, first, second
  try {
    const blocker = publicationRegistration(ctx, () => { if (locked) throw refusal(); return () => {} })
    first = await acquire(scope.ctx, agent, name, canonical)
    second = await acquire(scope.ctx, agent, name, canonical)
    const dispatch = async () => ({})
    first.grant({ consumer: {}, agent, token: {}, entitled: true, dispatch })
    const readiness = first.ready()
    void readiness.catch(() => {})
    second.grant({ consumer: {}, agent, token: {}, entitled: true, dispatch })
    locked = false
    await ready(blocker)
    await readiness
    await second.ready()
    assert.ok(tools.get(name, agent), 'both consumer leases await the current shared registration')
    assert.equal(definitionsOf(tools, agent).filter(tool => tool.name === name).length, 1)
  } finally { locked = false; first?.dispose(); second?.dispose(); await shutdown(ctx) }
})

await test('synchronous cancellation during queued registration retains a refused undo before replacement', async () => {
  const { ctx, tools } = await bootHost()
  const agent = { id: 'cancel-during-register' }, scope = createScope(ctx, agent)
  let held = true, refuseUndo = true, target, replacement, cancelled = false
  try {
    const blocker = publicationRegistration(ctx, () => { if (held) throw refusal(); return () => {} })
    const unwatch = ctx.on('tools/change', () => {
      if (cancelled || !target || !tools.get('in-flight-fixture', agent)) return
      cancelled = true
      target()
      replacement = publicationRegistration(scope.ctx, () => scope.ctx.get('tools').register(definition('in-flight-fixture')))
    })
    target = publicationRegistration(scope.ctx, () => {
      const undo = scope.ctx.get('tools').register(definition('in-flight-fixture'))
      return () => { if (refuseUndo) throw refusal(); undo() }
    })
    held = false
    await ready(blocker)
    await assert.rejects(publicationReady(target), /cancelled during/)
    assert.ok(tools.get('in-flight-fixture', agent), 'refused synchronous cancellation still owes the exact undo')
    refuseUndo = false
    await ready(replacement)
    assert.equal(definitionsOf(tools, agent).filter(tool => tool.name === 'in-flight-fixture').length, 1)
    replacement()
    assert.equal(tools.get('in-flight-fixture', agent), undefined)
    unwatch()
  } finally { held = false; refuseUndo = false; await shutdown(ctx) }
})

await test('real session append ordering rolls back refused registry effects and recovers grant rotation', async () => {
  const { ctx, tools } = await bootHost()
  const steps = []
  try {
    for (const plugin of sessionPlugins) await ctx.plugin(plugin)
    const session = createSession(ctx, 'real-publication-reentry')
    const agent = { id: 'real-publication-reentry', session }
    agent.ctx = createScope(ctx, agent).ctx
    const { name, execute: _execute, ...canonical } = definition('grant-fixture')
    const lease = await acquire(agent.ctx, agent, name, canonical)
    const grant = { consumer: {}, agent, token: {}, entitled: true, dispatch: async () => ({ source: 'current' }) }
    let revoke = lease.grant(grant)
    const old = await prepareStep(ctx, agent); steps.push(old)
    let rotate = false, rejected = 0
    ctx.on('tools/change', () => {
      try { appendPluginRecord(session, 'plugin:reentry/registry', {}) }
      catch (error) { ++rejected; throw error }
    })
    ctx.on('session/event', (_session, event) => {
      if (event.type !== 'plugin:reentry/trigger' || rotate) return
      rotate = true
      revoke()
      revoke = lease.grant({ ...grant, token: {} })
    })
    appendPluginRecord(session, 'plugin:reentry/trigger', {})
    assert.ok(rejected > 0, 'the actual host append lock must reject the nested append')
    assert.equal(executableOf(tools, name, agent, old.toolSet), undefined, 'old captured admission cannot gain the replacement grant')
    await wait(100)
    const fresh = await prepareStep(ctx, agent); steps.push(fresh)
    assert.ok(executableOf(tools, name, agent, fresh.toolSet), 'a fresh step recovers without a further host event')
    assert.equal(definitionsOf(tools, agent).filter(tool => tool.name === name).length, 1)
    revoke(); lease.dispose()
    assert.equal(tools.get(name, agent), undefined)
  } finally { steps.forEach(step => step.dispose()); await shutdown(ctx) }
})

report('publication-reentry')
