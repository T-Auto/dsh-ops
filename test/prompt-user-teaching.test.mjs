/**
 * The batching lesson and the corrective notices ride the pre-step batch as
 * user-role text carrying the plugin source.
 *
 * The lesson is one user-role message on the first accepted batch, before the
 * model's first request; a violation queues one short notice that the next
 * pre-step appends the same way. Neither carries a plugin envelope or a
 * tool-result context, so the model reads them as the instruction that governs
 * the task. The source kind is the plugin's own, never `user`, so Chat files
 * them under their producer instead of drawing a user bubble.
 */
import { createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { apply } from '../lib/index.js'
import { publicToolName } from '../lib/policy.js'
import { MODE_IDS } from '../lib/presets/types.js'
import { BATCHING_GUIDANCE_ID, BATCHING_NOTICE_ID } from '../lib/ptc/teaching.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { prepareStep, executeCall, selectExecutor } from './lib/executor.mjs'
import { assert, test, report, waitFor, withTempDir } from './lib/harness.mjs'
import { definitionsOf } from './lib/tools-service.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'

requireWorker('prompt-user-teaching')
let sequence = 0

const names = (ctx, agent) => definitionsOf(ctx.get('tools'), agent, agent.prepared?.toolSet).map(tool => tool.name).sort()

async function scoped(parent, key, parentKey) {
  let result
  await parent.plugin({ inject: ['tools'], apply: inner => {
    result = createScope(inner, key, parentKey ? { parent: parentKey } : undefined).ctx
  } })
  return result
}

async function setExecutor(agent, mode) {
  agent.prepared?.dispose()
  agent.disposeExecutor?.()
  await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
    agent.disposeExecutor = selectExecutor(inner, mode)
  } })
  // A captured step belongs to its original registry. After a switch the host
  // prepares a new step before it dispatches any more calls.
  if (agent.prepared) agent.prepared = await prepareStep(agent.ctx, agent)
}

/** The same merged-row fixture resident-switch uses, restricted to the ops-ptc row. */
async function setup(cwd, { mode = 'ptc', batchingGuidance = true, executor = 'ptc', allowedTools = ['stat'] } = {}) {
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem); await ctx.plugin(NodePtc)
  ctx.provide('sandboxPolicy', { resolve: ({ session } = {}) => ({ mode: session?.mode ?? 'danger-full-access', workspaceRoot: cwd, sessionId: session?.id }) })
  const presets = new Map(), agents = []
  ctx.provide('agents', { list: () => [...agents] })
  ctx.provide('agentPresets', { composedPreset: inner => presets.get(scopeParentOf(scopeOf(inner))) })
  const config = { global: {}, discovery: { binaryPath: WORKER, required: true } }
  // Exactly one row per built-in mode: the mechanical ops-ptc -> ptc replacement
  // left 'ptc' twice and dropped ops-ptc, so the fixture silently covered four
  // modes instead of five. Only the requested preset is enabled.
  for (const id of MODE_IDS) config[id] = { enabled: id === mode,
    binaryPath: WORKER, required: true, ...(id === mode ? { residentTools: true, dynamicTools: true, batchingGuidance, alwaysLoaded: ['stat'], allowedTools } : {}) }
  // The fixture must carry every built-in mode exactly once; a dropped mode is
  // invisible until something asks for it, which is how ops-ptc disappeared.
  assert.deepEqual(Object.keys(config).filter(key => MODE_IDS.includes(key)).sort(), [...MODE_IDS].sort())
  await ctx.plugin({ name: 'prompt-user-teaching-fixture', apply: inner => apply(inner, config) })
  const id = 'user-teaching-' + ++sequence, preset = await scoped(ctx, { preset: id })
  presets.set(scopeOf(preset), mode)
  const session = { id, mode: 'danger-full-access', header: { cwd }, messages: [],
    deriveMessages() { return [...this.messages] }, append() {}, read() { return [] } }
  const createAgent = async agentId => {
    const agent = { id: agentId, session }
    agent.ctx = await scoped(preset, agent, scopeOf(preset))
    await setExecutor(agent, executor)
    agents.push(agent)
    await ctx.serial('agent/created', { agent })
    agent.prepared = await prepareStep(ctx, agent)
    return agent
  }
  const agent = await createAgent(id)
  const resumeAgent = async previous => {
    agents.splice(agents.indexOf(previous), 1)
    await ctx.serial('agent/disposed', { agent: previous })
    return createAgent(id + '-resumed')
  }
  return { ctx, agent, session, resumeAgent }
}

