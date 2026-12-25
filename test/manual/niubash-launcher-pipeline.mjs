/**
 * Direct concurrent pipeline support for the manual Niubash launcher comparison.
 *
 * Imported only by test/manual/niubash-launcher-compare.mjs and
 * test/niubash-launcher-pipeline.test.mjs. This module imports only Node
 * built-ins and never uses a shell or an external tool: the upstream face's
 * stdout is piped to the downstream face's stdin with child_process.spawn and
 * stream.pipe(). Node's pipe applies backpressure and ends the downstream
 * stdin when upstream stdout ends (EOF).
 *
 * The engine is exported separately from the real spawner so tests can drive
 * it with simulated child processes. It resolves only after both directly
 * spawned children have closed, or after a bounded close grace period when a
 * failed pipeline had to terminate them. An unconfirmed close is a failure and
 * is never reported as success. Descendants created by a launcher are not
 * enumerated or killed and no residue claim is made.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'

export const PIPELINE_STEP_TIMEOUT_MS = 10_000
export const PIPELINE_CAPTURE_BYTES = 64 * 1024
export const PIPELINE_CLOSE_GRACE_MS = 1_000
const EMPTY = Buffer.alloc(0)

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function newSide(name) {
  return {
    name,
    child: null,
    launched: false,
    closed: false,
    errored: false,
    stdinErrored: false,
    closeCode: null,
    closeSignal: null,
    stdoutChunks: [],
    stderrChunks: [],
    stdoutBytes: 0,
    stderrBytes: 0,
    keptStdout: 0,
    keptStderr: 0,
    stdoutEnded: false,
    overflow: false,
    timedOut: false,
    failure: null,
    startedAt: 0,
    finishedAt: 0,
  }
}

function sideResult(side) {
  return {
    exitCode: side.closed ? side.closeCode : null,
    signal: side.closed ? side.closeSignal : null,
    stdout: Buffer.concat(side.stdoutChunks),
    stderr: Buffer.concat(side.stderrChunks),
    stdoutBytes: side.stdoutBytes,
    stderrBytes: side.stderrBytes,
    timedOut: side.timedOut,
    overflow: side.overflow,
    launched: side.launched,
    failure: side.failure,
    durationMs: Math.max(0, side.finishedAt - side.startedAt),
  }
}

/**
 * Run one upstream -> downstream pipeline over a generic pair of spawners.
 * A spawner returns a child-like object; it may throw synchronously to model a
 * start failure. The returned promise settles only after both direct children
 * are confirmed closed, or after the bounded close grace period.
 */
