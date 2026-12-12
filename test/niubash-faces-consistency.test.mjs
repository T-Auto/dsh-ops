/**
 * The Niubash face list must match what winuxcmd actually implements (#966, #973).
 *
 * A face the multi-call binary cannot dispatch still becomes an argv0 stub on
 * the prepared PATH: the stub shadows a system command (jq, link) with an entry
 * that only answers "command not found". Two contracts are pinned here: the
 * static list names no unimplemented applet, every generated face dispatches
 * for real inside winuxcmd, and a prepared cache that still carries a stale
 * face is retired and rebuilt instead of being reused (#966 cache upgrade).
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import { NIUBASH_FACES, niubashFacePath } from '../lib/niubash/faces.js'
import { NIUBASH_PIN } from '../lib/cli/niubash-payload.js'

await test('the face list names no applet winuxcmd cannot dispatch', () => {
  // Measured against the frozen payload: winuxcmd answers "command not found"
  // with exit 127 for these, so their argv0 stubs only shadow the system tools.
  assert.equal(NIUBASH_FACES.includes('jq'), false, 'winuxcmd reports command not found: jq; the stub shadows a real system jq')
  assert.equal(NIUBASH_FACES.includes('link'), false, 'winuxcmd reports command not found: link')
})

/** Live-probe base: the staged frozen tree, or the gate-provided fixture. */
const staged = path.join(PACKAGE_ROOT, 'runtime', 'win32-x64', 'niubash')
const base = process.env.DSH_OPS_TEST_NIUBASH ? path.dirname(process.env.DSH_OPS_TEST_NIUBASH) : staged
const winuxcmd = path.join(base, 'winuxcmd', 'usr', 'bin', 'winuxcmd.exe')
const live = process.platform === 'win32' && fs.existsSync(winuxcmd)

