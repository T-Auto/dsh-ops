/** Last-success model route memory and retry backoff. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { readLastRoute, writeLastRoute, retryDelay, RETRY_DELAYS_MS } from '../lib/settings/catalog-route.js'

await test('last successful route round-trips through dsh-ops/wizard.json and tolerates damage', () => withTempDir('catalog-route', async home => {
  assert.equal(readLastRoute(home), undefined)
  writeLastRoute(home, { provider: 'prov', model: 'm-a' })
  assert.deepEqual(readLastRoute(home), { provider: 'prov', model: 'm-a' })
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'wizard.json'), 'utf8')).provider, 'prov')
  fs.writeFileSync(path.join(home, 'dsh-ops', 'wizard.json'), '{broken')
  assert.equal(readLastRoute(home), undefined)
  fs.writeFileSync(path.join(home, 'dsh-ops', 'wizard.json'), JSON.stringify({ provider: 'p' }))
  assert.equal(readLastRoute(home), undefined)
}))

await test('retry backoff is bounded, exponential and jittered around fixed bases', () => {
  assert.deepEqual(RETRY_DELAYS_MS, [30_000, 120_000])
  assert.equal(retryDelay(0, () => 0), 24_000)
  assert.equal(retryDelay(0, () => 1), 36_000)
  assert.equal(retryDelay(1, () => 0.5), 120_000)
  assert.equal(retryDelay(2, () => 0.5), undefined)
})

report('catalog-route')