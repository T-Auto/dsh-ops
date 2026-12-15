/**
 * Targeted dual-version regressions for the tool-service contracts the five
 * legacy-diagnostics fixes rely on.
 *
 * The 0.2 host keeps step admission behind `resolve`/`definitions`/`executable`;
 * the 0.3 registry exposes only scoped `get`/`getAll`. These checks pin that the
 * adapter — and the call sites routed through it — never reach for a legacy
 * reader on a step-based host, and keep the legacy admission path intact.
 *
 * @module dsh-ops/test/tools-contract-compat
 */
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { getTools, toolDefinitions, toolExecutable, toolLookup, toolNameView } from '../lib/adapter/dsh/tools-compat.js'
import { diagnose } from '../lib/integration/diagnostics.js'
import { assert, test, report } from './lib/harness.mjs'

const tool = name => ({
  name,
  description: `fixture ${name}`,
  parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] },
  execute: async () => ({ name }),
})

const agentFixture = () => ({ id: 'contract-agent', session: { id: 'contract-session', header: { cwd: process.cwd() } } })

await test('legacy hosts keep step admission through tools.resolve and tools.definitions', async () => {
  const agent = agentFixture()
  const admitted = [tool('read'), tool('glob')]
  const calls = []
  const toolSet = { admitted, view: () => new Map(admitted.map(def => [def.name, def])), dispose() { calls.push('dispose') } }
  const legacy = {
    register() { return () => {} },
    restrict() { return () => {} },
    guard() { return () => {} },
    resolve(context) { calls.push(['resolve', context]); return Promise.resolve(toolSet) },
    definitions(scope, set) { calls.push(['definitions', scope, set]); return set === toolSet ? admitted : admitted.slice(0, 1) },
    executable(name, scope, set) { calls.push(['executable', name, scope, set]); return set === toolSet ? admitted.find(def => def.name === name) : undefined },
    get(name) { calls.push(['get', name]); return admitted.find(def => def.name === name) },
  }
  assert.equal(getTools({ get: name => name === 'tools' ? legacy : undefined }), legacy)
  assert.equal(toolLookup(legacy, 'read', agent), admitted[0])
  assert.deepEqual(toolDefinitions(legacy, agent, toolSet), admitted, 'the exact step set is forwarded to definitions')
  assert.equal(toolExecutable(legacy, 'glob', agent, toolSet), admitted[1], 'the exact step set is forwarded to executable')
  assert.equal(toolExecutable(legacy, 'glob', agent), undefined, 'without a step, conditional admission stays unavailable')

  const ctx = new Context(); ctx.logger.level = 0
  ctx.provide('tools', legacy)
  const diag = await diagnose(ctx, agent)
  assert.equal(diag.issues.some(issue => issue.code === 'ADMISSION_UNAVAILABLE'), false, 'the legacy admission path reports no admission failure')
  assert.deepEqual(diag.tools, ['glob', 'read'])
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'resolve'), 'diagnostics still resolves a step set on a legacy host')
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'definitions' && call[2] === toolSet), 'diagnostics still reads the resolved set')
})

await test('step-based hosts never read legacy resolve/executable on diagnostics and admission paths', async () => {
  const read = tool('read')
  const registered = name => name === read.name ? read : undefined
  const base = {
    registered,
    registrations: { getAll: () => [read] },
    getAll: () => [read],
    include() { return () => {} },
    register() { return () => {} },
    restrict() { return () => {} },
    guard() { return () => {} },
  }
  // A 0.3 registry has no legacy readers at all. Throwing on access makes any
  // accidental call a test failure rather than an `undefined` that silently
  // changes admission.
  const tools = new Proxy(base, {
    get(target, property) {
      if (property === 'resolve' || property === 'executable') {
        throw new Error(`step-based host read legacy member ${String(property)}`)
      }
      return Reflect.get(target, property)
    },
  })
  const agent = agentFixture()
  agent.ctx = createScope(new Context(), agent).ctx
  assert.equal(toolLookup(tools, 'read', agent), read)
  assert.deepEqual(toolDefinitions(tools, agent), [read])
  const step = { agent, declarations: [read], declares: definition => definition === read }
  assert.equal(toolExecutable(tools, 'read', agent, step), read)
  assert.equal(toolExecutable(tools, 'read', agent, { agent, declarations: [], declares: () => false }), undefined,
    'a stale step never inherits the current definition')

  const ctx = new Context(); ctx.logger.level = 0
  ctx.provide('tools', tools)
  const diag = await diagnose(ctx, agent)
  assert.equal(diag.issues.some(issue => issue.code === 'ADMISSION_UNAVAILABLE'), false, 'the step-based admission path reports no admission failure')
  assert.ok(diag.tools.includes('read'), 'step-based admission lists scoped registrations')
})

await test('a legacy host without executable names the missing reader instead of reporting no callable tool', () => {
  const read = tool('read')
  const host = { definitions: () => [read], get: () => read, register() { return () => {} }, restrict() { return () => {} } }
  // Fail closed, but say which reader is missing: an undefined answer would read
  // as "this scope may not call anything" and hide a host contract gap.
  assert.throws(() => toolExecutable(host, 'read', {}, undefined), /does not expose executable\(\)/)
  assert.throws(() => toolExecutable(host, 'read', {}), /does not expose executable\(\)/)
})

await test('a published name view without restrictable names is missing, never an empty set', () => {
  // `view()`/`names()` may exist while the member a caller needs does not. An
  // empty set would read as "nothing is restrictable" and let a lock silently
  // install an empty filter; the adapter must say the view is unavailable.
  assert.equal(toolNameView({ view: () => ({}) }), undefined)
  assert.equal(toolNameView({ names: () => ({}) }), undefined)
  const known = new Set(['read'])
  assert.deepEqual(toolNameView({ names: () => ({ known }) }), { known }, 'a known-only view stays readable')
  assert.deepEqual(toolNameView({ view: () => ({ knownNames: known }) }), { known },
    'a view that publishes only knownNames is read whole, with no fabricated restrictable set')
  assert.deepEqual(toolNameView({ view: () => ({ restrictableNames: known }) }), { restrictable: known })
})

report('tools-contract-compat')