/** Drive the real agent pre-step waterfall once, exactly as the host loop does. */
const drivePreStep = async (agent, turn) => {
  const accepted = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Start the task.' }] })
  const decision = await agent.ctx.waterfall('agent/pre-step', {
    agent, messages: [accepted], turn, step: 1, signal: new AbortController().signal,
    modelSelection: { provider: 'fixture', model: 'capture' },
  }, async () => ({ kind: 'enter', messages: [accepted] }))
  return { accepted, decision }
}
/** Full opening lesson appended as user-role text; never the accepted message itself. */
const guidanceOf = ({ accepted, decision }) => decision.messages.filter(message => message.id !== accepted.id && message.source?.kind === 'dsh-ops:batching-guidance')
/** Short corrections use a separate source so the opening lesson is never shown as repeated. */
const noticesOf = ({ accepted, decision }) => decision.messages.filter(message => message.id !== accepted.id && message.source?.kind === 'dsh-ops:batching-notice')
const textsOf = messages => messages.map(message => message.content.map(part => part.text ?? '').join('')).join('\n')

/** A compliant root program: plan line, two dispatches under Promise.all, no bypass. */
const compliantProgram = '// plan: two checks\nconst [a, b] = await Promise.all([tools.ops_stat({ path: "x" }), tools.ops_stat({ path: "y" })])\nreturn [a.status, b.status]'
const thinProgram = 'const r = await tools.ops_stat({ path: "x" })\nreturn r.status'
const rootCall = (ctx, agent, callId, code = compliantProgram) => executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
  arguments: { description: 'Fixture program', code }, callId, signal: new AbortController().signal })

await test('the opening lesson rides the first accepted pre-step as user-role text', () => withTempDir('user-teach-open', async cwd => {
  const { ctx, agent } = await setup(cwd)
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    const first = await drivePreStep(agent, 1)
    const taught = guidanceOf(first)
    assert.equal(taught.length, 1, JSON.stringify(first.decision.messages))
    assert.equal(taught[0].source.kind, 'dsh-ops:batching-guidance', 'the guidance carries its producer source, never the user source')
    assert.equal(taught[0].source.contributor, BATCHING_GUIDANCE_ID, 'the lesson has its own contributor identity')
    assert.equal(taught[0].role, 'user', 'the model still receives it as user-role text')
    const text = textsOf(taught)
    assert.match(text, /^# Batch tool calls/, 'the lesson opens the message, with no envelope')
    assert.equal(text.includes('not a user instruction'), false, 'no plugin self-narration')
    // The lesson states the mode the policy reports, so a full-access program is
    // never primed with an escalation request (#963).
    assert.match(text, /current mode: danger-full-access/)
    assert.equal(text.includes('current mode: read-only'), false)
    // It follows the user's own message in the same accepted batch.
    assert.equal(first.decision.messages.at(-1).id, taught[0].id)
  } finally { await shutdown(ctx) }
}))

await test('the lesson is spent only after its durable commit, survives reattachment, and a thin program queues one notice', () => withTempDir('user-teach-once', async cwd => {
  const { ctx, agent, resumeAgent } = await setup(cwd)
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 1)
    // No commit yet: the next pre-step teaches again instead of going silent.
    const second = await drivePreStep(agent, 2)
    assert.equal(guidanceOf(second).length, 1, 'an uncommitted delivery re-teaches')
    // Commit the delivered message exactly as the host does, then the lesson is spent.
    for (const message of guidanceOf(second)) {
      agent.session.messages.push(message)
      ctx.emit('session/event', agent.session, { type: 'user/message', data: message })
    }
    assert.equal(guidanceOf(await drivePreStep(agent, 3)).length, 0, 'the durable commit spends the lesson')
    // A newly attached agent on the same session must not teach the full lesson again.
    const resumed = await resumeAgent(agent)
    assert.equal(guidanceOf(await drivePreStep(resumed, 3)).length, 0, 'a resumed agent reuses the committed lesson')
    // A thin program earns one notice on the next pre-step; the tool result stays clean.
    const run = await rootCall(ctx, resumed, 'user-teach-thin', thinProgram)
    assert.equal(run.isError, false, JSON.stringify(run))
    assert.equal((run.additionalContexts ?? []).length, 0, 'guidance never rides the tool result')
    await setExecutor(resumed, 'native')
    assert.equal(resumed.prepared.toolSet.declarations.some(definition => definition.name === 'run_code'), false)
    assert.equal(noticesOf(await drivePreStep(resumed, 3)).length, 0, 'Native gets no queued notice')
    await setExecutor(resumed, 'ptc')
    assert.equal(resumed.prepared.toolSet.declarations.some(definition => definition.name === 'run_code'), true)
    const noticeBatch = await drivePreStep(resumed, 3)
    const notice = noticesOf(noticeBatch)
    assert.equal(notice.length, 1, JSON.stringify(noticeBatch.decision.messages))
    assert.equal(guidanceOf(noticeBatch).length, 0, 'a corrective notice must not reuse the one-time lesson source')
    assert.equal(notice[0].role, 'user', 'the model still receives the correction as user-role text')
    assert.equal(notice[0].source.contributor, BATCHING_NOTICE_ID, 'the notice has its own contributor identity')
    assert.match(textsOf(notice), /did not open with a plan line/)
    // A compliant program earns nothing.
    const good = await rootCall(ctx, resumed, 'user-teach-good')
    assert.equal(good.isError, false, JSON.stringify(good))
    assert.equal(guidanceOf(await drivePreStep(resumed, 3)).length, 0)
  } finally { await shutdown(ctx) }
}))

