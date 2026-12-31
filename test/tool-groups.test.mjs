/** Version 3 catalog groups: parsing, validation, member keys and ranked search. */
import { assert, test, report } from './lib/harness.mjs'
import { parseCatalog, parseToolIndex, memberSelectionKey, isGroupSelectionKey, resolveGroupSelection, validateToolIndexCombination } from '../lib/ptc/tool-index.js'
import { resolveGroupMembers, searchToolCatalog, groupMemberEligible } from '../lib/ptc/tool-groups.js'

const hostTool = (id, target, name = id, description = id + ' tool') => ({ id, name, description, kind: 'host', target })
const group = (id, prefixes, extra = {}) => ({ id, name: id + ' tools', description: id + ' family', prefixes, ...extra })

await test('version 3 catalogs parse flat tools and prefix groups together; older versions reject groups', () => {
  const doc = { version: 3, tools: [hostTool('inspect', 'mcp__other__inspect')], groups: [group('rea-binary', ['mcp__rea__binary_'])] }
  const parsed = parseCatalog(doc, 'fixture')
  assert.deepEqual(parsed.groups, [{ id: 'rea-binary', name: 'rea-binary tools', description: 'rea-binary family', prefixes: ['mcp__rea__binary_'] }])
  assert.equal(parsed.entries.length, 1)
  assert.equal(parsed.entries[0].kind, 'host')
  assert.deepEqual(parseToolIndex(doc, 'fixture').map(entry => entry.id), ['inspect'])
  assert.deepEqual(parseCatalog({ version: 3, tools: [] }, 'fixture').groups, [])
  assert.equal(parseCatalog({ version: 3, tools: [], groups: [] }, 'fixture').entries.length, 0)
  assert.throws(() => parseCatalog({ version: 2, tools: [], groups: [] }, 'fixture'), /groups need version 3/u)
  assert.throws(() => parseCatalog({ version: 1, tools: [], groups: [group('g', ['mcp__x_'])] }, 'fixture'), /groups need version 3/u)
  assert.throws(() => parseCatalog({ version: 4, tools: [] }, 'fixture'), /version 1, 2 or 3/u)
})

await test('group ids share the tool namespace and reject invalid or duplicate fields', () => {
  const flat = hostTool('same', 'mcp__x__a')
  const bad = (groups, pattern) => assert.throws(() => parseCatalog({ version: 3, tools: [flat], groups }, 'fixture'), pattern)
  bad([group('same', ['mcp__x_'])], /duplicate id same/u)
  bad([group('G', ['mcp__x_'])], /id is invalid/u)
  bad([{ ...group('ok', ['mcp__x_']), extra: 1 }], /unknown fields/u)
  bad([group('ok', ['mcp__x_']), group('ok', ['mcp__y_'])], /duplicate id ok/u)
  bad([{ id: 'ok', name: 'line\nbreak', description: 'd', prefixes: ['mcp__x_'] }], /name must be one line/u)
  bad([{ id: 'ok', name: 'n', description: 'x'.repeat(97), prefixes: ['mcp__x_'] }], /description must be one line/u)
})

