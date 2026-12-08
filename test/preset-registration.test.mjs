/**
 * The ops-ptc preset is a runtime registration, not a bundle row.
 *
 * The host registry is the only owner of preset declarations, so this suite
 * drives the real registration module against a stubbed `agentPresets` service:
 * the fragment must yield the full host preset, disposal must release it, one
 * root must never register twice, and a broken fragment must only warn.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { assert, PACKAGE_ROOT, report, test, waitFor, withTempDir } from './lib/harness.mjs'
import { componentProfile } from './lib/component-profile.mjs'
import { shutdown } from './lib/host.mjs'
import {
  FRAGMENT_FILE,
  PRESET_ID,
  PRESET_PLUGIN,
  appBootAnchors,
  definitionFromPatches,
  readOpsPtcDefinition,
  registerOpsPtcPreset,
  resolveAppBoot,
  withCompactionConfig,
  withPersonaSuffix,
} from '../lib/presets/ops-ptc/register.js'
import {
  MAX_PERSONA_SUFFIX_BYTES,
  MAX_PERSONA_SUFFIX_LINES,
  resolveModeConfig,
} from '../lib/presets/config.js'

const boot = await import('@deepseek-ai/dsh-app-boot')

/** Write a fake `@deepseek-ai/dsh-app-boot` package under one node_modules tree. */
function fakeAppBoot(nodeModules, marker) {
  const dir = path.join(nodeModules, '@deepseek-ai', 'dsh-app-boot')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-app-boot', version: '0.0.0-fixture', type: 'module', main: 'index.js',
  }))
  fs.writeFileSync(path.join(dir, 'index.js'), `export const fixture = ${JSON.stringify(marker)}\nexport function loadOverlayPatches() { return [] }\n`)
  return path.join(dir, 'index.js')
}

/**
 * Copy the compiled registration module into a profile-like install tree that
 * carries no `@deepseek-ai` dependency of its own — the real failing layout.
 * @param {string} dir - the fixture root.
 * @returns {string} the installed `register.js` path.
 */
function installedDshOps(dir) {
  const packageDir = path.join(dir, 'installation', 'node_modules', 'dsh-ops')
  for (const relative of ['package.json', 'lib/adapter/dsh/host.js', 'lib/presets/ops-ptc/register.js']) {
    fs.mkdirSync(path.join(packageDir, path.dirname(relative)), { recursive: true })
    fs.copyFileSync(path.join(PACKAGE_ROOT, relative), path.join(packageDir, relative))
  }
  return path.join(packageDir, 'lib', 'presets', 'ops-ptc', 'register.js')
}

/**
 * A host tree that owns its boot package, reached through a bin symlink exactly
 * like the published `bin/dsh` → `lib/bin.js`.
 * @param {string} dir - the fixture root.
 * @returns {{entry: string, index: string, linked: boolean}} the anchor and the real package file.
 */
function fakeHost(dir) {
  const host = path.join(dir, 'host')
  fs.mkdirSync(path.join(host, 'lib'), { recursive: true })
  const real = path.join(host, 'lib', 'bin.js')
  fs.writeFileSync(real, '')
  const index = fakeAppBoot(path.join(host, 'node_modules'), 'host-entry')
  const linkDir = path.join(dir, 'bin')
  fs.mkdirSync(linkDir, { recursive: true })
  const link = path.join(linkDir, 'dsh')
  try {
    fs.symlinkSync(path.relative(linkDir, real), link)
    return { entry: link, index, linked: true }
  } catch {
    // Windows without symlink rights: the same fallback, anchored on the real file.
    return { entry: real, index, linked: false }
  }
}

await test('the running host copy resolves from the checkout before any fallback', async () => {
  const resolved = await resolveAppBoot()
  assert.ok(resolved !== undefined)
  assert.match(resolved.file, /@deepseek-ai[\\/]dsh-app-boot/)
  assert.equal(typeof resolved.load, 'function')
  const anchors = appBootAnchors()
  assert.match(anchors[0], /register\.js$/, 'the installed copy is always tried first')
})

