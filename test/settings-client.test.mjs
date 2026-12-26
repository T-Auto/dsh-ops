/** The real host SlotRegistry owns the loaded browser contribution and its teardown. */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import * as Cordis from '@deepseek-ai/cordis'
import { loadRenderer } from './lib/client-renderer.mjs'
import Registry from '@deepseek-ai/dsh-typert-registry'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import { RuntimeActions } from '../lib/settings/runtime-actions.js'
import { SETTINGS_CSS } from '../lib/ui/settings/styles.js'
import { ownerPeer } from './lib/peer.mjs'
import { RUNTIME_DESCRIPTORS } from '../lib/settings/runtime-contract.js'
import { bundleClient } from '../scripts/lib/build/client.mjs'
import { assert, test, report, PACKAGE_ROOT, TEST_HOME, withTempDir } from './lib/harness.mjs'
import { shutdown } from './lib/host.mjs'
const require = createRequire(import.meta.url)
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
globalThis.document = dom.window.document
function capture(file) {
  let definition
  globalThis.window = { __ModuleLoader__: { load: value => { definition = value } } }
  vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file })
  assert.ok(definition); return definition
}
/**
 * Resolve one package's `./client` condition to the file a Client row loads.
 * rc.5 splits these entries into node and browser builds, so the file name is a
 * resolution detail, never a literal the suite may guess.
 * @param {string} name - the package whose Client entry is wanted.
 * @param {string} [variant] - condition to prefer over `default`.
 * @returns {string} absolute path of the entry file.
 */
const clientEntry = (name, variant) => {
  const exported = require(`${name}/package.json`).exports['./client']
  const file = typeof exported === 'string' ? exported : (variant && exported[variant]) || exported.default
  return path.join(PACKAGE_ROOT, 'node_modules', name, file)
}
// The Host supplies this Client entry at runtime; the stub only has to exist so the
// shipped bundle resolves, because this suite never renders. The bundle requests the
// package's `./client` subpath while `dsh.client.inject` keeps the bare package name.
const primitives = { Switch: () => null }
const external = name => name === '@deepseek-ai/cordis' ? Cordis
  : name === '@deepseek-ai/dsh-client-ui-primitives/client' ? primitives
    : require(name)

