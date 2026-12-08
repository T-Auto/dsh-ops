import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
import fs from 'node:fs'
import path from 'node:path'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { createScope } from '@deepseek-ai/dsh-scope'
import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { jsonSchemaToTs } from '@deepseek-ai/dsh-tool-executor-ptc'
import { assert, test, report, withTempDir, wait, waitFor } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import * as ptcModule from '../lib/ptc/index.js'
import { mountPtc } from '../lib/publication/ptc.js'
import { withToolChange } from '../lib/tool-changes.js'
import { isPresentationProbe } from '../lib/presentation.js'
import { mountNativeCatalogue } from './lib/native-catalogue.mjs'
import { publicToolName } from '../lib/policy.js'
import { resolvePtcConfig } from '../lib/config.js'
import { sdkDefinition, requestedApis } from '../lib/ptc/sdk.js'
import { legacyComponent } from './lib/legacy-component.mjs'
const ptc = legacyComponent(ptcModule)
requireWorker('ptc-sdk')
let serial = 0
const tick = () => new Promise(resolve => setImmediate(resolve))
async function visible(ctx, agent) {
  const captured = await prepareStep(ctx, agent)
  try { return ctx.get('tools').schemas(agent, captured.toolSet).map(tool => tool.name).filter(name => name.startsWith('ops_')).sort() }
  finally { captured.dispose() }
}
async function setup(root, { native = false, config = {}, real = false, catalog = false } = {}) {
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  const agents = []; ctx.provide('agents', { list: () => agents })
  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem)
  await ctx.plugin(inner => {
    inner.provide('sandboxPolicy', { resolve: ({ session } = {}) => ({ mode: session?.mode ?? 'workspace-write', workspaceRoot: root, sessionId: session?.id }) })
    if (!real) inner.provide('ptcRuntime', { language: 'typescript' })
  })
  if (real) await ctx.plugin(NodePtc, {})
  const mountFile = target => mountNativeCatalogue(target, { binaryPath: WORKER, required: true })
  if (native) await mountFile(ctx)
  const component = await ctx.plugin(catalog ? { apply(inner) {
    mountPtc(inner, { binaryPath: WORKER, required: true, ...config }, { typedDiscovery: true, allows: () => true })
  } } : ptc, { binaryPath: WORKER, required: true, ...config })
  async function agent(mode = 'ptc', parent) {
    const id = 'sdk-' + ++serial
    // The real PTC runtime executes a host package entry outside the temporary workspace;
    // full access lets the sandbox load it. Read-only denial is still exercised explicitly below.
    const value = { id, session: { id, mode: real ? 'danger-full-access' : 'workspace-write', header: { cwd: root }, append() {}, read() { return [] } } }
    value.ctx = createScope(parent?.ctx ?? ctx, value, parent ? { parent } : undefined).ctx
    await value.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { value.lift = selectExecutor(inner, mode) } })
    agents.push(value)
    await ctx.serial('agent/created', { agent: value })
    await waitFor(() => ctx.tools.get(catalog ? 'ops_discover_tool' : 'ops_load_sdk', value) !== undefined, { what: 'the PTC row has attached stable scoped definitions' })
    return value
  }
  return { ctx, component, agent, mountFile }
}
const step = (ctx, agent) => ctx.serial('session/event', agent.session, { type: 'step/end' })
async function assembleFor(ctx, agent) { const captured = await prepareStep(ctx, agent); try { return captured.assembly } finally { captured.dispose() } }
async function direct(ctx, agent, name, args) {
  const captured = await prepareStep(ctx, agent)
  try { return await ctx.get('tools').executable(name, agent, captured.toolSet).execute(args, { agent, toolSet: captured.toolSet, signal: new AbortController().signal }) }
  finally { captured.dispose() }
}
async function code(ctx, agent, body) {
  const value = await executeCall(ctx, { name: 'run_code', callId: 'sdk-call-' + ++serial, agent,
    signal: new AbortController().signal, arguments: { description: 'Exercise the progressive OPS SDK', code: body } })
  assert.equal(value.isError, false, JSON.stringify(value)); return value.value.result
}
await test('SDK config and request validation name unknown keys and reject unsupported selections atomically', async () => {
  assert.deepEqual(resolvePtcConfig().alwaysLoaded, [])
  assert.throws(() => resolvePtcConfig({ surprise: true }), /surprise/)
  assert.throws(() => resolvePtcConfig({ allowedTools: ['ops_grep'] }), /allowedTools.*ops_grep/)
  assert.throws(() => resolvePtcConfig({ alwaysLoaded: ['load_sdk'] }), /alwaysLoaded.*sdk/)
  for (const input of [{ tools: [] }, { tools: Array(6).fill('grep') }, { tools: ['grep', 'foreign'] }, { tools: ['grep'], root: '/' },
    { tools: ['ops_ops_grep'] }, { tools: ['ops_'] }, { tools: ['ops_inspect_local_file'] }, { tools: [123] }, { tools: ['ops_grep', 'unknown'] }]) {
    assert.equal(typeof requestedApis(input, ['grep']), 'string')
  }
  assert.deepEqual(requestedApis({ tools: ['grep', 'grep'] }, ['grep']), ['grep'])
  assert.deepEqual(requestedApis({ tools: ['ops_grep'] }, ['grep', 'stat']), ['grep'])
  assert.deepEqual(requestedApis({ tools: ['grep', 'ops_grep', 'ops_stat'] }, ['grep', 'stat']), ['grep', 'stat'])
  const loaderDef = sdkDefinition(['grep'], async () => ({}))
  assert.match(loaderDef.description, /tools\.ops_<name>/)
  assert.match(loaderDef.description, /next model step/)
  assert.match(loaderDef.parameters.properties.tools.description, /tools\.ops_<name>/)
  assert.match(loaderDef.parameters.properties.tools.description, /next model step/)
  const schema = loaderDef.output.schema
  assertSupportedJsonSchema(schema)
  const outputTs = jsonSchemaToTs(schema)
  assert.match(outputTs, /bindings: string\[\]/)
  assert.match(outputTs, /nextTurn: true/)
  const unavailable = await sdkDefinition([], async () => { throw new Error('fixture') }).execute({}, {})
  assert.equal(unavailable.error.code, 'EXECUTOR_UNAVAILABLE'); assert.equal(unavailable.error.effectState, 'none')
})
await test('real host SDK stays lean without Native file row and activates requested APIs only at next step', async () => {
  await withTempDir('ptc-progressive', async root => {
    const { ctx, agent } = await setup(root, { real: true })
    try {
      fs.writeFileSync(path.join(root, 'note.txt'), 'first\nsecond\n')
      const owner = await agent(), sibling = await agent()
      assert.deepEqual((await visible(ctx, owner)), ['ops_inspect_local_file', 'ops_load_sdk'])
      const before = await assembleFor(ctx, owner)
      assert.deepEqual(before.tools.map(tool => tool.name), ['run_code'])
      const sdk = before.sections.find(section => section.name === 'tools:sdk').text
      assert.match(sdk, /status: "completed"/); assert.doesNotMatch(sdk, /ops_stat:/)
      const sameCall = await code(ctx, owner, `const invalid = await tools.ops_load_sdk({tools:['stat','unknown']}); const loaded = await tools.ops_load_sdk({tools:['stat','grep','read_files','batch','result']});
        let refused = false; try { await tools.ops_stat({path:'note.txt'}); } catch { refused = true; }
        const read = await tools.ops_inspect_local_file({path:'note.txt',offset:0,limit:1}); return {invalid,loaded,refused,read};`)
      assert.equal(sameCall.invalid.error.code, 'INVALID_ARGUMENT'); assert.equal(sameCall.loaded.status, 'completed'); assert.equal(sameCall.loaded.data.nextTurn, true)
      assert.deepEqual(sameCall.loaded.data.bindings, ['ops_stat', 'ops_grep', 'ops_read_files', 'ops_batch', 'ops_result'])
      assert.equal(sameCall.refused, true); assert.equal(sameCall.read.status, 'partial', JSON.stringify(sameCall.read)); assert.ok(sameCall.read.data.items)
      await assembleFor(ctx, owner); await ctx.serial('tools/change')
      assert.equal((await visible(ctx, owner)).includes('ops_stat'), false, 'assembly and registry events cannot activate pending selections')
      await step(ctx, owner)
      const afterStep = await visible(ctx, owner)
      assert.equal(afterStep.includes('ops_stat'), true)
      assert.equal(afterStep.includes('ops_batch'), true)
      assert.equal(afterStep.includes('ops_result'), true)
      assert.deepEqual((await visible(ctx, sibling)), ['ops_inspect_local_file', 'ops_load_sdk'])
      // This fixture keeps full access for the real PTC runtime (see setup), but a result cache
      // needs a workspace-write grant: a full-access session gets none from a host without the
      // cache-only preparation API (test/result-storage-cache-prep.test.mjs pins that
      // fail-closed contract). Narrowing only this window keeps both true. Without the put,
      // page receives an undefined id and the host runtime rejects the call as "binding
      // arguments must be lossless JSON" — a symptom that hides the real refusal.
      owner.session.mode = 'workspace-write'
      const nextCall = await code(ctx, owner, `const stat = await tools.ops_stat({path:'note.txt'});
        const batch = await tools.ops_batch({action:'plan',operations:[{op:'copy',path:'note.txt',to:'copy.txt'}]});
        const stored = await tools.ops_result({action:'put',items:[{n:1}]});
        const page = await tools.ops_result({action:'page',id:stored.data.id}); return {stat,batch,stored,page};`)
      for (const result of Object.values(nextCall)) { assert.equal(result.status, 'completed', JSON.stringify(result)); assert.ok(result.data) }
      assert.equal(nextCall.stat.data.exists, true); assert.equal(nextCall.batch.data.status, 'planned')
      // The reference id crosses the PTC binding as a plain string; page must return the exact
      // stored rows rather than a lossy copy of them.
      assert.equal(typeof nextCall.stored.data.id, 'string', 'put must return the reference id page needs')
      assert.deepEqual(nextCall.page.data.items, [{ n: 1 }])
      owner.session.mode = 'read-only'
      const denied = await code(ctx, owner, `try { await tools.ops_batch({action:'run',operations:[{op:'remove',path:'note.txt'}]}); return {refused:false}; } catch { return {refused:true}; }`)
      assert.equal(denied.refused, true, 'a fresh read-only SDK omits the mutating batch binding')
      assert.equal(fs.existsSync(path.join(root, 'note.txt')), true)
    } finally { await shutdown(ctx) }
  })
})
await test('ops_load_sdk accepts ops_-prefixed names, reports bindings, and mounts ops_ bindings next step', async () => {
  await withTempDir('ptc-load-sdk-prefixed', async root => {
    const { ctx, agent } = await setup(root, { real: true })
    try {
      fs.writeFileSync(path.join(root, 'note.txt'), 'first\nsecond\n')
      const owner = await agent()
      const sameCall = await code(ctx, owner, `const loaded = await tools.ops_load_sdk({ tools: ['ops_grep', 'stat'] });
        return { loaded, opsGrep: typeof tools.ops_grep, bareGrep: typeof tools.grep, opsStat: typeof tools.ops_stat, bareStat: typeof tools.stat };`)
      assert.equal(sameCall.loaded.status, 'completed', JSON.stringify(sameCall.loaded))
      assert.deepEqual(sameCall.loaded.data.tools, ['grep', 'stat'])
      assert.deepEqual(sameCall.loaded.data.bindings, ['ops_grep', 'ops_stat'])
      assert.equal(sameCall.loaded.data.nextTurn, true)
      assert.equal(sameCall.opsGrep, 'undefined')
      assert.equal(sameCall.bareGrep, 'undefined')
      assert.equal(sameCall.opsStat, 'undefined')
      assert.equal(sameCall.bareStat, 'undefined')
      await step(ctx, owner)
      const nextCall = await code(ctx, owner, `const outcome = await tools.ops_grep({ pattern: 'first', path: 'note.txt' });
        return { opsGrep: typeof tools.ops_grep, bareGrep: typeof tools.grep, status: outcome.status };`)
      assert.equal(nextCall.opsGrep, 'function')
      assert.equal(nextCall.bareGrep, 'undefined')
      assert.equal(nextCall.status, 'completed', JSON.stringify(nextCall))
    } finally { await shutdown(ctx) }
  })
})
await test('Native/PTC child scopes preserve projections and same-layer file rows yield without leaking advanced APIs', async () => {
  await withTempDir('ptc-projection-scopes', async root => {
    const { ctx, agent, mountFile, component } = await setup(root, { native: true })
    try {
      const parent = await agent(), child = await agent('native', parent), nativePeer = await agent('native'), independent = await agent()
      assert.deepEqual((await visible(ctx, parent)), ['ops_inspect_local_file', 'ops_load_sdk', 'ops_read_files'])
      for (const scope of [child, nativePeer]) { await waitFor(async () => (await visible(ctx, scope)).includes('ops_grep'), { timeoutMs: 5000, what: 'configured Native advanced tools' }); assert.equal((await visible(ctx, scope)).includes('ops_load_sdk'), false) }
      assert.equal(ctx.get('tools').get('ops_result', child).parameters.properties.action.enum.includes('put'), true)
      const previousNative = ctx.get('tools').get('ops_stat', child)
      const scopedFile = await mountFile(parent.ctx)
      await waitFor(async () => (await visible(ctx, parent)).length === 3 && ctx.get('tools').get('ops_stat', child) !== previousNative, { timeoutMs: 5000, what: 'own-layer handoff' })
      await step(ctx, parent) // A real provider call begins after this public reconciliation boundary.
      const loaded = await direct(ctx, parent, 'ops_load_sdk', { tools: ['grep'] }); assert.equal(loaded.status, 'completed', JSON.stringify(loaded))
      await step(ctx, parent); assert.ok((await visible(ctx, parent)).includes('ops_grep'))
      assert.equal((await visible(ctx, independent)).includes('ops_grep'), false)
      assert.equal((await visible(ctx, child)).includes('ops_load_sdk'), false)
      const retained = ctx.get('tools').get('ops_grep', parent)
      parent.lift(); await parent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { parent.lift = selectExecutor(inner, 'native') } })
      const assembled = await assembleFor(ctx, parent)
      assert.equal(assembled.tools.some(tool => tool.name === 'ops_load_sdk'), false)
      assert.equal((await retained.execute({ path: root, pattern: 'x' }, { agent: parent, signal: new AbortController().signal })).error.code, 'PUBLICATION_IDENTITY_MISMATCH')
      await component.dispose(); await waitFor(async () => (await visible(ctx, parent)).includes('ops_grep'), { timeoutMs: 5000, what: 'Native discovery restoration after PTC unload' }); assert.equal((await visible(ctx, child)).includes('ops_load_sdk'), false)
      await scopedFile.dispose(); assert.equal(Object.hasOwn(ctx.get('tools'), 'register'), false)
    } finally { await shutdown(ctx) }
  })
})
await test('allowed pools, always-loaded selections, pending cancellation and retained callbacks remain scope bound', async () => {
  await withTempDir('ptc-sdk-ownership', async root => {
    const { ctx, agent, component } = await setup(root, { config: { allowedTools: ['grep'], alwaysLoaded: ['stat'] } })
    try {
      const owner = await agent(), sibling = await agent(), child = await agent('ptc', owner)
      assert.ok((await visible(ctx, owner)).includes('ops_stat'))
      const retained = ctx.get('tools').get('ops_load_sdk', owner)
      assert.equal((await retained.execute({ tools: ['grep'] }, { agent: sibling, signal: new AbortController().signal })).error.code, 'POLICY_DENIED')
      assert.equal((await direct(ctx, owner, 'ops_load_sdk', { tools: ['grep', 'batch'] })).error.code, 'INVALID_ARGUMENT')
      await step(ctx, owner); assert.equal((await visible(ctx, owner)).includes('ops_grep'), false)
      await direct(ctx, owner, 'ops_load_sdk', { tools: ['grep'] })
      await ctx.serial('session/event', owner.session, { type: 'sandbox/mode' })
      await step(ctx, owner); assert.equal((await visible(ctx, owner)).includes('ops_grep'), false)
      await direct(ctx, owner, 'ops_load_sdk', { tools: ['grep'] }); await step(ctx, owner)
      assert.ok((await visible(ctx, owner)).includes('ops_grep')); assert.equal((await visible(ctx, sibling)).includes('ops_grep'), false); assert.equal((await visible(ctx, child)).includes('ops_grep'), false)
      await ctx.serial('agent/disposed', { agent: owner })
      assert.equal((await retained.execute({ tools: ['grep'] }, { agent: owner, signal: new AbortController().signal })).error.code, 'POLICY_DENIED')
      await component.dispose(); assert.deepEqual((await visible(ctx, sibling)), [])
    } finally { await shutdown(ctx) }
  })
})
await test('Native child restoration honors external ancestor masks and late parent file mounts', async () => {
  await withTempDir('ptc-external-masks', async root => {
    const { ctx, agent, mountFile } = await setup(root)
    try {
      const parent = await agent(), child = await agent('native', parent)
      assert.deepEqual((await visible(ctx, child)), [])
      const file = await mountFile(parent.ctx)
      await waitFor(async () => (await visible(ctx, child)).includes('ops_grep'), { timeoutMs: 5000, what: 'late parent Native provider' })
      assert.deepEqual((await visible(ctx, parent)), ['ops_inspect_local_file', 'ops_load_sdk'])
      await file.dispose()
      await waitFor(async () => (await visible(ctx, child)).length === 0, { timeoutMs: 5000, what: 'late provider disposal' })
      await mountFile(ctx)
      await waitFor(async () => (await visible(ctx, child)).includes('ops_grep'), { timeoutMs: 5000, what: 'global Native provider' })
      const mask = await parent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(scoped) { scoped.tools.restrict({ deny: ['ops_read_files'] }) } })
      await waitFor(async () => !(await visible(ctx, child)).includes('ops_read_files'), { timeoutMs: 5000, what: 'external ancestor restriction' })
      assert.ok((await visible(ctx, child)).includes('ops_stat'))
      await mask.dispose()
      await waitFor(async () => (await visible(ctx, child)).includes('ops_read_files'), { timeoutMs: 5000, what: 'external restriction release' })
    } finally { await shutdown(ctx) }
  })
})
await test('nearer overlapping PTC rows own their scopes without duplicate registration or event loops', async () => {
  await withTempDir('ptc-overlap', async root => {
    const { ctx, agent } = await setup(root)
    try {
      const parent = await agent(), child = await agent('ptc', parent), sibling = await agent()
      const former = ctx.get('tools').get('ops_load_sdk', parent)
      let events = 0; ctx.on('tools/change', () => { if (++events > 2000) throw new Error('publication event loop') })
      const scoped = await parent.ctx.plugin({ name: 'nearer-ptc-row', apply(inner) { ptc.apply(inner, { binaryPath: WORKER, required: true, allowedTools: ['grep'], alwaysLoaded: ['stat'] }) } })
      await waitFor(async () => (await visible(ctx, parent)).includes('ops_stat') && (await visible(ctx, child)).includes('ops_stat'), { timeoutMs: 5000, what: 'nearer PTC row' }).catch(async error => { throw new Error(String(error) + ' parent=' + (await visible(ctx, parent)) + ' child=' + (await visible(ctx, child)) + ' events=' + events) })
      assert.equal((await visible(ctx, sibling)).includes('ops_stat'), false)
      assert.equal((await former.execute({ tools: ['batch'] }, { agent: parent, signal: new AbortController().signal })).error.code, 'POLICY_DENIED')
      assert.equal((await direct(ctx, parent, 'ops_load_sdk', { tools: ['batch'] })).error.code, 'INVALID_ARGUMENT')
      await direct(ctx, sibling, 'ops_load_sdk', { tools: ['grep'] }); await step(ctx, sibling)
      assert.equal((await visible(ctx, child)).includes('ops_grep'), false)
      const before = events; await assembleFor(ctx, child); await step(ctx, child)
      assert.ok(events - before < 100, 'an unchanged boundary must not repeatedly rebuild overlapping rows')
      await scoped.dispose()
      await waitFor(async () => !(await visible(ctx, parent)).includes('ops_stat') && !(await visible(ctx, child)).includes('ops_stat') && (await visible(ctx, parent)).includes('ops_load_sdk') && (await visible(ctx, child)).includes('ops_load_sdk'), { timeoutMs: 5000, what: 'outer row restored' })
      assert.equal((await direct(ctx, parent, 'ops_load_sdk', { tools: ['batch'] })).status, 'completed')
    } finally { await shutdown(ctx) }
  })
})
await test('Native to PTC and unsignalled executor changes admit the resident SDK', async () => {
  await withTempDir('ptc-verdict-transition', async root => {
    const {ctx,agent}=await setup(root)
    try {
      const owner=await agent('native')
      assert.equal((await visible(ctx, owner)).includes('ops_load_sdk'),false)
      owner.lift()
      await owner.ctx.plugin({inject:['tools','systemPrompt'],apply(inner){owner.lift=selectExecutor(inner, 'ptc')}})
      await step(ctx,owner)
      assert.ok((await visible(ctx, owner)).includes('ops_load_sdk'))
      const other = await agent('native')
      assert.equal((await visible(ctx, other)).includes('ops_load_sdk'), false)
      other.lift()
      await other.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { other.lift = selectExecutor(inner, 'ptc') } })
      assert.ok((await visible(ctx, other)).includes('ops_load_sdk'), 'a fresh resolve admits the SDK without requiring another session event')
    } finally {await shutdown(ctx)}
  })
})
await test('nested foreign ancestor masks cannot borrow an unrelated OPS attribution', async () => {
  await withTempDir('ptc-nested-mask',async root=>{
    const {ctx,agent}=await setup(root,{native:true})
    try {
      const parent=await agent(),child=await agent('native',parent),unrelated=await agent()
      await waitFor(()=>ctx.get('tools').get('ops_read_files',child)!==undefined)
      const captured = await prepareStep(ctx, child)
      let parentTools, unrelatedTools
      await parent.ctx.plugin({inject:['tools','systemPrompt'],apply(inner){parentTools=inner.tools}})
      await unrelated.ctx.plugin({inject:['tools','systemPrompt'],apply(inner){unrelatedTools=inner.tools}})
      let mask,armed=true
      ctx.on('tools/change',()=>{
        if(!armed)return
        armed=false
        mask=parentTools.restrict({deny:['ops_read_files']})
      })
      const remove=withToolChange([unrelated],()=>unrelatedTools.register({name:'nested_trigger',description:'fixture',parameters:{type:'object'},output:{schema:{type:'object'},render:()=>[]},execute:async()=>({})}))
      await waitFor(()=>ctx.get('tools').get('ops_read_files',child)===undefined,{timeoutMs:5000,what:'nested foreign restriction'})
      const stale = await executeCall(ctx, { name: 'ops_read_files', arguments: { files: [{ path: 'never-read' }] }, agent: child, toolSet: captured.toolSet })
      assert.equal(stale.isError, true, JSON.stringify(stale)); captured.dispose()
      mask();remove()
      await waitFor(()=>ctx.get('tools').get('ops_read_files',child)!==undefined)
    } finally {await shutdown(ctx)}
  })
})
await test('an unattributed tools/change assembles no prompt for a live Native session', async () => {
  await withTempDir('ptc-unattributed-lazy', async root => {
    const { ctx, agent } = await setup(root)
    try {
      const ptcOwner = await agent(), natives = [await agent('native'), await agent('native'), await agent('native')]
      await waitFor(async () => (await visible(ctx, ptcOwner)).length > 0, { timeoutMs: 5000, what: 'the PTC row publishes' })
      for (const native of natives) assert.equal((await visible(ctx, native)).includes('ops_load_sdk'), false, 'a Native row stays Native')
      const prompt = ctx.get('systemPrompt'), assemble = prompt.assemble.bind(prompt)
      let assemblies = 0
      prompt.assemble = context => { ++assemblies; return assemble(context) }
      // The official host emits `tools/change` with no payload, so nothing is attributable
      // to a scope. A registry change cannot move a presentation mode, so the change owes
      // no probe: paying one full assembly per live session is the defect this guards.
      await ctx.serial('tools/change', {})
      await wait(300)
      assert.equal(assemblies, 0, 'an unattributed tools/change must not assemble a prompt per live session')
      // Losing no capability: the next step still probes and the published rows survive.
      await step(ctx, ptcOwner)
      assert.ok((await visible(ctx, ptcOwner)).length > 0, 'the PTC row stays published across the deferred change')
      assert.equal((await visible(ctx, natives[0])).includes('ops_load_sdk'), false, 'Native sessions stay Native')
    } finally { await shutdown(ctx) }
  })
})
await test('a scoped executor change is observed by the next resolved admission', async () => {
  // Executor contributions own their prompt sections. No eager publication pass
  // is needed: the next public resolve derives the current scope's admission.
  await withTempDir('ptc-prompt-flip', async root => {
    const { ctx, agent } = await setup(root)
    try {
      const value = await agent('native')
      assert.equal((await visible(ctx, value)).includes('ops_load_sdk'), false, 'a Native row starts Native')
      value.lift()
      await value.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { value.lift = selectExecutor(inner, 'ptc') } })
      await ctx.serial('tools/change', {})
      await waitFor(async () => (await visible(ctx, value)).includes('ops_load_sdk'), { timeoutMs: 5000, what: 'the flipped session publishes the PTC row' })
    } finally { await shutdown(ctx) }
  })
})
await test('registry and prompt notifications never spend an admission probe without a resolve', async () => {
  await withTempDir('ptc-verdict-defer', async root => {
    const { ctx, agent } = await setup(root)
    try {
      const owner = await agent('ptc'), prompt = ctx.get('systemPrompt'), probes = new Map()
      prompt.section({ name: 'verdict-counter', order: 10, text: context => {
        if (isPresentationProbe(context)) probes.set(context.scope, (probes.get(context.scope) ?? 0) + 1)
        return ''
      } })
      await prompt.assemble({ scope: owner }); await step(ctx, owner)
      assert.ok((await visible(ctx, owner)).includes('ops_load_sdk'))
      // Registering the counter is itself a prompt change; spend that evidence first so
      // the case below is a registry change with no prompt change behind it.
      await ctx.serial('tools/change')
      for (let i = 0; i < 4; i++) await tick()
      probes.clear()
      // A registration the host reports without naming a scope moves this scope's surface
      // — the new name is visible in it — but cannot move the presentation mode, which
      // only `presentAs` moves. The republish must still happen; the verdict must not cost
      // an assembly to confirm what no registry event can have changed.
      await ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
        inner.tools.register({ name: 'verdict_extra', description: '', parameters: { type: 'object' },
          output: { schema: {}, render: () => [] }, execute: () => ({}) })
      } })
      for (let i = 0; i < 4; i++) await tick()
      console.log('  after unattributed registration: probes=' + (probes.get(owner) ?? 0))
      assert.equal(probes.get(owner) ?? 0, 0, 'an unattributed registry change must not re-derive a settled verdict')
      assert.ok((await visible(ctx, owner)).includes('ops_load_sdk'), 'the deferred change still republishes')
      // A changed prompt still owes no background probe; the explicit resolve
      // above is the only operation that consumed an admission context.
      await ctx.serial('system-prompt/change')
      await ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
        inner.tools.register({ name: 'verdict_later', description: '', parameters: { type: 'object' },
          output: { schema: {}, render: () => [] }, execute: () => ({}) })
      } })
      for (let i = 0; i < 4; i++) await tick()
      console.log(`  after a prompt change and a registration: probes=${probes.get(owner) ?? 0}`)
      assert.equal(probes.get(owner) ?? 0, 1, 'only the explicit resolve above probes; background registry/prompt notifications do not assemble')
    } finally { await shutdown(ctx) }
  })
})

