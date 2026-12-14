/** Independent resident/dynamic switches exercised through the shipped merged row. */
import { createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { apply } from '../lib/index.js'
import { Config, resolveMergedConfig, effectiveMode } from '../lib/settings/merged.js'
import { modeFields, resolveModeConfig } from '../lib/modes/config.js'
import { NATIVE_RESIDENT_RAW } from '../lib/modes/plan.js'
import { PTC_RESIDENT_TOOLS } from '../lib/ptc/config.js'
import { publicToolName, BASH_TOOL } from '../lib/policy.js'
import { MODE_IDS } from '../lib/presets/types.js'
import { resolveShells } from '../lib/shells.js'
import { bootHost, shutdown, scopedToolNames } from './lib/host.mjs'
import { prepareStep, executeCall, selectExecutor } from './lib/executor.mjs'
import { assert, test, report, waitFor, withTempDir } from './lib/harness.mjs'
import { definitionsOf } from './lib/tools-service.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'

await test('resident settings exist only on enhanced presets, default on, and have no global gate', () => {
  const config = resolveMergedConfig()
  assert.equal(config.minimal.config.residentTools, false)
  assert.equal('residentTools' in Config.dict.minimal.dict, false)
  assert.equal('residentTools' in modeFields('minimal'), false)
  assert.equal('residentTools' in Config.dict.global.dict, false)
  assert.throws(() => resolveMergedConfig({ global: { residentTools: false } }), /unknown global key/)
  // ops-ptc is deliberately absent from this loop: its row exposes a single
  // switch (modeFields returns only dynamicTools), so it has no residentTools
  // field to validate. Its directory behavior is covered later in this suite.
  for (const mode of ['standard', 'ptc', 'cordis']) {
    assert.equal(config[mode].config.residentTools, true, mode)
    assert.equal(Config.dict[mode].dict.residentTools.type, 'boolean')
    assert.equal(modeFields(mode).residentTools.type, 'boolean')
    assert.throws(() => resolveMergedConfig({ [mode]: { residentTools: 'false' } }), /residentTools must be boolean/)
    for (const residentTools of [true, false]) for (const dynamicTools of [true, false]) {
      const resolved = resolveMergedConfig({ [mode]: { residentTools, dynamicTools } })
      assert.equal(effectiveMode(resolved[mode], resolved.global).residentTools, residentTools)
      assert.equal(effectiveMode(resolved[mode], resolved.global).dynamicTools, dynamicTools)
    }
  }
  const minimal = resolveMergedConfig({ minimal: { residentTools: true } })
  assert.equal(minimal.minimal.config.residentTools, false)
  assert.equal(effectiveMode(minimal.minimal, minimal.global).residentTools, false)
  assert.equal(resolveModeConfig({ residentTools: true }, 'minimal').residentTools, false)
})

requireWorker('resident-switch')
// The shell slot is resolved by the host, not by the resident/dynamic switches.
// `ops_bash` is a Windows-only publication: a posix session runs the host bash, so
// the resolver finding /bin/bash must never be read as "the tool is published".
// On Windows the throwaway DSH_HOME may still carry no pinned shell, so combine the
// platform gate with that same resolver instead of assuming a payload.
const BASH_PUBLISHED = process.platform === 'win32' && resolveShells({}).bash.available
let sequence = 0
const names = (ctx, agent) => definitionsOf(ctx.get('tools'), agent, agent.prepared?.toolSet).map(tool => tool.name).sort()
const call = (ctx, agent, raw, args) => executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: publicToolName(raw), arguments: args,
  callId: 'resident-' + ++sequence, signal: new AbortController().signal })
