/**
 * The shipped row answers `ops_status` on an ops-ptc session too (#753).
 *
 * `ops-ptc` is the compact JSON-directory preset, but the diagnosis it would
 * miss is not directory-specific: for a built-in mode session it reports the
 * visible tool names, worker resolution and missing host execution services,
 * all of which matter to a directory session exactly as they do to a typed one.
 * The mode loop used to skip this row silently while the comment above it
 * claimed every built-in mode answers, so the mount was indistinguishable from
 * a migration leftover. This suite pins the mount itself: restore the skip and
 * the assertions below go red.
 */
import { createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { apply } from '../lib/index.js'
import { publicToolName } from '../lib/policy.js'
import { bootHost, shutdown, scopedToolNames } from './lib/host.mjs'
import { executeCall, prepareStep } from './lib/executor.mjs'
import { assert, test, report, withTempDir } from './lib/harness.mjs'

let sequence = 0

/** Create a child scope under `parent`; the scope key carries the preset identity. */
async function scoped(parent, key, parentKey) {
  let result
  await parent.plugin({ inject: ['tools'], apply(inner) {
    result = createScope(inner, key, parentKey ? { parent: parentKey } : undefined).ctx
  } })
  return result
}

await test('the shipped row mounts ops_status for an ops-ptc session', () => withTempDir('index-diag-ops-ptc', async cwd => {
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  try {
    const presets = new Map(), agents = []
    ctx.provide('agents', { list: () => [...agents] })
    ctx.provide('agentPresets', { composedPreset: inner => presets.get(scopeParentOf(scopeOf(inner))) })
    // Only the ops-ptc row is enabled, so a status tool visible in this session
    // can only have been mounted by the ops-ptc branch of the built-in loop.
    await ctx.plugin({ name: 'index-diagnostics-fixture', apply: inner => apply(inner, { 'ops-ptc': { enabled: true } }) })
    const id = 'ops-ptc-diagnostics-' + ++sequence
    const preset = await scoped(ctx, { preset: id })
    presets.set(scopeOf(preset), 'ops-ptc')
    const agent = { id, session: { id, mode: 'danger-full-access', header: { cwd }, append() {}, read() { return [] } } }
    agent.ctx = await scoped(preset, agent, scopeOf(preset))
    agents.push(agent)
    await ctx.serial('agent/created', { agent })
    assert.ok(scopedToolNames(ctx, agent).includes(publicToolName('status')),
      'the ops-ptc session sees its own status tool')
    const step = await prepareStep(ctx, agent)
    try {
      const result = await executeCall(ctx, { agent, name: publicToolName('status'), arguments: {},
        callId: 'ops-ptc-status', toolSet: step.toolSet, signal: new AbortController().signal })
      assert.equal(result.isError, false, 'the status tool answers instead of refusing')
      assert.equal(result.value.preset, 'ops-ptc', 'the diagnosis reports the directory preset identity')
    } finally { step.dispose() }
  } finally { await shutdown(ctx) }
}))

report('index-mode-diagnostics')
