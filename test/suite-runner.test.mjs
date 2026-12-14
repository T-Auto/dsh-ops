import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { assert, test, report, withTempDir, PACKAGE_ROOT, CPU_PROCESS_TIMEOUT_MS } from './lib/harness.mjs'
import { runPool, runSuite, testJobs } from './lib/suite-runner.mjs'
import { createRunRoot, fixedRootPath, isInside, removeRunRoot, rootCandidates } from './lib/test-roots.mjs'

await test('CPU-bound subprocesses get contention headroom below the CI suite watchdog', () => {
  assert.equal(CPU_PROCESS_TIMEOUT_MS, 120_000)
  assert.ok(CPU_PROCESS_TIMEOUT_MS < 300_000)
})

await test('jobs defaults to host parallelism and rejects invalid budgets', async () => {
  assert.ok(testJobs('') >= 1)
  assert.equal(testJobs('1'), 1)
  assert.equal(testJobs('4'), 4)
  for (const raw of ['0', '-1', '1.5', 'NaN', 'Infinity']) assert.throws(() => testJobs(raw), /DSH_OPS_TEST_JOBS/)
})

await test('the fixture root is fixed outside the checkout, even when TEMP points inside it', async () => {
  const inRepo = path.join(PACKAGE_ROOT, '.tmp-w-r6-in-repo')
  const candidates = rootCandidates(PACKAGE_ROOT, { ambient: inRepo })
  assert.ok(candidates.length > 0)
  for (const candidate of candidates) assert.equal(isInside(PACKAGE_ROOT, candidate), false, `${candidate} must stay outside the checkout`)
  const fixed = fixedRootPath(PACKAGE_ROOT, { ambient: inRepo })
  assert.equal(fixed, fixedRootPath(PACKAGE_ROOT, { ambient: inRepo }), 'the root is fixed, not random per process')
  assert.equal(isInside(PACKAGE_ROOT, fixed), false, 'an in-repo TEMP must not move the fixtures into the checkout')
  assert.notEqual(path.dirname(fixed), inRepo, 'the in-repo TEMP is not used as the base')
  await withTempDir('outside-ambient', async ambient => {
    const fromOutside = fixedRootPath(PACKAGE_ROOT, { ambient })
    assert.equal(isInside(PACKAGE_ROOT, fromOutside), false)
    assert.equal(path.dirname(fromOutside), ambient, 'an ordinary platform temp is used as-is')
  })
  const created = createRunRoot({ packageRoot: PACKAGE_ROOT, ambient: inRepo })
  try {
    assert.ok(fs.statSync(created.run).isDirectory())
    assert.equal(isInside(created.root, created.run), true)
    assert.equal(isInside(PACKAGE_ROOT, created.root), false)
    assert.equal(isInside(PACKAGE_ROOT, created.run), false)
  } finally {
    assert.equal(removeRunRoot(created.run), true)
    assert.equal(fs.existsSync(created.run), false)
  }
})

await test('bounded workers overlap, run every suite once, then run exclusives alone', async () => {
  for (const jobs of [1, 3]) {
    const suites = ['a', 'b', 'exclusive', 'c', 'd']
    let active = 0, peak = 0
    const seen = [], finished = []
    let release
    const barrier = new Promise(resolve => { release = resolve })
    await runPool(suites, { jobs, exclusive: new Set(['exclusive']), run: async suite => {
      if (suite === 'exclusive') {
        assert.equal(active, 0)
        assert.equal(finished.length, 4)
      }
      active++
      peak = Math.max(peak, active)
      seen.push(suite)
      // Deterministic overlap assertion, not a timing-dependent sleep.
      if (jobs > 1 && seen.length <= jobs) {
        if (seen.length === jobs) release()
        await barrier
      }
      active--
      finished.push(suite)
    } })
    assert.equal(peak, jobs)
    assert.deepEqual([...seen].sort(), [...suites].sort())
    assert.equal(seen.at(-1), 'exclusive')
  }
})

