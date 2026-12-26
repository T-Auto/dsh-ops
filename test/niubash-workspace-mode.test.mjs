/** The installation-tree workspace boundary is armed for confined modes only (#870). */
import fs from 'node:fs'
import path from 'node:path'
import { prepareNiubash } from '../lib/niubash/runtime.js'
import { NIUBASH_PACKAGE_PATH } from '../lib/cli/niubash-payload.js'
import { syntheticNiubashTree } from './lib/niubash-distribution-fixture.mjs'
import { assert, report, test, withTempDir } from './lib/harness.mjs'

const signal = new AbortController().signal

await test('full access runs a workspace-contained installation tree; confined modes refuse it', async () => {
  await withTempDir('niu-ws-mode', async root => {
    const source = syntheticNiubashTree(path.join(root, 'package', NIUBASH_PACKAGE_PATH))
    const file = path.join(source, 'niu.exe')
    const prepare = mode => prepareNiubash(file, 'inherited', signal, { workspaceRoot: root, ...(mode ? { mode } : {}) })
    // Full access runs unconfined and keeps the account's authority over every path (#870).
    const full = await prepare('danger-full-access')
    assert.equal(full.file, file, 'the installation tree is executed directly, never copied')
    assert.equal(full.env.PATH.split(path.delimiter).at(-1), 'inherited', 'the inherited PATH stays last')
    assert.equal(full.env.NIU_ROOT, path.join(source, 'winuxcmd'))
    // Confined modes keep the refusal: workspace labeling must never reach an executable.
    for (const mode of ['read-only', 'workspace-write', undefined]) {
      await assert.rejects(prepare(mode), error => error.message.startsWith('EXECUTOR_UNAVAILABLE:')
        && error.message.includes('outside the session workspace'))
    }
    assert.equal(fs.existsSync(path.join(root, 'home')), false, 'nothing is prepared in DSH_HOME')
  })
})
report('niubash-workspace-mode')