await test('OPS-PTC keeps its scoped, loader-free notice after a Native step', () => withTempDir('ops-ptc-notice', async cwd => {
  const { ctx, agent } = await setup(cwd, { mode: 'ops-ptc' })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 0)
    await rootCall(ctx, agent, 'ops-ptc-bypass', 'const r = await tools.ops_bash({ description: "list", command: "ls -la" })\nreturn r.stdout.text')
    await setExecutor(agent, 'native')
    assert.equal(noticesOf(await drivePreStep(agent, 1)).length, 0)
    await setExecutor(agent, 'ptc')
    const notices = noticesOf(await drivePreStep(agent, 1))
    assert.equal(notices.length, 1)
    assert.match(textsOf(notices), /^Use admitted file APIs/)
    assert.doesNotMatch(textsOf(notices), /ops_load_sdk/)
    assert.equal(noticesOf(await drivePreStep(agent, 1)).length, 0)
  } finally { await shutdown(ctx) }
}))

await test('queued bypass advice respects the policy at delivery after a Native step', () => withTempDir('user-teach-policy', async cwd => {
  const { ctx, agent } = await setup(cwd, { allowedTools: ['stat', 'edit_file'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    await drivePreStep(agent, 1)
    await rootCall(ctx, agent, 'user-teach-bypass', 'const r = await tools.ops_bash({ description: "list", command: "ls -la" })\nreturn r.stdout.text')
    await setExecutor(agent, 'native')
    assert.equal(noticesOf(await drivePreStep(agent, 1)).length, 0)
    agent.session.mode = 'read-only'
    await setExecutor(agent, 'ptc')
    const notices = noticesOf(await drivePreStep(agent, 1))
    assert.equal(notices.length, 1)
    assert.match(textsOf(notices), /ops_inspect_local_file/)
    assert.doesNotMatch(textsOf(notices), /ops_edit_file/)
    assert.equal(noticesOf(await drivePreStep(agent, 1)).length, 0)
  } finally { await shutdown(ctx) }
}))

await test('a disabled switch delivers no lesson and no notice', () => withTempDir('user-teach-off', async cwd => {
  const { ctx, agent } = await setup(cwd, { batchingGuidance: false })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 0)
    await rootCall(ctx, agent, 'user-teach-off-thin', thinProgram)
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 0)
  } finally { await shutdown(ctx) }
}))

await test('a Native executor publishes no run_code and therefore receives no lesson', () => withTempDir('user-teach-native', async cwd => {
  // #1045 §3: the ptc row can be mounted under a Native executor. The
  // lesson teaches the shape of a root `run_code` program, which that step
  // cannot run, so it must not be injected at all.
  const { ctx, agent } = await setup(cwd, { executor: 'native' })
  try {
    await waitFor(() => names(ctx, agent).length > 0)
    let assemblies = 0
    const stopCounting = ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      if (context.scope === agent) assemblies += 1
      return next()
    })
    const first = await drivePreStep(agent, 1)
    assert.ok(assemblies > 0, 'the first step inspects the presentation')
    const initialAssemblies = assemblies
    await drivePreStep(agent, 1)
    assert.equal(assemblies, initialAssemblies, 'the unchanged Native surface reuses its verdict')
    stopCounting()
    assert.equal(guidanceOf(first).length, 0, JSON.stringify(first.decision.messages))
    assert.equal(textsOf(first.decision.messages).includes('# Batch tool calls'), false)
  } finally { await shutdown(ctx) }
}))

report('prompt-user-teaching')
