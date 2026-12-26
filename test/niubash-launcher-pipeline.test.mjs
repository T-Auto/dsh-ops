/** Contract for the manual Niubash comparison's opt-in concurrent pipelines.
 * These checks drive the pipeline engine with simulated child processes; they
 * spawn no process, run no comparison and never launch a face. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'
import { parseOptions } from './manual/niubash-launcher-compare.mjs'
import {
  runPipeline, createSimulatedProcess,
  PIPELINE_STEP_TIMEOUT_MS, PIPELINE_CAPTURE_BYTES, PIPELINE_CLOSE_GRACE_MS,
} from './manual/niubash-launcher-pipeline.mjs'

const mainSource = fs.readFileSync(path.join(PACKAGE_ROOT, 'test/manual/niubash-launcher-compare.mjs'), 'utf8')
const moduleSource = fs.readFileSync(path.join(PACKAGE_ROOT, 'test/manual/niubash-launcher-pipeline.mjs'), 'utf8')

const REQUIRED_ARGS = [
  '--launcher', 'C:\\inputs\\launcher.exe',
  '--winuxcmd', 'C:\\inputs\\winuxcmd.exe',
  '--launcher-sha256', 'a'.repeat(64),
  '--winuxcmd-sha256', 'b'.repeat(64),
  '--workdir', 'D:\\isolation',
]

const flush = () => new Promise(resolve => setImmediate(resolve))
function track(promise) {
  const state = { settled: false, value: undefined, error: undefined }
  promise.then(
    (value) => { state.settled = true; state.value = value },
    (error) => { state.settled = true; state.error = error },
  )
  return state
}

await test('--pipeline is an explicit, repeatable-refused opt-in and never implied by --timing', () => {
  const defaults = parseOptions(REQUIRED_ARGS)
  assert.equal(defaults.pipeline, false)
  assert.equal(defaults.timing, false)
  const timing = parseOptions([...REQUIRED_ARGS, '--timing'])
  assert.equal(timing.timing, true)
  assert.equal(timing.pipeline, false)
  const pipeline = parseOptions([...REQUIRED_ARGS, '--pipeline'])
  assert.equal(pipeline.pipeline, true)
  assert.equal(pipeline.timing, false)
  const both = parseOptions([...REQUIRED_ARGS, '--pipeline', '--timing'])
  assert.equal(both.pipeline, true)
  assert.equal(both.timing, true)
  assert.throws(() => parseOptions([...REQUIRED_ARGS, '--pipeline', '--pipeline']), /duplicate option: --pipeline/u)
  assert.throws(() => parseOptions([...REQUIRED_ARGS, '--pipeline=true']), /unknown argument: --pipeline=true/u)
  assert.throws(() => parseOptions([...REQUIRED_ARGS, '--pipeline', 'value']), /unknown argument: value/u)
})

await test('static contract: no pipeline process without --pipeline and no shell or external tool', () => {
  assert.match(mainSource, /'--pipeline'/u)
  assert.match(mainSource, /if \(pipeline\) \{\n    console\.log\(''\)\n    pipelineSummary = await runPipelineSuites\(/u)
  assert.equal((mainSource.match(/await runPipelineSuites\(/gu) ?? []).length, 1)
  assert.match(mainSource, /async function runSuite\(staging, \{ timing = false \} = \{\}\) \{/u)
  assert.match(mainSource, /const pipeline = arguments\[2\] === true/u)
  assert.match(mainSource, /return await runSuite\(staging, \{ timing: options\.timing \}, options\.pipeline\)/u)
  assert.match(mainSource, /const PIPELINE_CASE_IDS = Object\.freeze\(\['pipe-printf-grep', 'pipe-cat-tr'\]\)/u)
  assert.match(mainSource, /timeoutMs: STEP_TIMEOUT_MS/u)
  assert.match(mainSource, /captureLimit: MAX_CAPTURE_BYTES/u)
  assert.match(moduleSource, /\.\.\.compareStep\(testCase\.steps\[0\]\.expect, outcome\.upstream\)/u)
  assert.match(moduleSource, /\.\.\.compareStep\(testCase\.steps\[1\]\.expect, outcome\.downstream\)/u)
  assert.match(moduleSource, /upstream\.child\.stdout\.pipe\(downstream\.child\.stdin\)/u)
  assert.match(moduleSource, /shell: false/u)
  assert.match(moduleSource, /stdio: \['pipe', 'pipe', 'pipe'\]/u)
  assert.doesNotMatch(moduleSource, /spawnSync|execSync|execFile|shell: true|cmd\.exe|powershell|taskkill/iu)
  assert.equal(PIPELINE_STEP_TIMEOUT_MS, 10_000)
  assert.equal(PIPELINE_CAPTURE_BYTES, 64 * 1024)
  assert.equal(PIPELINE_CLOSE_GRACE_MS, 1_000)
})

await test('a successful simulated pipeline forwards data in order, ends downstream stdin at EOF and waits for both closes', async () => {
  const upstream = createSimulatedProcess({ pid: 1001 })
  const downstream = createSimulatedProcess({ pid: 1002 })
  const pending = runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    input: Buffer.from('seed\n'),
    timeoutMs: 1_000,
    captureLimit: 64,
    closeGraceMs: 25,
  })
  const state = track(pending)
  assert.ok(upstream.events.includes('stdout:pipe'))
  assert.equal(upstream.child.stdin.ended, true)
  assert.deepEqual(upstream.child.stdin.writes, [Buffer.from('seed\n')])

  upstream.stdoutData('alpha\n')
  upstream.stdoutData('beta\n')
  assert.deepEqual(downstream.child.stdin.writes, [Buffer.from('alpha\n'), Buffer.from('beta\n')])
  assert.equal(downstream.child.stdin.ended, false)
  upstream.stdoutEnd()
  assert.equal(downstream.child.stdin.ended, true)
  assert.deepEqual(downstream.events.filter(event => event.startsWith('stdin:')), ['stdin:write', 'stdin:write', 'stdin:end'])

  upstream.close(0)
  await flush()
  assert.equal(state.settled, false, 'the pipeline must not resolve before the downstream child closes')
  downstream.close(0)
  const result = await pending
  assert.equal(state.settled, true)
  assert.equal(result.launched, 2)
  assert.equal(result.issues.length, 0)
  assert.equal(result.upstream.exitCode, 0)
  assert.equal(result.downstream.exitCode, 0)
  assert.equal(result.upstream.stdout.toString(), 'alpha\nbeta\n')
  assert.equal(result.upstream.failure, null)
  assert.equal(result.downstream.failure, null)
  const pipeIndex = upstream.events.indexOf('stdout:pipe')
  const firstDataIndex = upstream.events.indexOf('stdout:data')
  const endIndex = upstream.events.indexOf('stdout:end')
  assert.ok(pipeIndex < firstDataIndex && firstDataIndex < endIndex, 'pipe, data and EOF must keep their order')
})

await test('stdout, stderr, byte counts and both exit codes are captured independently', async () => {
  const upstream = createSimulatedProcess()
  const downstream = createSimulatedProcess()
  const pending = runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    timeoutMs: 1_000,
    closeGraceMs: 25,
  })
  upstream.stdoutData('out')
  upstream.stderrData('warn')
  downstream.stdoutData('done')
  downstream.stderrData('err')
  upstream.stdoutEnd()
  upstream.close(0)
  downstream.close(2)
  const result = await pending
  assert.equal(result.upstream.exitCode, 0)
  assert.equal(result.downstream.exitCode, 2)
  assert.equal(result.upstream.stderr.toString(), 'warn')
  assert.equal(result.downstream.stdout.toString(), 'done')
  assert.equal(result.downstream.stderr.toString(), 'err')
  assert.equal(result.upstream.stdoutBytes, 3)
  assert.equal(result.downstream.stdoutBytes, 4)
  assert.equal(result.downstream.stderrBytes, 3)
  assert.equal(result.issues.length, 0)
})

await test('a timeout kills both direct children and reports failure when close is not confirmed', async () => {
  const upstream = createSimulatedProcess()
  const downstream = createSimulatedProcess()
  const result = await runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    timeoutMs: 20,
    closeGraceMs: 20,
  })
  assert.equal(upstream.child.killed, true)
  assert.equal(downstream.child.killed, true)
  assert.equal(result.upstream.timedOut, true)
  assert.equal(result.downstream.timedOut, true)
  assert.match(result.upstream.failure, /timed out after 20 ms/u)
  assert.match(result.downstream.failure, /timed out after 20 ms/u)
  assert.ok(result.issues.some(issue => /did not confirm close/u.test(issue)))
})

await test('an exhausted total deadline spawns neither side and reports the failure', async () => {
  let spawned = 0
  const result = await runPipeline({
    spawnUpstream: () => { spawned += 1; return createSimulatedProcess().child },
    spawnDownstream: () => { spawned += 1; return createSimulatedProcess().child },
    deadline: Date.now() - 1,
  })
  assert.equal(spawned, 0)
  assert.equal(result.launched, 0)
  assert.match(result.upstream.failure, /deadline was exhausted before this pipeline/u)
  assert.match(result.downstream.failure, /deadline was exhausted before this pipeline/u)
  assert.equal(result.upstream.launched, false)
  assert.equal(result.downstream.launched, false)
})

await test('a synchronous upstream start failure never starts the downstream side', async () => {
  let downstreamSpawned = false
  const result = await runPipeline({
    spawnUpstream: () => { throw new Error('upstream boom') },
    spawnDownstream: () => { downstreamSpawned = true; return createSimulatedProcess().child },
    timeoutMs: 100,
    closeGraceMs: 20,
  })
  assert.equal(downstreamSpawned, false)
  assert.match(result.upstream.failure, /upstream spawn failed: upstream boom/u)
  assert.match(result.downstream.failure, /not started because upstream failed to start/u)
  assert.equal(result.launched, 0)
})

await test('a synchronous downstream start failure terminates the already started upstream side', async () => {
  const upstream = createSimulatedProcess()
  const result = await runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => { throw new Error('downstream boom') },
    timeoutMs: 100,
    closeGraceMs: 20,
  })
  assert.equal(upstream.child.killed, true)
  assert.match(result.downstream.failure, /downstream spawn failed: downstream boom/u)
  assert.match(result.upstream.failure, /terminated because downstream failed to start/u)
  assert.ok(result.issues.some(issue => /did not confirm close/u.test(issue)))
})

await test('an asynchronous spawn error on an unstarted child closes it and terminates the other side', async () => {
  const upstream = createSimulatedProcess({ pid: null })
  const downstream = createSimulatedProcess()
  const pending = runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    timeoutMs: 1_000,
    closeGraceMs: 20,
  })
  const state = track(pending)
  upstream.error(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))
  assert.equal(upstream.child.killed, false, 'a child that never launched must not be killed')
  assert.equal(downstream.child.killed, true)
  downstream.close(0)
  const result = await pending
  assert.equal(state.settled, true)
  assert.match(result.upstream.failure, /upstream spawn failed: spawn ENOENT/u)
  assert.equal(result.upstream.launched, false)
  assert.equal(result.downstream.exitCode, 0)
  assert.equal(result.issues.length, 0)
})

await test('a downstream close after upstream stdout EOF is not an early close', async () => {
  const upstream = createSimulatedProcess()
  const downstream = createSimulatedProcess()
  const pending = runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    timeoutMs: 1_000,
    closeGraceMs: 20,
  })
  upstream.stdoutEnd()
  downstream.close(0)
  assert.equal(upstream.child.killed, false)
  upstream.close(0)
  const result = await pending
  assert.equal(result.issues.length, 0)
  assert.equal(result.downstream.exitCode, 0)
  assert.equal(result.upstream.exitCode, 0)
})

await test('an early downstream close terminates upstream and records the failure', async () => {
  const upstream = createSimulatedProcess()
  const downstream = createSimulatedProcess()
  const pending = runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    timeoutMs: 1_000,
    closeGraceMs: 20,
  })
  downstream.close(0)
  assert.equal(upstream.child.killed, true)
  upstream.close(0)
  const result = await pending
  assert.ok(result.issues.some(issue => /downstream closed before upstream stdout ended/u.test(issue)))
  assert.equal(result.upstream.exitCode, 0)
  assert.equal(result.downstream.exitCode, 0)
})

await test('a capture overflow terminates both sides and never reports success', async () => {
  const upstream = createSimulatedProcess()
  const downstream = createSimulatedProcess()
  const pending = runPipeline({
    spawnUpstream: () => upstream.child,
    spawnDownstream: () => downstream.child,
    timeoutMs: 1_000,
    captureLimit: 4,
    closeGraceMs: 20,
  })
  upstream.stdoutData('12345')
  const result = await pending
  assert.equal(result.upstream.overflow, true)
  assert.match(result.upstream.failure, /stdout exceeded the 4 byte capture limit/u)
  assert.equal(upstream.child.killed, true)
  assert.equal(downstream.child.killed, true)
  assert.ok(result.issues.some(issue => /did not confirm close/u.test(issue)))
})

await test('EPIPE is left to the close path while other stdin errors fail and terminate', async () => {
  const upstreamOne = createSimulatedProcess()
  const downstreamOne = createSimulatedProcess()
  const pendingOne = runPipeline({
    spawnUpstream: () => upstreamOne.child,
    spawnDownstream: () => downstreamOne.child,
    timeoutMs: 1_000,
    closeGraceMs: 20,
  })
  downstreamOne.stdinError(Object.assign(new Error('EPIPE'), { code: 'EPIPE' }))
  upstreamOne.close(0)
  downstreamOne.close(0)
  const clean = await pendingOne
  assert.equal(clean.upstream.failure, null)
  assert.equal(clean.downstream.failure, null)
  assert.equal(clean.issues.length, 0)

  const upstreamTwo = createSimulatedProcess()
  const downstreamTwo = createSimulatedProcess()
  const pendingTwo = runPipeline({
    spawnUpstream: () => upstreamTwo.child,
    spawnDownstream: () => downstreamTwo.child,
    timeoutMs: 1_000,
    closeGraceMs: 20,
  })
  upstreamTwo.stdinError(new Error('disk full'))
  assert.equal(upstreamTwo.child.killed, true)
  assert.equal(downstreamTwo.child.killed, true)
  upstreamTwo.close(0)
  downstreamTwo.close(0)
  const failed = await pendingTwo
  assert.match(failed.upstream.failure, /upstream stdin write failed: disk full/u)
})

report('niubash-launcher-pipeline')
