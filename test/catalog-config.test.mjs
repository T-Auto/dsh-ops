/** ignoredHostTools config parsing and shared host-prefix helpers. */
import path from 'node:path'
import { assert, test, report } from './lib/harness.mjs'
import { normalizeHostPrefix, matchesHostPrefix } from '../lib/ptc/tool-index.js'
import { resolveModeConfig } from '../lib/presets/config.js'
import { resolveCatalogTarget } from '../lib/settings/wizard-file.js'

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


await test('catalog target refuses internal maintenance state files', () => {
  const home = path.resolve('dsh-home-fixture')
  const reserved = ['dsh-ops/wizard.json', 'dsh-ops/catalog-state.json', 'dsh-ops\\wizard.json', ...(process.platform === 'win32' ? ['DSH-OPS/Wizard.JSON'] : [])]
  for (const value of reserved) {
    const target = resolveCatalogTarget(value, home)
    assert.equal('reason' in target, true, value)
    assert.match(target.reason, /internal maintenance state/u)
  }
  const allowed = resolveCatalogTarget('dsh-ops/tools.json', home)
  assert.equal('absolute' in allowed, true, JSON.stringify(allowed))
  assert.equal('reason' in resolveCatalogTarget('dsh-ops/wizard.json.bak', home), false)
})

report('catalog-config')
