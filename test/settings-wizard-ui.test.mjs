/** Maintenance is a draft, with no provider call or implicit write. */
import { JSDOM } from 'jsdom'
import { assert, test, report } from './lib/harness.mjs'
import { en, zh } from '../lib/ui/settings/locales.js'
import { WizardCard } from '../lib/ui/settings/wizard.js'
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


await test('maintenance spends nothing until Send and only retries failed names', async () => {
  for (const locale of [en, zh]) {
    const calls = []
    const card = await mount(async () => ok({ ...target, pending: ['a', 'b'], revision: 'a'.repeat(64) }), assert.fail, locale, {
      wizardModels: async () => ok({ models: [{ key: 'k', label: 'Test', provider: 'p', model: 'm' }] }),
      maintain: async request => { calls.push(request); return ok({ success: ['a'], failed: ['b'], unverified: [], saved: true }) },
    })
    await card.click()
    assert.equal(card.container.querySelector('textarea').value, locale.organizeDraft)
    assert.equal(calls.length, 0)
    const send = () => act(async () => card.container.querySelector('.ops-primary').click())
    await send()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].draft, locale.organizeDraft)
    assert.ok(card.container.textContent.includes(locale.organizeQuestion))
    await send()
    assert.deepEqual(calls[1].retry, ['b'])
    await card.close()
  }
})

await test('capacity summary tracks remaining work without offering a full catalog another send', async () => {
  for (const locale of [en, zh]) {
    let sent = 0
    const card = await mount(async () => ok({ ...target, revision: 'a'.repeat(64),
      pending: sent ? ['b', 'c'] : ['a', 'b', 'c'], batchSize: 1 - sent,
      capacity: { used: 255 + sent, limit: 256, available: 1 - sent, overflow: 2 },
    }), assert.fail, locale, {
      wizardModels: async () => ok({ models: [{ key: 'k', label: 'Test', provider: 'p', model: 'm' }] }),
      maintain: async () => { sent++; return ok({ success: ['a'], failed: [], unverified: [], saved: true, remaining: 2 }) },
    })
    await card.click()
    const summary = () => card.container.textContent
    assert.ok(summary().includes('255/256'))
    assert.ok(summary().includes(locale.catalogAvailable + ' 1'))
    assert.ok(summary().includes(locale.catalogOverflow + ' 2'))
    await act(async () => card.container.querySelector('.ops-primary').click())
    assert.ok(summary().includes('256/256'))
    assert.ok(summary().includes(locale.organizeRemaining + ' 2'))
    assert.ok(summary().includes(locale.catalogFreeSpace))
    assert.equal(card.container.querySelector('.ops-primary:not(:disabled)'), null)
    assert.equal(sent, 1)
    await card.close()
  }
})

await test('a full catalog with no updates does not query models or allow sending', async () => {
  let queries = 0
  const card = await mount(async () => ok({ ...target, revision: 'a'.repeat(64), pending: ['a'], batchSize: 0,
    capacity: { used: 256, limit: 256, available: 0, overflow: 1 },
  }), assert.fail, en, {
    wizardModels: async () => { queries++; return ok({ models: [] }) }, maintain: assert.fail,
  })
  await card.click()
  assert.ok(card.container.textContent.includes(en.catalogFreeSpace))
  assert.equal(card.container.querySelector('.ops-primary:not(:disabled)'), null)
  assert.equal(queries, 0)
  await card.close()
})

await test('saved tools and last binding counts survive close and an empty check is neutral', async () => {
  for (const locale of [en, zh]) {
    let saved = false, lists = 0
    const inventory = () => ok({ ...target, pending: saved ? [] : ['probe'], batchSize: saved ? 0 : 1, revision: 'a'.repeat(64),
      collected: saved ? ['probe'] : [], notListed: saved ? ['probe'] : [], ...(saved ? { lastCheck: { success: 0, failed: 0, unverified: 1 } } : {}) })
    const card = await mount(async () => inventory(), undefined, locale, {
      wizardModels: async () => { lists++; return ok({ models: [{ key: 'k', label: 'Test', provider: 'p', model: 'm' }] }) },
      maintain: async () => { saved = true; return ok({ success: [], failed: [], unverified: ['probe'], saved }) },
    })
    try {
      assert.ok(card.container.textContent.includes(locale.catalogCollected + ' 0'))
      assert.equal(lists, 0)
      await card.click()
      await act(async () => card.container.querySelector('.ops-primary').click())
      await act(async () => card.container.querySelector('footer button').click())
      assert.ok(card.container.textContent.includes(locale.catalogCollected + ' 1'))
      assert.match(card.container.querySelector('details').textContent, /probe/)
      assert.ok(card.container.querySelector('details').textContent.includes(locale.catalogNotListed))
      assert.ok(card.container.textContent.includes(locale.organizePending + ' 1'))
      await card.click()
      assert.equal(card.container.querySelector('.ops-field-error'), null)
      assert.ok(card.container.textContent.includes(locale.organizePrune))
      assert.equal(card.container.querySelector('textarea'), null)
      assert.equal(lists, 1)
    } finally { await card.close() }
  }
})

