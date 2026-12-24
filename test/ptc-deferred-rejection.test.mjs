/** A registered-but-unselected pool API must point at the loader, not a dead end (#968). */
import { createScope } from '@deepseek-ai/dsh-scope'
import { mountPtc } from '../lib/publication/ptc.js'
import { publishedDefinition } from '../lib/publication/registrar.js'
import { toolDefinitions, toolLookup } from '../lib/host/tool-registry.js'
import { publicToolName } from '../lib/policy.js'
import { assert, test, report, waitFor } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { captureStep } from './lib/executor.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
/** The minimal captured model step that admits exactly one definition. */
const soloStep = (agent, definition) => ({ agent, declarations: [definition], declares: candidate => candidate === definition })

async function setup(config, gate = { allows: () => true }) {
  const { ctx } = await bootHost({ withWorkingDirectory: true, toolsMode: 'ptc' })
  const agents = []
  ctx.provide('agents', { list: () => agents })
  await ctx.plugin(inner => {
    inner.provide('ptcRuntime', { language: 'typescript' })
    inner.provide('sandboxPolicy', { resolve: ({ session }) => ({ mode: session?.mode ?? 'danger-full-access', workspaceRoot: process.cwd() }) })
    inner.provide('subprocess', { spawn() { throw new Error('deferred rejection fixtures never spawn') } })
  })
  const row = mountPtc(ctx, { binaryPath: process.execPath, required: true, ...config }, gate)
  const mint = async (mode = 'danger-full-access') => {
    const id = 'deferred-' + mode
    const agent = { id, session: { id, mode, header: { cwd: process.cwd() }, append() {}, read() { return [] } } }
    agent.ctx = createScope(ctx, agent).ctx
    agents.push(agent)
    await ctx.serial('agent/created', { agent })
    await tick()
    return agent
  }
  return { ctx, mint, row }
}

/**
 * The definition this row declares under `raw`, whatever the host's conditional
 * admission does with it.
 *
 * A 0.3 registry offers an unselected pool API only through a conditional
 * inclusion, so its registration view hides it until the model selects it. The
 * shared-file publications keep their live definition in the registrar, and a
 * PTC-only pool API is declared by the row itself. Both dialect trees answer the
 * same way: 0.2 `definitions()`/`get()` also name the definition this fixture
 * dispatches.
 * @param {object} ctx - the host context.
 * @param {object} row - the publisher handle returned by `mountPtc`.
 * @param {object} agent - the agent whose declarations are read.
 * @param {string} raw - raw API name.
 * @returns {object|undefined} the declared definition.
 */
const declared = (ctx, row, agent, raw) => {
  const name = publicToolName(raw)
  return publishedDefinition(ctx, agent, name)
    ?? toolLookup(ctx.get('tools'), name, agent)
    ?? row.declared(agent).find(definition => definition.name === name)
}

/** Dispatch the declared definition the way a host that ignores admission does (#934 shape). */
const dispatch = async (ctx, row, agent, raw) => {
  const definition = declared(ctx, row, agent, raw)
  assert.ok(definition, publicToolName(raw) + ' must be declared for this scenario')
  return definition.execute({}, { agent, signal: new AbortController().signal, toolSet: soloStep(agent, definition) })
}

/** The names one captured model step declares, read through the host's own admission reader. */
const stepNames = async (ctx, agent) => {
  const step = await captureStep(ctx, agent)
  return toolDefinitions(ctx.get('tools'), agent, step).map(definition => definition.name)
}

await test('an unselected shared-file pool API answers with the loader path, not a retry-never dead end', async () => {
  const { ctx, mint, row } = await setup({ allowedTools: ['grep', 'batch', 'write_file'] })
  try {
    const agent = await mint()
    await waitFor(() => declared(ctx, row, agent, 'grep'), { what: 'PTC pool publication' })
    assert.equal((await stepNames(ctx, agent)).includes(publicToolName('grep')), false,
      'an unselected pool API never enters a model step')
    const result = await dispatch(ctx, row, agent, 'grep')
    assert.equal(result.error?.code, 'SDK_NOT_LOADED')
    assert.match(result.error.message, /grep/)
    assert.match(result.error.nextAction ?? '', /ops_load_sdk/)
    assert.match(result.error.nextAction ?? '', /next model step/)
  } finally { await shutdown(ctx) }
})

await test('an unselected PTC-only pool API answers with the same loader path', async () => {
  const { ctx, mint, row } = await setup({ allowedTools: ['grep', 'batch', 'write_file'] })
  try {
    const agent = await mint()
    await waitFor(() => declared(ctx, row, agent, 'batch'), { what: 'PTC pool declaration' })
    assert.equal((await stepNames(ctx, agent)).includes(publicToolName('batch')), false,
      'an unselected pool API never enters a model step')
    const result = await dispatch(ctx, row, agent, 'batch')
    assert.equal(result.error?.code, 'SDK_NOT_LOADED')
    assert.match(result.error.message, /batch/)
    assert.match(result.error.nextAction ?? '', /ops_load_sdk/)
  } finally { await shutdown(ctx) }
})

await test('a pool API the current policy cannot load keeps the generic refusal', async () => {
  const { ctx, mint, row } = await setup({ allowedTools: ['grep', 'batch', 'write_file'] })
  try {
    const agent = await mint('read-only')
    await waitFor(() => declared(ctx, row, agent, 'write_file'), { what: 'PTC pool publication' })
    const result = await dispatch(ctx, row, agent, 'write_file')
    // Read-only policy can never load a mutating API, so pointing at the loader would be dishonest.
    assert.notEqual(result.error?.code, 'SDK_NOT_LOADED')
  } finally { await shutdown(ctx) }
})

await test('a loader-less scope keeps registering nothing from the pool', async () => {
  const { ctx, mint } = await setup({ allowedTools: ['grep'] }, { allows: () => true, dynamic: false })
  try {
    const agent = await mint()
    await tick(); await tick()
    const name = publicToolName('grep')
    assert.equal(toolLookup(ctx.get('tools'), name, agent), undefined)
    assert.equal((await stepNames(ctx, agent)).includes(name), false)
    assert.equal(publishedDefinition(ctx, agent, name), undefined)
  } finally { await shutdown(ctx) }
})

report('ptc-deferred-rejection')
