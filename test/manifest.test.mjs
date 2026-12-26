/**
 * The dsh-std manifest: parsed by the pinned Community v0.15 parser, and
 * consistent with what the code actually does.
 *
 * `scripts/validate-manifest.mjs` owns the structural gate; this suite owns the
 * claim that the manifest is not a parallel fiction — every tool and section it
 * advertises must be one the policy module produces.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  MODE_SECTION_ORDERS,
  TOOLING_SECTION,
  TOOL_PREFIX,
  modeSectionName,
  publicToolName,
  renderToolingPolicy,
} from '../lib/policy.js'
import { CAPABILITIES, NATIVE_FILE_TOOLS } from '../lib/capabilities/registry.js'
import { assert, PACKAGE_ROOT, report, test } from './lib/harness.mjs'

const manifestFile = path.join(PACKAGE_ROOT, 'dsh-plugin.json')
const text = fs.readFileSync(manifestFile, 'utf8')
const raw = JSON.parse(text)
const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))

/** The pinned Community v0.15 parser, loaded once for the suite. */
const { parseManifest, projectManifest } = await import('@dsh-std/manifest')

await test('the manifest parses under the pinned dsh-std Community v0.15 parser', () => {
  const parsed = parseManifest(text, { source: 'dsh-plugin.json' })
  assert.equal(parsed.manifestVersion, '0.15')
  assert.equal(parsed.version, pkg.version)
})

await test('the host projection exposes the host facet at the package version', () => {
  const projection = projectManifest(parseManifest(text, { source: 'dsh-plugin.json' }))
  assert.deepEqual(projection.metadata.version, pkg.version)
  assert.ok(projection.spec.facets.some((facet) => facet.name === 'host'))
})

await test('the parser rejects a manifest whose version it does not implement', () => {
  const broken = text.replace('"manifestVersion": "0.15"', '"manifestVersion": "0.1.0"')
  assert.throws(() => parseManifest(broken, { source: 'dsh-plugin.json' }))
})

await test('the Rust workspace reads the package version and never declares one of its own', () => {
  const cargo = fs.readFileSync(path.join(PACKAGE_ROOT, 'native', 'Cargo.toml'), 'utf8')
  const lines = cargo.split(/\r?\n/u)
  const section = (header, document = lines) => {
    const start = document.findIndex((line) => line.trim() === header)
    if (start === -1) return []
    const next = document.findIndex((line, index) => index > start && /^\[/u.test(line.trim()))
    return document.slice(start + 1, next === -1 ? document.length : next).map((line) => line.trim())
  }
  // `package.json.version` is the single authority; the Cargo workspace repeats it
  // for the worker's `--version` (`test/tui-native.test.mjs` holds the worker to it).
  const declared = section('[workspace.package]').filter((line) => line.startsWith('version'))
  assert.deepEqual(declared, [`version = "${pkg.version}"`])
  // The crate follows the workspace instead of carrying the stale 0.5.4 copy:
  // one inherited version key, and no literal version beside it.
  const packageVersionKeys = section('[package]').filter((line) => /^version(?:\s*=|\.)/u.test(line))
  assert.deepEqual(packageVersionKeys, ['version.workspace = true'])

  // Every member of the workspace inherits the same version: the members drifted
  // together at 0.5.0 (some at 0.5.0-alpha3) while the package shipped 0.5.11.
  const memberPatterns = section('[workspace]')
    .find((line) => line.startsWith('members'))
    .match(/"([^"]+)"/gu)
    .map((quoted) => quoted.slice(1, -1))
  const memberDirectories = memberPatterns.flatMap((pattern) => {
    if (!pattern.endsWith('/*')) return [pattern]
    const directory = path.join(PACKAGE_ROOT, 'native', pattern.slice(0, -2))
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.posix.join(pattern.slice(0, -2), entry.name))
  })
  assert.ok(memberDirectories.length >= 12, `expected every workspace member, got ${memberDirectories.join(', ')}`)
  const lock = fs.readFileSync(path.join(PACKAGE_ROOT, 'native', 'Cargo.lock'), 'utf8')
  const rootRustVersion = section('[package]').filter((line) => line.startsWith('rust-version'))
  assert.equal(rootRustVersion.length, 1, 'the worker crate declares its rust-version')
  const names = ['dsh-ops-core']
  for (const member of memberDirectories) {
    const memberLines = fs.readFileSync(path.join(PACKAGE_ROOT, 'native', member, 'Cargo.toml'), 'utf8').split(/\r?\n/u)
    const memberVersionKeys = section('[package]', memberLines).filter((line) => line.startsWith('version'))
    assert.deepEqual(memberVersionKeys, ['version.workspace = true'], `${member} must inherit its version`)
    assert.deepEqual(
      section('[package]', memberLines).filter((line) => line.startsWith('rust-version')),
      rootRustVersion,
      `${member} must keep the workspace rust-version`,
    )
    names.push(section('[package]', memberLines).find((line) => line.startsWith('name')).slice('name = "'.length, -1))
  }
  for (const name of names) {
    const block = lock.split('[[package]]').find((entry) => entry.includes(`name = "${name}"`))
    assert.ok(block !== undefined && block.includes(`version = "${pkg.version}"`), `Cargo.lock must lock ${name} at ${pkg.version}`)
  }
})

