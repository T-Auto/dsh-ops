/**
 * Scope helpers come from the copy the running host uses (#752).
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
import { chooseScopeSource } from '../lib/adapter/dsh/host.js'

const adapter = path.join(PACKAGE_ROOT, 'lib', 'adapter', 'dsh', 'host.js')
/** A minimal package-shaped scope copy that reports its own marker. */
function scopeCopy(root, marker) {
  write(root, 'node_modules/@deepseek-ai/dsh-scope/package.json', JSON.stringify({
    name: '@deepseek-ai/dsh-scope', version: '0.0.0', type: 'module', exports: './index.js',
  }))
  write(root, 'node_modules/@deepseek-ai/dsh-scope/index.js',
    `export const copyMarker = ${JSON.stringify(marker)}\nexport function scopeOf() { return ${JSON.stringify(marker)} }\n`)
}


function write(root, name, content) {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

/** A host-shaped entry that reports which scope copy `loadScopes()` loaded. */
function hostEntry(root) {
  write(root, 'entry.mjs', [
    `import { loadScopes } from ${JSON.stringify(pathToFileURL(adapter).href)}`,
    'const scopes = await loadScopes()',
    "console.log(typeof scopes.scopeOf === 'function' ? (scopes.copyMarker ?? 'host') : 'none')",
    '',
  ].join('\n'))
  return path.join(root, 'entry.mjs')
}

await test('a shadowing copy inside the checkout is re-pointed at the host entry', () => {
  const checkout = new URL('../', import.meta.url).href
  assert.equal(chooseScopeSource(`${checkout}node_modules/@deepseek-ai/dsh-scope/lib/index.js`,
    'file:///host/scope.js'), 'file:///host/scope.js')
  assert.equal(chooseScopeSource('file:///elsewhere/scope.js', 'file:///host/scope.js'),
    'file:///elsewhere/scope.js')
  assert.equal(chooseScopeSource(undefined, 'file:///host/scope.js'), 'file:///host/scope.js')
})

await test('without a host entry, a copy inside this checkout yields to the profile layer', () => {
  const checkout = new URL('../', import.meta.url).href
  assert.equal(chooseScopeSource(new URL('node_modules/@deepseek-ai/dsh-scope/lib/index.js', checkout).href,
    undefined, 'file:///profile-layer/scope.js'), 'file:///profile-layer/scope.js')
  assert.equal(chooseScopeSource('file:///elsewhere/scope.js', undefined, 'file:///profile-layer/scope.js'),
    'file:///elsewhere/scope.js')
  assert.equal(chooseScopeSource(undefined, undefined), undefined)
})

await test('the same file under a different spelling keeps the bare URL', () =>
  withTempDir('host-scope-spelling', async root => {
    const file = path.join(root, 'scope.js')
    fs.writeFileSync(file, '')
    const bare = path.join(PACKAGE_ROOT, 'node_modules', '@deepseek-ai', 'dsh-scope', 'lib', 'index.js')
    const spelled = pathToFileURL(bare).href.replace('/index.js', '/%69ndex.js')
    assert.notEqual(spelled, pathToFileURL(bare).href)
    assert.equal(chooseScopeSource(pathToFileURL(bare).href, spelled), pathToFileURL(bare).href)
  }))

await test('loadScopes loads the copy the running host entry resolves', () =>
  withTempDir('host-scope-entry', async root => {
    scopeCopy(root, 'host-copy')
    const result = spawnSync(process.execPath, [hostEntry(root)], { cwd: root, encoding: 'utf8', timeout: 30_000 })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-copy')
  }))

await test('without a host copy the adapter still loads the bare resolution', () =>
  withTempDir('host-scope-bare', async root => {
    const result = spawnSync(process.execPath, [hostEntry(root)], { cwd: root, encoding: 'utf8', timeout: 30_000 })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host')
  }))

await test('an installed profile resolves the host copy over a hoisted one (#752)', () =>
  withTempDir('host-scope-installed', async root => {
    // The plugin lives in the profile tree, where a bundle can hoist its own copy.
    const installed = path.join(root, 'profiles', 'web', 'node_modules', 'dsh-ops', 'lib', 'adapter', 'dsh', 'host.js')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    fs.copyFileSync(adapter, installed)
    scopeCopy(path.join(root, 'profiles', 'web'), 'hoisted')
    // The running host entry resolves the copy the host process itself uses.
    scopeCopy(path.join(root, 'host'), 'host-copy')
    write(root, 'host/entry.mjs', [
      `import { loadScopes } from ${JSON.stringify(pathToFileURL(installed).href)}`,
      'const scopes = await loadScopes()',
      'console.log(scopes.copyMarker)',
      '',
    ].join('\n'))
    const result = spawnSync(process.execPath, [path.join(root, 'host', 'entry.mjs')],
      { cwd: path.join(root, 'host'), encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: root } })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-copy')
  }))

