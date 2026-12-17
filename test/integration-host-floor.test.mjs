/** Activation-time host support boundary (#701). */
import fs from 'node:fs'
import path from 'node:path'
import { mock } from 'node:test'
import semver from 'semver'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { apply } from '../lib/index.js'
import { assertHostFloor, declaredHostFloor, declaredHostRange, versionBelowFloor } from '../lib/adapter/dsh/host-floor.js'

const manifest = new URL('../package.json', import.meta.url)
const range = JSON.parse(fs.readFileSync(manifest, 'utf8')).engines.dsh

await test('the manifest supplies the entire exact allowlist and no open-ended floor', async () => {
  assert.equal(declaredHostRange(), range)
  assert.equal(range, '0.3.0-alpha.1 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3')
  // An exact allowlist names no `>=` lower bound, so the legacy
  // floor helper has nothing to extract; support is decided by the range.
  assert.equal(declaredHostFloor(), undefined)
})

await test('semver precedence stays a comparison helper, not a support decision', async () => {
  const floor = '0.3.0-alpha.1'
  for (const version of ['0.2.1', '0.2.2-rc.1', '0.2.2', '0.3.0-alpha.0', '0.1.9']) assert.equal(versionBelowFloor(version, floor), true)
  // 0.3.0-alpha.2 is above this floor and still refused by the exact allowlist;
  // the activation matrix below is the support decision.
  for (const version of [floor, '0.3.0-alpha.2', '0.3.0-rc.1', '1.0.0', 'unknown']) {
    assert.equal(versionBelowFloor(version, floor), false)
  }
})

/** Each runtime needs its own module URL so app-boot imports cannot share a version. */
async function withVersion(root, version, check) {
  const packageDir = path.join(root, 'host-' + version)
  const bootDir = path.join(packageDir, 'node_modules', '@deepseek-ai', 'dsh-app-boot')
  fs.mkdirSync(bootDir, { recursive: true })
  fs.writeFileSync(path.join(bootDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', main: 'index.js' }))
  fs.writeFileSync(path.join(bootDir, 'index.js'), `export const getDshRuntimeVersion = () => ${JSON.stringify(version)}\n`)
  fs.writeFileSync(path.join(packageDir, 'package.json'), '{}\n')
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  try {
    ctx.provide('pluginPackages', { resolution: { entries: [
      { scope: 'installation', name: '@deepseek-ai/dsh-app-boot', packageDir }] } })
    await check(ctx)
  } finally { await shutdown(ctx) }
}

// The lists mirror the `engines.dsh` exact allowlist as the host evaluates it
// (`includePrerelease: true`): only `0.3.0-alpha.1`, `0.3.0-rc.1`, `0.3.0-rc.2`, and `0.3.0-rc.3` are named.
// Every 0.2.x release and preview, every other 0.3.0 prerelease, the 0.3.0
// release and all later versions stay refused.
const supported = ['0.3.0-alpha.1', '0.3.0-alpha.1+build.42', '0.3.0-rc.1', '0.3.0-rc.1+build.7', '0.3.0-rc.2', '0.3.0-rc.2+build.1', '0.3.0-rc.3', '0.3.0-rc.3+build.1']
const unsupported = ['0.2.1', '0.2.2-rc.0+build.42', '0.2.2-rc.1', '0.2.2', '0.2.3-alpha.2', '0.2.3',
  '0.3.0-0', '0.3.0-alpha.0', '0.3.0-alpha.2', '0.3.0', '0.3.0+build.42', '0.3.1', '1.0.0']
for (const version of [...supported, ...unsupported]) {
  await test(`activation matches DSH preflight for ${version}`, () => withTempDir('host-range', root =>
    withVersion(root, version, async ctx => {
      const allowed = semver.satisfies(version, range, { includePrerelease: true })
      assert.equal(allowed, supported.includes(version))
      if (allowed) return assertHostFloor(ctx)
      const diagnosis = error => error.message.includes(`DSH ${version},`) && error.message.includes(range)
        && /host may skip this bundle before activation/i.test(error.message)
      await assert.rejects(assertHostFloor(ctx), diagnosis)
      await assert.rejects(apply(ctx, {}), diagnosis)
    })))
}

await test('unknown and unparseable versions do not block activation', () => withTempDir('host-unknown', async root => {
  for (const version of ['unknown', 'not-semver', '0.3.0-01', '01.0.0']) await withVersion(root, version, assertHostFloor)
  const { ctx } = await bootHost({ withWorkingDirectory: true })
  try { await assertHostFloor(ctx) } finally { await shutdown(ctx) }
}))

await test('an unreadable manifest disables the check even for an unsupported version', () => withTempDir('host-unreadable', root =>
  withVersion(root, '1.0.0', async ctx => {
    const isolated = await import('../lib/adapter/dsh/host-floor.js?unreadable')
    const read = fs.readFileSync
    const stub = mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file?.href === manifest.href) throw new Error('manifest unavailable')
      return read(file, ...args)
    })
    try { assert.equal(isolated.declaredHostRange(), undefined) } finally { stub.mock.restore() }
    await isolated.assertHostFloor(ctx)
  })))

report('integration-host-floor')
