/** Selection and execution use the installation tree directly; no runtime copy is ever prepared. */
import fs from 'node:fs'
import path from 'node:path'
import { niubashCandidates, prepareNiubash, selectNiubash } from '../lib/niubash/runtime.js'
import { resolveShells } from '../lib/shells/resolve.js'
import { NIUBASH_GENERATED_FACES, NIUBASH_PACKAGE_PATH, NIUBASH_PIN } from '../lib/cli/niubash-payload.js'
import { syntheticNiubashTree } from './lib/niubash-distribution-fixture.mjs'
import { assert, test, report, withTempDir } from './lib/harness.mjs'

const signal = new AbortController().signal
const pinned = Object.keys(NIUBASH_PIN.files)
const generatedFaces = NIUBASH_GENERATED_FACES
/** One synthetic installation tree and home per scenario. */
const fixture = root => {
  const source = syntheticNiubashTree(path.join(root, 'package', NIUBASH_PACKAGE_PATH))
  const env = { DSH_HOME: path.join(root, 'home') }
  return { source, env, file: path.join(source, 'niu.exe'), prepare: (options = {}) => prepareNiubash(path.join(source, 'niu.exe'), 'inherited', signal, options) }
}
/** Replace methods for the body only; forbidden calls fail the scenario. */
async function forbidding(owner, names, body) {
  const saved = Object.fromEntries(names.map(name => [name, owner[name]]))
  for (const name of names) owner[name] = () => { throw Error(`forbidden ${name}`) }
  try { return await body() } finally { Object.assign(owner, saved) }
}
const WRITES = ['writeFileSync', 'mkdirSync', 'mkdtempSync', 'copyFileSync', 'linkSync', 'renameSync', 'rmSync', 'chmodSync']
const PROMISE_WRITES = ['writeFile', 'mkdir', 'mkdtemp', 'copyFile', 'link', 'rename', 'rm']

await test('mount-time selection names the plugin installation tree, reads no bytes and writes nothing', async () => withTempDir('niu-select', async root => {
  const { file, env } = fixture(root)
  const options = { bundleRoot: path.join(root, 'package'), env, platform: 'win32', arch: 'x64' }
  await forbidding(fs, [...WRITES, 'readFileSync', 'openSync', 'createReadStream'], () => forbidding(fs.promises, [...PROMISE_WRITES, 'readFile', 'open'], () => {
    for (const mode of ['minimal', 'standard', 'ptc', 'cordis']) {
      const { bash } = resolveShells({}, options)
      assert.equal(bash.available, true, bash.detail)
      assert.equal(bash.file, file, `${mode}: selection names the payload in the plugin installation`)
      assert.equal(bash.source, 'bundled')
    }
  }))
  assert.equal(fs.existsSync(env.DSH_HOME), false, 'selection prepares nothing under DSH_HOME')
  assert.deepEqual(niubashCandidates(path.join(root, 'package')), [{ file, source: 'bundled' }], 'the bundled installation tree is the only candidate')
}))

await test('selection validates metadata only: after a success, missing or resized members and faces are rejected, unlisted paths ignored', async () => withTempDir('niu-select-reject', async root => {
  const { source, file } = fixture(root)
  fs.writeFileSync(path.join(source, 'notes.txt'), 'operator notes')
  assert.equal(selectNiubash(file), file, 'synthetic zero-byte members pass, so selection never hashes')
  const memberName = pinned.at(-1), member = path.join(source, memberName)
  const faceName = generatedFaces.at(-1), face = path.join(source, faceName)
  fs.renameSync(member, `${member}.aside`)
  assert.throws(() => selectNiubash(file), error => error.message.startsWith('EXECUTOR_UNAVAILABLE:') && error.message.includes(`Incomplete Niubash payload: ${memberName}`))
  fs.renameSync(`${member}.aside`, member)
  fs.renameSync(face, `${face}.aside`)
  assert.throws(() => selectNiubash(file), error => error.message.startsWith('EXECUTOR_UNAVAILABLE:') && error.message.includes(`Incomplete Niubash payload: ${faceName}`))
  fs.renameSync(`${face}.aside`, face)
  fs.renameSync(face, `${face}.aside`)
  fs.writeFileSync(face, 'x')
  assert.throws(() => selectNiubash(file), error => error.message.startsWith('EXECUTOR_UNAVAILABLE:') && error.message.includes(`Niubash payload size mismatch: ${faceName}`))
  fs.unlinkSync(face)
  fs.renameSync(`${face}.aside`, face)
  fs.appendFileSync(file, 'x')
  assert.throws(() => selectNiubash(file), /EXECUTOR_UNAVAILABLE:.*size mismatch: niu\.exe/)
  fs.truncateSync(file, NIUBASH_PIN.sizes['niu.exe'])
  fs.renameSync(member, `${member}.aside`)
  fs.renameSync(face, `${face}.aside`)
  assert.throws(() => selectNiubash(file), error => error.message.includes(`Incomplete Niubash payload: ${memberName}`) && !error.message.includes(`Incomplete Niubash payload: ${faceName}`))
  fs.renameSync(`${member}.aside`, member)
  fs.renameSync(`${face}.aside`, face)
  for (const wrong of ['niu.exe', path.join(source, 'bash.exe')]) assert.throws(() => selectNiubash(wrong), /absolute niu\.exe path/)
  assert.equal(selectNiubash(file), file)
}))

