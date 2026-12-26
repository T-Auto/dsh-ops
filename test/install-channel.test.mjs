/**
 * The install-channel contract (#524): the only channel that produces a loadable
 * plugin is the registry tarball, and no lifecycle hook may pretend otherwise.
 *
 * `prepare` runs for a git-hosted dependency after pnpm unpacks it. Adding one
 * would compile `lib/` — only half of what a git install needs — and would make
 * every git install pay for a full TypeScript build while the native worker stays
 * unstaged (`npm run build:ptc` needs cargo). This suite runs the real manifest
 * gate against a copy of the package so the refusal is proven by the shipped
 * validator, not by a re-implementation of its rule.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, PACKAGE_ROOT, report, test, withTempDir } from './lib/harness.mjs'

/** Everything the validator reads: built `lib/`, the gates, payloads and manifests. */
const PUBLISHED = ['lib', 'scripts', 'locale', 'licenses', 'dsh-plugin.json', 'cordis.patch.yml', 'presets',
  'package.json', 'LICENSE', 'NOTICE', 'README.md', 'README.en.md',
  'native/Cargo.toml', 'native/Cargo.lock',
  'native/windows-metadata/Cargo.toml', 'native/darwin-metadata/Cargo.toml',
  ...fs.readdirSync(path.join(PACKAGE_ROOT, 'native', 'crates'))
    .map((name) => `native/crates/${name}/Cargo.toml`),
  'docs/PROVENANCE.md', 'docs/CHANGELOG.md', 'docs/plugin-detail.en.md', 'docs/plugin-detail.zh.md', 'docs/assets/icon.png']

/** Stage a copy of the package the validator can run against, dependencies included. */
function fixture(root) {
  for (const entry of PUBLISHED) {
    const from = path.join(PACKAGE_ROOT, entry)
    fs.mkdirSync(path.dirname(path.join(root, entry)), { recursive: true })
    fs.cpSync(from, path.join(root, entry), { recursive: true })
  }
  fs.symlinkSync(path.join(PACKAGE_ROOT, 'node_modules'), path.join(root, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir')
}

/** Run the shipped gate in the fixture and return its exit code and output. */
function validate(root) {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/validate-manifest.mjs')],
    { cwd: root, encoding: 'utf8', timeout: 90_000 })
  assert.ifError(result.error)
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** Rewrite the fixture's `scripts` block, keeping every other field. */
function withScripts(root, patch) {
  const file = path.join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
  pkg.scripts = { ...pkg.scripts, ...patch }
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2))
}

await test('the manifest gate passes on the shipped package and names no lifecycle hook', () =>
  withTempDir('install-channel-clean', root => {
    fixture(root)
    const result = validate(root)
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /validate-manifest: all \d+ checks passed/u)
  }))

await test('a prepare hook fails the gate, whatever else the tree looks like', () =>
  withTempDir('install-channel-prepare', root => {
    fixture(root)
    withScripts(root, { prepare: 'node scripts/build.mjs' })
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /declares no install-time lifecycle hook/u)
    // The failure has to say which hook it found, or the author cannot tell what to remove.
    assert.match(result.output, /found prepare/u)
  }))

await test('a missing detail document in package.json files fails the gate', () =>
  withTempDir('install-channel-missing-detail', root => {
    fixture(root)
    const file = path.join(root, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
    pkg.files = pkg.files.filter((entry) => entry !== 'docs/plugin-detail.zh.md')
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2))
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /uncovered: docs\/plugin-detail\.zh\.md/u)
  }))

await test('a postinstall hook fails the same check', () =>
  withTempDir('install-channel-postinstall', root => {
    fixture(root)
    withScripts(root, { postinstall: 'node scripts/install-payload.mjs' })
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /found postinstall/u)
  }))

// The check label and the docs say "install-time lifecycle hook", not "prepare or
// postinstall": the rule matches the whole `(pre|post)?(prepare|install)` family. An
// unrelated hook is the case that proves the broader wording — it neither compiles
// `lib/` nor downloads a payload, and is still refused.
await test('an unrelated install-time hook is refused by the same rule', () =>
  withTempDir('install-channel-preinstall', root => {
    fixture(root)
    withScripts(root, { preinstall: 'node scripts/check-toolchain.mjs' })
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /declares no install-time lifecycle hook/u)
    assert.match(result.output, /found preinstall/u)
  }))

/** Rewrite the fixture's Rust workspace manifest, keeping every other line. */
function withCargoManifest(root, edit) {
  const file = path.join(root, 'native', 'Cargo.toml')
  const before = fs.readFileSync(file, 'utf8')
  const after = edit(before)
  assert.notEqual(after, before, 'the fixture edit must change native/Cargo.toml')
  fs.writeFileSync(file, after)
}

