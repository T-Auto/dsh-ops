/**
 * The ops-ptc preset through the production single-row assembly.
 *
 * ops-ptc is the typed-directory mode: the shipped `apply()` in src/index.ts
 * composes it through applyResolvedMode, so its first provider round publishes
 * the permitted OPS APIs alongside discovery, without a separate SDK loader.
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
import { publicToolName } from '../lib/policy.js'
import { loadToolIndex } from '../lib/ptc/tool-index.js'
import path from 'node:path'
import { assert, test, report, waitFor, withTempDir, TEST_HOME } from './lib/harness.mjs'
import { apply } from '../lib/index.js'
import { CatalogMaintainer } from '../lib/settings/catalog-maintainer.js'
import { writeLastRoute } from '../lib/settings/catalog-route.js'
import { writeAutoMaintenance } from '../lib/settings/catalog-policy.js'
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
const declaredOps = assembly => [...new Set([...sdkText(assembly).matchAll(/^tools\.(ops_[a-z_]+): \(args: /gm)].map(match => match[1]))].sort()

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

for (const full of [false, true]) await test(`OPS first round full=${full}`, () => withTempDir('ops-ptc-first', async root => {
  const host = await boot(root, 'ops-ptc', full ? { disclosurePolicy: 'full' } : {})
  try {
    const agent = await host.agent()
    await waitFor(() => lookupOf(host.ctx.get('tools'), 'ops_discover_tool', agent) !== undefined)
    const step = await prepareStep(host.ctx, agent)
    try {
      // Only run_code reaches the wire: every OPS API is a program binding.
      assert.deepEqual(step.assembly.tools.map(tool => tool.name), ['run_code'])
      const baseline = (full ? loadToolIndex().entries.map(entry => entry.executor) : ['inspect_local_file', 'grep', 'glob', 'read_files', 'write_file', 'edit_file', 'stat', 'remove', 'result']).map(publicToolName)
      assert.deepEqual(declaredOps(step.assembly), [...baseline, 'ops_bash', 'ops_discover_tool', 'ops_tool_info', 'ops_status'].sort())
      assert.doesNotMatch(JSON.stringify(step.assembly.sections), /- stat: Inspect file metadata/)
      const sdk = sdkText(step.assembly)
      assert.equal(sdk.includes('ops_load_sdk:'), false, 'the directory row has no typed loader')
      assert.equal(sdk.includes('ops_inspect_local_file'), true)
      assert.equal(JSON.stringify(step.assembly.sections).includes('- batch: Run a bounded tool batch'), !full)
      console.log(`OPS SDK full=${full}: ${Buffer.byteLength(sdk)} bytes`)
      // DSH 0.4 rc.1 renders one heading and signature per tool, adding ~1.2 KB of
      // prose after OPS compaction; the full tier still stays under its old 50 KB budget.
      assert.ok(Buffer.byteLength(sdk) < (full ? 50000 : 30000), `SDK grew to ${Buffer.byteLength(sdk)} bytes`)
    } finally { step.dispose() }
  } finally { await host.close() }
}))

await test('a first-step OPS call keeps the request prefix stable', () => withTempDir('ops-ptc-select', async root => {
  fs.writeFileSync(path.join(root, 'note.txt'), 'fixture\n')
  const host = await boot(root, 'ops-ptc')
  try {
    const agent = await host.agent()
    await waitFor(() => lookupOf(host.ctx.get('tools'), 'ops_discover_tool', agent) !== undefined)
    let prefix
    const run = await host.run(agent, [
      request => {
        assert.deepEqual(wireNames(request), ['run_code'])
        const text = requestText(request)
        assert.match(text, /ops_discover_tool:/)
        assert.match(text, /ops_tool_info:/)
        assert.equal(/ops_load_sdk:/.test(text), false)
        assert.match(text, /ops_stat:/)
        prefix = JSON.stringify(request.messages)
        return [{ name: 'run_code', args: { description: 'Use the resident tool immediately',
          code: "const outcome = await tools.ops_stat({ path: 'note.txt' })\nreturn { status: outcome.status }" } }]
      },
      request => {
        assert.equal(JSON.stringify(request.messages.slice(0, JSON.parse(prefix).length)) === prefix, true)
        assert.doesNotMatch(JSON.stringify(request.messages.slice(JSON.parse(prefix).length)), /ops_stat: \{/)
        return [{ name: 'run_code', args: { description: 'Use the mounted tool',
          code: "const outcome = await tools.ops_stat({ path: 'note.txt' })\nreturn { status: outcome.status }" } }]
      },
      () => [],
    ])
    const calls = run.results.filter(value => value.exec.name === 'run_code')
    assert.equal(calls.length, 2)
    assert.equal(calls[0].result.isError, false, JSON.stringify(calls[0].result))
    assert.equal(calls[0].result.value.result.status, 'completed')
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
        assert.equal(lessons.length, 0)
        const system = requestText({ messages: seen.messages.filter(m => m.role === 'system') })
        if (preset === 'ptc') assert.doesNotMatch(system, /Work toward the requested outcome/)
        else {
          assert.match(system, /Work toward the requested outcome/)
          assert.match(system, /ops_discover_tool/)
          assert.match(system, /joined:true/)
          assert.match(system, /workdir applies to one call/)
          assert.doesNotMatch(system, /ops_load_sdk/)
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
      assert.match(directory(before), /- original — Profile fixture/)
      assert.doesNotMatch(directory(before), /- live — Profile fixture/)
    } finally { before.dispose() }
    writeLastRoute(TEST_HOME, { provider: 'fixture', model: 'model' })
    writeAutoMaintenance(TEST_HOME, true)
    let labeledTargets = []
    const flatCheckName = publicToolName('submit_and_check_catalog')
    const maintainer = new CatalogMaintainer({ context: host.ctx, config: () => config,
      llm: () => ({ listProviders: () => [{ id: 'fixture' }], listModels: async () => [{ id: 'model' }],
        async *stream(request) {
          const label = target => target === 'original_fixture' ? 'original' : target === 'live_fixture' ? 'live' : target
          const toolName = request.tools?.[0]?.name
          if (toolName === flatCheckName) {
            const batch = JSON.parse(request.messages[0].content[0].text.split('\n').at(-1))
            labeledTargets = [...new Set([...labeledTargets, ...batch.map(item => item.name)])]
            const entries = batch.map(item => ({ index: item.index, name: label(item.name), description: 'Profile fixture' }))
            yield { type: 'block-end', block: { type: 'tool-call', name: toolName, arguments: JSON.stringify({ entries }) } }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          if (toolName !== undefined) throw new Error('unexpected catalog tool call: ' + toolName)
          yield { type: 'text-delta', text: JSON.stringify({ groups: [], flat: labeledTargets }) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } }) })
    try {
      await maintainer.start()
      await waitFor(async () => {
        const captured = await prepareStep(host.ctx, agent)
        try { return directory(captured).includes('- live_fixture: live — Profile fixture') } finally { captured.dispose() }
      })
    } finally { await maintainer.dispose() }
    const run = await host.run(agent, [request => {
      assert.match(requestText(request), /- original_fixture: original — Profile fixture/)
      assert.match(requestText(request), /- live_fixture: live — Profile fixture/)
      return [{ name: 'run_code', args: { description: 'Select the new tool',
        code: "inspect(await tools.ops_discover_tool({ query: 'id:live_fixture' }))" } }]
    }, () => [{ name: 'run_code', args: { description: 'Use the new tool and the native worker',
      code: "const file = await tools.ops_stat({path:'note.txt'})\ninspect((await tools.live_fixture({})).called + '/' + file.data.bytes)" } }], () => []])
    const calls = run.results.filter(result => result.exec.name === 'run_code')
    assert.equal(calls.length, 2)
    for (const call of calls) assert.equal(call.result.isError, false, JSON.stringify(call.result))
    assert.deepEqual(calls[1].result.value.logs.map(line => line.trimEnd()), ['live_fixture/5'])
  } finally { await host.close() }
}))

report('ops-ptc-mode')
