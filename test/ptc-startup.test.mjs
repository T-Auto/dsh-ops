/**
 * A row mounted onto an existing Agent must finish hiding official tools before
 * its apply resolves. The web profile can re-compose rows after the Session
 * exists; the first model request must not see official PTC declarations that
 * the row is about to hide.
 */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { requireWorker } from './lib/boundary.mjs'
import { bootLoop } from './lib/agent-loop.mjs'
import { entryRow } from './lib/ptc-entry.mjs'
import { selectExecutor } from './lib/executor.mjs'

requireWorker('ptc-startup')

const official = name => ({
  name, description: `Official fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({ official: name }),
})

await test('an existing Agent gets the lock before the first request after row apply', () => withTempDir('ptc-startup-existing', async root => {
  fs.writeFileSync(path.join(root, 'note.txt'), 'fixture\n')
  const profile = { inject: ['tools'], apply(ctx) {
    for (const name of ['read', 'grep', 'glob', 'write', 'edit']) ctx.tools.register(official(name))
  } }
  const host = await bootLoop(root, {
    ptcMode: true,
    preset: 'ops-ptc',
    hostPlugins: [profile],
    deferRow: true,
    row: entryRow('ops-ptc', { switches: {
      hideOfficialTools: true, residentTools: true, dynamicTools: true, toolIndexFile: 'startup-catalog.json',
    } }),
  })
  try {
    const agent = await host.agent()
    await agent.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(ctx) { selectExecutor(ctx, 'ptc') } })
    const row = await host.mountRow()
    let request
    const run = await host.run(agent, [seen => {
      request = seen
      return [{ name: 'run_code', args: {
        description: 'Probe the first published surface',
        code: "return { read: typeof tools.read, grep: typeof tools.grep, discover: typeof tools.ops_discover_tool }",
      } }]
    }, () => []])
    const system = JSON.stringify(request.messages.filter(message => message.role === 'system'))
    assert.doesNotMatch(system, /tools\.read: \(args:/u, 'the first SDK must not declare a hidden official tool')
    assert.doesNotMatch(system, /tools\.grep: \(args:/u, 'the first SDK must not declare a hidden official tool')
    assert.match(system, /tools\.ops_discover_tool: \(args:/u, 'the first SDK must already declare the OPS surface')
    const call = run.results.find(result => result.exec.name === 'run_code')
    assert.ok(call, 'the scripted run_code call must execute')
    assert.equal(call.result.isError, false, JSON.stringify(call.result))
    assert.deepEqual(call.result.value.result, { read: 'undefined', grep: 'undefined', discover: 'function' })
    await row.dispose()
  } finally { await host.close() }
}))

report('ptc-startup')