await test('execution runs the selected executable in place with the installation-tree environment', async () => withTempDir('niu-exec', async root => {
  const { source, env, file, prepare } = fixture(root)
  const before = fs.readdirSync(source, { recursive: true }).sort()
  const runtimes = await forbidding(fs, WRITES, () => forbidding(fs.promises, PROMISE_WRITES, () => Promise.all([prepare(), prepare(), prepare()])))
  for (const runtime of runtimes) {
    assert.deepEqual(Object.keys(runtime).sort(), ['env', 'file'], 'execution has no per-call lifecycle')
    assert.equal(runtime.file, file, 'the installation tree executable is used directly')
    assert.equal(runtime.env.NIU_ROOT, path.join(source, 'winuxcmd'))
    assert.equal(runtime.env.WINUXCMD_PATH, path.join(source, 'winuxcmd/usr/bin/winuxcmd.exe'))
    assert.equal(runtime.env.NIU_SKIP_WINUXCMD_ACTIVATION, '1')
    assert.deepEqual(runtime.env.PATH.split(path.delimiter), [source, path.join(source, 'bin'), path.join(source, 'winuxcmd/usr/bin'), path.join(source, 'winuxcmd/bin'), 'inherited'])
  }
  assert.deepEqual(fs.readdirSync(source, { recursive: true }).sort(), before, 'no face or state file was created')
  assert.equal(fs.existsSync(env.DSH_HOME), false, 'no DSH_HOME copy, scratch or prepared version exists')
}))

await test('consecutive and concurrent calls reuse the same installation executable without copying', async () => withTempDir('niu-steady', async root => {
  const { source, file, prepare } = fixture(root)
  const snapshot = () => fs.readdirSync(source, { recursive: true }).sort().map(name => [name, fs.statSync(path.join(source, name)).size])
  const before = snapshot()
  for (const runtime of await Promise.all([prepare(), prepare(), prepare()])) assert.equal(runtime.file, file)
  assert.deepEqual(snapshot(), before, 'the installation tree is unchanged by repeated selection')
}))

await test('each command inspects every pinned member exactly once and never reuses a previous scan', async () => withTempDir('niu-scan-count', async root => {
  const { source, file, prepare } = fixture(root)
  const members = new Set([...pinned, ...generatedFaces].map(name => path.join(source, name)))
  const original = fs.lstatSync
  let inspected = 0
  fs.lstatSync = (target, ...rest) => {
    if (members.has(target)) inspected++
    return original.call(fs, target, ...rest)
  }
  try {
    assert.equal((await prepare()).file, file)
    assert.equal(inspected, members.size, 'one metadata pass over every pinned member and generated face per command')
    inspected = 0
    assert.equal((await prepare()).file, file)
    assert.equal(inspected, members.size, 'a later command checks the tree again instead of caching a previous scan')
  } finally { fs.lstatSync = original }
}))

await test('ancestor link check lstats every level once and never re-queries existsSync', async () => withTempDir('niu-ancestor-once', async root => {
  const { source, file } = fixture(root)
  const ancestors = []
  for (let current = path.resolve(source); ; current = path.dirname(current)) {
    ancestors.push(current)
    if (path.dirname(current) === current) break
  }
  const original = fs.lstatSync
  const exists = fs.existsSync
  const calls = new Map()
  let existsQueries = 0
  fs.lstatSync = (target, ...rest) => {
    if (ancestors.includes(target)) calls.set(target, (calls.get(target) ?? 0) + 1)
    return original.call(fs, target, ...rest)
  }
  fs.existsSync = (target, ...rest) => {
    if (ancestors.includes(target)) existsQueries++
    return exists.call(fs, target, ...rest)
  }
  try {
    assert.equal(selectNiubash(file), file)
  } finally {
    fs.lstatSync = original
    fs.existsSync = exists
  }
  assert.deepEqual(ancestors.map(ancestor => calls.get(ancestor) ?? 0), ancestors.map(() => 1), 'every ancestor from the tree to the filesystem root is lstatted once')
  assert.equal(existsQueries, 0, 'ancestor checks no longer re-query existsSync')
}))

await test('a simulated link on the filesystem root ancestor is refused after the whole chain is checked', async () => withTempDir('niu-ancestor-link', async root => {
  const { source, file } = fixture(root)
  const top = path.parse(path.resolve(source)).root
  const original = fs.lstatSync
  fs.lstatSync = (target, ...rest) => target === top ? { isSymbolicLink: () => true } : original.call(fs, target, ...rest)
  try {
    assert.throws(() => selectNiubash(file), error => error.message.includes(`Niubash path is a link: ${top}`))
  } finally { fs.lstatSync = original }
  assert.equal(selectNiubash(file), file, 'the restored check accepts the intact tree')
}))

