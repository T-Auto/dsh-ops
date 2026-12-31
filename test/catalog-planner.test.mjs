/** Pure catalog planner: rebuild transitions and invariants. */
import { assert, test, report } from './lib/harness.mjs'
import { planRebuild } from '../lib/settings/catalog-plan.js'
import { parseCatalog, validateToolIndexCombination, loadToolIndex } from '../lib/ptc/tool-index.js'

const live = (...names) => names.map(name => ({ name, description: name + ' does things', fingerprint: 'fp-' + name }))
const baseDoc = { version: 3,
  tools: [
    { id: 'keep', name: 'Keep', description: 'Existing host tool', kind: 'host', target: 'old_tool' },
    { id: 'native', name: 'Native', description: 'Existing executor', executor: 'glob' },
  ],
  groups: [{ id: 'srv', name: 'Server', description: 'Server tools', prefixes: ['mcp__srv__'] }],
  opsToolRevisions: { old_tool: 'old-stamp' },
  customNote: 'preserve me',
}
const previous = JSON.stringify(baseDoc, null, 2) + '\n'
const ctx = (liveTools, ignoredPrefixes = []) => ({ live: liveTools, ignoredPrefixes, pinned: [] })
const parsed = plan => { assert.ok(plan.document, 'expected a document'); const raw = JSON.parse(plan.document);
  const doc = parseCatalog(raw, 'planned check', 'user'); const bundled = loadToolIndex();
  validateToolIndexCombination([...bundled.entries, ...doc.entries], [...bundled.groups, ...doc.groups]); return { raw, doc } }

await test('rebuild accepts valid rows individually, preserves an uncovered old entry, and reports uncollected live tools', () => {
  const proposal = {
    entries: [
      { target: 'a', name: 'A', description: 'A tool.' },
      { target: 'a', name: 'Again', description: 'Duplicate.' },
      { target: 'old_tool', name: 'Bad\nlabel', description: 'Old.' },
      { target: 'new_tool', name: 'New', description: 'x'.repeat(97) },
      { target: 'ghost', name: 'Ghost', description: 'Ghost.' },
    ],
    groups: [{ name: 'Fam', description: 'Family tools', prefixes: ['fam_'] }],
  }
  const context = ctx(live('a', 'old_tool', 'new_tool', 'fam_one', 'fam_two'))
  const plan = planRebuild(previous, proposal, context)
  const { raw, doc } = parsed(plan)
  assert.equal(raw.customNote, 'preserve me')
  assert.equal(doc.entries.some(e => e.id === 'native' && e.executor === 'glob'), true, 'executor entries are preserved')
  assert.equal(doc.entries.some(e => e.executor === 'a' && e.name === 'A'), true)
  const kept = doc.entries.find(e => e.executor === 'old_tool')
  assert.equal(kept?.id, 'keep', 'old custom id preserved')
  assert.equal(kept?.name, 'Keep', 'old name preserved')
  assert.equal(kept?.description, 'Existing host tool', 'old description preserved')
  assert.equal(raw.opsToolRevisions.a, 'fp-a')
  assert.equal(raw.opsToolRevisions.old_tool, 'old-stamp')
  assert.equal(doc.entries.some(e => e.executor === 'new_tool'), false)
  assert.equal(doc.groups.length, 1)
  assert.equal(doc.groups[0].prefixes[0], 'fam_')
  assert.deepEqual(plan.uncollected, ['new_tool'])
  assert.deepEqual(plan.preserved, ['old_tool'])
  assert.ok(plan.items.some(item => item.target === 'a' && item.outcome === 'refused' && /duplicate/u.test(item.reason ?? '')))
  assert.ok(plan.items.some(item => item.target === 'new_tool' && item.outcome === 'uncollected'))
  assert.ok(plan.items.some(item => item.target === 'old_tool' && item.outcome === 'preserved'))
})

