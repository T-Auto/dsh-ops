/** The session layer arms the installation-tree workspace boundary only for confined modes (#870). */
import fs from 'node:fs'
import path from 'node:path'
import { startSessionBash } from '../lib/shells/session-execution.js'
import { NIUBASH_PACKAGE_PATH } from '../lib/cli/niubash-payload.js'
import { syntheticNiubashTree } from './lib/niubash-distribution-fixture.mjs'
import { assert, report, skipSuite, TEST_HOME, test, withTempDir } from './lib/harness.mjs'

if (process.platform !== 'win32') skipSuite('shells-niubash-prepared-boundary', 'requires the Windows Niubash runtime branch')

await test('full access executes the installation tree inside the workspace; confined modes refuse it', async () => withTempDir('niu-boundary', async root => {
  const source = syntheticNiubashTree(path.join(root, 'package', NIUBASH_PACKAGE_PATH))
  const file = path.join(source, 'niu.exe')
  let argv0, spawnCalls = 0
  const run = mode => {
    // The test process DSH_HOME (TEST_HOME) is itself the workspace root, so the
    // installation tree below it is contained in the workspace (#870).
    const policy = { mode, workspaceRoot: TEST_HOME }
    const agent = { id: 'niu-boundary', session: { id: 'niu-boundary', header: { cwd: root } } }
    const ctx = {
      get(name) {
        if (name === 'sandboxPolicy') return { resolve: () => policy }
        if (name === 'sandbox') return { confine: async argv => ({ argv, enforcement: 'partial' }) }
        if (name === 'subprocess') return {
          spawn(spec) {
            spawnCalls++; argv0 = spec.argv[0]
            const stream = text => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
            return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: { stdout: stream('ok'), stderr: stream('') } }
          },
        }
        return undefined
      },
    }
    const execution = startSessionBash({ ctx, bash: { file, source: 'bundled' }, active: () => true },
      { command: 'true', workdir: root }, { agent, signal: new AbortController().signal }, policy, policy, {}, {})
    return execution.result()
  }
  const full = await run('danger-full-access')
  assert.equal(full.error, undefined, JSON.stringify(full))
  assert.equal(full.status, 'completed', JSON.stringify(full))
  assert.equal(spawnCalls, 1, 'full access spawned the installation executable')
  assert.equal(argv0, file, 'full access executes the installation tree directly, never a copy')
  assert.equal(fs.existsSync(path.join(TEST_HOME, 'dsh-ops/shells/niubash-prepared')), false, 'no prepared runtime was created')
  const denied = await run('workspace-write')
  assert.match(denied.error, /EXECUTOR_UNAVAILABLE:.*outside the session workspace/)
  assert.equal(spawnCalls, 1, 'the confined refusal spawned nothing')
}))
report('shells-niubash-prepared-boundary')