export function runPipeline({
  spawnUpstream,
  spawnDownstream,
  input = EMPTY,
  timeoutMs = PIPELINE_STEP_TIMEOUT_MS,
  captureLimit = PIPELINE_CAPTURE_BYTES,
  deadline = Infinity,
  closeGraceMs = PIPELINE_CLOSE_GRACE_MS,
  now = Date.now,
}) {
  return new Promise((resolve) => {
    const upstream = newSide('upstream')
    const downstream = newSide('downstream')
    const issues = []
    const startedAt = now()
    upstream.startedAt = startedAt
    downstream.startedAt = startedAt
    const budget = Math.min(timeoutMs, deadline - startedAt)
    if (budget <= 0) {
      const message = `the ${timeoutMs} ms step timeout or the total run deadline was exhausted before this pipeline`
      for (const side of [upstream, downstream]) {
        side.failure = message
        side.closed = true
        side.finishedAt = startedAt
      }
      resolve({ upstream: sideResult(upstream), downstream: sideResult(downstream), launched: 0, issues })
      return
    }

    let finished = false
    let terminated = false
    let timer
    let graceTimer

    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      clearTimeout(graceTimer)
      for (const side of [upstream, downstream]) {
        if (!side.closed) {
          const message = `direct ${side.name} child did not confirm close within the ${closeGraceMs} ms grace period`
          side.failure = side.failure ?? message
          issues.push(message)
        }
        side.finishedAt = now()
        for (const stream of [side.child?.stdin, side.child?.stdout, side.child?.stderr]) {
          try { stream?.destroy() } catch { /* best effort */ }
        }
        try { side.child?.unref() } catch { /* already gone */ }
      }
      resolve({
        upstream: sideResult(upstream),
        downstream: sideResult(downstream),
        launched: Number(upstream.launched) + Number(downstream.launched),
        issues,
      })
    }

    const terminate = () => {
      if (terminated) return
      terminated = true
      for (const side of [upstream, downstream]) {
        try {
          if (side.launched && side.child !== null && side.child.exitCode === null && !side.child.killed) side.child.kill()
        } catch { /* best effort */ }
      }
    }

    const terminateAndWait = () => {
      terminate()
      if (graceTimer === undefined && !finished) graceTimer = setTimeout(finish, closeGraceMs)
    }

    const maybeFinish = () => {
      if (!finished && upstream.closed && downstream.closed) finish()
    }

    const collect = (side, name, chunk) => {
      if (finished || side.overflow) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (name === 'stdout') {
        side.stdoutBytes += bytes.length
        const take = Math.min(bytes.length, Math.max(0, captureLimit - side.keptStdout))
        if (take > 0) {
          side.stdoutChunks.push(bytes.subarray(0, take))
          side.keptStdout += take
        }
        if (side.stdoutBytes > captureLimit) {
          side.overflow = true
          side.failure = side.failure ?? `${side.name} stdout exceeded the ${captureLimit} byte capture limit`
          terminateAndWait()
        }
      } else {
        side.stderrBytes += bytes.length
        const take = Math.min(bytes.length, Math.max(0, captureLimit - side.keptStderr))
        if (take > 0) {
          side.stderrChunks.push(bytes.subarray(0, take))
          side.keptStderr += take
        }
        if (side.stderrBytes > captureLimit) {
          side.overflow = true
          side.failure = side.failure ?? `${side.name} stderr exceeded the ${captureLimit} byte capture limit`
          terminateAndWait()
        }
      }
    }

    const attach = (side) => {
      const { child } = side
      child.stdout?.on('data', chunk => collect(side, 'stdout', chunk))
      child.stdout?.on('end', () => { side.stdoutEnded = true })
      child.stderr?.on('data', chunk => collect(side, 'stderr', chunk))
      child.stdout?.on('error', (error) => {
        side.failure = side.failure ?? `${side.name} stdout read failed: ${errorMessage(error)}`
        terminateAndWait()
      })
      child.stderr?.on('error', (error) => {
        side.failure = side.failure ?? `${side.name} stderr read failed: ${errorMessage(error)}`
        terminateAndWait()
      })
      child.stdin?.on('error', (error) => {
        if (error?.code === 'EPIPE' || side.stdinErrored) return
        side.stdinErrored = true
        side.failure = side.failure ?? `${side.name} stdin write failed: ${errorMessage(error)}`
        terminateAndWait()
      })
      child.on('error', (error) => {
        if (finished || side.errored) return
        side.errored = true
        side.failure = side.failure ?? `${side.name} spawn failed: ${errorMessage(error)}`
        if (!side.launched) {
          side.closed = true
          side.finishedAt = now()
        }
        terminateAndWait()
        maybeFinish()
      })
      child.on('close', (code, signal) => {
        if (finished || side.closed) return
        side.closed = true
        side.closeCode = typeof code === 'number' ? code : null
        side.closeSignal = signal ?? null
        if (side.closeCode === null) {
          side.failure = side.failure ?? `process ended without an exit code (signal ${side.closeSignal ?? 'none'})`
        }
        if (side === downstream && !upstream.stdoutEnded && !upstream.closed && !terminated) {
          issues.push('downstream closed before upstream stdout ended; upstream was terminated')
          terminateAndWait()
          return
        }
        maybeFinish()
      })
    }

    const start = (side, spawnChild) => {
      try {
        const child = spawnChild()
        side.child = child
        side.launched = typeof child.pid === 'number'
        return true
      } catch (error) {
        side.failure = `${side.name} spawn failed: ${errorMessage(error)}`
        side.closed = true
        side.finishedAt = now()
        return false
      }
    }

    const upstreamStarted = start(upstream, spawnUpstream)
    if (upstreamStarted) attach(upstream)
    let downstreamStarted = false
    if (upstreamStarted) {
      downstreamStarted = start(downstream, spawnDownstream)
      if (downstreamStarted) attach(downstream)
    } else {
      downstream.failure = 'downstream was not started because upstream failed to start'
      downstream.closed = true
      downstream.finishedAt = now()
    }
    if (!upstreamStarted) {
      finish()
      return
    }
    if (!downstreamStarted) {
      upstream.failure = upstream.failure ?? 'upstream was terminated because downstream failed to start'
      terminateAndWait()
      return
    }

    try {
      upstream.child.stdout.pipe(downstream.child.stdin)
    } catch (error) {
      upstream.failure = upstream.failure ?? `upstream stdout could not be piped: ${errorMessage(error)}`
      downstream.failure = downstream.failure ?? 'downstream stdin could not be piped'
      terminateAndWait()
      return
    }
    try {
      upstream.child.stdin?.end(input)
    } catch (error) {
      upstream.failure = upstream.failure ?? `upstream stdin write failed: ${errorMessage(error)}`
      terminateAndWait()
      return
    }

    timer = setTimeout(() => {
      if (finished) return
      for (const side of [upstream, downstream]) {
        side.timedOut = true
        side.failure = side.failure ?? `timed out after ${budget} ms`
      }
      terminateAndWait()
    }, budget)
  })
}

