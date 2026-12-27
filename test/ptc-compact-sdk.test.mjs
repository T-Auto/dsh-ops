import { assert, test, report } from './lib/harness.mjs'
import { renderToolsSdk } from './lib/executor-packages.mjs'
import { PTC_API_TOOLS, definition } from '../lib/projections/ptc/contract.js'
import { compactOpsSdk } from '../lib/projections/ptc/compact-sdk.js'
import { FILE_TOOLS } from '../lib/capabilities/registry.js'
import { fileOutput } from '../lib/capabilities/file.js'
import { outcomeSchema } from '../lib/projections/ptc/schema.js'

/** Rebuild the original per-tool output types from the adapter's shared aliases. */
function expand(compact) {
  const marker = '\n```ts\ntype OpsSdk'
  const at = compact.indexOf(marker)
  assert.ok(at >= 0, 'the compact SDK carries the shared alias block')
  const blockStart = at + 1
  const blockEnd = compact.indexOf('\n```', blockStart + 6)
  assert.ok(blockEnd > blockStart, 'the alias block has a closing fence')
  const block = compact.slice(blockStart + 6, blockEnd)
  const declarations = [...block.matchAll(/^type (OpsSdk\w+)(?:<[^>]*>)? = /gmu)]
  const types = new Map(declarations.map((match, index) => [match[1],
    block.slice(match.index + match[0].length, declarations[index + 1]?.index ?? block.length).trimEnd()]))
  assert.ok(types.has('OpsSdkOutcome') && types.has('OpsSdkD1'), 'the generic envelope and success alias are present')
  const ref = types.get('OpsSdkRef')
  const aliases = new Map([...types].filter(([name]) => name.startsWith('OpsSdkD')).map(([name, body]) => [name,
    ref === undefined ? body : body.replaceAll('OpsSdkRef;', () => ref + ';')]))
  const indent = body => body.replace(/\n( *)/gu, (_, spaces) => '\n  ' + spaces)
  const outcome = (ok, failure = ok) => types.get('OpsSdkOutcome')
    .replaceAll(': Success;', () => ': ' + indent(aliases.get(ok)) + ';')
    .replace(': Failure;', () => ': ' + indent(aliases.get(failure)) + ';')
  // Drop the inserted fence (newline + three backticks + two blank-line newlines).
  const outside = compact.slice(0, blockStart) + compact.slice(blockEnd + 6)
  return outside.replace(/OpsSdkOutcome<(OpsSdkD\d+)(?:, (OpsSdkD\d+))?>/gu, (_, ok, failure = ok) => outcome(ok, failure))
}

for (const shared of [true, false]) await test(`per-tool SDK aliases expand byte for byte, shared=${shared}`, () => {
  const schemas = PTC_API_TOOLS.map(tool => {
    const { name, description, parameters, output } = definition(tool)
    return { name, description, parameters, output: shared && FILE_TOOLS.includes(tool) ? outcomeSchema(fileOutput(tool)) : output.schema }
  })
  const foreign = { ...schemas[0], name: 'foreign' }
  const original = renderToolsSdk([...schemas, foreign])
  assert.match(original, /^tools\.ops_/mu, 'the rc.1 renderer emits per-tool signatures')
  const compact = compactOpsSdk(original)
  assert.ok(compact.length < original.length / 2, `compaction must at least halve the SDK (${compact.length}/${original.length})`)
  assert.equal(compactOpsSdk(compact), compact, 'compaction is idempotent')
  assert.equal(compactOpsSdk(renderToolsSdk([foreign])), renderToolsSdk([foreign]), 'foreign tools are byte-identical')
  assert.match(compact, /type OpsSdkOutcome<Success, Failure = Success>/u, 'identical outcome envelopes are shared')
  assert.equal(expand(compact), original, 'expanding every alias restores the host-rendered bytes')
})

await test('unknown per-tool layouts pass through untouched', () => {
  const foreign = 'Available `run_code` tool `other`:\n\n```ts\ntools.other: (args: { x: string }) => Promise<{ ok: boolean }>\n```\n'
  assert.equal(compactOpsSdk(foreign), foreign)
  const notOutcome = 'Available `run_code` tool `ops_probe`:\n\n```ts\ntools.ops_probe: (args: {}) => Promise<{ value: string }>\n```\n'
  assert.equal(compactOpsSdk(notOutcome), notOutcome, 'an OPS tool without the three-branch Outcome union is left alone')
})
report('ptc-compact-sdk')
