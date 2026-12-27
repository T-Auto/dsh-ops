/** Pure catalog planner: extend/refresh/rebuild transitions and invariants. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report } from './lib/harness.mjs'
import { planExtend, planRefresh, planRebuild } from '../lib/settings/catalog-plan.js'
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

await test('extend appends flat entries and groups, keeps existing entries byte-for-byte and assigns deterministic ids', () => {
  const proposal = {
    entries: [{ target: 'new_tool', name: 'New tool', description: 'New tool does things.' },
      { target: 'old_tool', name: 'Changed', description: 'Must not rewrite.' }],
    groups: [{ name: 'Docs', description: 'Doc tools', prefixes: ['docs_'] }],
  }
  const plan = planExtend(previous, proposal, ctx(live('old_tool', 'new_tool', 'docs_one', 'mcp__srv__late')))
  const { raw, doc } = parsed(plan)
  assert.equal(raw.version, 3)
  assert.equal(doc.entries.find(e => e.id === 'keep').description, 'Existing host tool')
  assert.equal(doc.entries.find(e => e.id === 'native').executor, 'glob')
  assert.equal(raw.customNote, 'preserve me')
  assert.equal(doc.entries[2].kind, 'host')
  assert.equal(doc.entries[2].executor, 'new_tool')
  assert.equal(raw.opsToolRevisions.new_tool, 'fp-new_tool')
  assert.equal(raw.opsToolRevisions.old_tool, 'old-stamp')
  assert.equal(doc.groups.at(-1).prefixes[0], 'docs_')
  assert.equal(plan.items.filter(i => i.kind === 'flat' && i.target === 'old_tool' && i.outcome === 'refused').length, 1)
  const again = planExtend(previous, proposal, ctx(live('old_tool', 'new_tool', 'docs_one', 'mcp__srv__late')))
  assert.equal(again.document, plan.document)
})

await test('extend refuses conflicts item by item without dropping accepted additions or existing content', () => {
  const proposal = {
    entries: [{ target: 'new_tool', name: 'New tool', description: 'New tool does things.' },
      { target: 'mcp__srv__one', name: 'Blocked', description: 'Already covered by a group.' },
      { target: 'ignored_tool', name: 'Ignored', description: 'Should stay out.' }],
    groups: [{ name: 'Clash', description: 'Matches existing flat', prefixes: ['old_'] },
      { name: 'Overlap', description: 'Overlaps existing group', prefixes: ['mcp__srv__x_'] },
      { name: 'Fine', description: 'Fresh prefix', prefixes: ['fresh_'] }],
  }
  const plan = planExtend(previous, proposal, ctx(live('old_tool', 'new_tool', 'mcp__srv__one', 'ignored_tool', 'fresh_one'), ['ignored_tool']))
  const { doc } = parsed(plan)
  assert.equal(doc.entries.some(e => e.executor === 'new_tool'), true)
  assert.equal(doc.entries.some(e => e.executor === 'mcp__srv__one' || e.executor === 'ignored_tool'), false)
  assert.equal(doc.groups.some(g => g.prefixes.includes('old_')), false)
  assert.equal(doc.groups.some(g => g.prefixes.includes('mcp__srv__x_')), false)
  assert.equal(doc.groups.some(g => g.prefixes.includes('fresh_')), true)
  const refused = plan.items.filter(i => i.outcome === 'refused')
  assert.equal(refused.length, 4)
  assert.ok(refused.every(i => typeof i.reason === 'string' && i.reason.length > 0))
})

await test('extend allows a group prefix that literally matches an ignored tool but never adds a flat entry for it', () => {
  const proposal = { entries: [], groups: [{ name: 'Srv', description: 'Server family', prefixes: ['mcp__srv__'] }] }
  const empty = JSON.stringify({ version: 3, tools: [], groups: [] }, null, 2) + '\n'
  const plan = planExtend(empty, proposal, ctx(live('mcp__srv__a', 'mcp__srv__b'), ['mcp__srv__b']))
  const { doc } = parsed(plan)
  assert.equal(doc.groups.some(g => g.prefixes.includes('mcp__srv__')), true)
  assert.equal(plan.items.find(i => i.kind === 'group')?.outcome, 'accepted')
})

await test('extend refuses a new group whose prefixes match no currently offered tool', () => {
  const plan = planExtend(previous, { entries: [], groups: [{ name: 'Ghost', description: 'No tools', prefixes: ['ghost_'] }] }, ctx(live('old_tool', 'new_tool')))
  assert.equal(plan.document, undefined)
  const item = plan.items.find(i => i.kind === 'group')
  assert.equal(item?.outcome, 'refused')
  assert.match(item?.reason ?? '', /no currently offered host tool/u)
})

await test('a whole-document finalize failure turns accepted items into refused items with a reason', () => {
  const huge = { ...baseDoc, customNote: 'x'.repeat(300 * 1024) }
  const plan = planExtend(JSON.stringify(huge), { entries: [{ target: 'new_tool', name: 'New tool', description: 'New.' }], groups: [] }, ctx(live('old_tool', 'new_tool')))
  assert.equal(plan.document, undefined)
  assert.equal(plan.items.some(item => item.outcome === 'accepted'), false)
  const refused = plan.items.find(item => item.kind === 'flat' && item.target === 'new_tool')
  assert.equal(refused?.outcome, 'refused')
  assert.match(refused?.reason ?? '', /256 KiB/u)
})

await test('extend refuses additions once the 256-entry capacity is full', () => {
  const many = { version: 3, tools: Array.from({ length: 256 }, (_, i) => ({ id: 'e' + i, name: 'E' + i, description: 'Entry ' + i, executor: 'glob' })), groups: [] }
  const plan = planExtend(JSON.stringify(many), { entries: [{ target: 'new_tool', name: 'New', description: 'New.' }], groups: [] },
    ctx(live('old_tool', 'new_tool')))
  assert.equal(plan.document, undefined)
  assert.equal(plan.items.find(i => i.kind === 'flat')?.outcome, 'refused')
})

await test('refresh updates only flat metadata and revision stamps, preserving structure', () => {
  const plan = planRefresh(previous, { entries: [{ target: 'old_tool', name: 'Fresh name', description: 'Fresh description.' }], groups: [] },
    ctx(live('old_tool')))
  const { raw, doc } = parsed(plan)
  assert.equal(raw.customNote, 'preserve me')
  assert.equal(doc.groups[0].prefixes[0], 'mcp__srv__')
  const keep = doc.entries.find(e => e.id === 'keep')
  assert.equal(keep.executor, 'old_tool')
  assert.equal(keep.name, 'Fresh name')
  assert.equal(keep.description, 'Fresh description.')
  assert.equal(raw.opsToolRevisions.old_tool, 'fp-old_tool')
  assert.equal(plan.changes.updated.includes('old_tool'), true)
  const unchanged = planRefresh(previous, { entries: [{ target: 'missing', name: 'X', description: 'Y.' }], groups: [] }, ctx(live('old_tool')))
  assert.equal(unchanged.document, undefined)
  assert.equal(unchanged.items[0].outcome, 'refused')
})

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

report('catalog-planner')