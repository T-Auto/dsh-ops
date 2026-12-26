/** Persistent pooled NDJSON transport for `dsh-ops-worker --serve`. */
import path from 'node:path'
import type { Context, SubprocessHandle, SubprocessRuntime } from '../host/types.js'
import { rootOf } from '../host/service.js'
import { record } from './boundary.js'
import { exchange, type WorkerExchange } from './transport.js'

const MAX_WORKERS = 4
const IDLE_TTL_MS = 15_000
const STDERR_CAP_BYTES = 16 * 1024

interface PooledWorker {
  readonly handle: SubprocessHandle
  readonly stdin: NonNullable<SubprocessHandle['stdin']>
  readonly stdout: NonNullable<SubprocessHandle['stdout']>
  buffer: Buffer
  served: number
  exited: boolean
  idleTimer?: NodeJS.Timeout
  donePromise: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>
}

interface PoolState {
  readonly idle: PooledWorker[]
  readonly active: Set<PooledWorker>
  oneShotOnly: boolean
  closed: boolean
}

const poolsBySubprocess = new WeakMap<SubprocessRuntime, Map<string, PoolState>>()
const hookedRoots = new WeakSet<Context>()

function getPool(subprocess: SubprocessRuntime, file: string): PoolState {
  let byFile = poolsBySubprocess.get(subprocess)
  if (!byFile) {
    byFile = new Map()
    poolsBySubprocess.set(subprocess, byFile)
  }
  let pool = byFile.get(file)
  if (!pool) {
    pool = { idle: [], active: new Set(), oneShotOnly: false, closed: false }
    byFile.set(file, pool)
  }
  return pool
}

function disposeWorker(worker: PooledWorker): void {
  if (worker.idleTimer) {
    clearTimeout(worker.idleTimer)
    worker.idleTimer = undefined
  }
  try { worker.stdin.end() } catch { /* already closed */ }
  try { worker.handle.terminate() } catch { /* already gone */ }
}

/** Terminate every pooled worker owned by this subprocess runtime. */
export function closeSubprocessPools(subprocess: SubprocessRuntime): void {
  const byFile = poolsBySubprocess.get(subprocess)
  if (!byFile) return
  for (const pool of byFile.values()) {
    pool.closed = true
    while (pool.idle.length > 0) disposeWorker(pool.idle.pop()!)
    for (const worker of pool.active) disposeWorker(worker)
    pool.active.clear()
  }
  byFile.clear()
}

function ensureCleanupHook(ctx: Context, subprocess: SubprocessRuntime): void {
  const root = rootOf(ctx)
  if (hookedRoots.has(root)) return
  hookedRoots.add(root)
  root.effect(() => () => closeSubprocessPools(subprocess), 'dsh-ops: worker pool cleanup')
}

function oneShot(
  subprocess: SubprocessRuntime,
  file: string,
  cwd: string,
  input: string,
  maxBytes: number,
  signal?: AbortSignal,
  started?: () => void,
): Promise<WorkerExchange> {
  return exchange(subprocess, {
    argv: [file],
    cwd,
    stdio: { stdin: { data: input }, stdout: { maxBytes }, stderr: { maxBytes: STDERR_CAP_BYTES } },
    graceMs: 1000,
    signal,
  }, started)
}

/**
 * Plain mock objects (`{ spawn() {} }`) and test spies (`subprocess.spawn = ...`)
 * put `spawn` as an own property on the runtime instance and frequently expect
 * one-shot `stdio.stdin.data` and per-call argv. Only pool genuine class-backed
 * providers like `@deepseek-ai/dsh-subprocess-local`.
 */
function isPoolableSubprocess(subprocess: SubprocessRuntime): boolean {
  return !Object.hasOwn(subprocess, 'spawn')
}