await test('rebuild groups an old host entry normally instead of keeping a stale flat copy', () => {
  const plan = planRebuild(previous, { entries: [], groups: [{ name: 'Old family', description: 'Old tools.', prefixes: ['old_'] }] },
    ctx(live('old_tool', 'old_extra')))
  const { raw, doc } = parsed(plan)
  assert.equal(doc.entries.some(e => e.id === 'keep'), false)
  assert.equal(doc.groups.some(g => g.prefixes.includes('old_')), true)
  assert.deepEqual(plan.preserved, [])
  assert.deepEqual(plan.uncollected, [])
  assert.equal(raw.opsToolRevisions.old_tool, undefined)
  assert.equal(plan.changes.removed.includes('old_tool'), true)
})

await test('rebuild removes an old host entry whose tool disappeared instead of preserving or collecting it', () => {
  const plan = planRebuild(previous, { entries: [{ target: 'a', name: 'A', description: 'A tool.' }], groups: [] }, ctx(live('a')))
  const { raw, doc } = parsed(plan)
  assert.equal(doc.entries.some(e => e.executor === 'old_tool'), false)
  assert.equal(raw.opsToolRevisions.old_tool, undefined)
  assert.deepEqual(plan.preserved ?? [], [])
  assert.deepEqual(plan.uncollected ?? [], [])
  assert.equal(plan.changes.removed.includes('old_tool'), true)
})

await test('rebuild excludes ignored live tools from coverage and preservation', () => {
  const plan = planRebuild(previous, { entries: [{ target: 'ignored_tool', name: 'I', description: 'I.' },
    { target: 'a', name: 'A', description: 'A.' }], groups: [] }, ctx(live('a', 'old_tool', 'ignored_tool'), ['ignored_tool']))
  const { doc } = parsed(plan)
  assert.equal(doc.entries.some(e => e.executor === 'ignored_tool'), false)
  assert.equal(doc.entries.some(e => e.executor === 'a'), true)
  assert.ok(plan.items.some(item => item.target === 'ignored_tool' && item.outcome === 'refused'))
})

await test('rebuild still rejects the whole document when finalization fails', () => {
  const huge = { ...baseDoc, customNote: 'x'.repeat(300 * 1024) }
  const plan = planRebuild(JSON.stringify(huge), { entries: [{ target: 'a', name: 'A', description: 'A.' }], groups: [] }, ctx(live('a')))
  assert.equal(plan.document, undefined)
  assert.match(plan.items.find(item => item.target === 'a')?.reason ?? '', /256 KiB/u)
})

await test('rebuild preserves the old raw entry and stamp when a fallback-labelled old tool stays flat', () => {
  const plan = planRebuild(previous, { entries: [{ target: 'old_tool', name: 'Keep', description: 'Existing host tool' }], groups: [] },
    { ...ctx(live('old_tool')), preserveExisting: ['old_tool'] })
  const { raw, doc } = parsed(plan)
  assert.equal(doc.entries.find(e => e.executor === 'old_tool')?.id, 'keep')
  assert.equal(raw.opsToolRevisions.old_tool, 'old-stamp')
  assert.deepEqual(plan.preserved, ['old_tool'])
  assert.equal(plan.items.find(item => item.target === 'old_tool')?.outcome, 'preserved')
})

await test('rebuild reserves a preserved entry id before generating ids for new entries', () => {
  const previousDoc = { version: 3, tools: [{ id: 'b', name: 'Old A', description: 'Old A tool.', kind: 'host', target: 'a' }], groups: [], opsToolRevisions: {} }
  const plan = planRebuild(JSON.stringify(previousDoc, null, 2) + '\n',
    { entries: [{ target: 'a', name: 'Old A', description: 'Old A tool.' }, { target: 'b', name: 'B tool', description: 'B tool.' }], groups: [] },
    { ...ctx(live('a', 'b')), preserveExisting: ['a'] })
  const { doc } = parsed(plan)
  assert.deepEqual(doc.entries.map(entry => [entry.executor, entry.id]).sort(), [['a', 'b'], ['b', 'b-2']])
})

report('catalog-planner')
