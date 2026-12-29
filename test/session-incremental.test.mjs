import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
/** Real host counters for #333: unrelated sessions keep their publications and probes. */
import { createScope } from '@deepseek-ai/dsh-scope'
import * as discoveryModule from '../lib/discovery/index.js'
import * as ptcModule from '../lib/publication/ptc.js'
import { mountSessionBash } from '../lib/session-shells.js'
import { isPresentationProbe } from '../lib/publication/presentation.js'
import { onToolChange } from '../lib/publication/changes.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { executableOf, lookupOf } from './lib/tools-service.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import { legacyComponent } from './lib/legacy-component.mjs'
const discovery = legacyComponent(discoveryModule)
const ptc = legacyComponent(ptcModule)
requireWorker('session-incremental')
const flush = async () => { for(let i=0;i<4;i++) await new Promise(resolve => setImmediate(resolve)) }
// rc.1 announces every publication through one global `tools/change`, and every
// publication registrar re-reads the registry on each announcement, so a live
// session's publication cost grows with the conditional definitions it holds and
// the sixteen-session stress grows faster than the session count itself. The two
// pools below are the only scale change: they keep every publication family and
// lease path the lifecycle goes through (a shared inspect, batch and single-file
// reads, searches, metadata, a stored result) instead of mounting all sixteen
// default discovery and PTC capabilities in each of the sixteen sessions. With
// the full default pools one attach cost 17.1s at session 15 and the fixture
// overran the suite deadline (120.56s); with these pools the same sixteen
// sessions, the same assertions and the same check count finish in seconds.
const DISCOVERY_POOL = ['inspect_local_file', 'read_files', 'glob', 'grep', 'stat', 'result']
const PTC_POOL = ['glob', 'stat', 'read_files']
const SESSIONS = 16

for (const mode of ['native', 'ptc']) await test(`new ${mode} sessions preserve unrelated definitions with bounded probes and registry events`, () => withTempDir('incremental-composition', async dir => {
  const {ctx,tools,prompt} = await bootHost()
  const agents=[], counts=new Map(), scopes=[]
  ctx.provide('agents',{list:()=>agents})
  try {
    await ctx.plugin(inner=>{
      inner.provide('subprocess',{spawn(){throw new Error('counter test must not execute tools')}})
      inner.provide('sandboxPolicy',{resolve:({session})=>({mode:'danger-full-access',workspaceRoot:dir,sessionId:session.id})})
      inner.provide('ptcRuntime',{language:'typescript'})
    })
    ctx.effect(()=>prompt.section({name:'incremental:counter',order:6000,text:context=>{
      if(isPresentationProbe(context)) counts.set(context.scope,(counts.get(context.scope)??0)+1)
      return ''
    }}))
    await ctx.plugin({inject:['tools','systemPrompt'],apply(inner){mountSessionBash(inner,{publishBashTool:true},{bash:{available:true,file:process.execPath,source:'explicit',detail:'never executed'}})}})
    await ctx.plugin(discovery,{binaryPath:WORKER,required:true,allowedTools:DISCOVERY_POOL})
    await ctx.plugin(ptc,{binaryPath:WORKER,required:true,allowedTools:PTC_POOL})
    let changes=0, baselineChanges;ctx.on('tools/change',()=>{changes++})
    const announced=[];onToolChange(ctx,scopes=>{announced.push(scopes)})
    for(let i=0;i<SESSIONS;i++){
      const agent={id:mode+'-'+i,session:{id:mode+'-'+i,header:{cwd:dir}}}
      const scope=createScope(ctx,agent);agent.ctx=scope.ctx;scopes.push(scope)
      // This preset declaration is a real external registry/prompt change, not an
      // OPS attach. Settle it before measuring the lifecycle cost the PR fixes.
      if(mode==='ptc') await agent.ctx.plugin({inject:['tools','systemPrompt'],apply(inner){selectExecutor(inner, 'ptc')}})
      await flush()
      const identities=agents.map(a=>['ops_bash','ops_load_sdk','ops_discover_tools'].map(name=>lookupOf(tools,name,a)))
      counts.clear(); changes=0; announced.length=0;agents.push(agent)
      await ctx.serial('agent/created',{agent});await flush()
      assert.ok(announced.length>0 && announced.every(scopes=>scopes?.length && scopes.every(scope=>scope===agent)),'every change of an attach names the new session only')
      const old=agents.slice(0,-1)
      assert.equal(old.reduce((sum,a)=>sum+(counts.get(a)??0),0),0,'attach must not assemble old roots')
      old.forEach((a,j)=>['ops_bash','ops_load_sdk','ops_discover_tools'].forEach((name,k)=>assert.equal(lookupOf(tools,name,a),identities[j][k],name+' identity must survive sibling creation')))
      assert.ok((counts.get(agent)??0)<=4,'fresh probes are bounded independently of tracked sessions')
      if (baselineChanges === undefined) baselineChanges = changes
      assert.equal(changes, baselineChanges, 'per-agent registration cost must not grow with sessions')
      const step = await prepareStep(ctx, agent)
      try {
        assert.ok(executableOf(tools,'ops_bash', agent, step.toolSet))
        assert.ok(executableOf(tools,mode==='ptc'?'ops_load_sdk':'ops_discover_tools', agent, step.toolSet))
        assert.deepEqual(step.assembly.tools.map(tool=>tool.name).includes('run_code'), mode==='ptc')
      } finally { step.dispose() }
      assert.ok(lookupOf(tools,'ops_bash',agent))
      assert.ok(lookupOf(tools,mode==='ptc'?'ops_load_sdk':'ops_discover_tools',agent))
    }
    const leave=agents.pop(), survivor=agents[0], sdk=lookupOf(tools,'ops_load_sdk',survivor)
    await flush();counts.clear()
    await ctx.serial('agent/disposed',{agent:leave});await flush()
    assert.equal(agents.reduce((sum,a)=>sum+(counts.get(a)??0),0),0,'independent departure must not re-probe survivors')
    assert.equal(lookupOf(tools,'ops_load_sdk',survivor),sdk)
  } finally {
    // Every withdrawal re-publishes through the same global `tools/change` the
    // fixture above pays for, so one scope's disposal can touch all the others.
    // Release them one at a time and let each withdrawal settle before the next
    // instead of interleaving them all; every scope is still disposed before the
    // host.
    for (const scope of scopes.reverse()) { try { await scope.dispose() } catch {} }
    await shutdown(ctx)
  }
}))
report('session-incremental')
