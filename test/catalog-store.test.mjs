/** Catalog store: atomic commits, version snapshots/history, failure records and version restore. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { CatalogStore } from '../lib/settings/catalog-store.js'
import { resolveCatalogTarget } from '../lib/settings/wizard-file.js'

const doc = (text = 'A') => JSON.stringify({ version: 3, tools: [{ id: 'a', name: 'A', description: text, kind: 'host', target: 'tool_a' }], groups: [] }, null, 2) + '\n'
const setup = (home, file = path.join(home, 'catalog.json'), now = () => Date.parse('2026-12-23T08:00:00Z')) => {
  const events = []
  const store = new CatalogStore({ home, emit: target => events.push(target), now })
  return { store, events, file }
}
const stateOf = home => JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'catalog-state.json'), 'utf8'))
const onlyEntry = home => Object.values(stateOf(home).catalogs)[0]

await test('commit writes atomically, creates a version snapshot and reports stale bases', () => withTempDir('catalog-store-cas', async home => {
  const { store, events, file } = setup(home)
  const a = doc('A'), b = doc('B')
  const first = await store.commit(file, undefined, a, 'rebuild')
  assert.equal(first.status, 'written', JSON.stringify(first))
  assert.equal(fs.readFileSync(file, 'utf8'), a)
  assert.ok(first.version?.id)
  assert.ok(first.version?.snapshot)
  assert.equal(fs.readFileSync(path.join(home, first.version.snapshot), 'utf8'), a)
  assert.equal(events.length, 1)
  const stale = await store.commit(file, undefined, b, 'extend')
  assert.equal(stale.status, 'stale')
  assert.equal(fs.readFileSync(file, 'utf8'), a)
  const [x, y] = await Promise.all([store.commit(file, a, b, 'refresh'), store.commit(file, a, doc('C'), 'refresh')])
  assert.deepEqual([x.status, y.status].sort(), ['stale', 'written'])
  assert.equal(events.length, 2)
}))

await test('only the newest five successful versions are kept and older snapshots are removed', () => withTempDir('catalog-store-versions', async home => {
  const { store, file } = setup(home)
  let previous
  for (let index = 0; index < 7; index++) {
    const next = doc('V' + index)
    const result = await store.commit(file, previous, next, index === 0 ? 'rebuild' : 'refresh', undefined, { added: index, changed: index + 1 })
    assert.equal(result.status, 'written', JSON.stringify(result))
    if (index === 0) assert.equal(result.version?.added, 0)
    previous = next
  }
  const entry = onlyEntry(home)
  assert.equal(entry.versions.length, 5)
  assert.deepEqual(entry.versions.map(version => version.at), entry.versions.map(() => entry.versions[0].at))
  assert.equal(entry.versions.every(version => version.added !== undefined && version.changed !== undefined), true)
  const saved = entry.versions.map(version => path.join(home, version.snapshot))
  const files = fs.readdirSync(path.join(home, 'dsh-ops', 'catalog-versions')).filter(name => name.endsWith('.json'))
  assert.equal(files.length, 5)
  assert.equal(saved.every(filePath => fs.existsSync(filePath)), true)
  const view = store.historyView(file)
  assert.equal(view.records.filter(record => record.type === 'version').length, 5)
  assert.equal(view.records.find(record => record.type === 'version' && record.current)?.id, entry.currentVersionId)
  const latest = view.lastSuccess
  assert.equal(latest?.added, 6)
  assert.equal(latest?.changed, 7)
}))

await test('restoreVersion switches to the selected historical snapshot and records the switch without adding a version', () => withTempDir('catalog-store-restore', async home => {
  const { store, events, file } = setup(home)
  const a = doc('A'), b = doc('B'), c = doc('C')
  const first = await store.commit(file, undefined, a, 'rebuild')
  const second = await store.commit(file, a, b, 'rebuild')
  const third = await store.commit(file, b, c, 'refresh')
  assert.equal(third.status, 'written')
  const targetId = first.version.id
  const restored = await store.restoreVersion(file, targetId)
  assert.equal(restored.status, 'written', JSON.stringify(restored))
  assert.equal(fs.readFileSync(file, 'utf8'), a)
  const entry = onlyEntry(home)
  assert.equal(entry.currentVersionId, targetId)
  assert.equal(entry.versions.length, 3)
  assert.equal(entry.switches.length, 1)
  assert.equal(entry.switches[0].toVersionId, targetId)
  assert.equal(entry.switches[0].fromVersionId, third.version.id)
  assert.ok(events.length >= 4)
  const view = store.historyView(file)
  assert.equal(view.lastSuccess?.at, first.version.at)
  const versions = view.records.filter(record => record.type === 'version')
  assert.equal(versions.find(version => version.id === targetId)?.current, true)
  assert.equal(versions.find(version => version.id === second.version.id)?.restorable, true)
  assert.equal(versions.find(version => version.id === targetId)?.restorable, false)
  const switchRecord = view.records.find(record => record.type === 'switch')
  assert.equal(switchRecord?.toVersionId, targetId)
  assert.equal((await store.restoreVersion(file, targetId)).status, 'failed')
  for (let index = 0; index < 5; index++) {
    const next = index % 2 === 0 ? third.version.id : first.version.id
    assert.equal((await store.restoreVersion(file, next)).status, 'written')
  }
  assert.equal(onlyEntry(home).switches.length, 5)
}))

await test('restoreVersion refuses damaged snapshots and externally edited catalogs without writing', () => withTempDir('catalog-store-restore-refusals', async home => {
  const { store, file } = setup(home)
  const a = doc('A'), b = doc('B'), c = doc('C')
  const first = await store.commit(file, undefined, a, 'rebuild')
  const second = await store.commit(file, a, b, 'rebuild')
  await store.commit(file, b, c, 'rebuild')
  const before = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, doc('EXTERNAL'))
  assert.equal((await store.restoreVersion(file, first.version.id)).status, 'failed')
  assert.equal(fs.readFileSync(file, 'utf8'), doc('EXTERNAL'))
  fs.writeFileSync(file, before)
  fs.rmSync(path.join(home, first.version.snapshot))
  assert.equal((await store.restoreVersion(file, first.version.id)).status, 'failed')
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  const view = store.historyView(file)
  assert.equal(view.records.find(record => record.id === first.version.id && record.type === 'version')?.restorable, false)
}))

await test('failure records are structured, deduplicated and capped at five; history is chronological', () => withTempDir('catalog-store-failures', async home => {
  let clock = 1000
  const { store, file } = setup(home, undefined, () => ++clock)
  const first = await store.commit(file, undefined, doc(), 'rebuild')
  for (let index = 0; index < 6; index++) await store.recordFailure(file, { key: 'k' + index, reason: 'reason ' + index })
  const duplicate = await store.recordFailure(file, { key: 'k5', reason: 'reason 5' })
  const entry = onlyEntry(home)
  assert.equal(entry.failures.length, 5)
  assert.equal(entry.failures.some(item => item.key === 'k0'), false)
  assert.equal(entry.failures.find(item => item.key === 'k5')?.id, duplicate.id)
  const view = store.historyView(file)
  const records = view.records
  assert.equal(records[0].type, 'failure')
  for (let index = 1; index < records.length; index++) assert.ok(records[index - 1].at >= records[index].at)
  assert.equal(records.some(record => record.type === 'version' && record.id === first.version.id), true)
}))

await test('state version 1 is ignored and internal policy/snapshot paths cannot be catalog targets', () => withTempDir('catalog-store-v1', async home => {
  const dir = path.join(home, 'dsh-ops')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'catalog-state.json'), JSON.stringify({ version: 1, catalogs: { x: { notices: [{ id: 'n', at: 1, kind: 'rebuild', summary: 'old' }], backups: [] } } }))
  const { store, file } = setup(home)
  assert.deepEqual(store.historyView(file).records, [])
  assert.equal('reason' in resolveCatalogTarget('dsh-ops/catalog-policy.json', home), true)
  assert.equal('reason' in resolveCatalogTarget('dsh-ops/catalog-versions/any.json', home), true)
  assert.equal('absolute' in resolveCatalogTarget('catalog.json', home), true)
}))

await test('alias path resolves to the same catalog version entry on Windows casing', () => withTempDir('catalog-store-key', async home => {
  const { store, file } = setup(home)
  const a = doc('A'), b = doc('B')
  const first = await store.commit(file, undefined, a, 'rebuild')
  const alias = process.platform === 'win32' ? file.toUpperCase() : path.join(path.dirname(file), '.', path.basename(file))
  assert.equal(store.lastDigest(alias), store.lastDigest(file))
  const rebuilt = await store.commit(alias, a, b, 'rebuild')
  assert.equal(rebuilt.status, 'written', JSON.stringify(rebuilt))
  assert.equal(onlyEntry(home).versions.length, 2)
  assert.equal(store.historyView(alias).lastSuccess?.at, rebuilt.version.at)
  assert.equal(first.status, 'written')
}))

await test('rebuild backs up a replaced catalog, flags manual edits and undo restores the backup', () => withTempDir('catalog-store-undo', async home => {
  const fixed = Date.parse('2026-12-29T12:00:00Z')
  const { store, events, file } = setup(home, undefined, () => fixed)
  const original = doc('ORIGINAL'), rebuilt = doc('REBUILT')
  fs.writeFileSync(file, original)
  const result = await store.commit(file, original, rebuilt, 'rebuild', 'rebuilt catalog summary')
  assert.equal(result.status, 'written', JSON.stringify(result))
  const entry = onlyEntry(home)
  assert.equal(entry.notices.length, 1)
  const notice = entry.notices[0]
  assert.equal(notice.kind, 'rebuild')
  assert.equal(notice.summary, 'rebuilt catalog summary')
  assert.equal(notice.manualEdits, true)
  assert.ok(notice.backup && notice.backup.includes('.bak-20261229T120000000Z-'), notice.backup)
  assert.equal(path.dirname(path.join(home, notice.backup)), path.dirname(file))
  assert.equal(fs.readFileSync(path.join(home, notice.backup), 'utf8'), original)
  let view = store.historyView(file)
  let row = view.records.find(record => record.type === 'notice')
  assert.equal(row?.manualEdits, true)
  assert.equal(row?.undoable, true)
  const undone = await store.undoRebuild(file)
  assert.equal(undone.status, 'written', JSON.stringify(undone))
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.equal(events.length, 2)
  view = store.historyView(file)
  row = view.records.find(record => record.type === 'notice')
  assert.equal(row?.undoable, false)
  assert.equal(typeof row?.undoneAt, 'number')
  assert.ok(view.lastSuccess, 'the completed rebuild remains the last successful maintenance')
  const restored = await store.restoreVersion(file, result.version.id)
  assert.equal(restored.status, 'written', JSON.stringify(restored))
  assert.equal(fs.readFileSync(file, 'utf8'), rebuilt)
  const before = fs.readFileSync(file, 'utf8')
  assert.equal((await store.undoRebuild(file)).status, 'failed')
  assert.equal(fs.readFileSync(file, 'utf8'), before)
}))

await test('rebuild notices distinguish OPS writes from later manual edits and only the latest rebuild is undoable', () => withTempDir('catalog-store-manual-edits', async home => {
  let clock = Date.parse('2026-12-29T12:00:00Z')
  const { store, file } = setup(home, undefined, () => ++clock)
  const a = doc('A'), b = doc('B'), manual = doc('MANUAL'), c = doc('C')
  assert.equal((await store.commit(file, undefined, a, 'rebuild', 'first')).status, 'written')
  let entry = onlyEntry(home)
  assert.equal(entry.notices.length, 1)
  assert.equal(entry.notices[0].manualEdits, false)
  assert.equal(entry.notices[0].backup, undefined)
  assert.equal(store.historyView(file).records.find(record => record.type === 'notice')?.undoable, false)
  assert.equal((await store.commit(file, a, b, 'rebuild', 'second')).status, 'written')
  entry = onlyEntry(home)
  assert.equal(entry.notices[1].manualEdits, false)
  assert.equal(store.historyView(file).records.find(record => record.type === 'notice' && record.id === entry.notices[1].id)?.undoable, true)
  fs.writeFileSync(file, manual)
  assert.equal((await store.commit(file, manual, c, 'rebuild', 'third')).status, 'written')
  entry = onlyEntry(home)
  assert.equal(entry.notices.length, 3)
  assert.equal(entry.notices.at(-1).manualEdits, true)
  const notices = store.historyView(file).records.filter(record => record.type === 'notice')
  assert.equal(notices.filter(record => record.undoable).length, 1)
  assert.equal(notices.find(record => record.undoable)?.id, entry.notices.at(-1).id)
  const refreshed = await store.commit(file, c, doc('D'), 'refresh')
  assert.equal(refreshed.status, 'written')
  assert.equal(onlyEntry(home).notices.length, 3)
}))

await test('undo refuses a changed catalog or damaged backup without writing', () => withTempDir('catalog-store-undo-refusals', async home => {
  const { store, file } = setup(home)
  const original = doc('ORIGINAL'), rebuilt = doc('REBUILT')
  fs.writeFileSync(file, original)
  assert.equal((await store.commit(file, original, rebuilt, 'rebuild', 'rebuilt')).status, 'written')
  const notice = onlyEntry(home).notices[0]
  fs.writeFileSync(file, doc('EXTERNAL'))
  assert.equal(store.historyView(file).records.find(record => record.type === 'notice')?.undoable, false)
  assert.equal((await store.undoRebuild(file)).status, 'failed')
  assert.equal(fs.readFileSync(file, 'utf8'), doc('EXTERNAL'))
  fs.writeFileSync(file, rebuilt)
  fs.rmSync(path.join(home, notice.backup))
  assert.equal(store.historyView(file).records.find(record => record.type === 'notice')?.undoable, false)
  assert.equal((await store.undoRebuild(file)).status, 'failed')
  assert.equal(fs.readFileSync(file, 'utf8'), rebuilt)
}))

await test('rebuild backup notices keep the newest five and remove older backups', () => withTempDir('catalog-store-backup-retention', async home => {
  let clock = 1000
  const { store, file } = setup(home, undefined, () => ++clock)
  let previous, firstBackup
  for (let index = 0; index < 7; index++) {
    const next = doc('R' + index)
    const result = await store.commit(file, previous, next, 'rebuild', 'r' + index)
    assert.equal(result.status, 'written', JSON.stringify(result))
    if (index === 1) firstBackup = onlyEntry(home).notices[1]?.backup
    previous = next
  }
  const entry = onlyEntry(home)
  assert.equal(entry.notices.length, 5)
  assert.ok(firstBackup)
  assert.equal(fs.existsSync(path.join(home, firstBackup)), false)
  const notices = store.historyView(file).records.filter(record => record.type === 'notice')
  assert.equal(notices.length, 5)
  assert.equal(notices.filter(record => record.undoable).length, 1)
}))

await test('version trimming never removes a file outside the catalog versions directory', () => withTempDir('catalog-store-snapshot-containment', async home => {
  const { store, file } = setup(home)
  const first = await store.commit(file, undefined, doc('A'), 'refresh')
  assert.equal(first.status, 'written', JSON.stringify(first))
  const victim = path.join(path.dirname(home), 'snapshot-victim-' + path.basename(home) + '.txt')
  fs.writeFileSync(victim, 'do not delete')
  const statePath = path.join(home, 'dsh-ops', 'catalog-state.json')
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  const entry = Object.values(state.catalogs)[0]
  const base = entry.versions[0]
  entry.versions = [
    { ...base, id: 'evil', snapshot: path.relative(home, victim) },
    { ...base, id: 'v1' }, { ...base, id: 'v2' }, { ...base, id: 'v3' }, { ...base, id: 'v4' },
  ]
  entry.currentVersionId = 'v4'
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2))
  const after = await store.commit(file, doc('A'), doc('B'), 'refresh')
  assert.equal(after.status, 'written', JSON.stringify(after))
  assert.equal(fs.readFileSync(victim, 'utf8'), 'do not delete')
  const saved = onlyEntry(home)
  assert.equal(saved.versions.some(version => version.id === 'evil'), false)
  assert.equal(store.historyView(file).records.some(record => record.type === 'version' && record.id === 'evil'), false)
  fs.rmSync(victim, { force: true })
}))

report('catalog-store')
