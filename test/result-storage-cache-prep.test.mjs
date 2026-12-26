import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { LocalSandboxProvider } from '@deepseek-ai/dsh-sandbox-local'
import { AclWriteGrant, assertTempRootOutsideWorkspace, tempWriteSid, workspaceWriteSid } from '@deepseek-ai/dsh-sandbox-windows-acl'
import { canonicalPath } from '@deepseek-ai/dsh-sandbox'
import { assert, test, report, withTempDir, skipSuite } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import { definition as fileDefinition } from '../lib/projections/native/contract.js'
import { definition as ptcDefinition } from '../lib/projections/ptc/contract.js'
import { invoke as fileCall } from '../lib/execution/files.js'
import { invoke as ptcCall } from '../lib/execution/jobs.js'
import { resultStorage } from '../lib/kernel/result-storage.js'
import { mountResultLifecycle, expireResultSession } from '../lib/kernel/result-lifecycle.js'
requireWorker('result-storage-cache-prep')
if (process.platform !== 'win32') skipSuite('result-storage-cache-prep', 'Windows cache preparation is Windows-specific')
class CacheSandbox extends LocalSandboxProvider {
  prepares = 0; confines = 0
  async confine(...args) { this.confines++; return super.confine(...args) }
  async prepareResultStorage(argv, policy, signal) {
    this.prepares++; signal?.throwIfAborted()
    if (policy.mode !== 'workspace-write' || !policy.sessionId) throw new Error('invalid cache authority')
    const root = canonicalPath(policy.workspaceRoot)
    assertTempRootOutsideWorkspace(root, os.tmpdir())
    const key = JSON.stringify([String(policy.sessionId), root])
    let cap = this.tempCapabilities.get(key)
    if (!cap) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-')), writeSid = tempWriteSid(dir)
      let grant
      try { grant = AclWriteGrant.create(writeSid); grant.add(dir) }
      catch (error) { try { grant?.dispose() } finally { this.removeTempDir(dir) } throw error }
      cap = { dir, writeSid, grant }; this.tempCapabilities.set(key, cap)
    }
    return { argv: [...this.windowsAclRunnerInvocation(), '--workspace', root, '--temp', cap.dir, '--mode', 'workspace-write', '--write-sid', workspaceWriteSid(root), '--temp-write-sid', cap.writeSid, '--', ...argv], enforcement: 'partial' }
  }
}
if (process.platform === 'win32') await test('native operations prepare only session cache; PTC pages shared references and lifecycle purges', async () => {
  await withTempDir('cache-prep', async root => {
    fs.writeFileSync(path.join(root, 'small.txt'), 'needle\n'); fs.writeFileSync(path.join(root, 'large.txt'), 'x'.repeat(180000) + '\n')
    const {ctx} = await bootHost(), session = { id: 'cache-prep', header: { cwd: root } }, agent = { session }
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const sandbox = ctx.get('sandbox')
      await ctx.plugin(inner => inner.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root, sessionId: session.id }) }))
      await ctx.plugin(inner => mountResultLifecycle(inner))
      await ctx.plugin(inner => { inner.inject(['tools'], scoped => {
        for (const tool of ['inspect_local_file', 'glob', 'grep']) scoped.tools.register(fileDefinition(tool, async () => ({})))
        scoped.tools.register(ptcDefinition('result', async () => ({})))
      }) })
      const call = (tool,args) => fileCall(ctx, WORKER, tool, args, {agent}, undefined, {denyCredentialReads:false})
      assert.equal((await call('inspect_local_file', {path:'small.txt'})).status, 'completed')
      assert.equal((await call('glob', {pattern:['*.txt']})).status, 'completed')
      assert.equal((await call('grep', {pattern:'needle',path:root})).status, 'completed')
      const large = await call('inspect_local_file', {path:'large.txt'})
      assert.equal(large.status,'completed'); assert.ok(large.reference?.refId, JSON.stringify(large.storageError))
      assert.equal(sandbox.prepares, 4); assert.equal(sandbox.confines, 0)
      const page = await ptcCall(ctx, WORKER, 'result', {action:'page', id:large.reference.refId}, {agent}, undefined, {denyCredentialReads:false})
      assert.equal(page.error, undefined, JSON.stringify(page.error)); assert.ok(page.items.length)
      assert.equal(sandbox.confines,1)
      const normal = sandbox.confine.bind(sandbox)
      sandbox.confine = async (...args) => { const result = await normal(...args); const argv = [...result.argv]; argv[argv.indexOf('--temp-write-sid') + 1] = 'S-1-4-123-456-1'; return {...result, argv} }
      const mismatch = await ptcCall(ctx, WORKER, 'result', {action:'page', id:large.reference.refId}, {agent}, undefined, {denyCredentialReads:false})
      assert.equal(mismatch.error?.code, 'EXECUTOR_UNAVAILABLE')
      sandbox.confine = normal
      const cap = [...sandbox.tempCapabilities.values()][0], dir = cap.dir
      const cache = path.join(dir, `s-${createHash('sha256').update(session.id).digest('hex')}`)
      assert.ok(fs.readdirSync(cache).some(name => name.endsWith('.json')))
      await expireResultSession(ctx,session)
      assert.equal(sandbox.confines,2); assert.ok(sandbox.prepares >= 2)
      assert.equal(fs.readdirSync(cache).filter(name => name.endsWith('.json')).length,0)
    } finally { await shutdown(ctx) }
  })
})


