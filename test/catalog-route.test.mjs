/** Last-success model route memory. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { readLastRoute, writeLastRoute } from '../lib/settings/catalog-route.js'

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

report('catalog-route')
