import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
/** Shipped eight-row bundle + representative standard-preset fs/search plugins, real DSH registry/prompt/services. */
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import * as FsTools from '@deepseek-ai/dsh-tool-fs'
import * as SearchTools from '@deepseek-ai/dsh-tool-fs-search'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { evaluate, isJsExpr } from '@deepseek-ai/cordis-plugin-loader'
import { bootHost, shutdown } from './lib/host.mjs'
import { assert, test, report, waitFor, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import { resolveWorker } from '../lib/execution/runtime.js'
import { schemaNamesOf } from './lib/tools-service.mjs'
import { modeSectionName, publicToolName } from '../lib/policy.js'

const { parse } = YAML
resolveWorker({})
// The shipped data-only bundle uses the public serialized Loader expression for platform defaults.
const rows = parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8'))[0].insert
const enabled = row => !(isJsExpr(row.disabled) ? evaluate({ process }, row.disabled.__jsExpr) : row.disabled)
assert.deepEqual(rows.map(row => [row.id, row.name]), [['dsh-ops', 'dsh-ops']])

/** Mount the shipped enabled rows, each under its own component name. */
async function mountBundle(ctx) {
  // One row, named like the package: the package root is the whole plugin.
  for (const row of rows.filter(enabled)) await ctx.plugin(await import('../lib/index.js'), row.config)
}

/**
 * One real agent scope: fs/search official rows in the preset composition scope,
 * a presentation, and a preset-identity stub. Official tools live in the preset
 * parent scope exactly as the host composes a built-in preset; the agent scope
 * inherits them, and an agent-scope restriction can only hide inherited names.
 */
async function mintAgent(ctx, presets, { id, mode, root, preset, presentation }) {
  const presetScope = createScope(ctx, { preset: `${id}-preset` }).ctx
  presets.set(scopeOf(presetScope), preset)
  // These are the real standard-preset tool-fs and tool-fs-search rows, not fake
  // official schema fixtures. No unrelated full-preset services.
  await presetScope.plugin(FsTools, {})
  await presetScope.plugin(SearchTools, { sampleOverCapGlobResults: false })
  const agent = { id, session: { id, mode, header: { cwd: root } } }
  // Create the agent scope from a tools-injected context: the scoped context
  // inherits that dependency API, so per-agent restrictions are callable.
  await presetScope.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent, { parent: scopeOf(presetScope) }).ctx } })
  await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, presentation) } })
  await ctx.serial('agent/created', { agent, source: 'startup' })
  return agent
}

