import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import * as runtime from '../lib/execution/runtime.js'
import { tryWslRead } from '../lib/execution/wsl-worker.js'
import { workerEnvelope } from '../lib/execution/protocol.js'
import { cursorIdentity, wrapCursor } from '../lib/execution/wsl-paths.js'

/**
 * Issue #576 merged the WSL read preparation into one fixed /bin/sh -c call, and
 * WSL continuation identity must not add a runtime payload hash back:
 *
 * - The preparation script is fixed text that maps drive roots with wslpath and
 *   interpolates nothing. Every drive root travels as a positional argument, so
 *   no Windows path can alter the command shape. It never hashes the payload.
 * - Cursor identity comes from the build-time payload digest already recorded in
 *   the receipt. Same distro plus same receipt keeps a continuation usable;
 *   another distro or receipt digest rejects it as SEARCH_STALE, a missing
 *   receipt or refused mapping never replays a pinned cursor on Windows.
 */
const unc = '\\\\wsl.localhost\\Ubuntu'
/** The deny roots the fixture hands the envelope, in envelope order. */
const denyRoots = ['C:\\Users\\pc\\.ssh', 'D:\\private\\creds']
/** A syntactically valid native cursor body; identity comes from cursorIdentity, never a literal. */
const nativeCursor = `s1:${'b'.repeat(64)}:${'c'.repeat(64)}:${'9'.repeat(20)}:${'d'.repeat(64)}`

/**
 * The /mnt/<drive> spelling a real Windows path receives. The temporary root may
 * live on any drive (a task TEMP on D: puts `dir` there), so neither the drive
 * letter nor the order of the roots may be hard-coded in an expectation.
 */
function mountedPath(file) {
  const root = path.win32.parse(file).root
  const literal = /^([A-Za-z]):\\$/u.exec(root)?.[1]
  if (literal === undefined) throw new Error(`the WSL fixture needs a drive-letter temporary root, got ${root}`)
  return path.posix.join(`/mnt/${literal.toLowerCase()}`, path.win32.relative(root, file).replaceAll('\\', '/'))
}

/**
 * The drive roots the host passes, in the order the request data introduces them:
 * the payload first, then the deny roots, deduplicated. This is the product's
 * documented rule in `tryWslRead`, not a property of the temporary directory.
 */
function expectedDriveRoots(...files) {
  const roots = files.map(file => path.win32.parse(file).root).filter(root => /^[A-Za-z]:\\$/u.test(root))
  return [...new Set(roots.map(root => root.toUpperCase()))]
}

/** The preparation script's stdout: one mapping line per drive root, nothing else. */
function preparedOutput(roots) {
  return [...roots.map(root => `${root}\t/mnt/${root[0].toLowerCase()}`)].join('\n') + '\n'
}

/** Stage a fake installed package with receipt-verified workers for both targets. */
function stagePackage(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const version = '9.9.9-merge'
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }))
  const digests = {}
  for (const [target, name] of [['win32-x64', 'dsh-ops-worker.exe'], ['linux-x64', 'dsh-ops-worker']]) {
    const file = path.join(dir, 'runtime', target, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `payload-${target}`)
    digests[target] = createHash('sha256').update(`payload-${target}`).digest('hex')
    fs.writeFileSync(path.join(dir, 'runtime', target, 'provenance.json'),
      JSON.stringify({ target, version, executable: name, sha256: digests[target] }))
  }
  return digests
}

/** Record every spawn and answer the merged preparation or the worker delegation. */
function fakeSubprocess(answers) {
  const calls = []
  return {
    calls,
    spawn: (spec) => {
      calls.push(spec)
      const prepare = spec.argv[4] === '/bin/sh' && spec.argv[5] === '-c'
      const answer = prepare ? answers.prepare(calls.length) : answers.worker
      return {
        done: Promise.resolve({ exitCode: answer.exitCode ?? 0, signal: null }),
        collected: {
          stdout: { readFrom: () => ({ text: answer.stdout ?? '', lossy: false }) },
          stderr: { readFrom: () => ({ text: answer.stderr ?? '', lossy: false }) },
        },
      }
    },
  }
}