function llmCopy(root, marker) {
  write(root, 'node_modules/@deepseek-ai/dsh-llm/package.json', JSON.stringify({
    name: '@deepseek-ai/dsh-llm', version: '0.0.0', type: 'module', exports: './index.js',
  }))
  write(root, 'node_modules/@deepseek-ai/dsh-llm/index.js',
    `export const copyMarker = ${JSON.stringify(marker)}\nexport function createUserMessage(msg) { return { id: ${JSON.stringify(marker)}, role: 'user', ...msg } }\n`)
}

await test('a profile-installed dsh-ops without @deepseek-ai/dsh-llm resolves it from the host entry', () =>
  withTempDir('host-llm-installed', async root => {
    const installed = path.join(root, 'profiles', 'desktop', 'node_modules', 'dsh-ops', 'lib', 'adapter', 'dsh', 'host.js')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    fs.copyFileSync(adapter, installed)
    // No @deepseek-ai/dsh-llm inside profiles/desktop: only the running host entry has it.
    llmCopy(path.join(root, 'host'), 'host-llm')
    write(root, 'host/entry.mjs', [
      `import { loadUserMessage } from ${JSON.stringify(pathToFileURL(installed).href)}`,
      'const createUserMessage = await loadUserMessage()',
      "console.log(createUserMessage({ content: [{ type: 'text', text: 'ok' }] }).id)",
      '',
    ].join('\n'))
    const result = spawnSync(process.execPath, [path.join(root, 'host', 'entry.mjs')],
      { cwd: path.join(root, 'host'), encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: root } })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-llm')
  }))

await test('a hoisted @deepseek-ai/dsh-llm in the profile tree yields to the host entry copy', () =>
  withTempDir('host-llm-shadow', async root => {
    const installed = path.join(root, 'profiles', 'web', 'node_modules', 'dsh-ops', 'lib', 'adapter', 'dsh', 'host.js')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    fs.copyFileSync(adapter, installed)
    llmCopy(path.join(root, 'profiles', 'web'), 'hoisted-llm')
    llmCopy(path.join(root, 'host'), 'host-llm')
    write(root, 'host/entry.mjs', [
      `import { loadUserMessage } from ${JSON.stringify(pathToFileURL(installed).href)}`,
      'const createUserMessage = await loadUserMessage()',
      "console.log(createUserMessage({ content: [{ type: 'text', text: 'ok' }] }).id)",
      '',
    ].join('\n'))
    const result = spawnSync(process.execPath, [path.join(root, 'host', 'entry.mjs')],
      { cwd: path.join(root, 'host'), encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: root } })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'host-llm')
  }))

await test('loadUserMessage throws a clear error when no @deepseek-ai/dsh-llm copy exists', () =>
  withTempDir('host-llm-missing', async root => {
    const installed = path.join(root, 'profiles', 'desktop', 'node_modules', 'dsh-ops', 'lib', 'adapter', 'dsh', 'host.js')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    fs.copyFileSync(adapter, installed)
    write(root, 'host/entry.mjs', [
      `import { loadUserMessage } from ${JSON.stringify(pathToFileURL(installed).href)}`,
      'try {',
      '  await loadUserMessage()',
      '  process.exit(2)',
      '} catch (error) {',
      '  console.log(String(error?.message ?? error))',
      '}',
      '',
    ].join('\n'))
    const result = spawnSync(process.execPath, [path.join(root, 'host', 'entry.mjs')],
      { cwd: path.join(root, 'host'), encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: root } })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout.trim(), /The host provides no @deepseek-ai\/dsh-llm to load/)
  }))

