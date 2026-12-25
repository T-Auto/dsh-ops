/** npm source closure: compiled host code and path crates survive packing, without build caches. */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'
import { parseNpmPackReport } from '../scripts/lib/build/util.js'

await test('npm pack includes compiled host code and native sources, never host sources or build caches', () => {
  const started = performance.now()
  const artifact = process.env.DSH_OPS_GATE_TARBALL
  const result = artifact ? { status: 0, stdout: fs.readFileSync(artifact + '.json', 'utf8') } : spawnSync(process.platform === 'win32' ? 'cmd.exe' : 'npm',
    process.platform === 'win32' ? ['/d', '/s', '/c', 'npm.cmd pack --dry-run --json --ignore-scripts'] : ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: PACKAGE_ROOT, encoding: 'utf8', timeout: 270_000 })
  assert.equal(result.status, 0, JSON.stringify({ elapsedMs: Math.round(performance.now() - started),
    signal: result.signal, error: result.error && { code: result.error.code, message: result.error.message },
    stderr: result.stderr, stdoutTail: result.stdout?.slice(-2000) }, null, 2))
  const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  const entry = parseNpmPackReport(result.stdout, 'source closure', manifest)
  if (artifact) assert.equal(entry.filename, path.basename(artifact))
  // Replay the actual report through both npm envelopes, including lifecycle log noise.
  for (const shape of [[entry], { [manifest.name]: entry }]) {
    assert.deepEqual(parseNpmPackReport(`prepack output\n${JSON.stringify(shape)}\n`, 'pack format compatibility', manifest), entry)
  }
  for (const changed of [{ ...entry, name: 'another-package' }, { ...entry, filename: '../outside.tgz' },
    { ...entry, files: [{ path: 'C:outside' }] }, { ...entry, files: [] }]) {
    assert.throws(() => parseNpmPackReport(JSON.stringify([changed]), 'invalid pack metadata', manifest), /invalid npm pack report/u)
  }
  const files = entry.files.map(file => file.path)
  const required = ['lib/ptc/sdk.d.ts', 'lib/index.js', 'lib/policy.js',
    'lib/ui/panel/mount.js', 'lib/ui/panel/collect.js', 'lib/ui/panel/panel.html',
    'lib/ui/tui/mount.js', 'lib/ui/tui/activity.js', 'lib/ui/tui/panel.js',
    'lib/ui/settings/index.js', 'lib/ui/settings/row-form.js', 'lib/ui/settings/row-schema.js',
    'lib/client.js', 'catalogs/ops-tools.json',
    'presets/ops-ptc.patch.yml',
    'lib/settings/merged.js', 'lib/settings/schema.js', 'lib/settings/runtime-host.js',
    'lib/presets/defaults.js', 'lib/presets/builtin.js', 'lib/presets/detect.js', 'lib/publication/replacements.js',
    'lib/publication/native.js', 'lib/projections/native/render.js', 'lib/projections/ptc/schema.js',
    'native/Cargo.toml', 'native/Cargo.lock', 'native/src/lib.rs',
    'native/windows-metadata/Cargo.toml', 'native/windows-metadata/src/lib.rs',
    'native/darwin-metadata/Cargo.toml', 'native/darwin-metadata/src/lib.rs',
    'native/crates/ops-documents/Cargo.toml', 'native/crates/ops-documents/src/lib.rs',
    'native/crates/ops-documents/src/decode.rs', 'native/crates/ops-documents/src/parse.rs',
    'native/crates/ops-documents/src/tests.rs', 'native/crates/ops-documents/src/archive.rs',
    'native/crates/ops-documents/src/xml.rs', 'native/crates/ops-documents/src/docx.rs',
    'native/crates/ops-documents/src/pdf_syntax.rs',
    'native/crates/ops-documents/src/pdf.rs', 'native/crates/ops-documents/src/pdf_text.rs',
    'native/crates/ops-documents/src/pdf_pages.rs',
    'native/crates/ops-documents/src/pdf_container.rs', 'native/crates/ops-documents/src/pdf_container_tests.rs',
    'licenses/documents/THIRD-PARTY-NOTICES.txt']
  for (const name of required) assert.ok(files.includes(name), `missing source-build dependency: ${name}`)
  for (const name of ['lib/host/service.js', 'lib/host/types.js']) assert.ok(files.includes(name), `host resource missing: ${name}`)
  assert.ok(files.includes('lib/integration/index.js'), 'public integration entry missing')
  assert.ok(files.includes('lib/integration/diagnostics.js'), 'public diagnostics entry missing')
  assert.equal(files.some(name => name.startsWith('lib/components/')), false, 'retired component rows must not ship')
  assert.equal(files.some(name => name.startsWith('lib/modes/')), false, 'retired mode forwarders must not ship')
  assert.equal(files.some(name => name.startsWith('lib/file/')), false, 'retired file forwarders must not ship')
  assert.equal(files.some(name => name.startsWith('lib/legacy/')), false, 'retired legacy host must not ship')
  assert.equal(files.some(name => name.startsWith('lib/compat/')), false, 'retired compat forwarders must not ship')
  assert.ok(files.includes('lib/discovery/providers.js'), 'external provider implementation missing')
  assert.equal(files.some(name => name.startsWith('src/')), false, 'host source must not ship beside compiled lib/')
  assert.equal(files.some(name => /^native\/(?:target[^/]*|(?:windows|darwin)-metadata\/target)\//u.test(name)), false)
  const pending = ['native/Cargo.toml'], visited = new Set()
  while (pending.length) {
    const name = pending.pop()
    if (visited.has(name)) continue
    visited.add(name)
    assert.ok(files.includes(name), `unpacked Cargo manifest is missing: ${name}`)
    const manifest = fs.readFileSync(path.join(PACKAGE_ROOT, name), 'utf8')
    const source = path.posix.join(path.posix.dirname(name), 'src/lib.rs')
    assert.ok(files.includes(source), `unpacked crate source is missing: ${source}`)
    for (const match of manifest.matchAll(/\bpath\s*=\s*"([^"]+)"/gu)) {
      const relative = path.posix.normalize(path.posix.join(path.posix.dirname(name), match[1]))
      assert.ok(relative.startsWith('native/'), 'path dependencies stay within the native workspace')
      if (fs.statSync(path.join(PACKAGE_ROOT, relative)).isDirectory()) pending.push(`${relative}/Cargo.toml`)
      else assert.ok(files.includes(relative), `unpacked Cargo path is missing: ${relative}`)
    }
  }
})
report('package-source')
