/** Configurable user-catalog capacity: defaults, validation, parsing, merging and wizard behavior. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { CATALOG_EXECUTORS, formatByteLimit, loadToolIndex, parseToolIndex, readIndexText } from '../lib/ptc/tool-index.js'
import { parsePtcConfig } from '../lib/ptc/config.js'
import { resolveModeConfig } from '../lib/presets/config.js'
import { parseWizardAnswer } from '../lib/settings/wizard-parse.js'
import { planCatalog } from '../lib/settings/wizard-merge.js'

const entries = count => Array.from({ length: count }, (_, i) => ({
  id: 'tool_' + String(i).padStart(3, '0'), name: 'Tool ' + i, description: 'Does thing ' + i, kind: 'host', target: 'webctl_tools',
}))

await test('capacity keys are optional, bounded and do not move the defaults', () => {
  const base = parsePtcConfig({ toolIndexFile: 'tools.json' })
  assert.equal('maxCatalogEntries' in base, false)
  assert.equal('maxCatalogBytes' in base, false)
  const raised = parsePtcConfig({ toolIndexFile: 'tools.json', maxCatalogEntries: 512, maxCatalogBytes: 1048576 })
  assert.equal(raised.maxCatalogEntries, 512)
  assert.equal(raised.maxCatalogBytes, 1048576)
  for (const [key, value, range] of [
    ['maxCatalogEntries', 0, '1 and 4096'], ['maxCatalogEntries', 4097, '1 and 4096'],
    ['maxCatalogEntries', 300.5, '1 and 4096'], ['maxCatalogEntries', '512', '1 and 4096'],
    ['maxCatalogBytes', 16383, '16384 and 16777216'], ['maxCatalogBytes', 16777217, '16384 and 16777216'],
    ['maxCatalogBytes', 1.5, '16384 and 16777216'], ['maxCatalogBytes', '1048576', '16384 and 16777216'],
  ]) {
    assert.throws(() => parsePtcConfig({ toolIndexFile: 'tools.json', [key]: value }), new RegExp(key + ' must be an integer between ' + range), key + '=' + value)
  }
  const row = resolveModeConfig({ toolIndexFile: 'tools.json', maxCatalogEntries: 512, maxCatalogBytes: 1048576 }, 'ops-ptc')
  assert.equal(row.maxCatalogEntries, 512)
  assert.equal(row.maxCatalogBytes, 1048576)
  assert.equal(resolveModeConfig({ toolIndexFile: 'tools.json' }, 'ops-ptc').maxCatalogEntries, undefined)
  assert.throws(() => resolveModeConfig({ maxCatalogEntries: 512 }, 'standard'), /maxCatalogEntries applies to the ops-ptc row only/u)
  assert.throws(() => resolveModeConfig({ maxCatalogBytes: 1048576 }, 'ptc'), /maxCatalogBytes applies to the ops-ptc row only/u)
})

await test('pinnedHostTools follows the configured entry cap instead of a second 256', () => {
  const pins = Array.from({ length: 300 }, (_, i) => 'host_tool_' + i)
  assert.throws(() => parsePtcConfig({ toolIndexFile: 'tools.json', pinnedHostTools: pins }), /up to 256 host tool names/u)
  const raised = parsePtcConfig({ toolIndexFile: 'tools.json', maxCatalogEntries: 512, pinnedHostTools: pins })
  assert.equal(raised.pinnedHostTools.length, 300)
  assert.throws(() => parsePtcConfig({ toolIndexFile: 'tools.json', maxCatalogEntries: 10, pinnedHostTools: pins }), /up to 10 host tool names/u)
})

await test('the catalog parser and user-file reader honor configured entry and byte caps', () => withTempDir('catalog-limits', async home => {
  process.env.DSH_HOME = home
  const raised = { maxEntries: 512, maxFileBytes: 1048576 }
  assert.throws(() => parseToolIndex({ version: 2, tools: entries(257) }, 'oversize'), /256-entry limit/u)
  assert.equal(parseToolIndex({ version: 2, tools: entries(300) }, 'raised', 'user', raised).length, 300)
  assert.equal(parseToolIndex({ version: 2, tools: entries(512) }, 'raised', 'user', raised).length, 512)
  assert.throws(() => parseToolIndex({ version: 2, tools: entries(513) }, 'raised', 'user', raised), /exceeds the 512-entry limit/u)
  const file = path.join(home, 'tools.json')
  const document = JSON.stringify({ version: 2, tools: entries(300) })
  fs.writeFileSync(file, document + ' '.repeat(270 * 1024 - Buffer.byteLength(document)))
  assert.ok(fs.statSync(file).size > 256 * 1024 && fs.statSync(file).size < 1024 * 1024)
  assert.throws(() => readIndexText(file, 'existing catalog', home), /no larger than 256 KiB/u)
  assert.equal(readIndexText(file, 'existing catalog', home, raised).length, fs.statSync(file).size)
  assert.throws(() => loadToolIndex({ userFile: 'tools.json' }), /no larger than 256 KiB/u)
  assert.equal(loadToolIndex({ userFile: 'tools.json', limits: raised }).entries.length, 17 + 300)
  assert.equal(formatByteLimit(256 * 1024), '256 KiB')
  assert.equal(formatByteLimit(1024 * 1024), '1 MiB')
  assert.throws(() => readIndexText(file, 'existing catalog', home, { maxEntries: 512, maxFileBytes: 200 * 1024 }), /no larger than 200 KiB/u)
}))

await test('the wizard parser and merger use the raised entry and byte caps', () => {
  const tools = entries(520)
  assert.equal(parseWizardAnswer(JSON.stringify({ tools }), CATALOG_EXECUTORS).tools.length, 256)
  const parsed = parseWizardAnswer(JSON.stringify({ tools }), CATALOG_EXECUTORS, 512)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.tools.length, 512)
  assert.equal(parsed.discarded.length, 8)
  assert.match(parsed.discarded[0].reason, /at most 512 entries/u)
  const proposals = Array.from({ length: 300 }, (_, i) => ({
    id: 'alias_' + i, name: 'N'.repeat(80), description: 'D'.repeat(96), kind: 'host', target: 'webctl_tools',
  }))
  const hosts = new Set(['webctl_tools'])
  assert.throws(() => planCatalog(undefined, proposals, hosts, [], { maxEntries: 512, maxFileBytes: 16 * 1024 }), /merged catalog exceeds 16 KiB/u)
  const plan = planCatalog(undefined, proposals, hosts, [], { maxEntries: 512, maxFileBytes: 1024 * 1024 })
  assert.equal(JSON.parse(plan.merged).tools.length, 300)
  assert.ok(Buffer.byteLength(plan.merged) < 1024 * 1024)
})

report('catalog-capacity-config')