await test('a simulated dangling link on the tree path is refused instead of treated as absent', async () => withTempDir('niu-ancestor-dangling', async root => {
  const missing = path.join(root, 'dangling', 'niu.exe')
  const dangling = path.dirname(missing)
  const original = fs.lstatSync
  fs.lstatSync = (target, ...rest) => target === dangling ? { isSymbolicLink: () => true } : original.call(fs, target, ...rest)
  try {
    assert.throws(() => selectNiubash(missing), error => error.message.includes(`Niubash path is a link: ${dangling}`))
  } finally { fs.lstatSync = original }
}))

await test('a missing tree path keeps checking existing ancestors through to the root', async () => withTempDir('niu-ancestor-missing', async root => {
  const missing = path.join(root, 'absent', 'package', 'niu.exe')
  const top = path.parse(path.resolve(missing)).root
  const original = fs.lstatSync
  fs.lstatSync = (target, ...rest) => target === top ? { isSymbolicLink: () => true } : original.call(fs, target, ...rest)
  try {
    assert.throws(() => selectNiubash(missing), error => error.message.includes(`Niubash path is a link: ${top}`))
  } finally { fs.lstatSync = original }
  assert.throws(() => selectNiubash(missing), /Incomplete Niubash payload: /)
}))

await test('ancestor metadata errors are refused instead of being mistaken for a missing path', async () => withTempDir('niu-ancestor-error', async root => {
  const { source, file } = fixture(root)
  const denied = path.dirname(source)
  const original = fs.lstatSync
  const exists = fs.existsSync
  const failure = Object.assign(new Error('simulated permission denied while checking an ancestor'), { code: 'EACCES' })
  fs.lstatSync = (target, ...rest) => {
    if (target === denied) throw failure
    return original.call(fs, target, ...rest)
  }
  // The previous implementation consulted existsSync first and skipped the lstat; this
  // makes a reversion fail instead of accidentally passing through the thrown error.
  fs.existsSync = (target, ...rest) => target === denied ? false : exists.call(fs, target, ...rest)
  try {
    assert.throws(() => selectNiubash(file), error => error.message.startsWith('EXECUTOR_UNAVAILABLE:') && error.message.includes('simulated permission denied'))
  } finally {
    fs.lstatSync = original
    fs.existsSync = exists
  }
  assert.equal(selectNiubash(file), file, 'the restored check accepts the intact tree')
}))

await test('a payload that disappears or is damaged between calls is reported unavailable, never repaired', async () => withTempDir('niu-missing', async root => {
  const { source, file, prepare } = fixture(root)
  assert.equal((await prepare()).file, file)
  const face = path.join(source, generatedFaces[0])
  const saved = fs.readFileSync(face)
  fs.unlinkSync(face)
  await assert.rejects(prepare(), /EXECUTOR_UNAVAILABLE:.*Incomplete Niubash payload: winuxcmd\/usr\/bin\//)
  fs.writeFileSync(face, saved)
  fs.appendFileSync(file, 'corrupt')
  await assert.rejects(prepare(), /EXECUTOR_UNAVAILABLE:.*size mismatch: niu\.exe/)
  for (const wrong of ['niu.exe', 'relative/niu.exe']) await assert.rejects(prepareNiubash(wrong, '', signal), /EXECUTOR_UNAVAILABLE:.*expected an absolute niu\.exe path/)
  fs.rmSync(source, { recursive: true })
  await assert.rejects(prepare(), /EXECUTOR_UNAVAILABLE:/)
}))

await test('a selected tree is rejected when the signal is already aborted', async () => withTempDir('niu-abort', async root => {
  const { prepare, file } = fixture(root)
  const controller = new AbortController()
  controller.abort(new Error('cancelled before start'))
  await assert.rejects(prepareNiubash(file, '', controller.signal), /cancelled before start/)
  assert.equal((await prepare()).file, file)
}))

await test('confined modes refuse an installation tree inside the workspace, directly or through a link; full access allows it', async () => withTempDir('niu-workspace', async root => {
  const { file, env } = fixture(root)
  for (const mode of ['read-only', 'workspace-write', undefined]) {
    await assert.rejects(prepareNiubash(file, '', signal, { workspaceRoot: root, mode }), /outside the session workspace/)
  }
  assert.equal((await prepareNiubash(file, 'inherited', signal, { workspaceRoot: root, mode: 'danger-full-access' })).file, file, 'full access keeps the account authority over every path')
  await withTempDir('niu-alias', async aliasRoot => {
    const workspace = path.join(aliasRoot, 'workspace')
    const tree = syntheticNiubashTree(path.join(workspace, 'package', NIUBASH_PACKAGE_PATH))
    const alias = path.join(aliasRoot, 'alias')
    fs.symlinkSync(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await assert.rejects(prepareNiubash(path.join(alias, 'package', NIUBASH_PACKAGE_PATH, 'niu.exe'), '', signal,
      { workspaceRoot: workspace, mode: 'workspace-write' }), /outside the session workspace/)
    assert.equal(fs.existsSync(path.join(tree, 'winuxcmd/usr/bin/cat.exe')), true, 'the refusal writes nothing')
  })
  assert.equal(fs.existsSync(env.DSH_HOME), false)
}))
report('niubash-preparation')