/**
 * A registry double: records the definition, answers with a counting disposer,
 * and exposes the `config`/`defaultId` pair the default switch reads.
 * @param {string} [selected] - the already-saved `selectedDefault`, if any.
 * @returns {object} the registry double with its recorded state.
 */
function stubRegistry(selected) {
  const state = { definitions: [], disposed: 0, fail: undefined, selected, updates: [], order: [] }
  return {
    state,
    config: { default: 'standard', selectedDefault: { get: () => state.selected } },
    get defaultId() { return state.selected ?? 'standard' },
    register(definition) {
      state.definitions.push(definition)
      state.order.push('register')
      if (state.fail !== undefined) return Promise.reject(state.fail)
      return Promise.resolve(async () => { state.disposed += 1 })
    },
  }
}

/**
 * A settings-service double: records each update and applies the volatile write
 * to the registry state, exactly as the host hot-applies it.
 * @param {object} registry - the registry the written default belongs to.
 * @param {Error} [fail] - make the write reject, for the failure path.
 * @returns {object} the settings service.
 */
function stubSettings(registry, fail) {
  return {
    async update(namespace, patch) {
      registry.state.updates.push({ namespace, patch: { ...patch } })
      registry.state.order.push('default')
      if (fail !== undefined) throw fail
      if (typeof patch.selectedDefault === 'string') registry.state.selected = patch.selectedDefault
    },
  }
}

/**
 * A context double that plays both the row root and the injected child.
 * @param {object} registry - the service the injected context exposes as `agentPresets`.
 * @param {object|null} [settings] - the service exposed as `settings`; defaults to a recording writer.
 * @returns {object} the stub root plus its recorded calls.
 */
function stubRoot(registry, settings) {
  const events = { inject: [], effects: [] }
  const services = { agentPresets: registry, settings: settings === undefined ? stubSettings(registry) : settings }
  const root = {
    logger: { warn: () => {} },
    inject(deps, callback) {
      events.inject.push(deps)
      callback(root)
    },
    get(name) {
      return services[name]
    },
    effect(callback, label) {
      const cleanup = callback()
      events.effects.push({ label, cleanup })
      return () => {}
    },
  }
  return { root, events }
}

await test('the shipped fragment resolves from the built module and yields the host preset', () => {
  assert.equal(PRESET_ID, 'ops-ptc')
  assert.equal(PRESET_PLUGIN, '@deepseek-ai/dsh-agent-preset')
  assert.equal(FRAGMENT_FILE, path.join(PACKAGE_ROOT, 'presets', 'ops-ptc.patch.yml'))
  assert.ok(fs.existsSync(FRAGMENT_FILE), 'the fragment ships beside the compiled module')
})

await test('a root registers the compact ops-ptc definition through the host preset registry', async () => {
  const registry = stubRegistry()
  const { root } = stubRoot(registry)
  registerOpsPtcPreset(root)
  await waitFor(() => registry.state.definitions.length === 1, { what: 'the ops-ptc registration' })
  const definition = registry.state.definitions[0]
  assert.equal(definition.id, 'ops-ptc')
  assert.equal(definition.order, 6)
  assert.equal(definition.name, 'OPS (PTC)')
  assert.deepEqual(definition.plugins.map(plugin => plugin.id).sort(), ['agent-instructions', 'persona', 'time-context', 'tool-executor-ptc'].sort())
  const names = definition.plugins.map(plugin => plugin.name)
  assert.ok(names.includes('@deepseek-ai/dsh-tool-executor-ptc'), 'the PTC executor row is present')
  assert.equal(definition.plugins.some(plugin => plugin.id === 'tool-bash'), false, 'shell plugins are not part of the compact preset')
})

await test('the preset fragment is parsed by the host loader, not by this plugin', async () => {
  const definition = await readOpsPtcDefinition({}, { logger: { warn: () => {} } })
  assert.ok(definition !== undefined)
  assert.equal(definition.id, 'ops-ptc')
})

