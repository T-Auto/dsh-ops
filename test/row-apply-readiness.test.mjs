import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import { createScope } from '@deepseek-ai/dsh-scope'
import { bootHost, scopedToolNames, shutdown } from './lib/host.mjs'
import { prepareStep } from './lib/executor.mjs'
import { WORKER, requireWorker } from './lib/boundary.mjs'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { mountConsumer } from '../lib/assembly/mount.js'
import { applyResolvedMode } from '../lib/presets/builtin.js'
import { resolveModeConfig } from '../lib/presets/config.js'

requireWorker('row-apply-readiness')

function foreignTool(name) {
  return { name, description: 'foreign fixture', parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({}) }
}

async function existingAgent(ctx, root, id) {
  const result = { id, session: { id, mode: 'danger-full-access', header: { cwd: root } } }
  let scope
  await ctx.plugin({ inject: ['tools'], apply(inner) { scope = createScope(inner, result) } })
  result.ctx = scope.ctx
  await ctx.serial('agent/created', { agent: result, source: 'startup' })
  return result
}

await test('a row applied to an existing Agent waits for replacement restrictions before resolving', () => withTempDir('row-apply-replacements', async root => {
  const { ctx } = await bootHost()
  try {
    ctx.tools.register(foreignTool('read'))
    ctx.tools.register(foreignTool('ops_inspect_local_file'))
    const current = await existingAgent(ctx, root, 'replacement-readiness')
    ctx.provide('agents', { list: () => [current] })
    assert.ok(scopedToolNames(ctx, current).includes('read'))
    const row = await ctx.plugin({ name: 'fixture-replacement-readiness', apply(inner) {
      return mountConsumer(inner, {
        id: 'replacement-readiness', gate: { allows: () => true }, core: {}, files: false, shell: false,
        presentation: 'native', residentTools: false, discovery: false, native: { enabled: false, allowedTools: [], alwaysLoaded: [] },
        ptc: {}, directory: false, replaceOfficial: true,
        replacementTargets: new Map([['read', 'ops_inspect_local_file']]), section: null,
        external: { allowed: [], alwaysLoaded: [], disabled: [] },
      })
    } })
    try {
      assert.equal(scopedToolNames(ctx, current).includes('read'), false,
        'the row apply must not resolve while the official tool is still visible')
      assert.equal(ctx.get('tools').get('read', current), undefined)
    } finally { await row.dispose() }
  } finally { await shutdown(ctx) }
}))

await test('a standard row applied to an existing Agent publishes its native surface before the first step', () => withTempDir('row-apply-native', async root => {
  const { ctx } = await bootHost()
  try {
    await ctx.plugin(Subprocess)
    await ctx.plugin(Sandbox, {})
    ctx.provide('sandboxPolicy', { resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: root, sessionId: session.id }) })
    for (const name of ['read', 'glob', 'grep', 'write', 'edit']) ctx.tools.register(foreignTool(name))
    const current = await existingAgent(ctx, root, 'native-row-readiness')
    ctx.provide('agents', { list: () => [current] })
    const row = await ctx.plugin({ name: 'fixture-native-row-readiness', apply(inner) {
      return applyResolvedMode(inner, resolveModeConfig({ binaryPath: WORKER, required: true, hideOfficialTools: true }, 'standard'), 'standard')
    } })
    try {
      const step = await prepareStep(ctx, current)
      try {
        const names = step.assembly.tools.map(tool => tool.name)
        assert.equal(names.includes('read'), false, `read stays hidden: ${names.join(', ')}`)
        assert.ok(names.includes('ops_inspect_local_file'), `native publication is visible: ${names.join(', ')}`)
      } finally { step.dispose() }
    } finally { await row.dispose() }
  } finally { await shutdown(ctx) }
}))

report('row-apply-readiness')