await test('stale-only inventory offers explicit pruning without loading models', async () => {
  for (const locale of [en, zh]) {
    let pruned = false, lists = 0
    const requests = []
    const inventory = () => ok({ ...target, pending: [], batchSize: 0, revision: 'a'.repeat(64),
      collected: pruned ? [] : ['gone_tool'], notListed: pruned ? [] : ['gone_tool'] })
    const card = await mount(async () => inventory(), undefined, locale, {
      wizardModels: async () => { lists++; return ok({ models: [] }) },
      maintain: async request => {
        requests.push(request); pruned = true
        return ok({ success: [], failed: [], unverified: [], removed: ['gone_tool'], remaining: 0, saved: true })
      },
    })
    try {
      await card.click()
      assert.equal(lists, 0)
      assert.equal(card.container.querySelector('textarea'), null)
      const button = [...card.container.querySelectorAll('button')]
        .find(candidate => candidate.textContent === locale.organizePrune)
      assert.ok(button)
      await act(async () => button.click())
      assert.deepEqual(requests, [{ revision: 'a'.repeat(64), prune: true }])
      assert.ok(card.container.textContent.includes(locale.organizeRemoved))
      assert.equal(card.container.querySelector('textarea'), null)
    } finally { await card.close() }
  }
})

await test('mixed inventory keeps cleanup beside the model batch controls', async () => {
  let lists = 0
  const card = await mount(async () => ok({ ...target, revision: 'a'.repeat(64), batchSize: 1,
    pending: ['fresh_tool: fresh tool'], collected: ['webctl_tools', 'gone_tool'], notListed: ['gone_tool'],
  }), undefined, en, {
    wizardModels: async () => { lists++; return ok({ models: [{ key: 'k', label: 'Test', provider: 'p', model: 'm' }] }) },
    maintain: assert.fail,
  })
  try {
    await card.click()
    assert.equal(lists, 1)
    assert.ok(card.container.querySelector('textarea'))
    assert.ok([...card.container.querySelectorAll('button')].some(node => node.textContent === en.organizePrune))
  } finally { await card.close() }
})

await test('pruning a stale-only inventory enables a later batch', async () => {
  let pruned = false, lists = 0
  const inventory = () => ok({ ...target, revision: 'a'.repeat(64), batchSize: pruned ? 1 : 0,
    pending: pruned ? ['fresh_tool: fresh tool'] : [], collected: pruned ? ['webctl_tools'] : ['gone_tool'],
    notListed: pruned ? [] : ['gone_tool'] })
  const card = await mount(async () => inventory(), undefined, en, {
    wizardModels: async () => { lists++; return ok({ models: [{ key: 'k', label: 'Test', provider: 'p', model: 'm' }] }) },
    maintain: async () => { pruned = true; return ok({ success: [], failed: [], unverified: [], removed: ['gone_tool'], remaining: 1, saved: true }) },
  })
  try {
    await card.click()
    assert.equal(lists, 0)
    const prune = [...card.container.querySelectorAll('button')].find(node => node.textContent === en.organizePrune)
    await act(async () => prune.click())
    assert.equal(lists, 1)
    assert.ok(card.container.querySelector('textarea'))
    assert.equal(card.container.querySelectorAll('select option').length, 1)
    assert.ok([...card.container.querySelectorAll('button')].some(node => node.textContent === en.organizeNext))
  } finally { await card.close() }
})

await test('an inventory with nothing to add or remove stays neutral', async () => {
  const card = await mount(async () => ok({ ...target, revision: 'a'.repeat(64), pending: [], batchSize: 0,
    collected: [], notListed: [] }), undefined, en, { wizardModels: assert.fail, maintain: assert.fail })
  try {
    await card.click()
    assert.ok(card.container.textContent.includes(en.organizeEmpty))
    assert.equal(card.container.querySelector('textarea'), null)
  } finally { await card.close() }
})

