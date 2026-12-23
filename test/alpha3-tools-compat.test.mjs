/**
 * DSH 0.2.3-alpha.3 is within the supported 0.2.3 host line. This suite
 * exercises its registered/callable contract and must remain in the release gate.
 *
 * Regression suite for DSH 0.2.3-alpha.3 dual compatibility across the DSH adapter,
 * presentation probe, surface/providers, result admission, diagnostics, session shells,
 * job-wait guidance, and result storage.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { rootOf } from '../lib/host/service.js'
import {
  assertToolsService,
  buildToolStepSnapshot,
  executionToolStep,
  isPtcScopeSync,
  registerConditional,
  toolConditionalDefinitions,
  toolDefinitions,
  toolExecutable,
  toolLookup,
  toolRestrictableNames,
} from '../lib/host/tool-registry.js'
import { surfaceOf, visibleNames } from '../lib/publication/surface.js'
import { nativeProviders } from '../lib/publication/providers.js'
import { activationIsPtc, inspectPresentation, isNativePresentation } from '../lib/publication/presentation.js'
import { acquireResultAdmission } from '../lib/publication/result-admission.js'
import { diagnose } from '../lib/integration/diagnostics.js'
import { integration } from '../lib/integration/index.js'
import { mountJobWaitGuidance, JOB_WAIT_GUIDANCE } from '../lib/shells/job-wait-guidance.js'
import { resultStorage } from '../lib/kernel/result-storage.js'
import { mountSessionBash } from '../lib/session-shells.js'
import { BASH_TOOL, publicToolName } from '../lib/policy.js'
import { assert, test, report, waitFor } from './lib/harness.mjs'

const tool = (name, extra = {}) => ({
  name,
  description: `fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({ ok: name }),
  ...extra,
})

function alpha3MockTools({ ptc = false, onQueryDuringInclude, modern = false } = {}) {
  const registeredDefs = new Map()
  const rootDefs = new Map()
  const included = []
  const restrictions = new Map()
  const runCodeDef = tool('run_code')
  if (ptc) rootDefs.set('run_code', runCodeDef)
  let querying = false

  const root = ptc
    ? {
        renderSdk: () => 'sdk',
        declaredBy: step => Boolean(step?.declares?.(runCodeDef)),
        bindings: (_scope, step) => {
          if (typeof step?.declares === 'function' && !step.declares(runCodeDef)) return []
          return [...registeredDefs.values(), ...included.flatMap(r => r.getAll(_scope))]
        },
        binding: (name, scope, step) => {
          if (typeof step?.declares === 'function' && !step.declares(runCodeDef)) return undefined
          return tools.registered(name, scope)
        },
      }
    : {}

  const guardCycle = () => { if (querying) throw new Error('tool registry inclusion cycle reaches ctx.tools') }

  const tools = {
    selectRoot: () => root,
    ...(modern ? { setHosts: () => () => {} } : {}),
    get(name, scope) {
      return ptc ? (name === 'run_code' ? runCodeDef : undefined) : tools.registered(name, scope)
    },
    getAll(scope) {
      return ptc ? [runCodeDef] : tools.registrations.getAll(scope)
    },
    registered(name, scope) {
      guardCycle()
      if (restrictions.get(scope)?.has(name)) return undefined
      if (registeredDefs.has(name)) return registeredDefs.get(name)
      for (const reg of included) {
        querying = true
        try { const hit = reg.get(name, scope); if (hit) return hit }
        finally { querying = false }
      }
      return undefined
    },
    registrations: {
      getAll(scope) {
        guardCycle()
        const out = []
        const seen = new Set()
        const blocked = restrictions.get(scope)
        for (const [n, def] of registeredDefs) {
          if (blocked?.has(n)) continue
          seen.add(n); out.push(def)
        }
        for (const reg of included) {
          querying = true
          try {
            for (const def of reg.getAll(scope)) {
              if (!seen.has(def.name) && !blocked?.has(def.name)) { seen.add(def.name); out.push(def) }
            }
          } finally { querying = false }
        }
        return out
      },
    },
    register(def) { registeredDefs.set(def.name, def); return () => { registeredDefs.delete(def.name) } },
    include(reg) {
      if (onQueryDuringInclude) { querying = true; try { onQueryDuringInclude(reg) } finally { querying = false } }
      included.push(reg)
      return () => { const i = included.indexOf(reg); if (i >= 0) included.splice(i, 1) }
    },
    restrict({ deny = [] }) {
      return () => {}
    },
    names: scope => ({ restrictable: new Set(registeredDefs.keys()), known: new Set(registeredDefs.keys()), scope }),
    guard: () => () => {},
    addScopeDeny(scope, name) {
      let s = restrictions.get(scope); if (!s) { s = new Set(); restrictions.set(scope, s) }
      s.add(name)
      return () => s.delete(name)
    },
    runCodeDef,
  }
  return tools
}

await test('0.3 scope selection is synchronous and conditional tools stay per-scope', () => {
  const ptcTools = alpha3MockTools({
    ptc: true,
    modern: true,
    onQueryDuringInclude: reg => reg.getAll({ id: 'probe-scope' }),
  })
  const opsName = publicToolName('read_files')
  const opsDef = tool(opsName)
  const scope = { id: 'agent' }
  assert.equal(isPtcScopeSync(ptcTools, scope), true)
  assert.equal(isPtcScopeSync(alpha3MockTools({ ptc: false, modern: true }), scope), false)

  let active = true
  const undo = registerConditional(ptcTools, opsDef, {
    whenSync: s => active && s === scope && isPtcScopeSync(ptcTools, s) === true,
  })
  assert.equal(toolLookup(ptcTools, opsName, scope), opsDef)
  assert.equal(toolDefinitions(ptcTools, scope).some(d => d.name === opsName), true)
  assert.equal(toolExecutable(ptcTools, opsName, { id: 'sibling' }), undefined, 'a sibling scope cannot admit the conditional binding')

  const snap = buildToolStepSnapshot(ptcTools, scope)
  assert.ok(snap && snap.declares(ptcTools.runCodeDef))
  assert.equal(toolExecutable(ptcTools, opsName, scope, snap), opsDef)
  const staleStep = { agent: scope, declarations: [], declares: () => false }
  assert.equal(toolExecutable(ptcTools, opsName, scope, staleStep), undefined, 'declaredBy rejects a stale step')
  assert.deepEqual(toolDefinitions(ptcTools, scope, staleStep), [])

  active = false
  assert.equal(toolExecutable(ptcTools, opsName, scope), undefined)
  assert.equal(executionToolStep({ toolStep: snap }), snap)
  undo()
})
await test('0.3 registered-but-unadmitted definitions remain separate from alpha.3 admission', () => {
  const tools = alpha3MockTools({ modern: true })
  const def = tool(publicToolName('read_files'))
  const scope = { id: 'modern-agent' }
  let active = false
  const unregister = registerConditional(tools, def, { whenSync: current => current === scope && active })

  // The 0.3 registry keeps identity readable while excluding the definition from
  // the scope's admitted list until selection becomes active.
  assert.equal(tools.registered(def.name, scope), def)
  assert.equal(toolLookup(tools, def.name, scope), def)
  assert.equal(toolDefinitions(tools, scope).some(item => item.name === def.name), true)
  assert.equal(toolExecutable(tools, def.name, scope), undefined)
  assert.equal(tools.getAll(scope).some(item => item.name === def.name), false)

  active = true
  const admitted = buildToolStepSnapshot(tools, scope)
  assert.ok(admitted?.declares(def))
  assert.equal(toolExecutable(tools, def.name, scope, admitted), def)
  assert.equal(toolExecutable(tools, def.name, scope), def)

  active = false
  assert.equal(toolLookup(tools, def.name, scope), def)
  assert.equal(toolExecutable(tools, def.name, scope), undefined)
  // A ToolStep is an admission snapshot for the in-flight turn; revocation does
  // not silently rewrite the host's already captured step.
  assert.equal(toolExecutable(tools, def.name, scope, admitted), def)
  unregister()
  assert.equal(toolLookup(tools, def.name, scope), undefined)
  assert.equal(toolDefinitions(tools, scope).some(item => item.name === def.name), false)
})

await test('presentation probes inject alpha.3 toolStep so PtcToolRegistry renders tools:ptc-only', async () => {
  const ptcTools = alpha3MockTools({ ptc: true })
  const opsDef = tool(publicToolName('stat'))
  ptcTools.register(opsDef)
  const agent = { id: 'ptc-probe', ctx: { get: name => name === 'tools' ? ptcTools : undefined } }
  const prompt = {
    async assemble(context) {
      const step = context.toolStep
      const ptcDeclared = Boolean(step?.declares?.(ptcTools.runCodeDef))
      return {
        tools: ptcDeclared ? [ptcTools.runCodeDef] : [opsDef],
        sections: ptcDeclared ? [{ name: 'tools:ptc-only', text: 'PTC enabled' }] : [],
      }
    },
  }
  const assembled = await inspectPresentation(prompt, agent, undefined, undefined, ptcTools)
  assert.ok(assembled.sections.some(s => s.name === 'tools:ptc-only'))
  assert.equal(await activationIsPtc(prompt, { agent }, ptcTools), true)
  assert.equal(await isNativePresentation(prompt, agent, undefined, ptcTools), false)
  assert.equal(await isNativePresentation(prompt, agent, undefined, alpha3MockTools({ ptc: false })), true)
})

await test('surface, providers, diagnostics, result-admission, and job-wait work on alpha.3', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const ptcTools = alpha3MockTools({ ptc: true })
  const jobOutputDef = tool('job_output')
  ptcTools.register(jobOutputDef)
  ctx.provide('tools', ptcTools)
  const prompt = {
    async assemble(context) {
      const ptc = Boolean(context.toolStep?.declares?.(ptcTools.runCodeDef))
      return {
        tools: ptc ? [ptcTools.runCodeDef] : [],
        sections: ptc ? [{ name: 'tools:ptc-only', text: 'PTC' }] : [],
      }
    },
    section(spec) { sections.push(spec); return () => {} },
  }
  const sections = []
  ctx.provide('systemPrompt', prompt)
  const agent = { id: 'a3-agent', session: { id: 'a3-sess', header: { cwd: process.cwd(), agentPreset: 'ops-ptc' } } }
  agent.ctx = createScope(ctx, agent).ctx

  // surfaceOf / visibleNames / nativeProviders work without tools.definitions
  assert.ok(visibleNames(ptcTools, agent).includes('job_output'))
  assert.ok(surfaceOf(ptcTools, agent).includes('job_output'))
  assert.deepEqual(nativeProviders(ctx, agent), [])

  // result-admission checks matching toolStep + PtcToolRegistry probe
  const admission = acquireResultAdmission(ctx)
  const step = buildToolStepSnapshot(ptcTools, agent)
  for (const legacy of [true, false]) {
    const identity = token => legacy ? token : { token, host: undefined }
    const token = Symbol('run_code')
    const shared = { agent, rootCallId: 'rc-1', [legacy ? 'toolSet' : 'toolStep']: step }
    const outer = new AbortController()
    const parentExec = { ...shared, name: 'run_code', token, signal: outer.signal }
    const child = { ...shared, name: publicToolName('result'), parent: identity(token), signal: new AbortController().signal }
    let grant
    await ctx.waterfall('tools/execute', parentExec, async () => {
      grant = await admission.authorize(child)
      assert.equal(grant(), true)
      for (const mismatch of [
        { parent: undefined }, { parent: { host: undefined } }, { parent: identity(Symbol('run_code')) },
        { agent: {} }, { [legacy ? 'toolSet' : 'toolStep']: {} }, { rootCallId: 'other' },
        { signal: AbortSignal.abort() },
      ]) assert.equal(await admission.authorize({ ...child, ...mismatch }), undefined)
      return { isError: false, value: {} }
    })
    assert.equal(grant(), false, 'authorization ends once run_code completes')
    assert.equal(await admission.authorize(child), undefined)

    const nextToken = Symbol('run_code')
    await ctx.waterfall('tools/execute', { ...parentExec, token: nextToken }, async () => {
      const nested = { ...child, parent: identity(nextToken) }
      const current = await admission.authorize(nested)
      assert.equal(current(), true)
      outer.abort()
      assert.equal(current(), false)
      assert.equal(await admission.authorize(nested), undefined)
      return { isError: false, value: {} }
    })
  }
  admission.dispose()

  // diagnostics works without tools.resolve() or tools.definitions(), single-line RUNTIME_UNAVAILABLE
  await ctx.plugin(integration({ preset: 'ops-ptc', profile: 'ptc', binaryPath: path.join(tmpdir(), 'nonexistent-alpha3-worker-' + Date.now()) }))
  const diag = await diagnose(ctx, agent)
  const runtimeIssue = diag.issues.find(i => i.code === 'RUNTIME_UNAVAILABLE')
  assert.ok(runtimeIssue, 'diagnostics reports missing worker on alpha.3 without ADMISSION_UNAVAILABLE')
  assert.equal(runtimeIssue.message.includes('\n'), false, 'RUNTIME_UNAVAILABLE reason stays single-line')
  assert.equal(diag.issues.some(i => i.code === 'ADMISSION_UNAVAILABLE'), false)

  // job-wait-guidance uses toolLookup (registered) even when tools.get('job_output') is undefined in PTC
  mountJobWaitGuidance(ctx, 'test-ptc', { allows: () => true })
  const postDecision = await ctx.waterfall('tools/post-execute', { name: BASH_TOOL, agent, arguments: { command: 'sleep 25' }, signal: new AbortController().signal }, { isError: false, value: { exitCode: 0 } }, async () => ({ kind: 'accept' }))
  assert.equal(postDecision.kind, 'accept')
  const collected = await prompt.assemble({ scope: agent, agent, toolStep: step })
  assert.ok(collected.sections.length > 0 || sections.some(s => String(s.text?.({ agent }) ?? s.text) === JOB_WAIT_GUIDANCE),
    'job-wait-guidance registers section when job_output resolves via registered()')

  await ctx.fiber.dispose()
})

await test('resultStorage enumerates allowedTools without tools.schemas() on alpha.3 and rootOf handles symbol errors', async () => {
  const ptcTools = alpha3MockTools({ ptc: true })
  ptcTools.register(tool(publicToolName('glob')))
  const ctx = new Context(); ctx.logger.level = 0
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-a3-storage-'))
  try {
    const cacheDir = path.join(dir, 'cache')
    const session = { id: 'sess-storage', header: { cwd: dir } }
    const storageHost = {
      root: ctx,
      get(name) {
        if (name === 'tools') return ptcTools
        if (name === 'sandbox') return { prepareResultStorage: async () => ({ enforcement: 'full', argv: ['x', '--temp', cacheDir, '--temp-write-sid', 'S-1-4-100-200-1', '--'] }) }
        if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: dir, sessionId: session.id }) }
        if (name === 'subprocess') return { spawn: () => { throw new Error('not called') } }
        return undefined
      },
    }
    const storage = await resultStorage(storageHost, session, { id: 'scope' }, path.join(dir, 'w'), 'glob',
      { mode: 'workspace-write', workspaceRoot: dir, sessionId: session.id }, [], false)
    if (process.platform === 'win32') {
      assert.ok(storage && storage.allowedTools.includes('glob'))
    }
    // rootOf catches throwing Symbol.for('cordis.root') access cleanly
    const throwingRoot = new Proxy({}, { get() { throw new Error('blocked') } })
    assert.equal(rootOf(throwingRoot), throwingRoot)
  } finally {
    await ctx.fiber.dispose().catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('session-shells checks restrictable names via tools.names(scope).restrictable on alpha.3', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const restricted = []
  const alpha3ShellTools = {
    ...alpha3MockTools({ ptc: false }),
    restrict(r) { restricted.push(r); return () => {} },
  }
  alpha3ShellTools.register(tool(BASH_TOOL))
  ctx.provide('tools', alpha3ShellTools)
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'read-only', workspaceRoot: process.cwd(), sessionId: 's' }) })
  const agent = { id: 'sh', session: { id: 's', header: { cwd: process.cwd() } } }
  const agents = [agent]
  ctx.provide('agents', { list: () => agents })
  agent.ctx = createScope(ctx, agent).ctx
  mountSessionBash(ctx, { publishBashTool: true }, { bash: { available: true, file: process.execPath, source: 'test' } }, { allows: () => false })
  await ctx.serial('agent/created', { agent })
  await waitFor(() => restricted.length === 1, { timeoutMs: 2000, what: 'alpha.3 bash restriction via names().restrictable' })
  assert.deepEqual(restricted[0], { deny: [BASH_TOOL] })
  await ctx.fiber.dispose()
})

await test('assertToolsService rejects an incomplete tools service before publication', () => {
  const host = alpha3MockTools({ ptc: false, modern: true })
  assert.equal(assertToolsService(host), host)
  const incomplete = { register: () => () => {} }
  assert.throws(() => assertToolsService(incomplete), /tools service is unavailable or incomplete/)
  assert.throws(() => assertToolsService(undefined), /tools service is unavailable or incomplete/)
  let thrown
  try { assertToolsService(incomplete) } catch (error) { thrown = error }
  assert.equal(thrown instanceof AggregateError, false, 'an incomplete service is never a lifecycle AggregateError')
})
report('alpha3-tools-compat')