await test('suite processes isolate TEMP, TMP, DSH_HOME and remove their homes, buffer both streams, preserve skips and failures', async () => {
  await withTempDir('suite-runner', async root => {
    const suite = path.join(root, 'fixture.mjs')
    fs.writeFileSync(suite, `import os from 'node:os'
import path from 'node:path'
console.log(JSON.stringify({ home: process.env.DSH_HOME, temp: process.env.TEMP, tmp: process.env.TMP, tmpdir: os.tmpdir(), root: process.env.DSH_OPS_TEST_ROOT }))
console.error('stderr fixture')
process.exit(Number(process.env.FIXTURE_EXIT))`)
    const runRoot = path.join(root, 'runs')
    fs.mkdirSync(runRoot)
    const results = await Promise.all([0, 77, 3].map(code => runSuite(suite, {
      cwd: PACKAGE_ROOT, env: { FIXTURE_EXIT: String(code) }, timeoutMs: 10000, runRoot,
    })))
    assert.deepEqual(results.map(result => result.status), [0, 77, 3])
    const spawnFailure = await runSuite(suite, { cwd: path.join(root, 'missing'), timeoutMs: 10000, runRoot })
    assert.equal(spawnFailure.status, null)
    assert.equal(spawnFailure.timedOut, false)
    assert.match(spawnFailure.output, /ENOENT/)
    const seen = results.map(result => JSON.parse(result.output.split('\n').find(line => line.startsWith('{'))))
    assert.equal(new Set(seen.map(value => value.home)).size, 3)
    for (const value of seen) {
      assert.equal(value.temp, path.join(value.root, 'tmp'), 'TEMP points at the suite root\'s tmp directory')
      assert.equal(value.tmp, value.temp, 'TMP points at the same directory as TEMP')
      assert.equal(value.tmpdir, value.temp, 'os.tmpdir() resolves TEMP')
      assert.equal(value.home, path.join(value.root, 'home'), 'DSH_HOME points at the suite root\'s home directory')
      assert.equal(isInside(value.root, value.home), true, 'the home lives below the suite root')
      assert.equal(isInside(value.home, value.temp), false, 'TEMP is not inside DSH_HOME, so panel capture stays usable')
      assert.equal(isInside(value.temp, value.home), false, 'DSH_HOME is not inside TEMP, so fixture locations stay distinguishable')
      assert.equal(isInside(runRoot, value.root), true, 'the suite root lives below the run root')
      assert.equal(isInside(PACKAGE_ROOT, value.home), false, 'the home is outside the checkout')
    }
    for (const [index, result] of results.entries()) {
      assert.match(result.output, /stderr fixture/)
      assert.equal(result.timedOut, false)
      assert.ok(result.durationMs > 0)
      assert.equal(fs.existsSync(seen[index].home), false)
    }
  })
})