async function attemptWith(dir, subprocess, windowsWorker, extraArgs = {}, distro = 'Ubuntu') {
  const root = `\\\\wsl.localhost\\${distro}`
  const envelope = workerEnvelope('file', { tool: 'glob', args: { path: `${root}\\project\\*.txt`, ...extraArgs },
    root: `${root}\\project`, deny_roots: denyRoots })
  return tryWslRead(subprocess, windowsWorker, envelope, 'C:\\', new AbortController().signal, () => true, undefined,
    { platform: 'win32', packageRoot: dir, env: { DSH_OPS_WSL_READS: '1', SystemRoot: 'C:\\Windows' } })
}

await test('the runtime exposes no residual whole-payload verifier for WSL reads', () => {
  assert.equal('verifyPackagedWorker' in runtime, false,
    'WSL reads must reuse the receipt reader instead of keeping a second whole-payload hashing check')
  assert.equal(typeof runtime.verifyPackagedReceipt, 'function')
})

await test('WSL read preparation is one fixed positional-parameter shell call that never hashes the payload (#576)', async () => {
  if (process.platform !== 'win32') {
    console.log('  (POSIX host: merged WSL preparation needs real Windows drive roots; this check needs Windows)')
    return
  }
  await withTempDir('wsl-prepare-merge', async (dir) => {
    stagePackage(dir)
    const windowsWorker = path.join(dir, 'runtime', 'win32-x64', 'dsh-ops-worker.exe')
    const payload = path.join(dir, 'runtime', 'linux-x64', 'dsh-ops-worker')
    const payloadLinux = mountedPath(payload)
    const roots = expectedDriveRoots(payload, ...denyRoots)
    const subprocess = fakeSubprocess({
      prepare: () => ({ stdout: preparedOutput(roots) }),
      worker: { stdout: JSON.stringify({ status: 'completed', pageComplete: true, items: ['/project/a.txt'] }) },
    })
    const attempt = await attemptWith(dir, subprocess, windowsWorker)
    assert.equal(attempt.handled, true, JSON.stringify(attempt))
    assert.deepEqual(attempt.value.items, [`${unc}\\project\\a.txt`])
    // #576: exactly one preparation call and one worker delegation.
    assert.equal(subprocess.calls.length, 2,
      `expected 2 wsl.exe invocations, saw ${subprocess.calls.length}: ${subprocess.calls.map(c => c.argv.join(' ')).join(' || ')}`)
    const prepare = subprocess.calls[0]
    assert.equal(prepare.argv[4], '/bin/sh')
    assert.equal(prepare.argv[5], '-c')
    const script = prepare.argv[6]
    // The script is fixed text: it names its tools and interpolates nothing, and it
    // must not run sha256sum (or another digest program) over the payload.
    assert.ok(script.includes('wslpath'), script)
    assert.ok(!/(?:sha(?:1|224|256|384|512)sum|md5sum|cksum|certutil)/i.test(script), script)
    for (const root of roots) assert.ok(!script.includes(root.slice(0, 2)), script)
    assert.ok(!script.includes(dir), script)
    // Data travels as positional arguments behind the $0 placeholder: only the drive
    // roots, in request order. The payload needs no mapping of its own because its
    // drive root is already among them.
    assert.equal(prepare.argv[7], 'dsh-ops')
    assert.deepEqual(prepare.argv.slice(8), roots)
    // The delegation runs the receipt-identified Linux worker with mapped roots.
    assert.equal(subprocess.calls[1].argv[4], payloadLinux)
    const delegated = JSON.parse(subprocess.calls[1].stdio.stdin.data)
    assert.deepEqual(delegated.request.deny_roots, ['/mnt/c/Users/pc/.ssh', '/mnt/d/private/creds'])
    assert.equal(delegated.request.root, '/project')
  })
})