await test('invalid settings and missing inventory report an error without opening another preset', async () => {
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
  })
  await card.click()
  assert.deepEqual(calls, [])
  const legacy = [...card.container.querySelectorAll('button')].find(button => button.textContent === en.legacyWizardTitle)
  await act(async () => legacy.click())
  assert.deepEqual(calls, ['list'])
  assert.ok(card.container.querySelector('select'))
  await card.close()
})
await test('only a blank active OPS PTC session prompts, skip applies to this session only', async () => {
  const { CatalogReminder } = await import('../lib/ui/settings/catalog-reminder.js')
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  const dialog = window.HTMLDialogElement.prototype
  dialog.showModal = function () { this.open = true }
  dialog.close = function () { this.open = false }
  const container = document.createElement('div')
  const root = createRoot(container)
  let reads = 0, tool = 'first'
  const api = { wizardTarget: async () => { reads++; return ok({ ...target, revision: 'a'.repeat(64), pending: [tool], sources: [{ source: "Office", count: 1, inferred: false }] }) } }
  const render = async (id, preset, blank = true, mainView = 1) => {
    const row = { blank, retainedBy: { mainView }, projectionValues: { agentPreset: preset } }
    const list = { subscribe: () => () => {}, getSnapshot: () => ({ byId: { [id]: row } }) }
    await act(async () => root.render(h(CatalogReminder, { sessionId: id, list, api, t: k => en[k] })))
    return container.querySelector('dialog[open]')
  }
  assert.equal(await render('a', 'ptc'), null)
  assert.equal(await render('b', 'ops-ptc', false), null)
  assert.equal(await render('c', 'ops-ptc', true, 0), null)
  assert.equal(reads, 0)
  const shown = await render('d', 'ops-ptc')
  await act(async () => shown.querySelector('button').click())
  assert.equal(await render('d', 'ops-ptc'), null)
  assert.equal(reads, 1)
  const next = await render('e', 'ops-ptc')
  assert.match(next.textContent, /Office × 1/)
  await act(async () => next.dispatchEvent(new Event('cancel')))
  assert.equal(await render('e', 'ops-ptc'), null)
  assert.equal(reads, 2)
  tool = 'new'
  assert.ok(await render('f', 'ops-ptc'))
  await act(async () => root.unmount())
})
await test('reused blank rechecks once on re-retain, even when the tab is hidden', async () => {
  const { CatalogReminder } = await import('../lib/ui/settings/catalog-reminder.js')
  const container = document.createElement('div'), root = createRoot(container)
  const listeners = new Set()
  const row = { blank: true, retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'ops-ptc' } }
  const list = { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }, getSnapshot: () => ({ byId: { blank: row } }) }
  const notify = count => { row.retainedBy.mainView = count; for (const fn of [...listeners]) fn() }
  let reads = 0
  const api = { wizardTarget: async () => { reads++; return ok({ ...target, revision: 'a'.repeat(64), pending: ['tool'] }) } }
  const show = () => container.querySelector('dialog[open]')
  await act(async () => root.render(h(CatalogReminder, { sessionId: 'blank', list, api, t: k => en[k] })))
  await act(async () => show().querySelector('button').click())
  await act(async () => notify(1))
  assert.equal(show(), null)
  Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  await act(async () => { notify(2); notify(1) })
  assert.equal(reads, 2)
  assert.equal(show(), null)
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  assert.ok(show())
  await act(async () => root.unmount())
  assert.equal(listeners.size, 0)
})
await test('the whitelist editor is lazy, saves only host targets and spends no model quota', async () => {
  for (const locale of [en, zh]) {
    let reads = 0, wrote = []
    const initial = { file: 'extra/tools.json', configured: true, active: true, revision: 'b'.repeat(64),
      entries: [{ id: 'web', name: 'Web tools', target: 'webctl_tools' }, { id: 'office', name: 'Office tools', target: 'office_tools' }],
      pinned: ['office_tools', 'gone_tool'], orphan: ['gone_tool'] }
    let view = initial
    const card = await mount(async () => ok({ ...target, revision: 'a'.repeat(64) }), assert.fail, locale, {
      wizardModels: assert.fail, maintain: assert.fail,
      wizardPins: async () => { reads++; return ok(view) },
      wizardSetPins: async request => {
        wrote.push(request)
        const pinned = [...request.pinned].sort(), known = new Set(view.entries.map(entry => entry.target))
        view = { ...view, pinned, orphan: pinned.filter(name => !known.has(name)), revision: 'c'.repeat(64) }
        return ok(view)
      },
    })
    try {
      assert.equal(reads, 0, 'mounting the card must not load the pin list')
      const button = label => [...card.container.querySelectorAll('button')].find(node => node.textContent === label)
      await act(async () => button(locale.pinOpen).click())
      assert.equal(reads, 1)
      let boxes = [...card.container.querySelectorAll('input[type=checkbox]')]
      assert.equal(boxes.length, 3)
      assert.deepEqual(boxes.map(box => box.checked), [false, true, true])
      assert.ok(card.container.textContent.includes(locale.pinOrphan))
      await act(async () => { boxes[0].click(); boxes[2].click() })
      assert.ok(card.container.textContent.includes(locale.pinCount.split('{count}')[0]))
      assert.deepEqual([...card.container.querySelectorAll('input[type=checkbox]')].map(box => box.checked), [true, true, false])
      await act(async () => button(locale.pinSave).click())
      assert.equal(wrote.length, 1)
      assert.equal(wrote[0].revision, initial.revision)
      assert.deepEqual([...wrote[0].pinned].sort(), ['office_tools', 'webctl_tools'])
      assert.equal(button(locale.pinOpen), undefined, 'the open toggle is labelled Close whitelist')
      assert.ok(button(locale.pinClose))
      assert.ok(card.container.textContent.includes(locale.pinSaved.split('{count}')[0]))
      assert.equal(card.container.querySelectorAll('input[type=checkbox]').length, 2, 'the removed orphan pin disappears')
      await act(async () => button(locale.pinClose).click())
      assert.equal(card.container.querySelector('input[type=checkbox]'), null)
    } finally { await card.close() }
  }
})

