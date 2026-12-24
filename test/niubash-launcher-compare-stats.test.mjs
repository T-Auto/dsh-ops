/** Pure statistics contract for the manual Niubash launcher comparison's opt-in paired timing.
 * These checks import the statistics helpers only; they spawn no process and run no comparison. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'
import {
  median, percentile, summarizeTimingPairs, timingVerdict,
} from './manual/niubash-launcher-compare.mjs'

const source = fs.readFileSync(path.join(PACKAGE_ROOT, 'test/manual/niubash-launcher-compare.mjs'), 'utf8')

await test('known samples produce the documented median, nearest-rank p95 and paired difference', () => {
  assert.equal(median([4, 1, 3, 2]), 2.5)
  assert.equal(median([7, 1, 5]), 5)
  assert.equal(percentile([5, 1, 4, 2, 3], 0.95), 5)
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2)
  const summary = summarizeTimingPairs([10, 12, 14, 16], [8, 9, 10, 11])
  assert.equal(summary.valid, true)
  assert.equal(summary.sampleCount, 4)
  assert.equal(summary.legacy.medianMs, 13)
  assert.equal(summary.legacy.p95Ms, 16)
  assert.equal(summary.light.medianMs, 9.5)
  assert.equal(summary.light.p95Ms, 11)
  assert.equal(summary.paired.medianDiffMs, 3.5)
  assert.equal(summary.paired.p95DiffMs, 5)
  assert.equal(summary.paired.positiveCount, 4)
  assert.equal(summary.paired.negativeCount, 0)
  assert.equal(timingVerdict(summary).kind, 'benefit')
})

await test('a negative paired difference never claims a benefit', () => {
  const slowerLight = summarizeTimingPairs([5, 6, 7, 8], [9, 10, 11, 12])
  assert.equal(slowerLight.paired.medianDiffMs, -4)
  assert.equal(slowerLight.paired.p95DiffMs, -4)
  assert.equal(slowerLight.paired.negativeCount, 4)
  assert.equal(timingVerdict(slowerLight).kind, 'no-benefit')
  // median 1 ms slower, p95 5 ms faster: the verdict must stay mixed, not a benefit.
  const legacy = Array.from({ length: 20 }, () => 10)
  const light = [...Array.from({ length: 12 }, () => 11), ...Array.from({ length: 8 }, () => 5)]
  const mixed = summarizeTimingPairs(legacy, light)
  assert.equal(mixed.paired.medianDiffMs, -1)
  assert.equal(mixed.paired.p95DiffMs, 5)
  assert.equal(timingVerdict(mixed).kind, 'mixed')
})

await test('invalid or incomplete samples are rejected or reported invalid, never as a benefit', () => {
  assert.throws(() => median([]), /non-empty/u)
  assert.throws(() => median([1, Number.NaN]), /finite/u)
  assert.throws(() => percentile([1, 2], 0), /fraction/u)
  assert.throws(() => percentile([1, 2], 1.5), /fraction/u)
  assert.throws(() => summarizeTimingPairs([], []), /non-empty/u)
  assert.throws(() => summarizeTimingPairs([1, 2], [1]), /same number/u)
  assert.throws(() => summarizeTimingPairs([1, -2], [1, 2]), /negative/u)
  assert.throws(() => summarizeTimingPairs([1, 2], [1, Number.NaN]), /finite/u)
  const incomplete = summarizeTimingPairs([10, 12], [8, 9], { complete: false })
  assert.equal(incomplete.valid, false)
  assert.equal(timingVerdict(incomplete).kind, 'invalid')
  assert.equal(timingVerdict(undefined).kind, 'invalid')
  assert.equal(timingVerdict({ valid: true, paired: { medianDiffMs: 1, p95DiffMs: Number.NaN } }).kind, 'invalid')
})

await test('static contract: timing stays opt-in, bounded, alternating and measured with the monotonic clock', () => {
  assert.match(source, /'--timing'/u)
  assert.match(source, /async function runSuite\(staging, \{ timing = false \} = \{\}\)/u)
  assert.match(source, /const TIMING_PAIRS = 20/u)
  assert.match(source, /const TIMING_BUDGET_MS = 30_000/u)
  assert.match(source, /process\.hrtime\.bigint\(\)/u)
  assert.match(source, /pair % 2 === 0/u)
  assert.match(source, /not the whole Bash call/u)
  assert.match(source, /complete: completedPairs === TIMING_PAIRS/u)
  assert.match(source, /if \(ENTRY_POINT\)/u)
})

report('niubash-launcher-compare-stats')
