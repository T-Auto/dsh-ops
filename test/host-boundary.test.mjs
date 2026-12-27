import fs from 'node:fs'
import path from 'node:path'
import { createScope } from '@deepseek-ai/dsh-scope'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { buildToolStepSnapshot, isMissingToolReader, isPtcScopeSync, noteMaskedNames, registerConditional, toolCatalog, toolDefinitions, toolExecutable, toolLookup } from '../lib/host/tool-registry.js'
import { registrationOf, registrationReader } from '../lib/adapter/dsh/registration.js'

const source = path.join(PACKAGE_ROOT, 'src')
const host = path.join(source, 'host')

function sourceFiles(directory) {
  const files = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...sourceFiles(file))
    else if (/\.(?:ts|tsx)$/u.test(entry.name)) files.push(file)
  }
  return files
}

const files = sourceFiles(source)
const hostFiles = files.filter(file => file.startsWith(host + path.sep))

function dshSpecifiers(text) {
  return [...text.matchAll(/['"](@deepseek-ai\/[^'"]+)['"]/gu)].map(match => match[1])
}

const tool = name => ({
  name,
  description: `fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({ name }),
})

await test('host layer exists and exposes only the fixed DSH 0.4 host modules', () => {
  const expected = ['browser.ts', 'policy.ts', 'service.ts', 'tool-definition.ts', 'tool-registry.ts', 'types.ts', 'workdir.ts']
  const actual = fs.readdirSync(host, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort()
  assert.deepEqual(actual, expected)
})

await test('no host layer source carries legacy version or dual-dialect markers', () => {
  const forbidden = /tools-compat|host-floor|runtime-version|runtimeVersion|getDshRuntimeVersion|pluginPackages|dsh-app-boot|isAlpha3Tools|chooseScopeSource|setExecutor|selectBaseRoot|ctx\.root|\balpha2\b|\balpha3\b|Cordis 4\.1|\bdefinitions\s*\(|\bexecutable\s*\(/gu
  const offenders = hostFiles.flatMap(file =>
    [...fs.readFileSync(file, 'utf8').matchAll(forbidden)].map(match => `${path.relative(PACKAGE_ROOT, file)}:${match[0]}`))
  assert.deepEqual(offenders, [])
})

await test('host layer is the only source that imports DSH values runtime-side', () => {
  const offenders = files.filter(file => !file.startsWith(host + path.sep)).flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?['"](@deepseek-ai\/[^'"]+)['"]/gu)]
      .map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[1]}`)
  })
  assert.deepEqual(offenders, [])
})

await test('host layer uses only the fixed DSH 0.4 native host API names', () => {
  const allowed = new Set([
    'cordis', 'cordis-plugin-loader', 'dsh-agent', 'dsh-fs', 'dsh-llm', 'dsh-session', 'dsh-settings',
    'dsh-system-prompt', 'dsh-sandbox-policy', 'dsh-subprocess', 'dsh-typert-protocol', 'dsh-tools', 'dsh-sandbox',
    'dsh-client-ui-plugin-manager', 'dsh-client-ui-slots', 'dsh-atomic-write', 'dsh-tool-registry-ptc',
    'dsh-tool-registry-native', 'dsh-working-directory', 'dsh-scope', 'dsh-client-ui-primitives', 'dsh-api-gateway',
    'dsh-client-locale', 'dsh-client-ui-renderer', 'dsh-config-editor', 'dsh-typert-registry',
  ])
  const offenders = hostFiles.flatMap(file =>
    dshSpecifiers(fs.readFileSync(file, 'utf8'))
      .map(spec => spec.slice('@deepseek-ai/'.length).split('/')[0])
      .filter(name => !allowed.has(name))
      .map(name => `${path.relative(PACKAGE_ROOT, file)} -> @deepseek-ai/${name}`))
  assert.deepEqual(offenders, [])
})