await test('wizard card and batch summary report existing catalog groups', async () => {
  for (const locale of [en, zh]) {
    const inventory = { ...target, revision: 'a'.repeat(64), groups: 2, collected: ['read_docs'], pending: ['new_tool'], batchSize: 1,
      capacity: { used: 3, limit: 256, available: 253, overflow: 0 } }
    const card = await mount(async () => ok(inventory), assert.fail, locale, {
      wizardModels: async () => ok({ models: [{ key: 'k', label: 'Test', provider: 'p', model: 'm' }] }),
      maintain: assert.fail,
    })
    try {
      assert.ok(card.container.textContent.includes(locale.catalogGroups + ' 2'), card.container.textContent)
      await card.click()
      assert.ok(card.container.textContent.includes(locale.catalogGroups + ' 2'), card.container.textContent)
      assert.ok(card.container.textContent.includes('3/256'), card.container.textContent)
    } finally { await card.close() }
  }
})

await test('whitelist without an index is read-only and reports a load error', async () => {
  const card = await mount(async () => ok({ ...target, revision: 'a'.repeat(64) }), assert.fail, en, {
    wizardPins: async () => ok({ file: 'extra/tools.json', configured: false, active: false, revision: 'b'.repeat(64),
      entries: [{ id: 'web', name: 'Web tools', target: 'webctl_tools' }], pinned: [], orphan: [] }),
    wizardSetPins: assert.fail,
  })
  try {
    const button = label => [...card.container.querySelectorAll('button')].find(node => node.textContent === label)
    await act(async () => button(en.pinOpen).click())
    assert.ok(card.container.querySelector('input[type=checkbox]').disabled)
    assert.ok(button(en.pinSave).disabled)
    assert.ok(card.container.textContent.includes(en.pinNoIndex))
  } finally { await card.close() }
  const failed = await mount(async () => ok({ ...target, revision: 'a'.repeat(64) }), assert.fail, en, {
    wizardPins: async () => ({ ok: false, error: { message: 'catalog unreadable' } }),
  })
  try {
    const button = [...failed.container.querySelectorAll('button')].find(node => node.textContent === en.pinOpen)
    await act(async () => button.click())
    assert.equal(failed.container.querySelector('[role=alert]').textContent, 'catalog unreadable')
  } finally { await failed.close() }
})
report('settings-wizard-ui')
