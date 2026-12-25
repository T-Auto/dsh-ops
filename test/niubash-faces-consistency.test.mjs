/**
 * The Niubash face list must match what winuxcmd actually implements (#966, #973).
 *
 * A face the multi-call binary cannot dispatch would still become an argv0 stub
 * in the installation tree: it shadows a system command (jq, link) with an entry
 * that only answers "command not found". Three contracts are pinned here: the
 * static list names no unimplemented applet, the staged installation tree and
 * the upstream pin divide the declared faces without overlap or gaps, and every
 * generated face dispatches for real inside winuxcmd (#966, #973).
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, scenarioDir, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import { NIUBASH_FACES, niubashFacePath } from '../lib/niubash/faces.js'
import { NIUBASH_GENERATED_FACES, NIUBASH_PIN, niubashBundledArchivePath, stageNiubashArchive } from '../lib/cli/niubash-payload.js'

const declaredFacePaths = NIUBASH_FACES.map(niubashFacePath)

await test('declared faces partition into upstream-shipped entries and generated faces', () => {
  assert.equal(new Set(declaredFacePaths).size, declaredFacePaths.length,
    'every declared face must map to one distinct payload path')
  assert.equal(new Set(declaredFacePaths.map(name => name.toLowerCase())).size, declaredFacePaths.length,
    'declared face paths must stay distinct on the case-insensitive Windows filesystem')
  const generated = [...NIUBASH_GENERATED_FACES]
  assert.equal(new Set(generated).size, generated.length, 'the generated face set must not repeat a path')
  assert.equal(new Set(generated.map(name => name.toLowerCase())).size, generated.length,
    'generated face paths must stay distinct on the case-insensitive Windows filesystem')
  // The upstream pin is the other half of the partition. It may already ship a
  // declared face (for example usr/bin/env.exe) or none of them; derive the
  // split from the pin instead of assuming either shape or a fixed count.
  const upstream = new Set(Object.keys(NIUBASH_PIN.files).map(name => name.toLowerCase()))
  const overwritten = generated.filter(name => upstream.has(name.toLowerCase()))
  assert.deepEqual(overwritten, [], 'a generated face must never overwrite an upstream payload member')
  const expectedGenerated = declaredFacePaths.filter(name => !upstream.has(name.toLowerCase()))
  assert.deepEqual([...generated].sort(), [...expectedGenerated].sort(),
    'the generated set must be exactly the declared faces the upstream payload does not ship')
  const upstreamFaces = declaredFacePaths.filter(name => upstream.has(name.toLowerCase()))
  const covered = [...new Set([...upstreamFaces, ...generated].map(name => name.toLowerCase()))].sort()
  assert.deepEqual(covered, [...new Set(declaredFacePaths.map(name => name.toLowerCase()))].sort(),
    'upstream-shipped faces and generated faces together must cover every declared face')
})

await test('the face list names no applet winuxcmd cannot dispatch', () => {
  // Measured against the frozen payload: winuxcmd answers "command not found"
  // with exit 127 for these, so their argv0 stubs only shadow the system tools.
  assert.equal(NIUBASH_FACES.includes('jq'), false, 'winuxcmd reports command not found: jq; the stub shadows a real system jq')
  assert.equal(NIUBASH_FACES.includes('link'), false, 'winuxcmd reports command not found: link')
})

/** Live-probe base: the staged frozen tree, an explicit unpacked fixture, or a temp extract of the bundled archive. */
const staged = path.join(PACKAGE_ROOT, 'runtime', 'win32-x64', 'niubash')
let base = process.env.DSH_OPS_TEST_NIUBASH ? path.dirname(process.env.DSH_OPS_TEST_NIUBASH) : staged
if (process.platform === 'win32' && !fs.existsSync(path.join(base, 'winuxcmd', 'usr', 'bin', 'winuxcmd.exe'))) {
  const archive = process.env.DSH_OPS_NIUBASH_ARCHIVE ?? niubashBundledArchivePath(staged)
  if (fs.existsSync(archive)) {
    base = path.join(scenarioDir('faces-extracted'), 'niubash')
    stageNiubashArchive(archive, base)
  }
}
const winuxcmd = path.join(base, 'winuxcmd', 'usr', 'bin', 'winuxcmd.exe')
const live = process.platform === 'win32' && fs.existsSync(winuxcmd)