await test('host layer does not introduce legacy root double reads', () => {
  const offenders = hostFiles.flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(/ctx\.root\b|\(ctx as \{ root\?: unknown \}\)\.root|Cordis 4\.1/gu)]
      .map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[0]}`)
  })
  assert.deepEqual(offenders, [])
})

await test('only the light DSH 0.4 wire adapters live in adapter and the host layer is consumed by product source', () => {
  const adapter = path.join(source, 'adapter', 'dsh')
  assert.deepEqual(fs.readdirSync(adapter, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort(),
    ['ptc-sdk.ts', 'registration.ts'], 'the adapter is a small rc wire seam, not the retired heavy adapter')
  for (const name of ['ptc-sdk.ts', 'registration.ts']) {
    const text = fs.readFileSync(path.join(adapter, name), 'utf8')
    assert.match(text, /It is deliberately NOT a place for heavy interfaces or behavioral rewrites/u, `${name} states the growth boundary`)
    assert.match(text, /do not (?:grow this file|extend)/u, `${name} forbids extending the adapter for heavy changes`)
  }
  const outside = files.filter(file => !file.startsWith(host + path.sep))
  assert.ok(outside.some(file => /from ['"][^'"]*host(?:\/|\.js)/u.test(fs.readFileSync(file, 'utf8'))), 'host layer needs source consumers')
  for (const name of ['tool-registry', 'service', 'types', 'browser']) {
    assert.ok(outside.some(file => fs.readFileSync(file, 'utf8').includes(`host/${name}.js`)), `host/${name}.js needs a source consumer`)
  }
})

await test('no source outside host imports DSH values or retired adapter symbols', () => {
  const offenders = files.filter(file => !file.startsWith(host + path.sep)).flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?['"](@deepseek-ai\/[^'"]+)['"]/gu)]
      .map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[1]}`)
  })
  const legacy = files.flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(/isAlpha3Tools|tools-compat|host-floor|runtime-version|runtimeVersion|getDshRuntimeVersion|pluginPackages|ctx\.root|selectBaseRoot/gu)].map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[0]}`)
  })
  assert.deepEqual(offenders, [])
  assert.deepEqual(legacy, [])
})

await test('no source probes or reports the running host version', () => {
  // Preset registration loads the host's patch parser through app-boot; that
  // product feature is allowed to name the package but must never probe a version.
  const appBootResolver = path.join(source, 'presets', 'ops-ptc', 'register.ts')
  const forbidden = /runtimeVersion|getDshRuntimeVersion|pluginPackages|dsh-app-boot/gu
  const offenders = files.filter(file => file !== appBootResolver).flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(forbidden)].map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[0]}`)
  })
  assert.deepEqual(offenders, [])
  const resolver = fs.readFileSync(appBootResolver, 'utf8')
  assert.doesNotMatch(resolver, /runtimeVersion|getDshRuntimeVersion|pluginPackages/gu)
  assert.doesNotMatch(resolver, /import\(\s*['"]@deepseek-ai\/dsh-app-boot['"]\s*\)/gu,
    'host boot is resolved through the host anchor, never a literal bare import')
})

await test('isPtcScopeSync follows the selected registry root', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const agent = { id: 'scope-ptc', session: { id: 'scope-ptc', header: { cwd: process.cwd() } } }
    agent.ctx = createScope(ctx, agent).ctx
    assert.equal(isPtcScopeSync(tools, agent), false, 'the native root is not a PTC root')
    assert.equal(isPtcScopeSync(tools, undefined), false)
    const ptcRoot = { renderSdk: () => '', register: () => () => {}, include: () => () => {}, get: () => undefined, getAll: () => [] }
    let removeRoot
    await agent.ctx.plugin({ inject: ['tools'], apply(inner) { removeRoot = inner.tools.setRoot(ptcRoot) } })
    assert.equal(isPtcScopeSync(tools, agent), true, 'a PTC root is detected from the selected scope')
    assert.equal(isPtcScopeSync(tools, undefined), false, 'another scope keeps its own root')
    removeRoot()
    assert.equal(isPtcScopeSync(tools, agent), false, 'removing the root clears the answer')
  } finally { await shutdown(ctx) }
})