for (const mode of ['read-only', 'workspace-write', 'danger-full-access']) {
  await test(`default bundle publishes the matching preset surface with standard fs/search under ${mode}`, async () => {
    await withTempDir('bundle-startup', async root => {
      const { ctx } = await bootHost({ withWorkingDirectory: true })
      try {
        await ctx.plugin(Subprocess)
        await ctx.plugin(Sandbox, {})
        await ctx.plugin(FileSystem, {})
        await ctx.plugin(inner => inner.provide('sandboxPolicy', { resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: root, sessionId: session.id }) }))
        await ctx.plugin(NodePtc, {})
        const presets = new Map()
        // The real host exposes a preset registry; this stub answers for this
        // fixture's scopes only, exactly as `composedPreset(agent.ctx)` does.
        ctx.provide('agentPresets', { composedPreset: scoped => presets.get(scopeParentOf(scopeOf(scoped))) })
        await mountBundle(ctx)
        const names = agent => schemaNamesOf(ctx.get('tools'), agent)
        const admitted = async agent => { const step = await prepareStep(ctx, agent); try { return step.assembly.tools.map(tool => tool.name) } finally { step.dispose() } }
        // Model-facing guidance uses the same captured admission as its wire tools.
        const assembled = async agent => {
          const step = await prepareStep(ctx, agent)
          try { return step.assembly } finally { step.dispose() }
        }

        // A Standard-preset agent receives the resident native file tools, their
        // discovery entry, and no replaced official file tools.
        const standard = await mintAgent(ctx, presets, { id: `${mode}-standard`, mode, root, preset: 'standard', presentation: 'native' })
        await waitFor(() => names(standard).includes('ops_inspect_local_file') && names(standard).includes('ops_discover_tools'), { what: `${mode} standard publication` })
        for (const resident of ['ops_inspect_local_file', 'ops_glob', 'ops_grep']) assert.ok(names(standard).includes(resident), `${resident}: ${names(standard).join(', ')}`)
        const standardNames = await admitted(standard)
        assert.ok(['read', 'glob', 'grep'].every(name => !standardNames.includes(name)), 'admitted replacements exclude official schemas')
        for (const name of ['ops_inspect_local_file', 'ops_glob', 'ops_grep']) assert.ok(standardNames.includes(name))
        const absent = await executeCall(ctx, { agent: standard, name: 'read', arguments: { path: path.join(root, 'absent') } })
        assert.equal(absent.isError, true); assert.equal(absent.error.info.code, 'UNKNOWN_TOOL')
        assert.ok(names(standard).includes('write'), 'defaults must not mask standard-preset mutation tools')
        assert.equal(names(standard).includes('ops_bash'), process.platform === 'win32', 'POSIX keeps the host bash; Windows replaces pwsh')
        const standardPrompt = await assembled(standard)
        assert.ok(standardPrompt.sections.some(section => section.name === modeSectionName('mode-standard') && String(section.text).includes('ops_inspect_local_file')), 'standard routing section names the resident surface')
        assert.equal(standardNames.includes('ops_read_files'), false)
        assert.equal(standardNames.includes('ops_result'), false)
        const selected = await executeCall(ctx, { name: 'ops_discover_tools', arguments: { query: 'select:ops_read_files' }, agent: standard })
        assert.deepEqual(selected.value.activated, ['ops_read_files'])
        await ctx.serial('session/event', standard.session, { type: 'step/end' })
        const result = await executeCall(ctx, { name: 'ops_read_files', arguments: { files: [{ path: path.join(root, 'absent') }] }, agent: standard })
        assert.equal(result.value.data.items[0].error.code, 'NOT_FOUND', JSON.stringify(result))
        const pager = await executeCall(ctx, { name: 'ops_discover_tools', arguments: { query: 'select:ops_result' }, agent: standard })
        assert.deepEqual(pager.value.activated, ['ops_result'])
        assert.equal((await admitted(standard)).includes('ops_result'), false, 'selection cannot expand the current model step')
        await ctx.serial('session/event', standard.session, { type: 'step/end' })
        assert.equal((await admitted(standard)).includes('ops_result'), true, 'owned pager becomes callable on the next step, including read-only mode')
        console.log(`    startup ${mode}/standard: ${standardPrompt.tools.length} wire tools; resident OPS replaces read/glob/grep`)

        // A Cordis-preset agent is served by its own row, with its own section.
        const cordis = await mintAgent(ctx, presets, { id: `${mode}-cordis`, mode, root, preset: 'cordis', presentation: 'native' })
        await waitFor(() => names(cordis).includes('ops_inspect_local_file'), { what: `${mode} cordis publication` })
        assert.equal((await admitted(cordis)).includes('read'), false)
        const cordisPrompt = await assembled(cordis)
        assert.ok(cordisPrompt.sections.some(section => section.name === modeSectionName('mode-cordis') && String(section.text).length > 0), 'cordis routing section')

        // The Minimal preset keeps its official tools and receives only the
        // discovery entry. It publishes no routing section.
        const minimal = await mintAgent(ctx, presets, { id: `${mode}-minimal`, mode, root, preset: 'minimal', presentation: 'native' })
        await waitFor(() => names(minimal).includes('ops_discover_tools'), { what: `${mode} minimal discovery entry` })
        for (const resident of ['ops_inspect_local_file', 'ops_read_files', 'ops_glob', 'ops_grep']) assert.equal((await admitted(minimal)).includes(resident), false, `${mode}: minimal publishes no ${resident}`)
        for (const official of ['read', 'glob', 'grep']) assert.ok(names(minimal).includes(official), `${mode}: minimal keeps ${official}`)
        const minimalPrompt = await assembled(minimal)
        assert.equal(minimalPrompt.sections.some(section => section.name.startsWith('dsh-ops:repository-tooling:mode-') && String(section.text).trim() !== ''), false, 'minimal publishes no routing text')

        // A PTC-preset agent publishes the scoped SDK surface and no native
        // routing text; official file tools stay visible (the PTC row replaces none).
        const ptc = await mintAgent(ctx, presets, { id: `${mode}-ptc`, mode, root, preset: 'ptc', presentation: 'ptc' })
        await waitFor(() => names(ptc).includes('ops_load_sdk'), { what: `${mode} PTC publication` })
        // The legacy PTC row leaves the official file tools registered (its step
        // excludes them behind the program entry). The registry's PTC root builds
        // its SDK from every registration in the scope, so keeping the official
        // names registered would also expose them as program bindings; the row
        // keeps them out with a scope restriction instead. Both dialects state
        // the same policy — the PTC row replaces no official file tool and
        // publishes no native stand-in — through their own host contract.
        if (typeof ctx.get('tools').resolve === 'function') {
          assert.equal(names(ptc).includes('read'), true, 'the PTC row replaces no official file tool')
        } else {
          assert.equal(names(ptc).includes('read'), false, 'official file tools stay out of the PTC program surface')
          assert.equal(names(ptc).includes('ops_inspect_local_file'), true, 'the PTC row publishes its reader as a program binding')
          // The registered view lists the reader; the step admission is what the
          // model may call as a native entry. Asserting the second half keeps the
          // contract falsifiable: a reader wrongly admitted as a native entry
          // fails here even though its registration is correct.
          assert.equal((await admitted(ptc)).includes('ops_inspect_local_file'), false, 'a PTC binding is not a native entry')
          assert.ok((await names(minimal)).includes('read'), 'the official tool stays registered for native rows')
        }
        const ptcPrompt = await assembled(ptc)
        assert.deepEqual(ptcPrompt.tools.map(tool => tool.name), ['run_code'])
        assert.ok(ptcPrompt.sections.some(section => section.name === modeSectionName('mode-ptc') && String(section.text).length > 0), 'PTC routing section')
        assert.equal((await admitted(ptc)).includes('ops_discover_tools'), false)
      } finally { await shutdown(ctx) }
    })
  })
}
await test('a missing optional Bash leaves the native file surface available', async () => {
  await withTempDir('bundle-no-bash', async root => {
    const { ctx } = await bootHost()
    try {
      await ctx.plugin(Subprocess)
      await ctx.plugin(Sandbox, {})
      await ctx.plugin(inner => inner.provide('sandboxPolicy', { resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: root, sessionId: session.id }) }))
      const presets = new Map()
      ctx.provide('agentPresets', { composedPreset: scoped => presets.get(scopeParentOf(scopeOf(scoped))) })
      for (const row of rows.filter(enabled)) {
        await ctx.plugin(await import('../lib/index.js'), {
          ...row.config, standard: { ...row.config.standard, bashPath: path.join(root, 'absent-bash.exe') },
        })
      }
      const presetScope = createScope(ctx, { preset: 'no-bash-preset' }).ctx
      presets.set(scopeOf(presetScope), 'standard')
      const agent = { id: 'no-bash', session: { id: 'no-bash', mode: 'workspace-write', header: { cwd: root } } }
      await presetScope.plugin({ inject: ['tools'], apply(inner) { agent.ctx = createScope(inner, agent, { parent: scopeOf(presetScope) }).ctx } })
      await ctx.serial('agent/created', { agent, source: 'startup' })
      const names = () => schemaNamesOf(ctx.get('tools'), agent)
      await waitFor(() => names().includes('ops_inspect_local_file'), { what: 'native file publication without optional Bash' })
      assert.equal(names().includes('ops_bash'), false)
      await executeCall(ctx, { name: 'ops_discover_tools', arguments: { query: 'select:ops_read_files' }, agent })
      await ctx.serial('session/event', agent.session, { type: 'step/end' })
      const result = await executeCall(ctx, { name: 'ops_read_files', arguments: { files: [{ path: path.join(root, 'absent') }] }, agent })
      assert.equal(result.value.data.items[0].status, 'error', JSON.stringify(result))
      assert.equal(result.value.data.items[0].error.code, 'NOT_FOUND')
    } finally { await shutdown(ctx) }
  })
})
await test('the shipped row hands the ops-ptc instructionFileCandidates to the registered preset', async () => {
  await withTempDir('bundle-instruction-candidates', async () => {
    const { ctx } = await bootHost()
    try {
      const definitions = []
      ctx.provide('agentPresets', {
        config: { default: 'standard' },
        defaultId: 'standard',
        async register(definition) { definitions.push(definition); return async () => {} },
      })
      // The shipped row's own slice, with the one key this case is about: the
      // preset declaration is registered from src/index.ts, so a key that never
      // reaches it here is a key the operator cannot use at all.
      const row = rows.filter(enabled)[0].config
      await ctx.plugin(await import('../lib/index.js'), {
        ...row,
        'ops-ptc': { ...row['ops-ptc'], instructionFileCandidates: ['AGENTS.md', 'DSH.md'] },
      })
      await waitFor(() => definitions.length === 1, { what: 'the ops-ptc preset registration' })
      const instructions = definitions[0].plugins.find(plugin => plugin.id === 'agent-instructions')
      assert.deepEqual(instructions.config.instructionFileCandidates, ['AGENTS.md', 'DSH.md'])
      assert.equal(instructions.config.maxBytes, 65536)
    } finally { await shutdown(ctx) }
  })
})


