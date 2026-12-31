/** Binding verification classification keeps unresolved names conservative. */
import { assert, test, report } from './lib/harness.mjs'
import { partitionUnresolved } from '../lib/settings/maintenance-verify.js'

await test('unresolved bindings split into registered dormant and missing without tool names', () => {
  const split = partitionUnresolved(['dormant_alpha', 'gone_alpha', 'dormant_beta'], new Set(['dormant_alpha', 'dormant_beta', 'active_tool']))
  assert.deepEqual(split, { unverified: ['dormant_alpha', 'dormant_beta'], missing: ['gone_alpha'] })
})

await test('without a complete registered inventory every unresolved binding stays unverified', () => {
  const split = partitionUnresolved(['dormant_alpha', 'possibly_gone'], undefined)
  assert.deepEqual(split, { unverified: ['dormant_alpha', 'possibly_gone'], missing: [] })
})

report('maintenance-verify')
