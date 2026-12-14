/** Measure each real provider surface separately; SDK membership is not a direct tool declaration. */
import fs from 'node:fs'
import path from 'node:path'
import { createScope } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import * as Ptc from '../lib/components/mode-ptc/index.js'
import * as Standard from '../lib/components/mode-standard/index.js'
import * as OpsPtc from '../lib/components/mode-ops-ptc/index.js'
import { bootHost, shutdown } from './lib/host.mjs'
import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import { assert, test, report, withTempDir, waitFor } from './lib/harness.mjs'
import { definitionsOf, lookupOf } from './lib/tools-service.mjs'
process.env.DSH_OPS_LEGACY_ROWS = '1'
requireWorker('mode-contract-audit')
const official = ['read', 'glob', 'grep', 'edit', 'read_image']
const definition = name => ({ name, description: `fixture ${name}`, parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => name })
const samples = []
// Every provider surface this plugin can publish is audited, including the
// typed-directory row: the mechanical lean-ptc -> ops-ptc migration had dropped
// ops-ptc from this matrix entirely, so the directory mode had no contract
// audit. A row that is missing from the matrix cannot regress visibly.
for (const [mode, component] of [['ptc-control', undefined], ['ptc', Ptc], ['ops-ptc', OpsPtc], ['standard', Standard]]) {
  await test(`${mode} provider request and nested SDK agree with its declared replacement policy`, () => withTempDir('mode-contract', async cwd => {
    fs.writeFileSync(path.join(cwd, 'note.txt'), 'fixture\n')
    const { ctx } = await bootHost()
    try {
      await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem); await ctx.plugin(NodePtc)
      ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: cwd }) })
      ctx.provide('agentPresets', { composedPreset: () => undefined })
      for (const name of official) ctx.tools.register(definition(name))
      const agents = []; ctx.provide('agents', { list: () => agents })
      const row = component && await ctx.plugin(component, { required: true, binaryPath: WORKER, bash: false, batchingGuidance: false })
      const agent = { id: `audit-${mode}`, session: { id: `audit-${mode}`, mode: 'danger-full-access',
        header: { cwd, agentPreset: mode }, append() {}, read() { return [] } } }
      agent.ctx = createScope(ctx, agent).ctx
      await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
        selectExecutor(inner, mode === 'standard' ? 'native' : 'ptc')
      } })
      agents.push(agent); await ctx.serial('agent/created', { agent })
      // Each row publishes a different anchor: native files, the typed loader, the
      // typed directory. Waiting for the wrong one would assert on a half-built surface.
      const anchor = mode === 'standard' ? 'ops_glob' : mode === 'ops-ptc' ? 'ops_discover_tool' : 'ops_load_sdk'
      if (component) await waitFor(() => lookupOf(ctx.tools, anchor, agent))
      const capture = async stage => {
        const step = await prepareStep(ctx, agent)
        try {
          const text = step.assembly.sections.map(section => section.text).join('\n\n')
          const sdk = step.assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
          const direct = step.assembly.tools.map(tool => tool.name)
          const admitted = definitionsOf(ctx.tools, agent, step.toolSet).map(tool => tool.name)
          samples.push({ mode, stage, promptBytes: Buffer.byteLength(text), sdkBytes: Buffer.byteLength(sdk),
            schemaBytes: Buffer.byteLength(JSON.stringify(step.assembly.tools)), direct, admitted })
          assert.doesNotMatch(text, /runtimeVersion|OPS batch-call guidance/u, 'unqueried version and disabled teaching add no text')
          if (mode === 'standard') {
            for (const name of ['read', 'glob', 'grep']) assert.equal(direct.includes(name), false)
            for (const name of ['ops_inspect_local_file', 'ops_glob', 'ops_grep', 'edit', 'read_image']) assert.ok(direct.includes(name), name)
          } else {
            assert.deepEqual(direct, ['run_code'])
            if (!component) {
              // The plain PTC control has no OPS row, so every official tool stays.
              for (const name of official) { assert.ok(admitted.includes(name), name); assert.ok(sdk.includes(`${name}:`), name) }
              assert.doesNotMatch(text, /ops_/u)
            } else if (mode === 'ops-ptc') {
              // The typed-directory contract: the first round is the two discovery
              // entries and nothing else. There is no typed loader and no resident
              // inspect; and because the consumer mounts no replacement controller
              // for typed discovery (src/consumer/mount.ts skips it), the official
              // trio deliberately stays visible rather than being replaced.
              for (const name of ['ops_discover_tool', 'ops_tool_info']) {
                assert.ok(admitted.includes(name), name + ' is admitted')
                assert.ok(sdk.includes(name + ':'), name + ' is declared')
              }
              assert.equal(admitted.includes('ops_load_sdk'), false, 'the directory row publishes no typed loader')
              assert.equal(sdk.includes('ops_load_sdk:'), false, 'no loader declaration either')
              assert.equal(admitted.includes('ops_inspect_local_file'), false, 'no resident surface in the directory first round')
              assert.equal(sdk.includes('ops_inspect_local_file:'), false)
              for (const name of official) assert.ok(admitted.includes(name), name + ' stays: typed discovery mounts no replacement')
              for (const name of ['edit', 'read_image']) assert.ok(admitted.includes(name), name + ' stays')
            } else {
              // hideOfficialTools defaults on: the replaced file tools leave the
              // admission set and the SDK; mutation and image tools stay.
              for (const name of ['read', 'glob', 'grep']) {
                assert.equal(admitted.includes(name), false, `${name} must be hidden`)
                assert.doesNotMatch(sdk, new RegExp('(?:^|\\n)\\s*' + name + ':', 'u'), `${name} must leave the SDK`)
              }
              for (const name of ['edit', 'read_image']) assert.ok(admitted.includes(name), `${name} stays`)
              assert.ok(sdk.includes('ops_inspect_local_file:'))
            }
          }
          return { direct, admitted, sdk }
        } finally { step.dispose() }
      }
      await capture('initial')
      if (component && mode !== 'standard') {
        const run = async code => {
          const result = await executeCall(ctx, { agent, name: 'run_code', arguments: { description: 'Verify SDK admission', code } })
          assert.equal(result.isError, false, JSON.stringify(result)); return result.value.result
        }
        if (mode === 'ops-ptc') {
          // One exact selection must mount only on the next model step: the current
          // run_code snapshot is frozen for the whole program.
          const selected = await run("const receipt = await tools.ops_discover_tool({query:'id:stat'}); return {receipt, early: typeof tools.ops_stat}")
          assert.equal(selected.receipt.status, 'completed', JSON.stringify(selected))
          assert.equal(selected.early, 'undefined', 'a selected tool mounts on the next model step')
          await ctx.serial('session/event', agent.session, { type: 'step/end' })
          const next = await capture('selected')
          assert.ok(next.admitted.includes('ops_stat'), 'the exact selection is admitted next step')
          assert.ok(next.sdk.includes('ops_stat:'), 'the exact selection is declared next step')
          const value = await run("return { stat: await tools.ops_stat({path:'note.txt'}), load: typeof tools.ops_load_sdk }")
          assert.equal(value.stat.status, 'completed', JSON.stringify(value))
          // The directory publishes no loader, so the loader binding never exists.
          assert.equal(value.load, 'undefined', 'the directory row publishes no loader binding')
        } else {
          const loaded = await run("return await tools.ops_load_sdk({tools:['glob','grep','read_files']});")
          assert.equal(loaded.status, 'completed')
          await ctx.serial('session/event', agent.session, { type: 'step/end' })
          const next = await capture('loaded')
          assert.ok(next.admitted.includes('ops_glob')); assert.ok(next.sdk.includes('ops_glob:'))
          assert.match(next.sdk, /paths \(default\): string\[\]/u)
          assert.match(next.sdk, /files_with_matches: \{path\}\[\]/u)
          const value = await run("const kind = typeof tools.glob; return {kind, ops: await tools.ops_glob({pattern:['*.txt'],outputMode:'paths'})};")
          assert.equal(value.kind, 'undefined', 'the replaced official glob binding is gone from the SDK')
          assert.equal(value.ops.status, 'completed')
          assert.ok(value.ops.data.items.some(file => file.endsWith('note.txt')))
          // The kept names stay present in the program bindings, not only in the
          // admission set: presence is compared per name across all three views.
          const kept = await run("return {edit: typeof tools.edit, image: typeof tools.read_image}")
          assert.equal(kept.edit, 'function', 'the official edit binding stays callable')
          assert.equal(kept.image, 'function', 'the official read_image binding stays callable')
        }
      }
      if (row) {
        await row.dispose()
        const step = await prepareStep(ctx, agent)
        try {
          const admitted = definitionsOf(ctx.tools, agent, step.toolSet).map(tool => tool.name)
          assert.equal(admitted.some(name => name.startsWith('ops_')), false)
          for (const name of official) assert.ok(admitted.includes(name))
        } finally { step.dispose() }
      }
    } finally { await shutdown(ctx) }
  }))
}
console.log(JSON.stringify({ modeContractBytes: samples }))
if (process.env.DSH_OPS_MODE_CONTRACT_REPORT) fs.writeFileSync(process.env.DSH_OPS_MODE_CONTRACT_REPORT, JSON.stringify(samples, null, 2) + '\n')
report('mode-contract-audit')
