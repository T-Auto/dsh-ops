#!/usr/bin/env node
/**
 * The gate runner: every `test/*.test.mjs` suite, one child process each, with
 * its own throwaway `DSH_HOME`.
 *
 * One process per file is what keeps the suites honest about global state — the
 * plugin reads `DSH_HOME`, the platform, and the tool registry from the process
 * it runs in — and a per-file home means a suite that provisions a runtime
 * cannot observe another suite's leftovers.
 *
 * THREE OUTCOMES, NOT TWO. A suite that cannot answer in this environment exits
 * with {@link SKIPPED_EXIT} (`skipSuite` in `test/lib/harness.mjs`) and is
 * counted as skipped, never as passed: a machine without a native worker build
 * must not be able to report a green runtime gate. `DSH_OPS_REQUIRE_RUNTIME=1` turns
 * such a skip into a failure here as well as in the suite, so the integration
 * job cannot silently lose the thing it exists to test.
 *
 * @module dsh-ops/test/run
 */

import { existsSync, readdirSync } from 'node:fs'
import { runPool, runSuite, testJobs } from './lib/suite-runner.mjs'
import { createRunRoot, removeRunRoot } from './lib/test-roots.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The exit code a suite uses to say "I skipped myself on purpose". Kept in step
 * with `SUITE_SKIPPED_EXIT` in `test/lib/harness.mjs`, which owns the protocol;
 * this runner deliberately imports nothing from the suites so that a gate can
 * still run when a suite's own dependencies cannot be resolved.
 */
const SKIPPED_EXIT = 77

const testDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(testDir, '..')

/**
 * The suites to run: every `*.test.mjs`, in name order, or the ones named on the
 * command line.
 * @returns {string[]} absolute suite paths.
 */
function suites() {
  const requested = process.argv.slice(2)
  const all = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
  const selected = requested.length === 0
    ? all
    : all.filter((name) => requested.some((filter) => name.includes(filter)))
  return selected.map((name) => path.join(testDir, name))
}

// Test homes stay isolated; only the explicitly acquired executable is shared read-only.
const bashFixture = process.platform === 'win32'
  ? (await import('../lib/shells/pinned.js')).pinnedBashExecutable({ file: process.env.DSH_OPS_TEST_BASH, required: false }) : undefined
/**
 * Registered exclusions from the release gate: the list and the maintainer decision
 * live in `scripts/verify-gate.mjs`, and `docs/TASK-0143-rc.1发布门禁口径.md` records
 * the basis. The gate passes the names in this variable; `npm test` and
 * `npm run verify` leave it unset and still sweep every suite. An excluded suite is
 * never executed, is reported as skipped, and is never counted as passed — the gate's
 * discovery assertion still counts every test file on disk.
 */
const excludedSuites = new Set((process.env.DSH_OPS_EXCLUDE_SUITES ?? '')
  .split(',').map((name) => name.trim()).filter(Boolean)
  .map((name) => name.replace(/\.test\.mjs$/, '')))
const suiteName = (suite) => path.basename(suite).replace(/\.test\.mjs$/, '')

const requestedSuites = suites()
const excluded = requestedSuites.filter((suite) => excludedSuites.has(suiteName(suite)))
const selected = requestedSuites.filter((suite) => !excludedSuites.has(suiteName(suite)))
const reportExcluded = () => {
  for (const suite of excluded) {
    console.log(`--- ${path.basename(suite)} skipped (registered exclusion: outside the supported host surface, TASK-0143)`)
  }
}
if (selected.length === 0) {
  reportExcluded()
  console.error('dsh-ops test: no suites matched')
  process.exit(1)
}

let failed = 0
let skipped = 0
const requireRuntime = process.env.DSH_OPS_REQUIRE_RUNTIME === '1'

/**
 * Suites whose skip says something about *this machine*, not about the runtime being absent: they
 * need an optional external checkout (`DSH_OPS_TUI_ROOT`, plus `DSH_OPS_TUI_WORKER` for the native
 * one). Naming them in `DSH_OPS_ALLOW_SKIPS` keeps them skips even under
 * `DSH_OPS_REQUIRE_RUNTIME=1`, whose whole point is to catch a *runtime* that is missing while a
 * build claims otherwise. Unset means "no exceptions", so the default stays strict.
 */
const allowedSkips = new Set((process.env.DSH_OPS_ALLOW_SKIPS ?? '')
  .split(',').map((name) => name.trim()).filter(Boolean))
const isAllowedSkip = (label) => allowedSkips.has(label) || allowedSkips.has(label.replace(/\.test\.mjs$/, ''))
/**
 * Full-payload Niubash suites include cold artifact setup and payload preparation.
 * Cold setup measured below 60s locally; allow 300s for CI, versus 120s for other suites.
 * An explicit positive environment budget wins.
 */
const SUITE_TIMEOUT_MS = (() => {
  const raw = process.env.DSH_OPS_SUITE_TIMEOUT_MS
  if (raw === undefined || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`dsh-ops test: invalid DSH_OPS_SUITE_TIMEOUT_MS: ${raw}`)
    process.exit(2)
  }
  return value
})()

let jobs
try { jobs = testJobs() } catch (error) {
  console.error(`dsh-ops test: ${error.message}`)
  process.exit(2)
}

const COLD_PAYLOAD_SUITES = new Set(['niubash-consumer.test.mjs', 'niubash-payload-integration.test.mjs',
  'niubash-preparation.test.mjs', 'niubash-security-host.test.mjs'])
// Measured Windows long tail: start expensive independent suites before the short tail.
const HEAVY = ['permissions', 'bash-ipc', 'niubash-preparation', 'niubash-security-host',
  'wsl-readonly', 'bin', 'niubash-payload-integration', 'release-tar-modes', 'prepack', 'ptc', 'file-operations']
