import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { assert, test, report, skipSuite, withTempDir, ownWindowsFixture } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { prepareWorkspace, mountWorkspacePreparation, runPreparation, preparationEnvironment, preparationSpawnSpec, ALLOW_LOCAL_DIRECTORY_LINKS_ENV } from '../lib/workspace-preparation.js'
import { invoke as fileCall } from '../lib/file/worker.js'
import { invoke as ptcCall } from '../lib/ptc/worker.js'
import { tryResolveWorker } from '../lib/ptc/runtime.js'
import { mountSessionBash } from '../lib/session-shells.js'
import { resolveShells } from '../lib/shells.js'
import { confinedBash } from '../lib/bash-ipc.js'
import { createScope } from '@deepseek-ai/dsh-scope'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import * as ObservationPolicy from '@deepseek-ai/dsh-fs-observation-policy'
/**
 * The worker this suite drives, or a visible skip.
 *
 * `resolveWorker()` throws when the host is outside the support matrix
 * (`lib/ptc/runtime.js`), and that exception used to be raised while this module
 * was still loading: such a host died with an uncaught error before a single
 * check was named. Resolve it through `tryResolveWorker` and exit through the
 * repository's skip convention, so a host that cannot answer says so and
 * `test/run.mjs` counts it apart from the suites that ran. On a supported host
 * with the worker built, resolution succeeds and every check below runs exactly
 * as before.
 */