await test('batching guidance delivery degrades with a warning when @deepseek-ai/dsh-llm cannot be loaded', () =>
  withTempDir('ptc-guidance-missing-llm', async root => {
    const ptcUrl = pathToFileURL(path.join(PACKAGE_ROOT, 'lib', 'publication', 'ptc.js')).href
    const hostUrl = pathToFileURL(path.join(PACKAGE_ROOT, 'test', 'lib', 'host.mjs')).href
    const executorUrl = pathToFileURL(path.join(PACKAGE_ROOT, 'test', 'lib', 'executor.mjs')).href
    const dshPkg = name => pathToFileURL(path.join(PACKAGE_ROOT, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')).href
    const scopeUrl = dshPkg('dsh-scope')
    const subprocessUrl = dshPkg('dsh-subprocess-local')
    const sandboxUrl = dshPkg('dsh-sandbox-local')
    const fsUrl = dshPkg('dsh-fs-local')
    const nodePtcUrl = dshPkg('dsh-ptc-runtime-node')
    // Resolve hook blocks @deepseek-ai/dsh-llm even from the checkout's node_modules.
    write(root, 'block-llm-loader.mjs', [
      'export async function resolve(specifier, context, nextResolve) {',
      "  if (context.parentURL?.endsWith('/adapter/dsh/host.js') && (specifier === '@deepseek-ai/dsh-llm' || specifier.includes('/@deepseek-ai/dsh-llm/'))) {",
      "    const error = new Error(\"Cannot find package '@deepseek-ai/dsh-llm'\")",
      "    error.code = 'ERR_MODULE_NOT_FOUND'",
      '    throw error',
      '  }',
      '  return nextResolve(specifier, context)',
      '}',
      '',
    ].join('\n'))
    write(root, 'entry.mjs', [
      "import { register } from 'node:module'",
      `const { bootHost, shutdown } = await import(${JSON.stringify(hostUrl)})`,
      `const { selectExecutor } = await import(${JSON.stringify(executorUrl)})`,
      `const { createScope } = await import(${JSON.stringify(scopeUrl)})`,
      `const { default: Subprocess } = await import(${JSON.stringify(subprocessUrl)})`,
      `const { default: Sandbox } = await import(${JSON.stringify(sandboxUrl)})`,
      `const { default: FileSystem } = await import(${JSON.stringify(fsUrl)})`,
      `const { default: NodePtc } = await import(${JSON.stringify(nodePtcUrl)})`,
      `const { mountPtc } = await import(${JSON.stringify(ptcUrl)})`,
      `register(${JSON.stringify(pathToFileURL(path.join(root, 'block-llm-loader.mjs')).href)})`,
      'const warnings = []',
      'const { ctx } = await bootHost({ withWorkingDirectory: true })',
      'const origWarn = ctx.logger.warn.bind(ctx.logger)',
      'ctx.logger.warn = (...args) => { warnings.push(args.map(String).join(" ")); return origWarn(...args) }',
      'try {',
      '  await ctx.plugin(Subprocess); await ctx.plugin(Sandbox); await ctx.plugin(FileSystem); await ctx.plugin(NodePtc)',
      '  ctx.provide("sandboxPolicy", { resolve: () => ({ mode: "danger-full-access", workspaceRoot: process.cwd(), sessionId: "s1" }) })',
      '  const agent = { id: "a1", session: { id: "s1", mode: "danger-full-access", header: { cwd: process.cwd(), agentPreset: "ptc" }, deriveMessages: () => [] } }',
      '  agent.ctx = createScope(ctx, agent).ctx',
      '  await agent.ctx.plugin({ inject: ["tools", "systemPrompt"], apply(inner) { selectExecutor(inner, "ptc") } })',
      '  ctx.provide("agents", { list: () => [agent] })',
      '  mountPtc(ctx, { binaryPath: process.execPath, required: false }, { allows: () => true, batching: true })',
      '  await ctx.serial("agent/created", { agent })',
      '  await new Promise(resolve => setTimeout(resolve, 150))',
      '  const msg = { id: "u1", role: "user", content: [{ type: "text", text: "hi" }] }',
      '  const result = await agent.ctx.waterfall("agent/pre-step", { agent, messages: [msg], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: "fixture", model: "capture" } }, async () => ({ kind: "enter", messages: [msg] }))',
      '  console.log(JSON.stringify({ count: result.messages.length, warnings }))',
      '} finally { await shutdown(ctx) }',
      '',
    ].join('\n'))
    const result = spawnSync(process.execPath, [path.join(root, 'entry.mjs')],
      { cwd: root, encoding: 'utf8', timeout: 30_000, env: { ...process.env, DSH_HOME: root } })
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    const out = JSON.parse(result.stdout.trim())
    assert.equal(out.count, 1)
    assert.ok(out.warnings.some(w => /batching guidance delivery failed/.test(w)), JSON.stringify(out.warnings))
  }))

report('host-scope-source')