await test('concurrent suites that execute the staged payload each get a private copy', async () => {
  await withTempDir('payload-isolation', async root => {
    const source = path.join(root, 'staged')
    fs.mkdirSync(path.join(source, 'winuxcmd'), { recursive: true })
    fs.writeFileSync(path.join(source, 'niu.exe'), 'STAGED')
    fs.writeFileSync(path.join(source, 'winuxcmd', 'usr.txt'), 'keep')
    const suite = path.join(root, 'fixture.mjs')
    fs.writeFileSync(suite, `import fs from 'node:fs'
import path from 'node:path'
const payload = process.env.DSH_OPS_TEST_NIUBASH
// Executing the staged payload writes this next to the executable.
fs.mkdirSync(path.join(path.dirname(payload), 'winuxcmd', 'dev'), { recursive: true })
console.log(JSON.stringify({ home: process.env.DSH_HOME, payload, bytes: fs.readFileSync(payload, 'utf8') }))`)
    const runRoot = path.join(root, 'runs')
    fs.mkdirSync(runRoot)
    const results = await Promise.all([0, 1].map(() => runSuite(suite, {
      cwd: PACKAGE_ROOT, payloadSource: source, timeoutMs: 10000, runRoot,
    })))
    const seen = results.map(result => JSON.parse(result.output))
    for (const value of seen) {
      assert.equal(value.bytes, 'STAGED', 'the private copy carries the frozen bytes')
      assert.equal(value.payload, path.join(value.home, 'niubash-payload', 'niu.exe'))
      assert.equal(isInside(value.home, value.payload), true)
      assert.equal(isInside(PACKAGE_ROOT, value.payload), false)
    }
    assert.notEqual(seen[0].payload, seen[1].payload, 'two concurrent suites never share one payload path')
    assert.equal(fs.readFileSync(path.join(source, 'niu.exe'), 'utf8'), 'STAGED', 'the shared staged payload is untouched')
    assert.equal(fs.existsSync(path.join(source, 'winuxcmd', 'dev')), false, 'spawn-time state stays in the private copy')
  })
})

