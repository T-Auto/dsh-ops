/** ignoredHostTools config parsing and shared host-prefix helpers. */
import { assert, test, report } from './lib/harness.mjs'
import { normalizeHostPrefix, matchesHostPrefix } from '../lib/ptc/tool-index.js'
import { resolveModeConfig } from '../lib/presets/config.js'

await test('prefix helper accepts one trailing star as notation and rejects other wildcard forms', () => {
  assert.equal(normalizeHostPrefix('mcp__server__*'), 'mcp__server__')
  assert.equal(normalizeHostPrefix('mcp__server__'), 'mcp__server__')
  assert.equal(normalizeHostPrefix('foo*'), 'foo')
  for (const bad of ['*', '**', 'mcp__*___x', 'ops_x*', 'run_code*', 'a b*', '', 'mcp__srv__**']) {
    assert.equal(normalizeHostPrefix(bad), undefined, bad)
  }
  assert.equal(matchesHostPrefix('mcp__server__tool', ['mcp__server__']), true)
  assert.equal(matchesHostPrefix('mcp__other__tool', ['mcp__server__']), false)
})

await test('ignoredHostTools validates through the same host-prefix grammar and requires toolIndexFile', () => {
  const row = { toolIndexFile: 'tools.json' }
  assert.deepEqual(resolveModeConfig({ ...row, ignoredHostTools: ['mcp__server__*', 'mcp__server__', 'foo'] }, 'ops-ptc').ignoredHostTools,
    ['mcp__server__', 'foo'])
  for (const bad of ['mcp__server__*', ['mcp__server__*', 1], ['*'], ['**'], ['ops_x*'], ['run_code'], [''], null]) {
    assert.throws(() => resolveModeConfig({ ...row, ignoredHostTools: bad }, 'ops-ptc'), /ignoredHostTools/, JSON.stringify(bad))
  }
  assert.throws(() => resolveModeConfig({ ignoredHostTools: ['mcp__server__*'] }, 'ops-ptc'), /toolIndexFile/)
  assert.throws(() => resolveModeConfig({ ...row, ignoredHostTools: ['mcp__server__*'] }, 'ptc'), /ops-ptc/)
  const many = Array.from({ length: 257 }, (_, i) => `mcp__s${i}__`)
  assert.throws(() => resolveModeConfig({ ...row, ignoredHostTools: many }, 'ops-ptc'), /ignoredHostTools/)
})

report('catalog-config')
