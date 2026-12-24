/**
 * The `ops_bash` definition: what it looks like to the real registry's schema
 * gate and that no part of its schema uses a type array.
 *
 * The legacy direct publisher was removed with the 0.3.0 host boundary;
 * session publication goes through `mountSessionBash`. This suite additionally
 * pins that the shells barrel no longer forwards that retired publisher or the
 * readers nothing consumes.
 */

import path from 'node:path'
import * as shells from '../lib/shells.js'
import { bashToolDefinition } from '../lib/shells.js'
import { assert, report, test, withTempDir } from './lib/harness.mjs'
import { fakeSubprocess, makeExecutable } from './lib/shells-fixtures.mjs'

await test('the shells barrel no longer forwards retired readers or the legacy publisher', () => {
  for (const name of ['publishShellTools', 'DEFAULT_GRACE_MS', 'DEFAULT_MAX_OUTPUT_BYTES',
    'DEFAULT_MAX_SPILL_BYTES', 'BUNDLED_LAYOUT_ORDER', 'PWSH_LAYOUT_ORDER', 'preferredBundledFile']) {
    assert.equal(name in shells, false, `${name} must not be re-exported from lib/shells.js`)
  }
})

await test('the ops_bash definition passes the real registry\'s schema gate', async () => {
  // The fake registry used by other suites does not validate anything, which is
  // exactly how a type-array schema (`['integer', 'null']`) once shipped and then
  // made the real registry refuse the registration with
  // "type arrays are not supported"
  // (packages/core/tools/src/json-schema.ts:302-307). This check runs the
  // harness's own validator, so the definition cannot drift back.
  const { assertSupportedJsonSchema } = await import('@deepseek-ai/dsh-tools')
  await withTempDir('shells-schema', async (dir) => {
    const bash = makeExecutable(path.join(dir, 'bash'))
    const { service } = fakeSubprocess()
    const definition = bashToolDefinition({ file: bash, source: 'config', subprocess: service })

    assert.equal(typeof assertSupportedJsonSchema, 'function')
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema))
  })
})

await test('no part of the ops_bash definition declares a type array', async () => {
  // An equivalent structural check that does not depend on the host package,
  // walking `output` AND `parameters`, so the same mistake cannot reappear in
  // the argument schema either.
  await withTempDir('shells-schema-walk', async (dir) => {
    const bash = makeExecutable(path.join(dir, 'bash'))
    const { service } = fakeSubprocess()
    const definition = bashToolDefinition({ file: bash, source: 'config', subprocess: service })

    /** @type {string[]} */
    const offenders = []
    /**
     * @param {unknown} node - the schema node to walk.
     * @param {string} where - its path, for the failure message.
     * @returns {void}
     */
    const walk = (node, where) => {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) {
        node.forEach((entry, index) => walk(entry, `${where}[${index}]`))
        return
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'type' && Array.isArray(value)) offenders.push(`${where}.type`)
        else walk(value, `${where}.${key}`)
      }
    }
    walk(definition.output.schema, 'output.schema')
    walk(definition.parameters, 'parameters')
    assert.deepEqual(offenders, [])
  })
})

report('shells-bash-tool')