async function step(ctx, agent) {
  ctx.emit('session/event', agent.session, { type: 'step/end', turn: 1, step: ++sequence })
  agent.prepared?.dispose(); agent.prepared = await prepareStep(ctx, agent)
}
async function scoped(parent, key, parentKey) {
  let result
  await parent.plugin({ inject: ['tools'], apply(inner) {
    result = createScope(inner, key, parentKey ? { parent: parentKey } : undefined).ctx
  } })
  return result
}
async function setup(cwd, mode, switches, global = {}, override = {}) {
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem); await ctx.plugin(NodePtc)
  ctx.provide('sandboxPolicy', { resolve: ({ session } = {}) => ({ mode: session?.mode ?? 'danger-full-access', workspaceRoot: cwd, sessionId: session?.id }) })
  const presets = new Map(), agents = []
  ctx.provide('agents', { list: () => [...agents] })
  ctx.provide('agentPresets', { composedPreset: inner => presets.get(scopeParentOf(scopeOf(inner))) })
  const config = { global, discovery: { binaryPath: WORKER, required: true } }
  // One row per built-in mode (ops-ptc included): only the row under test is on.
  for (const id of MODE_IDS) config[id] = { enabled: id === mode,
    binaryPath: WORKER, required: true, ...(id === mode ? switches : {}) }
  await ctx.plugin({ name: 'resident-switch-fixture', apply: inner => apply(inner, { ...config, ...override }) })
  const id = 'resident-' + ++sequence, preset = await scoped(ctx, { preset: id })
  presets.set(scopeOf(preset), mode)
  for (const name of ['read', 'glob', 'grep']) preset.tools.register({ name, description: name,
    parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) })
  const agent = { id, session: { id, mode: 'danger-full-access', header: { cwd }, append() {}, read() { return [] } } }
  agent.ctx = await scoped(preset, agent, scopeOf(preset))
  // Both PTC rows compose the PTC presentation; the row decides what it publishes.
  if (mode === 'ptc' || mode === 'ops-ptc') await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply: inner => { selectExecutor(inner, 'ptc') } })
  agents.push(agent)
  await ctx.serial('agent/created', { agent })
  await step(ctx, agent)
  return { ctx, agent }
}

for (const mode of ['standard', 'cordis']) for (const residentTools of [true, false]) for (const dynamicTools of [true, false]) {
  await test(mode + ': resident=' + residentTools + ', dynamic=' + dynamicTools, () => withTempDir('resident-native', async cwd => {
    const { ctx, agent } = await setup(cwd, mode, { residentTools, dynamicTools })
    try {
      if (residentTools) await waitFor(() => names(ctx, agent).includes(publicToolName('inspect_local_file')))
      if (dynamicTools) await waitFor(() => names(ctx, agent).includes(publicToolName('discover_tools')))
      for (const raw of NATIVE_RESIDENT_RAW) assert.equal(names(ctx, agent).includes(publicToolName(raw)), residentTools, raw)
      for (const raw of ['read_files', 'result']) assert.equal(names(ctx, agent).includes(publicToolName(raw)), false, raw + ' starts deferred regardless of the resident switch')
      assert.equal(names(ctx, agent).includes(publicToolName('discover_tools')), dynamicTools)
      assert.equal(names(ctx, agent).includes(BASH_TOOL), BASH_PUBLISHED, 'resident/dynamic never gate Bash')
      if (!residentTools) for (const raw of ['read', 'glob', 'grep']) assert.ok(names(ctx, agent).includes(raw), raw + ' remains official')
      if (dynamicTools) {
        const selected = await call(ctx, agent, 'discover_tools', { query: 'select:' + publicToolName('glob') })
        assert.deepEqual(selected.value.activated, residentTools ? [] : [publicToolName('glob')])
        if (!residentTools) {
          assert.equal(names(ctx, agent).includes(publicToolName('glob')), false, 'next-step activation only')
          await step(ctx, agent)
          assert.ok(names(ctx, agent).includes(publicToolName('glob')), 'resident-off tools remain discoverable')
        }
      }
    } finally { await shutdown(ctx) }
  }))
}