/** Spawn both faces of a two-step pipeline case and run them concurrently. */
export function runPipelineCase({
  testCase,
  binDir,
  cwd,
  env,
  deadline,
  timeoutMs = PIPELINE_STEP_TIMEOUT_MS,
  captureLimit = PIPELINE_CAPTURE_BYTES,
  closeGraceMs = PIPELINE_CLOSE_GRACE_MS,
  now = Date.now,
}) {
  const steps = testCase?.steps
  if (!Array.isArray(steps) || steps.length !== 2) {
    throw new Error('a pipeline case must contain exactly two steps')
  }
  const spawnFace = step => () => spawn(path.join(binDir, `${step.face}.exe`), step.args, {
    cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false, detached: false,
  })
  return runPipeline({
    spawnUpstream: spawnFace(steps[0]),
    spawnDownstream: spawnFace(steps[1]),
    input: testCase.input,
    timeoutMs,
    captureLimit,
    deadline,
    closeGraceMs,
    now,
  })
}

/**
 * Run every pipeline case for every group and report PASS/FAIL. The caller
 * supplies the same compareStep used for the sequential cases; the returned
 * summary never marks a case passed while an issue or an unconfirmed close is
 * present.
 */
export async function runPipelineSuites({
  cases,
  groups,
  deadline,
  timeoutMs = PIPELINE_STEP_TIMEOUT_MS,
  captureLimit = PIPELINE_CAPTURE_BYTES,
  closeGraceMs = PIPELINE_CLOSE_GRACE_MS,
  compareStep,
  log = () => {},
}) {
  log('Pipelines (explicit --pipeline; concurrent direct upstream -> downstream streams, no shell):')
  let failed = 0
  let launched = 0
  for (const testCase of cases) {
    let passed = true
    const summaries = []
    for (const [label, group] of Object.entries(groups)) {
      const outcome = await runPipelineCase({
        testCase,
        binDir: group.binDir,
        cwd: group.cwd,
        env: group.env,
        deadline,
        timeoutMs,
        captureLimit,
        closeGraceMs,
      })
      launched += outcome.launched
      const issues = [
        ...compareStep(testCase.steps[0].expect, outcome.upstream),
        ...compareStep(testCase.steps[1].expect, outcome.downstream),
        ...outcome.issues,
      ]
      if (issues.length > 0) {
        passed = false
        for (const issue of issues) log(`  ${label} ${testCase.id}: ${issue}`)
      }
      const code = result => result.exitCode === null ? 'none' : result.exitCode
      summaries.push(`${label} upstream exit=${code(outcome.upstream)} stdout=${outcome.upstream.stdoutBytes}B; downstream exit=${code(outcome.downstream)} stdout=${outcome.downstream.stdoutBytes}B stderr=${outcome.downstream.stderrBytes}B`)
    }
    if (!passed) failed += 1
    log(`${passed ? 'PASS' : 'FAIL'} pipeline ${testCase.id} | ${summaries.join(' | ')}`)
  }
  return { failed, total: cases.length, launched }
}