function spawnWorker(subprocess: SubprocessRuntime, file: string, _cwd: string): PooledWorker | undefined {
  let handle: SubprocessHandle
  try {
    // Use the worker binary's own directory so a pooled process never pins a
    // caller's workspace or temp directory open on Windows.
    handle = subprocess.spawn({
      argv: [file, '--serve'],
      cwd: path.dirname(file),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: STDERR_CAP_BYTES } },
      graceMs: 1000,
    })
  } catch {
    return undefined
  }
  if (!handle.stdin || !handle.stdout) {
    try { handle.terminate() } catch { /* best effort */ }
    return undefined
  }
  const worker: PooledWorker = {
    handle,
    stdin: handle.stdin,
    stdout: handle.stdout,
    buffer: Buffer.alloc(0),
    served: 0,
    exited: false,
    donePromise: handle.done.then(
      outcome => { worker.exited = true; return outcome },
      () => { worker.exited = true; return { exitCode: null, signal: null } },
    ),
  }
  return worker
}

function releaseWorker(pool: PoolState, worker: PooledWorker): void {
  pool.active.delete(worker)
  if (pool.closed || worker.exited || pool.idle.length >= MAX_WORKERS) {
    disposeWorker(worker)
    return
  }
  worker.idleTimer = setTimeout(() => {
    const idx = pool.idle.indexOf(worker)
    if (idx !== -1) pool.idle.splice(idx, 1)
    disposeWorker(worker)
  }, IDLE_TTL_MS)
  worker.idleTimer.unref?.()
  pool.idle.push(worker)
}

function readNextLine(
  worker: PooledWorker,
  maxBytes: number,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
): Promise<
  | { kind: 'line'; line: string }
  | { kind: 'overflow' }
  | { kind: 'aborted' }
  | { kind: 'exit'; exitCode: number | null; signal: NodeJS.Signals | null }
> {
  const initialNl = worker.buffer.indexOf(0x0a)
  if (initialNl !== -1) {
    const lineBuf = worker.buffer.subarray(0, initialNl)
    worker.buffer = worker.buffer.subarray(initialNl + 1)
    if (lineBuf.length > maxBytes) return Promise.resolve({ kind: 'overflow' })
    return Promise.resolve({ kind: 'line', line: lineBuf.toString('utf8') })
  }

  return new Promise(resolve => {
    let settled = false
    let deadlineTimer: NodeJS.Timeout | undefined
    const finish = (
      result:
        | { kind: 'line'; line: string }
        | { kind: 'overflow' }
        | { kind: 'aborted' }
        | { kind: 'exit'; exitCode: number | null; signal: NodeJS.Signals | null },
    ) => {
      if (settled) return
      settled = true
      if (deadlineTimer) {
        clearTimeout(deadlineTimer)
        deadlineTimer = undefined
      }
      worker.stdout.removeListener('data', onData)
      worker.stdout.removeListener('error', onError)
      worker.stdout.removeListener('end', onEnd)
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const onAbort = () => finish({ kind: 'aborted' })
    const onError = () => {
      worker.donePromise.then(outcome => finish({ kind: 'exit', ...outcome }))
    }
    const onEnd = () => {
      worker.donePromise.then(outcome => finish({ kind: 'exit', ...outcome }))
    }
    const onData = (chunk: Buffer | string) => {
      const part = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      worker.buffer = worker.buffer.length === 0 ? part : Buffer.concat([worker.buffer, part])
      const nl = worker.buffer.indexOf(0x0a)
      if (nl !== -1) {
        const lineBuf = worker.buffer.subarray(0, nl)
        worker.buffer = worker.buffer.subarray(nl + 1)
        if (lineBuf.length > maxBytes) finish({ kind: 'overflow' })
        else finish({ kind: 'line', line: lineBuf.toString('utf8') })
        return
      }
      if (worker.buffer.length > maxBytes) {
        finish({ kind: 'overflow' })
      }
    }

    if (signal?.aborted) {
      finish({ kind: 'aborted' })
      return
    }
    if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      deadlineTimer = setTimeout(() => finish({ kind: 'aborted' }), timeoutMs)
      deadlineTimer.unref?.()
    }
    worker.stdout.on('data', onData)
    worker.stdout.on('error', onError)
    worker.stdout.on('end', onEnd)
    signal?.addEventListener('abort', onAbort, { once: true })
    worker.donePromise.then(outcome => {
      if (!settled) finish({ kind: 'exit', ...outcome })
    })
  })
}