const weight = suite => {
  const index = HEAVY.indexOf(path.basename(suite).replace(/\.test\.mjs$/, ''))
  return index === -1 ? HEAVY.length : index
}
selected.sort((a, b) => weight(a) - weight(b) || a.localeCompare(b))
const EXCLUSIVE = new Set([
  // Only prepack rebuilds shared lib/; other Niubash suites copy into their own DSH_HOME.
  'niubash-consumer.test.mjs',
  // The permission matrix drives real PowerShell ACL work, a DSH host and PTC
  // launches. Alone it finishes well inside the deadline (measured ~60s); with a
  // dozen CPU-bound suites in parallel the same work exceeded 120s. The deadline
  // is not raised: the suite is isolated from the pool instead (W-R6).
  'permissions.test.mjs',
  // One winuxcmd spawn per declared face: measured ~18s alone, but process-start
  // latency under the pool pushed it past its unchanged 120s deadline during the
  // 16-worker full run. Isolated like permissions rather than given a longer deadline.
  'niubash-faces-consistency.test.mjs',
])
/**
 * Suites that execute the staged Niubash payload itself rather than only reading
 * it. They get a private copy below their suite home, because spawn-time state
 * (the payload's `winuxcmd/dev` directory) lands next to the executable and two
 * concurrent suites sharing one staged tree contaminate both (W-R6).
 */
const PRIVATE_PAYLOAD = new Set([
  'niubash-faces-consistency.test.mjs',
  'niubash-security-host.test.mjs',
])
// The gate hands the suites one verified staged payload. Copying it is the only
// way to execute it without writing into the shared tree; no payload is downloaded.
// The faces suite also probes the tree when no explicit fixture is set, so it
// uses a copy of the packaged tree in that case instead of executing it in place.
const stagedNiubash = process.env.DSH_OPS_TEST_NIUBASH
const packagedNiubash = path.join(root, 'runtime', 'win32-x64', 'niubash', 'niu.exe')
const payloadSource = label => {
  const explicit = stagedNiubash !== undefined && stagedNiubash !== '' && existsSync(stagedNiubash)
    ? path.dirname(path.resolve(stagedNiubash)) : undefined
  if (label === 'niubash-security-host.test.mjs') return explicit
  if (label === 'niubash-faces-consistency.test.mjs') {
    return explicit ?? (existsSync(packagedNiubash) ? path.dirname(packagedNiubash) : undefined)
  }
  return undefined
}
const runRoots = createRunRoot({ packageRoot: root })
process.once('exit', () => removeRunRoot(runRoots.run))
const started = Date.now()
const durations = []
const exclusiveNames = selected.filter(suite => EXCLUSIVE.has(path.basename(suite))).map(suite => path.basename(suite, '.test.mjs'))
console.log(`dsh-ops test: ${selected.length} suites${excluded.length === 0 ? '' : `, ${excluded.length} registered exclusion(s)`}, ${jobs} worker(s); temp root ${runRoots.root}`)
console.log(`dsh-ops test: exclusive suites run afterwards${exclusiveNames.length === 0 ? '' : `: ${exclusiveNames.join(', ')}`}`)
reportExcluded()

await runPool(selected, { jobs, exclusive: EXCLUSIVE, run: async suite => {
  const label = path.basename(suite)
  const result = await runSuite(suite, { cwd: root, runRoot: runRoots.run,
    env: bashFixture ? { DSH_OPS_TEST_BASH: bashFixture } : {},
    payloadSource: PRIVATE_PAYLOAD.has(label) ? payloadSource(label) : undefined,
    warmLegacyBash: label === 'permissions.test.mjs' ? bashFixture : undefined,
    timeoutMs: SUITE_TIMEOUT_MS ?? (COLD_PAYLOAD_SUITES.has(label) ? 300_000 : 120_000) })
  const { status, timedOut, durationMs, output } = result
  durations.push({ label, durationMs })
  process.stdout.write(`\n=== ${label} (${(durationMs / 1000).toFixed(2)}s)\n${output}${output.endsWith('\n') || !output ? '' : '\n'}`)
  if (status === SKIPPED_EXIT && !timedOut) {
    if (requireRuntime && !isAllowedSkip(label)) {
      // A skip is the suite's way of saying "this environment cannot answer".
      // When the caller has said the runtime is required, that is a failure —
      // at both layers, so neither one alone can turn it back into a pass.
      failed += 1
      console.error(`--- ${label} skipped while DSH_OPS_REQUIRE_RUNTIME=1`)
      return
    }
    skipped += 1
    console.log(`--- ${label} skipped`)
    return
  }
  if (status !== 0 || timedOut) {
    failed += 1
    console.error(`--- ${label} exited ${status}${timedOut ? ' (timeout)' : ''}`)
  }
} })

console.log('\n10 slowest suites:')
for (const { label, durationMs } of durations.sort((a, b) => b.durationMs - a.durationMs).slice(0, 10)) {
  console.log(`  ${(durationMs / 1000).toFixed(2)}s ${label}`)
}

const seconds = Math.round((Date.now() - started) / 1000)
const passed = selected.length - failed - skipped
// Registered exclusions are reported as skipped: neither passed nor failed, and the
// gate's discovery total (passed + skipped) still equals every test file on disk.
const skippedTotal = skipped + excluded.length
const skipNote = skippedTotal === 0 ? '' : `, ${skippedTotal} skipped`
if (failed === 0) {
  console.log(`\ndsh-ops test: ${passed} suite(s) passed${skipNote} in ${seconds}s`)
  process.exit(0)
}
console.error(`\ndsh-ops test: ${failed} of ${selected.length + excluded.length} suite(s) failed${skipNote} in ${seconds}s`)
process.exit(1)