/**
 * Deterministic child-process double for the pipeline tests. It records the
 * order of events and models pipe forwarding, EOF, errors, kill and close.
 */
export function createSimulatedProcess({ pid = 4242 } = {}) {
  const childListeners = new Map()
  const stdinListeners = new Map()
  const stdoutListeners = new Map()
  const stderrListeners = new Map()
  const events = []

  const record = (name, listeners, event, args) => {
    events.push(`${name}:${event}`)
    for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
  }
  const addListener = (listeners, event, listener) => {
    const list = listeners.get(event) ?? []
    list.push(listener)
    listeners.set(event, list)
  }
  const makeStream = (name, listeners) => {
    const stream = {
      destroyed: false,
      pipedTo: null,
      on(event, listener) {
        addListener(listeners, event, listener)
        return stream
      },
      pipe(destination) {
        stream.pipedTo = destination
        events.push(`${name}:pipe`)
        return destination
      },
      destroy() {
        stream.destroyed = true
      },
    }
    return stream
  }

  const child = {
    pid,
    killed: false,
    exitCode: null,
    signalCode: null,
    on(event, listener) {
      addListener(childListeners, event, listener)
      return child
    },
    kill() {
      child.killed = true
      events.push('child:kill')
      return true
    },
    unref() {},
  }
  const stdin = makeStream('stdin', stdinListeners)
  stdin.writes = []
  stdin.ended = false
  stdin.write = (chunk) => {
    stdin.writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    events.push('stdin:write')
    return true
  }
  stdin.end = (chunk) => {
    if (chunk !== undefined) stdin.write(chunk)
    stdin.ended = true
    // record() appends the event; a second push would double-count one EOF.
    record('stdin', stdinListeners, 'end', [chunk])
  }
  child.stdin = stdin
  child.stdout = makeStream('stdout', stdoutListeners)
  child.stderr = makeStream('stderr', stderrListeners)

  return {
    child,
    events,
    stdoutData(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      record('stdout', stdoutListeners, 'data', [bytes])
      child.stdout.pipedTo?.write?.(bytes)
    },
    stderrData(chunk) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      record('stderr', stderrListeners, 'data', [bytes])
    },
    stdoutEnd() {
      record('stdout', stdoutListeners, 'end', [])
      child.stdout.pipedTo?.end?.()
    },
    stderrEnd() {
      record('stderr', stderrListeners, 'end', [])
    },
    close(code, signal = null) {
      child.exitCode = typeof code === 'number' ? code : null
      child.signalCode = signal
      record('child', childListeners, 'close', [code, signal])
    },
    error(error) {
      record('child', childListeners, 'error', [error])
    },
    stdinError(error) {
      record('stdin', stdinListeners, 'error', [error])
    },
    stdoutError(error) {
      record('stdout', stdoutListeners, 'error', [error])
    },
    stderrError(error) {
      record('stderr', stderrListeners, 'error', [error])
    },
  }
}