await test('every generated face dispatches inside winuxcmd, not to command-not-found', () => {
  if (!live) {
    console.log('  note: no staged winuxcmd on this host; the live probe needs the frozen payload')
    return
  }
  const generated = NIUBASH_GENERATED_FACES
  const missing = []
  for (const name of generated) {
    const face = path.basename(name, '.exe')
    const probe = spawnSync(winuxcmd, [face],
      { timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    if (probe.status === 127) missing.push(face)
  }
  assert.deepEqual(missing, [], 'each generated face must be a real winuxcmd applet')
})

await test('the installation tree carries exactly the declared faces; a missing face is not selectable', () => withTempDir('faces-install-tree', async root => {
  if (!live) {
    console.log('  note: no staged payload on this host; the installation-tree probe needs the frozen tree')
    return
  }
  const { selectNiubash } = await import('../lib/niubash/runtime.js')
  const target = path.join(root, 'install')
  fs.cpSync(base, target, { recursive: true, dereference: false })
  const bin = path.join(target, 'winuxcmd', 'usr', 'bin')
  const missing = NIUBASH_GENERATED_FACES.filter(name => !fs.existsSync(path.join(target, name)))
  assert.deepEqual(missing, [], 'staging must materialize every generated argv0 face in the installation tree')
  const undeclared = declaredFacePaths.filter(name => !fs.existsSync(path.join(target, name)))
  assert.deepEqual(undeclared, [], 'the installation tree must carry every declared face, upstream-shipped or generated')
  assert.equal(fs.existsSync(path.join(bin, 'jq.exe')), false, 'no stale face the list does not declare')
  assert.equal(fs.existsSync(path.join(bin, 'link.exe')), false)
  // The deletion is confined to this private copy; the shared staged tree stays pristine.
  const victim = NIUBASH_GENERATED_FACES[0] ?? declaredFacePaths[0]
  assert.ok(victim, 'the face list must declare at least one entry to test a missing face')
  fs.unlinkSync(path.join(target, victim))
  assert.throws(() => selectNiubash(path.join(target, 'niu.exe')), /EXECUTOR_UNAVAILABLE:.*Incomplete Niubash payload/,
    'a tree missing a declared face must not be selected')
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

await test('the face list is the advertised 172-applet inventory plus five generated external utility faces', () => {
  if (!live) {
    console.log('  note: no staged winuxcmd on this host; the inventory comparison needs the frozen payload')
    return
  }
  const listing = spawnSync(winuxcmd, ['wpm', 'links', 'list'],
    { timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
  assert.equal(listing.status, 0, `winuxcmd wpm links list failed: ${listing.stderr}`)
  const advertised = listing.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  assert.equal(advertised.length, 172, `expected the measured 172-name applet inventory, received ${advertised.length} names`)
  assert.equal(new Set(advertised).size, advertised.length, 'the advertised applet inventory must not repeat a name')
  assert.equal(NIUBASH_FACES.length, 177, 'the face list must carry the measured 177 declared names')
  assert.equal(new Set(NIUBASH_FACES).size, NIUBASH_FACES.length, 'the face list must not repeat a name')
  assert.equal(NIUBASH_GENERATED_FACES.length, 176, 'env ships with the payload, leaving 176 generated faces')
  const absent = advertised.filter(name => !NIUBASH_FACES.includes(name))
  assert.deepEqual(absent, [], 'an applet winuxcmd advertises but the face list omits never reaches the prepared PATH (#973)')
  // env is advertised and ships with the payload as winuxcmd/usr/bin/env.exe, so
  // it is neither an extra face nor a generated one. Only these five may exceed
  // the applet inventory: winuxcmd answers them as dispatch entries rather than
  // named applets, but find -exec and xargs need them as real PATH entries for
  // non-shell callers.
  assert.equal(advertised.includes('env'), true, 'the measured applet inventory must include the shipped env face')
  assert.equal(NIUBASH_FACES.includes('env'), true, 'the declared face list must keep the advertised env face')
  assert.equal(NIUBASH_GENERATED_FACES.includes(niubashFacePath('env')), false,
    'env ships with the upstream payload and must not be regenerated')
  const extra = NIUBASH_FACES.filter(name => !advertised.includes(name))
  assert.deepEqual([...extra].sort(), ['[', 'false', 'kill', 'test', 'true'],
    'the face list may only add the five generated external utility faces on top of the applet inventory')
})

await test('the installation tree actually runs the applets the list declares', () => withTempDir('faces-live-commands', async root => {
  if (!live) {
    console.log('  note: no staged payload on this host; the live command probe needs the frozen tree')
    return
  }
  const { prepareNiubash } = await import('../lib/niubash/runtime.js')
  const target = path.join(root, 'install')
  fs.cpSync(base, target, { recursive: true, dereference: false })
  const runtime = await prepareNiubash(path.join(target, 'niu.exe'), '', new AbortController().signal)
  assert.equal(runtime.file, path.join(target, 'niu.exe'), 'the installation tree is executed directly, never copied')
  const bin = path.join(target, 'winuxcmd', 'usr', 'bin')
  const work = path.join(root, 'work')
  fs.mkdirSync(work)
  fs.writeFileSync(path.join(work, 'allowed.txt'), 'allowed\n')
  // The payload's bash takes NIU_ROOT/WINUXCMD_PATH/PATH from the production
  // runtime environment and ignores an inherited `Path`; clear every case variant
  // so the probe cannot silently test another tree.
  const own = ['PATH', 'NIU_ROOT', 'NIU_SHELL', 'WINUXCMD_PATH', 'NIU_SKIP_WINUXCMD_ACTIVATION']
  const envFor = (inherited = '') => {
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (own.includes(key.toUpperCase())) delete env[key]
    return { ...env, ...runtime.env, PATH: [runtime.env.PATH, inherited].filter(Boolean).join(path.delimiter) }
  }
  // A real command sees the installation tree's faces first, exactly like the plugin's PATH.
  const run = command => spawnSync(path.join(bin, 'bash.exe'), ['-c', command], {
    cwd: work, timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    env: envFor(),
  })
  const help = run('wpm --help')
  assert.equal(help.status, 0, `wpm must dispatch inside the installation tree: ${help.stderr}`)
  assert.equal(run("printf 'alpha\\nbeta\\n' | egrep '^be'").stdout.trim(), 'beta', 'egrep must be a real face')
  assert.equal(run('find allowed.txt -exec test -f {} \\; -print').stdout.trim(), 'allowed.txt',
    'find -exec must reach the external test face')
  // env is advertised and ships with the payload, not generated, but xargs still
  // needs it as a real PATH entry for non-shell callers.
  assert.equal(run("printf 'EXT_ENV' | xargs env printf '%s'").stdout, 'EXT_ENV',
    'xargs must reach the advertised env face')
  for (const name of ['wpm', 'egrep', 'pgrep', 'envsubst']) {
    assert.equal(fs.existsSync(path.join(bin, `${name}.exe`)), true, `${name} must be materialized in the installation tree`)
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
  assert.equal(shadow.stdout.trim(), 'JQ_FROM_CALLER_PATH', 'the installation PATH must not shadow a caller jq')
}))

report('niubash-faces-consistency')
