/** Exercise real settings recomposition and PTC scopes without a model or target call. */
import fs from 'node:fs'
import path from 'node:path'
import Registry from '@deepseek-ai/dsh-typert-registry'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { WizardActions } from '../lib/settings/wizard-actions.js'
import { Config } from '../lib/settings/merged.js'
import { mountRuntimeSettings } from '../lib/settings/runtime-host.js'
import { publicToolName } from '../lib/policy.js'
import { assert, test, report, TEST_HOME, waitFor, withTempDir } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'
import { profileFixture } from './lib/settings-profile.mjs'

const route = { provider: 'fixture', model: 'test' }
const name = 'webctl_tools'
const file = 'ops-tools.user.json'
const probe = { name, description: 'Find pages', parameters: { type: 'object', properties: {} },
  output: { schema: { type: 'object' }, render: () => [] }, execute: assert.fail }
function model() {
  return { calls: 0, listProviders: () => [{ id: route.provider }], listModels: async () => [{ id: route.model }],
    async *stream() {
      this.calls++
      const entries = [{ index: 0, name: 'Web', description: 'Find pages' }]
      yield { type: 'block-end', block: { type: 'tool-call', name: publicToolName('submit_and_check_catalog'), arguments: JSON.stringify({ entries }) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } }
}

await test('first maintenance verifies bindings before the real settings update unloads the wizard', async () => {
  let disposals = 0
  const { ctx, snapshot } = await profileFixture('dsh-ops', { Config, apply(inner, config) {
    inner.effect(() => () => { disposals++ })
    mountRuntimeSettings(inner, { config: () => config })
  } }, {})
  try {
    const llm = model(), refreshed = []
    ctx.provide('llm', llm)
    ctx.tools.register(probe)
    ctx.on('dsh-ops/catalog-saved', absolute => refreshed.push(absolute))
    await ctx.plugin(Registry)
    await ctx.plugin(Subprocess, {})
    await waitFor(() => ctx.get('opsSettings'))
    const wizard = ctx.get('opsSettings')
    const { revision, configured, batchSize } = wizard.wizardTarget()
    assert.equal(configured, false)
    assert.equal(batchSize, 1)
    const result = await wizard.maintain({ route, revision, draft: 'Organize' })
    assert.equal(disposals, 1)
    assert.equal(snapshot().value['ops-ptc'].toolIndexFile, file)
    assert.equal(llm.calls, 1)
    const absolute = path.join(TEST_HOME, file)
    assert.equal(JSON.parse(fs.readFileSync(absolute, 'utf8')).tools[0].target, name)
    assert.deepEqual(refreshed, [absolute])
    assert.deepEqual(result, { success: [name], failed: [], unverified: [], remaining: 0, saved: true })
    assert.equal(ctx.get('opsSettings').wizardTarget().configured, true)
  } finally { await shutdown(ctx) }
})

await test('a refused update reports no success and a binding-only retry survives disposal', () => withTempDir('wizard-retry', async home => {
  const { ctx, tools } = await bootHost()
  try {
    tools.register(probe)
    const llm = model(), refreshed = []
    ctx.on('dsh-ops/catalog-saved', absolute => refreshed.push(absolute))
    let wizard, attempts = 0
    const owner = await ctx.plugin(inner => {
      wizard = new WizardActions({ context: inner, env: { DSH_HOME: home }, config: () => ({}), llm: () => llm,
        settings: () => ({ async update() {
          if (++attempts === 1) throw new Error('settings refused')
          await owner.dispose()
        } }) })
    })
    const send = retry => wizard.maintain({ route, revision: wizard.maintenanceTarget().revision, draft: 'Organize', retry }, new AbortController().signal)
    const first = await send()
    assert.match(first.problem, /settings refused/)
    assert.deepEqual(first.failed, [name])
    assert.deepEqual(first.success, [])
    assert.deepEqual(first.unverified, [])
    assert.equal(first.saved, false)
    assert.deepEqual(refreshed, [])
    const retry = await send(first.failed)
    assert.deepEqual(retry, { success: [name], failed: [], unverified: [], remaining: 0, saved: false })
    assert.deepEqual(refreshed, [path.join(home, file)])
    assert.equal(attempts, 2)
    assert.equal(llm.calls, 1)
  } finally { await shutdown(ctx) }
}))

await test('an independent scope failure stays visible alongside a settings refusal', () => withTempDir('wizard-errors', async home => {
  const llm = model()
  const wizard = new WizardActions({
    context: { plugin() { throw new Error('scope unavailable') } }, env: { DSH_HOME: home }, config: () => ({}),
    tools: () => ({ getAll: () => [probe] }), llm: () => llm,
    settings: () => ({ async update() { throw new Error('settings refused') } }),
  })
  const result = await wizard.maintain({ route, revision: wizard.maintenanceTarget().revision, draft: 'Organize' }, new AbortController().signal)
  assert.match(result.problem, /scope unavailable/)
  assert.match(result.problem, /settings refused/)
  assert.deepEqual(result.failed, [name])
  assert.deepEqual(result.success, [])
  assert.deepEqual(result.unverified, [])
}))

await test('an edit during scope creation prevents activation of a different catalog', () => withTempDir('wizard-race', async home => {
  const llm = model(), absolute = path.join(home, file)
  let updates = 0
  const wizard = new WizardActions({
    context: { plugin() { fs.writeFileSync(absolute, 'edited'); throw new Error('scope interrupted') } },
    env: { DSH_HOME: home }, config: () => ({}), tools: () => ({ getAll: () => [probe] }), llm: () => llm,
    settings: () => ({ async update() { updates++ } }),
  })
  const result = await wizard.maintain({ route, revision: wizard.maintenanceTarget().revision, draft: 'Organize' }, new AbortController().signal)
  assert.match(result.problem, /Catalog changed after saving/)
  assert.equal(updates, 0)
  assert.deepEqual(result.success, [])
  assert.equal(fs.readFileSync(absolute, 'utf8'), 'edited')
}))

await test('pin saves persist through real settings and survive recomposition', async () => {
  const pinsFile = 'pins-reload.user.json'
  fs.writeFileSync(path.join(TEST_HOME, pinsFile), JSON.stringify({ version: 2, tools: [
    { id: 'web', name: 'Web', description: 'Find pages', kind: 'host', target: name },
  ] }))
  let disposals = 0
  const { ctx, snapshot } = await profileFixture('dsh-ops', { Config, apply(inner, config) {
    inner.effect(() => () => { disposals++ })
    mountRuntimeSettings(inner, { config: () => config })
  } }, { 'ops-ptc': { toolIndexFile: pinsFile } })
  try {
    await ctx.plugin(Registry)
    await ctx.plugin(Subprocess, {})
    await waitFor(() => ctx.get('opsSettings'))
    const first = ctx.get('opsSettings').wizardPins()
    assert.equal(first.configured, true)
    assert.equal(first.active, true)
    assert.deepEqual(first.entries.map(row => row.target), [name])
    const saved = await ctx.get('opsSettings').wizardSetPins({ revision: first.revision, pinned: [name] })
    assert.deepEqual(saved.pinned, [name])
    assert.equal(disposals, 1)
    assert.deepEqual(snapshot().value['ops-ptc'].pinnedHostTools, [name])
    assert.equal(snapshot().value['ops-ptc'].toolIndexFile, pinsFile)
    const reloaded = ctx.get('opsSettings').wizardPins()
    assert.deepEqual(reloaded.pinned, [name])
    assert.equal(saved.revision, reloaded.revision)
    const cleared = await ctx.get('opsSettings').wizardSetPins({ revision: reloaded.revision, pinned: [] })
    assert.deepEqual(cleared.pinned, [])
    assert.equal(disposals, 2)
    assert.deepEqual(snapshot().value['ops-ptc'].pinnedHostTools ?? [], [])
    assert.equal(snapshot().value['ops-ptc'].toolIndexFile, pinsFile)
  } finally { await shutdown(ctx) }
})

await test('a stored legacy lean-ptc row rejects pin saves without a write', async () => {
  const pinsFile = 'pins-legacy.user.json'
  fs.writeFileSync(path.join(TEST_HOME, pinsFile), JSON.stringify({ version: 2, tools: [
    { id: 'web', name: 'Web', description: 'Find pages', kind: 'host', target: name },
  ] }))
  const { ctx, snapshot } = await profileFixture('dsh-ops', { Config, apply(inner, config) {
    mountRuntimeSettings(inner, { config: () => config })
  } }, { 'lean-ptc': { toolIndexFile: pinsFile } })
  try {
    await ctx.plugin(Registry)
    await ctx.plugin(Subprocess, {})
    await waitFor(() => ctx.get('opsSettings'))
    const view = ctx.get('opsSettings').wizardPins()
    assert.equal(view.configured, true)
    await assert.rejects(ctx.get('opsSettings').wizardSetPins({ revision: view.revision, pinned: [name] }), /legacy lean-ptc/)
    assert.equal(snapshot().value['ops-ptc'].pinnedHostTools, undefined)
    assert.equal(snapshot().value['ops-ptc'].toolIndexFile, pinsFile)
  } finally { await shutdown(ctx) }
})

report('settings-wizard-reload')
