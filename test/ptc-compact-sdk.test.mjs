import { assert, test, report } from './lib/harness.mjs'
import { renderToolsSdk } from './lib/executor-packages.mjs'
import { PTC_API_TOOLS, definition } from '../lib/projections/ptc/contract.js'
import { discoveryDefinition } from '../lib/projections/ptc/discovery.js'
import { toolInfoDefinition } from '../lib/projections/ptc/tool-info.js'
import { compactOpsSdk } from '../lib/projections/ptc/compact-sdk.js'
import { FILE_TOOLS } from '../lib/capabilities/registry.js'
import { fileOutput } from '../lib/capabilities/file.js'
import { outcomeSchema } from '../lib/projections/ptc/schema.js'

for (const shared of [true, false]) await test(`compact SDK keeps top-level fields and shares Outcome envelopes, shared=${shared}`, () => {
  const schemas = PTC_API_TOOLS.map(tool => {
    const { name, description, parameters, output } = definition(tool)
    return { name, description, parameters, output: shared && FILE_TOOLS.includes(tool) ? outcomeSchema(fileOutput(tool)) : output.schema }
  })
  const discovery = discoveryDefinition(async () => ({ status: 'completed' }))
  const info = toolInfoDefinition(async () => ({ status: 'completed' }))
  for (const tool of [discovery, info]) schemas.push({ name: tool.name, description: tool.description, parameters: tool.parameters, output: tool.output.schema })
  const foreign = { ...schemas[0], name: 'foreign' }
  const original = renderToolsSdk([...schemas, foreign])
  assert.match(original, /^tools\.ops_/mu, 'the rc.1 renderer emits per-tool signatures')
  const compact = compactOpsSdk(original)
  assert.ok(compact.length < original.length * 0.4, `compaction must cut the SDK sharply (${compact.length}/${original.length})`)
  assert.equal(compactOpsSdk(compact), compact, 'compaction is idempotent')
  assert.equal(compactOpsSdk(renderToolsSdk([foreign])), renderToolsSdk([foreign]), 'foreign tools are byte-identical')
  assert.match(compact, /type OpsSdkOutcome<Success = Record<string, JsonValue>, Failure = Success>/u, 'one shared Outcome envelope')
  assert.match(compact, /type OpsSdkDirectoryOutcome = /u, 'one shared directory outcome')
  assert.doesNotMatch(compact, /type OpsSdkD\d+/u, 'per-tool full aliases leave the prompt')
  assert.match(compact, /OpsSdkOutcome</u, 'tool signatures keep compact top-level data fields')
  if (!shared) assert.match(compact, /files_with_matches: \{path\}\[\]/u, 'key field descriptions survive')
  assert.match(compact, /items\??:/u)
  const discoverAt = compact.indexOf('tools.ops_discover_tool:')
  const discover = compact.slice(compact.lastIndexOf('Available `run_code` tool', discoverAt), compact.indexOf('\n```', discoverAt))
  assert.match(discover, /OpsSdkDirectoryOutcome/u)
  assert.ok(discover.length < 900, `directory discovery stays compact (${discover.length})`)
})

await test('unknown per-tool layouts pass through untouched', () => {
  const foreign = 'Available `run_code` tool `other`:\n\n```ts\ntools.other: (args: { x: string }) => Promise<{ ok: boolean }>\n```\n'
  assert.equal(compactOpsSdk(foreign), foreign)
  const notOutcome = 'Available `run_code` tool `ops_probe`:\n\n```ts\ntools.ops_probe: (args: {}) => Promise<{ value: string }>\n```\n'
  assert.equal(compactOpsSdk(notOutcome), notOutcome, 'an OPS tool without the three-branch Outcome union is left alone')
})
report('ptc-compact-sdk')
