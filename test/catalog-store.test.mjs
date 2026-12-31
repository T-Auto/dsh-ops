/** Catalog store: atomic commits, version snapshots, backups and stale-base checks. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { CatalogStore } from '../lib/settings/catalog-store.js'
import { resolveCatalogTarget } from '../lib/settings/wizard-file.js'

const doc = (text = 'A') => JSON.stringify({ version: 3, tools: [{ id: 'a', name: 'A', description: text, kind: 'host', target: 'tool_a' }], groups: [] }, null, 2) + '\n'
const setup = (home, file = path.join(home, 'catalog.json'), now = () => Date.parse('2026-12-23T08:00:00Z'), emit) => {
  const events = []
  const store = new CatalogStore({ home, emit: emit ?? (target => events.push(target)), now })
  return { store, events, file }
}
const stateOf = home => JSON.parse(fs.readFileSync(path.join(home, 'dsh-ops', 'catalog-state.json'), 'utf8'))
const onlyEntry = home => Object.values(stateOf(home).catalogs)[0]

await test('commit writes atomically, returns the rebuild backup and reports stale bases', () => withTempDir('catalog-store-cas', async home => {
  const { store, events, file } = setup(home)
  const a = doc('A'), b = doc('B'), c = doc('C')
  const first = await store.commit(file, undefined, a, 'rebuild')
  assert.equal(first.status, 'written', JSON.stringify(first))
  assert.equal(first.backup, undefined, 'a new catalog has nothing to back up')
  assert.equal(fs.readFileSync(file, 'utf8'), a)
  assert.ok(first.version?.id)
  assert.ok(first.version?.snapshot)
  assert.equal(fs.readFileSync(path.join(home, first.version.snapshot), 'utf8'), a)
  const rebuilt = await store.commit(file, a, b, 'rebuild')
  assert.equal(rebuilt.status, 'written', JSON.stringify(rebuilt))
  assert.match(rebuilt.backup ?? '', /^catalog\.json\.bak-/u)
  assert.equal(fs.readFileSync(path.join(home, rebuilt.backup), 'utf8'), a, 'the backup holds the previous document')
  const stale = await store.commit(file, a, c, 'rebuild')
  assert.equal(stale.status, 'stale')
  assert.equal(fs.readFileSync(file, 'utf8'), b)
  const [x, y] = await Promise.all([store.commit(file, b, doc('D'), 'refresh'), store.commit(file, b, doc('E'), 'refresh')])
  assert.deepEqual([x.status, y.status].sort(), ['stale', 'written'])
  assert.equal(events.length, 3)
}))

await test('only the newest five successful versions are kept and older snapshots are removed', () => withTempDir('catalog-store-versions', async home => {
  const { store, file } = setup(home)
  let previous
  for (let index = 0; index < 7; index++) {
    const next = doc('V' + index)
    const result = await store.commit(file, previous, next, 'rebuild', undefined, { added: index, changed: index + 1 })
    assert.equal(result.status, 'written', JSON.stringify(result))
    if (index === 0) assert.equal(result.version?.added, 0)
    previous = next
  }
  const entry = onlyEntry(home)
  assert.equal(entry.versions.length, 5)
  assert.equal(entry.versions.every(version => version.added !== undefined && version.changed !== undefined), true)
  const saved = entry.versions.map(version => path.join(home, version.snapshot))
  const files = fs.readdirSync(path.join(home, 'dsh-ops', 'catalog-versions')).filter(name => name.endsWith('.json'))
  assert.equal(files.length, 5)
  assert.equal(saved.every(filePath => fs.existsSync(filePath)), true)
  assert.equal(entry.notices.length, 5, 'notices expire with their backups')
  const backups = fs.readdirSync(home).filter(name => name.includes('.bak-'))
  assert.ok(backups.length <= 5, 'old backups are removed with old notices')
}))

await test('a failed write leaves no file, snapshot or backup behind', () => withTempDir('catalog-store-failure', async home => {
  const { store, file } = setup(home)
  const failed = await store.commit(file, undefined, 'not json', 'rebuild')
  assert.equal(failed.status, 'failed')
  assert.equal(fs.existsSync(file), false)
  const rebuilt = await store.commit(file, undefined, doc(), 'rebuild')
  assert.equal(rebuilt.status, 'written')
  const rejected = await store.commit(file, doc(), 'not json', 'rebuild')
  assert.equal(rejected.status, 'failed', 'the next document must validate')
  assert.equal(fs.readFileSync(file, 'utf8'), doc())
}))

await test('a refresh failure is reported without pretending the write failed', () => withTempDir('catalog-store-refresh', async home => {
  const { store, file } = setup(home, undefined, undefined, () => { throw new Error('offline') })
  const first = await store.commit(file, undefined, doc('A'), 'rebuild')
  assert.equal(first.status, 'written')
  const second = await store.commit(file, doc('A'), doc('B'), 'rebuild')
  assert.equal(second.status, 'written', JSON.stringify(second))
  assert.match(second.message ?? '', /refresh failed: offline/u)
  assert.match(second.backup ?? '', /^catalog\.json\.bak-/u)
  assert.equal(fs.readFileSync(file, 'utf8'), doc('B'))
}))

await test('state version 1 is ignored and internal policy/snapshot paths cannot be catalog targets', () => withTempDir('catalog-store-v1', async home => {
  const dir = path.join(home, 'dsh-ops')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'catalog-state.json'), JSON.stringify({ version: 1, catalogs: { x: { notices: [{ id: 'n', at: 1, kind: 'rebuild', summary: 'old' }], backups: [] } } }))
  const { store, file } = setup(home)
  const committed = await store.commit(file, undefined, doc(), 'rebuild')
  assert.equal(committed.status, 'written', JSON.stringify(committed))
  assert.equal(onlyEntry(home).versions.length, 1)
  assert.equal('reason' in resolveCatalogTarget('dsh-ops/catalog-policy.json', home), true)
  assert.equal('reason' in resolveCatalogTarget('dsh-ops/catalog-versions/any.json', home), true)
  assert.equal('absolute' in resolveCatalogTarget('catalog.json', home), true)
}))

await test('alias path resolves to the same catalog version entry on Windows casing', () => withTempDir('catalog-store-key', async home => {
  const { store, file } = setup(home)
  const a = doc('A'), b = doc('B')
  const first = await store.commit(file, undefined, a, 'rebuild')
  const alias = process.platform === 'win32' ? file.toUpperCase() : path.join(path.dirname(file), '.', path.basename(file))
  const rebuilt = await store.commit(alias, a, b, 'rebuild')
  assert.equal(rebuilt.status, 'written', JSON.stringify(rebuilt))
  assert.equal(onlyEntry(home).versions.length, 2)
  assert.equal(first.status, 'written')
}))

await test('retention ignores unrelated paths in old state but expires generated backups', () => withTempDir('catalog-retention', async home => {
  let now = Date.now()
  const { store, file } = setup(home, undefined, () => now)
  fs.writeFileSync(file, doc())
  const result = await store.commit(file, doc(), doc('V1'), 'rebuild')
  assert.equal(result.status, 'written')
  const state = stateOf(home)
  const entry = Object.values(state.catalogs)[0]
  const nested = path.join('catalog.json.bak-folder', 'keep.json')
  const other = path.join('dsh-ops', 'catalog-versions', 'keep.json')
  fs.mkdirSync(path.dirname(path.join(home, nested)))
  for (const name of [nested, other]) fs.writeFileSync(path.join(home, name), 'keep')
  entry.notices.push({ ...entry.notices[0], backup: nested })
  entry.versions.unshift({ ...entry.versions[0], snapshot: other })
  fs.writeFileSync(path.join(home, 'dsh-ops', 'catalog-state.json'), JSON.stringify(state))
  now += 15 * 86400000
  for (let i = 2; i <= 6; i++) {
    assert.equal((await store.commit(file, doc('V' + (i - 1)), doc('V' + i), 'rebuild')).status, 'written')
  }
  assert.equal(fs.existsSync(path.join(home, result.backup)), false)
  for (const name of [nested, other]) assert.equal(fs.readFileSync(path.join(home, name), 'utf8'), 'keep')
}))

report('catalog-store')