await test('ops-ptc publishes only the JSON directory and tool info, then admits one exact tool on the next step', async () => {
  await withTempDir('ops-ptc-catalog', async root => {
    const { ctx, agent } = await setup(root, { real: true, catalog: true })
    try {
      fs.writeFileSync(path.join(root, 'note.txt'), 'test')
      const owner = await agent(), sibling = await agent()
      assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
      const initial = await assembleFor(ctx, owner)
      assert.deepEqual(initial.tools.map(tool => tool.name), ['run_code'])
      const promptText = initial.sections.filter(section => section.name.startsWith('tools:')).map(section => section.text).join(' ')
      assert.ok(promptText.includes('ops_discover_tool') && promptText.includes('ops_tool_info'), 'both directory entries are described')
      assert.ok(!promptText.includes('ops_stat') && !promptText.includes('ops_load_sdk'))
      const receipt = await code(ctx, owner, `const matches = await tools.ops_discover_tool({query:'inspect file'});
        const searchMatches = await tools.ops_discover_tool({query:'workspace search'});
        const info = await tools.ops_tool_info({id:'stat'});
        const selected = await tools.ops_discover_tool({query:'id:stat'});
        return {matches, searchMatches, info, selected, mounted: Object.hasOwn(tools, 'ops_stat')};`)
      assert.ok(receipt.matches.data.matches.some(item => item.id === 'stat'))
      assert.ok(receipt.searchMatches.data.matches.some(item => item.id === 'search'))
      assert.equal(receipt.info.status, 'completed', JSON.stringify(receipt.info))
      assert.equal(receipt.info.data?.id, 'stat')
      assert.equal(receipt.info.data?.executor, 'stat')
      // The directory entry carries only a short blurb; tool_info must answer with the exact
      // mounted executor description (parameters and failure contract included), never the
      // blurb. Comparing both directions makes a copied short text red, not just "non-empty".
      const catalogStat = receipt.matches.data.matches.find(item => item.id === 'stat')
      assert.ok(catalogStat, 'the directory lists the stat entry')
      assert.notEqual(receipt.info.data?.description, catalogStat.description, 'tool_info must not echo the directory blurb')
      // `tool_info` owes the model the text this scope actually publishes. A shared file tool
      // is registered from the Native runtime definition, not from the PTC projection contract,
      // so the registry entry is the oracle: answering from the projection would describe a
      // tool the model never mounts.
      const mounted = ctx.get('tools').get(publicToolName('stat'), owner)
      assert.ok(mounted, 'the stat tool is mounted in this scope')
      assert.equal(receipt.info.data?.description, mounted.description)
      assert.equal(receipt.selected.status, 'completed', JSON.stringify(receipt.selected))
      assert.equal(receipt.selected.data?.tool, 'ops_stat', JSON.stringify(receipt.selected))
      assert.equal(receipt.mounted, false)
      assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_tool_info'])
      await step(ctx, owner)
      assert.deepEqual(await visible(ctx, owner), ['ops_discover_tool', 'ops_stat', 'ops_tool_info'])
      assert.deepEqual(await visible(ctx, sibling), ['ops_discover_tool', 'ops_tool_info'])
      assert.equal((await code(ctx, owner, `return await tools.ops_stat({path:'note.txt'});`)).data.exists, true)
      sibling.session.mode = 'read-only'
      const blocked = await direct(ctx, sibling, 'ops_discover_tool', { query: 'id:write' })
      assert.equal(blocked.status, 'rejected')
      assert.equal(blocked.error.code, 'POLICY_DENIED')
    } finally { await shutdown(ctx) }
  })
})
report('ptc-sdk')
