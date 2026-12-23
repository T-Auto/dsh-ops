/** The DSH 0.3.0 PTC root registry boundary: entry name and selected-root answer. */
import { assert, test, report } from './lib/harness.mjs'
import { mountPtcRegistry, PTC_ENTRY_NAME, ptcRootSelected } from '../lib/ptc/registry.js'

await test('the PTC root entry keeps the 0.3.0 run_code name', () => {
  assert.equal(PTC_ENTRY_NAME, 'run_code')
  assert.equal(typeof mountPtcRegistry, 'function')
})

await test('PTC selected-root detection reads only the 0.3.0 root shape', () => {
  // A root registry exposes bindings or renderSdk; a plain object is not a PTC root.
  const scope = { id: 'agent' }
  assert.equal(ptcRootSelected({ selectRoot: () => ({ bindings() { return [] } }) }, scope), true)
  assert.equal(ptcRootSelected({ selectRoot: () => ({ renderSdk() { return '' } }) }, scope), true)
  assert.equal(ptcRootSelected({ selectRoot: () => ({}) }, scope), false)
  // An unmounted root, a missing selectRoot and an unreadable selection are all false.
  assert.equal(ptcRootSelected({ selectRoot: () => undefined }, scope), false)
  assert.equal(ptcRootSelected({}, scope), false)
  assert.equal(ptcRootSelected({ selectRoot() { throw new Error('no root') } }, scope), false)
  assert.equal(ptcRootSelected(undefined, scope), false)
})

report('ptc-registry')
