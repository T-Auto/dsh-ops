/** Persistent pooled NDJSON transport (`--serve`) tests. */
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn } from 'node:child_process'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { requireWorker } from './lib/boundary.mjs'
import { resolveWorker } from '../lib/execution/runtime.js'
import { exchangePooled, closeSubprocessPools } from '../lib/execution/worker-pool.js'
import { workerEnvelope } from '../lib/execution/protocol.js'

requireWorker('worker-pool')
const WORKER_BIN = resolveWorker()

function fakeContext() {
  const disposers = []
  const ctx = {
    root: undefined,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    async dispose() {
      while (disposers.length > 0) await disposers.pop()()
    },
  }
  ctx.root = ctx
  return ctx
}

function realSubprocess() {
  let spawns = 0
  const argvSeen = []
  const dones = []
  const runtime = {
    get spawns() { return spawns },
    get argvSeen() { return argvSeen },
    async waitAll() { await Promise.all(dones) },
    spawn(spec) {
      spawns += 1
      argvSeen.push([...spec.argv])
      const child = spawn(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        stdio: [spec.stdio.stdin === 'pipe' ? 'pipe' : 'pipe', spec.stdio.stdout === 'pipe' ? 'pipe' : 'pipe', 'pipe'],
      })
      const stderrChunks = []
      child.stderr.on('data', chunk => stderrChunks.push(chunk))
      if (spec.stdio.stdin && typeof spec.stdio.stdin === 'object' && 'data' in spec.stdio.stdin) {
        child.stdin.end(spec.stdio.stdin.data)
      }
      const stdoutChunks = []
      if (spec.stdio.stdout !== 'pipe') {
        child.stdout.on('data', chunk => stdoutChunks.push(chunk))
      }
      const done = new Promise(resolve => {
        child.once('close', (exitCode, signal) => resolve({ exitCode, signal }))
      })
      dones.push(done)
      if (spec.signal) {
        spec.signal.addEventListener('abort', () => child.kill(), { once: true })
      }
      return {
        stdin: spec.stdio.stdin === 'pipe' ? child.stdin : undefined,
        stdout: spec.stdio.stdout === 'pipe' ? child.stdout : undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: spec.stdio.stdout === 'pipe' ? undefined : {
            readFrom: () => ({ text: Buffer.concat(stdoutChunks).toString('utf8'), nextOffset: 0, lossy: false }),
          },
          stderr: {
            readFrom: () => ({ text: Buffer.concat(stderrChunks).toString('utf8'), nextOffset: 0, lossy: false }),
          },
        },
        done,
        terminate: () => { try { child.kill() } catch { /* already exited */ } },
        waitForExit: async () => { await done; return true },
      }
    },
  }
  return runtime
}

await test('sequential calls reuse a single --serve worker and dispose terminates it', () => withTempDir('worker-pool-seq', async root => {
  const file = path.join(root, 'a.txt')
  fs.writeFileSync(file, 'hello\nworld\n')
  const ctx = fakeContext()
  const subprocess = realSubprocess()
  try {
    for (let i = 0; i < 4; i++) {
      const req = JSON.stringify(workerEnvelope('file', {
        root,
        scope: 'pool-test',
        tool: 'stat',
        args: { path: file },
        read_only: true,
        deny_roots: [],
        deny_credential_names: false,
      }))
      const res = await exchangePooled(ctx, subprocess, WORKER_BIN, root, req, 1024 * 1024)
      assert.equal(res.exitCode, 0, JSON.stringify(res))
      assert.equal(res.interrupted, false)
      assert.equal(res.value?.exists, true)
      assert.equal(res.value?.lineCount, 2)
    }
    assert.equal(subprocess.spawns, 1, 'sequential calls must reuse one worker process')
    assert.deepEqual(subprocess.argvSeen[0], [WORKER_BIN, '--serve'])
  } finally {
    await ctx.dispose()
    closeSubprocessPools(subprocess)
    await subprocess.waitAll()
  }
}))

await test('parallel calls run concurrently and stay bounded by pool reuse', () => withTempDir('worker-pool-par', async root => {
  const file = path.join(root, 'b.txt')
  fs.writeFileSync(file, 'one\ntwo\nthree\n')
  const ctx = fakeContext()
  const subprocess = realSubprocess()
  try {
    const req = JSON.stringify(workerEnvelope('file', {
      root,
      scope: 'pool-par',
      tool: 'stat',
      args: { path: file },
      read_only: true,
      deny_roots: [],
      deny_credential_names: false,
    }))
    const batch1 = await Promise.all(
      Array.from({ length: 3 }, () => exchangePooled(ctx, subprocess, WORKER_BIN, root, req, 1024 * 1024)),
    )
    const afterFirst = subprocess.spawns
    assert.ok(batch1.every(r => r.exitCode === 0 && r.value?.lineCount === 3))
    const batch2 = await Promise.all(
      Array.from({ length: 3 }, () => exchangePooled(ctx, subprocess, WORKER_BIN, root, req, 1024 * 1024)),
    )
    assert.ok(batch2.every(r => r.exitCode === 0 && r.value?.lineCount === 3))
    assert.equal(subprocess.spawns, afterFirst, 'second parallel batch must reuse pooled workers')
  } finally {
    await ctx.dispose()
    closeSubprocessPools(subprocess)
    await subprocess.waitAll()
  }
}))

await test('falls back to one-shot when subprocess provider lacks piped stdio', async () => {
  const ctx = fakeContext()
  const spawns = []
  const subprocess = {
    spawn(spec) {
      spawns.push(spec)
      if (spec.stdio.stdin === 'pipe') {
        return {
          stdin: undefined,
          stdout: undefined,
          stderr: undefined,
          control: undefined,
          collected: {},
          done: Promise.resolve({ exitCode: 0, signal: null }),
          terminate() {},
          waitForExit: async () => true,
        }
      }
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: () => ({ text: '{"status":"completed","exists":true}', nextOffset: 0, lossy: false }) },
          stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
        },
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit: async () => true,
      }
    },
  }
  try {
    const first = await exchangePooled(ctx, subprocess, 'mock-worker', process.cwd(), '{}', 4096)
    const second = await exchangePooled(ctx, subprocess, 'mock-worker', process.cwd(), '{}', 4096)
    assert.equal(first.value?.status, 'completed')
    assert.equal(second.value?.status, 'completed')
    assert.equal(spawns.length, 3, 'one probe spawn plus two one-shot calls; never retries --serve')
  } finally {
    await ctx.dispose()
  }
})

await test('handles line split across multiple stdout chunks cleanly', async () => {
  const ctx = fakeContext()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const done = new EventEmitter()
  let resolveDone
  const subprocess = {
    spawn() {
      stdin.on('data', () => {
        stdout.write('{"status":"comp')
        setImmediate(() => stdout.write('leted","ok":true}\n'))
      })
      return {
        stdin,
        stdout,
        stderr: undefined,
        control: undefined,
        collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
        done: new Promise(resolve => { resolveDone = resolve }),
        terminate() { resolveDone?.({ exitCode: 0, signal: null }) },
        waitForExit: async () => true,
      }
    },
  }
  void done
  try {
    const res = await exchangePooled(ctx, subprocess, 'chunk-worker', process.cwd(), '{}', 4096)
    assert.equal(res.exitCode, 0)
    assert.deepEqual(res.value, { status: 'completed', ok: true })
  } finally {
    await ctx.dispose()
  }
})

report('worker-pool')