await test('prefixes are literal, bounded and single-membership across the whole document', () => {
  const bad = (groups, pattern) => assert.throws(() => parseCatalog({ version: 3, tools: [], groups }, 'fixture'), pattern)
  bad([group('g', [])], /non-empty array/u)
  bad([group('g', [''])], /invalid host tool prefix/u)
  bad([group('g', ['mcp__x_!'])], /invalid host tool prefix/u)
  bad([group('g', ['bad prefix'])], /invalid host tool prefix/u)
  bad([group('g', ['ops_grep'])], /invalid host tool prefix/u)
  bad([group('g', ['run_code'])], /invalid host tool prefix/u)
  bad([group('g', ['a'.repeat(65)])], /invalid host tool prefix/u)
  bad([group('g', ['mcp__x_', 'mcp__x_'])], /duplicate prefix/u)
  bad([group('g', ['mcp__x_', 'mcp__x__bin'])], /overlap/u)
  bad([group('a', ['mcp__x_']), group('b', ['mcp__x__bin'])], /overlaps/u)
  bad([group('a', ['mcp__x_']), group('b', ['mcp__x_'])], /overlaps/u)
  const conflict = () => parseCatalog({ version: 3, tools: [hostTool('flat', 'mcp__rea__binary_inspect')], groups: [group('rea', ['mcp__rea__binary_'])] }, 'fixture')
  assert.throws(conflict, /matches flattened host target mcp__rea__binary_inspect/u)
  // Only host entries conflict with prefixes; flat executor entries are unaffected.
  const executor = parseCatalog({ version: 3, tools: [{ id: 'search', name: 'Search', description: 'search', executor: 'grep' }], groups: [group('g', ['grep']) ] }, 'fixture')
  assert.equal(executor.entries[0].executor, 'grep')
})

await test('the 256-entry cap counts flat entries plus group entries', () => {
  const tools = Array.from({ length: 255 }, (_, i) => hostTool('t' + i, 'other__' + i))
  assert.equal(parseCatalog({ version: 3, tools, groups: [group('g', ['mcp__x_'])] }, 'fixture').groups.length, 1)
  const overflow = () => parseCatalog({ version: 3, tools, groups: [group('g', ['mcp__x_']), group('h', ['mcp__y_'])] }, 'fixture')
  assert.throws(overflow, /256-entry/u)
  assert.throws(() => parseCatalog({ version: 3, tools: Array.from({ length: 257 }, (_, i) => hostTool('t' + i, 'other__' + i)), groups: [] }, 'fixture'), /256-entry/u)
})

await test('member selection keys stay outside the catalog id namespace and under 80 characters', () => {
  assert.equal(memberSelectionKey('rea-binary', 'mcp__rea__binary_inspect'), '@rea-binary/mcp__rea__binary_inspect')
  assert.equal(isGroupSelectionKey('@rea-binary/mcp__rea__binary_inspect'), true)
  assert.equal(isGroupSelectionKey('rea-binary'), false)
  assert.equal(isGroupSelectionKey('@rea-binary/'), false)
  assert.equal(isGroupSelectionKey('@rea-binary/ops_grep'), true, 'syntax admits it; membership resolution excludes it')
  assert.equal(memberSelectionKey('g', 'a'.repeat(80)), undefined)
  assert.equal(isGroupSelectionKey('@g/' + 'a'.repeat(80)), false)
  const groups = [{ id: 'g', name: 'G', description: 'd', prefixes: ['mcp__'] }]
  assert.deepEqual(resolveGroupSelection(groups, '@g/mcp__x'), { group: groups[0], target: 'mcp__x' })
  assert.equal(resolveGroupSelection(groups, '@other/mcp__x'), undefined)
  assert.equal(resolveGroupSelection(groups, '@g/ops_x'), undefined)
})

await test('group membership is live, excludes pinned and reserved tools, and enforces the key limit', () => {
  const g = group('mcp', ['mcp__srv__'])
  const members = resolveGroupMembers(g, [
    { name: 'mcp__srv__one', description: 'One' },
    { name: 'mcp__srv__two', description: 'Two' },
    { name: 'mcp__other__three', description: 'Three' },
    { name: 'ops_bash', description: 'ops' },
    { name: 'create_goal', description: 'official' },
  ], new Set(['mcp__srv__two']))
  assert.deepEqual(members.map(member => member.target), ['mcp__srv__one'])
  assert.equal(members[0].key, '@mcp/mcp__srv__one')
  assert.equal(groupMemberEligible('create_goal'), false)
  assert.equal(groupMemberEligible('subagent'), false)
  assert.equal(groupMemberEligible('ops_bash'), false)
  assert.equal(groupMemberEligible('run_code'), false)
  for (const name of ['web_search', 'web_fetch', 'job_output', 'schedule_create', 'document_render', 'plugin_manager', 'read_image']) {
    assert.equal(groupMemberEligible(name), false, name)
  }
  const webGroup = group('web', ['web_'])
  assert.deepEqual(resolveGroupMembers(webGroup, [
    { name: 'web_search', description: 'Official web search' },
    { name: 'web_custom', description: 'Custom web tool' },
  ], new Set()).map(member => member.target), ['web_custom'])
  const longGroup = group('a-very-long-group-id', ['mcp__srv__'])
  assert.deepEqual(resolveGroupMembers(longGroup, [{ name: 'mcp__srv__' + 'z'.repeat(54), description: 'long' }]), [])
})