await test('$schema is an absolute URI matching the pinned manifest version', () => {
  assert.match(raw.$schema, /^https:\/\/raw\.githubusercontent\.com\/T-Auto\/dsh-std\/[0-9a-f]{40}\//)
  assert.match(raw.$schema, /dsh-plugin-0\.15\.schema\.json$/)
})

await test('the manifest keeps contributions extension-only and leaves the platform list to the Host', () => {
  // DSH 0.3 registers only its own contribution kinds; an `x-` key is an author
  // extension with no reader in the running host, so no OPS behaviour may depend
  // on one. A key without the prefix would claim a contract the host ignores.
  assert.deepEqual(Object.keys(raw.contributes).filter((key) => !key.startsWith('x-')), [])
  // `dsh.bundle.platforms` is omitted on purpose: `os` already admits exactly the
  // three supported platforms, the field cannot express architecture, and a list
  // naming every platform would change nothing. See the manifest boundary section
  // of docs/host-integration.md before adding one.
  assert.equal(Object.hasOwn(pkg.dsh.bundle, 'platforms'), false)
})

await test('declared file tools have routing and other namespaces name owned capabilities', () => {
  const namespaces = raw.contributes['x-tool-namespaces']
  // The policy as a deployment that resolved every rung renders it: a bundled
  // shell is named only when it resolved, and a level left off would hide a
  // declared tool from this check.
  const policy = renderToolingPolicy({
    mounted: true,
    levels: { files: true, bash: true, pwsh: true },
  })

  // Index 0 is the native file namespace.
  const hosted = namespaces[0]
  assert.deepEqual(
    [...hosted.tools].sort(),
    [...NATIVE_FILE_TOOLS].sort(),
    'the native namespace declares the owned file tools and Native result projection',
  )
  assert.equal(hosted.transport, 'in-process')
  for (const tool of hosted.tools) {
    assert.ok(policy.includes(publicToolName(tool)), `the policy never names ${publicToolName(tool)}`)
  }
  // The FastCtx background backend was removed: no namespace may still advertise it.
  assert.equal(namespaces.some((entry) => entry.serverName === 'fastctx' || entry.transport === 'stdio'), false)

  // Additional namespaces describe the shell and scoped PTC/discovery controls.
  // Static inventory is not the model's current prompt or publication authority.
  for (const [offset, entry] of namespaces.slice(1).entries()) {
    const index = offset + 1
    assert.ok(
      Array.isArray(entry.tools) && entry.tools.length > 0,
      `the namespace at index ${index} must declare its tools`,
    )
    for (const tool of entry.tools) {
      assert.ok(CAPABILITIES.some(entry => entry.rawName === tool),
        `the namespace at index ${index} declares an unknown capability: ${tool}`)
    }
  }
})

await test('the namespace inventory covers every owned capability exactly once', () => {
  const namespaces = raw.contributes['x-tool-namespaces']
  assert.deepEqual(namespaces.flatMap(entry => entry.tools).sort(), CAPABILITIES.map(entry => entry.rawName).sort())
  for (const entry of namespaces) {
    assert.equal(entry.serverName, 'dsh-ops')
    assert.equal(entry.transport, 'in-process')
    assert.equal(entry.publicPrefix, TOOL_PREFIX)
  }
})

await test('the declared namespace documents the upstream names and the public prefix', () => {
  const namespace = raw.contributes['x-tool-namespaces'][0]
  // `serverName` stays the bridge's own namespace: it is what the bridge
  // reserves and what this plugin intercepts, not what the model sees.
  assert.equal(namespace.serverName, 'dsh-ops')
  assert.equal(namespace.publicPrefix, TOOL_PREFIX)
  for (const tool of namespace.tools) {
    assert.ok(publicToolName(tool).startsWith(namespace.publicPrefix))
    assert.equal(publicToolName(tool).includes('__'), false, 'the published name carries no bridge vocabulary')
  }
})

await test('the declared prompt sections are the mode rows the policy registers', () => {
  const declared = raw.contributes['x-prompt-sections'].map((section) => section.name)
  const expected = Object.keys(MODE_SECTION_ORDERS).map((suffix) => modeSectionName(suffix))
  assert.deepEqual([...declared].sort(), [...expected].sort())
  // The legacy per-component sections are gone: rows publish routing text under
  // their mode suffix only, and the Minimal row publishes none at all.
  assert.equal(declared.some((name) => ['file', 'shell', 'ptc'].some((legacy) => name === `${TOOLING_SECTION}:${legacy}`)), false)
  assert.equal(declared.includes(`${TOOLING_SECTION}:mode-minimal`), false)
  // The background stub still loads for existing rows but is no longer a declared component.
  assert.equal(raw.contributes['x-components'].some((component) => component.entry === 'dsh-ops/background'), false)
})

await test('the manifest license matches the package and is MIT', () => {
  assert.equal(raw.license, 'MIT')
  assert.equal(pkg.license, raw.license)
  assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, 'LICENSE')))
  assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, 'NOTICE')))
  // FastCtx's license text and attribution are kept for the earlier releases that shipped it.
  assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, 'licenses', 'fastctx', 'LICENSE-APACHE')))
  assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, 'licenses', 'fastctx', 'NOTICE')))
  assert.ok(pkg.files.includes('licenses'), 'the license texts ship in the package')
})