await test('every generated face dispatches inside winuxcmd, not to command-not-found', () => {
  if (!live) {
    console.log('  note: no staged winuxcmd on this host; the live probe needs the frozen payload')
    return
  }
  const generated = NIUBASH_FACES.map(niubashFacePath).filter(name => !Object.hasOwn(NIUBASH_PIN.files, name))
  const missing = []
  for (const name of generated) {
    const face = path.basename(name, '.exe')
    const probe = spawnSync(winuxcmd, [face],
      { timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    if (probe.status === 127) missing.push(face)
  }
  assert.deepEqual(missing, [], 'each generated face must be a real winuxcmd applet')
})

await test('a prepared cache carrying a stale face is retired and rebuilt, not reused', () => withTempDir('faces-cache-upgrade', async root => {
  if (!live) {
    console.log('  note: no staged payload on this host; the cache-upgrade probe needs the frozen tree')
    return
  }
  const { prepareNiubashVersion } = await import('../lib/niubash/runtime.js')
  const source = base
  const target = path.join(root, 'prepared')
  await prepareNiubashVersion(source, target)
  const staleFace = path.join(target, 'winuxcmd', 'usr', 'bin', 'jq.exe')
  const winuxcmdCopy = path.join(target, 'winuxcmd', 'usr', 'bin', 'winuxcmd.exe')
  // Simulate a cache written by a face list that still declared jq (#966).
  fs.copyFileSync(winuxcmdCopy, staleFace)
  // Reuse must not bless the stale stub: it shadows the system jq.
  await prepareNiubashVersion(source, target)
  assert.equal(fs.existsSync(staleFace), false, 'a face the list no longer declares must not survive a cache reuse')
}))

await test('the face list carries the applets the frozen winuxcmd implements, not only its original shims', () => {
  // Measured against the frozen payload: `winuxcmd wpm links list` advertises all
  // of these applets, yet the list that generated the prepared PATH omitted them,
  // so wpm/egrep/pgrep were simply absent from a prepared shell (#973).
  const advertised = ['chattr', 'egrep', 'envsubst', 'fgrep', 'getfacl', 'getopt', 'killall', 'ldd',
    'locate', 'logger', 'look', 'lsattr', 'mkgroup', 'mkpasswd', 'namei', 'pgrep', 'pidof', 'pkill',
    'pldd', 'regtool', 'renice', 'updatedb', 'vmstat', 'w', 'whereis', 'wpm']
  const missing = advertised.filter(name => !NIUBASH_FACES.includes(name))
  assert.deepEqual(missing, [], 'an applet the payload implements must get a generated face')
})

await test('the face list is the advertised applet inventory plus the external utility faces', () => {
  if (!live) {
    console.log('  note: no staged winuxcmd on this host; the inventory comparison needs the frozen payload')
    return
  }
  const listing = spawnSync(winuxcmd, ['wpm', 'links', 'list'],
    { timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
  assert.equal(listing.status, 0, `winuxcmd wpm links list failed: ${listing.stderr}`)
  const advertised = listing.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  assert.ok(advertised.length > 100, `expected the whole applet inventory, received ${advertised.length} names`)
  const absent = advertised.filter(name => !NIUBASH_FACES.includes(name))
  assert.deepEqual(absent, [], 'an applet winuxcmd advertises but the face list omits never reaches the prepared PATH (#973)')
  // Only these six may exceed the applet inventory: winuxcmd answers them as
  // dispatch entries rather than named applets, but find -exec and xargs need
  // them as real PATH entries for non-shell callers.
  const extra = NIUBASH_FACES.filter(name => !advertised.includes(name))
  assert.deepEqual([...extra].sort(), ['[', 'env', 'false', 'kill', 'test', 'true'],
    'the face list may only add the external utility faces on top of the applet inventory')
})

await test('the prepared runtime actually runs the applets the list now declares', () => withTempDir('faces-live-commands', async root => {
  if (!live) {
    console.log('  note: no staged payload on this host; the live command probe needs the frozen tree')
    return
  }
  const { prepareNiubashVersion } = await import('../lib/niubash/runtime.js')
  const target = path.join(root, 'prepared')
  await prepareNiubashVersion(base, target)
  const bin = path.join(target, 'winuxcmd', 'usr', 'bin')
  const work = path.join(root, 'work')
  fs.mkdirSync(work)
  fs.writeFileSync(path.join(work, 'allowed.txt'), 'allowed\n')
  // Mirror the plugin's own runtime contract (src/niubash/runtime.ts:152): the
  // payload's bash takes NIU_ROOT/WINUXCMD_PATH/PATH from these variables and
  // ignores an inherited `Path`, so the probe must clear every case variant and
  // name the tree under test — otherwise it silently tests another prepared tree.
  const own = ['PATH', 'NIU_ROOT', 'NIU_SHELL', 'WINUXCMD_PATH', 'NIU_SKIP_WINUXCMD_ACTIVATION']
  const envFor = (inherited = '') => {
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (own.includes(key.toUpperCase())) delete env[key]
    return {
      ...env,
      NIU_ROOT: path.join(target, 'winuxcmd'),
      WINUXCMD_PATH: path.join(target, 'winuxcmd', 'usr', 'bin', 'winuxcmd.exe'),
      NIU_SKIP_WINUXCMD_ACTIVATION: '1',
      PATH: [target, path.join(target, 'bin'), bin, path.join(target, 'winuxcmd', 'bin'), inherited]
        .filter(Boolean).join(path.delimiter),
    }
  }
  // A real command sees the prepared faces first, exactly like the plugin's PATH.
  const run = command => spawnSync(path.join(bin, 'bash.exe'), ['-c', command], {
    cwd: work, timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    env: envFor(),
  })
  const help = run('wpm --help')
  assert.equal(help.status, 0, `wpm must dispatch inside the prepared runtime: ${help.stderr}`)
  assert.equal(run("printf 'alpha\\nbeta\\n' | egrep '^be'").stdout.trim(), 'beta', 'egrep must be a real face')
  assert.equal(run('find allowed.txt -exec test -f {} \\; -print').stdout.trim(), 'allowed.txt',
    'find -exec must reach the external test face')
  assert.equal(run("printf 'EXT_ENV' | xargs env printf '%s'").stdout, 'EXT_ENV',
    'xargs must reach the external env face')
  for (const name of ['wpm', 'egrep', 'pgrep', 'envsubst']) {
    assert.equal(fs.existsSync(path.join(bin, `${name}.exe`)), true, `${name} must be materialized on the prepared PATH`)
  }
  // Nothing may shadow the caller's jq: no stub exists, and a caller PATH entry wins.
  for (const name of ['jq', 'link']) {
    assert.equal(fs.existsSync(path.join(bin, `${name}.exe`)), false, `no ${name} stub may shadow the system command`)
  }
  const caller = path.join(root, 'caller')
  fs.mkdirSync(caller)
  const callerJq = path.join(caller, 'jq')
  fs.writeFileSync(callerJq, '#!/usr/bin/env bash\necho JQ_FROM_CALLER_PATH\n')
  fs.chmodSync(callerJq, 0o755)
  const shadow = spawnSync(path.join(bin, 'bash.exe'), ['-c', 'jq --version'], {
    cwd: work, timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    env: envFor(caller),
  })
  assert.equal(shadow.stdout.trim(), 'JQ_FROM_CALLER_PATH', 'the prepared PATH must not shadow a caller jq')
}))

report('niubash-faces-consistency')
