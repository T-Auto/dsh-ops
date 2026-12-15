/**
 * The ops-ptc preset through the production single-row assembly.
 *
 * ops-ptc is the typed-directory mode: the shipped `apply()` in src/index.ts
 * composes it through applyResolvedMode, so its first provider round publishes
 * only `ops_discover_tool` and `ops_tool_info`; a selection mounts the exact
 * tool on the next model step, and this mode has no typed SDK loader at all.
 * The legacy component rows (DSH_OPS_LEGACY_ROWS) are exercised by other
 * suites; this file deliberately boots the merged single row, which is what a
 * profile actually loads. Before this file existed, the mechanical
 * lean-ptc -> ops-ptc migration had moved every ops-ptc coverage point to the
 * ptc row, so no test measured the directory mode's production assembly.
 *
 * The batching lesson assertions are end-to-end and depend on the *shipped*
 * default (ops-ptc on, ptc off) rather than on a fixture that injects it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, waitFor, withTempDir, TEST_HOME } from './lib/harness.mjs'
import { apply } from '../lib/index.js'
import { WizardActions } from '../lib/settings/wizard-actions.js'
import { requireWorker } from './lib/boundary.mjs'
import { bootLoop } from './lib/agent-loop.mjs'
import { entryRow } from './lib/ptc-entry.mjs'
import { prepareStep, selectExecutor } from './lib/executor.mjs'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { lookupOf } from './lib/tools-service.mjs'

requireWorker('ops-ptc-mode')

/** The wire names one provider request declares. */
const wireNames = request => request.tools.map(tool => tool.name)
/** The whole request text; the SDK declarations live inside the system messages. */
const requestText = request => JSON.stringify(request.messages)
/** The `tools:sdk` program bindings of one assembly, sorted and de-duplicated. */
/** The tools:sdk section text of one assembly, or '' when it declares nothing. */
const sdkText = assembly => assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
/** The ops_* program bindings one assembly declares, sorted and de-duplicated. */
const declaredOps = assembly => [...new Set([...sdkText(assembly).matchAll(/^ {2}(ops_[a-z_]+): \{/gm)].map(match => match[1]))].sort()

/**
 * Boot the production row for one preset. The row is built from the preset's
 * own defaults unless a case passes explicit switches; nothing is injected.
 * @param {string} root - the isolated work root under the suite home.
 * @param {string} preset - the agent preset to compose.
 * @param {object} [switches] - explicit case coverage, never a stand-in default.
 * @returns {Promise<object>} the booted loop host.
 */
// ptcMode: true gives the loop the real PTC executor and NodePtc runtime; without
// it the row's publication is not permitted and the group would measure nothing.
const boot = (root, preset, switches) => bootLoop(root,
  { ptcMode: true, preset, row: entryRow(preset, switches === undefined ? {} : { switches }) })

await test('the production assembly publishes only the typed directory in the first round', () => withTempDir('ops-ptc-first', async root => {
  const host = await boot(root, 'ops-ptc')
  try {
    const agent = await host.agent()
    await waitFor(() => lookupOf(host.ctx.get('tools'), 'ops_discover_tool', agent) !== undefined)
    const step = await prepareStep(host.ctx, agent)
    try {
      // Only run_code reaches the wire: every OPS API is a program binding.
      assert.deepEqual(step.assembly.tools.map(tool => tool.name), ['run_code'])
      // Exactly the two discovery entries. No loader and no resident reader:
      // those belong to the ptc row, not to the directory mode.
      assert.deepEqual(declaredOps(step.assembly), ['ops_discover_tool', 'ops_tool_info'])
      const sdk = step.assembly.sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      assert.equal(sdk.includes('ops_load_sdk'), false, 'the directory row has no typed loader')
      assert.equal(sdk.includes('ops_inspect_local_file'), false, 'the directory first round has no resident reader')
    } finally { step.dispose() }
  } finally { await host.close() }
}))

await test('a discovery selection mounts exactly one tool on the next model step', () => withTempDir('ops-ptc-select', async root => {
  fs.writeFileSync(path.join(root, 'note.txt'), 'fixture\n')
  const host = await boot(root, 'ops-ptc')
  try {
    const agent = await host.agent()
    await waitFor(() => lookupOf(host.ctx.get('tools'), 'ops_discover_tool', agent) !== undefined)
    const run = await host.run(agent, [
      request => {
        assert.deepEqual(wireNames(request), ['run_code'])
        const text = requestText(request)
        assert.match(text, /ops_discover_tool:/)
        assert.match(text, /ops_tool_info:/)
        assert.equal(/ops_load_sdk:/.test(text), false)
        assert.equal(/ops_stat:/.test(text), false, 'nothing is mounted before a selection')
        return [{ name: 'run_code', args: { description: 'Select one exact tool from the directory',
          code: "const receipt = await tools.ops_discover_tool({ query: 'id:stat' })\nreturn receipt" } }]
      },
      request => {
        // The selection is a next-step contract: the second request declares the
        // mounted tool, while the first program never saw it as a binding.
        assert.match(requestText(request), /ops_stat:/, 'the selected tool is declared next step')
        assert.equal(/ops_load_sdk:/.test(requestText(request)), false)
        return [{ name: 'run_code', args: { description: 'Use the mounted tool',
          code: "const outcome = await tools.ops_stat({ path: 'note.txt' })\nreturn { status: outcome.status }" } }]
      },
      () => [],
    ])
    const calls = run.results.filter(value => value.exec.name === 'run_code')
    assert.equal(calls.length, 2)
    assert.equal(calls[0].result.isError, false, JSON.stringify(calls[0].result))
    // The projection wraps the outcome as { status, data }: the selection facts
    // live under data, and the mount is a next-step change, never an execution.
    const receipt = calls[0].result.value.result
    assert.equal(receipt.status, 'completed', JSON.stringify(receipt))
    assert.equal(receipt.data.id, 'stat', JSON.stringify(receipt))
    assert.equal(receipt.data.tool, 'ops_stat', JSON.stringify(receipt))
    assert.equal(receipt.data.nextTurn, true, 'the mount is announced as a next-step change')
    assert.equal(calls[1].result.isError, false, JSON.stringify(calls[1].result))
    assert.equal(calls[1].result.value.result.status, 'completed', JSON.stringify(calls[1].result.value))
  } finally { await host.close() }
}))

await test('the shipped rows decide batching guidance: ops-ptc teaches the directory, ptc stays silent', async () => {
  // No switches anywhere in this test: both groups run on their resolved
  // shipped defaults, which is exactly the evidence the entry scaffold used to
  // fabricate. ops-ptc defaults guidance on; ptc defaults it off.
  for (const preset of ['ops-ptc', 'ptc']) {
    await withTempDir('ops-ptc-guidance-' + preset, async root => {
      const host = await boot(root, preset)
      try {
        const agent = await host.agent()
        const anchor = preset === 'ops-ptc' ? 'ops_discover_tool' : 'ops_load_sdk'
        await waitFor(() => lookupOf(host.ctx.get('tools'), anchor, agent) !== undefined)
        let seen
        await host.run(agent, [request => { seen = request; return [] }])
        const lessons = seen.messages.filter(message => message.source?.kind === 'dsh-ops:batching-guidance')
        if (preset === 'ptc') {
          assert.equal(lessons.length, 0, 'the ptc row ships batching guidance off')
        } else {
          assert.equal(lessons.length, 1, 'the pts row ships it on: ' + JSON.stringify(seen.messages.map(message => message.source?.kind)))
          assert.equal(lessons[0].role, 'user')
          const text = lessons[0].content.map(part => part.text ?? '').join('')
          // It must teach the directory surface this scope actually publishes; the
          // loader branch would name an API that does not exist in this mode.
          assert.match(text, /## Step 3 - choose a tool/)
          assert.match(text, /ops_discover_tool/)
          assert.doesNotMatch(text, /ops_load_sdk/)
        }
      } finally { await host.close() }
    })
  }
})

await test('a re-enabled production row uses a merged wizard catalog in the same running agent', () => withTempDir('ops-ptc-live', async root => {
  const file = 'loop-catalog.json'
  const row = enabled => entryRow('ops-ptc', { switches: { enabled, toolIndexFile: file } })
  const tool = id => ({ id, name: id, description: 'Profile fixture', kind: 'host', target: id + '_fixture' })
  fs.writeFileSync(path.join(TEST_HOME, file), JSON.stringify({ version: 2, tools: [tool('original')] }))
  fs.writeFileSync(path.join(root, 'note.txt'), 'ready')
  const profile = { inject: ['tools'], apply(inner) {
    for (const name of ['original_fixture', 'live_fixture']) inner.tools.register({ name, description: name,
      parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] },
      execute: async () => ({ called: name }) })
  } }
  // Settings read the profile's public catalog. Only the agent selects the PTC root,
  // whose getAll() intentionally contains just run_code.
  const host = await bootLoop(root, { preset: 'ops-ptc', row: row(false), hostPlugins: [profile, NodePtc] })
  try {
    const agent = await host.agent()
    await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) { selectExecutor(inner, 'ptc') } })
    const discovery = () => lookupOf(host.ctx.get('tools'), 'ops_discover_tool', agent)
    assert.equal(discovery(), undefined)
    await host.ptcFiber.dispose()
    const config = row(true)
    await host.ctx.plugin({ name: 'ops-catalog-enabled', apply: inner => apply(inner, config) })
    await waitFor(() => discovery() !== undefined)
    const before = await prepareStep(host.ctx, agent)
    const directory = step => step.assembly.sections.map(section => section.text).join('\n')
    try {
      assert.match(directory(before), /- original: /)
      assert.doesNotMatch(directory(before), /- live: /)
    } finally { before.dispose() }
    let wizard
    await host.ctx.plugin({ name: 'ops-catalog-operator', apply(inner) {
      wizard = new WizardActions({ context: inner, config: () => config, llm: () => ({
        listProviders: () => [{ id: 'fixture' }], listModels: async () => [{ id: 'model' }],
        async *stream() { yield { type: 'text-delta', text: JSON.stringify({ tools: [tool('live')] }) } },
      }) })
    } })
    const proposal = await wizard.run({ provider: 'fixture', model: 'model' })
    assert.equal(proposal.status, 'preview', JSON.stringify(proposal))
    const merged = await wizard.apply({ id: proposal.preview.id, mode: 'merge' })
    assert.equal(merged.status, 'written', JSON.stringify(merged))
    const run = await host.run(agent, [request => {
      assert.match(requestText(request), /- original: /)
      assert.match(requestText(request), /- live: /)
      return [{ name: 'run_code', args: { description: 'Select the new tool and a native worker',
        code: "inspect(await Promise.all(['live','stat'].map(id => tools.ops_discover_tool({ query: 'id:' + id }))))" } }]
    }, () => [{ name: 'run_code', args: { description: 'Use the new tool and the native worker',
      code: "const file = await tools.ops_stat({path:'note.txt'})\ninspect((await tools.live_fixture({})).called + '/' + file.data.bytes)" } }], () => []])
    const calls = run.results.filter(result => result.exec.name === 'run_code')
    assert.equal(calls.length, 2)
    for (const call of calls) assert.equal(call.result.isError, false, JSON.stringify(call.result))
    assert.deepEqual(calls[1].result.value.logs.map(line => line.trimEnd()), ['live_fixture/5'])
  } finally { await host.close() }
}))

report('ops-ptc-mode')
