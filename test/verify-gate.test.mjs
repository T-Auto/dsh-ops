/** Exercise the gate CLI verdict with deterministic subprocess exits, not a release/security run. */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { assert, test, report, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'

const REQUIRED = ['native-tools-registration', 'native-publication']

await test('--keep-going includes artifact and required-suite failures in its exit code and JSON verdict', async () => {
  await withTempDir('verify-gate', root => {
    const preload = path.join(root, 'steps.cjs')
    const count = fs.readdirSync(path.join(PACKAGE_ROOT, 'test')).filter(name => name.endsWith('.test.mjs')).length
    // Only step subprocesses are replaced. The CLI, summary parsing, artifact discovery,
    // failure collection and final process.exit are real. No suite or sandbox is simulated as safe.
    fs.writeFileSync(preload, `
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const spawn = cp.spawn;
const required = ${JSON.stringify(REQUIRED)};
const realReaddirSync = fs.readdirSync;
fs.readdirSync = (dir, ...rest) => {
  const entries = realReaddirSync(dir, ...rest);
  const missing = process.env.GATE_MISSING_NATIVE_SUITE;
  if (missing && /\\/test\\/?$/.test(String(dir).replace(/\\\\/g, '/'))) {
    return entries.filter(name => name !== missing + '.test.mjs');
  }
  return entries;
};
cp.spawn = (command, args, options) => {
  const joined = args.join(' ');
  let output = '', code = 0;
  if (joined === 'run validate:manifest') output = 'validate-manifest: all 89 checks passed';
  if (joined === 'test/run.mjs') {
    const total = ${count} - (process.env.GATE_MISSING_NATIVE_SUITE ? 1 : 0);
    const omitted = process.env.GATE_OMIT_NATIVE_SUITE;
    const missing = process.env.GATE_MISSING_NATIVE_SUITE;
    const headers = required
      .filter(name => name !== omitted && name !== missing)
      .map(name => '=== ' + name + '.test.mjs (0.10s)');
    const lines = ['dsh-ops test: ' + total + ' suites, 4 worker(s)', ...headers];
    const skipped = [process.env.GATE_NATIVE_SKIP, process.env.GATE_ALLOWED_SKIP, process.env.GATE_UNEXPECTED_SKIP]
      .filter(name => typeof name === 'string' && name !== '');
    for (const name of skipped) lines.push('--- ' + name + '.test.mjs skipped');
    const failed = process.env.GATE_NATIVE_FAIL;
    if (failed) {
      lines.push('--- ' + failed + '.test.mjs exited 1');
      lines.push('dsh-ops test: 1 of ' + total + ' suite(s) failed');
      code = 1;
    } else if (skipped.length > 0) {
      lines.push('dsh-ops test: ' + (total - skipped.length) + ' suite(s) passed, ' + skipped.length + ' skipped');
    } else {
      lines.push('dsh-ops test: ' + total + ' suite(s) passed');
    }
    output = lines.join('\\n');
    const artifact = options.env.DSH_OPS_GATE_TARBALL;
    if (!artifact || fs.readFileSync(artifact, 'utf8') !== 'orchestration fixture'
        || fs.readFileSync(artifact + '.json', 'utf8').trim() !== 'pack report') code = 32;
    if (options.env.DSH_OPS_SUITE_TIMEOUT_MS !== '300000') code = 31;
  }
  if (args[0] === 'pack' && args.includes('--json')) output = 'pack report';
  if (args[0] === 'pack') fs.writeFileSync(path.join(args[args.indexOf('--pack-destination') + 1], 'fixture.tgz'), 'orchestration fixture');
  if (process.env.GATE_ARTIFACT_FAILURE === 'unpack' && args[0] === '-xzf') code = 23;
  if (process.env.GATE_ARTIFACT_FAILURE === 'closure' && args.includes('--root')) code = 29;
  return spawn(process.execPath, ['-e', 'console.log(' + JSON.stringify(output) + '); process.exitCode = ' + code],
    { ...options, shell: false });
};
require('node:module').syncBuiltinESMExports();
`)
    const loader = path.join(root, 'pinned-fixture.mjs')
    const payloadUrl = pathToFileURL(path.join(PACKAGE_ROOT, 'lib/cli/niubash-payload.js')).href
    const pinnedUrl = pathToFileURL(path.join(PACKAGE_ROOT, 'lib/shells/pinned.js')).href
    // This is an orchestration test, not a payload verifier. Isolate the in-process
    // fixture-acquisition seam as well as subprocess steps; never borrow a host Bash.
    fs.writeFileSync(loader, `
export async function load(url, context, next) {
  if (url === ${JSON.stringify(payloadUrl)}) return { format: 'module', shortCircuit: true,
    source: 'export const NIUBASH_PIN = { archive: "fixture.zip" }, NIUBASH_PACKAGE_PATH = "runtime/fixture"; export function verifyNiubashTree() { return "fixture-niu.exe" } export function verifyNiubashPackageDir() { return "fixture-niu.exe" }' };
  if (url === ${JSON.stringify(pinnedUrl)}) return { format: 'module', shortCircuit: true,
    source: 'export function pinnedBashExecutable(options = {}) { return options.file ?? "fixture-bash.exe" }' };
  return next(url, context);
}
`)
    const runGate = (env = {}, extraArgs = []) => {
      const child = spawnSync(process.execPath, ['--experimental-loader', pathToFileURL(loader).href,
        '--import', pathToFileURL(preload).href,
        path.join(PACKAGE_ROOT, 'scripts/verify-gate.mjs'), '--skip-install', '--keep-going', '--json', ...extraArgs], {
        cwd: PACKAGE_ROOT, encoding: 'utf8', timeout: 30000,
        env: { ...process.env, DSH_OPS_TEST_BASH: '', DSH_OPS_SUITE_TIMEOUT_MS: undefined, GATE_ARTIFACT_FAILURE: 'none', ...env },
      })
      assert.equal(child.error, undefined, String(child.error))
      const match = /\n(\{\n  "host":[\s\S]*?\n\})\n/.exec(child.stdout)
      assert.ok(match, child.stdout + child.stderr)
      return { child, result: JSON.parse(match[1]) }
    }

    const musl = runGate({}, ['--worker-target', 'x86_64-unknown-linux-musl'])
    assert.equal(musl.child.status, 0, musl.child.stderr)
    const muslSteps = musl.result.steps.map(step => step.title)
    assert.ok(muslSteps.indexOf('build and stage the x86_64-unknown-linux-musl worker') > muslSteps.indexOf('build and stage the native worker'),
      'the cross worker is staged over the host worker')
    assert.ok(muslSteps.indexOf('build and stage the x86_64-unknown-linux-musl worker') < muslSteps.indexOf('full suite verification'),
      'the suites run against the cross worker, not before it')

    for (const name of REQUIRED) {
      const omitted = runGate({ GATE_OMIT_NATIVE_SUITE: name })
      assert.equal(omitted.child.status, 1, omitted.child.stdout + omitted.child.stderr)
      assert.ok(omitted.result.failures.includes(`required native suite(s) not executed: ${name}`), JSON.stringify(omitted.result.failures))

      const missing = runGate({ GATE_MISSING_NATIVE_SUITE: name })
      assert.equal(missing.child.status, 1, missing.child.stdout + missing.child.stderr)
      assert.ok(missing.result.failures.includes(`required native suite file(s) missing: ${name}`), JSON.stringify(missing.result.failures))
    }

    const skipped = runGate({ GATE_NATIVE_SKIP: REQUIRED[0] })
    assert.equal(skipped.child.status, 1, skipped.child.stdout + skipped.child.stderr)
    assert.ok(skipped.result.failures.some(failure => failure.includes(`required native suite(s) skipped on ${skipped.result.target}: ${REQUIRED[0]}`)),
      JSON.stringify(skipped.result.failures))
    assert.deepEqual(skipped.result.skippedNativeSuites, [REQUIRED[0]])
    assert.doesNotMatch(skipped.child.stdout, /gate green/)

    const failed = runGate({ GATE_NATIVE_FAIL: REQUIRED[1] })
    assert.equal(failed.child.status, 1, failed.child.stdout + failed.child.stderr)
    assert.ok(failed.result.failures.includes(`required native suite(s) failed: ${REQUIRED[1]}`), JSON.stringify(failed.result.failures))
    assert.deepEqual(failed.result.failedNativeSuites, [REQUIRED[1]])
    assert.doesNotMatch(failed.child.stdout, /gate green/)

    for (const failure of ['none', 'unpack', 'closure']) {
      const { child, result } = runGate({ GATE_ARTIFACT_FAILURE: failure })
      assert.equal(child.status, failure === 'none' ? 0 : 1, child.stdout + child.stderr)
      assert.equal(result.steps.some(step => /--target/.test(step.command)), false, 'no cross worker unless --worker-target is given')
      assert.equal(result.steps.filter(step => /run build$/.test(step.command)).length, 1)
      assert.equal(result.steps.filter(step => /run validate:manifest$/.test(step.command)).length, 1)
      assert.equal(result.steps.find(step => step.title === 'full suite verification').command, 'node test/run.mjs')
      assert.equal(result.steps.at(-1).title, 'packed runtime closure', 'keep-going must complete the final step')
      if (failure === 'none') {
        assert.deepEqual(result.requiredNativeSuites, REQUIRED)
        assert.deepEqual(result.executedNativeSuites, REQUIRED)
        assert.deepEqual(result.skippedNativeSuites, [])
        assert.deepEqual(result.failedNativeSuites, [])
        assert.deepEqual(result.failures, [])
        assert.match(child.stdout, /gate green/)
      } else {
        const title = failure === 'unpack' ? 'unpack the release artifact' : 'packed runtime closure'
        assert.ok(result.failures.includes(`${title}: exited ${failure === 'unpack' ? 23 : 29}`), JSON.stringify(result))
        assert.doesNotMatch(child.stdout, /gate green/)
      }
    }

    const allowedSuite = `${process.platform}-${process.arch}` === 'win32-x64' ? 'file-metadata' : 'mount'
    const allowed = runGate({ GATE_ALLOWED_SKIP: allowedSuite })
    assert.equal(allowed.child.status, 0, allowed.child.stdout + allowed.child.stderr)
    assert.deepEqual(allowed.result.failures, [])
    assert.ok(allowed.result.suitesSkipped.includes(allowedSuite), 'the platform skip stays reported, not passed')
    assert.deepEqual(allowed.result.skippedNativeSuites, [])
    assert.match(allowed.child.stdout, /gate green/)

    const unexpected = runGate({ GATE_UNEXPECTED_SKIP: 'unexpected-skip-probe' })
    assert.equal(unexpected.child.status, 1, unexpected.child.stdout + unexpected.child.stderr)
    assert.ok(unexpected.result.failures.some(failure => failure.includes('unexpected-skip-probe') && failure.includes('(a skip is not a pass)')),
      JSON.stringify(unexpected.result.failures))
    assert.doesNotMatch(unexpected.child.stdout, /gate green/)
  })
})

report('verify-gate')
