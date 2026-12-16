/**
 * Batching guidance coexistence: an active dsh-fast-mode section wins, while
 * dsh-ops keeps its original user-role delivery whenever the peer is silent.
 */
import fs from 'node:fs'
import path from 'node:path'
import { assert, report, test, waitFor, withTempDir } from './lib/harness.mjs'
import { requireWorker } from './lib/boundary.mjs'
import { bootLoop } from './lib/agent-loop.mjs'
import { entryRow } from './lib/ptc-entry.mjs'
import { lookupOf } from './lib/tools-service.mjs'
import { activeBatchingOwner } from '../lib/ptc/batching-peers.js'

requireWorker('batching-peer')

const FAST_MODE_SECTION = 'fast-mode:execution-speed'
const FAST_MODE_TEXT = 'Fast-mode fixture: batch independent calls in one assistant message.'
const LESSON_KIND = 'dsh-ops:batching-guidance'
const NOTICE_KIND = 'dsh-ops:batching-notice'
const THIN_PROGRAM = "const row = await tools.ops_inspect_local_file({ path: 'peer-note' })\ninspect(row)"
const BYPASS_PROGRAM = "const out = await tools.ops_bash({ command: 'cat peer-note' })\ninspect(out)"
const messagesOfKind = (request, kind) => request.messages.filter(message => message.source?.kind === kind)
const textOf = message => (message.content ?? []).map(part => part.text ?? '').join('')
const requestText = request => JSON.stringify(request.messages)
const noticeLogs = logs => logs.filter(line => line.startsWith('dsh-ops batching:'))

/** A peer with fast-mode's real section name and its per-session empty rendering. */
function fastModeFixture(state) {
  return { name: 'fast-mode-fixture', inject: ['systemPrompt'], apply(ctx) {
    ctx.systemPrompt.section({ name: FAST_MODE_SECTION, order: 520, text: () => state.active ? FAST_MODE_TEXT : '' })
  } }
}

async function bootWithPeer(root, state, preset = 'ptc') {
  const switches = preset === 'ptc' ? { batchingGuidance: true, batchingTelemetry: true } : { batchingTelemetry: true }
  const anchor = preset === 'ops-ptc' ? 'ops_discover_tool' : 'ops_load_sdk'
  const host = await bootLoop(root, { ptcMode: true, preset, row: entryRow(preset, { switches }), hostPlugins: [fastModeFixture(state)] })
  const warnings = []
  const infos = []
  host.ctx.logger.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  host.ctx.logger.info = (...args) => { infos.push(args.map(String).join(' ')) }
  const agent = await host.agent()
  await waitFor(() => lookupOf(host.ctx.get('tools'), anchor, agent) !== undefined)
  return { host, agent, warnings, infos }
}

const yieldWarnings = warnings => warnings.filter(line => line.includes('dsh-ops: batching guidance yields'))

await test('only rendered guidance in a known producer section claims ownership', () => {
  const section = (text, name = FAST_MODE_SECTION) => [{ name, text }]
  assert.equal(activeBatchingOwner(section(FAST_MODE_TEXT))?.plugin, 'dsh-fast-mode')
  assert.equal(activeBatchingOwner(section('')), undefined)
  assert.equal(activeBatchingOwner(section(' \n\t ')), undefined, 'a registered but silent section is not guidance')
  assert.equal(activeBatchingOwner(section(FAST_MODE_TEXT, 'another-plugin:guidance')), undefined)
})