await test('a same-identity WSL continuation round-trips from the receipt digest without hashing the payload', async () => {
  if (process.platform !== 'win32') {
    console.log('  (POSIX host: WSL continuation fixtures need real Windows drive roots; this check needs Windows)')
    return
  }
  await withTempDir('wsl-cursor-same', async (dir) => {
    const digests = stagePackage(dir)
    const windowsWorker = path.join(dir, 'runtime', 'win32-x64', 'dsh-ops-worker.exe')
    const payload = path.join(dir, 'runtime', 'linux-x64', 'dsh-ops-worker')
    // Replacing payload bytes without touching the receipt proves the read path does
    // not recompute the whole-file digest: only the receipt identity matters.
    fs.writeFileSync(payload, 'payload bytes replaced after staging')
    const identity = cursorIdentity('Ubuntu', digests['linux-x64'])
    const wrapped = wrapCursor(nativeCursor, identity)
    const roots = expectedDriveRoots(payload, ...denyRoots)
    const subprocess = fakeSubprocess({
      prepare: () => ({ stdout: preparedOutput(roots) }),
      worker: { stdout: JSON.stringify({ status: 'completed', pageComplete: true, items: ['/project/a.txt'],
        continuation: nativeCursor }) },
    })
    const attempt = await attemptWith(dir, subprocess, windowsWorker, { continuation: wrapped })
    assert.equal(attempt.handled, true, JSON.stringify(attempt))
    assert.equal(subprocess.calls.length, 2)
    const delegated = JSON.parse(subprocess.calls[1].stdio.stdin.data)
    assert.equal(delegated.request.args.continuation, nativeCursor, 'the delegated worker receives the native cursor body')
    assert.equal(attempt.value.continuation, wrapped, 'the returned cursor is bound to the same receipt identity')
    assert.deepEqual(attempt.value.items, [`${unc}\\project\\a.txt`])
  })
})

await test('a changed distribution or receipt digest rejects a pinned WSL cursor without delegating', async () => {
  if (process.platform !== 'win32') {
    console.log('  (POSIX host: WSL cursor identity fixtures need real Windows drive roots; this check needs Windows)')
    return
  }
  await withTempDir('wsl-cursor-stale', async (dir) => {
    const digests = stagePackage(dir)
    const windowsWorker = path.join(dir, 'runtime', 'win32-x64', 'dsh-ops-worker.exe')
    const payload = path.join(dir, 'runtime', 'linux-x64', 'dsh-ops-worker')
    const roots = expectedDriveRoots(payload, ...denyRoots)
    const pinned = wrapCursor(nativeCursor, cursorIdentity('Ubuntu', digests['linux-x64']))

    const otherDistro = fakeSubprocess({ prepare: () => ({ stdout: preparedOutput(roots) }), worker: { stdout: '{}' } })
    const crossDistro = await attemptWith(dir, otherDistro, windowsWorker, { continuation: pinned }, 'Debian')
    assert.equal(crossDistro.handled, true, JSON.stringify(crossDistro))
    assert.equal(crossDistro.value.error.code, 'SEARCH_STALE')
    assert.equal(otherDistro.calls.length, 0, 'a cursor from another distribution must not start any WSL process')

    const receiptPath = path.join(dir, 'runtime', 'linux-x64', 'provenance.json')
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'))
    const nextDigest = createHash('sha256').update('a different staged payload').digest('hex')
    assert.notEqual(nextDigest, digests['linux-x64'])
    fs.writeFileSync(receiptPath, JSON.stringify({ ...receipt, sha256: nextDigest }))
    const otherReceipt = fakeSubprocess({ prepare: () => ({ stdout: preparedOutput(roots) }), worker: { stdout: '{}' } })
    const changedReceipt = await attemptWith(dir, otherReceipt, windowsWorker, { continuation: pinned })
    assert.equal(changedReceipt.handled, true, JSON.stringify(changedReceipt))
    assert.equal(changedReceipt.value.error.code, 'SEARCH_STALE')
    assert.equal(otherReceipt.calls.length, 0, 'a cursor bound to another receipt digest must not start any WSL process')
  })
})

