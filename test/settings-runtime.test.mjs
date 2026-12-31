/** Runtime controls cross the real host gateway; installers are never invoked by this suite. */
import fs from 'node:fs'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Registry from '@deepseek-ai/dsh-typert-registry'
import Gateway from '@deepseek-ai/dsh-api-gateway'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { NIUBASH_PIN } from '../lib/cli/niubash-payload.js'
import { RuntimeActions } from '../lib/settings/runtime-actions.js'
import { gitBashCandidates } from '../lib/shells/manager.js'
import { RUNTIME_DESCRIPTORS } from '../lib/settings/runtime-contract.js'
import { runtimeProcessRunner, mountRuntimeSettings } from '../lib/settings/runtime-host.js'
import { assert, test, report, TEST_HOME } from './lib/harness.mjs'
import { ownerPeer } from './lib/peer.mjs'
const active = () => new AbortController().signal
const fixture = label => { const home = path.join(TEST_HOME, label); fs.mkdirSync(home, { recursive: true }); return { DSH_HOME: home } }
const success = async () => ({ started: true, exitCode: 0, signal: null })
function managed(env, version, owned = true) {
  const directory = path.join(env.DSH_HOME, 'dsh-ops/shells/bash', version)
  fs.mkdirSync(path.join(directory, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(directory, 'bin/bash.exe'), 'fixture')
  if (owned) fs.writeFileSync(path.join(directory, '.provisioned.json'), JSON.stringify({ schemaVersion: 1, name: 'bash', version, sha256: 'a'.repeat(64) }))
  return directory
}
function options(label, extra = {}) { return { env: fixture(label), platform: 'win32', arch: 'x64', run: success, ...extra } }

await test('runtime previews never start a process and unknown/unavailable actions stay refused', async () => {
  let calls = 0
  const service = new RuntimeActions(options('previews', { run: async () => { calls++; return success() } }))
  const plan = service.plan('install-bash')
  assert.equal(plan.available, true)
  assert.match(plan.details.join(' '), /SHA-256/)
  assert.equal(calls, 0)
  assert.equal(service.plan('remove-bash').available, false)
  assert.throws(() => service.plan('command'), /Expected one of/)
  assert.throws(() => service.select({ source: 'system' }), /Expected one of/)
  const unsupported = new RuntimeActions(options('posix', { platform: 'linux' }))
  assert.equal(unsupported.plan('install-bash').available, false)
  assert.equal(unsupported.plan('upgrade-pwsh').available, false)
  assert.equal((await service.execute('unknown', active())).effectState, 'none')
  assert.equal(calls, 0)
})
await test('install progress measures only the active plan’s private download and cleans it up', async () => {
  let pending, temp, launch
  const opts = options('bytes')
  opts.run = runtimeProcessRunner({ spawn(spec) {
    launch = spec
    return { done: new Promise(resolve => { pending = resolve }) }
  } }, opts.env)
  const service = new RuntimeActions(opts), plan = service.plan('install-bash')
  assert.equal(plan.installHome, opts.env.DSH_HOME)
  assert.equal(service.installProgress(plan.id), null)
  const execution = service.execute(plan.id, active())
  try {
    temp = launch.env.TEMP
    assert.ok(temp && path.isAbsolute(temp))
    assert.equal(launch.env.TMPDIR, temp); assert.equal(launch.env.TMP, temp)
    assert.equal(service.installProgress(plan.id), null)
    const scratch = fs.mkdtempSync(path.join(temp, 'dsh-ops-niubash-'))
    const file = path.join(scratch, NIUBASH_PIN.archive)
    fs.writeFileSync(file, 'part')
    assert.deepEqual(service.installProgress(plan.id), { bytes: 4, total: NIUBASH_PIN.archiveBytes })
    fs.appendFileSync(file, 'more')
    assert.equal(service.installProgress(plan.id).bytes, 8)
    assert.equal(service.installProgress(service.plan('install-bash').id), null)
  } finally { pending({ exitCode: 1, signal: null }); await execution }
  assert.equal(service.installProgress(plan.id), null)
  assert.equal(fs.existsSync(temp), false)
})
await test('a reviewed install uses the fixed absolute CLI and a one-use plan', async () => {
  const calls = []
  const service = new RuntimeActions(options('fixed-install', { run: async (argv, signal) => { calls.push({ argv, signal }); return success() } }))
  const plan = service.plan('install-bash')
  const result = await service.execute(plan.id, active())
  assert.equal(result.status, 'completed')
  assert.equal(result.effectState, 'applied')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].argv[0], process.execPath)
  assert.ok(path.isAbsolute(calls[0].argv[1]))
  assert.deepEqual(calls[0].argv.slice(2), ['bash-runtime', 'install'])
  assert.equal((await service.execute(plan.id, active())).status, 'stale')
  assert.equal(calls.length, 1)
})
await test('changed inventory and expired previews cannot install or remove anything', async () => {
  let now = 10, calls = 0
  const opts = options('stale-plan', { now: () => now, run: async () => { calls++; return success() } })
  const service = new RuntimeActions(opts)
  const install = service.plan('install-bash')
  const custom = managed(opts.env, 'custom', false)
  assert.equal((await service.execute(install.id, active())).status, 'stale')
  assert.equal(service.plan('install-bash').available, false)
  assert.match(service.plan('install-bash').reason, /Unowned/)
  const old = managed(opts.env, '1.0.0')
  const removal = service.plan('remove-bash')
  now += 600_001
  assert.equal((await service.execute(removal.id, active())).status, 'stale')
  assert.ok(fs.existsSync(old)); assert.ok(fs.existsSync(custom)); assert.equal(calls, 0)
})
await test('reviewed removal deletes only managed receipt-owned directories', async () => {
  const opts = options('remove-reviewed'), service = new RuntimeActions(opts)
  const owned = managed(opts.env, '1.0.0'), unowned = managed(opts.env, 'user-copy', false)
  const plan = service.plan('remove-bash')
  assert.ok(plan.details.some(line => line.includes(owned)))
  assert.ok(plan.details.some(line => line.includes('Keep unowned directory')))
  assert.ok(fs.existsSync(owned))
  const result = await service.execute(plan.id, active())
  assert.equal(result.status, 'completed')
  assert.equal(fs.existsSync(owned), false)
  assert.ok(fs.existsSync(path.join(unowned, 'bin/bash.exe')))
})
await test('pre-cancel does not spawn; component disposal cancels and awaits running work', async () => {
  let started = 0, settled = false
  const service = new RuntimeActions(options('cancel', { run: async (_argv, signal) => {
    started++
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    settled = true
    return { started: true, exitCode: null, signal: 'aborted' }
  } }))
  const controller = new AbortController(); controller.abort()
  assert.equal((await service.execute(service.plan('install-bash').id, controller.signal)).status, 'cancelled')
  assert.equal(started, 0)
  const pending = service.execute(service.plan('install-bash').id, active())
  assert.equal(started, 1)
  assert.equal((await service.execute(service.plan('install-bash').id, active())).status, 'busy')
  await service.dispose()
  assert.equal(settled, true)
  const result = await pending
  assert.equal(result.status, 'cancelled'); assert.equal(result.effectState, 'unknown')
})
await test('PowerShell upgrade uses the standard fixed WinGet plan and preserves failure facts', async () => {
  const opts = options('pwsh'), binary = path.join(opts.env.DSH_HOME, 'Microsoft/WindowsApps/winget.exe')
  fs.mkdirSync(path.dirname(binary), { recursive: true }); fs.writeFileSync(binary, 'not executed')
  opts.env.LOCALAPPDATA = opts.env.DSH_HOME
  let argv
  opts.run = async value => { argv = value; return { started: true, exitCode: -1978335189, signal: null } }
  const service = new RuntimeActions(opts), plan = service.plan('upgrade-pwsh')
  assert.match(plan.details.join(' '), /Restart DSH/)
  assert.match(plan.details.join(' '), /pwshPath/)
  const result = await service.execute(plan.id, active())
  assert.deepEqual(argv, [binary, 'install', '--id', 'Microsoft.PowerShell', '--exact', '--source', 'winget', '--installer-type', 'wix'])
  assert.equal(result.status, 'no-update'); assert.equal(result.effectState, 'none')
})
await test('real gateway validates exact named inputs before action and withdraws the scoped definitions', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  let calls = 0
  try {
    // rc.5 loads the gateway only once `remoteAccess` is present: the Host's own
    // policy hook is what admits or refuses every non-owner Remote call. These
    // fixture calls are owner-level, so the hook always allows.
    ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) })
    await ctx.plugin(Registry); await ctx.plugin(Gateway, {})
    const service = new RuntimeActions(options('gateway', { run: async () => { calls++; return success() } }))
    const fiber = await ctx.plugin({ inject: ['typert'], apply(inner) {
      inner.provide('opsSettings', service)
      inner.typert.register({ package: 'dsh-ops', face: 'host', schemas: [], model: { services: [], events: [], objects: [] }, invocations: RUNTIME_DESCRIPTORS })
      inner.effect(() => () => service.dispose())
    } })
    // rc.5 requires every `invoke` to name the Peer it speaks for; this fixture
    // is the Host itself, so the Peer is an owner with no live client stream.
    const peer = ownerPeer(ctx, active())
    const invoke = (method, args) => ctx.typertGateway.invoke({ namespace: 'opsSettings', method, args, peer })
    await assert.rejects(invoke('plan', { action: 'command' }), /failed boundary validation/)
    await assert.rejects(invoke('plan', { action: 'install-bash', command: 'arbitrary' }), /unexpected/)
    await assert.rejects(invoke('execute', { id: 'not-a-plan' }), /failed boundary validation/)
    await assert.rejects(invoke('installProgress', { id: 'bad' }), /failed boundary validation/)
    await assert.rejects(invoke('installProgress', { id: 'a'.repeat(36), path: 'other' }), /unexpected/)
    assert.equal(await invoke('installProgress', { id: 'a'.repeat(36) }), null)
    // The selection is one strict object; the legacy bare string and stray keys are refused.
    await assert.rejects(invoke('select', { source: 'niubash' }), /args fields do not match the descriptor/)
    await assert.rejects(invoke('select', { selection: { source: 'niubash', path: 'x' } }), /failed boundary validation/)
    const plan = await invoke('plan', { action: 'install-bash' })
    assert.equal(calls, 0)
    assert.equal((await invoke('execute', { id: plan.id })).status, 'completed')
    assert.equal(calls, 1)
    await fiber.dispose()
    await assert.rejects(invoke('snapshot', {}), /withdrawn/)
  } finally { await ctx.fiber.dispose() }
})
await test('actual host subprocess runs an absolute child and scrubs ambient DSH values', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  try {
    await ctx.plugin(Subprocess, {})
    const env = fixture('real-subprocess'), runner = runtimeProcessRunner(ctx.subprocess, env)
    const script = path.join(env.DSH_HOME, 'child.cjs'), output = path.join(env.DSH_HOME, 'child.json')
    fs.writeFileSync(script, `require('node:fs').writeFileSync(process.argv[2], JSON.stringify({home:process.env.DSH_HOME, temp:require('node:os').tmpdir(), secret:process.env.DSH_OPS_SETTINGS_TEST_SECRET}));`)
    const before = process.env.DSH_OPS_SETTINGS_TEST_SECRET
    process.env.DSH_OPS_SETTINGS_TEST_SECRET = 'must-not-forward'
    try {
      const temp = fs.mkdtempSync(path.join(env.DSH_HOME, 'private-'))
      const result = await runner([process.execPath, script, output], active(), temp)
      assert.equal(result.exitCode, 0)
      assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), { home: env.DSH_HOME, temp })
      assert.match((await runner(['relative.exe'], active())).error, /absolute executable/)
    } finally { if (before === undefined) delete process.env.DSH_OPS_SETTINGS_TEST_SECRET; else process.env.DSH_OPS_SETTINGS_TEST_SECRET = before }
  } finally { await ctx.fiber.dispose() }
})
await test('the shell settings seam waits for host services and owns its teardown', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  try {
    const mounted = await ctx.plugin({ apply: mountRuntimeSettings })
    assert.equal(ctx.get('opsSettings'), undefined)
    await ctx.plugin(Registry); await ctx.plugin(Subprocess, {}); await ctx.plugin(Gateway, {})
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(ctx.get('opsSettings'))
    assert.ok(ctx.typert.local.get('opsSettings/plan'))
    await mounted.dispose()
    assert.equal(ctx.get('opsSettings'), undefined)
    assert.equal(ctx.typert.local.get('opsSettings/plan'), undefined)
  } finally { await ctx.fiber.dispose() }
})
await test('managed selection returns an absolute setting and reports restricted-mode incompatibility', () => {
  const opts = options('select-managed'), service = new RuntimeActions(opts)
  const directory = managed(opts.env, '2.56.0.2')
  const selected = service.select({ source: 'git', path: path.join(directory, 'bin/bash.exe') })
  assert.equal(selected.clear, false)
  assert.equal(selected.engine, 'msys')
  assert.equal(selected.file, path.join(directory, 'bin/bash.exe'))
  assert.ok(path.isAbsolute(selected.file))
  assert.match(selected.restriction, /verified|restricted|restricted-mode|MSYS|compatib|msys-2\.0/i)
  assert.deepEqual(service.snapshot().managed.map(entry => entry.version), ['2.56.0.2'])
})
await test('the executor choice is validated by the host, never by the page', () => {
  const opts = options('select-validated'), service = new RuntimeActions(opts)
  const directory = managed(opts.env, '2.56.0.2'), file = path.join(directory, 'bin/bash.exe')
  // The default rung is a removal, not a pinned copy.
  const niubash = service.select({ source: 'niubash' })
  assert.equal(niubash.clear, true)
  assert.equal(niubash.engine, 'niubash')
  assert.match(niubash.detail, /no verified Niubash|Niubash/i)
  // A typed path must be absolute and on disk; a relative one is refused outright.
  assert.throws(() => service.select({ source: 'git', path: 'bin/bash.exe' }), /must be absolute/)
  assert.throws(() => service.select({ source: 'git', path: path.join(directory, 'bin/missing.exe') }), /does not exist/)
  // Omitting the path takes the first detected installation instead of guessing.
  const detected = gitBashCandidates({ env: opts.env, platform: 'win32' })[0]
  if (detected !== undefined) assert.equal(service.select({ source: 'git' }).file, path.resolve(detected))
  // `path` beside the packaged rung is a caller mistake, not something to ignore.
  assert.throws(() => service.select({ source: 'niubash', path: file }), /path applies only to the git source/)
})
await test('the snapshot reports every mode resolution and one shared executor', () => {
  const opts = options('snapshot-modes'), directory = managed(opts.env, '2.56.0.2')
  const file = path.join(directory, 'bin/bash.exe')
  const modeIds = ['minimal', 'standard', 'ptc', 'ops-ptc', 'cordis']
  const configured = new RuntimeActions({ ...opts, config: () => Object.fromEntries(modeIds.map(id => [id, { bashPath: file }])) })
  const snapshot = configured.snapshot()
  assert.deepEqual(snapshot.modes.map(mode => mode.id), modeIds)
  assert.ok(snapshot.modes.every(mode => mode.file === file && mode.engine === 'msys' && mode.source === 'config'))
  assert.equal(snapshot.bash?.file, file)
  // A disagreement is not flattened into a single answer.
  const split = new RuntimeActions({ ...opts, config: () => ({ minimal: { bashPath: file }, standard: { bashPath: path.join(directory, 'bin/sh.exe') } }) })
  assert.equal(split.snapshot().bash, undefined)
  // Nothing configured: every mode answers from the deployment's own payload, or says it is missing.
  const empty = new RuntimeActions({ ...opts, config: () => ({}) }).snapshot()
  assert.deepEqual(empty.modes.map(mode => mode.id), modeIds)
  assert.ok(empty.bash !== undefined)
  assert.ok(['niubash', 'none'].includes(empty.bash.engine))
  if (empty.bash.engine === 'none') assert.match(empty.bash.detail, /Niubash/i)
})
await test('the install preview names the pinned Niubash bytes it will actually fetch', () => {
  const plan = new RuntimeActions(options('preview-niubash')).plan('install-bash')
  assert.equal(plan.available, true)
  const details = plan.details.join('\n')
  assert.ok(details.includes(NIUBASH_PIN.url), 'the preview names the pinned release asset URL')
  assert.ok(details.includes(`Version: ${NIUBASH_PIN.upstreamVersion}; bytes: ${NIUBASH_PIN.archiveBytes}; SHA-256: ${NIUBASH_PIN.archiveSha256}`),
    'the preview names the pinned version, byte count and digest')
  assert.match(plan.details.join('\n'), /shells[\\/]niubash/)
  // A POSIX host keeps its own Bash and has no pinned payload to install.
  const posix = new RuntimeActions(options('preview-posix', { platform: 'linux', arch: 'x64' })).plan('install-bash')
  assert.equal(posix.available, false)
  assert.match(posix.reason, /Windows x64/)
})
await test('installer failures never report applied effects without successful startup', async () => {
  for (const [label, facts, effect] of [
    ['missing', { started: false, exitCode: 0, signal: null, error: 'could not spawn' }, 'none'],
    ['partial', { started: true, exitCode: 2, signal: null }, 'unknown'],
  ]) {
    const service = new RuntimeActions(options(label, { run: async () => facts }))
    const result = await service.execute(service.plan('install-bash').id, active())
    assert.equal(result.status, 'failed')
    assert.equal(result.effectState, effect)
  }
})
await test('the installed wizard RPCs generate a layered catalog through the owner gateway', async () => {
  const ctx = new Context(); ctx.logger.level = 0
  const file = 'gateway-catalog.json', absolute = path.join(TEST_HOME, file)
  const item = id => ({ id, name: id, description: 'Fixture', kind: 'host', target: id })
  fs.writeFileSync(absolute, JSON.stringify({ version: 2, tools: [item('manual')] }))
  const refreshed = [], wrote = []
  let calls = 0
  try {
    ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) })
    ctx.provide('settings', { async update(namespace, value) { wrote.push({ namespace, value }) } })
    ctx.provide('llm', { listProviders: () => [{ id: 'p' }], listModels: async () => [{ id: 'm' }],
      async *stream(options) {
        calls++
        if (options.tools?.[0]?.name === 'ops_submit_and_check_catalog') {
          const batch = JSON.parse(options.messages[0].content[0].text.split('\n').at(-1))
          yield { type: 'block-end', block: { type: 'tool-call', name: 'ops_submit_and_check_catalog', arguments: JSON.stringify({ entries: batch.map(tool => ({ index: tool.index, name: 'Fresh', description: 'Fresh tool.' })) }) } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        } else {
          yield { type: 'text-delta', text: JSON.stringify({ groups: [], flat: ['fresh'] }) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      } })
    ctx.provide('tools', { getAll: () => [{ name: 'fresh' }] })
    ctx.on('dsh-ops/catalog-saved', path => refreshed.push(path))
    await ctx.plugin(Registry); await ctx.plugin(Subprocess, {}); await ctx.plugin(Gateway, {})
    await ctx.plugin({ apply: inner => mountRuntimeSettings(inner, { config: () => ({ 'ops-ptc': { toolIndexFile: file } }) }) })
    await new Promise(resolve => setImmediate(resolve))
    const peer = ownerPeer(ctx, active())
    const invoke = (method, args) => ctx.typertGateway.invoke({ namespace: 'opsSettings', method, args, peer })
    const result = await invoke('wizardRun', { choice: { provider: 'p', model: 'm' } })
    assert.equal(result.status, 'written', JSON.stringify(result))
    assert.equal(result.file, file)
    assert.equal(result.groups, 0)
    assert.equal(calls, 2)
    assert.deepEqual(refreshed, [absolute])
    const saved = JSON.parse(fs.readFileSync(absolute))
    assert.equal(saved.version, 3)
    assert.deepEqual(saved.tools.map(entry => entry.target), ['fresh'])
    const pins = await invoke('wizardPins', {})
    assert.equal(pins.configured, true, JSON.stringify(pins))
    assert.deepEqual(pins.entries.map(row => row.target), ['fresh'])
    assert.deepEqual(pins.pinned, [])
    const updated = await invoke('wizardSetPins', { request: { revision: pins.revision, pinned: ['fresh'] } })
    assert.deepEqual(updated.pinned, ['fresh'])
    assert.deepEqual(wrote, [{ namespace: 'dsh-ops', value: { 'ops-ptc': { pinnedHostTools: ['fresh'] } } }])
  } finally { await ctx.fiber.dispose() }
})
report('settings-runtime')