await test('an active dsh-fast-mode section suppresses the lesson and logs one winner', () => withTempDir('batching-peer-active', async root => {
  const state = { active: true }
  const { host, agent, warnings } = await bootWithPeer(root, state)
  try {
    const seen = []
    for (let turn = 0; turn < 2; turn += 1) {
      await host.run(agent, [request => { seen.push(request); return [] }])
    }
    assert.equal(seen.length, 2)
    for (const request of seen) {
      assert.ok(requestText(request).includes(FAST_MODE_TEXT), 'the peer guidance is on the wire')
      assert.equal(messagesOfKind(request, LESSON_KIND).length, 0, 'dsh-ops injects no lesson while the peer is active')
      assert.equal(messagesOfKind(request, NOTICE_KIND).length, 0)
    }
    const logged = yieldWarnings(warnings)
    assert.equal(logged.length, 1, 'two turns still produce one winner line: ' + JSON.stringify(logged))
    assert.match(logged[0], /dsh-fast-mode/)
    assert.equal(logged[0].includes('\n'), false, 'the diagnostic is a single line')

    state.active = false
    let alone
    await host.run(agent, [request => { alone = request; return [] }])
    const lessons = messagesOfKind(alone, LESSON_KIND)
    assert.equal(lessons.length, 1, 'dsh-ops teaches once the peer stops rendering guidance')
    assert.equal(lessons[0].role, 'user', 'the original role is preserved, not lowered to dodge duplication')
    assert.match(textOf(lessons[0]), /^# Batch tool calls/)
    assert.equal(yieldWarnings(warnings).length, 1, 'resuming dsh-ops does not repeat the yield line')
  } finally { await host.close() }
}))

await test('sibling sessions decide ownership independently', () => withTempDir('batching-peer-siblings', async root => {
  const activeSessions = new Set()
  const perSession = { name: 'fast-mode-per-session-fixture', inject: ['systemPrompt'], apply(ctx) {
    ctx.systemPrompt.section({ name: FAST_MODE_SECTION, order: 520,
      text: context => activeSessions.has(context.session?.id) ? FAST_MODE_TEXT : '' })
  } }
  const host = await bootLoop(root, { ptcMode: true, preset: 'ptc', row: entryRow('ptc', { switches: { batchingGuidance: true } }), hostPlugins: [perSession] })
  const warnings = []
  host.ctx.logger.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  try {
    const governedAgent = await host.agent()
    const soloAgent = await host.agent()
    for (const agent of [governedAgent, soloAgent]) {
      await waitFor(() => lookupOf(host.ctx.get('tools'), 'ops_load_sdk', agent) !== undefined)
    }
    activeSessions.add(governedAgent.session.id)
    let governed, solo
    await host.run(governedAgent, [request => { governed = request; return [] }])
    await host.run(soloAgent, [request => { solo = request; return [] }])
    assert.ok(requestText(governed).includes(FAST_MODE_TEXT))
    assert.equal(messagesOfKind(governed, LESSON_KIND).length, 0)
    assert.equal(requestText(solo).includes(FAST_MODE_TEXT), false)
    const lessons = messagesOfKind(solo, LESSON_KIND)
    assert.equal(lessons.length, 1, 'the peer switched on for one session does not silence its sibling')
    assert.equal(lessons[0].role, 'user')
    assert.equal(yieldWarnings(warnings).length, 1, 'the peer is named once for the whole mount')
  } finally { await host.close() }
}))

await test('per-session switching suppresses notices after the lesson and restores them when off', () => withTempDir('batching-peer-toggle', async root => {
  fs.writeFileSync(path.join(root, 'peer-note'), 'batching peer fixture\n')
  const state = { active: false }
  const { host, agent, warnings, infos } = await bootWithPeer(root, state)
  try {
    let first
    await host.run(agent, [request => { first = request; return [] }])
    assert.equal(messagesOfKind(first, LESSON_KIND).length, 1)
    assert.equal(yieldWarnings(warnings).length, 0, 'a silent peer leaves delivery unchanged')

    state.active = true
    let governed
    const suppressed = await host.run(agent, [
      () => [{ name: 'run_code', args: { description: 'Run one thin inspection', code: THIN_PROGRAM } }],
      request => { governed = request; return [] },
    ])
    assert.equal(suppressed.requests.length, 2)
    assert.equal(suppressed.results[0]?.result.isError, false, JSON.stringify(suppressed.results[0]?.result))
    assert.ok(governed, 'the second request was captured')
    assert.ok(requestText(governed).includes(FAST_MODE_TEXT))
    assert.equal(messagesOfKind(governed, NOTICE_KIND).length, 0, 'the active peer suppresses dsh-ops corrective notices')
    assert.equal(messagesOfKind(governed, LESSON_KIND).length, 1, 'the previously committed lesson is history, not injected again')
    assert.equal(yieldWarnings(warnings).length, 1)
    assert.match(yieldWarnings(warnings)[0], /dsh-fast-mode/)
    assert.equal(noticeLogs(infos).length, 0, 'a suppressed notice is not reported as delivered')

    state.active = false
    let corrected
    const restored = await host.run(agent, [
      () => [{ name: 'run_code', args: { description: 'Run one thin inspection', code: THIN_PROGRAM } }],
      request => { corrected = request; return [] },
    ])
    assert.equal(restored.requests.length, 2)
    assert.equal(restored.results[0]?.result.isError, false, JSON.stringify(restored.results[0]?.result))
    assert.ok(corrected, 'the second request was captured')
    const notices = messagesOfKind(corrected, NOTICE_KIND)
    assert.equal(notices.length, 1, 'turning the peer off restores dsh-ops corrective notices')
    assert.equal(notices[0].role, 'user')
    assert.match(textOf(notices[0]), /did not open with a plan line/)
    assert.equal(messagesOfKind(corrected, LESSON_KIND).length, 1, 'the one-time lesson is not replayed')
    assert.equal(yieldWarnings(warnings).length, 1, 'the winner is still logged only once')
    assert.equal(noticeLogs(infos).length, 1, 'telemetry reports the delivered notice once')
    assert.match(noticeLogs(infos)[0], /category=plan/)
  } finally { await host.close() }
}))

await test('ops-ptc scoped bypass notices also yield to an active dsh-fast-mode section', () => withTempDir('batching-peer-ops-ptc', async root => {
  fs.writeFileSync(path.join(root, 'peer-note'), 'batching peer fixture\n')
  const state = { active: true }
  const { host, agent, warnings, infos } = await bootWithPeer(root, state, 'ops-ptc')
  try {
    let governed
    await host.run(agent, [
      () => [{ name: 'run_code', args: { description: 'Bypass file API via shell', code: BYPASS_PROGRAM } }],
      request => { governed = request; return [] },
    ])
    assert.ok(governed)
    assert.equal(messagesOfKind(governed, NOTICE_KIND).length, 0, 'active peer suppresses ops-ptc bypass notices')
    assert.equal(yieldWarnings(warnings).length, 1)
    assert.equal(noticeLogs(infos).length, 0)

    state.active = false
    let corrected
    await host.run(agent, [
      () => [{ name: 'run_code', args: { description: 'Bypass file API via shell', code: BYPASS_PROGRAM } }],
      request => { corrected = request; return [] },
    ])
    const notices = messagesOfKind(corrected, NOTICE_KIND)
    assert.equal(notices.length, 1, 'turning the peer off restores ops-ptc bypass notices')
    assert.equal(notices[0].role, 'user')
    assert.match(textOf(notices[0]), /Use admitted file APIs for file work/)
    assert.equal(noticeLogs(infos).length, 1)
    assert.match(noticeLogs(infos)[0], /category=bypass/)
  } finally { await host.close() }
}))

report('batching-peer')