/**
 * Replace the `version = "…"` line of one table only, the way Cargo reads it.
 *
 * A document-wide replacement hits the first `version` anywhere: the root
 * `[package]` table's `rust-version` comes before `[workspace.package]`, so the
 * drift would land on the compiler floor and the workspace copy would stay in
 * step. These cases inject the drift into the table the validator reads.
 * @param {string} text - the manifest document.
 * @param {string} header - the exact TOML table header to edit, such as `[workspace.package]`.
 * @param {RegExp} pattern - the line to replace inside that table.
 * @param {string} replacement - the line that takes its place.
 * @returns {string} the rewritten document.
 */
function replaceCargoLine(text, header, pattern, replacement) {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex((line) => line.trim() === header)
  assert.notEqual(start, -1, `native/Cargo.toml has no ${header} table`)
  const end = lines.findIndex((line, index) => index > start && /^\[/u.test(line.trim()))
  const stop = end === -1 ? lines.length : end
  const hit = lines.findIndex((line, index) => index > start && index < stop && pattern.test(line))
  assert.notEqual(hit, -1, `${header} has no line matching ${pattern}`)
  lines[hit] = replacement
  return lines.join('\n')
}

// The version of the Rust workspace follows `package.json.version`, and the
// validator is what holds that copy in step: before it did, `dsh-ops-core` sat at
// 0.5.4 while the package shipped 0.5.11, and the worker's `--version` disagreed
// with `test/tui-native.test.mjs`. Each case below is a way to restore the drift.
await test('a workspace version that differs from package.json fails the manifest gate', () =>
  withTempDir('install-channel-cargo-version', root => {
    fixture(root)
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    withCargoManifest(root, text => replaceCargoLine(
      text, '[workspace.package]', /^version\s*=\s*"[^"]*"$/u, 'version = "0.0.0"'))
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /FAIL native\/Cargo\.toml \[workspace\.package\] version matches package\.json/u)
    assert.match(result.output, /workspace 0\.0\.0 vs package /u)
    assert.ok(result.output.includes(`vs package ${pkg.version}`), result.output)
  }))

await test('a worker crate that declares its own version fails the manifest gate', () =>
  withTempDir('install-channel-cargo-declared', root => {
    fixture(root)
    withCargoManifest(root, text => replaceCargoLine(
      text, '[package]', /^version\s*\.\s*workspace\s*=\s*true$/u, 'version = "0.5.11"'))
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /FAIL the worker crate inherits the workspace version instead of declaring its own/u)
    assert.match(result.output, /\[package\] declares version 0\.5\.11; write version\.workspace = true/u)
  }))

await test('a workspace member that declares its own version fails the manifest gate', () =>
  withTempDir('install-channel-member-declared', root => {
    fixture(root)
    const file = path.join(root, 'native', 'crates', 'ops-files', 'Cargo.toml')
    const before = fs.readFileSync(file, 'utf8')
    const after = before.replace(/^version\.workspace = true$/mu, 'version = "0.5.4"')
    assert.notEqual(after, before, 'the fixture edit must change the member manifest')
    fs.writeFileSync(file, after)
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /FAIL workspace member crates\/ops-files inherits the workspace version instead of declaring its own/u)
    assert.match(result.output, /\[package\] declares version 0\.5\.4; write version\.workspace = true/u)
  }))

await test('a member rust-version that differs from the workspace root fails the manifest gate', () =>
  withTempDir('install-channel-member-rust-version', root => {
    fixture(root)
    const file = path.join(root, 'native', 'windows-metadata', 'Cargo.toml')
    const before = fs.readFileSync(file, 'utf8')
    const after = before.replace(/^rust-version = "[^"]*"$/mu, 'rust-version = "1.80"')
    assert.notEqual(after, before, 'the fixture edit must change the member manifest')
    fs.writeFileSync(file, after)
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /FAIL workspace member windows-metadata rust-version matches the workspace root/u)
    assert.match(result.output, /member "1\.80" vs root /u)
  }))

await test('a lockfile member version that drifts from package.json fails the manifest gate', () =>
  withTempDir('install-channel-lock-drift', root => {
    fixture(root)
    const file = path.join(root, 'native', 'Cargo.lock')
    const before = fs.readFileSync(file, 'utf8')
    const index = before.indexOf('name = "ops-search"')
    assert.ok(index !== -1, 'the fixture lockfile records ops-search')
    const after = before.slice(0, index).concat(before.slice(index).replace(/version = "[^"]*"/u, 'version = "0.5.4"'))
    assert.notEqual(after, before, 'the fixture edit must change the lockfile')
    fs.writeFileSync(file, after)
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /FAIL native\/Cargo\.lock records ops-search at the package version/u)
    assert.match(result.output, /got \["0\.5\.4"\] vs package /u)
  }))

await test('a missing Rust workspace manifest fails the manifest gate', () =>
  withTempDir('install-channel-cargo-missing', root => {
    fixture(root)
    fs.rmSync(path.join(root, 'native', 'Cargo.toml'))
    const result = validate(root)
    assert.equal(result.status, 1, result.output)
    assert.match(result.output, /FAIL native\/Cargo\.toml is readable/u)
  }))

report('install-channel')