await test('deadline stops a suite once even when the removed retry environment is present', async () => {
  await withTempDir('suite-deadline', async root => {
    const suite = path.join(root, 'fixture.mjs')
    const calls = path.join(root, 'calls')
    fs.writeFileSync(suite, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(calls)}, 'once\\n'); setInterval(() => {}, 1000)`)
    const result = await runSuite(suite, { cwd: PACKAGE_ROOT, env: { DSH_OPS_RETRY_TIMEOUTS: '1' }, timeoutMs: 5000 })
    assert.equal(result.timedOut, true)
    assert.notEqual(result.status, 0)
    assert.match(result.output, /exceeded the 5s suite deadline/)
    assert.equal(fs.readFileSync(calls, 'utf8'), 'once\n')
  })
})

await test('real CLI preserves skip policy, blocks output, durations and one-shot timeout failure', async () => {
  await withTempDir('suite-cli', async root => {
    const preload = path.join(root, 'driver.cjs')
    const calls = path.join(root, 'calls')
    const testDir = path.join(PACKAGE_ROOT, 'test')
    const staged = path.join(root, 'staged-niubash')
    fs.mkdirSync(staged)
    fs.writeFileSync(path.join(staged, 'niu.exe'), 'STAGED')
    fs.writeFileSync(preload, `
const fs = require('node:fs'), cp = require('node:child_process'), path = require('node:path');
const originalRead = fs.readdirSync, originalSpawn = cp.spawn;
if (process.env.FIXTURE_TIMERS === '1') {
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => { console.log('fixture watchdog ' + ms); return schedule(fn, ms, ...args); };
}
fs.readdirSync = (directory, ...args) => path.resolve(String(directory)) === ${JSON.stringify(testDir)}
  ? ['pass.test.mjs', 'skip.test.mjs', 'hang.test.mjs', 'permissions.test.mjs',
    'preset-registration.test.mjs', 'niubash-faces-consistency.test.mjs',
    'niubash-consumer.test.mjs', 'niubash-preparation.test.mjs', 'niubash-security-host.test.mjs'] : originalRead(directory, ...args);
cp.spawn = (command, args, options) => {
  if (process.env.FIXTURE_SPAWN_ERROR === '1') {
    const child = new (require('node:events').EventEmitter)();
    child.stdout = new (require('node:stream').PassThrough)();
    child.stderr = new (require('node:stream').PassThrough)();
    queueMicrotask(() => child.emit('error', new Error('fixture spawn ENOENT')));
    return child; // Deliberately no close event after the failed spawn.
  }
  const label = path.basename(args[0]);
  fs.appendFileSync(${JSON.stringify(calls)}, label + '\\n');
  let source;
  if (label.startsWith('hang')) source = 'setInterval(() => {}, 1000)';
  else if (label === 'preset-registration.test.mjs') source = \`
    const home = process.env.DSH_HOME, path = require('node:path');
    const inside = value => {
      const relative = path.relative(${JSON.stringify(PACKAGE_ROOT)}, value);
      return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
    };
    if (inside(home) || inside(process.env.TEMP) || inside(process.env.TMP)) { console.error('fixture root inside checkout: ' + home); process.exit(5) }
    let resolved = false;
    try { require('node:module').createRequire(path.join(home, 'anchor.cjs')).resolve('@deepseek-ai/dsh-app-boot'); resolved = true } catch {}
    if (resolved) { console.error('resolved a checkout package from the fixture root: ' + home); process.exit(6) }
    console.log('isolated ' + home); process.exit(0)\`;
  else if (label.startsWith('niubash-')) source = 'console.log("payload " + process.env.DSH_OPS_TEST_NIUBASH); process.exit(0)';
  else source = 'console.log("fixture begin"); console.error("fixture end"); process.exit(' + (label.startsWith('skip') ? 77 : 0) + ')';
  return originalSpawn(command, ['-e', source], options);
};
require('node:module').syncBuiltinESMExports();
`)
    const invoke = (filters, env = {}) => spawnSync(process.execPath,
      ['--import', pathToFileURL(preload).href, path.join(testDir, 'run.mjs'), ...filters], {
        cwd: PACKAGE_ROOT, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, DSH_OPS_TEST_JOBS: '2', DSH_OPS_SUITE_TIMEOUT_MS: '10000',
          DSH_OPS_REQUIRE_RUNTIME: '', DSH_OPS_ALLOW_SKIPS: '', DSH_OPS_RETRY_TIMEOUTS: '',
          DSH_OPS_TEST_NIUBASH: '', DSH_OPS_TEST_BASH: '', ...env },
      })
    const unmatched = invoke(['no-match'])
    assert.equal(unmatched.status, 1)
    assert.match(unmatched.stderr, /no suites matched/)
    const invalid = invoke(['pass'], { DSH_OPS_TEST_JOBS: '0' })
    assert.equal(invalid.status, 2)
    assert.match(invalid.stderr, /invalid DSH_OPS_TEST_JOBS/)
    const spawnFailure = invoke(['pass'], { FIXTURE_SPAWN_ERROR: '1' })
    assert.equal(spawnFailure.status, 1, spawnFailure.stdout + spawnFailure.stderr)
    assert.match(spawnFailure.stdout, /fixture spawn ENOENT/)
    assert.match(spawnFailure.stderr, /pass.test.mjs exited null/)
    assert.doesNotMatch(spawnFailure.stdout, /exceeded.*suite deadline/)
    // permissions shares expensive process-wide resources (PowerShell ACL work,
    // host boot, PTC launches), and the faces suite spawns one winuxcmd per declared
    // face; both fit their unchanged deadline only outside the pool.
    fs.writeFileSync(calls, '')
    const heavy = invoke(['pass', 'permissions', 'niubash-faces-consistency'], { DSH_OPS_TEST_JOBS: '2' })
    assert.equal(heavy.status, 0, heavy.stdout + heavy.stderr)
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'),
      ['pass.test.mjs', 'permissions.test.mjs', 'niubash-faces-consistency.test.mjs'])
    fs.writeFileSync(calls, '')
    const exclusive = invoke(['pass', 'niubash-consumer'], { FIXTURE_TIMERS: '1', DSH_OPS_SUITE_TIMEOUT_MS: '' })
    assert.equal(exclusive.status, 0, exclusive.stdout + exclusive.stderr)
    assert.match(exclusive.stdout, /fixture watchdog 120000/)
    assert.match(exclusive.stdout, /fixture watchdog 300000/)
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), ['pass.test.mjs', 'niubash-consumer.test.mjs'])
    const override = invoke(['niubash-consumer'], { FIXTURE_TIMERS: '1', DSH_OPS_SUITE_TIMEOUT_MS: '650000' })
    assert.equal(override.status, 0, override.stdout + override.stderr)
    assert.match(override.stdout, /fixture watchdog 650000/)
    fs.writeFileSync(calls, '')
    const independent = invoke(['pass', 'niubash-preparation', 'niubash-security-host'])
    assert.equal(independent.status, 0, independent.stdout + independent.stderr)
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'),
      ['niubash-preparation.test.mjs', 'niubash-security-host.test.mjs', 'pass.test.mjs'],
      'private prepared runtimes enter the pool before the short tail, not the exclusive phase')
    // An in-checkout ambient TEMP used to move every fixture root into the
    // checkout, where module resolution and the ACL ownership probe answered a
    // different question. The runner must keep the suite root outside it.
    const inRepo = path.join(PACKAGE_ROOT, '.tmp-w-r6-cli-in-repo')
    fs.mkdirSync(inRepo, { recursive: true })
    try {
      const isolated = invoke(['preset-registration'], { TEMP: inRepo, TMP: inRepo })
      assert.equal(isolated.status, 0, isolated.stdout + isolated.stderr)
      assert.match(isolated.stdout, /isolated /)
      assert.match(isolated.stdout, /temp root .*dsh-ops-test-[0-9a-f]{8}/)
      assert.doesNotMatch(isolated.stdout, /temp root .*\.tmp-w-r6-cli-in-repo/)
    } finally {
      fs.rmSync(inRepo, { recursive: true, force: true })
    }
    fs.writeFileSync(calls, '')
    const payloads = invoke(['niubash-faces-consistency', 'niubash-security-host'],
      { DSH_OPS_TEST_NIUBASH: path.join(staged, 'niu.exe') })
    assert.equal(payloads.status, 0, payloads.stdout + payloads.stderr)
    const copied = payloads.stdout.split(/\r?\n/).filter(line => line.startsWith('payload ')).map(line => line.slice('payload '.length))
    assert.equal(copied.length, 2)
    assert.notEqual(copied[0], copied[1], 'the two payload suites never execute one shared staged tree')
    for (const file of copied) {
      assert.equal(path.basename(file), 'niu.exe')
      assert.equal(fs.existsSync(file), false, 'the private copy is removed with its suite home')
      assert.equal(isInside(PACKAGE_ROOT, file), false)
    }
    assert.equal(fs.readFileSync(path.join(staged, 'niu.exe'), 'utf8'), 'STAGED')
    const normal = invoke(['pass', 'skip'])
    assert.equal(normal.status, 0, normal.stdout + normal.stderr)
    assert.match(normal.stdout, /1 suite\(s\) passed, 1 skipped/)
    assert.match(normal.stdout, /=== pass.test.mjs \([\d.]+s\)\r?\n(?:fixture begin\r?\nfixture end|fixture end\r?\nfixture begin)/)
    assert.match(normal.stdout, /10 slowest suites:/)
    const strict = invoke(['skip'], { DSH_OPS_REQUIRE_RUNTIME: '1' })
    assert.equal(strict.status, 1, strict.stdout + strict.stderr)
    assert.match(strict.stderr, /skipped while DSH_OPS_REQUIRE_RUNTIME=1/)
    const allowed = invoke(['skip'], { DSH_OPS_REQUIRE_RUNTIME: '1', DSH_OPS_ALLOW_SKIPS: 'skip' })
    assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr)
    const deadline = invoke(['hang'], { DSH_OPS_SUITE_TIMEOUT_MS: '1500' })
    assert.equal(deadline.status, 1, deadline.stdout + deadline.stderr)
    assert.match(deadline.stdout, /exceeded the 2s suite deadline/)
    assert.match(deadline.stderr, /1 of 1 suite\(s\) failed/)
    assert.equal(fs.readFileSync(calls, 'utf8').split('\n').filter(label => label === 'hang.test.mjs').length, 1)
  })
})

report('suite-runner')