await test('disposing the injected fiber releases the registration', async () => {
  const registry = stubRegistry()
  const { root, events } = stubRoot(registry)
  registerOpsPtcPreset(root)
  await waitFor(() => registry.state.definitions.length === 1, { what: 'the ops-ptc registration' })
  const effect = events.effects.find(entry => entry.label === 'dsh-ops: ops-ptc preset')
  assert.ok(effect !== undefined, 'the registration is owned by a tracked effect')
  await effect.cleanup()
  await waitFor(() => registry.state.disposed === 1, { what: 'the released registration' })
})

await test('the real Cordis fiber owns the registration, the action and the release', async () => {
  const ctx = new Context()
  ctx.logger.level = 0
  const registry = stubRegistry()
  ctx.provide('agentPresets', registry)
  ctx.provide('settings', stubSettings(registry))
  const preset = registerOpsPtcPreset(ctx)
  await waitFor(() => registry.state.definitions.length === 1, { what: 'the real injection' })
  assert.equal(registry.state.definitions[0].id, 'ops-ptc')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(registry.state.updates, [], 'the real fiber never writes the default preset on its own')
  const answer = await preset.applyDefault()
  assert.equal(answer.status, 'applied')
  assert.equal(registry.state.selected, 'ops-ptc')
  assert.deepEqual(registry.state.order, ['register', 'default'])
  await ctx.fiber.dispose()
  await waitFor(() => registry.state.disposed === 1, { what: 'the fiber disposal to release the preset' })
  await waitFor(() => registry.state.selected === 'standard', { what: 'the stranded default restored on unload' })
  assert.deepEqual(registry.state.updates, [
    { namespace: 'agent-preset-registry', patch: { selectedDefault: 'ops-ptc' } },
    { namespace: 'agent-preset-registry', patch: { selectedDefault: 'standard' } },
  ], 'a disposal writes the host default back exactly once')
})

await test('one injected activation never registers the preset twice', async () => {
  const registry = stubRegistry()
  const { root } = stubRoot(registry)
  registerOpsPtcPreset(root)
  registerOpsPtcPreset(root)
  await waitFor(() => registry.state.definitions.length === 1, { what: 'the ops-ptc registration' })
  await new Promise(resolve => setImmediate(resolve))
  // The Loader reuses the row context across a remount, so the guard lives on
  // the injected activation; a repeated call on the same one stays a no-op.
  assert.equal(registry.state.definitions.length, 1, 'one registration per activation')
})

/** Wait for a registration to settle, then confirm nothing else writes the default. */
async function settle(registry) {
  await waitFor(() => registry.state.definitions.length === 1, { what: 'the ops-ptc registration' })
  await new Promise(resolve => setImmediate(resolve))
}

await test('registering the preset never writes the default preset', async () => {
  const registry = stubRegistry('ptc')
  const { root } = stubRoot(registry)
  registerOpsPtcPreset(root)
  await settle(registry)
  assert.deepEqual(registry.state.updates, [], 'an activation is not an operator action')
  assert.equal(registry.defaultId, 'ptc', 'the operator default is untouched')
})

await test('the action makes OPS (PTC) the default preset once', async () => {
  const registry = stubRegistry('ptc')
  const { root } = stubRoot(registry)
  const preset = registerOpsPtcPreset(root)
  await settle(registry)
  const first = await preset.applyDefault()
  assert.equal(first.status, 'applied')
  assert.equal(first.defaultPreset, 'ops-ptc')
  assert.deepEqual(registry.state.updates, [{ namespace: 'agent-preset-registry', patch: { selectedDefault: 'ops-ptc' } }])
  assert.deepEqual(registry.state.order, ['register', 'default'], 'the preset is registered before the default changes')
  const second = await preset.applyDefault()
  assert.equal(second.status, 'no-update')
  assert.equal(registry.state.updates.length, 1, 'pressing again writes nothing')
})