if (process.platform === 'win32') await test('read-only never prepares storage and changed authority prevents cleanup', async () => {
  await withTempDir('cache-readonly', async root => {
    const {ctx} = await bootHost(), session = {id:'cache-readonly', header:{cwd:root}}
    let mode = 'read-only'
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const sandbox = ctx.get('sandbox'), policy = () => ({mode, workspaceRoot:root, sessionId:session.id})
      await ctx.plugin(inner => inner.provide('sandboxPolicy', {resolve:policy}))
      const denied = await resultStorage(ctx,session,undefined,WORKER,'glob',policy(),[],false)
      assert.equal(denied,undefined); assert.equal(sandbox.prepares,0); assert.equal(sandbox.confines,0)
      mode = 'workspace-write'
      const foreign = await resultStorage(ctx,session,undefined,WORKER,'glob',{...policy(),sessionId:'other-session'},[],false)
      assert.equal(foreign,undefined); assert.equal(sandbox.prepares,0)
      const storage = await resultStorage(ctx,session,undefined,WORKER,'glob',policy(),[],false)
      assert.ok(storage); assert.equal(sandbox.prepares,1)
      mode = 'read-only'; await expireResultSession(ctx,session)
      assert.equal(sandbox.prepares,1); assert.equal(sandbox.confines,0)
    } finally { await shutdown(ctx) }
  })
})
if (process.platform === 'win32') await test('legacy host retains its normal confinement fallback', async () => {
  await withTempDir('cache-legacy', async root => {
    const {ctx} = await bootHost(), session = {id:'cache-legacy',header:{cwd:root}}
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const sandbox = ctx.get('sandbox'); sandbox.prepareResultStorage = undefined
      const policy = {mode:'workspace-write', workspaceRoot:root, sessionId:session.id}
      const storage = await resultStorage(ctx,session,undefined,WORKER,'glob',policy,[],false)
      assert.ok(storage); assert.equal(sandbox.confines,1)
      await ctx.plugin(inner => inner.provide('sandboxPolicy', {resolve:()=>policy}))
      const call = args => ptcCall(ctx, WORKER, 'result', args, {agent:{session}}, undefined, {denyCredentialReads:false})
      const items = [{value:'session snapshot'}]
      const stored = await call({action:'put', items})
      assert.match(stored.id, /^ref:\/\//)
      assert.deepEqual((await call({action:'page', id:stored.id})).items, items)
      const dir = path.join(storage.root, `s-${createHash('sha256').update(session.id).digest('hex')}`)
      const blob = path.join(dir, stored.id.split('/').at(-1) + '.json')
      assert.ok(fs.existsSync(blob))
      await expireResultSession(ctx, session)
      assert.equal(fs.existsSync(blob), false)
      assert.equal(sandbox.prepares, 0)
    } finally { await shutdown(ctx) }
  })
})
if (process.platform === 'win32') await test('a 0.3-style host exposes spillStore but no cache preparation; restricted confinement still owns put, page and purge', async () => {
  await withTempDir('cache-v030', async root => {
    const {ctx} = await bootHost(), session = {id:'cache-v030',header:{cwd:root}}, agent = {session}
    let spills = 0
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const sandbox = ctx.get('sandbox')
      // DSH 0.3.0-alpha.1 ships no prepareResultStorage. Its spillStore is a text
      // sink with no paging or purge authority, so the cache is still granted only
      // through the provider's ordinary confine() call.
      sandbox.prepareResultStorage = undefined
      const policy = {mode:'workspace-write',workspaceRoot:root,sessionId:session.id}
      await ctx.plugin(inner => inner.provide('sandboxPolicy', {resolve:()=>policy}))
      await ctx.plugin(inner => inner.provide('spillStore', {saveText:async () => { spills++ }}))
      await ctx.plugin(inner => mountResultLifecycle(inner))
      // 0.3 declares confine(argv: readonly string[]); never mutate the provider's argv.
      const normal = sandbox.confine.bind(sandbox)
      sandbox.confine = async (...args) => Object.freeze(await normal(...args))
      const storage = await resultStorage(ctx,session,undefined,WORKER,'glob',policy,[],false)
      assert.ok(storage); assert.equal(sandbox.prepares,0); assert.equal(sandbox.confines,1)
      const call = args => ptcCall(ctx,WORKER,'result',args,{agent},undefined,{denyCredentialReads:false})
      const items = [{value:'0.3 host'}]
      const stored = await call({action:'put',items})
      assert.match(stored.id,/^ref:\/\//)
      assert.deepEqual((await call({action:'page',id:stored.id})).items,items)
      const dir = path.join(storage.root, `s-${createHash('sha256').update(session.id).digest('hex')}`)
      const blob = path.join(dir, stored.id.split('/').at(-1) + '.json')
      assert.ok(fs.existsSync(blob))
      await expireResultSession(ctx,session)
      assert.equal(fs.existsSync(blob),false)
      assert.equal(spills,0)
      assert.equal(sandbox.prepares,0)
    } finally { await shutdown(ctx) }
  })
})
if (process.platform === 'win32') await test('full-access legacy hosts never prepare workspace confinement for optional cache', async () => {
  await withTempDir('cache-full-access-legacy', async root => {
    fs.writeFileSync(path.join(root, 'small.txt'), 'needle\n'); fs.writeFileSync(path.join(root, 'large.txt'), 'x'.repeat(180000))
    const {ctx} = await bootHost(), session = {id:'cache-full-access-legacy',header:{cwd:root}}, agent = {session}
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const sandbox = ctx.get('sandbox'); sandbox.prepareResultStorage = undefined
      // Any confinement request is already a regression; never grant ACLs to hide it.
      sandbox.confine = async () => { sandbox.confines++; throw new Error('full-access must not request confinement') }
      const policy = {mode:'danger-full-access', workspaceRoot:root, sessionId:session.id}
      await ctx.plugin(inner => inner.provide('sandboxPolicy', {resolve:()=>policy}))
      const call = (tool,args) => fileCall(ctx,WORKER,tool,args,{agent},undefined,{denyCredentialReads:false})
      assert.equal((await call('inspect_local_file',{path:'small.txt'})).status,'completed')
      assert.equal(sandbox.confines,0)
      const large = await call('inspect_local_file',{path:'large.txt'})
      assert.equal(large.complete,false); assert.equal(large.reference,undefined)
      assert.equal(large.items[0].truncatedInLine,true)
      const put = await ptcCall(ctx,WORKER,'result',{action:'put',items:[{n:1}]},{agent},undefined,{denyCredentialReads:false})
      assert.equal(put.error.code,'EXECUTOR_UNAVAILABLE')
      assert.equal(sandbox.confines,0); assert.equal(sandbox.prepares,0)
    } finally { await shutdown(ctx) }
  })
})
if (process.platform === 'win32') await test('full-access hosts with cache-only preparation retain spill, paging and cleanup', async () => {
  await withTempDir('cache-full-access', async root => {
    fs.writeFileSync(path.join(root, 'large.txt'), 'x'.repeat(180000))
    const {ctx} = await bootHost(), session = {id:'cache-full-access',header:{cwd:root}}, agent = {session}
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const sandbox = ctx.get('sandbox'), policy = {mode:'danger-full-access',workspaceRoot:root,sessionId:session.id}
      await ctx.plugin(inner=>inner.provide('sandboxPolicy',{resolve:()=>policy}))
      await ctx.plugin(inner=>{ inner.inject(['tools'],scoped=>{
        scoped.tools.register(fileDefinition('inspect_local_file',async()=>({})))
        scoped.tools.register(ptcDefinition('result',async()=>({})))
      }) })
      const large = await fileCall(ctx,WORKER,'inspect_local_file',{path:'large.txt'},{agent},undefined,{denyCredentialReads:false})
      assert.ok(large.reference?.refId,JSON.stringify(large.storageError))
      const page = await ptcCall(ctx,WORKER,'result',{action:'page',id:large.reference.refId},{agent},undefined,{denyCredentialReads:false})
      assert.equal(page.error,undefined); assert.ok(page.items.length)
      assert.equal(sandbox.prepares,2); assert.equal(sandbox.confines,0)
      const cap=[...sandbox.tempCapabilities.values()][0]
      const cache=path.join(cap.dir,`s-${createHash('sha256').update(session.id).digest('hex')}`)
      await expireResultSession(ctx,session)
      assert.equal(sandbox.confines,0)
      assert.equal(fs.readdirSync(cache).filter(name=>name.endsWith('.json')).length,0)
    } finally { await shutdown(ctx) }
  })
})
await test('spill alone and refused or changed grants cannot authorize a cached location', async () => {
  await withTempDir('cache-grants', async root => {
    const session = {id:'cache-grants', header:{cwd:root}}
    const policy = {mode:'danger-full-access', workspaceRoot:root, sessionId:session.id}
    const warnings = []
    let sandbox, spills = 0, spawns = 0
    // The minimal tools stub must speak the registry dialect this host runs on:
    // the 0.3 reader is `registered`/`registrations.getAll` (the removed
    // `definitions()`/`schemas()` pair is only kept for legacy hosts). The cache
    // grant decision under test never needs a tool, so the stub publishes none.
    const tools = { schemas: () => [], registered: () => undefined, registrations: { getAll: () => [] } }
    const services = {
      tools, spillStore:{saveText:async () => { spills++ }}, sandboxPolicy:{resolve:()=>policy},
      subprocess:{spawn(){ spawns++; throw new Error('unexpected purge') }},
    }
    const ctx = {logger:{warn:message=>warnings.push(message)}, get:name=>name === 'sandbox' ? sandbox : services[name]}
    const storage = () => resultStorage(ctx,session,undefined,WORKER,'result',policy,[],false)
    assert.equal(await storage(), undefined)
    const grant = sid => ({enforcement:'partial',argv:['runner','--temp',root,'--temp-write-sid',sid,'--',WORKER]})
    sandbox = {prepareResultStorage:async()=>grant('S-1-4-101-202-1')}
    assert.equal((await storage()).root, root)
    sandbox.prepareResultStorage = async()=>{ throw new Error('refused') }
    assert.equal(await storage(), undefined)
    sandbox.prepareResultStorage = async()=>grant('S-1-4-101-203-1')
    assert.equal(await storage(), undefined)
    assert.equal(warnings.filter(message=>message.includes('cache unavailable')).length, 3)
    await expireResultSession(ctx, session)
    assert.equal(spawns, 0)
    assert.ok(warnings.some(message=>message.includes('cache-grant-changed')))
    assert.equal(spills, 0)
  })
})
await test('worker refuses a blocked session directory without issuing a reference', async () => {
  await withTempDir('cache-write-error', async root => {
    const {ctx} = await bootHost(), session = {id:'cache-write-error',header:{cwd:root}}
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(CacheSandbox)
      const policy = {mode:'danger-full-access',workspaceRoot:root,sessionId:session.id}
      await ctx.plugin(inner=>inner.provide('sandboxPolicy',{resolve:()=>policy}))
      const storage = await resultStorage(ctx,session,undefined,WORKER,'result',policy,[],false)
      const blocker = path.join(storage.root, `s-${createHash('sha256').update(session.id).digest('hex')}`)
      fs.writeFileSync(blocker, 'occupied', {flag:'wx'})
      const put = await ptcCall(ctx,WORKER,'result',{action:'put',items:[{n:1}]},{agent:{session}},undefined,{denyCredentialReads:false})
      assert.ok(put.error?.code); assert.notEqual(put.status,'completed')
      assert.equal(put.id,undefined); assert.equal(put.reference,undefined)
      assert.equal(fs.readFileSync(blocker,'utf8'),'occupied')
    } finally { await shutdown(ctx) }
  })
})
report('result-storage-cache-prep')
