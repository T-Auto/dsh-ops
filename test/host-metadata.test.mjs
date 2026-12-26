import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import semver from 'semver'
import { composeBundle } from '../scripts/lib/compose-bundle.mjs'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'

// The normal gate uses its locked host. An isolated published-host installation
// can run exactly the same assertions without replacing the repository's graph.
const boot = await import(process.env.DSH_OPS_TEST_HOST_BOOT
  ? pathToFileURL(path.resolve(process.env.DSH_OPS_TEST_HOST_BOOT)).href
  : '@deepseek-ai/dsh-app-boot')
const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
// The shipped roster is the single row; every component is configured through
// its own section and no row subpath is exported any longer.
const patch = parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8'))

await test(`explicit host compatibility is consistent and bounded (${boot.getDshRuntimeVersion()})`, () => {
  assert.equal(typeof pkg.engines.dsh, 'string')
  assert.equal(pkg.engines.dsh, pkg.peerDependencies['@deepseek-ai/dsh'])
  // Name only the four Cordis previews required by the supported DSH releases.
  assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '~4.1.0 || 4.2.0-alpha.1 || 4.2.0-alpha.2 || 4.2.0-alpha.3 || 4.2.0-alpha.4 || ~4.2.0')
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis'], '4.2.1')
  const cordisRange = pkg.peerDependencies['@deepseek-ai/cordis']
  assert.ok(semver.satisfies('4.1.0', cordisRange))
  assert.ok(semver.satisfies('4.1.9', cordisRange))
  assert.ok(semver.satisfies('4.2.0-alpha.1', cordisRange))
  assert.ok(semver.satisfies('4.2.0-alpha.2', cordisRange))
  assert.ok(semver.satisfies('4.2.0-alpha.3', cordisRange), 'DSH 0.2.3-alpha.4 requires this Cordis prerelease family')
  assert.ok(semver.satisfies('4.2.0-alpha.4', cordisRange), 'DSH 0.3.0-alpha.1 requires this Cordis prerelease family')
  assert.ok(semver.satisfies('4.2.0', cordisRange))
  assert.ok(semver.satisfies('4.2.1', cordisRange))
  for (const version of ['4.2.0-beta.1', '4.2.0-rc.1', '4.3.0'])
    assert.equal(semver.satisfies(version, cordisRange), false, `must not claim untested Cordis ${version}`)
  // Older hosts read peers; newer hosts prefer engines. Exercise each selector
  // independently instead of supplying both values on every candidate.
  const range = pkg.engines.dsh
  assert.equal(range, '>=0.3.0-rc.1 <0.3.1-0')
  const byEngines = { name: pkg.name, version: pkg.version, engines: { dsh: range } }
  const byPeer = { name: pkg.name, version: pkg.version, peerDependencies: { '@deepseek-ai/dsh': range } }
  const runtimeAccepted = ['0.3.0-rc.1', '0.3.0-rc.1+build.7', '0.3.0-rc.2', '0.3.0-rc.2+build.1',
    '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.3.0-rc.5+build.1', '0.3.0', '0.3.0+build.42']
  for (const candidate of [byEngines, byPeer]) {
    for (const version of runtimeAccepted) assert.equal(boot.evaluatePluginCompatibility(candidate, {}, version), undefined)
    for (const version of ['0.2.0-rc.2', '0.2.1', '0.2.2-rc.1', '0.2.2', '0.2.3', '0.2.99',
      '0.3.0-0', '0.3.0-alpha.0', '0.3.0-alpha.1', '0.3.0-beta.1', '0.3.0-rc.0',
      '0.3.1-0', '0.3.1-rc.0', '0.3.1-rc.1', '0.3.1', '0.4.0', '1.0.0'])
      assert.ok(boot.evaluatePluginCompatibility(candidate, {}, version), `must not claim ${version}`)
  }
  // npm default peer matching includes prereleases only when a comparator names
  // that exact tuple. The named rc.1 lower bound admits every published 0.3.0
  // release candidate, while rc.0 and the next patch line stay outside.
  for (const version of ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.3.0'])
    assert.equal(semver.satisfies(version, pkg.peerDependencies['@deepseek-ai/dsh']), true, `npm accepts ${version}`)
  for (const version of ['0.3.0-0', '0.3.0-alpha.1', '0.3.0-beta.1', '0.3.0-rc.0', '0.3.1-0', '0.2.3'])
    assert.equal(semver.satisfies(version, pkg.peerDependencies['@deepseek-ai/dsh']), false, `npm default excludes ${version}`)
})

await test('the root package metadata resolves and the host reads bilingual text plus icon bytes', () => {
  const iconFile = path.join(PACKAGE_ROOT, 'docs/assets/icon.png')
  const icon = fs.readFileSync(iconFile)
  assert.ok(icon.length > 0 && icon.length <= 256 * 1024)
  assert.deepEqual(icon.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  const metadata = boot.readPluginMeta(pkg.name, import.meta.url)
  assert.ok(metadata, pkg.name)
  assert.ok(metadata.title.en && metadata.title.zh, pkg.name)
  assert.ok(metadata.description.en && metadata.description.zh, pkg.name)
  assert.match(metadata.icon, /^data:image\/png;base64,/)
  assert.deepEqual(Buffer.from(metadata.icon.split(',')[1], 'base64'), icon)
})

await test('retired component row modules are gone from the exports and the bundle', () => {
  for (const legacy of ['shell', 'file', 'ptc', 'hide-official', 'background',
    'panel', 'tui', 'discovery', 'download-guard', 'mode-minimal', 'mode-standard', 'mode-ptc', 'mode-ops-ptc', 'mode-cordis']) {
    assert.equal(pkg.exports[`./${legacy}`], undefined, `${legacy} row export must be removed`)
    assert.equal(patch[0].insert.some((row) => row.id === `dsh-ops-${legacy}`), false, `${legacy} row must not be inserted`)
  }
  assert.equal(fs.existsSync(path.join(PACKAGE_ROOT, 'lib/components')), false, 'compiled component rows must be gone')
})

/** The row the host web-app bundle inserts; this bundle must not override it. */
const HOST_PRESET_LAYER = [{ insert: [{ id: 'agent-preset-registry', name: '@deepseek-ai/dsh-agent-preset-registry',
  config: { default: 'standard', selectedDefault: 'standard' } }] }]

await test('the host composes every shipped row and refuses a missing override target', () => {
  // The bundle patch is the single dsh-ops row: the ops-ptc preset is registered
  // at runtime, so no layer of this package may override the host preset registry.
  const rows = composeBundle([HOST_PRESET_LAYER, patch], boot.composeEntries)
  assert.deepEqual(rows.map(row => row.id), ['agent-preset-registry', 'dsh-ops'])
  assert.deepEqual(rows.find(row => row.id === 'dsh-ops').name, 'dsh-ops')
  assert.deepEqual(rows.find(row => row.id === 'agent-preset-registry').config,
    { default: 'standard', selectedDefault: 'standard' }, 'this bundle leaves the host default preset alone')
  const upstream = [{ insert: [{ id: 'upstream', name: 'cordis:fixture' }] }]
  const override = [{ id: 'upstream', config: { enabled: true } }]
  assert.equal(composeBundle([HOST_PRESET_LAYER, upstream, patch, override], boot.composeEntries)
    .find(row => row.id === 'upstream').config.enabled, true)
  assert.throws(() => composeBundle([HOST_PRESET_LAYER, patch, override], boot.composeEntries), /entry.*upstream.*not found/)
})

report('host-metadata')