await test('the action reports unavailable when no preset is registered', async () => {
  // The minimal root still carries the Context capability every row owns: the
  // unload lease (#928) registers through it even when nothing is registered.
  const preset = registerOpsPtcPreset({ inject() {}, effect() { return () => {} } })
  const answer = await preset.applyDefault()
  assert.equal(answer.status, 'unavailable')
  assert.match(answer.message, /not registered/)
})

await test('the action reports a missing settings service', async () => {
  const registry = stubRegistry()
  const { root } = stubRoot(registry, {})
  const preset = registerOpsPtcPreset(root)
  await settle(registry)
  const answer = await preset.applyDefault()
  assert.equal(answer.status, 'failed')
  assert.match(answer.message, /settings service is unavailable/)
  assert.equal(registry.defaultId, 'standard')
})

await test('the action reports a rejected settings write and leaves the default unchanged', async () => {
  const registry = stubRegistry()
  const warnings = []
  const { root } = stubRoot(registry, stubSettings(registry, new Error('denied')))
  const preset = registerOpsPtcPreset(root, { warn: message => warnings.push(message) })
  await settle(registry)
  const answer = await preset.applyDefault()
  assert.equal(answer.status, 'failed')
  assert.match(answer.message, /cannot persist the default agent preset: denied/)
  assert.equal(registry.defaultId, 'standard')
  assert.match(warnings[0] ?? '', /dsh-ops: cannot persist the default agent preset: denied\./)
})

await test('a failed registration leaves the default alone and the action unavailable', async () => {
  const registry = stubRegistry()
  registry.state.fail = new Error('activation failed')
  const { root } = stubRoot(registry)
  const preset = registerOpsPtcPreset(root, { warn: () => {} })
  await waitFor(() => registry.state.definitions.length === 1, { what: 'the failed registration attempt' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(registry.state.updates, [], 'a missing preset must never become the default')
  const answer = await preset.applyDefault()
  assert.equal(answer.status, 'unavailable')
  assert.equal(registry.defaultId, 'standard')
})

await test('teardown releases the preset but keeps the operator default', async () => {
  const registry = stubRegistry('ptc')
  const { root, events } = stubRoot(registry)
  registerOpsPtcPreset(root)
  await settle(registry)
  const effect = events.effects.find(entry => entry.label === 'dsh-ops: ops-ptc preset')
  await effect.cleanup()
  assert.equal(registry.state.disposed, 1, 'the registration is released')
  assert.deepEqual(registry.state.updates, [], 'an unload never rewrites the default')
  assert.equal(registry.defaultId, 'ptc')
})

await test('a deployment without the preset registry is left alone', async () => {
  const { root, events } = stubRoot({ composedPreset: () => undefined })
  registerOpsPtcPreset(root)
  assert.equal(events.inject.length, 1)
  // The row still owns its unload lease (#928), but without a registration it
  // never served anything, and the lease cleanup writes nothing.
  assert.deepEqual(events.effects.map(entry => entry.label), ['dsh-ops: ops-ptc preset default lease'])
  await events.effects[0].cleanup()
})

await test('a missing fragment only warns; it never throws into apply', async () => {
  const warnings = []
  const definition = await readOpsPtcDefinition({ file: path.join(PACKAGE_ROOT, 'presets', 'missing.patch.yml'), warn: message => warnings.push(message) },
    { logger: { warn: () => {} } })
  assert.equal(definition, undefined)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /cannot read the ops-ptc preset fragment/)
})

await test('a malformed fragment only warns; it never throws into apply', async () => {
  await withTempDir('preset-registration', async dir => {
    const file = path.join(dir, 'broken.patch.yml')
    fs.writeFileSync(file, 'not-a-list: true\n')
    const warnings = []
    const definition = await readOpsPtcDefinition({ file, warn: message => warnings.push(message) }, { logger: { warn: () => {} } })
    assert.equal(definition, undefined)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /cannot read the ops-ptc preset fragment/)
  })
})