await test('noteMaskedNames projects the mask of one scope from a captured step', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const a = { id: 'mask-a', session: { id: 'mask-a', header: { cwd: process.cwd() } } }
    const b = { id: 'mask-b', session: { id: 'mask-b', header: { cwd: process.cwd() } } }
    a.ctx = createScope(ctx, a).ctx
    b.ctx = createScope(ctx, b).ctx
    await a.ctx.plugin({ inject: ['tools'], apply(inner) { inner.tools.register(tool('masked_tool')) } })
    await b.ctx.plugin({ inject: ['tools'], apply(inner) { inner.tools.register(tool('masked_tool')) } })
    const stepA = buildToolStepSnapshot(tools, a)
    const stepB = buildToolStepSnapshot(tools, b)
    assert.deepEqual(toolDefinitions(tools, a, stepA).map(item => item.name), ['masked_tool'])
    noteMaskedNames(tools, a, ['masked_tool'])
    assert.deepEqual(toolDefinitions(tools, a, stepA), [], 'the masked scope follows its own decision')
    assert.deepEqual(toolDefinitions(tools, b, stepB).map(item => item.name), ['masked_tool'], 'another scope is unaffected')
    noteMaskedNames(tools, a, [])
    assert.deepEqual(toolDefinitions(tools, a, stepA).map(item => item.name), ['masked_tool'])
  } finally { await shutdown(ctx) }
})

await test('registerConditional gates admission through the host inclusion view', async () => {
  const { ctx, tools } = await bootHost()
  try {
    const a = { id: 'cond-a', session: { id: 'cond-a', header: { cwd: process.cwd() } } }
    const b = { id: 'cond-b', session: { id: 'cond-b', header: { cwd: process.cwd() } } }
    a.ctx = createScope(ctx, a).ctx
    b.ctx = createScope(ctx, b).ctx
    let active = false
    let undo
    await a.ctx.plugin({ inject: ['tools'], apply(inner) {
      undo = registerConditional(inner.tools, tool('conditional_tool'), {
        whenSync: scope => scope === a && active && isPtcScopeSync(tools, scope) === false,
      })
    } })
    assert.equal(toolLookup(tools, 'conditional_tool', a)?.name, 'conditional_tool', 'registration identity stays readable')
    assert.equal(toolExecutable(tools, 'conditional_tool', a), undefined, 'an unselected tool is not admitted')
    assert.equal(toolExecutable(tools, 'conditional_tool', b), undefined, 'a sibling scope never sees it')
    active = true
    assert.equal(toolExecutable(tools, 'conditional_tool', a)?.name, 'conditional_tool')
    assert.equal(toolDefinitions(tools, b).some(item => item.name === 'conditional_tool'), false)
    undo()
    assert.equal(toolLookup(tools, 'conditional_tool', a), undefined)
  } finally { await shutdown(ctx) }
})

await test('catalog readers require the 0.3 root view and never dispatch to legacy readers', () => {
  assert.throws(() => toolCatalog({}), error => isMissingToolReader(error))
  assert.throws(() => toolCatalog({ getAll() { throw new Error('offline') } }), /offline/u)
  assert.throws(() => toolCatalog({ definitions: () => [] }), error => isMissingToolReader(error))
  const definition = tool('catalog_tool')
  assert.deepEqual(toolCatalog({ getAll: () => [definition] }), [definition])
  assert.deepEqual(toolCatalog({ registrations: { getAll: () => [definition] }, getAll: () => [] }), [],
    'the catalog reads the root view, not the registration view')
  assert.deepEqual(toolDefinitions({ getAll: () => [definition] }), [definition])
  assert.throws(() => toolDefinitions({ definitions: () => [definition] }), error => isMissingToolReader(error))
  assert.throws(() => toolLookup({ get: () => definition }, 'catalog_tool'), error => isMissingToolReader(error))
  assert.throws(() => toolExecutable({ executable: () => definition }, 'catalog_tool'), error => isMissingToolReader(error))
})

await test('the light registration adapter follows both rc lookup spellings without owning registry logic', () => {
  const definition = tool('adapter_tool')
  for (const key of ['getRegistration', 'registered']) {
    const scope = { id: key }
    const host = {
      [key](name, view) { return this === host && name === 'adapter_tool' && view === scope ? definition : undefined },
    }
    const read = registrationReader(host)
    assert.equal(typeof read, 'function')
    assert.equal(read('adapter_tool', scope), definition)
    assert.equal(registrationOf(host, 'missing', scope), undefined)
    assert.equal(registrationOf({}, 'adapter_tool', scope), undefined)
  }
  const calls = []
  const both = {
    getRegistration(name) { calls.push('getRegistration'); return name === 'adapter_tool' ? definition : undefined },
    registered() { calls.push('registered'); return undefined },
  }
  assert.equal(registrationOf(both, 'adapter_tool', { id: 'both' }), definition)
  assert.deepEqual(calls, ['getRegistration'], 'the rc.1 spelling is preferred when both members exist')
})

report('host-boundary')
