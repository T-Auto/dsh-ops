/**
 * Headless fallback mode (`other.headlessFallbackMode`): config validation,
 * root-scoped Cordis state, preset-registry precedence and real bundle apply.
 */
import { Context } from '@deepseek-ai/cordis'
import * as Bundle from '../lib/index.js'
import { ConfigError } from '../lib/config.js'
import { modeGate } from '../lib/presets/builtin.js'
import { modeOf } from '../lib/presets/detect.js'
import { headlessFallbackModeOf, onModesChange, setHeadlessFallbackMode } from '../lib/presets/registry.js'
import { MODE_IDS } from '../lib/presets/types.js'
import { Config, hostConfig, resolveMergedConfig } from '../lib/settings/merged.js'
import { changedFields, readRowValues } from '../lib/ui/settings/row-schema.js'
import { assert, test, report } from './lib/harness.mjs'
import { bootHost, shutdown } from './lib/host.mjs'

const headlessAgent = { ctx: {}, session: {} }
const VALID_MODES = [...MODE_IDS, 'none']

await test('other.headlessFallbackMode defaults to standard and stays absent from raw/hostConfig when omitted', () => {
  const merged = resolveMergedConfig({})
  assert.equal(merged.other.config.headlessFallbackMode, 'standard')
  assert.equal(Object.hasOwn(merged.other.raw ?? {}, 'headlessFallbackMode'), false)
  const host = hostConfig({})
  assert.equal(Object.hasOwn(host.other, 'headlessFallbackMode'), false)
  assert.deepEqual(Object.keys(Config.dict.other.dict), ['pwsh7Link'], 'setting stays YAML-only and off the UI form')
  // Saving an unrelated UI switch never writes or removes other.headlessFallbackMode.
  const rawWithFallback = { other: { headlessFallbackMode: 'ptc' } }
  const draft = readRowValues(rawWithFallback)
  assert.deepEqual(changedFields(draft, rawWithFallback), [])
  assert.deepEqual(
    changedFields({ ...draft, 'panel.enabled': true }, rawWithFallback),
    [{ op: 'set', path: ['panel', 'enabled'], value: true }],
  )
  // Re-entering an already-resolved state must not fabricate an explicit raw key.
  const reentered = resolveMergedConfig({ other: merged.other })
  assert.equal(reentered.other.config.headlessFallbackMode, 'standard')
  assert.equal(Object.hasOwn(reentered.other.raw ?? {}, 'headlessFallbackMode'), false)
})

await test('other.headlessFallbackMode accepts every built-in mode and none, preserving explicit values across hostConfig and re-entry', () => {
  for (const mode of VALID_MODES) {
    const merged = resolveMergedConfig({ other: { headlessFallbackMode: mode, pwsh7Link: true } })
    assert.equal(merged.other.config.headlessFallbackMode, mode, mode)
    assert.equal(merged.other.config.pwsh7Link, true, mode)
    assert.deepEqual(merged.other.raw, { pwsh7Link: true, headlessFallbackMode: mode }, mode)

    const host = hostConfig({ other: { headlessFallbackMode: mode } })
    assert.equal(host.other.headlessFallbackMode, mode, `hostConfig preserves ${mode}`)

    const validated = Config['~standard'].validate({ other: { headlessFallbackMode: mode } })
    assert.equal('value' in validated, true, `Standard Schema accepts ${mode}`)
    assert.equal(validated.value.other.headlessFallbackMode, mode, `Standard Schema preserves ${mode}`)

    const reentered = resolveMergedConfig({ other: merged.other })
    assert.equal(reentered.other.config.headlessFallbackMode, mode, `re-entry preserves ${mode}`)
    assert.equal(reentered.other.raw?.headlessFallbackMode, mode, `re-entry raw preserves ${mode}`)
  }
})

await test('other.headlessFallbackMode rejects unknown or non-string values with ConfigError', () => {
  for (const bad of ['bogus', '', null, 123, true, [], {}]) {
    assert.throws(
      () => resolveMergedConfig({ other: { headlessFallbackMode: bad } }),
      (error) => error instanceof ConfigError && /headlessFallbackMode/.test(error.message),
      `rejects ${JSON.stringify(bad)}`,
    )
    const validated = Config['~standard'].validate({ other: { headlessFallbackMode: bad } })
    assert.equal('issues' in validated, true, `Standard Schema rejects ${JSON.stringify(bad)}`)
    assert.match(validated.issues[0].message, /headlessFallbackMode/)
  }
})