await test('a fragment without the preset row warns instead of registering something else', async () => {
  const warnings = []
  const load = () => [{ insert: [{ id: 'preset-other', name: PRESET_PLUGIN, config: { id: 'other', plugins: [] } }] }]
  const definition = await readOpsPtcDefinition({ load, warn: message => warnings.push(message) }, { logger: { warn: () => {} } })
  assert.equal(definition, undefined)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /declares no ops-ptc preset/)
  assert.throws(() => definitionFromPatches([{ insert: [{ name: PRESET_PLUGIN, config: { id: PRESET_ID, plugins: [] } }] }]),
    /declares no child plugins/)
})

await test('a rejected registration promise only warns', async () => {
  const registry = stubRegistry()
  registry.state.fail = new Error('activation failed')
  const warnings = []
  const { root } = stubRoot(registry)
  registerOpsPtcPreset(root, { load: boot.loadOverlayPatches, warn: message => warnings.push(message) })
  await waitFor(() => warnings.length === 1, { what: 'the registration failure warning' })
  assert.match(warnings[0], /cannot register the ops-ptc agent preset: activation failed/)
})

await test('a live Loader activation, remount and disable leave the default preset alone', async () => {
  const current = fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8')
  const fixture = componentProfile('preset-registration-loader', current)
  const host = await fixture.boot('linux')
  const registry = stubRegistry('ptc')
  try {
    // The row mounts before the services exist, exactly like a profile whose
    // settings/preset rows activate after the bundle row: the injection is what
    // starts the registration.
    host.ctx.provide('agentPresets', registry)
    host.ctx.provide('settings', stubSettings(registry))
    await waitFor(() => registry.state.definitions.some(definition => definition.id === PRESET_ID)
      && registry.state.definitions.some(definition => definition.id === PRESET_ID), { what: 'the runtime PTC registrations in a live Loader tree' })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(registry.state.updates.length, 0, 'an activation never writes the default preset')

    // Saving an ordinary row switch remounts the fiber from the same entry.
    fs.writeFileSync(fixture.profile.patchPath, JSON.stringify([{ id: 'dsh-ops', config: { panel: { enabled: true } } }]))
    await host.refresh()
    await waitFor(() => registry.state.definitions.filter(definition => definition.id === PRESET_ID).length === 2
      && registry.state.definitions.filter(definition => definition.id === PRESET_ID).length === 2, { what: 'the replacement activations' })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(registry.state.updates.length, 0, 'a remount never rewrites the default')

    // Disabling the row releases the registration and still leaves the default alone.
    fs.writeFileSync(fixture.profile.patchPath, JSON.stringify([{ id: 'dsh-ops', config: { panel: { enabled: true } }, disabled: true }]))
    await host.refresh()
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(registry.state.updates.length, 0, 'a disable never rewrites the default')
    assert.equal(registry.state.selected, 'ptc', 'the operator default survives the whole cycle')
  } finally { await shutdown(host.ctx) }
})

await test('the host entry anchor resolves app-boot when the install does not hoist it', async () => {
  await withTempDir('preset-registration-layout', async dir => {
    const registerFile = installedDshOps(dir)
    const host = fakeHost(dir)
    const installed = await import(pathToFileURL(registerFile).href)
    assert.equal(await installed.resolveAppBoot(path.join(dir, 'missing', 'host.js')), undefined,
      'the installed tree alone cannot see the host package')
    // The published bin is a symlink: anchored on it, require resolves from the
    // bin directory and misses the host package. That is the bug this fallback fixes.
    if (host.linked) {
      assert.throws(() => createRequire(host.entry).resolve('@deepseek-ai/dsh-app-boot'),
        /MODULE_NOT_FOUND|Cannot find module/)
    }
    const resolved = await installed.resolveAppBoot(host.entry)
    assert.ok(resolved !== undefined, 'the host entry anchor finds the host copy')
    assert.equal(fs.realpathSync(resolved.file), fs.realpathSync(host.index))
    assert.deepEqual(resolved.load('dsh-ops', 'ignored'), [])
  })
})

