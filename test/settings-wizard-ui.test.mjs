/** Maintenance is a draft, with no provider call or implicit write. */
import { JSDOM } from 'jsdom'
import { assert, test, report } from './lib/harness.mjs'
import { en, zh } from '../lib/client/locales.js'
import { WizardCard } from '../lib/client/wizard.js'
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent']) globalThis[name] = dom.window[name]
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const target = { file: 'extra/tools.json', configured: true, reservedIds: ['stat', 'read'] }
const ok = value => ({ ok: true, value })
async function mount(wizardTarget, workspace, locale = en, extra = {}) {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  const api = { wizardTarget, ...extra }
  await act(async () => { root.render(h(WizardCard, { api, workspace, t: key => locale[key] })) })
  const button = container.querySelector('button')
  return { container, button, click: () => act(async () => button.click()),
    close: async () => { await act(async () => root.unmount()); container.remove() } }
}

await test('official PTC gets a localized, reviewable catalog draft without calling a provider', async () => {
  for (const locale of [en, zh]) {
    const calls = []
    const configured = locale === en
    const card = await mount(async () => ok({ ...target, configured }),
      () => ({ startSession: (...args) => calls.push(args) }), locale)
    assert.equal(card.container.querySelector('select'), null)
    assert.equal(calls.length, 0)
    await card.click()
    assert.equal(calls.length, 1)
    const [[id, options]] = calls
    assert.equal(id, undefined)
    assert.equal(options.agentPreset, 'ptc')
    assert.equal(options.whenDraftExists, 'append')
    for (const part of [target.file, locale.wizardTask, configured ? locale.wizardConfigured : locale.wizardUnset,
      'stat, read', 'kind="host"', '256 KiB', 'ops_discover_tool', 'ops_tool_info', 'dynamicTools', locale.wizardSave]) {
      assert.ok(part && options.prompt.includes(part), String(part))
    }
    await card.close()
  }
})

await test('invalid settings and missing navigation report an error without opening another preset', async () => {
  for (const [answer, error] of [
    [{ ok: false, error: { message: 'invalid path' } }, 'invalid path'],
    [ok(target), en.wizardUnavailable],
  ]) {
    const card = await mount(async () => answer, () => undefined)
    await card.click()
    assert.equal(card.container.querySelector('[role=status]').textContent, error)
    assert.equal(card.button.disabled, false)
    await card.close()
  }
})

await test('a pending read blocks repeat clicks and cannot navigate after unmount', async () => {
  let reads = 0, opens = 0, release
  const gate = new Promise(resolve => { release = resolve })
  const card = await mount(() => { reads++; return gate }, () => ({ startSession: () => { opens++ } }))
  await card.click()
  assert.equal(card.button.disabled, true)
  await card.click()
  assert.equal(reads, 1)
  await card.close()
  await act(async () => { release(ok(target)) })
  assert.equal(opens, 0)
})
await test('only opening the legacy wizard enumerates models, without a provider call', async () => {
  const calls = []
  const card = await mount(async () => ok(target), () => ({ startSession: () => {} }), en, {
    wizardModels: async () => { calls.push('list'); return ok({ models: [] }) },
    wizardRun: async () => { calls.push('run') },
    wizardApply: async () => { calls.push('apply') },
  })
  await card.click()
  assert.deepEqual(calls, [])
  const legacy = [...card.container.querySelectorAll('button')].find(button => button.textContent === en.legacyWizardTitle)
  await act(async () => legacy.click())
  assert.deepEqual(calls, ['list'])
  assert.ok(card.container.querySelector('select'))
  await card.close()
})
report('settings-wizard-ui')