await test('group-aware search ranks entries, groups and live members in one limited pool', () => {
  const entries = [hostTool('flat', 'mcp__rea__binary_flat', 'Flat binary reader', 'Inspect binary headers'), hostTool('offline', 'mcp__rea__binary_off', 'Offline binary', 'binary')]
  const groups = [group('rea-binary', ['mcp__rea__binary_'], { name: 'REA binary analysis', description: 'Inspect, trace and annotate binaries' })]
  const members = resolveGroupMembers(groups[0], [
    { name: 'mcp__rea__binary_inspect', description: 'Inspect a binary function' },
    { name: 'mcp__rea__binary_trace', description: 'Trace binary calls' },
  ])
  const index = { entries, groups, sourceCount: 1 }
  const search = (query, limit = 8) => searchToolCatalog(index, query, limit, {
    entryAvailable: entry => entry.id !== 'offline', membersFor: () => members,
  })
  const byName = search('binary function')
  assert.equal(byName[0].kind, 'group-member')
  assert.equal(byName[0].id, '@rea-binary/mcp__rea__binary_inspect')
  assert.equal(byName[0].executor, 'mcp__rea__binary_inspect')
  assert.equal(byName[0].groupId, 'rea-binary')
  const byGroup = search('REA binary analysis')
  assert.equal(byGroup[0].kind, 'group')
  assert.equal(byGroup[0].memberCount, 2)
  assert.deepEqual(byGroup[0].prefixes, ['mcp__rea__binary_'])
  assert.ok(byGroup.some(item => item.kind === 'group-member'), 'a group keyword also returns concrete members')
  assert.equal(search('binary', 2).length, 2)
  assert.equal(search('binary').some(item => item.id === 'offline'), false, 'unavailable entries never appear')
  assert.equal(search('Flat binary reader').some(item => item.id === 'flat' && item.kind === 'host'), true)
  const groupOnly = search('analysis', 1)
  assert.deepEqual(groupOnly.map(item => item.kind), ['group'])
})

await test('combined bundled and user catalogs reject cross-document prefix and flat-host conflicts', () => {
  const base = parseCatalog({ version: 3, tools: [{ id: 'search', name: 'Search', description: 'grep', executor: 'grep' }],
    groups: [group('old', ['mcp__old__'])] }, 'bundled')
  const overlapping = parseCatalog({ version: 3, tools: [], groups: [group('new', ['mcp__old__x_'])] }, 'user')
  assert.throws(() => validateToolIndexCombination([...base.entries, ...overlapping.entries], [...base.groups, ...overlapping.groups]),
    /overlap/u)
  const flatConflict = parseCatalog({ version: 3, tools: [hostTool('user-flat', 'mcp__old__a')], groups: [] }, 'user')
  assert.throws(() => validateToolIndexCombination([...base.entries, ...flatConflict.entries], [...base.groups, ...flatConflict.groups]),
    /matches flattened host target mcp__old__a/u)
  // A normal user document with its own non-overlapping group still validates.
  const clean = parseCatalog({ version: 3, tools: [], groups: [group('fresh', ['mcp__fresh__'])] }, 'user')
  validateToolIndexCombination([...base.entries, ...clean.entries], [...base.groups, ...clean.groups])
})

report('tool-groups')