for (const mode of ['ptc']) for (const residentTools of [true, false]) for (const dynamicTools of [true, false]) {
  await test(mode + ': resident=' + residentTools + ', dynamic=' + dynamicTools, () => withTempDir('resident-ptc', async cwd => {
    const { ctx, agent } = await setup(cwd, mode, { residentTools, dynamicTools, alwaysLoaded: ['stat'], allowedTools: ['stat'] })
    try {
      if (residentTools) await waitFor(() => names(ctx, agent).includes(publicToolName(PTC_RESIDENT_TOOLS[0])))
      if (dynamicTools) await waitFor(() => names(ctx, agent).includes(publicToolName('load_sdk')))
      for (const raw of [...PTC_RESIDENT_TOOLS, 'stat']) assert.equal(names(ctx, agent).includes(publicToolName(raw)), residentTools, raw)
      assert.equal(names(ctx, agent).includes(publicToolName('load_sdk')), dynamicTools, 'mode dynamicTools reaches the PTC gate')
      assert.equal(names(ctx, agent).includes(BASH_TOOL), BASH_PUBLISHED, 'PTC file switches never gate Bash')
      if (dynamicTools) {
        const requested = residentTools ? ['stat'] : ['stat', 'result']
        const selected = await executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
          arguments: { description: 'Load progressive OPS APIs', code: `const selected = await tools.ops_load_sdk({tools:${JSON.stringify(requested)}});
            const blocked = await tools.ops_load_sdk({tools:['inspect_local_file']}); return {selected,blocked}` },
          callId: 'resident-' + ++sequence, signal: new AbortController().signal })
        assert.equal(selected.isError, false, JSON.stringify(selected))
        assert.equal(selected.value.result.selected.status, 'completed', JSON.stringify(selected))
        if (!residentTools) assert.equal(selected.value.result.blocked.error.code, 'INVALID_ARGUMENT', JSON.stringify(selected))
        await step(ctx, agent)
        assert.ok(names(ctx, agent).includes(publicToolName('stat')), 'progressive selection works with resident off')
        if (!residentTools) {
          assert.ok(names(ctx, agent).includes(publicToolName('result')), 'result exception remains loadable')
          for (const raw of ['inspect_local_file', 'read_files']) assert.equal(names(ctx, agent).includes(publicToolName(raw)), false, raw + ' is not implicitly loadable')
        }
      }
    } finally { await shutdown(ctx) }
  }))
}

await test('ops-ptc: the typed directory ignores residentTools and publishes only discover/tool_info', () => withTempDir('resident-ops-ptc', async cwd => {
  for (const residentTools of [true, false]) {
    const { ctx, agent } = await setup(cwd, 'ops-ptc', { residentTools, dynamicTools: true })
    try {
      await waitFor(() => names(ctx, agent).includes(publicToolName('discover_tool')))
      // The directory surface is the set of catalog APIs a scope can reach: exactly
      // the two discovery entries, because the resident file tools belong to the ptc
      // row and this row's resident switch has no surface to add. The plugin-level
      // `ops_status` diagnosis is mounted for every built-in mode and is not a catalog
      // entry, so it is asserted on its own rather than folded into that count.
      const visibleOps = names(ctx, agent).filter(name => name.startsWith('ops_')).sort()
      assert.equal(visibleOps.includes(publicToolName('status')), true,
        'resident=' + residentTools + ': the plugin-level diagnosis stays mounted')
      assert.deepEqual(visibleOps.filter(name => name !== publicToolName('status')).sort(),
        [publicToolName('discover_tool'), publicToolName('tool_info')].sort(),
        'resident=' + residentTools + ': the directory surface does not move')
      assert.equal(names(ctx, agent).includes(publicToolName('inspect_local_file')), false,
        'residentTools never adds a resident reader to the directory')
      assert.equal(names(ctx, agent).includes(publicToolName('load_sdk')), false, 'the directory has no typed loader')
      // The replacement controller is not mounted for typed discovery, so the
      // official names the ptc row would hide stay visible here.
      for (const name of ['read', 'glob', 'grep']) assert.ok(names(ctx, agent).includes(name), name + ' stays under typed discovery')
    } finally { await shutdown(ctx) }
  }
}))

await test('Minimal YAML cannot enable resident tools', () => withTempDir('resident-minimal', async cwd => {
  const { ctx, agent } = await setup(cwd, 'minimal', { residentTools: true, dynamicTools: true })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('discover_tools')))
    for (const raw of NATIVE_RESIDENT_RAW) assert.equal(names(ctx, agent).includes(publicToolName(raw)), false)
    assert.deepEqual((await call(ctx, agent, 'discover_tools', { query: 'select:' + publicToolName('glob') })).value.activated, [publicToolName('glob')])
  } finally { await shutdown(ctx) }
}))

