/**
 * Activation-time host support boundary (#701, #1146).
 *
 * A host outside the declared engines.dsh range used to load anyway and fail
 * later: TypeError scope errors backstage, EXECUTOR_UNAVAILABLE in front.
 * The contract pinned here: the package's own engines.dsh names the accepted
 * range, a host outside any part of it hears one explicit diagnosis at
 * activation, and an unknown host version - or a range this module cannot
 * parse - is never refused (neither can be proven outside the range). The
 * host's own behaviour while loading an unsupported plugin remains upstream.
 */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { apply } from '../lib/index.js'

const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))

await test('the declared engines.dsh range is read from the package manifest', async () => {
  const { declaredHostRange } = await import('../lib/adapter/dsh/host-floor.js')
  assert.equal(declaredHostRange(), pkg.engines.dsh)
})

await test('the whole declared range decides, not just its first lower bound', async () => {
  const { versionOutsideRange } = await import('../lib/adapter/dsh/host-floor.js')
  const range = pkg.engines.dsh
  for (const version of ['0.2.2-rc.1', '0.2.2', '0.2.3-alpha.2', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0'])
    assert.equal(versionOutsideRange(version, range), false, `the declared range accepts ${version}`)
  // 0.4.0-0 sorts above the first lower bound and is still outside: a floor-only
  // check would have loaded it, so this case is what pins the range judgement.
  for (const version of ['0.2.1', '0.2.2-rc.0', '0.2.3', '0.3.0-0', '0.3.0-alpha.0', '0.4.0-0', '0.4.0-alpha.1', '1.0.0'])
    assert.equal(versionOutsideRange(version, range), true, `the declared range excludes ${version}`)
  // Fail open where the subset cannot judge: an unparseable range or version.
  for (const [actual, declared] of [['0.1.0', 'workspace:*'], ['0.1.0', '^0.3.0'], ['0.1.0', '0.2.x'], ['not-a-version', range]])
    assert.equal(versionOutsideRange(actual, declared), undefined, `cannot prove ${actual} outside ${declared}`)
})

/** A fake host installation whose app-boot reports a fixed runtime version. */
function seedFakeInstallation(root, version) {
  const bootDir = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-app-boot')
  fs.mkdirSync(bootDir, { recursive: true })
  fs.writeFileSync(path.join(bootDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', main: 'index.js' }))
  fs.writeFileSync(path.join(bootDir, 'index.js'), `export const getDshRuntimeVersion = () => ${JSON.stringify(version)}\n`)
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n')
  return root
}

await test('a host outside the range hears one named diagnosis at activation', () => withTempDir('host-floor', async root => {
  const { assertHostFloor } = await import('../lib/adapter/dsh/host-floor.js')
  for (const version of ['0.2.1', '0.4.0-0']) {
    const packageDir = seedFakeInstallation(path.join(root, 'old-host-' + version), version)
    const { ctx } = await bootHost({ withWorkingDirectory: true })
    try {
      ctx.provide('pluginPackages', { resolution: { entries: [
        { scope: 'installation', name: '@deepseek-ai/dsh-app-boot', packageDir }] } })
      await assert.rejects(assertHostFloor(ctx), /declares DSH `>=0\.2\.2-rc\.1[^`]*`.*engines\.dsh/i)
      // The whole row answers with the same diagnosis instead of loading.
      await assert.rejects(apply(ctx, {}), /0\.2\.2-rc\.1/, 'apply must refuse an unsupported host by the declared range')
    } finally { await shutdown(ctx) }
  }
}))

await test('the range releases hosts it accepts, and an unknown version is never refused', () => withTempDir('host-floor-ok', async root => {
  const { assertHostFloor } = await import('../lib/adapter/dsh/host-floor.js')
  for (const version of ['0.2.2-rc.1', '0.2.3-alpha.2', '0.3.0-rc.1', '0.3.0']) {
    const packageDir = seedFakeInstallation(path.join(root, 'host-' + version), version)
    const { ctx } = await bootHost({ withWorkingDirectory: true })
    try {
      ctx.provide('pluginPackages', { resolution: { entries: [
        { scope: 'installation', name: '@deepseek-ai/dsh-app-boot', packageDir }] } })
      await assertHostFloor(ctx)
    } finally { await shutdown(ctx) }
  }
  // No readable host version: refusing it would punish hosts the probe cannot see.
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  try { await assertHostFloor(ctx) } finally { await shutdown(ctx) }
}))

report('integration-host-floor')
