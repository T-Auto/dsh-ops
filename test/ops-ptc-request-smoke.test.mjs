/** Real-host smoke: packaged runtime resolves and an ops-ptc request exposes usable OPS file APIs. */
import fs from 'node:fs'
import path from 'node:path'
import { createScope } from '@deepseek-ai/dsh-scope'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { modeRow } from './lib/mode-row.mjs'
const OpsPtc = modeRow('ops-ptc')
import { bootHost, shutdown } from './lib/host.mjs'
import { selectExecutor, executeCall, prepareStep } from './lib/executor.mjs'
import { definitionsOf, lookupOf } from './lib/tools-service.mjs'
import { assert, test, report, PACKAGE_ROOT, waitFor, withTempDir } from './lib/harness.mjs'
import { resolveWorker } from '../lib/execution/runtime.js'
process.env.DSH_OPS_LEGACY_ROWS = '1'

const OPS_FILE_TOOLS = ['ops_read_files', 'ops_inspect_local_file', 'ops_grep', 'ops_glob', 'ops_edit_file',
  'ops_write_file', 'ops_stat', 'ops_remove', 'ops_discover_tool', 'ops_tool_info']

await test('packaged runtime receipt matches the package version', () => {
  if (!fs.existsSync(path.join(PACKAGE_ROOT, 'runtime'))) return
  const file = resolveWorker({}, { packageRoot: PACKAGE_ROOT, env: {} })
  assert.match(file.replaceAll('\\', '/'), /\/runtime\/win32-x64\/dsh-ops-worker\.exe$/u)
})

await test('an ops-ptc request advertises and executes the OPS file tools', () => withTempDir('ops-ptc-smoke', async cwd => {
  fs.writeFileSync(path.join(cwd, 'note.txt'), 'needle\nsecond line\n')
  const { ctx } = await bootHost()
  try {
    await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem); await ctx.plugin(NodePtc)
    ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: cwd }) })
    ctx.provide('agentPresets', { composedPreset: () => undefined })
    const agents = []; ctx.provide('agents', { list: () => agents })
    await ctx.plugin(OpsPtc, { required: true })
    const agent = { id: 'smoke-ops-ptc', session: { id: 'smoke-ops-ptc', mode: 'danger-full-access',
      header: { cwd, agentPreset: 'ops-ptc' }, append() {}, read() { return [] } } }
    agent.ctx = createScope(ctx, agent).ctx
    await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, 'ptc') } })
    agents.push(agent); await ctx.serial('agent/created', { agent })
    await waitFor(() => lookupOf(ctx.tools, 'ops_read_files', agent), { what: 'ops-ptc file publication' })
    const step = await prepareStep(ctx, agent)
    try {
      const admitted = definitionsOf(ctx.tools, agent, step.toolSet).map(tool => tool.name)
      const text = step.assembly.sections.map(section => section.text).join('\n\n')
      const sdk = step.assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      for (const name of OPS_FILE_TOOLS) {
        assert.ok(admitted.includes(name), name + ' is admitted by the real host')
        assert.ok(sdk.includes(name + ':'), name + ' is declared in the SDK section')
      }
      assert.match(text, /## OPS-PTC \| Work toward the requested outcome/u)
      assert.match(text, /r\.text is the compact grouped text view/u)
      assert.ok(step.assembly.tools.some(tool => tool.name === 'run_code'))
    } finally { step.dispose() }
    const result = await executeCall(ctx, { agent, name: 'run_code', arguments: { description: 'smoke OPS file APIs', code: [
      "const read = await tools.ops_read_files({ files: [{ path: 'note.txt' }], joined: true });",
      'const file = read.data.items[0];',
      "const grep = await tools.ops_grep({ pattern: 'needle', path: '.' });",
      "const inspected = await tools.ops_inspect_local_file({ path: 'note.txt' });",
      "const edited = await tools.ops_edit_file({ path: 'note.txt', expectedRevision: file.revision, edits: [{ oldText: 'needle', newText: 'patched' }] });",
      'return { readText: file.text, compact: read.text, grepText: grep.text, inspectedText: inspected.text, edited: edited.status, changed: edited.data.changed };',
    ].join(' ') } })
    assert.equal(result.isError, false, JSON.stringify(result))
    const value = result.value.result
    assert.equal(value.readText, 'needle\nsecond line')
    assert.match(value.compact, /note\.txt\n1 \| needle/)
    assert.match(value.grepText, /note\.txt\n1 \| needle/)
    assert.match(value.inspectedText, /note\.txt\n1 \| needle/)
    assert.equal(value.edited, 'completed')
    assert.equal(value.changed, 1)
    assert.equal(fs.readFileSync(path.join(cwd, 'note.txt'), 'utf8'), 'patched\nsecond line\n')
  } finally { await shutdown(ctx) }
}))
report('ops-ptc-request-smoke')