await test('a hoisted profile copy is used before any host fallback', async () => {
  await withTempDir('preset-registration-hoist', async dir => {
    const registerFile = installedDshOps(dir)
    const hoisted = fakeAppBoot(path.join(dir, 'installation', 'node_modules'), 'hoisted')
    const installed = await import(pathToFileURL(registerFile).href)
    const resolved = await installed.resolveAppBoot(path.join(dir, 'missing', 'host.js'))
    assert.ok(resolved !== undefined)
    assert.equal(fs.realpathSync(resolved.file), fs.realpathSync(hoisted), 'the first anchor wins when the profile hoists the package')
  })
})

await test('an unresolvable host package only warns; it never throws into apply', async () => {
  await withTempDir('preset-registration-unresolved', async dir => {
    const installed = await import(pathToFileURL(installedDshOps(dir)).href)
    const warnings = []
    const definition = await installed.readOpsPtcDefinition(
      { hostEntry: path.join(dir, 'missing', 'host.js'), warn: message => warnings.push(message) },
      { logger: { warn: () => {} } },
    )
    assert.equal(definition, undefined)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /cannot resolve @deepseek-ai\/dsh-app-boot/)
  })
})

await test('personaSuffix reaches the registered persona row while unconfigured leaves upstream untouched', async () => {
  const custom = stubRegistry()
  registerOpsPtcPreset(stubRoot(custom).root, {}, { personaSuffix: '1. Batch reads.\n2. Prefer OPS.' })
  await settle(custom)
  const definition = custom.state.definitions[0]
  const persona = definition.plugins.find(plugin => plugin.id === 'persona')
  assert.ok(persona !== undefined, 'the compact preset keeps its persona row')
  assert.equal(persona.config.prefix, 'You are a coding agent powered by the {{model}} model.')
  assert.equal(persona.config.suffix, '1. Batch reads.\n2. Prefer OPS.')
  assert.deepEqual(definition.plugins.map(plugin => plugin.id).sort(),
    ['agent-instructions', 'persona', 'time-context', 'tool-executor-ptc'].sort(),
    'merging personaSuffix keeps the exact compact plugin set')

  const untouched = stubRegistry()
  registerOpsPtcPreset(stubRoot(untouched).root)
  await settle(untouched)
  const defaultDef = untouched.state.definitions[0]
  const defaultPersona = defaultDef.plugins.find(plugin => plugin.id === 'persona')
  assert.equal(Object.hasOwn(defaultPersona.config, 'suffix'), false,
    'an unconfigured row must not inject a suffix key')
  assert.deepEqual(defaultDef.plugins.map(plugin => plugin.id).sort(),
    ['agent-instructions', 'persona', 'time-context', 'tool-executor-ptc'].sort())
})

await test('withPersonaSuffix copies rows, preserves existing suffix and avoids mutating the parse', () => {
  const fresh = [{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'Base.' } }]
  const added = withPersonaSuffix(fresh, 'Rule 1')
  assert.deepEqual(fresh[0].config, { prefix: 'Base.' }, 'parsed row is never mutated')
  assert.notEqual(added[0], fresh[0])
  assert.deepEqual(added[0].config, { prefix: 'Base.', suffix: 'Rule 1' })

  const existing = [{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'Base.', suffix: 'Existing.\n' } }]
  const appended = withPersonaSuffix(existing, 'Added.')
  assert.equal(existing[0].config.suffix, 'Existing.\n')
  assert.equal(appended[0].config.suffix, 'Existing.\n\nAdded.')
  assert.equal(withPersonaSuffix(fresh, undefined), fresh, 'undefined leaves the list untouched')
})