await test('the bundle patch inserts exactly the one row and no removed FastCtx key', async () => {
  const { parse } = await import('yaml')
  const { LEGACY_FASTCTX_KEYS } = await import('../lib/config.js')
  // The bundle declares one patch file and that file inserts one row: the ops-ptc
  // preset is registered at runtime, so it is not a bundle row the user can toggle.
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  const patchFile = path.join(PACKAGE_ROOT, pkg.dsh.bundle.patch)
  assert.ok(fs.existsSync(patchFile), patchFile)
  assert.ok(pkg.files.includes('presets'), 'the runtime preset fragment ships in the package')
  assert.ok(pkg.files.includes('prompts'), 'the batch-call guidance ships in the package')
  const patch = parse(fs.readFileSync(patchFile, 'utf8'))
  const rows = patch.flatMap((entry) => entry.insert ?? [])
  assert.deepEqual(rows.map((row) => row.id), ['dsh-ops'])
  assert.deepEqual(rows.map((row) => row.name), ['dsh-ops'])
  // The legacy rows remain exported modules; they are not inserted into new profiles.
  for (const legacy of ['shell', 'file', 'ptc', 'hide-official', 'background']) {
    assert.equal(rows.some((row) => row.id === `dsh-ops-${legacy}`), false, `${legacy} must not be inserted`)
    assert.equal(rows.some((row) => row.name === `dsh-ops/${legacy}`), false, `${legacy} specifier must not be inserted`)
  }
  for (const row of rows) {
    for (const key of LEGACY_FASTCTX_KEYS) assert.equal(Object.hasOwn(row.config ?? {}, key), false, `${row.name} still writes ${key}`)
  }
  // No entry overrides another bundle's row: the old default-preset override would
  // leave a selected preset dangling whenever this bundle is disabled.
  assert.deepEqual(patch.filter((entry) => entry.id !== undefined), [])
  // Retired component rows are no longer exported: the package root is the only entry.
  for (const legacy of ['shell', 'file', 'ptc', 'hide-official', 'background']) assert.equal(pkg.exports[`./${legacy}`], undefined, legacy)
})