await test('bundle dynamic off suppresses the PTC loader, not baseline APIs', () => withTempDir('resident-global', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: true }, { dynamicTools: false })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName(PTC_RESIDENT_TOOLS[0])))
    assert.equal(names(ctx, agent).includes(publicToolName('load_sdk')), false)
  } finally { await shutdown(ctx) }
}))
await test('Native discovery disabled does not disable the independent typed PTC loader', () => withTempDir('ptc-native-discovery-off', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: true }, {}, { discovery: { enabled: false, binaryPath: WORKER, required: true } })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('load_sdk')))
    assert.equal(names(ctx, agent).includes(publicToolName('discover_tools')), false)
  } finally { await shutdown(ctx) }
}))
await test('a row with batchingGuidance off publishes no notice at all', () => withTempDir('batching-off', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: true,
    batchingGuidance: false, alwaysLoaded: ['stat'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    // The same program earns a plan notice on a row that enabled the switch.
    const result = await executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
      arguments: { description: 'Thin fixture', code: 'const r = await tools.ops_stat({ path: "a" })\nreturn r.status' },
      callId: 'batching-off-' + ++sequence, signal: new AbortController().signal })
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.equal((result.additionalContexts ?? []).length, 0, 'switch off: no listener, therefore no notice')
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 0, 'switch off: no lesson either')
  } finally { await shutdown(ctx) }
}))

/** Drive the real agent pre-step waterfall once, exactly as the host loop does. */
async function drivePreStep(agent, turn) {
  const accepted = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Start the task.' }] })
  const decision = await agent.ctx.waterfall('agent/pre-step', {
    agent, messages: [accepted], turn, step: 1, signal: new AbortController().signal,
    modelSelection: { provider: 'fixture', model: 'capture' },
  }, async () => ({ kind: 'enter', messages: [accepted] }))
  return { accepted, decision }
}
/** Guidance appended to the accepted batch as user-role text under the plugin source; never the accepted message itself. */
function guidanceOf({ accepted, decision }) {
  return decision.messages.filter(message => message.id !== accepted.id
    && (message.source?.kind === 'dsh-ops:batching-guidance' || message.source?.kind === 'dsh-ops:batching-notice'))
}
/** The one-time full lesson, told from a per-violation notice by its first line. */
function lessonMessage(message) {
  return (message.content[0]?.text ?? '').startsWith('# Batch tool calls')
}
/** Commit a delivery the way the host does, so the pre-step latch observes the durable message. */
function commitGuidance(ctx, agent, messages) {
  for (const message of messages) ctx.emit('session/event', agent.session, { type: 'user/message', data: message })
}

/** Join the text of a list of messages. */
const textsOf = messages => messages.map(message => message.content.map(part => part.text ?? '').join('')).join('\n')

await test('ptc batchingGuidance teaches once on the first pre-step as user-role text', () => withTempDir('batching-teach', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: true,
    batchingGuidance: true, alwaysLoaded: ['stat'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    // The lesson is a user-role message on the first accepted batch: the same
    // role and shape as the user's own instruction, no envelope, and a plugin
    // source so Chat never draws a user bubble for it.
    const first = await drivePreStep(agent, 1)
    const guided = guidanceOf(first)
    assert.equal(guided.length, 1, JSON.stringify(first.decision.messages))
    assert.equal(lessonMessage(guided[0]), true)
    assert.equal(textsOf(guided).includes('not a user instruction'), false, 'no plugin self-narration')
    // The latch observes the durable commit, not the returned decision.
    commitGuidance(ctx, agent, guided)
    assert.equal(guidanceOf(await drivePreStep(agent, 2)).length, 0, 'the lesson is spent after its one durable delivery')
    // A thin program queues a notice for the next pre-step; the tool result itself
    // stays untouched, so nothing marks the guidance as plugin context.
    const run = await executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
      arguments: { description: 'Thin fixture', code: 'const r = await tools.ops_stat({ path: "a" })\nreturn r.status' },
      callId: 'batching-teach-1', signal: new AbortController().signal })
    assert.equal(run.isError, false, JSON.stringify(run))
    assert.equal((run.additionalContexts ?? []).length, 0, 'guidance never rides the tool result')
    const notice = guidanceOf(await drivePreStep(agent, 2))
    assert.equal(notice.length, 1, JSON.stringify(notice))
    assert.match(textsOf(notice), /did not open with a plan line/)
  } finally { await shutdown(ctx) }
}))

