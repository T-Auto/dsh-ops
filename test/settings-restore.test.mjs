import fs from 'node:fs'
import path from 'node:path'
import Registry from '@deepseek-ai/dsh-typert-registry'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { Config } from '../lib/settings/merged.js'
import { mountRuntimeSettings } from '../lib/settings/runtime-host.js'
import { RUNTIME_DESCRIPTORS } from '../lib/settings/runtime-contract.js'
import { assert, test, report, TEST_HOME, waitFor } from './lib/harness.mjs'
import { shutdown } from './lib/host.mjs'
import { profileFixture } from './lib/settings-profile.mjs'

await test('restore uses the inherited row under the host lock, including YAML-only settings', async () => {
  const base = { global: { bash: false }, 'ops-ptc': { enabled: true } }
  const { ctx, snapshot, patchPath } = await profileFixture('dsh-ops', { Config, apply(inner) {
    mountRuntimeSettings(inner, { owner: inner })
  } }, base)
  try {
    await ctx.plugin(Registry); await ctx.plugin(Subprocess, {})
    const service = () => ctx.get('opsSettings')
    await waitFor(service)
    const catalog = path.join(TEST_HOME, 'user-tools.json')
    fs.writeFileSync(catalog, 'preserved')
    const initial = snapshot().revision
    const row = ctx.configEditor.entries().find(e => e.options.id === 'dsh-ops')
    await ctx.configEditor.edit(row, () => ({ global: { bash: true }, 'ops-ptc': { toolIndexFile: 'user-tools.json', pinnedHostTools: ['compress'] } }))
    await ctx.loader.await(); await waitFor(service)
    const saved = snapshot(); assert.notEqual(saved.revision, initial)
    const changed = fs.readFileSync(patchPath, 'utf8')
    assert.match(changed, /pinnedHostTools/)
    assert.equal(await service().restoreConfig(initial), false)
    assert.equal(fs.readFileSync(patchPath, 'utf8'), changed)
    assert.equal(await service().restoreConfig(saved.revision), true)
    await ctx.loader.await(); await waitFor(service)
    assert.equal(snapshot().value.global.bash, false)
    assert.equal(snapshot().value['ops-ptc'].toolIndexFile, undefined)
    assert.doesNotMatch(fs.readFileSync(patchPath, 'utf8'), /pinnedHostTools|user-tools/)
    assert.equal(fs.readFileSync(catalog, 'utf8'), 'preserved')
  } finally { await shutdown(ctx) }
})
await test('only a nonnegative reviewed revision is accepted, never a supplied row or path', () => {
  const codec = RUNTIME_DESCRIPTORS.find(row => row.method === 'restoreConfig').parameters[0].codec.create()
  assert.equal(codec.parse(0), 0)
  for (const bad of [-1, 1.5, '0', null, {}, { path: '/tmp' }]) assert.throws(() => codec.parse(bad))
})
report('settings-restore')
