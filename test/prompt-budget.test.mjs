/** Per-request UTF-8 bytes from the real pinned host, including wire schemas and SDK text. */
import { createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import * as FsTools from '@deepseek-ai/dsh-tool-fs'
import * as SearchTools from '@deepseek-ai/dsh-tool-fs-search'
import * as ops from '../lib/index.js'
import { BASH_TOOL } from '../lib/policy.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { selectExecutor, prepareStep } from './lib/executor.mjs'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { definitionsOf } from './lib/tools-service.mjs'

// Includes all host text/wire, not just the plugin delta. No tokenizer/cache claims.
// Pre-slice win32 baseline: minimal=10516, standard=19996, cordis=19996, ptc=29639.
// Windows is the largest default surface (OPS Bash); POSIX must fit the same bounds.
// #753 mounts the ops_status diagnosis on built-in modes. Measured on win32 with the
// mount on: minimal=8246, standard=12670, cordis=12670, ptc=19200; with the mount
// disabled: 8045, 12469, 12469, 19026. The 174-201 byte difference is that tool's
// own schema/guidance, so minimal and ptc carry the added allowance while standard
// and cordis keep their previous, still-unused headroom.
const budgets = { minimal: 8300, standard: 13700, cordis: 13700, ptc: 19300 }
// The budget above is an absolute ceiling measured against one host baseline. A
// newer host ships its own tools (the 0.3 default bundle adds e.g. `apply_patch`)
// and a taller baseline prompt, so the same OPS increment lands on a larger
// total. The gate keeps the original strength by asserting the *delta* against
// each dialect's own pre-mount baseline: the allowance per preset is the legacy
// budget minus the legacy baseline (measured before the OPS mount: 3570 for
// minimal/standard/cordis, 9732 for ptc). Raising the absolute ceiling would
// silently allow that much OPS growth, which this keeps fixed.
const allowances = {
  minimal: budgets.minimal - 3570,
  standard: budgets.standard - 3570,
  cordis: budgets.cordis - 3570,
  ptc: budgets.ptc - 9732,
}
await test('each default preset stays within its resident per-request byte budget', async () => {
  await withTempDir('prompt-budget', async root => {
    const { ctx } = await bootHost()
    const scopes = []
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem)
      await ctx.plugin(inner => inner.provide('sandboxPolicy', { resolve: ({ session }) => ({ mode: 'workspace-write', workspaceRoot: root, sessionId: session.id }) }))
      await ctx.plugin(NodePtc)
      const presets = new Map()
      ctx.provide('agentPresets', { composedPreset: scoped => presets.get(scopeParentOf(scopeOf(scoped))) })
      const agents = []
      const capture = async agent => {
        const prepared = await prepareStep(ctx, agent)
        try {
          const text = prepared.assembly.sections.filter(row => row.text).map(row => row.text).join('\n\n')
          const promptBytes = Buffer.byteLength(text), wireBytes = Buffer.byteLength(JSON.stringify(prepared.assembly.tools))
          return { promptBytes, wireBytes, totalBytes: promptBytes + wireBytes }
        } finally { prepared.dispose() }
      }
      for (const preset of Object.keys(budgets)) {
        const parent = createScope(ctx, { preset }); scopes.push(parent)
        presets.set(scopeOf(parent.ctx), preset)
        await parent.ctx.plugin(FsTools, {})
        await parent.ctx.plugin(SearchTools, { sampleOverCapGlobResults: false })
        const agent = { id: `budget-${preset}`, session: { id: `budget-${preset}`, mode: 'workspace-write', header: { cwd: root } } }
        await parent.ctx.plugin({ inject: ['tools'], apply(inner) {
          const scope = createScope(inner, agent, { parent: scopeOf(parent.ctx) }); scopes.push(scope); agent.ctx = scope.ctx
        } })
        await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, preset === 'ptc' ? 'ptc' : 'native') } })
        agents.push({ preset, agent, before: await capture(agent) })
      }
      // Pin a resolved shell without running it: same public schema/guidance as Windows defaults,
      // independent of whether this machine has installed the optional Bash payload.
      const shell = { bashPath: process.execPath }
      await ctx.plugin(ops, { minimal: shell, standard: shell, cordis: shell, ptc: shell })
      for (const { agent } of agents) await ctx.serial('agent/created', { agent, source: 'startup' })
      for (const { preset, agent, before } of agents) {
        const after = await capture(agent)
        const admitted = await prepareStep(ctx, agent)
        try {
          const names = definitionsOf(ctx.get('tools'), agent, admitted.toolSet).map(tool => tool.name)
          assert.equal(names.includes('ops_result'), false, `${preset}: result must not be resident`)
          assert.equal(names.includes('ops_read_files'), false, `${preset}: read_files must not be resident`)
          if (preset === 'ptc') {
            assert.deepEqual(admitted.assembly.tools.map(tool => tool.name), ['run_code'])
            assert.ok(names.includes('ops_load_sdk'))
            assert.ok(names.includes('ops_inspect_local_file'))
          } else {
            assert.ok(names.includes('ops_discover_tools'))
            for (const tool of ['ops_inspect_local_file', 'ops_glob', 'ops_grep']) assert.equal(names.includes(tool), preset !== 'minimal')
          }
          assert.equal(names.includes(BASH_TOOL), process.platform === 'win32')
          if (names.includes(BASH_TOOL)) {
            // PTC exposes only run_code on the wire. Its tool descriptions live in the SDK.
            const { tools, sections } = admitted.assembly
            const bash = tools.find(tool => tool.name === BASH_TOOL)
            const sdk = sections.find(section => section.name === 'tools:sdk')?.text
            const prefix = `Use ${BASH_TOOL} `
            if (preset === 'ptc') assert.ok(sdk?.includes(prefix), 'name the callable Bash tool in the SDK')
            else assert.ok(bash?.description.startsWith(prefix), `${preset}: name the callable Bash tool`)
            const script = preset === 'ptc' ? sdk : bash.parameters.properties.script_path.description
            assert.doesNotMatch(script, /Use host pwsh for PowerShell scripts/i)
          }
        } finally { admitted.dispose() }
        console.log(JSON.stringify({ requestBytes: { preset, platform: process.platform, before, after, netBytes: after.totalBytes - before.totalBytes } }))
        // Same bound as the absolute budget, expressed against this host's own
        // pre-mount baseline so a larger host bundle cannot buy OPS extra bytes.
        const delta = after.totalBytes - before.totalBytes
        assert.ok(delta <= allowances[preset], `${preset}: OPS delta ${delta} > ${allowances[preset]} bytes (total ${after.totalBytes} on a ${before.totalBytes}-byte host baseline)`)
      }
    } finally {
      for (const scope of scopes.reverse()) await scope.dispose()
      await shutdown(ctx)
    }
  })
})
report('prompt-budget')
