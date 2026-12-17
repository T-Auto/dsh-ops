import { assert, test, report } from './lib/harness.mjs'
import { renderToolsSdk } from './lib/executor-packages.mjs'
import { PTC_API_TOOLS, definition } from '../lib/projections/ptc/contract.js'
import { compactOpsSdk } from '../lib/projections/ptc/compact-sdk.js'
import { FILE_TOOLS } from '../lib/capabilities/registry.js'
import { fileOutput } from '../lib/capabilities/file.js'
import { outcomeSchema } from '../lib/projections/ptc/schema.js'

for (const shared of [true, false]) await test(`SDK aliases expand byte for byte, shared=${shared}`, () => {
  const schemas = PTC_API_TOOLS.map(tool => {
    const { name, description, parameters, output } = definition(tool)
    return { name, description, parameters, output: shared && FILE_TOOLS.includes(tool) ? outcomeSchema(fileOutput(tool)) : output.schema }
  })
  const foreign = { ...schemas[0], name: 'foreign' }
  const original = renderToolsSdk([...schemas, foreign])
  const compact = compactOpsSdk(original)
  assert.ok(compact.length < original.length / 2)
  assert.equal(compactOpsSdk(compact), compact)
  assert.equal(compactOpsSdk(renderToolsSdk([foreign])), renderToolsSdk([foreign]))
  const start = compact.indexOf('\ntype OpsSdk')
  const end = compact.indexOf('\ninterface ToolOutputMap')
  const types = new Map([...compact.slice(start, end).matchAll(/\ntype (OpsSdk\w+).*? = (\{[^]*?)(?=\ntype |\s*$)/gu)].map(([, name, body]) => [name, body]))
  const expanded = (compact.slice(0, start) + compact.slice(end)).replace(
    /OpsSdkOutcome<(OpsSdkData\d+)(?:, (OpsSdkData\d+))?>/gu, (_, ok, failure = ok) =>
      types.get('OpsSdkOutcome').replaceAll(': Success;', () => ': ' + types.get(ok) + ';')
        .replace(': Failure;', () => ': ' + types.get(failure) + ';'))
    .replaceAll('OpsSdkReference;', () => types.get('OpsSdkReference') + ';')
  assert.equal(expanded === original, true)
})
report('ptc-compact-sdk')