let worker
{
  const attempt = tryResolveWorker()
  if (!attempt.ok) {
    const reason = `this host cannot resolve the native worker (${attempt.reason})`
    if (process.env.DSH_OPS_REQUIRE_RUNTIME === '1') throw new Error(reason)
    skipSuite('permissions', reason)
  }
  worker = attempt.file
}
function ps(code) {
  // The interpreter here is the inbox 5.1 one, and a pwsh 7 host publishes its own module directories
  // into the **process-level** `PSModulePath`; 5.1 then resolves `Microsoft.PowerShell.Security` to
  // the pwsh 7 copy, fails to load it, and loses `Get-Acl`/`Set-Acl`. Hand this helper the same
  // scrubbed environment the preparation script gets, so it drives 5.1 the way production does.
  const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')], { encoding:'utf8', env: preparationEnvironment() })
  assert.equal(result.status,0,result.stderr)
  return result.stdout.trim()
}
await test('the real worker behaves as the file-tool descriptions say (#44)', async () => {
  await withTempDir('file-contract',async root => {
    fs.mkdirSync(path.join(root,'sub'),{recursive:true}); fs.mkdirSync(path.join(root,'vendor'),{recursive:true})
    fs.writeFileSync(path.join(root,'top.md'),'needle\n'); fs.writeFileSync(path.join(root,'sub','nested.md'),'needle\n')
    fs.writeFileSync(path.join(root,'vendor','v.md'),'needle\n'); fs.writeFileSync(path.join(root,'a.txt'),'a.b axb\n')
    const {ctx}=await bootHost()
    const agent={id:'contract',session:{id:'contract',header:{cwd:root}}}
    const exec={agent,signal:new AbortController().signal}
    try {
      await ctx.plugin(Subprocess)
      await ctx.plugin(inner=>inner.provide('sandboxPolicy',{defaultMode:'danger-full-access',resolve:()=>({mode:'danger-full-access',workspaceRoot:root})}))
      const call=(tool,args)=>fileCall(ctx,worker,tool,args,exec,exec.signal)
      const names=value=>value.items.map(item=>path.relative(root,typeof item==='string'?item:item.path).replaceAll('\\','/')).sort()
      // Wrong shapes resolve as structured errors; nothing is thrown.
      const bare=await call('glob',{pattern:'*.md'})
      assert.equal(bare.status,'error',JSON.stringify(bare)); assert.equal(typeof bare.error.code,'string')
      const include=await call('grep',{pattern:'needle',include:'*.md'})
      assert.equal(include.status,'error',JSON.stringify(include)); assert.match(include.error.message,/include/)
      // "*.md" is top level only; "**/*.md" with "!" exclusions reaches nested files.
      assert.deepEqual(names(await call('glob',{pattern:['*.md']})),['top.md'])
      assert.deepEqual(names(await call('glob',{pattern:['**/*.md','!vendor/**']})),['sub/nested.md','top.md'])
      const negativeOnly=await call('glob',{pattern:['!vendor/**']})
      assert.equal(negativeOnly.status,'error',JSON.stringify(negativeOnly))
      // The grep/replace glob filter accepts exclude-only lists: everything except.
      const grep=await call('grep',{pattern:'needle',glob:['!vendor/**'],outputMode:'files_with_matches'})
      assert.deepEqual(names(grep),['sub/nested.md','top.md'])
      // replace matches literal text: "a.b" does not match "axb".
      const replaced=await call('replace',{path:'a.txt',pattern:'a.b',replacement:'Z'})
      assert.equal(replaced.changed,1,JSON.stringify(replaced)); assert.equal(fs.readFileSync(path.join(root,'a.txt'),'utf8'),'Z axb\n')
      // #734: dot directories are reachable only when the caller asks, and the
      // plugin's own sidecars are never reachable at all.
      fs.mkdirSync(path.join(root,'.github'),{recursive:true}); fs.mkdirSync(path.join(root,'.dsh-ops'),{recursive:true})
      fs.writeFileSync(path.join(root,'.github','ci.md'),'needle\n')
      fs.writeFileSync(path.join(root,'.dsh-ops','state.md'),'needle\n')
      assert.deepEqual(names(await call('glob',{pattern:['**/*.md','!vendor/**']})),['sub/nested.md','top.md'])
      assert.deepEqual(names(await call('glob',{pattern:['**/*.md','!vendor/**'],includeHidden:true})),['.github/ci.md','sub/nested.md','top.md'])
      assert.deepEqual(names(await call('grep',{pattern:'needle',glob:['**/*.md','!vendor/**'],outputMode:'files_with_matches',includeHidden:true})),['.github/ci.md','sub/nested.md','top.md'])
      // The sidecar stays invisible under both settings, for both tools.
      for (const includeHidden of [false,true]) {
        assert.deepEqual(names(await call('glob',{pattern:['**/*','!vendor/**'],includeHidden})).filter(n=>n.startsWith('.dsh-ops')),[])
        assert.deepEqual(names(await call('grep',{pattern:'needle',glob:['**/*','!vendor/**'],outputMode:'files_with_matches',includeHidden})).filter(n=>n.startsWith('.dsh-ops')),[])
      }
    } finally { await shutdown(ctx) }
  })
})
await test('preparation never runs in read-only or full-access', async () => {
  let calls = 0
  for (const mode of ['read-only','danger-full-access']) await prepareWorkspace({mode,workspaceRoot:'invalid'}, {platform:'win32',run(){ calls++ }})
  assert.equal(calls,0)
})
await test('preparation coalesces one trusted workspace and retries only failed preparation', async () => {
  await withTempDir('prepare-coalesce',async root => {
    let calls=0
    const policy={mode:'workspace-write',workspaceRoot:root}
    const options={platform:'win32',run(){calls++;return Promise.resolve()}}
    await Promise.all([prepareWorkspace(policy,options),prepareWorkspace(policy,options)])
    assert.equal(calls,1)
  })
})
await test('an 8.3 short-name workspace root is prepared, not refused as a link', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-short-name',async root => {
    // A second spelling of the same directory: an 8.3 short name is not a link, but realpath
    // expands it, so comparing the given path with its resolved form used to reject it. On a host
    // whose TEMP is already short (the hosted runner) `root` itself is that case.
    const short=ps(`(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${root.replaceAll("'","''")}').ShortPath`)
    const candidate=short.toLowerCase()===root.toLowerCase()?root:short
    if(fs.realpathSync.native(candidate).toLowerCase()===path.resolve(candidate).toLowerCase()) {
      console.log('  (no 8.3 short name is in play for this root; nothing to exercise)')
      return
    }
    await prepareWorkspace({mode:'workspace-write',workspaceRoot:candidate})
  })
})
await test('a workspace root that is itself a junction is refused before any ACL work', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-link-root',async dir => {
    const target=path.join(dir,'target'); fs.mkdirSync(target)
    const link=path.join(dir,'link'); fs.symlinkSync(target,link,'junction')
    await assert.rejects(prepareWorkspace({mode:'workspace-write',workspaceRoot:link}),/must not resolve through a junction or symlink/)
  })
})
await test('a junction above the workspace root is refused although the resolved path looks clean', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-link-above',async dir => {
    const target=path.join(dir,'target'); fs.mkdirSync(path.join(target,'ws'),{recursive:true})
    const link=path.join(dir,'link'); fs.symlinkSync(target,link,'junction')
    const root=path.join(link,'ws')
    // Only the given path shows the junction; the resolved one has a clean ancestry, which is why
    // this question cannot be answered after resolving.
    assert.equal(fs.realpathSync.native(root).toLowerCase(),fs.realpathSync.native(path.join(target,'ws')).toLowerCase())
    await assert.rejects(prepareWorkspace({mode:'workspace-write',workspaceRoot:root}),/must not resolve through a junction or symlink/)
  })
})
await test('the local-directory-link opt-in prepares a junction ancestor and never resolves a dangling one (#1114)', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-link-optin',async dir => {
    const target=path.join(dir,'target'); fs.mkdirSync(path.join(target,'ws'),{recursive:true})
    const link=path.join(dir,'link'); fs.symlinkSync(target,link,'junction')
    const root=path.join(link,'ws')
    const seen=[]
    const options={platform:'win32',run(value){seen.push(value)}}
    // The refusal names its own escape hatch, so an operator whose DSH home was
    // moved to another drive can act on it without reading the source.
    const refusal=await prepareWorkspace({mode:'workspace-write',workspaceRoot:root},options).then(()=>null,error=>error)
    assert.match(refusal.message,/must not resolve through a junction or symlink/)
    assert.match(refusal.message,new RegExp(`${ALLOW_LOCAL_DIRECTORY_LINKS_ENV}=1`))
    assert.equal(seen.length,0,'the default posture invokes no ACL work')
    process.env[ALLOW_LOCAL_DIRECTORY_LINKS_ENV]='1'
    try {
      await prepareWorkspace({mode:'workspace-write',workspaceRoot:root},options)
      assert.equal(seen.length,1)
      // The ACL target is the directory the junction leads to, never the link itself.
      assert.equal(seen[0].toLowerCase(),fs.realpathSync.native(path.join(target,'ws')).toLowerCase())
      // Removing the target leaves the junction behind: realpath cannot resolve it,
      // so the opt-in must still refuse instead of preparing an unknown directory.
      fs.rmSync(target,{recursive:true})
      await assert.rejects(prepareWorkspace({mode:'workspace-write',workspaceRoot:root},options),
        /does not resolve to an existing directory/)
      assert.equal(seen.length,1,'a dangling link never reaches the ACL executor')
    } finally { delete process.env[ALLOW_LOCAL_DIRECTORY_LINKS_ENV] }
  })
})
await test('a root that no longer exists rejects its promise instead of throwing out of the call (#1114)', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-absent',async dir => {
    await assert.rejects(prepareWorkspace({mode:'workspace-write',workspaceRoot:path.join(dir,'absent')}),
      /does not resolve to an existing directory/)
  })
})
await test('preparation failures always say why, including a timeout (#43)', async () => {
  const node=code=>({executable:process.execPath,args:['-e',code]})
  const failure=async options=>{ try { await runPreparation('C:\\ws',options); return '' } catch(error) { return error.message } }
  const timeout=await failure({...node('setTimeout(()=>{},60000)'),timeoutMs:200})
  assert.match(timeout,/timed out after 200 ms preparing C:\\ws; the workspace ACL state is unknown/)
  assert.match(timeout,/acl-backups/)
  assert.match(timeout,/^DSH workspace preparation failed: the preparation executor timed out/)
  assert.notEqual(timeout.slice('DSH workspace preparation failed:'.length).trim(),'')
  assert.match(await failure(node('process.exit(3)')),/exited with code 3 after \d+ ms preparing C:\\ws: \(no output\)$/)
  assert.match(await failure(node('process.stderr.write("Get-Acl failed\\n");process.exit(1)')),/exited with code 1 .*: Get-Acl failed$/)
  assert.match(await failure(node('process.stdout.write("half done");process.exit(1)')),/: half done$/)
  assert.match(await failure({executable:path.join(process.cwd(),'missing-powershell.exe'),args:[]}),/could not start .*missing-powershell\.exe/)
  await runPreparation('C:\\ws',node('process.stdout.write("prepared")'))
})
await test('preparation failures name their cause: execution policy vs folder prerequisite (#66)', async () => {
  const failing=text=>({executable:process.execPath,args:['-e',`process.stderr.write(${JSON.stringify(text)});process.exit(1)`]})
  const failure=async options=>{ try { await runPreparation('C:\\ws',options); return '' } catch(error) { return error.message } }
  const english='File C:\\x\\prepare-workspace.ps1 cannot be loaded because running scripts is disabled on this system. For more information, see about_Execution_Policies at https:/go.microsoft.com/fwlink/?LinkID=135170.\r\n    + CategoryInfo          : SecurityError: (:) [], PSSecurityException\r\n    + FullyQualifiedErrorId : UnauthorizedAccess\r\n'
  const chinese='无法加载文件 C:\\x\\prepare-workspace.ps1，因为在此系统上禁止运行脚本。有关详细信息，请参阅 https:/go.microsoft.com/fwlink/?LinkID=135170 中的 about_Execution_Policies。\r\n    + FullyQualifiedErrorId : UnauthorizedAccess\r\n'
  for(const text of [english,chinese]) {
    const message=await failure(failing(text))
    assert.match(message,/^DSH workspace preparation failed: PowerShell execution policy blocked dsh-ops's own preparation script/)
    assert.match(message,/even with -ExecutionPolicy Bypass, so the policy comes from Group Policy/)
    assert.match(message,/danger-full-access/)
    assert.doesNotMatch(message,/not a user permission denial/)
  }
  const owner=await failure(failing('C:\\x\\prepare-workspace.ps1 : Workspace is not owned by the current user; refusing automatic ACL preparation\r\n    + CategoryInfo          : OperationStopped\r\n'))
  assert.match(owner,/^DSH workspace preparation failed: the workspace root C:\\ws is not owned by the current user and does not already grant the host's WRITE_OWNER prerequisite/)
  assert.match(owner,/automatic ACL preparation left it unchanged: .*not owned by the current user; refusing automatic ACL preparation\./)
  assert.match(owner,/not a DSH authorization denial/)
  assert.doesNotMatch(owner,/does not meet the sandbox prerequisite/)
  assert.doesNotMatch(owner,/execution policy/)
  assert.match(await failure(failing('Explicit effective denial of WRITE_OWNER; refusing to override user policy')),/does not meet the sandbox prerequisite.*Explicit effective denial of WRITE_OWNER/)
  // Unknown output keeps the plain exit-code text rather than guessing a cause.
  assert.match(await failure(failing('something else broke')),/: exited with code 1 after \d+ ms preparing C:\\ws: something else broke$/)
})
await test('the real script runs even when the effective execution policy is Restricted (#66)', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-restricted',async root => {
    // Process scope only: the variable reaches this one child; no machine or user policy is changed.
    const previous=process.env.PSExecutionPolicyPreference
    process.env.PSExecutionPolicyPreference='Restricted'
    try { await runPreparation(root) }
    finally { if(previous===undefined) delete process.env.PSExecutionPolicyPreference; else process.env.PSExecutionPolicyPreference=previous }
  })
})
await test('real preparation writes only the root DACL, never descendants (#43)', async () => {
  if(process.platform!=='win32')return
  await withTempDir('prepare-root-only',async root => {
    for(let d=0;d<10;d++) { const dir=path.join(root,`d${d}`,'deep'); fs.mkdirSync(dir,{recursive:true}); for(let f=0;f<30;f++) fs.writeFileSync(path.join(dir,`f${f}.txt`),'x') }
    const quoted=root.replaceAll("'","''")
    ps(`$p='${quoted}'; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[Security.AccessControl.DirectorySecurity]::new(); $a.SetOwner($sid); $a.SetAccessRuleProtection($true,$false); $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'Modify','ContainerInherit,ObjectInherit','None','Allow')); Set-Acl -LiteralPath $p -AclObject $a`)
    const sddl=target=>ps(`(Get-Acl -LiteralPath '${target.replaceAll("'","''")}').GetSecurityDescriptorSddlForm('Access')`)
    const deep=path.join(root,'d9','deep','f29.txt'), deepDir=path.join(root,'d9','deep')
    const before={root:sddl(root),deep:sddl(deep),deepDir:sddl(deepDir)}
    const backups=path.join(process.env.DSH_HOME,'dsh-ops','acl-backups')
    const receipts=()=>fs.existsSync(backups) ? fs.readdirSync(backups).length : 0
    const initial=receipts()
    await runPreparation(root)
    const after=sddl(root)
    assert.ok(after.startsWith(before.root.slice(0,before.root.indexOf('('))),`DACL control flags kept: ${before.root} -> ${after}`)
    assert.ok(after.startsWith(before.root),`existing ACEs kept in order: ${after}`)
    const rights=ps(`(Get-Acl -LiteralPath '${quoted}').Access | ForEach-Object { $_.FileSystemRights.ToString() }`)
    assert.match(rights,/TakeOwnership/)
    assert.doesNotMatch(rights,/FullControl/)
    assert.equal(sddl(deep),before.deep,'a deep file keeps its exact ACL')
    assert.equal(sddl(deepDir),before.deepDir,'a deep directory keeps its exact ACL')
    assert.equal(receipts(),initial+1,'one backup receipt per cold preparation')
    await runPreparation(root)
    assert.equal(receipts(),initial+1,'the warm path writes no new receipt')
  })
})
await test('an inheriting (AI) workspace root keeps its inheritance and descendants (#43)', async () => {
  // The expensive real-world shape: a root with no explicit ACEs that inherits from its parent.
  if(process.platform!=='win32')return
  await withTempDir('prepare-inherited',async parent => {
    const ws=path.join(parent,'ws')
    fs.mkdirSync(ws)
    // Establish the child owner before replacing the parent DACL; the child
    // must then inherit Modify-only rights for the preparation path to exercise.
    ownWindowsFixture(ws)
    ps(`$p='${parent.replaceAll("'","''")}'; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[Security.AccessControl.DirectorySecurity]::new(); $a.SetOwner($sid); $a.SetAccessRuleProtection($true,$false); $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'Modify','ContainerInherit,ObjectInherit','None','Allow')); Set-Acl -LiteralPath $p -AclObject $a`)
    const quoted=ws.replaceAll("'","''")
    // Owner-only write: the script refuses roots the user does not own, and this leaves the DACL untouched.
    const sid=ps(`$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $o=[Security.AccessControl.DirectorySecurity]::new(); $o.SetOwner($sid); [IO.Directory]::SetAccessControl('${quoted}',$o); $sid.Value`)
    for(let d=0;d<10;d++) { const dir=path.join(ws,`d${d}`,'deep'); fs.mkdirSync(dir,{recursive:true}); for(let f=0;f<30;f++) fs.writeFileSync(path.join(dir,`f${f}.txt`),'x') }
    const sddl=target=>ps(`(Get-Acl -LiteralPath '${target.replaceAll("'","''")}').GetSecurityDescriptorSddlForm('Access')`)
    const aces=text=>text.match(/\([^)]*\)/g) ?? []
    // SDDL names the current user by SID, except the built-in Administrator (RID 500), which it
    // prints as the alias LA (as on hosted CI runners). Match either, not one machine's identity.
    const trustees=[sid, ...(sid.endsWith('-500') ? ['LA'] : [])]
    const mine=ace=>trustees.some(trustee=>ace.endsWith(`;;;${trustee})`))
    const deep=path.join(ws,'d9','deep','f29.txt'), deepDir=path.join(ws,'d9','deep')
    const before={root:sddl(ws),deep:sddl(deep),deepDir:sddl(deepDir)}
    assert.ok(before.root.startsWith('D:AI('),`fixture root must be auto-inherited, not protected: ${before.root}`)
    assert.ok(aces(before.root).some(ace=>mine(ace) && ace.split(';')[1].includes('ID')),`fixture must carry an inherited user ACE: ${before.root}`)
    const backups=path.join(process.env.DSH_HOME,'dsh-ops','acl-backups')
    const receipts=()=>fs.existsSync(backups) ? fs.readdirSync(backups).length : 0
    const initial=receipts()
    await runPreparation(ws)
    const after=sddl(ws)
    assert.ok(after.startsWith('D:AI('),`auto-inherited flag kept: ${before.root} -> ${after}`)
    for(const ace of aces(before.root)) assert.ok(aces(after).includes(ace),`inherited ACE kept: ${ace} in ${after}`)
    const added=aces(after).filter(ace=>!aces(before.root).includes(ace) && mine(ace))
    assert.ok(added.length<=1,`at most one user ACE added: ${after}`)
    const userAce=aces(after).find(ace=>mine(ace) && (Number.parseInt(ace.slice(1,-1).split(';')[2],16) & 0x80000)!==0)
    assert.ok(userAce || /0x1b01bf|0x1301bf/.test(after),`user WRITE_OWNER rights are present: ${after}`)
    const rights=ps(`(Get-Acl -LiteralPath '${quoted}').Access | ForEach-Object { $_.FileSystemRights.ToString() }`)
    assert.match(rights,/FullControl|Modify/,'the root retains an explicit usable ACL')
    assert.equal(sddl(deep),before.deep,'a deep file keeps its exact ACL')
    assert.equal(sddl(deepDir),before.deepDir,'a deep directory keeps its exact ACL')
    assert.ok(receipts() === initial || receipts() === initial+1,`at most one backup receipt per cold preparation: ${initial} -> ${receipts()}`)
    const afterCold=receipts()
    await runPreparation(ws)
    assert.equal(receipts(),afterCold,'the warm path writes no new receipt')
  })
})
await test('ops reads and writes reach the host read-before-edit table (#17)', async () => {
  await withTempDir('fs-observed',async root => {
    fs.writeFileSync(path.join(root,'a.txt'),'alpha\nbeta\n')
    const {ctx}=await bootHost()
    const agent={id:'observed',session:{id:'observed',header:{cwd:root}}}
    const exec={agent,signal:new AbortController().signal}
    try {
      await ctx.plugin(Subprocess)
      await ctx.plugin(inner=>inner.provide('sandboxPolicy',{defaultMode:'danger-full-access',resolve:()=>({mode:'danger-full-access',workspaceRoot:root})}))
      // Without the host fs service, ops tools still work and simply record nothing.
      const bare=await fileCall(ctx,worker,'inspect_local_file',{path:'a.txt'},exec,exec.signal)
      assert.equal(bare.status,'completed',JSON.stringify(bare))
      await ctx.plugin(FileSystem,{})
      await ctx.plugin(ObservationPolicy)
      const host=ctx.get('fs')
      const target=await host.resolve('a.txt',{cwd:root})
      const intent=()=>ctx.waterfall('fs/edit-intent',target,exec,()=>undefined)
      const current=async()=>(await host.stat(target)).version
      await assert.rejects(intent(),error=>error.code==='FS_NOT_OBSERVED')
      const read=await fileCall(ctx,worker,'inspect_local_file',{path:'a.txt',limit:1},exec,exec.signal)
      assert.equal(read.status,'completed',JSON.stringify(read))
      assert.deepEqual(await intent(),{version:await current()})
      const before=await current()
      const dry=await fileCall(ctx,worker,'replace',{path:'a.txt',pattern:'alpha',replacement:'gamma',dryRun:true},exec,exec.signal)
      assert.equal(dry.dryRun,true,JSON.stringify(dry))
      assert.deepEqual(await intent(),{version:before})
      // Keep the size identical so the version change is not a size-only artifact.
      await new Promise(r=>setTimeout(r,20))
      const replaced=await fileCall(ctx,worker,'replace',{path:'a.txt',pattern:'alpha',replacement:'delta'},exec,exec.signal)
      assert.equal(replaced.changed,1,JSON.stringify(replaced))
      const after=await current()
      assert.notEqual(after,before)
      assert.deepEqual(await intent(),{version:after})
    } finally { await shutdown(ctx) }
  })
})
await test('owned Modify-only workspace starts real DSH sandbox; three modes and explicit denials', async () => {
  await withTempDir('permission-matrix',async root => {
    // The local sandbox grants the platform temporary area on Linux, so a
    // non-Windows denial must be probed outside both the workspace and it.
    const outside = process.platform === 'win32'
      ? path.join(path.dirname(root),'permission-outside-'+path.basename(root))
      : path.join(path.resolve('.'),'.tmp-permission-outside-'+path.basename(root))
    fs.mkdirSync(outside); fs.writeFileSync(path.join(outside,'keep.txt'),'outside')
    fs.writeFileSync(path.join(root,'data.txt'),'before')
    // Strip broad inherited grants only on this test-owned directory. Recreate
    // the actual reported prerequisite: owner + Modify, no WRITE_OWNER.
    if(process.platform==='win32') ps(`$p='${root.replaceAll("'","''")}'; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $a=[Security.AccessControl.DirectorySecurity]::new(); $a.SetOwner($sid); $a.SetAccessRuleProtection($true,$false); $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'Modify','ContainerInherit,ObjectInherit','None','Allow')); Set-Acl -LiteralPath $p -AclObject $a`)
    const {ctx}=await bootHost({ withWorkingDirectory: true })
    const agent={id:'matrix',session:{id:'matrix',mode:'workspace-write',header:{cwd:root},append(){return Promise.resolve()},read(){return []}}}
    agent.ctx=createScope(ctx,agent).ctx
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(Sandbox,{})
      await ctx.plugin(FileSystem,{})
      await ctx.plugin(inner=>inner.provide('sandboxPolicy',{defaultMode:'workspace-write',resolve:({session})=>({mode:session?.mode ?? agent.session.mode,workspaceRoot:root,sessionId:session?.id ?? agent.session.id})}))
      await ctx.plugin(inner=>mountWorkspacePreparation(inner))
      // This is the outer transport gate: it must run before run_code launches,
      // not after the first nested ops call.
      await ctx.waterfall('tools/execute',{name:'run_code',agent,signal:new AbortController().signal},()=>Promise.resolve({kind:'allow'}))
      if(process.platform==='win32') {
        const rights=ps(`$a=Get-Acl -LiteralPath '${root.replaceAll("'","''")}'; $a.Access | ForEach-Object { $_.FileSystemRights.ToString() }`)
        assert.match(rights,/TakeOwnership/)
        assert.doesNotMatch(rights,/FullControl/)
      }
      const exec={agent,signal:new AbortController().signal}
      // Verify a real Node code worker can start after the outer transport hook.
      const confinedNode=await ctx.get('sandbox').confine([process.execPath,'-e','process.stdout.write("NODE_PTC_READY")'],ctx.get('sandboxPolicy').resolve({session:agent.session}),exec.signal)
      const nodeHandle=ctx.get('subprocess').spawn({argv:confinedNode.argv,cwd:root,graceMs:1000,stdio:{stdin:'ignore',stdout:{maxBytes:1024},stderr:{maxBytes:1024}},signal:exec.signal})
      const nodeOutcome=await nodeHandle.done
      assert.equal(nodeOutcome.exitCode,0,nodeHandle.collected.stderr.readFrom(0).text)
      assert.equal(nodeHandle.collected.stdout.readFrom(0).text,'NODE_PTC_READY')
      const read=await fileCall(ctx,worker,'inspect_local_file',{path:path.join(outside,'keep.txt')},exec,exec.signal)
      assert.equal(read.status,'completed',JSON.stringify(read))
      // Strict adapters fill optional fields with empty placeholders; they must not reach the worker. (#19)
      const grep=await fileCall(ctx,worker,'grep',{path:'',pattern:'before',glob:[],outputMode:''},exec,exec.signal)
      assert.equal(grep.status,'completed',JSON.stringify(grep))
      assert.ok(grep.matched>=1,JSON.stringify(grep))
      const placeholders=await fileCall(ctx,worker,'inspect_local_file',{path:path.join(outside,'keep.txt'),encoding:'',view:'',offset:null},exec,exec.signal)
      assert.equal(placeholders.status,'completed',JSON.stringify(placeholders))
      const badEncoding=await fileCall(ctx,worker,'inspect_local_file',{path:path.join(outside,'keep.txt'),encoding:'gbk'},exec,exec.signal)
      assert.notEqual(badEncoding.status,'completed',JSON.stringify(badEncoding))
      assert.equal(badEncoding.error.code,'INVALID_ARGUMENT',JSON.stringify(badEncoding))
      assert.equal(badEncoding.error.effectState,'none')
      assert.match(badEncoding.error.message,/`encoding`/)
      assert.doesNotMatch(badEncoding.error.nextAction,/document\/binary.*view=hex/)
      const replaced=await fileCall(ctx,worker,'replace',{path:'data.txt',pattern:'before',replacement:'after'},exec,exec.signal)
      assert.equal(replaced.changed,1,JSON.stringify(replaced))
      const batch=await ptcCall(ctx,worker,'batch',{root,action:'run',operations:[{op:'copy',path:'data.txt',to:'copy.txt'}]},exec,exec.signal)
      assert.equal(batch.status,'completed',JSON.stringify(batch))
      const move=await ptcCall(ctx,worker,'batch',{root,action:'run',operations:[{op:'move',path:'copy.txt',to:'moved.txt'}]},exec,exec.signal)
      assert.equal(move.status,'completed',JSON.stringify(move))
      const remove=await ptcCall(ctx,worker,'batch',{root,action:'run',operations:[{op:'remove',path:'moved.txt'}]},exec,exec.signal)
      assert.equal(remove.status,'completed',JSON.stringify(remove))
      const afterGrant=await fileCall(ctx,worker,'replace',{path:'data.txt',pattern:'after',replacement:'after-grant'},exec,exec.signal)
      assert.equal(afterGrant.changed,1,JSON.stringify(afterGrant))
      // Use a non-temp external root for the host preflight fence; no file is accessed.
      const denied=await ptcCall(ctx,worker,'batch',{root:path.parse(root).root,action:'plan',operations:[{op:'remove',path:'never-accessed'}]},exec,exec.signal)
      assert.equal(denied.error.code,'POLICY_DENIED')
      assert.match(denied.error.message,/User authorization/)
      assert.match(denied.error.nextAction,/Ask the user/)
      agent.session.mode='read-only'
      const noWrite=await fileCall(ctx,worker,'replace',{path:'data.txt',pattern:'after',replacement:'bad'},exec,exec.signal)
      assert.equal(noWrite.error.code,'POLICY_DENIED')
      const noAudit=await ptcCall(ctx,worker,'result',{root,action:'put',items:[{a:1}]},exec,exec.signal)
      assert.equal(noAudit.error.code,'POLICY_DENIED')
      const page=await ptcCall(ctx,worker,'result',{root,action:'page',id:batch.detailsRef},exec,exec.signal)
      assert.equal(page.items.length,1)
      const shells=resolveShells({allowSystemShellFallback:true,...(process.env.DSH_OPS_TEST_BASH?{bashPath:process.env.DSH_OPS_TEST_BASH}:{})})
      assert.ok(shells.bash.available,'Real bash required for permission matrix')
      if (process.platform === 'win32' && process.env.DSH_OPS_TEST_BASH) {
        // Cold legacy staging was measured at 12,708ms, above this matrix's 10s call budget.
        // Prepare only the verified test runtime, not a command. Every call below still revalidates
        // through production confinedBash and the real host sandbox with its unchanged deadline.
        const started = performance.now()
        const prepared = confinedBash(shells.bash.file, { source: shells.bash.source })
        assert.ok(path.resolve(prepared.file).startsWith(path.resolve(process.env.DSH_HOME) + path.sep))
        assert.notEqual(path.resolve(prepared.file), path.resolve(shells.bash.file))
        console.log(`  legacy fixture pre-stage: ${Math.round(performance.now() - started)}ms (not a command result)`)
      }
      await ctx.plugin({inject:['tools','systemPrompt'],apply(inner){mountSessionBash(inner,{publishBashTool:true},shells)}})
      await ctx.serial('agent/created',{agent})
      let bash
      for(let n=0;n<50;n++) { bash=ctx.get('tools').get('ops_bash',agent);if(bash)break;await new Promise(r=>setTimeout(r,10)) }
      assert.ok(bash)
      let result=await bash.execute({description:"Check session permission enforcement",command:"printf 'READ_OK'",workdir:root,timeoutMs:10000},exec)
      if (process.platform==='win32' && result.error?.startsWith('EXECUTOR_UNAVAILABLE')) {
        assert.match(result.error,/not a user authorization denial/)
        throw new Error('Windows confined Bash regression: initialization failed; do not bypass the DSH sandbox.')
      } else {
        assert.equal(result.exitCode,0,JSON.stringify(result));assert.equal(result.stdout.text,'READ_OK')
        if (process.platform==='win32') assert.equal(result.sandbox.enforcement,'partial','Windows must preserve the host partial-enforcement fact')
        result=await bash.execute({description:"Check session permission enforcement",command:"printf bad > denied.txt",workdir:root,timeoutMs:10000},exec)
        assert.notEqual(result.exitCode,0); assert.ok(!fs.existsSync(path.join(root,'denied.txt')))
        assert.equal(result.restriction?.code,'EXECUTION_RESTRICTED',JSON.stringify(result))
        agent.session.mode='workspace-write'
        result=await bash.execute({description:"Check session permission enforcement",command:"printf forbidden > outside.txt",workdir:outside,timeoutMs:10000},exec)
        assert.notEqual(result.exitCode,0,JSON.stringify(result))
        assert.equal(result.restriction?.code,'EXECUTION_RESTRICTED',JSON.stringify(result))
        assert.ok(!fs.existsSync(path.join(outside,'outside.txt')))
        result=await bash.execute({description:"Check session permission enforcement",command:"printf allowed > allowed.txt",workdir:root,timeoutMs:10000},exec)
        assert.equal(result.exitCode,0,JSON.stringify(result));assert.equal(fs.readFileSync(path.join(root,'allowed.txt'),'utf8'),'allowed')
      }
      await ctx.plugin(NodePtc,{})
      await agent.ctx.plugin({inject:['tools','systemPrompt'],apply(inner){selectExecutor(inner, 'ptc')}})
      agent.session.mode='workspace-write'
      fs.writeFileSync(path.join(root,'probe.sh'),"printf 'SCRIPT_OK'\n")
      const request = {name:'run_code',callId:'ptc-bash-acceptance',agent,signal:exec.signal,arguments:{description:'Test confined Bash via pure PTC SDK',code:`
        const command = await tools.ops_bash({description:"Check programmatic Bash permissions",command:"printf 'PTC_OK'",workdir:${JSON.stringify(root)},timeoutMs:10000});
        const script = await tools.ops_bash({description:"Check programmatic Bash permissions",script_path:${JSON.stringify(path.join(root,'probe.sh'))},workdir:${JSON.stringify(root)},timeoutMs:10000});
        const pipeline = await tools.ops_bash({description:"Check programmatic Bash permissions",command:"printf 'PIPE_OK' | cat",workdir:${JSON.stringify(root)},timeoutMs:10000});
        const denied = await tools.ops_bash({description:"Check programmatic Bash permissions",command:"printf blocked > ptc-outside.txt",workdir:${JSON.stringify(outside)},timeoutMs:10000});
        return {command,script,pipeline,denied};
      `}}
      const ptc=await executeCall(ctx, request)
      assert.notEqual(ptc.isError,true,JSON.stringify(ptc))
      const ptcText=ptc.content.filter(c=>c.type==='text').map(c=>c.text).join('\n')
      const completion=ptc.value.result
      for(const [name,marker] of [['command','PTC_OK'],['script','SCRIPT_OK'],['pipeline','PIPE_OK']]) {
        assert.equal(completion[name].exitCode,0,JSON.stringify(completion[name]))
        assert.equal(completion[name].stdout.text,marker)
        assert.equal(completion[name].sandbox.mode,'workspace-write')
      }
      assert.match(ptcText,/PTC_OK/);assert.match(ptcText,/SCRIPT_OK/);assert.match(ptcText,/PIPE_OK/)
      assert.equal(completion.denied.restriction.code,'EXECUTION_RESTRICTED')
      assert.ok(!fs.existsSync(path.join(outside,'ptc-outside.txt')))
      assert.doesNotMatch(ptcText,/3221225794|EXECUTOR_UNAVAILABLE|fatal error/)
      await ctx.get('ptcRuntime').release(agent)
      agent.session.mode='read-only'
      const downgrade=await executeCall(ctx, {...request,callId:'ptc-bash-downgrade',arguments:{description:'Verify PTC permission downgrade',code:`return await tools.ops_bash({description:"Check programmatic Bash permissions",command:"printf blocked > ptc-readonly.txt",workdir:${JSON.stringify(root)},timeoutMs:10000});`}})
      assert.notEqual(downgrade.isError,true,JSON.stringify(downgrade))
      assert.equal(downgrade.value.result.restriction.code,'EXECUTION_RESTRICTED')
      assert.ok(!fs.existsSync(path.join(root,'ptc-readonly.txt')))
      agent.session.mode='danger-full-access'
      result=await bash.execute({description:"Check session permission enforcement",command:"printf 'FULL_OK'",workdir:outside,timeoutMs:10000},exec)
      assert.equal(result.exitCode,0); assert.equal(result.sandbox.mode,'danger-full-access')
      const full=await ptcCall(ctx,worker,'batch',{root:outside,action:'run',operations:[{op:'copy',path:'keep.txt',to:'full-copy.txt'}]},exec,exec.signal)
      assert.equal(full.status,'completed',JSON.stringify(full))
      assert.equal(fs.readFileSync(path.join(root,'data.txt'),'utf8'),'after-grant')
    } finally { await shutdown(ctx); fs.rmSync(outside,{recursive:true,force:true}) }
  })
})
// The preparation interpreter must not inherit the host's PowerShell module search path: a DSH host
// runs under pwsh 7, whose **process-level** `PSModulePath` makes PowerShell 5.1 resolve
// `Microsoft.PowerShell.Security` to the pwsh 7 copy, fail to load it, and lose `Get-Acl`/`Set-Acl`
// before the script reaches its first ACL statement.
await test('preparation hands the 5.1 interpreter no inherited PowerShell module path', async () => {
  const inherited = {
    PATH: 'C:\\bin',
    SystemRoot: 'C:\\Windows',
    PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
  }
  const env = preparationEnvironment(inherited)
  assert.equal(Object.hasOwn(env, 'PSModulePath'), false)
  assert.equal(env.PATH, 'C:\\bin')
  assert.equal(env.SystemRoot, 'C:\\Windows')
  assert.equal(preparationEnvironment({}).PSModulePath, undefined)
  assert.equal(inherited.PSModulePath.startsWith('C:\\Program Files\\PowerShell\\7'), true)
})
// Covers the **call site**, not just the helper: `preparationSpawnSpec()` returns the exact
// `{executable, args, options}` handed to `spawn`, so a regression that passes `process.env` straight
// through is caught here — verified by mutation, which the helper-only assertion did not catch.
await test('preparation hands the spawned interpreter the scrubbed environment', async () => {
  const spec = preparationSpawnSpec('C:\\work\\scratch')
  assert.equal(Object.hasOwn(spec.options.env, 'PSModulePath'), false)
  // ⚠️ Look keys up case-insensitively: on Windows `process.env` is a case-insensitive proxy, but
  // `{ ...process.env }` is a plain object whose keys keep their original spelling (`Path`, not PATH).
  const pick = (obj, name) => Object.keys(obj).find((k) => k.toUpperCase() === name)
  const pathKey = pick(spec.options.env, 'PATH')
  assert.notEqual(pathKey, undefined)
  assert.equal(spec.options.env[pathKey], process.env.PATH)
  // The interpreter path is a Windows fact: `preparationSpawnSpec` builds it from `SystemRoot` and
  // joins it with the *host's* separator, so the full `…\System32\WindowsPowerShell\v1.0\powershell.exe`
  // spelling can only hold on win32 — the same line yields `C:\Windows/System32/…` on POSIX. The
  // environment assertions above are the regression this case exists to catch, and the flags below are
  // set unconditionally, so both keep running on every platform.
  const interpreter = process.platform === 'win32'
    ? 'windows\\system32\\windowspowershell\\v1.0\\powershell.exe'
    : 'powershell.exe'
  assert.equal(spec.executable.toLowerCase().endsWith(interpreter), true)
  assert.deepEqual(spec.args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'])
  assert.equal(spec.args.includes('C:\\work\\scratch'), true)
})
report('permissions')
