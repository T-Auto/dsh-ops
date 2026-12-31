/** Browser interactions exercise real DOM events; the first fixture writes through the host. */
import { JSDOM } from 'jsdom'
import { assert, test, report } from './lib/harness.mjs'
import { profileFixture } from './lib/settings-profile.mjs'
import { shutdown } from './lib/host.mjs'
import { en, zh } from '../lib/ui/settings/locales.js'
import { RowForm } from '../lib/ui/settings/row-form.js'
import { DiagnosticsSection } from '../lib/ui/settings/detail.js'
import { NIUBASH_PIN } from '../lib/cli/niubash-payload.js'
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent']) globalThis[name] = dom.window[name]
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const t = (key, params) => String(en[key]).replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`))
/** The native Switch stand-in: real DOM, same contract (`checked`, `label`, `onChange`). */
const TestSwitch = ({ checked, label, disabled, onChange }) => h('button', {
  type: 'button', role: 'switch', 'aria-checked': String(checked), 'aria-label': label, disabled: disabled === true,
  onClick: () => onChange(!checked),
})
const ready = (value, revision = 'v1') => ({ status: 'ready', writable: true, value, base: {}, user: {}, revision })
const niubashMode = { id: 'ptc', enabled: true, publishesBash: true, available: true, source: 'bundled',
  engine: 'niubash', file: 'C:/dsh-ops/runtime/win32-x64/niubash/niu.exe', detail: 'verified complete Niubash payload' }
const { id: _modeId, enabled: _modeEnabled, publishesBash: _modePublishes, ...niubashBash } = niubashMode
const snapshot = { platform: 'win32', bash: niubashBash, modes: [niubashMode], managed: [],
  git: ['C:/Git/bin/bash.exe'], powerShell: { supported: true, guidance: 'Restart DSH.' } }
/** The same deployment with no verified payload: the only state that offers installation. */
const missingSnapshot = { ...snapshot, bash: { available: false, source: 'missing', engine: 'none', detail: 'no payload' },
  modes: [{ ...niubashMode, available: false, source: 'missing', engine: 'none', file: undefined }] }
const ok = value => ({ ok: true, value })
const defaultApi = () => ({
  snapshot: async () => ok(snapshot),
  select: async request => ok(request.source === 'niubash'
    ? { source: 'niubash', clear: true, engine: 'niubash', detail: `Niubash ${NIUBASH_PIN.upstreamVersion} resolved.`, restriction: '' }
    : { source: 'git', file: String(request.path), clear: false, engine: 'msys',
      detail: 'Explicit Git Bash selected.', restriction: 'Partial enforcement.' }),
  plan: async action => ok({ id: 'plan-id', action, available: true, details: ['Review installation first.'] }),
  execute: async () => ok({ status: 'completed', effectState: 'applied', message: 'Completed.' }),
})
/** The executor card's own fixture; the row page always receives one from `row-settings.tsx`. */
const executor = (api = defaultApi()) => ({ api, snapshot, busy: false, refresh() {} })
async function mount(component, props) {
  // The row page is mounted directly by these tests; its executor surface is supplied
  // by `row-settings.tsx` in the shipped bundle.
  const withDefaults = component === RowForm && props.executor === undefined ? { ...props, executor: executor() } : props
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  const update = next => root.render(h(component, { view: 'page', t, ...withDefaults, ...next }))
  await act(async () => update())
  return { container, render: next => act(async () => update(next)), update, close: async () => { await act(async () => root.unmount()); container.remove() } }
}
const button = (container, text) => [...container.querySelectorAll('button')].find(node => node.textContent === text)
const group = (container, label) => [...container.querySelectorAll('section.ops-group')].find(node => node.querySelector('h4')?.textContent === label)
const switchIn = (node, label) => node.querySelector(`button[role=switch][aria-label="${label}"]`)
const disclosure = (node, label) => node.querySelector(`button[aria-label="${en.expandGroup} ${label}"], button[aria-label="${en.collapseGroup} ${label}"]`)
async function click(node) { assert.ok(node, 'DOM target exists'); await act(async () => node.click()) }
async function expand(container, label) { await click(disclosure(group(container, label), label)) }
const bundleSubject = { kind: 'bundle', pkg: { name: 'dsh-ops', version: '0.5.0', installed: true, enabled: true, rows: [] } }

await test('the page saves only changed switches with the host revision, then reloads with the next one', async () => {
  let observed, mounts = 0, revisions = [], writes = []
  const fixture = await profileFixture('browser-switches', {
    Config: (await import('../lib/settings/merged.js')).Config,
    apply(_ctx, value) { observed = value; mounts++ },
  }, { standard: { hidePwsh: true } })
  let pending
  const form = {
    state: ready(fixture.snapshot().value, fixture.snapshot().revision),
    mutate(ops, revision) {
      revisions.push(revision); writes.push(ops)
      return pending = (async () => {
        await fixture.mutate(ops, revision); await fixture.ctx.loader.await()
        form.state = ready(fixture.snapshot().value, fixture.snapshot().revision)
        return true
      })()
    },
  }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const initialMounts = mounts
    await click(switchIn(group(view.container, en.groupGlobal), en.hideOfficialTools))
    await expand(view.container, en.featureStandard)
    await click(switchIn(group(view.container, en.featureStandard), en.swHidePwsh))
    await click(button(view.container, en.save))
    await act(async () => { await pending })
    assert.equal(observed.global.hideOfficialTools, false)
    assert.equal(observed.standard.hidePwsh, false)
    assert.deepEqual(writes[0], [
      { op: 'set', path: ['global', 'hideOfficialTools'], value: false },
      { op: 'set', path: ['standard', 'hidePwsh'], value: false },
    ], 'untouched switches are not written')
    assert.equal(mounts, initialMounts + 1)
    assert.equal(revisions.length, 1)
    const second = []
    const nextForm = { state: ready(fixture.snapshot().value, 'next-revision'), mutate: async (ops, revision) => { second.push([ops, revision]); return true } }
    await view.render({ form: nextForm, Switch: TestSwitch })
    await expand(view.container, en.featurePtc)
    await click(switchIn(group(view.container, en.featurePtc), en.swBash))
    await click(button(view.container, en.save))
    assert.equal(second[0][1], 'next-revision')
    assert.deepEqual(second[0][0], [{ op: 'set', path: ['ptc', 'bash'], value: false }])
  } finally { await view.close(); await shutdown(fixture.ctx) }
})

await test('the executor card switches between the packaged payload and a typed Git Bash path', async () => {
  const writes = []
  const form = { state: ready({ ptc: { bashPath: 'C:/Git/bin/bash.exe' } }), mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const card = group(view.container, en.executorTitle)
    assert.ok(card, 'the executor card renders')
    // A saved path is shown as the Git Bash choice, with its value in the input.
    assert.equal(card.querySelector('input[type=text]').value, 'C:/Git/bin/bash.exe')
    // A detected installation is one click away, and the host validates the path.
    await click(button(card, 'C:/Git/bin/bash.exe'))
    assert.match(card.textContent, /Partial enforcement/)
    // Choosing the packaged payload clears the saved key instead of pinning a copy.
    await click(card.querySelectorAll('input[type=radio]')[0])
    await click(button(view.container, en.save))
    assert.deepEqual(writes[0], [{ op: 'unset', path: ['ptc', 'bashPath'] }])
  } finally { await view.close() }
})

await test('an invalid typed path blocks the save and names the host reason', async () => {
  const writes = [], api = defaultApi()
  api.select = async () => ({ ok: false, error: { message: 'The Bash executable does not exist: C:/typo/bash.exe' } })
  const form = { state: ready({}), mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch, executor: executor(api) })
  try {
    const card = group(view.container, en.executorTitle)
    await click(card.querySelectorAll('input[type=radio]')[1])
    const input = card.querySelector('input[type=text]')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'C:/typo/bash.exe')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(button(view.container, en.save))
    assert.match(view.container.textContent, /does not exist/)
    assert.deepEqual(writes, [], 'nothing is written for a path the host rejected')
  } finally { await view.close() }
})

await test('the existing PTC disclosure card picks the tier', async () => {
  const writes = []
  const form = { state: ready({}), mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const card = group(view.container, en.disclosureTitle)
    assert.ok(card, 'the disclosure card renders')
    const radios = card.querySelectorAll('input[type=radio]')
    assert.equal(radios.length, 2)
    assert.equal(radios[0].checked, true, 'an old profile shows the on-demand default')
    assert.equal(radios[1].checked, false)
    // The bundle switch keeps its veto: while dynamic tools are off the card
    // names the suspension instead of hiding the choice.
    await click(switchIn(group(view.container, en.groupGlobal), en.dynamicTools))
    assert.ok(card.textContent.includes(en.disclosureSuspended), 'the suspended full tier is named')
    await click(button(view.container, en.reset))
    assert.equal(card.textContent.includes(en.disclosureSuspended), false, 'reset restores the running tier')
    // Cancel before saving: reset restores the saved tier and writes nothing.
    await click(radios[1])
    await click(button(view.container, en.reset))
    assert.equal(card.querySelectorAll('input[type=radio]')[0].checked, true, 'reset restores the saved tier')
    assert.deepEqual(writes, [], 'a cancelled edit is never written')
    // Saving the full tier writes all PTC rows once.
    await click(card.querySelectorAll('input[type=radio]')[1])
    await click(button(view.container, en.save))
    assert.deepEqual(writes[0], [
      { op: 'set', path: ['ptc', 'disclosurePolicy'], value: 'full' },
    ])
  } finally { await view.close() }
})

await test('a saved full tier reads back through the real host and other saves keep it', async () => {
  let observed
  const fixture = await profileFixture('disclosure-page', {
    Config: (await import('../lib/settings/merged.js')).Config, apply(_ctx, config) { observed = config },
  }, {})
  let pending
  const form = {
    state: ready(fixture.snapshot().value, fixture.snapshot().revision),
    mutate(ops, revision) {
      return pending = (async () => {
        await fixture.mutate(ops, revision); await fixture.ctx.loader.await()
        form.state = ready(fixture.snapshot().value, fixture.snapshot().revision)
        return true
      })()
    },
  }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const card = group(view.container, en.disclosureTitle)
    await click(card.querySelectorAll('input[type=radio]')[1])
    await click(button(view.container, en.save)); await act(async () => { await pending })
    assert.equal(observed.ptc.disclosurePolicy, 'full')
    // Reopening the page reads the saved choice back.
    await view.render({ form, Switch: TestSwitch })
    assert.equal(group(view.container, en.disclosureTitle).querySelectorAll('input[type=radio]')[1].checked, true)
    // Saving another card's switch never loses the tier.
    await click(switchIn(group(view.container, en.groupOther), en.featurePanel))
    await click(button(view.container, en.save)); await act(async () => { await pending })
    assert.equal(observed.panel.enabled, true)
    assert.equal(observed.ptc.disclosurePolicy, 'full', 'the saved tier survives an unrelated save')
  } finally { await view.close(); await shutdown(fixture.ctx) }
})

await test('rendered preset hints describe default conditional PowerShell hiding', async () => {
  const form = { state: ready({}), mutate: async () => true }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    for (const label of [en.featureMinimal, en.featureStandard, en.featurePtc, en.featureCordis]) {
      await expand(view.container, label)
      const text = group(view.container, label).textContent
      assert.match(text, /Windows hides PowerShell by default only while Bash is available and pwsh7 linkage is off\.|Windows 默认仅在 Bash 可用且未开启 pwsh7 联动时隐藏 PowerShell。/)
      assert.doesNotMatch(text, /Replaces pwsh with bash|将 pwsh 替换为 bash/)
      await expand(view.container, label)
    }
  } finally { await view.close() }
})

await test('only non-minimal presets expose adjacent independent resident and dynamic switches', async () => {
  const writes = []
  const form = { state: ready({}), mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    for (const label of [en.featureMinimal, en.featureStandard, en.featurePtc, en.featureCordis]) {
      await expand(view.container, label)
      const card = group(view.container, label)
      assert.ok(switchIn(card, en.dynamicTools))
      if (label === en.featureMinimal) {
        assert.equal(switchIn(card, en.swResidentTools), null)
      } else {
        const switches = [...card.querySelectorAll('button[role=switch]')]
        const resident = switchIn(card, en.swResidentTools)
        assert.ok(resident)
        assert.equal(switches[switches.indexOf(resident) + 1], switchIn(card, en.dynamicTools))
      }
    }
    await click(switchIn(group(view.container, en.featureStandard), en.swResidentTools))
    assert.equal(switchIn(group(view.container, en.featureStandard), en.dynamicTools).getAttribute('aria-checked'), 'true')
    await click(button(view.container, en.save))
    assert.deepEqual(writes[0], [{ op: 'set', path: ['standard', 'residentTools'], value: false }])
  } finally { await view.close() }
})

await test('custom preset cards save exact nested paths through the real host without losing advanced options', async () => {
  let observed
  const fixture = await profileFixture('custom-preset-page', {
    Config: (await import('../lib/settings/merged.js')).Config, apply(_ctx, config) { observed = config },
  }, { presets: { 'acme.chat': { discovery: true, shell: false, residentNames: ['stat'], allowedTools: ['diff'], extraGuidance: 'Retain this guidance.' } } })
  let pending
  const form = { state: ready(fixture.snapshot().value, fixture.snapshot().revision), mutate(ops, revision) {
    return pending = fixture.mutate(ops, revision).then(() => true)
  } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    await expand(view.container, 'acme.chat')
    const card = group(view.container, 'acme.chat')
    await click(switchIn(card, en.dynamicTools))
    await click(button(view.container, en.save)); await act(async () => { await pending })
    assert.equal(observed.presets['acme.chat'].discovery, false)
    assert.deepEqual(observed.presets['acme.chat'].residentNames, ['stat'])
    assert.deepEqual(observed.presets['acme.chat'].allowedTools, ['diff'])
    assert.equal(observed.presets['acme.chat'].extraGuidance, 'Retain this guidance.')
  } finally { await view.close(); await shutdown(fixture.ctx) }
})

await test('custom PTC files stay required and Shell off saves coherent dependent settings', async () => {
  let observed
  const fixture = await profileFixture('custom-dependent-page', {
    Config: (await import('../lib/settings/merged.js')).Config, apply(_ctx, config) { observed = config },
  }, { presets: { code: { profile: 'ptc' }, shell: { profile: 'shell', hidePwsh: true, bashPath: 'C:/selected/bash.exe', allowSystemShellFallback: true } } })
  let pending
  const form = { state: ready(fixture.snapshot().value, fixture.snapshot().revision), mutate(ops, revision) { return pending = fixture.mutate(ops, revision).then(() => true) } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    await expand(view.container, 'code')
    assert.equal(switchIn(group(view.container, 'code'), en.swFiles).disabled, true)
    assert.match(group(view.container, 'code').textContent, /Typed PTC requires/)
    await expand(view.container, 'shell')
    await click(switchIn(group(view.container, 'shell'), en.swBash))
    await click(button(view.container, en.save)); await act(async () => { await pending })
    assert.equal(observed.presets.shell.shell, false)
    assert.equal(observed.presets.shell.hidePwsh, true, 'saved hiding intent is retained while Shell is disabled')
    assert.equal(observed.presets.shell.bashPath, 'C:/selected/bash.exe')
    assert.equal(observed.presets.shell.allowSystemShellFallback, true)
    assert.equal(observed.presets.code.profile, 'ptc')
  } finally { await view.close(); await shutdown(fixture.ctx) }
})

await test('a preset starts collapsed and reveals its switches on demand', async () => {
  const form = { state: ready({}), mutate: async () => true }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const standard = () => group(view.container, en.featureStandard)
    assert.equal(switchIn(standard(), en.swBash), null, 'presets are collapsed by default')
    assert.equal(disclosure(standard(), en.featureStandard).getAttribute('aria-expanded'), 'false')
    await expand(view.container, en.featureStandard)
    assert.equal(switchIn(standard(), en.swBash)?.getAttribute('aria-checked'), 'true')
    assert.equal(standard().querySelectorAll('button[role=switch]').length, 6)
    await expand(view.container, en.featureStandard)
    assert.equal(switchIn(standard(), en.swBash), null, 'a second click collapses it again')
  } finally { await view.close() }
})

await test('disabling a preset greys its switches without closing the card', async () => {
  const form = { state: ready({}), mutate: async () => true }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const standard = () => group(view.container, en.featureStandard)
    await expand(view.container, en.featureStandard)
    assert.equal(switchIn(standard(), en.swBash).disabled, false)
    await click(switchIn(standard(), en.featureStandard))
    assert.ok(switchIn(standard(), en.swBash), 'the body stays open')
    assert.equal(switchIn(standard(), en.swBash).disabled, true, 'its switches grey out')
    assert.equal(switchIn(standard(), en.swBash).getAttribute('aria-checked'), 'true', 'values are kept')
    await click(switchIn(standard(), en.featureStandard))
    assert.equal(switchIn(standard(), en.swBash).disabled, false, 're-enabling restores them')
  } finally { await view.close() }
})

await test('a bundle switch disables its gated mode switches without losing their value', async () => {
  const form = { state: ready({ global: { hideOfficialTools: true }, standard: { hideOfficialTools: true } }), mutate: async () => true }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const standard = () => group(view.container, en.featureStandard)
    await expand(view.container, en.featureStandard)
    assert.equal(switchIn(standard(), en.hideOfficialTools).disabled, false)
    await click(switchIn(group(view.container, en.groupGlobal), en.hideOfficialTools))
    assert.equal(switchIn(standard(), en.hideOfficialTools).disabled, true, 'gated switch is disabled')
    assert.equal(switchIn(standard(), en.hideOfficialTools).getAttribute('aria-checked'), 'true', 'the saved intent is kept')
    assert.equal(switchIn(standard(), en.swBash).disabled, false, 'ungated switches stay editable')
  } finally { await view.close() }
})

await test('a ready document that does not accept writes is not editable', async () => {
  // The Host used to mark a foreign page with `mode`; rc.5 dropped that field, so
  // `writable: false` is the only signal left and has to gate the form on its own.
  const writes = []
  const form = { state: { status: 'ready', writable: false, value: { global: { hideOfficialTools: true } }, base: {}, user: {}, revision: 'v1' }, mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    assert.equal(view.container.querySelector('button[role=switch]'), null, 'a read-only document renders no switches')
    assert.equal(view.container.textContent.includes(en.unavailable), true, 'the read-only notice replaces the form')
    assert.deepEqual(writes, [])
  } finally { await view.close() }
})

await test('dirty drafts retain their revision and refused saves never claim success', async () => {
  const calls = [], form = { state: ready({}), mutate: async (...args) => { calls.push(args); return false } }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    await expand(view.container, en.featureMinimal)
    await click(switchIn(group(view.container, en.featureMinimal), en.swBash))
    form.state = ready({ standard: { hidePwsh: false } }, 'v2')
    await view.render({ form, Switch: TestSwitch })
    await click(button(view.container, en.save))
    assert.deepEqual(calls, [[[{ op: 'set', path: ['minimal', 'bash'], value: false }], 'v1']])
    assert.match(view.container.textContent, /refused/)
    assert.equal(view.container.textContent.includes(en.saved), false)
    await click(button(view.container, en.reset))
    assert.equal(switchIn(group(view.container, en.featureMinimal), en.swBash).getAttribute('aria-checked'), 'true')
    form.mutate = async () => { throw new Error('Profile is read-only') }
    await click(switchIn(group(view.container, en.featureMinimal), en.swBash))
    await click(button(view.container, en.save))
    assert.match(view.container.textContent, /Profile is read-only/)
  } finally { await view.close() }
})

await test('runtime actions require preview plus explicit execution and retain transport failures after refresh', async () => {
  const calls = [], api = defaultApi()
  api.snapshot = async () => ok(missingSnapshot)
  api.plan = async action => { calls.push(['plan', action]); return ok({ id: 'reviewed-id', action, available: true, details: ['Standard host installation.'] }) }
  api.execute = async id => { calls.push(['execute', id]); return { ok: false, error: { message: 'Shell row became unavailable' } } }
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    await click(button(view.container, en.installAction))
    assert.deepEqual(calls, [['plan', 'install-bash']])
    assert.match(view.container.querySelector('[role=region]').textContent, /Standard host installation/)
    await click(button(view.container, en.execute))
    assert.deepEqual(calls, [['plan', 'install-bash'], ['execute', 'reviewed-id']])
    assert.match(view.container.textContent, /Shell row became unavailable/)
    assert.match(view.container.textContent, /Changes may have occurred/)
    assert.equal(view.container.querySelector('[role=region]'), null)
  } finally { await view.close() }
})

await test('cancelled runtime execution preserves unknown effects and unavailable plans cannot execute', async () => {
  const api = defaultApi(); let signal, finish, executions = 0
  api.snapshot = async () => ok(missingSnapshot)
  api.execute = async (_id, inputSignal) => { executions++; signal = inputSignal; return new Promise(resolve => { finish = () => resolve({ ok: false, error: { message: 'Remote call cancelled after launch.' } }); inputSignal.addEventListener('abort', finish, { once: true }) }) }
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    await click(button(view.container, en.installAction)); await click(button(view.container, en.execute))
    assert.equal(executions, 1); assert.equal(signal.aborted, false)
    await click(button(view.container, en.cancel))
    assert.equal(signal.aborted, false, 'a single click must not cancel')
    assert.ok(button(view.container, en.confirmCancel))
    await click(button(view.container, en.cancel))
    assert.equal(button(view.container, en.confirmCancel), undefined)
    await click(button(view.container, en.cancel))
    await click(button(view.container, en.confirmCancel))
    assert.equal(signal.aborted, true); assert.match(view.container.textContent, /Changes may have occurred/)
    api.plan = async action => ok({ id: 'blocked', action, available: false, details: [], reason: 'Unsupported platform' })
    await click(button(view.container, en.installAction))
    assert.equal(button(view.container, en.execute).disabled, true)
    assert.equal(executions, 1)
  } finally { finish?.(); await view.close() }
})

await test('dismissing a plan clears it and unmounting the status card aborts the running action', async () => {
  const api = defaultApi(); let signal, settle, started = false
  api.snapshot = async () => ok(missingSnapshot)
  api.execute = async (_id, inputSignal) => new Promise(resolve => {
    signal = inputSignal
    settle = () => resolve({ ok: true, value: { status: 'completed', effectState: 'applied', message: 'Completed.' } })
    inputSignal.addEventListener('abort', settle, { once: true })
  })
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    await click(button(view.container, en.installAction))
    assert.ok(view.container.querySelector('[role=region]'), 'the reviewed plan is visible')
    await click(button(view.container, en.dismiss))
    assert.equal(view.container.querySelectorAll('[role=region]').length, 0, 'dismiss clears the reviewed plan')
    await click(button(view.container, en.installAction))
    await click(button(view.container, en.execute))
    started = true
    assert.equal(signal.aborted, false)
    assert.ok(button(view.container, en.cancel), 'the running action stays cancellable')
  } finally {
    await view.close()
    if (started) {
      assert.equal(signal.aborted, true, 'unmount aborts the one in-flight action')
      await act(async () => { settle(); await Promise.resolve() })
    }
  }
})

await test('manual refresh gives immediate feedback and never offers cancellation', async () => {
  const api = defaultApi()
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    let resolve
    api.snapshot = () => new Promise(done => { resolve = done })
    await click(button(view.container, en.redetect))
    const pending = button(view.container, en.redetecting)
    assert.equal(pending?.disabled, true)
    assert.equal(pending.getAttribute('aria-busy'), 'true')
    assert.equal(button(view.container, en.cancel), undefined)
    await act(async () => resolve(ok(missingSnapshot)))
    assert.equal(button(view.container, en.redetect).disabled, false)
  } finally { await view.close() }
})

await test('an install shows only measured bytes, then a localized busy receipt, never stale progress', async () => {
  const api = defaultApi(), ids = []
  let finish, late
  api.snapshot = async () => ok(missingSnapshot)
  api.installProgress = async id => { ids.push(id); return ok({ bytes: 128, total: 1024 }) }
  api.execute = () => new Promise(resolve => { finish = resolve })
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t: key => zh[key], api })
  try {
    await click(button(view.container, zh.installAction)); await click(button(view.container, zh.execute))
    assert.deepEqual(ids, ['plan-id'])
    const bar = view.container.querySelector('progress')
    assert.equal(bar.value, 128); assert.equal(bar.max, 1024)
    await click(button(view.container, zh.cancel))
    await act(async () => finish(ok({ status: 'busy', effectState: 'none', message: 'Another runtime action is running. Wait for it to settle before planning again.' })))
    assert.equal(view.container.querySelector('progress'), null)
    assert.ok(view.container.textContent.includes(zh.resultBusy))
    assert.doesNotMatch(view.container.textContent, /Another runtime action/)
    api.installProgress = () => new Promise(resolve => { late = resolve })
    await click(button(view.container, zh.installAction)); await click(button(view.container, zh.execute))
    assert.equal(button(view.container, zh.confirmCancel), undefined)
    assert.equal(view.container.querySelector('progress')?.hasAttribute('value'), false)
    await act(async () => finish(ok({ status: 'failed', effectState: 'unknown', message: 'spawn EACCES' })))
    await act(async () => late(ok({ bytes: 999, total: 1024 })))
    assert.equal(view.container.querySelector('progress'), null)
    assert.match(view.container.textContent, /spawn EACCES/)
    assert.ok(view.container.textContent.includes(zh.unknownEffect))
  } finally { await view.close() }
})

await test('manual recovery opens only the planned host home and reports a missing or denied launcher', async () => {
  const api = defaultApi(), calls = [], original = globalThis.fetch
  api.snapshot = async () => ok(missingSnapshot)
  api.plan = async action => ok({ action, available: true, id: 'id', installHome: 'C:/DSH Home', details: ['Install into C:/other'] })
  globalThis.fetch = async (url, init) => { calls.push([url, init.method, JSON.parse(init.body)]); return { ok: false, status: 403 } }
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    await click(button(view.container, en.installAction))
    assert.equal(calls.length, 0)
    assert.match(view.container.textContent, /DSH_OPS_NIUBASH_ARCHIVE/)
    await click(button(view.container, en.openHome))
    assert.deepEqual(calls, [['open-in-app/open', 'POST', { app: 'explorer', path: 'C:/DSH Home' }]])
    assert.ok(view.container.textContent.includes(en.openHomeFailed))
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) })
    await click(button(view.container, en.openHome))
    assert.equal(view.container.textContent.includes(en.openHomeFailed), false)
    assert.match(view.container.textContent, /C:\/DSH Home/)
  } finally { globalThis.fetch = original; await view.close() }
})

async function mountManualInstall(fetchImpl) {
  const api = defaultApi(), original = globalThis.fetch
  api.snapshot = async () => ok(missingSnapshot)
  api.plan = async action => ok({ action, available: true, id: 'id', installHome: 'C:/DSH Home', details: ['Install into C:/other'] })
  globalThis.fetch = fetchImpl
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try { await click(button(view.container, en.installAction)) } catch (error) {
    globalThis.fetch = original; await view.close(); throw error
  }
  return { ...view, restore: async () => { globalThis.fetch = original; await view.close() } }
}

await test('manual recovery cancels non-OK response bodies on every click and resets busy state', async () => {
  const statuses = [404, 500, 503], seen = []
  const view = await mountManualInstall(async (url, init) => {
    const status = statuses[seen.length]
    let cancels = 0
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(`HTTP ${status} body`)) },
      cancel() { cancels++ },
    })
    const response = new Response(body, { status })
    seen.push({ url, method: init.method, body: JSON.parse(init.body), response, cancels: () => cancels })
    return response
  })
  try {
    const open = () => button(view.container, en.openHome)
    for (let index = 0; index < statuses.length; index++) {
      assert.equal(open().disabled, false)
      await click(open())
      const last = seen[index]
      assert.equal(seen.length, index + 1)
      assert.deepEqual([last.url, last.method, last.body.path], ['open-in-app/open', 'POST', 'C:/DSH Home'])
      assert.equal(last.response.status, statuses[index])
      assert.equal(last.cancels(), 1)
      assert.equal(last.response.bodyUsed, true)
      assert.equal(view.container.textContent.includes(en.openHomeFailed), true)
      assert.equal(open().disabled, false)
    }
  } finally { await view.restore() }
})

await test('manual recovery discards non-OK bodies without reading json and ignores cancel or text errors', async () => {
  let jsonCalls = 0, textCalls = 0
  const bareJson = () => { jsonCalls++; return Promise.resolve({ ok: true }) }
  const responses = [
    { ok: false, status: 403, json: bareJson },
    { ok: false, status: 502, text: async () => { textCalls++; return 'bad gateway' }, json: bareJson },
    new Response(new ReadableStream({ cancel() { return Promise.reject(new Error('stream cancel failed')) } }), { status: 500 }),
    { ok: false, status: 500, body: { cancel: async () => { throw new Error('mock cancel failed') } }, json: bareJson },
  ]
  let index = 0
  const view = await mountManualInstall(async () => responses[index++])
  try {
    const open = () => button(view.container, en.openHome)
    for (let step = 0; step < responses.length; step++) {
      await click(open())
      assert.equal(view.container.textContent.includes(en.openHomeFailed), true)
      assert.equal(open().disabled, false)
    }
    assert.equal(index, responses.length)
    assert.equal(jsonCalls, 0)
    assert.equal(textCalls, 1)
  } finally { await view.restore() }
})

await test('manual recovery reads JSON on HTTP 200 and tracks busy state while the request is pending', async () => {
  const payloads = [{ ok: true }, { ok: false }]
  let index = 0, release
  const view = await mountManualInstall(async () => {
    const payload = payloads[index++]
    if (index === 1) {
      const gate = new Promise(resolve => { release = () => resolve(new Response(JSON.stringify(payload), { status: 200 })) })
      return gate
    }
    return new Response(JSON.stringify(payload), { status: 200 })
  })
  try {
    const open = () => button(view.container, en.openHome)
    await act(async () => { open().click(); await Promise.resolve() })
    assert.equal(open().disabled, true)
    assert.equal(view.container.textContent.includes(en.openHomeFailed), false)
    await act(async () => release())
    assert.equal(open().disabled, false)
    assert.equal(view.container.textContent.includes(en.openHomeFailed), false)
    await click(open())
    assert.equal(open().disabled, false)
    assert.equal(view.container.textContent.includes(en.openHomeFailed), true)
  } finally { await view.restore() }
})

await test('progress polls again and a denied channel does not leave a stale byte count', async () => {
  const api = defaultApi(), timers = [], original = globalThis.setTimeout
  let polls = 0, finish
  api.snapshot = async () => ok(missingSnapshot)
  api.execute = () => new Promise(resolve => { finish = resolve })
  api.installProgress = async () => ++polls === 1 ? ok({ bytes: 20, total: 100 }) : { ok: false, error: { message: 'denied' } }
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    await click(button(view.container, en.installAction))
    globalThis.setTimeout = (fn, ms, ...args) => ms === 500 ? timers.push(fn) : original(fn, ms, ...args)
    await click(button(view.container, en.execute))
    assert.equal(view.container.querySelector('progress').value, 20)
    await act(async () => timers.shift()())
    assert.equal(polls, 2)
    assert.equal(view.container.querySelector('progress').hasAttribute('value'), false)
    assert.ok(view.container.textContent.includes(en.archiveUnavailable))
    await act(async () => finish(ok({ status: 'cancelled', effectState: 'unknown', message: 'Cancelled.' })))
    assert.ok(view.container.textContent.includes(en.resultCancelled))
  } finally { globalThis.setTimeout = original; await view.close() }
})

await test('runtime receipts distinguish stale, unavailable, unchanged, completed and failed actions in both locales', async () => {
  for (const locale of [en, zh]) {
    const api = defaultApi()
    api.snapshot = async () => ok(missingSnapshot)
    const view = await mount(DiagnosticsSection, { subject: bundleSubject, t: key => locale[key], api })
    try {
      for (const [status, key, message = 'Host detail'] of [
        ['stale', 'resultStale'], ['unavailable', 'resultUnavailable'], ['no-update', 'resultNone'],
        ['completed', 'resultInstalled', 'Managed Bash installation completed.'],
        ['completed', 'resultRemoved', 'Removed the reviewed managed Bash directories.'],
        ['failed', 'resultInstallFailed', 'Installer failed. Inspect managed Bash status; diagnostic details remain on the host.'],
      ]) {
        api.execute = async () => ok({ status, effectState: 'none', message })
        await click(button(view.container, locale.installAction)); await click(button(view.container, locale.execute))
        assert.equal(view.container.querySelector('.ops-result p').textContent, locale[key])
      }
    } finally { await view.close() }
  }
})

await test('the managed-copy row stays hidden while the packaged payload runs', async () => {
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api: defaultApi() })
  try {
    // Nothing is installed under DSH_HOME, and nothing needs to be: no missing row.
    assert.equal(view.container.textContent.includes(en.statusManaged), false)
    assert.equal(button(view.container, en.installAction), undefined)
    assert.match(view.container.textContent, new RegExp(en.summaryNiubashBundled.slice(0, 24)))
  } finally { await view.close() }
})

await test('an existing managed copy gets its own optional row and can be removed', async () => {
  const api = defaultApi()
  // Intentionally an older managed copy: the optional row must not depend on the current pin version.
  api.snapshot = async () => ok({ ...snapshot,
    managed: [{ version: '1.5.0', directory: 'C:/home/dsh-ops/shells/niubash', owned: true, backend: 'niubash' }] })
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    assert.equal(view.container.textContent.includes(en.statusManaged), true)
    assert.equal(button(view.container, en.removeAction).disabled, false)
    assert.equal(button(view.container, en.installAction), undefined)
  } finally { await view.close() }
})

await test('an older failed runtime refresh cannot replace a newer successful status', async () => {
  const pending = [], api = defaultApi()
  api.snapshot = () => new Promise((resolve, reject) => pending.push({ resolve, reject }))
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api })
  try {
    assert.equal(button(view.container, en.redetecting).disabled, true)
    await view.render({ api: { ...api } })
    await act(async () => pending[1].resolve(ok(missingSnapshot)))
    await act(async () => pending[0].reject(new Error('obsolete network failure')))
    assert.equal(view.container.textContent.includes('obsolete network failure'), false)
    assert.equal(button(view.container, en.installAction).disabled, false)
  } finally { await view.close() }
})

await test('unavailable settings expose recovery instructions without an editable form', async () => {
  const view = await mount(RowForm, { form: { state: { status: 'unavailable', value: {} } }, Switch: TestSwitch })
  try { assert.equal(view.container.querySelector('form'), null); assert.match(view.container.textContent, /built-in switch/); assert.equal(view.container.querySelector('[role=switch]'), null) }
  finally { await view.close() }
})

await test('the status section renders only for a live row or a live bundle', async () => {
  const api = defaultApi()
  const cases = [
    [{ kind: 'item', id: 'official' }, false],
    [{ kind: 'row', pkg: bundleSubject.pkg, row: { rowId: 'dsh-ops-panel', moduleName: 'dsh-ops/panel', enabled: true } }, false],
    [{ kind: 'bundle', pkg: { ...bundleSubject.pkg, enabled: false } }, false],
    [{ kind: 'row', pkg: bundleSubject.pkg, row: { rowId: 'dsh-ops', moduleName: 'dsh-ops', enabled: false } }, false],
    [bundleSubject, true],
    [{ kind: 'row', pkg: bundleSubject.pkg, row: { rowId: 'dsh-ops', moduleName: 'dsh-ops', enabled: true } }, true],
  ]
  for (const [subject, rendered] of cases) {
    const view = await mount(DiagnosticsSection, { subject, t, api })
    try {
      assert.equal(view.container.textContent.includes(en.runtime), rendered, JSON.stringify(subject.kind))
      if (rendered) assert.match(view.container.textContent, /win32/)
      else assert.equal(view.container.textContent, '')
    } finally { await view.close() }
  }
})
await test('the companion install previews the resolved version before running', async () => {
  const calls = []
  const api = defaultApi()
  const plugins = {
    listPlugins: async () => [],
    inspect: async spec => { calls.push(['inspect', spec]); return { status: 'accepted', version: '2.3.2' } },
    installBundle: async spec => { calls.push(['install', spec]); return { status: 'completed' } },
  }
  const view = await mount(DiagnosticsSection, { subject: bundleSubject, t, api, plugins })
  try {
    await click(view.container.querySelector(`[aria-label="${en.installPwsh7}"]`))
    assert.deepEqual(calls, [['inspect', 'dsh-win-pwsh7']])
    assert.match(view.container.textContent, /2\.3\.2/)
    await click(button(view.container, en.execute))
    assert.deepEqual(calls, [['inspect', 'dsh-win-pwsh7'], ['install', 'dsh-win-pwsh7']])
    assert.match(view.container.textContent, new RegExp(en.pwsh7Installed.slice(0, 12)))
  } finally { await view.close() }
})

await test('the companion linkage locks the host-shell switches to off', async () => {
  const form = { state: ready({ other: { pwsh7Link: true } }), mutate: async () => true }
  const view = await mount(RowForm, { form, Switch: TestSwitch })
  try {
    const locked = switchIn(group(view.container, en.groupGlobal), en.swHidePwsh)
    assert.equal(locked.disabled, true)
    assert.equal(locked.getAttribute('aria-checked'), 'false')
    assert.equal(switchIn(group(view.container, en.groupGlobal), en.swBash).disabled, false, 'other switches stay editable')
  } finally { await view.close() }
})

await test('an explicit off is named when the companion is already installed', async () => {
  const form = { state: ready({ other: { pwsh7Link: false } }), mutate: async () => true }
  const view = await mount(RowForm, { form, Switch: TestSwitch, pwsh7Installed: true })
  try { assert.match(view.container.textContent, /已手动关闭|Manually turned off/) }
  finally { await view.close() }
})

await test('saving another card never persists a detected link', async () => {
  const writes = []
  const form = { state: ready({}), mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch, pwsh7Installed: true })
  try {
    const other = group(view.container, en.groupOther)
    assert.equal(switchIn(other, en.featurePwsh7Link).getAttribute('aria-checked'), 'true', 'detection shows the link on')
    await click(switchIn(other, en.featurePanel))
    await click(button(view.container, en.save))
    assert.deepEqual(writes[0], [{ op: 'set', path: ['panel', 'enabled'], value: true }])
  } finally { await view.close() }
})

await test('a link the operator turns off is always saved', async () => {
  const writes = []
  const form = { state: ready({}), mutate: async ops => { writes.push(ops); return true } }
  const view = await mount(RowForm, { form, Switch: TestSwitch, pwsh7Installed: true })
  try {
    await click(switchIn(group(view.container, en.groupOther), en.featurePwsh7Link))
    await click(button(view.container, en.save))
    assert.deepEqual(writes[0], [{ op: 'set', path: ['other', 'pwsh7Link'], value: false }])
  } finally { await view.close() }
})

dom.window.close()
report('settings-ui')