/**
 * Exchange one JSON request with a pooled `--serve` worker, falling back to
 * one-shot execution if the subprocess provider is mocked/wrapped, lacks piped
 * stdio, or the worker binary does not support `--serve`.
 */
export async function exchangePooled(
  ctx: Context,
  subprocess: SubprocessRuntime,
  file: string,
  cwd: string,
  input: string,
  maxBytes: number,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
  started?: () => void,
): Promise<WorkerExchange> {
  if (!isPoolableSubprocess(subprocess)) {
    return oneShot(subprocess, file, cwd, input, maxBytes, signal, started)
  }
  ensureCleanupHook(ctx, subprocess)
  const pool = getPool(subprocess, file)
  if (pool.oneShotOnly) {
    return oneShot(subprocess, file, cwd, input, maxBytes, signal, started)
  }

  let worker: PooledWorker | undefined
  while (pool.idle.length > 0) {
    const candidate = pool.idle.pop()!
    if (candidate.idleTimer) {
      clearTimeout(candidate.idleTimer)
      candidate.idleTimer = undefined
    }
    if (!candidate.exited) {
      worker = candidate
      break
    }
    disposeWorker(candidate)
  }

  if (!worker) {
    worker = spawnWorker(subprocess, file, cwd)
    if (!worker) {
      pool.oneShotOnly = true
      return oneShot(subprocess, file, cwd, input, maxBytes, signal, started)
    }
  }

  pool.active.add(worker)
  started?.()
  const writeOk = await new Promise<boolean>(resolve => {
    try {
      worker!.stdin.write(input + '\n', 'utf8', err => resolve(!err))
    } catch {
      resolve(false)
    }
  })

  if (!writeOk) {
    pool.active.delete(worker)
    const outcome = await worker.donePromise
    disposeWorker(worker)
    if (worker.served === 0 && !signal?.aborted) {
      pool.oneShotOnly = true
      return oneShot(subprocess, file, cwd, input, maxBytes, signal)
    }
    return {
      exitCode: outcome.exitCode,
      interrupted: Boolean(signal?.aborted || outcome.signal),
      readers: true,
      lossy: false,
      stderr: worker.handle.collected.stderr?.readFrom(0).text ?? '',
    }
  }

  const next = await readNextLine(worker, maxBytes, timeoutMs, signal)
  if (next.kind === 'aborted') {
    pool.active.delete(worker)
    disposeWorker(worker)
    return { exitCode: null, interrupted: true, readers: true, lossy: false, stderr: '' }
  }
  if (next.kind === 'overflow') {
    pool.active.delete(worker)
    disposeWorker(worker)
    return { exitCode: 0, interrupted: false, readers: true, lossy: true, stderr: '' }
  }
  if (next.kind === 'exit') {
    pool.active.delete(worker)
    disposeWorker(worker)
    if (worker.served === 0 && next.exitCode !== 0 && !signal?.aborted) {
      pool.oneShotOnly = true
      return oneShot(subprocess, file, cwd, input, maxBytes, signal)
    }
    return {
      exitCode: next.exitCode,
      interrupted: Boolean(signal?.aborted || next.signal),
      readers: true,
      lossy: false,
      stderr: worker.handle.collected.stderr?.readFrom(0).text ?? '',
    }
  }

  worker.served += 1
  releaseWorker(pool, worker)
  let value: unknown
  try {
    value = JSON.parse(next.line)
  } catch {
    return { exitCode: 0, interrupted: false, readers: true, lossy: false, stderr: '', invalid: 'json' }
  }
  return record(value)
    ? { exitCode: 0, interrupted: false, readers: true, lossy: false, stderr: '', value }
    : { exitCode: 0, interrupted: false, readers: true, lossy: false, stderr: '', invalid: 'shape' }
}