await test('the declared host entry is the shipped module', () => {
  assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, raw.facets.host.entry)))
  assert.equal(pkg.main, raw.facets.host.entry)
})

/** The display contribution the Plugin Manager reads without activating the plugin. */
const display = raw.contributes['x-display'][0]

await test('the card text is translated, not one string repeated across locales', () => {
  const read = (language) => JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'locale', `${language}.json`), 'utf8')).meta
  const english = read('en')
  const chinese = read('zh')
  assert.equal(english.title, display.title, 'the manifest and the English locale must not drift')
  assert.equal(english.title, pkg.name, 'the shared brand title is intentionally not translated')
  assert.equal(chinese.title, english.title)
  assert.notEqual(chinese.description, english.description, 'the Chinese card must not show the English description')
})

await test('the card icon is a self-contained PNG with bounded dimensions', () => {
  const icon = fs.readFileSync(path.join(PACKAGE_ROOT, display.icon))
  assert.equal(display.icon, './docs/assets/icon.png')
  assert.deepEqual(icon.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  assert.equal(icon.toString('ascii', 12, 16), 'IHDR')
  assert.equal(icon.readUInt32BE(16), 256)
  assert.equal(icon.readUInt32BE(20), 256)
  assert.ok(icon.length <= 256 * 1024)
})

await test('the icon and locale documents are shipped in the package whitelist', () => {
  assert.ok(pkg.files.includes('docs/assets/icon.png'))
  assert.ok(pkg.files.includes('locale'))
  assert.ok(pkg.files.includes('lib'))
  for (const file of ['docs/assets/icon.png', 'locale/en.json', 'locale/zh.json']) {
    assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, file)), file)
    const icon = file === 'docs/assets/icon.png'
    assert.equal(fs.statSync(path.join(PACKAGE_ROOT, file)).size <= 256 * 1024, true, file)
    if (icon) assert.deepEqual(fs.readFileSync(path.join(PACKAGE_ROOT, file)).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  for (const localeFile of display.locales) {
    const meta = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, localeFile), 'utf8')).meta
    assert.equal(typeof meta.detail, 'string', `${localeFile} must declare meta.detail`)
    const detailPath = meta.detail.replace(/^\.\//u, '')
    assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, detailPath)), `${detailPath} must exist`)
    assert.ok(pkg.files.includes(detailPath), `${detailPath} must be listed in package.json files`)
  }
  // The removed component rows must not be resurrected as compiled directories.
  for (const legacy of ['shell', 'file', 'ptc', 'hide-official', 'background', 'panel', 'tui', 'discovery',
    'download-guard', 'mode-minimal', 'mode-standard', 'mode-ptc', 'mode-ops-ptc', 'mode-cordis']) {
    assert.equal(fs.existsSync(path.join(PACKAGE_ROOT, 'lib', 'components', legacy)), false, legacy)
  }
})

await test('the display manifest declares the one row, enabled by default', async () => {
  const components = raw.contributes['x-components']
  assert.deepEqual(components.map((component) => component.id), ['dsh-ops'])
  assert.equal(components[0].entry, 'dsh-ops')
  assert.equal(components[0].defaultEnabled, true)
  assert.ok(Array.isArray(components[0].tools) && components[0].tools.length > 0)
  for (const component of ['shell', 'file', 'ptc', 'hide-official', 'background', 'panel', 'tui', 'discovery',
    'download-guard', 'mode-minimal', 'mode-standard', 'mode-ptc', 'mode-ops-ptc', 'mode-cordis']) {
    assert.equal(components.some((entry) => entry.id === `dsh-ops-${component}`), false, `${component} must not be advertised as a row`)
  }
  // The per-feature defaults moved into the bundle config, which the host reads as
  // this row's settings; the display manifest only advertises the row itself.
  const { parse } = await import('yaml')
  const patch = parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8'))
  const config = patch.flatMap((entry) => entry.insert ?? [])[0].config
  for (const feature of ['minimal', 'standard', 'ptc', 'ops-ptc', 'cordis', 'discovery']) assert.equal(config[feature].enabled, true, feature)
  for (const feature of ['panel', 'tui']) assert.equal(config[feature].enabled, false, feature)
})

report('manifest')
