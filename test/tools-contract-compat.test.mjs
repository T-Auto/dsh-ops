/**
 * DSH 0.3.0 tool-service contract regressions for the host boundary and the
 * product call sites routed through it.
 *
 * The target registry exposes scoped `get`/`getAll` plus its registered view.
 * It has no `resolve`, `definitions` or `executable` readers; accidental reads
 * fail loudly instead of degrading admission to an empty answer.
 *
 * @module dsh-ops/test/tools-contract-compat
 */
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { getTools, toolDefinitions, toolExecutable, toolLookup, toolNameView } from '../lib/host/tool-registry.js'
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

await test('the 0.3 registry never reads legacy resolve/executable on diagnostics and admission paths', async () => {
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
  // A matching agent and a valid step keep this assertion off the early
  // `step.agent !== scope` return. The decoy projection must not be consulted:
  // the declared entries are the admission, so a view() reader cannot replace
  // or widen them.
  const projected = tool('projected_other')
  const viewOnly = {
    agent,
    declarations: [read],
    declares: definition => definition === read,
    view: () => new Map([['read', projected]]),
  }
  assert.equal(toolExecutable(tools, 'read', agent, viewOnly), read,
    'the step declarations admit read; the retired view() projection cannot replace them')
  assert.equal(toolExecutable(tools, 'projected_other', agent, viewOnly), undefined,
    'a view() entry that the step did not declare is not an admission')
  assert.deepEqual(toolDefinitions(tools, agent, viewOnly), [read],
    'a step projects its captured declarations, not view()')
  const projectionOnly = { agent, view: () => new Map([['read', read]]) }
  assert.equal(toolExecutable(tools, 'read', agent, projectionOnly), undefined,
    'a view() carrier with a matching agent but no valid step is not an admission')
  assert.deepEqual(toolDefinitions(tools, agent, projectionOnly), [],
    'a view() carrier cannot supply declarations for a projection')

  const ctx = new Context(); ctx.logger.level = 0
  ctx.provide('tools', tools)
  const diag = await diagnose(ctx, agent)
  assert.equal(diag.issues.some(issue => issue.code === 'ADMISSION_UNAVAILABLE'), false, 'the step-based admission path reports no admission failure')
  assert.ok(diag.tools.includes('read'), 'step-based admission lists scoped registrations')
})

await test('a tools service without a registration lookup names the missing reader', () => {
  const host = { getAll: () => [], register() { return () => {} }, include() { return () => {} } }
  // Fail closed, but say which reader is missing: an undefined answer would read
  // as "this scope may not call anything" and hide a host contract gap.
  assert.throws(() => toolExecutable(host, 'read', {}), /does not expose registration lookup/)
  assert.throws(() => toolLookup(host, 'read', {}), /does not expose registration lookup/)
  assert.equal(getTools({ get: name => name === 'tools' ? host : undefined }), host)
})

await test('toolNameView reads only the 0.3 names view and preserves missing members', () => {
  const known = new Set(['read'])
  assert.equal(toolNameView({ view: () => ({ knownNames: known }) }), undefined,
    'the removed view() reader is not consulted')
  assert.equal(toolNameView({ names: () => ({}) }), undefined)
  assert.deepEqual(toolNameView({ names: () => ({ known }) }), { known }, 'a known-only view stays readable')
  assert.deepEqual(toolNameView({ names: () => ({ restrictable: known }) }), { restrictable: known })
})

report('tools-contract-compat')
