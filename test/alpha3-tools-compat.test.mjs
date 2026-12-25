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
import { rootOf } from '../lib/adapter/dsh/root.js'
import {
  assertToolDialect,
  buildToolStepSnapshot,
  executionToolStep,
  isAlpha3Tools,
  isPtcScopeSync,
  registerConditional,
  toolConditionalDefinitions,
  toolDefinitions,
  toolExecutable,
  toolLookup,
  toolRestrictableNames,
} from '../lib/adapter/dsh/tools-compat.js'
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

await test('tools-compat distinguishes alpha.3 vs legacy APIs and checks PTC root cycle-safely', () => {
  const legacyDef = tool('alpha')
  const legacy = {
    definitions: (_s, set) => set ? set.list : [legacyDef],
    executable: (n, _s, set) => (set ? set.list : [legacyDef]).find(d => d.name === n),
    get: n => (n === 'alpha' ? legacyDef : undefined),
    view: () => ({ restrictableNames: new Set(['legacy_only']) }),
    register: (def, opts) => () => ({ def, opts }),
  }
  assert.equal(isAlpha3Tools(legacy), false)
  assert.equal(isPtcScopeSync(legacy, {}), undefined)
  assert.equal(toolLookup(legacy, 'alpha', {}), legacyDef)
  assert.equal(toolDefinitions(legacy, {}).length, 1)
  assert.equal(toolExecutable(legacy, 'alpha', {}), legacyDef)
  assert.deepEqual([...(toolRestrictableNames(legacy, {}) ?? [])], ['legacy_only'])
  assert.equal(buildToolStepSnapshot(legacy, {}), undefined)

  const ptcTools = alpha3MockTools({
    ptc: true,
    onQueryDuringInclude: reg => reg.getAll({ id: 'probe-scope' }),
  })
  const opsName = publicToolName('read_files')
  const opsDef = tool(opsName)
  const scope = { id: 'agent' }
  assert.equal(isAlpha3Tools(ptcTools), true)
  assert.equal('setHosts' in ptcTools, false, 'alpha.3 exposes no later setHosts identity API')
  const modernTools = alpha3MockTools({ modern: true })
  assert.equal(isAlpha3Tools(modernTools), true)
  assert.equal('setHosts' in modernTools, true, '0.3 exposes setHosts to distinguish registered identity')
  assert.equal(isPtcScopeSync(ptcTools, scope), true)
  assert.equal(isPtcScopeSync(alpha3MockTools({ ptc: false }), scope), false)
  assert.equal(ptcTools.get(opsName, scope), undefined, 'PTC get() intentionally omits ops_*')

  // whenSync relies on isPtcScopeSync without re-entering registered/getAll -> no inclusion cycle.
  let active = true
  const undo = registerConditional(ptcTools, opsDef, {
    whenSync: s => active && s === scope && isPtcScopeSync(ptcTools, s) === true,
  })
  assert.equal(toolLookup(ptcTools, opsName, scope), opsDef)
  assert.equal(toolDefinitions(ptcTools, scope).some(d => d.name === opsName), true)
  assert.equal(ptcTools.registered(opsName), opsDef, 'the unscoped legacy view remains enumerable')
  assert.equal(ptcTools.registered(opsName, { id: 'sibling' }), undefined, 'a sibling scope cannot see the conditional binding')

  const snap = buildToolStepSnapshot(ptcTools, scope)
  assert.ok(snap && snap.declares(ptcTools.runCodeDef))
  assert.equal(toolExecutable(ptcTools, opsName, scope, snap), opsDef)
  const staleStep = { agent: scope, declarations: [], declares: () => false }
  assert.equal(toolExecutable(ptcTools, opsName, scope, staleStep), undefined, 'declaredBy rejects stale step')
  assert.deepEqual(toolDefinitions(ptcTools, scope, staleStep), [])

  active = false
  assert.equal(toolLookup(ptcTools, opsName, scope), undefined)
  assert.equal(ptcTools.registered(opsName), opsDef, 'unscoped names remain enumerable while the binding is unselected')
  assert.equal(toolConditionalDefinitions(ptcTools, scope).includes(opsDef), false)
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

await test('0.3 public get/getAll-only tools surface is detected without registered/registrations', () => {
  const def = tool(publicToolName('stat'))
  const scope = { id: 'rc5-agent' }
  let exposed = true
  const tools = {
    get: (name, current) => (exposed && current === scope && name === def.name ? def : undefined),
    getAll: current => (exposed && (current === undefined || current === scope) ? [def] : []),
    register: () => () => {},
    include: () => () => {},
    setHosts: () => () => {},
    restrict: () => () => {},
    guard: () => () => {},
  }
  assert.equal(assertToolDialect(tools), tools)
  assert.equal(isAlpha3Tools(tools), true)
  assert.equal(toolLookup(tools, def.name, scope), def)
  assert.equal(toolDefinitions(tools, scope).some(item => item.name === def.name), true)
  assert.equal(toolExecutable(tools, def.name, scope), def)
  const step = { agent: scope, declarations: [def], declares: d => d === def }
  assert.equal(toolExecutable(tools, def.name, scope, step), def)
  exposed = false
  assert.equal(toolLookup(tools, def.name, scope), undefined)
  assert.equal(toolExecutable(tools, def.name, scope), undefined)
  assert.equal(isAlpha3Tools({ definitions: () => [], executable: () => undefined, register: () => () => {} }), false)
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

await test('assertToolDialect names both surfaces instead of failing as a TypeError', () => {
  // Both real dialects pass through unchanged.
  const legacy = { definitions: () => [], executable: () => undefined, register: () => () => {} }
  const alpha3 = alpha3MockTools({ ptc: false })
  assert.equal(assertToolDialect(legacy), legacy)
  assert.equal(assertToolDialect(alpha3), alpha3)
  // A surface naming neither dialect is the #1084 shape: the old registrar called
  // tools.definitions() here, sourceExists threw a TypeError, and finish() rethrew
  // it as AggregateError('Publication lifecycle cleanup failed'). It must now be
  // one named error that says which surfaces the build bridges.
  const unrecognizable = { register: () => () => {} }
  assert.throws(() => assertToolDialect(unrecognizable), /neither the alpha\.3 registry/)
  assert.throws(() => assertToolDialect(undefined), /neither the alpha\.3 registry/)
  let thrown
  try { assertToolDialect(unrecognizable) } catch (error) { thrown = error }
  assert.equal(thrown instanceof AggregateError, false, 'a dialect mismatch is never a lifecycle AggregateError')
})

report('alpha3-tools-compat')