await test('the shipped row hands ops-ptc personaSuffix and compaction overrides to the registered preset', async () => {
  await withTempDir('bundle-ops-ptc-overrides', async () => {
    const { ctx } = await bootHost()
    try {
      const definitions = []
      ctx.provide('agentPresets', {
        config: { default: 'standard' },
        defaultId: 'standard',
        async register(definition) { definitions.push(definition); return async () => {} },
      })
      const row = rows.filter(enabled)[0].config
      await ctx.plugin(await import('../lib/index.js'), {
        ...row,
        'ops-ptc': {
          ...row['ops-ptc'],
          personaSuffix: '1. Batch reads.\n2. Prefer OPS.',
          compactionThresholdRatio: 0.25,
          compactionRetries: 1,
        },
      })
      await waitFor(() => definitions.length === 1, { what: 'the ops-ptc preset registration' })
      const persona = definitions[0].plugins.find(plugin => plugin.id === 'persona')
      assert.equal(persona.config.prefix, 'You are a coding agent powered by the {{model}} model.')
      assert.equal(persona.config.suffix, '1. Batch reads.\n2. Prefer OPS.')
      const compaction = definitions[0].plugins.find(plugin => plugin.id === 'compaction')
      assert.ok(compaction !== undefined && compaction.group === true, 'compaction group stays mounted')
      const basic = compaction.config.find(child => child.id === 'compaction-basic')
      assert.deepEqual(basic.config, { thresholdRatio: 0.25, compactionRetries: 1 })
    } finally { await shutdown(ctx) }
  })
})
report('bundle-startup')
