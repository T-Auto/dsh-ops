import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import semver from 'semver'
import { composeBundle } from '../scripts/lib/compose-bundle.mjs'
import { COMPONENTS, componentEntry } from '../lib/components/defaults.js'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'

// The normal gate uses its locked host. An isolated published-host installation
// can run exactly the same assertions without replacing the repository's graph.
const boot = await import(process.env.DSH_OPS_TEST_HOST_BOOT
  ? pathToFileURL(path.resolve(process.env.DSH_OPS_TEST_HOST_BOOT)).href
  : '@deepseek-ai/dsh-app-boot')
const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
// The shipped roster is the code's own list: a component added to the plugin
// without resources, or left in the patch without a declaration, must not pass.
const components = [...COMPONENTS]
const patch = parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8'))

await test(`explicit host compatibility is consistent and bounded (${boot.getDshRuntimeVersion()})`, () => {
  assert.equal(typeof pkg.engines.dsh, 'string')
  assert.equal(pkg.engines.dsh, pkg.peerDependencies['@deepseek-ai/dsh'])
  // The rc.1 host tree moved the Cordis family onto its stable 4.2.x line, so the
  // peer admits that whole patch line. The exact alpha.1/alpha.2/alpha.4
  // prereleases stay named for the older hosts, and alpha.3, beta and rc stay
  // outside every arm.
  assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '~4.1.0 || 4.2.0-alpha.1 || 4.2.0-alpha.2 || 4.2.0-alpha.4 || ~4.2.0')
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis'], '4.2.1')
  const cordisRange = pkg.peerDependencies['@deepseek-ai/cordis']
  assert.ok(semver.satisfies('4.1.0', cordisRange))
  assert.ok(semver.satisfies('4.1.9', cordisRange))
  assert.ok(semver.satisfies('4.2.0-alpha.1', cordisRange))
  assert.ok(semver.satisfies('4.2.0-alpha.2', cordisRange))
  assert.ok(semver.satisfies('4.2.0', cordisRange))
  assert.ok(semver.satisfies('4.2.1', cordisRange))
  for (const version of ['4.2.0-alpha.3', '4.2.0-beta.1', '4.2.0-rc.1', '4.3.0'])
    assert.equal(semver.satisfies(version, cordisRange), false, `must not claim untested Cordis ${version}`)
  // Exercise each declared range through the actual host evaluator. Older hosts
  // read peers, newer hosts prefer engines, so test both independently.
  for (const range of [pkg.engines.dsh, pkg.peerDependencies['@deepseek-ai/dsh']]) {
    const candidate = { name: pkg.name, version: pkg.version, engines: { dsh: range }, peerDependencies: { '@deepseek-ai/dsh': range } }
    // The maintainer decision locks the declaration to the tested hosts,
    // `0.3.0-alpha.1 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3`, as an exact allowlist rather than a range.
    // Build metadata rides on a named exact version, while every 0.2.x release
    // and preview, every other 0.3.0 prerelease, the 0.3.0 release and all later
    // versions stay refused. No future host is promised.
    assert.equal(range, '0.3.0-alpha.1 || 0.3.0-rc.1 || 0.3.0-rc.2 || 0.3.0-rc.3')
    for (const version of ['0.3.0-alpha.1', '0.3.0-alpha.1+build.42', '0.3.0-rc.1', '0.3.0-rc.1+build.7', '0.3.0-rc.2', '0.3.0-rc.2+build.1', '0.3.0-rc.3', '0.3.0-rc.3+build.1']) assert.equal(boot.evaluatePluginCompatibility(candidate, {}, version), undefined)
    for (const version of ['0.2.0-rc.2', '0.2.1', '0.2.2-rc.1', '0.2.2', '0.2.3-alpha.2', '0.2.3', '0.3.0-0', '0.3.0-alpha.0', '0.3.0-alpha.2', '0.3.0', '0.3.0+build.42', '0.3.1', '1.0.0']) assert.ok(boot.evaluatePluginCompatibility(candidate, {}, version), `must not claim ${version}`)
  }
})

await test('component resources resolve and the host reads bilingual text plus icon bytes', () => {
  for (const component of components) {
    const name = `${pkg.name}/${component}`
    const iconFile = fileURLToPath(import.meta.resolve(`${name}/icon`))
    const icon = fs.readFileSync(iconFile)
    assert.ok(icon.length > 0 && icon.length <= 256 * 1024)
    assert.deepEqual(icon.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    const metadata = boot.readPluginMeta(name, import.meta.url)
    assert.ok(metadata, name)
    assert.ok(metadata.title.en && metadata.title.zh, name)
    assert.ok(metadata.description.en && metadata.description.zh, name)
    assert.match(metadata.icon, /^data:image\/png;base64,/)
    assert.deepEqual(Buffer.from(metadata.icon.split(',')[1], 'base64'), icon)
  }
})

await test('legacy component modules stay exported for saved rows but are no longer the shipped roster', () => {
  for (const legacy of ['shell', 'file', 'ptc', 'hide-official', 'background']) {
    assert.ok(pkg.exports[`./${legacy}`], `${legacy} legacy export must stay`)
    assert.equal(components.includes(legacy), false, `${legacy} is no longer a shipped component`)
    assert.equal(patch[0].insert.some((row) => row.id === `dsh-ops-${legacy}`), false, `${legacy} row must not be inserted`)
  }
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