await test('a missing receipt falls back for a fresh read but never replays a pinned WSL cursor', async () => {
  if (process.platform !== 'win32') {
    console.log('  (POSIX host: WSL receipt fixtures need real Windows drive roots; this check needs Windows)')
    return
  }
  await withTempDir('wsl-cursor-receipt', async (dir) => {
    const digests = stagePackage(dir)
    const windowsWorker = path.join(dir, 'runtime', 'win32-x64', 'dsh-ops-worker.exe')
    const payload = path.join(dir, 'runtime', 'linux-x64', 'dsh-ops-worker')
    const roots = expectedDriveRoots(payload, ...denyRoots)
    const pinned = wrapCursor(nativeCursor, cursorIdentity('Ubuntu', digests['linux-x64']))
    fs.rmSync(path.join(dir, 'runtime', 'linux-x64', 'provenance.json'))
    const subprocess = fakeSubprocess({ prepare: () => ({ stdout: preparedOutput(roots) }), worker: { stdout: '{}' } })
    const fresh = await attemptWith(dir, subprocess, windowsWorker)
    assert.equal(fresh.handled, false, 'without a receipt a fresh WSL read falls back to Windows')
    const resumed = await attemptWith(dir, subprocess, windowsWorker, { continuation: pinned })
    assert.equal(resumed.handled, true, JSON.stringify(resumed))
    assert.equal(resumed.value.error.code, 'EXECUTOR_UNAVAILABLE')
    assert.equal(subprocess.calls.length, 0)
  })
})

await test('a refused path mapping falls back for a fresh read and never replays a pinned WSL cursor', async () => {
  if (process.platform !== 'win32') {
    console.log('  (POSIX host: WSL mapping fixtures need real Windows drive roots; this check needs Windows)')
    return
  }
  await withTempDir('wsl-prepare-fail', async (dir) => {
    const digests = stagePackage(dir)
    const windowsWorker = path.join(dir, 'runtime', 'win32-x64', 'dsh-ops-worker.exe')
    const payload = path.join(dir, 'runtime', 'linux-x64', 'dsh-ops-worker')
    const roots = expectedDriveRoots(payload, ...denyRoots)
    const pinned = wrapCursor(nativeCursor, cursorIdentity('Ubuntu', digests['linux-x64']))

    const refused = fakeSubprocess({ prepare: () => ({ exitCode: 9, stdout: '' }), worker: { stdout: '{}' } })
    const fresh = await attemptWith(dir, refused, windowsWorker)
    assert.equal(fresh.handled, false)
    assert.equal(refused.calls.length, 1, 'a refused mapping must not start a worker delegation')
    const resumed = await attemptWith(dir, refused, windowsWorker, { continuation: pinned })
    assert.equal(resumed.handled, true, JSON.stringify(resumed))
    assert.equal(resumed.value.error.code, 'EXECUTOR_UNAVAILABLE')
    assert.equal(refused.calls.length, 2, 'the pinned retry only asks for the mapping and stops')

    const malformed = fakeSubprocess({
      prepare: () => ({ stdout: roots.map(root => `${root}\trelative/path`).join('\n') + '\n' }),
      worker: { stdout: '{}' },
    })
    const malformedAttempt = await attemptWith(dir, malformed, windowsWorker, { continuation: pinned })
    assert.equal(malformedAttempt.handled, true, JSON.stringify(malformedAttempt))
    assert.equal(malformedAttempt.value.error.code, 'EXECUTOR_UNAVAILABLE')
    assert.equal(malformed.calls.length, 1, 'a non-absolute mapping line must stop before delegation')
  })
})

report('wsl-prepare-merge')
