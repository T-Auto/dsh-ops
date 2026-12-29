/**
 * Host modules come from the copy the running host uses (#752).
 *
 * `@deepseek-ai/dsh-scope` tags a context with a module-private
 * `Symbol('dsh.scope')` and keeps ancestry in a module-private `WeakMap`, so a
 * second copy cannot read host contexts: `scopeOf` returns `undefined` and
 * session publication fails its scope check. A profile install can resolve a
 * copy hoisted by another bundle, and a `link:`ed checkout resolves its own.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { assert, test, report, PACKAGE_ROOT, withTempDir } from './lib/harness.mjs'
import { selectModuleSource } from '../lib/host/service.js'

const service = path.join(PACKAGE_ROOT, 'lib', 'host', 'service.js')
const workdir = path.join(PACKAGE_ROOT, 'lib', 'host', 'workdir.js')

function write(root, name, content) {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

/** A minimal package-shaped scope copy that reports its own marker. */
function scopeCopy(root, marker) {
  write(root, 'node_modules/@deepseek-ai/dsh-scope/package.json', JSON.stringify({
    name: '@deepseek-ai/dsh-scope', version: '0.0.0', type: 'module', exports: './index.js',
  }))
  write(root, 'node_modules/@deepseek-ai/dsh-scope/index.js',
    `export const copyMarker = ${JSON.stringify(marker)}\nexport function scopeOf() { return ${JSON.stringify(marker)} }\n`)
}

/** A minimal package-shaped LLM copy that reports its own marker. */
function llmCopy(root, marker) {
  write(root, 'node_modules/@deepseek-ai/dsh-llm/package.json', JSON.stringify({
    name: '@deepseek-ai/dsh-llm', version: '0.0.0', type: 'module', exports: './index.js',
  }))
  write(root, 'node_modules/@deepseek-ai/dsh-llm/index.js',
    `export function createUserMessage(text) { return { marker: ${JSON.stringify(marker)}, text } }\n`)
}

/** A host-shaped entry that reports which scope copy `loadScopes()` loaded. */
function hostEntry(root, target = service) {
  write(root, 'entry.mjs', [
    `import { loadScopes } from ${JSON.stringify(pathToFileURL(target).href)}`,
    'const scopes = await loadScopes()',
    "console.log(typeof scopes.scopeOf === 'function' ? (scopes.copyMarker ?? 'host') : 'none')",
    '',
  ].join('\n'))
  return path.join(root, 'entry.mjs')
}

function run(entry, cwd, dshHome) {
  return spawnSync(process.execPath, [entry], {
    cwd, encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: dshHome },
  })
}

/** Copy the compiled host module closure into a profile-installed package tree. */
function installHost(root) {
  const installed = path.join(root, 'profiles', 'web', 'node_modules', 'dsh-ops', 'lib', 'host')
  fs.mkdirSync(installed, { recursive: true })
  fs.copyFileSync(service, path.join(installed, 'service.js'))
  fs.copyFileSync(workdir, path.join(installed, 'workdir.js'))
  return path.join(installed, 'service.js')
}

await test('a shadowing copy inside the checkout is re-pointed at the host entry', () => {
  const checkout = new URL('../', import.meta.url).href
  assert.equal(selectModuleSource(`${checkout}node_modules/@deepseek-ai/dsh-scope/lib/index.js`,
    'file:///host/scope.js'), 'file:///host/scope.js')
  assert.equal(selectModuleSource('file:///elsewhere/scope.js', 'file:///host/scope.js'),
    'file:///elsewhere/scope.js')
  assert.equal(selectModuleSource(undefined, 'file:///host/scope.js'), 'file:///host/scope.js')
})

await test('without a host entry, a copy inside this checkout yields to the profile layer', () => {
  const checkout = new URL('../', import.meta.url).href
  assert.equal(selectModuleSource(new URL('node_modules/@deepseek-ai/dsh-scope/lib/index.js', checkout).href,
    undefined, 'file:///profile-layer/scope.js'), 'file:///profile-layer/scope.js')
  assert.equal(selectModuleSource('file:///elsewhere/scope.js', undefined, 'file:///profile-layer/scope.js'),
    'file:///elsewhere/scope.js')
  assert.equal(selectModuleSource(undefined, undefined), undefined)
})

await test('the same file under a different spelling keeps the bare URL', () => {
  const bare = path.join(PACKAGE_ROOT, 'node_modules', '@deepseek-ai', 'dsh-scope', 'lib', 'index.js')
  const spelled = pathToFileURL(bare).href.replace('/index.js', '/%69ndex.js')
  assert.notEqual(spelled, pathToFileURL(bare).href)
  assert.equal(selectModuleSource(pathToFileURL(bare).href, spelled), pathToFileURL(bare).href)
})

await test('loadScopes loads the copy the running host entry resolves', () =>
  withTempDir('host-scope-entry', async root => {
    scopeCopy(root, 'host-copy')
    const entry = hostEntry(root)
    const result = run(entry, root, path.join(root, 'empty-home'))
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-copy')
  }))

await test('without a host copy the host layer still loads the bare resolution', () =>
  withTempDir('host-scope-bare', async root => {
    const entry = hostEntry(root)
    const result = run(entry, root, path.join(root, 'empty-home'))
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host')
  }))

await test('an installed profile resolves the host copy over a hoisted one (#752)', () =>
  withTempDir('host-scope-installed', async root => {
    const installed = installHost(root)
    scopeCopy(path.join(root, 'profiles', 'web'), 'hoisted')
    scopeCopy(path.join(root, 'host'), 'host-copy')
    const entry = hostEntry(path.join(root, 'host'), installed)
    const result = run(entry, path.join(root, 'host'), root)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-copy')
  }))

await test('a profile install without a host copy falls back to its profile layer', () =>
  withTempDir('host-scope-profile', async root => {
    const installed = installHost(root)
    scopeCopy(path.join(root, 'profiles', 'web'), 'hoisted')
    scopeCopy(path.join(root, 'profiles', 'desktop'), 'desktop')
    const entry = hostEntry(path.join(root, 'host'), installed)
    const result = run(entry, path.join(root, 'host'), root)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'hoisted')
  }))

await test('loadUserMessage resolves the running host entry LLM copy', () =>
  withTempDir('host-llm-entry', async root => {
    llmCopy(root, 'host-llm')
    write(root, 'entry.mjs', [
      `import { loadUserMessage } from ${JSON.stringify(pathToFileURL(service).href)}`,
      'const create = await loadUserMessage()',
      "console.log(create('hello').marker)",
      '',
    ].join('\n'))
    const result = run(path.join(root, 'entry.mjs'), root, path.join(root, 'empty-home'))
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-llm')
  }))

report('host-scope-source')
