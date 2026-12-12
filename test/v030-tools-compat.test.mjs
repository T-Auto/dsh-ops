import { assert, test, report } from './lib/harness.mjs'
import { toolDialect, toolLookup, toolDefinitions, toolExecutable, registerConditional, buildToolStepSnapshot } from '../lib/adapter/dsh/tools-compat.js'

await test('0.3 Native follows scoped visibility and rejects stale step identities', () => {
  const agent = {}, other = {}
  let current = { name: 'sample' }
  const tools = {
    get: (name, scope) => scope === agent && current.name === name ? current : undefined,
    getAll: scope => scope === agent ? [current] : [],
    include() {}, restrict() {},
  }
  assert.equal(toolDialect(tools), 'v030')
  assert.equal(toolDialect({ ...tools, registered() {} }), 'alpha3')
  const runtime = { ...tools, setHosts() {}, registered() { assert.fail('private registered') },
    get registrations() { assert.fail('private registrations') } }
  assert.equal(toolDialect(runtime), 'v030')
  assert.equal(toolLookup(runtime, 'sample', agent), current)
  assert.deepEqual(toolDefinitions(runtime, agent), [current])
  assert.equal(toolDialect({ ...tools, definitions() {} }), 'legacy')
  assert.equal(toolDialect({}), 'unknown')
  assert.deepEqual(toolDefinitions(tools, other), [])
  assert.deepEqual(toolDefinitions(tools, agent), [current])
  assert.equal(toolLookup(tools, 'sample', agent), current)
  const step = buildToolStepSnapshot(tools, agent)
  assert.equal(toolExecutable(tools, 'sample', agent, step), current)
  assert.deepEqual(toolDefinitions(tools, other, step), [])
  current = { ...current }
  assert.equal(toolExecutable(tools, 'sample', agent, step), undefined)
})

await test('0.3 conditional registration is scoped and disposable even when register ignores options', () => {
  let source
  const agent = {}, def = { name: 'sample' }
  const tools = {
    include(registry) { source = registry; return () => { source = undefined } },
    getAll() {}, get() {}, register() { assert.fail('unconditional registration') },
  }
  const dispose = registerConditional(tools, def, { whenSync: scope => scope === agent })
  assert.deepEqual(source.getAll({}), [])
  assert.equal(source.get('sample', {}), undefined)
  assert.equal(source.get('sample', agent), def)
  assert.deepEqual(source.getAll(agent), [def])
  dispose()
  assert.equal(source, undefined)
  const options = { when: async () => false }
  assert.throws(() => registerConditional(tools, def, options), /whenSync/)
  let received
  registerConditional({ definitions() {}, register(_, value) { received = value } }, def, options)
  assert.equal(received, options)
})

await test('0.3 PTC distinguishes program bindings from the root entry', () => {
  const agent = {}, step = { agent }, def = { name: 'sample' }, entry = { name: 'run_code' }
  const root = { bindings: scope => scope === agent ? [def] : [], declaredBy: s => s === step }
  const tools = { include() {}, getAll: () => [entry], selectRoot: () => root }
  assert.equal(toolLookup(tools, def.name, agent), def)
  assert.deepEqual(toolDefinitions(tools, agent, step), [def])
  assert.equal(toolExecutable(tools, def.name, agent, step), def)
  assert.equal(toolExecutable(tools, def.name, agent, { agent }), undefined)
  root.bindings = (_, snapshot) => snapshot === step ? [def] : [{ ...def }]
  assert.equal(toolExecutable(tools, def.name, agent, step), undefined)
  delete tools.selectRoot
  assert.deepEqual(toolDefinitions(tools, agent), [entry])
  assert.equal(toolExecutable(tools, def.name, agent, step), undefined)
})
report('v030-tools-compat')