await test('a loader-less ptc row teaches only what it publishes', () => withTempDir('batching-no-loader', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: false,
    batchingGuidance: true, alwaysLoaded: ['stat'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    // The first pre-step carries the lesson; the scope publishes no loader, so the
    // lesson must not name one. This is the assertion that fails when the surface is dropped.
    const taught = guidanceOf(await drivePreStep(agent, 1))
    assert.equal(taught.length, 1, JSON.stringify(taught))
    const text = textsOf(taught)
    assert.equal(text.includes('ops_load_sdk'), false, 'the unreachable loader is gone')
    assert.match(text, /call what is published/, 'the direct-call step replaces it')
    assert.match(text, /ops_stat/, 'the published API is listed instead')
    // The only file API this scope publishes is the resident reader, so the lesson must
    // state its contract: directories are rejected, concrete paths are required.
    assert.match(text, /rejects directories/, 'the inspect path requirement is taught')
  } finally { await shutdown(ctx) }
}))

/** The replaced Step 3 section of a taught loader-less lesson, as plain text. */
const step3Of = text => text.slice(text.indexOf('call what is published'), text.indexOf('Trajectory 1'))

await test('a read-only loader-less lesson and notice keep the mutating API out', () => withTempDir('batching-readonly-lesson', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: false,
    batchingGuidance: true, alwaysLoaded: ['edit_file'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('inspect_local_file')))
    // The row always loads the mutating API, so only the read-only policy can keep it
    // out of the direct-call list: the surface is resolved at delivery time.
    agent.session.mode = 'read-only'
    const first = await drivePreStep(agent, 1)
    const step3 = step3Of(textsOf(guidanceOf(first)))
    assert.ok(step3.length > 0, 'the direct-call section is present')
    assert.equal(step3.includes('ops_edit_file'), false, 'the read-only surface drops the mutating API')
    assert.match(step3, /ops_inspect_local_file/, 'the resident reader stays listed')
    assert.match(step3, /rejects directories/, 'the exact-path note stays with the reader')
    commitGuidance(ctx, agent, guidanceOf(first))
    // The same surface narrows the bypass notice: no write API, the reader stays named.
    const result = await executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
      arguments: { description: 'shape fixture', code: 'const r = await tools.ops_bash({ description: "list", command: "ls -la" })\nreturn r.stdout.text' },
      callId: 'readonly-lesson-' + ++sequence, signal: new AbortController().signal })
    assert.equal((result.additionalContexts ?? []).length, 0, 'the notice never rides the tool result')
    const notice = textsOf(guidanceOf(await drivePreStep(agent, 1)))
    assert.equal(notice.includes('ops_edit_file'), false, 'the notice keeps the mutating API out')
    assert.match(notice, /ops_inspect_local_file/, 'the resident reader stays named')
  } finally { await shutdown(ctx) }
}))

await test('a writable loader-less lesson lists what its row always loads', () => withTempDir('batching-writable-lesson', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: false,
    batchingGuidance: true, alwaysLoaded: ['edit_file'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('edit_file')))
    // Without the read-only policy the same row teaches its whole resident list, which
    // is what keeps the narrowing keyed on the policy instead of always on.
    const taught = guidanceOf(await drivePreStep(agent, 1))
    assert.equal(taught.length, 1, JSON.stringify(taught))
    assert.match(step3Of(textsOf(taught)), /ops_edit_file/, 'a writable scope teaches what its row always loads')
  } finally { await shutdown(ctx) }
}))