await test('setHeadlessFallbackMode routes headless sessions across child contexts, notifies observers and guards superseded disposers', async () => {
  const root = new Context()
  root.logger.level = 0
  try {
    const child = root.extend()
    let notifications = 0
    const off = onModesChange(root, () => { notifications += 1 })

    assert.equal(headlessFallbackModeOf(root), 'standard')
    assert.equal(modeOf(root, headlessAgent), 'standard')
    assert.equal(modeOf(child, headlessAgent), 'standard')

    const firstPtc = setHeadlessFallbackMode(root, 'ptc')
    assert.equal(notifications, 1)
    assert.equal(headlessFallbackModeOf(child), 'ptc')
    assert.equal(modeOf(root, headlessAgent), 'ptc')
    assert.equal(modeOf(child, headlessAgent), 'ptc')

    // A second registration with the same value must not be cleared by the first disposer.
    const secondPtc = setHeadlessFallbackMode(root, 'ptc')
    assert.equal(notifications, 2)
    firstPtc()
    assert.equal(notifications, 2, 'superseded disposer is a no-op')
    assert.equal(headlessFallbackModeOf(root), 'ptc')
    assert.equal(modeOf(root, headlessAgent), 'ptc')

    const none = setHeadlessFallbackMode(root, 'none')
    assert.equal(notifications, 3)
    assert.equal(headlessFallbackModeOf(root), 'none')
    assert.equal(modeOf(root, headlessAgent), undefined)

    secondPtc()
    assert.equal(headlessFallbackModeOf(root), 'none', 'older disposer never clears a newer different mode')
    assert.equal(modeOf(root, headlessAgent), undefined)

    none()
    assert.equal(notifications, 4)
    assert.equal(headlessFallbackModeOf(root), 'standard')
    assert.equal(modeOf(root, headlessAgent), 'standard')
    off()
  } finally {
    await root.fiber.dispose()
  }
})

await test('hosts with agentPresets or explicit agent preset identity never use headlessFallbackMode', async () => {
  const withRegistry = new Context()
  withRegistry.logger.level = 0
  withRegistry.provide('agentPresets', { composedPreset: () => undefined })
  try {
    const reset = setHeadlessFallbackMode(withRegistry, 'ptc')
    assert.equal(modeOf(withRegistry, headlessAgent), undefined)
    reset()
  } finally {
    await withRegistry.fiber.dispose()
  }

  const headlessRoot = new Context()
  headlessRoot.logger.level = 0
  try {
    const resetNone = setHeadlessFallbackMode(headlessRoot, 'none')
    const explicitAgent = { ctx: {}, session: { header: { agentPreset: 'cordis' } } }
    assert.equal(modeOf(headlessRoot, explicitAgent), 'cordis')
    assert.equal(modeOf(headlessRoot, headlessAgent), undefined)
    resetNone()

    const resetPtc = setHeadlessFallbackMode(headlessRoot, 'ptc')
    const unknownPresetAgent = { ctx: {}, session: { header: { agentPreset: 'custom-unknown' } } }
    assert.equal(modeOf(headlessRoot, unknownPresetAgent), undefined)
    assert.equal(modeOf(headlessRoot, headlessAgent), 'ptc')
    resetPtc()
  } finally {
    await headlessRoot.fiber.dispose()
  }
})

await test('Bundle.apply installs other.headlessFallbackMode on a headless Cordis host and restores standard on dispose', async () => {
  const { ctx } = await bootHost({ toolsMode: 'ptc' })
  try {
    assert.equal(modeOf(ctx, headlessAgent), 'standard', 'default before mount')

    const ptcFiber = await ctx.plugin(Bundle, {
      global: { bash: false, hidePwsh: false, hideOfficialTools: false },
      other: { headlessFallbackMode: 'ptc' },
    })
    assert.equal(headlessFallbackModeOf(ctx), 'ptc')
    assert.equal(modeOf(ctx, headlessAgent), 'ptc')
    assert.equal(modeGate(ctx, 'ptc', false).allows(headlessAgent), true)
    assert.equal(modeGate(ctx, 'standard', false).allows(headlessAgent), false)
    await ptcFiber.dispose()

    assert.equal(headlessFallbackModeOf(ctx), 'standard', 'restored after ptc fiber disposal')
    assert.equal(modeOf(ctx, headlessAgent), 'standard')

    const noneFiber = await ctx.plugin(Bundle, {
      global: { bash: false, hidePwsh: false, hideOfficialTools: false },
      other: { headlessFallbackMode: 'none' },
    })
    assert.equal(headlessFallbackModeOf(ctx), 'none')
    assert.equal(modeOf(ctx, headlessAgent), undefined)
    assert.equal(modeGate(ctx, 'ptc', false).allows(headlessAgent), false)
    assert.equal(modeGate(ctx, 'standard', false).allows(headlessAgent), false)
    await noneFiber.dispose()

    assert.equal(headlessFallbackModeOf(ctx), 'standard', 'restored after none fiber disposal')
    assert.equal(modeOf(ctx, headlessAgent), 'standard')
  } finally {
    await shutdown(ctx)
  }
})

report('headless-fallback-mode')