await test('compaction overrides opt in the upstream compaction group without mutating parsed rows', async () => {
  const both = stubRegistry()
  registerOpsPtcPreset(stubRoot(both).root, {}, { compactionThresholdRatio: 0.25, compactionRetries: 1 })
  await settle(both)
  const bothDef = both.state.definitions[0]
  assert.deepEqual(bothDef.plugins.map(plugin => plugin.id).sort(),
    ['agent-instructions', 'compaction', 'persona', 'time-context', 'tool-executor-ptc'].sort())
  const group = bothDef.plugins.find(plugin => plugin.id === 'compaction')
  assert.equal(group.group, true)
  assert.deepEqual(group.isolate, { compaction: true, toolResultPruner: true })
  assert.deepEqual(group.config.map(child => child.id), ['compaction-basic', 'command-compact', 'tool-result-pruner'])
  const basic = group.config.find(child => child.id === 'compaction-basic')
  assert.deepEqual(basic.config, { thresholdRatio: 0.25, compactionRetries: 1 })

  const ratioOnly = stubRegistry()
  registerOpsPtcPreset(stubRoot(ratioOnly).root, {}, { compactionThresholdRatio: 0.3 })
  await settle(ratioOnly)
  const ratioBasic = ratioOnly.state.definitions[0].plugins
    .find(plugin => plugin.id === 'compaction').config
    .find(child => child.id === 'compaction-basic')
  assert.deepEqual(ratioBasic.config, { thresholdRatio: 0.3 })
  assert.equal(Object.hasOwn(ratioBasic.config, 'compactionRetries'), false)

  const retriesOnly = stubRegistry()
  registerOpsPtcPreset(stubRoot(retriesOnly).root, {}, { compactionRetries: 2 })
  await settle(retriesOnly)
  const retriesBasic = retriesOnly.state.definitions[0].plugins
    .find(plugin => plugin.id === 'compaction').config
    .find(child => child.id === 'compaction-basic')
  assert.deepEqual(retriesBasic.config, { compactionRetries: 2 })
  assert.equal(Object.hasOwn(retriesBasic.config, 'thresholdRatio'), false)
})