await test('shipped browser entry stays lazy and binds the one row page plus one detail section to the real host registry', async () => {
  const definition = capture(path.join(PACKAGE_ROOT, 'lib/client.js')), imports = []
  assert.equal(definition.id, 'dsh-ops'); assert.equal(typeof definition.factory, 'function')
  assert.deepEqual(imports, [])
  const plugin = definition.factory(name => { imports.push(name); return external(name) })
  assert.deepEqual([...new Set(imports)].sort(), ['@deepseek-ai/dsh-client-ui-primitives/client', 'react', 'react/jsx-runtime'])
  const Renderer = loadRenderer(capture, clientEntry, external)
  const ctx = new Cordis.Context(); ctx.logger.level = 0
  let dictionaries, disposed = false, calls = 0, markStarted
  const started = new Promise(resolve => { markStarted = resolve })
  try {
    await ctx.plugin(Renderer.SlotRegistry)
    // rc.5 loads the gateway only once `remoteAccess` is present: the Host's own
    // policy hook is what admits or refuses every non-owner Remote call. This
    // fixture drives owner-level calls, so the hook always allows; `whenAccess`
    // installs every gated effect immediately and yields its disposers.
    ctx.provide('remoteAccess', {
      decide: () => ({ kind: 'allow' }),
      whenAccess(_action, callback) {
        const result = callback()
        const stops = typeof result === 'function' ? [result] : [...result]
        return () => { for (const stop of stops.reverse()) stop() }
      },
    })
    await ctx.plugin(Registry); await ctx.plugin(Gateway, {})
    // rc.5 splits the gateway client into node and browser conditionals; the
    // browser build is the one a Client row loads, whichever file name carries it.
    const ClientGateway = capture(clientEntry('@deepseek-ai/dsh-api-gateway', 'browser')).factory(external)
    await ctx.plugin({ inject: ['typert'], apply(inner) {
      const service = new RuntimeActions({ env: { DSH_HOME: path.join(TEST_HOME, 'client-runtime') }, platform: 'win32', arch: 'x64', run: async (_argv, signal) => {
        calls++; markStarted(); await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        return { started: true, exitCode: null, signal: 'aborted' }
      } })
      inner.provide('opsSettings', service)
      inner.typert.register({ package: 'dsh-ops', face: 'host', schemas: [], model: { services: [], events: [], objects: [] }, invocations: RUNTIME_DESCRIPTORS })
      inner.effect(() => () => service.dispose())
      inner.provide('connection', { registerGenerationSource: () => () => {}, start: () => ({ stop() {} }), generation: { getSnapshot: () => undefined, subscribe: () => () => {} }, rpc: {
        open() { throw new Error('No streams in this fixture') },
        async call(prefix, endpoint, payload, signal) {
          assert.equal(prefix, '/api')
          const [namespace, method] = endpoint.split('/')
          // rc.5 requires the Peer each call speaks for; a Client row call is an
          // owner-level call from the in-process bus, not a live remote stream.
          const peer = ownerPeer(ctx, new AbortController().signal)
          return { ok: true, value: await ctx.typertGateway.invoke({ namespace, method, args: payload.args, signal, peer }) }
        },
      } })
    } })
    await ctx.plugin(ClientGateway)
    await ctx.plugin({ inject: ['slots'], apply(inner) {
      inner.provide('locale', { register(namespace, values) { dictionaries = { namespace, values }; return () => { disposed = true } } })
      inner.slots.register({ name: 'root', children: {
        'plugins.row.config': { kind: 'keyed', scope: 'root' },
        'plugins.detail.section': { kind: 'list', scope: 'root' },
      } }, () => null)
    } })
    const fiber = await ctx.plugin(plugin)
    const plan = await ctx.get('remote').opsSettings.plan('install-bash')
    assert.equal(plan.ok, true); assert.equal(calls, 0)
    const controller = new AbortController()
    const execution = ctx.get('remote').opsSettings.execute(plan.value.id, controller.signal)
    await Promise.race([started, execution.then(value => { throw new Error(`Execution ended before spawn: ${JSON.stringify(value)}`) })])
    assert.equal(calls, 1); controller.abort()
    const result = await execution
    assert.equal(result.ok, false); assert.match(result.error.message, /abort/i)
    assert.equal(dictionaries.namespace, 'dshOps')
    assert.deepEqual(Object.keys(dictionaries.values.en).sort(), Object.keys(dictionaries.values.zh).sort())
    assert.deepEqual(ctx.get('slots').entries('plugins.row.config').map(value => value.options.key), ['dsh-ops#dsh-ops'])
    // Two cards: the status/diagnostics card, and the catalog wizard, which costs the
    // operator model quota and therefore may not ride a card that renders everywhere.
    assert.deepEqual(ctx.get('slots').entries('plugins.detail.section').map(value => value.options.id),
      ['dsh-ops.diagnostics', 'dsh-ops.wizard'])
    assert.deepEqual(ctx.get('slots').entries('plugins.detail.section').map(value => value.options.order), [50, 60])
    // The page chrome is the module's own metadata now: the Host's renderer
    // installs `meta().stylesheets` with the record and removes it when the
    // record goes away, so the entry must never write a style element itself.
    assert.deepEqual(Object.keys(definition.meta().stylesheets), ['src/ui/settings/styles.ts'])
    assert.equal(definition.meta().stylesheets['src/ui/settings/styles.ts'].text(), SETTINGS_CSS)
    assert.match(SETTINGS_CSS, /\.ops-settings\s*\{/u)
    assert.equal(document.querySelectorAll('style').length, 0)
    await fiber.dispose()
    assert.equal(ctx.get('slots').entries('plugins.row.config').length, 0)
    assert.equal(ctx.get('slots').entries('plugins.detail.section').length, 0)
    assert.equal(document.querySelectorAll('style').length, 0)
    assert.equal(disposed, true)
  } finally { await shutdown(ctx) }
})

await test('browser bundler rejects Node externals and dynamic imports before writing an entry', () => withTempDir('browser-build-boundaries', async root => {
  const directory = path.join(root, 'lib/ui/settings'); fs.mkdirSync(directory, { recursive: true })
  for (const source of ["import fs from 'node:fs'; export const value=fs", "export async function value(name) { return import(name) }"]) {
    fs.writeFileSync(path.join(directory, 'index.js'), source)
    await assert.rejects(bundleClient(root), /Unsupported browser external|Dynamic browser import/)
    assert.equal(fs.existsSync(path.join(root, 'lib/client.js')), false)
  }
  fs.writeFileSync(path.join(directory, 'index.js'), "import { answer } from './answer.js'; export const value=answer")
  fs.writeFileSync(path.join(directory, 'answer.js'), 'export const answer=42')
  await bundleClient(root)
  const definition = capture(path.join(root, 'lib/client.js'))
  // A bundle without a styles module publishes no stylesheet at all; it must not
  // invent an empty one, which the renderer would install as a blank node.
  assert.equal(definition.meta, undefined)
  const loaded = definition.factory(() => { throw new Error('unexpected external') })
  assert.equal(loaded.value, 42)
}))

await test('browser package declares its client facet and the bundle keeps the single row', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json')))
  assert.equal(pkg.exports['./client'].default, './lib/client.js')
  assert.equal(pkg.dsh.client.platform, 'web')
  // The bundle page reads this bundle's slot entries, so the browser half must be
  // materialized at boot rather than on first use.
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'))
  // The row pages bind the host's native Switch, so the module must be declared.
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-primitives'))
  // The declaration names the bare package; only the bundle's runtime request uses ./client.
  assert.ok(!pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-primitives/client'))
  // The bundle inserts one row named like the package, so the browser half mounts
  // there and no carrier bundle is needed.
  assert.match(fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8'), /- id: dsh-ops\s+name: dsh-ops\s/)
  // The package root is the only component entry; every retired row subpath is gone.
  assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './client', './integration', './locale/*.json', './package.json', './policy', './prompt-injection', './ptc-sdk'])
  for (const component of ['mode-minimal', 'mode-standard', 'mode-ptc', 'mode-ops-ptc', 'mode-cordis', 'file', 'shell', 'panel', 'tui', 'discovery', 'download-guard', 'hide-official', 'ptc', 'background']) {
    assert.equal(pkg.exports[`./${component}`], undefined, component)
  }
})
dom.window.close()
report('settings-client')