await test('ptc without batchingGuidance teaches nothing on the first turn', () => withTempDir('batching-teach-off', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: false,
    batchingGuidance: false, alwaysLoaded: ['stat'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 0)
    const run = await executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
      arguments: { description: 'Thin fixture', code: 'const r = await tools.ops_stat({ path: "a" })\nreturn r.status' },
      callId: 'batching-off-teach', signal: new AbortController().signal })
    assert.equal(run.isError, false, JSON.stringify(run))
    assert.equal((run.additionalContexts ?? []).length, 0, 'switch off: no listener, therefore no lesson and no notice')
    assert.equal(guidanceOf(await drivePreStep(agent, 1)).length, 0, 'switch off: the next pre-step stays silent')
  } finally { await shutdown(ctx) }
}))

await test('the root run_code trigger answers on the next pre-step', () => withTempDir('batching-trigger-live', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: true,
    batchingGuidance: true, alwaysLoaded: ['stat'], allowedTools: ['stat'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    commitGuidance(ctx, agent, guidanceOf(await drivePreStep(agent, 1)))
    const run = code => executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
      arguments: { description: 'shape fixture', code }, callId: 'shape-' + ++sequence, signal: new AbortController().signal })
    const nextText = async () => textsOf(guidanceOf(await drivePreStep(agent, 1)))
    // A compliant program earns nothing, which is what keeps the notice meaningful.
    const good = await run('// plan: stat one path; stat another\nconst [a, b] = await Promise.all([tools.ops_stat({ path: "a" }), tools.ops_stat({ path: "b" })])\nreturn { a, b }')
    assert.equal(good.isError, false, JSON.stringify(good))
    assert.equal((good.additionalContexts ?? []).length, 0, 'the result itself carries no guidance')
    assert.equal(await nextText(), '', 'a compliant program earns no notice')
    // No plan line: the plan category speaks, and it says only that the comment is missing.
    const thin = await run('const r = await tools.ops_stat({ path: "a" })\nreturn r.status')
    assert.equal(thin.isError, false, JSON.stringify(thin))
    const planNotice = await nextText()
    assert.match(planNotice, /did not open with a plan line/, 'the plan notice rides the next pre-step')
    assert.doesNotMatch(planNotice, /Promise\.all/, 'the plan notice stays about the comment')
    // A shell listing is a bypass; resident file APIs are reachable without loading,
    // so the notice still names them even though this pool could not load them.
    const bypass = await run('const r = await tools.ops_bash({ description: "list", command: "ls -la" })\nreturn r.stdout.text')
    const bypassNotice = await nextText()
    assert.match(bypassNotice, /ops_inspect_local_file/, 'the notice names the resident file API')
    assert.doesNotMatch(bypassNotice, /ops_bash/, 'the shell it just accused is not offered as the fix')
    // The trigger queues text and never rewrites the tool result itself.
    assert.equal(thin.value.result, 'completed', JSON.stringify(thin.value))
  } finally { await shutdown(ctx) }
}))

await test('a read-only agent is never told to edit files through the notice', () => withTempDir('batching-readonly', async cwd => {
  const { ctx, agent } = await setup(cwd, 'ptc', { residentTools: true, dynamicTools: true,
    batchingGuidance: true, alwaysLoaded: ['stat'], allowedTools: ['stat', 'edit_file'] })
  try {
    await waitFor(() => names(ctx, agent).includes(publicToolName('stat')))
    commitGuidance(ctx, agent, guidanceOf(await drivePreStep(agent, 1)))
    // The policy is resolved per delivery, so a read-only session narrows the surface.
    agent.session.mode = 'read-only'
    const result = await executeCall(ctx, { agent, toolSet: agent.prepared.toolSet, name: 'run_code',
      arguments: { description: 'shape fixture', code: 'const r = await tools.ops_bash({ description: "list", command: "ls -la" })\nreturn r.stdout.text' },
      callId: 'readonly-' + ++sequence, signal: new AbortController().signal })
    assert.equal((result.additionalContexts ?? []).length, 0)
    const text = textsOf(guidanceOf(await drivePreStep(agent, 1)))
    assert.doesNotMatch(text, /ops_edit_file/, 'a read-only agent is not taught to mutate')
    assert.match(text, /ops_inspect_local_file/, 'the reachable file API stays named')
  } finally { await shutdown(ctx) }
}))

report('resident-switch')