await test('withCompactionConfig copies group and child rows cleanly across nested and top-level shapes', () => {
  const sibling = { id: 'tool-result-pruner', name: '@deepseek-ai/dsh-compaction-tool-result-pruner', config: { thresholdChars: 8192 } }
  const basic = { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' }
  const nested = [{ id: 'compaction', name: 'cordis:group', group: true, config: [basic, sibling] }]
  const mergedNested = withCompactionConfig(nested, { thresholdRatio: 0.25 })
  assert.equal(Object.hasOwn(basic, 'config'), false, 'original child row is untouched')
  assert.notEqual(mergedNested[0], nested[0])
  assert.notEqual(mergedNested[0].config[0], basic)
  assert.equal(mergedNested[0].config[1], sibling, 'sibling rows keep identity')
  assert.deepEqual(mergedNested[0].config[0].config, { thresholdRatio: 0.25 })

  const topLevel = [{ id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', config: { maxTokens: 4096 } }]
  const mergedTop = withCompactionConfig(topLevel, { compactionRetries: 3 })
  assert.deepEqual(topLevel[0].config, { maxTokens: 4096 })
  assert.deepEqual(mergedTop[0].config, { maxTokens: 4096, compactionRetries: 3 })
  assert.equal(withCompactionConfig(nested, undefined), nested)
  assert.equal(withCompactionConfig(nested, {}), nested)
})

await test('fragments missing persona or compaction-basic warn without throwing', async () => {
  const warnings = []
  const registry = stubRegistry()
  const minimalLoad = () => [{
    insert: [{
      id: 'preset-ops-ptc',
      name: PRESET_PLUGIN,
      config: {
        id: PRESET_ID,
        plugins: [{ id: 'tool-executor-ptc', name: '@deepseek-ai/dsh-tool-executor-ptc' }],
      },
    }],
  }]
  registerOpsPtcPreset(
    stubRoot(registry).root,
    { load: minimalLoad, warn: message => warnings.push(message) },
    { personaSuffix: 'Rule 1', compactionThresholdRatio: 0.25 },
  )
  await settle(registry)
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /no persona row/)
  assert.match(warnings[1], /no compaction-basic row/)
})

await test('personaSuffix, compactionThresholdRatio and compactionRetries validate bounds and ops-ptc ownership', () => {
  const multiline = '1. Prefer ops_glob/ops_grep\tfirst.\n2. Keep summaries concise — 中文注释.'
  const valid = resolveModeConfig({
    personaSuffix: multiline,
    compactionThresholdRatio: 0.25,
    compactionRetries: 0,
  }, 'ops-ptc')
  assert.equal(valid.personaSuffix, multiline)
  assert.equal(valid.compactionThresholdRatio, 0.25)
  assert.equal(valid.compactionRetries, 0)
  assert.equal(resolveModeConfig({ compactionThresholdRatio: 1 }, 'ops-ptc').compactionThresholdRatio, 1)
  assert.equal(resolveModeConfig({}, 'ops-ptc').personaSuffix, undefined)
  assert.equal(resolveModeConfig({}, 'ops-ptc').compactionThresholdRatio, undefined)
  assert.equal(resolveModeConfig({}, 'ops-ptc').compactionRetries, undefined)

  for (const otherMode of ['minimal', 'standard', 'ptc', 'cordis']) {
    assert.throws(() => resolveModeConfig({ personaSuffix: 'x' }, otherMode), /personaSuffix applies to the ops-ptc row only/)
    assert.throws(() => resolveModeConfig({ compactionThresholdRatio: 0.25 }, otherMode), /compactionThresholdRatio applies to the ops-ptc row only/)
    assert.throws(() => resolveModeConfig({ compactionRetries: 1 }, otherMode), /compactionRetries applies to the ops-ptc row only/)
  }

  for (const bad of ['', '   \n\t  ', 123, null, ['rule']]) {
    assert.throws(() => resolveModeConfig({ personaSuffix: bad }, 'ops-ptc'), /personaSuffix must be a non-empty string/)
  }
  for (const disallowed of ['a\u0000b', 'a\u001bb', 'a\r\nb', 'a\u007fb', 'a\u200bb', 'a\u202eb', 'a\u2028b', 'a\u2029b']) {
    assert.throws(() => resolveModeConfig({ personaSuffix: disallowed }, 'ops-ptc'), /control, format, or line\/paragraph separator/)
  }
  assert.throws(() => resolveModeConfig({ personaSuffix: 'x'.repeat(MAX_PERSONA_SUFFIX_BYTES + 1) }, 'ops-ptc'),
    new RegExp(`at most ${MAX_PERSONA_SUFFIX_BYTES} bytes`))
  assert.throws(() => resolveModeConfig({ personaSuffix: '中'.repeat(Math.floor(MAX_PERSONA_SUFFIX_BYTES / 3) + 1) }, 'ops-ptc'),
    new RegExp(`at most ${MAX_PERSONA_SUFFIX_BYTES} bytes`))
  assert.throws(() => resolveModeConfig({ personaSuffix: Array.from({ length: MAX_PERSONA_SUFFIX_LINES + 1 }, (_, i) => `${i}`).join('\n') }, 'ops-ptc'),
    new RegExp(`at most ${MAX_PERSONA_SUFFIX_LINES} lines`))

  for (const badRatio of [0, -0.1, 1.01, Number.NaN, Number.POSITIVE_INFINITY, '0.25', null]) {
    assert.throws(() => resolveModeConfig({ compactionThresholdRatio: badRatio }, 'ops-ptc'), /compactionThresholdRatio must be a number in \(0, 1\]/)
  }
  for (const badRetries of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null]) {
    assert.throws(() => resolveModeConfig({ compactionRetries: badRetries }, 'ops-ptc'), /compactionRetries must be a non-negative integer/)
  }
})

report('preset-registration')
