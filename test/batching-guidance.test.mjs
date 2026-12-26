/**
 * The batching guidance asset and the row switch that delivers it.
 *
 * The trigger itself lives in batching-trigger.test.mjs; this suite covers the shipped
 * Markdown, its loader contract, and the one row allowed to publish it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'
import NodePtc from '@deepseek-ai/dsh-ptc-runtime-node'
import { Context } from '@deepseek-ai/cordis'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import FileSystem from '@deepseek-ai/dsh-fs-local'
import { createProgramLatch } from '../lib/ptc/latch.js'
import { analyzeProgram, violationsOf } from '../lib/ptc/analyzer.js'
import { opsRules, BATCHING_GUIDANCE_ID, BATCHING_GUIDANCE_REVISION, BATCHING_NOTICE_ID, BATCHING_NOTICE_SOURCE_KIND, LOAD_PROSE_ANCHOR, LOAD_SECTION_HEADING, LOAD_TABLE_ROW_PREFIX, SANDBOX_SECTION_HEADING, loadBatchingGuidance, outputModeFromInstructions, renderBatchingGuidance as renderWithOutputMode } from '../lib/ptc/teaching.js'

/** The editable guidance file shipped at the package root, outside the build output. */
const GUIDANCE_FILE = path.join(PACKAGE_ROOT, 'prompts', 'batching-guidance.md')
const renderBatchingGuidance = (text, surface) => renderWithOutputMode(text, { outputMode: 'return', ...surface })

await test('OPS system examples require step admission and the correct runtime output mode', () => {
  const render = (names, outputMode = 'inspect', available = true) => opsRules({ outputMode, sandbox: 'read-only' }, new Set(names), available)
  assert.equal(render([]), '')
  assert.doesNotMatch(render(['ops_inspect_local_file', 'ops_edit_file'], 'neutral'), /joined:true|expectedRevision/)
  assert.doesNotMatch(render(['ops_discover_tool', 'ops_read_files']), /id:read/)
  assert.doesNotMatch(render([]), /To write, send|sandbox_permissions/)
  const latch = createProgramLatch(() => ({ resident: [] }), true), agent = {}
  assert.equal(latch.observe(agent, 'await tools.a({})'), undefined)
  assert.equal(latch.stats(agent).total, 0)
  const text = render(['ops_inspect_local_file', 'ops_glob', 'ops_discover_tool', 'subagent'])
  assert.match(text, /via inspect/); assert.match(text, /id:read/); assert.match(text, /Delegate only/)
  assert.match(text, /clipped lines/); assert.match(text, /investigate without changing state/)
  assert.match(text, /Partial coverage is not proof of absence/)
  assert.match(text, /\{ status, data, coverage \}/)
  assert.match(text, /r\.data\.text/)
  assert.match(text, /never top-level r\.text or r\.items/)
  assert.match(text, /distinct-file edits with Promise\.all/)
  assert.match(text, /do not call unlisted names such as tools\.read/)
  assert.match(text, /r\.data\.revision is already included/)
  assert.match(text, /without joined:true, lines are in r\.data\.items/)
  assert.doesNotMatch(text, /ops_bash|ops_grep|ops_read_files|snippets/)
  assert.doesNotMatch(text, /expectedRevision|return\(/)
  assert.doesNotMatch(render(['ops_discover_tool'], 'return', false), /id:read/)
})

await test('OPS guidance tracks capabilities, not registrations or model identity', () => {
  const names = new Set(['ops_glob', 'ops_grep', 'ops_edit_file', 'ops_write_file', 'ops_remove', 'ops_result', 'ops_bash', 'research'])
  const render = (sandbox, outputMode) => opsRules({ sandbox, outputMode }, names, false)
  for (const mode of ['read-only', undefined]) {
    assert.doesNotMatch(render(mode, 'inspect'), /ops_edit_file|ops_write_file|ops_remove|expectedRevision/)
  }
  const text = render('workspace-write', 'console')
  for (const part of ['via console.log', 'ops_glob({})', 'ops_grep', 'ops_edit_file', 'expectedRevision',
    'ops_write_file', 'ops_remove', 'A job ID is pending', 'a reference is not authority', 'search snippets']) {
    assert.ok(text.includes(part), part)
  }
  assert.doesNotMatch(text, /ops_inspect_local_file|id:read|Delegate only/)
  assert.match(render('danger-full-access', 'return'), /via return/)
  assert.doesNotMatch(render('workspace-write', 'neutral'), /via inspect|via console|via return/)
  names.clear(); names.add('ops_discover_tool'); names.add('ops_read_files')
  const active = opsRules({ outputMode: 'inspect' }, names, true)
  assert.match(active, /ops_read_files/); assert.match(active, /in one call instead of looping/); assert.doesNotMatch(active, /id:read|ops_bash|ops_remove/)
  assert.equal(text.split('## Available this step')[0], active.split('## Available this step')[0])
})

await test('the shipped guidance is English Markdown with its host-source identity', () => {
  // The wording is editable data, so pin its structure and the rules delivery relies on.
  const text = loadBatchingGuidance()
  for (const heading of ['# Batch tool calls', 'Core rules', 'Common mistakes', 'Promise.all', 'e.message']) {
    assert.ok(text.includes(heading), heading)
  }
  assert.equal(BATCHING_GUIDANCE_ID, 'batching-guidance')
  assert.equal(BATCHING_NOTICE_ID, 'batching-notice')
  assert.equal(BATCHING_NOTICE_SOURCE_KIND, 'dsh-ops:batching-notice')
  assert.notEqual(BATCHING_NOTICE_SOURCE_KIND, 'dsh-ops:batching-guidance')
  // A wording or format change is a product change and must bump the revision.
  assert.equal(BATCHING_GUIDANCE_REVISION, '13')
})

await test('the guidance loader returns exactly the shipped Markdown file', () => {
  assert.equal(loadBatchingGuidance(), fs.readFileSync(GUIDANCE_FILE, 'utf8').trim())
  // Repeated loads serve the cache instead of reading the file again.
  assert.equal(loadBatchingGuidance(), loadBatchingGuidance())
})

await test('an unreadable guidance file degrades to an empty string without throwing', () => {
  const missing = path.join(PACKAGE_ROOT, 'prompts', 'missing-guidance.md')
  let text
  assert.doesNotThrow(() => { text = loadBatchingGuidance(missing) })
  assert.equal(text, '')
  // The failure is cached as well, so later deliveries stay silent.
  assert.equal(loadBatchingGuidance(missing), '')
})

await test('the ops-ptc row is the one row configured to deliver the guidance', async () => {
  const { parse } = await import('yaml')
  const { resolveMergedConfig } = await import('../lib/settings/merged.js')
  const { resolveModeConfig } = await import('../lib/presets/config.js')
  const { modeGate } = await import('../lib/presets/builtin.js')
  // Only ops-ptc defaults on; the row-level switch remains an explicit override.
  const defaults = resolveMergedConfig()
  for (const mode of ['minimal', 'standard', 'ptc', 'cordis']) assert.equal(defaults[mode].config.batchingGuidance, false, mode)
  // The preset keeps its defining guidance even when an older profile replaces the bundle config.
  // An explicit false still opts out; other modes remain quiet by default.
  assert.equal(defaults['ops-ptc'].config.batchingGuidance, true)
  assert.equal(resolveModeConfig({ batchingGuidance: false }, 'ops-ptc').batchingGuidance, false)
  assert.equal(resolveModeConfig({ batchingGuidance: true }, 'ops-ptc').batchingGuidance, true)
  assert.throws(() => resolveModeConfig({ batchingGuidance: 'yes' }, 'ops-ptc'), /batchingGuidance must be boolean/)
  // The switch rides the consumer gate; a row that drops it cannot deliver.
  assert.equal(modeGate({}, 'ops-ptc', true).batching, true)
  assert.equal(modeGate({}, 'ops-ptc', false).batching, false)
  // The shipped bundle enables it for ops-ptc alone (the comparison arm).
  const patch = parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8'))
  const config = patch.flatMap(entry => entry.insert ?? [])[0].config
  assert.equal(config['ops-ptc'].batchingGuidance, true)
  for (const mode of ['minimal', 'standard', 'ptc', 'cordis']) assert.equal(Object.hasOwn(config[mode], 'batchingGuidance'), false, mode)
  assert.equal(resolveMergedConfig(config)['ops-ptc'].config.batchingGuidance, true)
  assert.equal(modeGate({}, 'ops-ptc', resolveMergedConfig(config)['ops-ptc'].config.batchingGuidance).batching, true)
  // The telemetry switch is diagnostics only: off by default, YAML-only, never context.
  assert.equal(resolveModeConfig({}).batchingTelemetry, false)
  assert.equal(resolveModeConfig({ batchingTelemetry: true }, 'ops-ptc').batchingTelemetry, true)
  assert.throws(() => resolveModeConfig({ batchingTelemetry: 'yes' }), /batchingTelemetry must be boolean/)
  assert.equal(modeGate({}, 'ops-ptc', true, true).telemetry, true)
  assert.equal(modeGate({}, 'ops-ptc', true).telemetry, false, 'an absent switch never turns observation on')
})

await test('a legacy whole-row profile override retains ops-ptc guidance without enabling telemetry', async () => {
  const { resolveMergedConfig } = await import('../lib/settings/merged.js')
  const { modeGate } = await import('../lib/presets/builtin.js')
  const legacy = { global: { bash: true, hidePwsh: true, hideOfficialTools: true, dynamicTools: true },
    ptc: { enabled: true, residentTools: true } }
  for (const config of [legacy, { ...legacy, 'ops-ptc': {} }, { ...legacy, 'ops-ptc': { enabled: true, residentTools: true } }]) {
    const resolved = resolveMergedConfig(config)
    const row = resolved['ops-ptc']
    assert.equal(row.enabled, true)
    assert.equal(row.config.batchingGuidance, true)
    assert.equal(row.config.batchingTelemetry, false)
    assert.equal(modeGate({}, 'ops-ptc', row.config.batchingGuidance).batching, true)
    for (const mode of ['minimal', 'standard', 'ptc', 'cordis']) assert.equal(resolved[mode].config.batchingGuidance, false, mode)
  }
  assert.equal(resolveMergedConfig({ ...legacy, 'ops-ptc': { batchingGuidance: false } })['ops-ptc'].config.batchingGuidance, false)
})

await test('the teacher trajectory pins the first-line plan and a runnable load step', () => {
  // The plan line is the mechanism, not decoration: it must be the first line of the
  // program, and every trajectory must stay copyable against the shipped SDK.
  const text = loadBatchingGuidance()
  assert.ok(text.includes('// plan:'), 'the plan directive is present')
  assert.ok((text.split('// plan:').length - 1) >= 5, 'every trajectory carries a plan line')
  assert.match(text, /first line of the program/, 'the plan line is pinned to the first line')
  for (const name of ['ops_glob', 'ops_grep', 'ops_read_files', 'ops_inspect_local_file']) {
    assert.ok(text.includes(name), name + ' is used by a trajectory')
  }
  assert.ok(text.includes('ops_load_sdk'), 'the load step is taught')
  assert.ok(text.includes('NEXT program'), 'the load lands on the next program')
  assert.ok(text.includes('128'), 'the per-program dispatch ceiling is stated')
  assert.ok(text.includes('nextOffset'), 'paging advances by the cursor')
  // File work belongs to the OPS APIs; a shell example here would teach the bypass.
  for (const banned of ['find .', 'ls -la', 'grep -rn']) assert.ok(!text.includes(banned), banned)
  assert.ok(text.length > 2500 && text.length < 9000, 'guidance stays bounded: ' + text.length)
})

await test('the trim removed repeated prose and the anti-pattern demo', () => {
  // The first-round lesson enters message history, so it must not repeat itself: the
  // anti-pattern section and the trailing prose that restated Step 1 are gone, while
  // the four executable trajectories and their contracts stay byte-identical.
  const text = loadBatchingGuidance()
  assert.equal(text.includes('## Anti-pattern, and its rewrite'), false, 'the anti-pattern demo is gone')
  assert.equal(text.includes('The search is the dependency, so it is awaited first'), false)
  assert.equal(text.includes('The revision and the context are independent'), false)
  assert.equal(text.includes('A loop of dispatches is batched work'), false)
})

await test('the trimmed lesson keeps the four trajectories and restores the two rules', () => {
  const text = loadBatchingGuidance()
  for (const heading of [
    '## Trajectory 1 - reconnaissance', '## Trajectory 2 - search, then read the hits',
    '## Trajectory 3 - a verified edit', '## Trajectory 4 - paging',
  ]) assert.ok(text.includes(heading), heading)
  assert.ok(text.includes('**Load only missing APIs**'), 'load only what the SDK lacks is a core rule')
  assert.ok(text.includes('**Recheck the SDK after a mode change**'), 'the post-mode-change recheck is a core rule')
})

await test('the completion examples expose only JSON-safe values', () => {
  // The host rejects the whole completion when any own property holds undefined.
  const text = loadBatchingGuidance()
  const codeBlocks = [...text.matchAll(/```ts\r?\n([\s\S]*?)```/gu)].map(match => match[1])
  assert.ok(codeBlocks.length >= 5, 'the shipped TypeScript examples are present')
  for (const block of codeBlocks) {
    assert.doesNotMatch(block, /\bundefined\b/, 'no completion example mentions undefined')
  }
})

await test('the completion examples omit absent errors and normalize nullable summaries', () => {
  const text = loadBatchingGuidance()
  for (const spread of [
    '...("error" in read ? { error: read.error } : {})',
    '...("error" in hits ? { error: hits.error } : {})',
    '...("error" in stat ? { error: stat.error } : {})',
    '...("error" in edit ? { error: edit.error } : {})',
  ]) assert.ok(text.includes(spread), 'absent error is omitted: ' + spread)
  for (const field of [
    'loaded: load.data?.tools ?? null',
    'headLines: head.data?.items?.length ?? null',
    'manifestLines: manifest.data?.items?.[0]?.lineCount ?? null',
    'lines: read.data?.items?.[0]?.lineCount ?? null',
    'complete: hits.data?.complete ?? null',
    'scanComplete: hits.data?.scanComplete ?? null',
    'pageComplete: hits.data?.pageComplete ?? null',
    'matchedObserved: hits.data?.matchedObserved ?? null',
    'matchedTotal: hits.data?.matchedTotal ?? null',
    'nextOffset: hits.data?.nextOffset ?? null',
    'continuation: hits.status === "partial" ? hits.continuation : (hits.data?.continuation ?? null)',
    'context: context.data?.items?.length ?? null',
    'changed: edit.data?.changed ?? null',
  ]) assert.ok(text.includes(field), 'nullable summary uses null: ' + field)
})

await test('the paging example starts with a JSON-safe error value', () => {
  const text = loadBatchingGuidance()
  assert.match(text, /\blet error = null\b/)
  assert.ok(text.includes('nextOffset: complete ? null : offset'))
  assert.equal(text.includes('nextOffset: complete ? undefined : offset'), false)
})

await test('the core rules require JSON-safe completions', () => {
  const text = loadBatchingGuidance()
  const start = text.indexOf('## Core rules')
  const end = text.indexOf('## Sandbox permissions')
  assert.ok(start !== -1 && end > start, 'the core rules are present')
  const rules = text.slice(start, end)
  assert.ok(rules.includes('Return JSON-safe summaries'))
  assert.ok(rules.includes('lossless JSON'))
  assert.ok(rules.includes('`key: undefined`'))
})

await test('the shipped lesson measures its declared trimmed size', () => {
  // The trim record in the PR declares this size; a wording edit must bump the
  // revision and this number together. The 84 B delivery prefix is counted separately.
  assert.equal(Buffer.byteLength(loadBatchingGuidance(), 'utf8'), 7451)
})

const loaderExampleSurface = {
  loader: true, resident: ['ops_inspect_local_file'],
  loadable: ['ops_glob', 'ops_grep', 'ops_read_files', 'ops_stat'],
}

await test('a loader scope adapts output markers to its declared host contract', () => {
  const text = loadBatchingGuidance()
  const rendered = renderBatchingGuidance(text, { ...loaderExampleSurface, outputMode: 'return' })
  assert.notEqual(rendered, text)
  assert.match(rendered, /return \(\{ loaded:/)
  assert.equal(renderBatchingGuidance('', { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'inspect' }), '')
})

await test('runtime instruction fixtures select alpha2 and legacy output APIs', () => {
  const cases = [
    ['alpha2 function body', 'Top-level await and return are supported. Use inspect(...values) to display output. Do not use console.', 'inspect'],
    ['alpha2 scoped REPL', 'Top-level return is not supported. Use inspect(...values) to display output. Do not use console.', 'inspect'],
    ['legacy function body', 'Top-level await and return are supported. Use console.log or return JSON.', 'return'],
    ['legacy REPL', 'Top-level return is not supported. Use console.log or a final expression.', 'console'],
    ['legacy script', 'TypeScript script statements. Use console.log or a final expression.', 'console'],
    ['unknown runtime', '', 'neutral'],
  ]
  for (const [name, instructions, expected] of cases) assert.equal(outputModeFromInstructions(instructions), expected, name)
})

await test('the installed default Node PTC runtime selects inspect guidance', async () => {
  const context = new Context()
  try {
    for (const plugin of [Subprocess, Sandbox, FileSystem]) await context.plugin(plugin)
    context.provide('sandboxPolicy', {})
    await context.plugin(NodePtc, {})
    const runtime = context.get('ptcRuntime')
    assert.equal(runtime.retainsState, true)
    assert.equal(runtime.programFormat, 'scoped-repl')
    assert.match(runtime.executionInstructions, /top-level return is not supported/iu)
    assert.match(runtime.executionInstructions, /Use inspect\(\.\.\.values\) to display output/u)
    assert.equal(outputModeFromInstructions(runtime.executionInstructions), 'inspect')
  } finally { await context.fiber.dispose() }
})

await test('Node PTC per-call execution supports function-body top-level return', async () => {
  const context = new Context()
  try {
    for (const plugin of [Subprocess, Sandbox, FileSystem]) await context.plugin(plugin)
    context.provide('sandboxPolicy', {})
    await context.plugin(NodePtc, { executionMode: 'per-call' })
    const runtime = context.get('ptcRuntime')
    assert.equal(runtime.retainsState, false)
    assert.match(runtime.executionInstructions, /Top-level await and return are supported/u)
    assert.match(runtime.executionInstructions, /Use inspect\(\.\.\.values\) to display output/u)
    assert.equal(outputModeFromInstructions(runtime.executionInstructions), 'inspect')
  } finally { await context.fiber.dispose() }
})

await test('shared output markers render only for known host contracts', () => {
  const text = loadBatchingGuidance()
  const surface = loaderExampleSurface
  const inspect = renderBatchingGuidance(text, { ...surface, outputMode: 'inspect' })
  const legacyReturn = renderBatchingGuidance(text, { ...surface, outputMode: 'return' })
  const legacyConsole = renderBatchingGuidance(text, { ...surface, outputMode: 'console' })
  const neutral = renderBatchingGuidance(text, { ...surface, outputMode: 'neutral' })
  assert.match(inspect, /inspect\(\{ loaded:/, 'inspect mode uses host output API')
  assert.doesNotMatch(inspect, /__DSH_OUTPUT__|\bshow\(/, 'reserved output marker is removed')
  assert.match(legacyReturn, /return \(\{ loaded:/, 'function body returns the result')
  assert.match(legacyConsole, /console\.log\(\{ loaded:/, 'legacy script logs the result')
  assert.match(neutral, /__DSH_OUTPUT__\(\{ loaded:/, 'unknown host contract keeps the neutral placeholder')
  assert.match(inspect, /return \{ file, status: read.status/, 'callback returns remain untouched')
  const custom = renderBatchingGuidance('```ts\nconst note = \"show(\"; // show(\ntools.show({ value: note });\n__DSH_OUTPUT__({ value: 1 });\n```', { ...surface, outputMode: 'inspect' })
  assert.ok(custom.includes('const note = "show("; // show('), 'strings and comments stay verbatim')
  assert.ok(custom.includes('tools.show('), 'custom tools.show calls stay verbatim')
  assert.ok(custom.includes('inspect({ value: 1 })'), 'the exact placeholder call is rendered')
  const unknown = renderBatchingGuidance('```ts\n__DSH_OUTPUT__({ value: 1 })\n```', { ...surface, outputMode: 'neutral' })
  assert.ok(unknown.includes('__DSH_OUTPUT__({ value: 1 })'), 'unknown contracts do not guess a host output API')
})

await test('the sandbox lesson names both legal values and the full-access prohibition', () => {
  // #963: a full-access program that invents a wider tier is rejected before it runs,
  // so the lesson must state the closed vocabulary and forbid the request at the top.
  const text = loadBatchingGuidance()
  assert.match(text, /## Sandbox permissions/, 'the shipped lesson carries the sandbox rules')
  assert.match(text, /accepts only `workspace-write` or `danger-full-access`/, 'the vocabulary is closed')
  assert.match(text, /Never invent a tier name/, 'inventing a value is called out')
  assert.match(text, /\*\*danger-full-access\*\*: the widest tier\. Never send `sandbox_permissions` or/, 'full access forbids the request')
})

await test('a reported sandbox mode keeps only its own tier', () => {
  const text = loadBatchingGuidance()
  const full = renderBatchingGuidance(text, { loader: true, resident: [], loadable: ['ops_read_files'], sandbox: 'danger-full-access', outputMode: 'return' })
  assert.match(full, /## Sandbox permissions - current mode: danger-full-access/)
  assert.match(full, /widest tier: never send `sandbox_permissions` or/)
  assert.equal(full.includes('**read-only**'), false, 'inactive tiers are not primed')
  const readOnly = renderBatchingGuidance(text, { loader: true, resident: [], loadable: ['ops_read_files'], sandbox: 'read-only', outputMode: 'return' })
  assert.match(readOnly, /## Sandbox permissions - current mode: read-only/)
  assert.match(readOnly, /To write, send/)
  assert.equal(readOnly.includes('**danger-full-access**'), false, 'inactive tiers are gone here too')
  const workspace = renderBatchingGuidance(text, { loader: true, resident: [], loadable: ['ops_read_files'], sandbox: 'workspace-write', outputMode: 'return' })
  assert.match(workspace, /## Sandbox permissions - current mode: workspace-write/)
  assert.match(workspace, /leave the workspace/)
  assert.equal(workspace.includes('**read-only**'), false)
  // Substituting one section must not disturb the rest of the lesson.
  for (const rendered of [full, readOnly, workspace]) {
    assert.ok(rendered.includes('## Step 0 - the plan line'), 'the rest of the lesson survives')
    assert.ok(rendered.includes('## Common mistakes'), 'the closing table survives')
    assert.ok(rendered.includes('## Trajectory 4 - paging'), 'the trajectories survive')
  }
})

await test('a loader-less scope keeps the sandbox tier and drops the load step together', () => {
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_glob'], loadable: [], sandbox: 'read-only', outputMode: 'return' })
  assert.match(rendered, /## Sandbox permissions - current mode: read-only/)
  assert.equal(rendered.includes('ops_load_sdk'), false, 'the load step is still gone')
  assert.ok(rendered.includes('ops_glob'), 'the published surface is still listed')
})

await test('a narrow loader pool never demonstrates an unavailable reader or load argument', () => {
  for (const resident of [[], ['ops_inspect_local_file']]) {
    const lesson = renderBatchingGuidance(loadBatchingGuidance(), {
      loader: true, resident, loadable: ['ops_stat'], sandbox: 'read-only',
    })
    const step = lesson.split(LOAD_SECTION_HEADING)[1].split('## ')[0]
    assert.doesNotMatch(step, /"glob"|"read_files"/)
    assert.match(step, /ops_stat/)
    if (resident.length === 0) assert.doesNotMatch(step, /ops_inspect_local_file/)
  }
})

await test('the exact-path example follows its own batching advice', () => {
  const lesson = renderBatchingGuidance(loadBatchingGuidance(), {
    loader: false, resident: ['ops_inspect_local_file'], loadable: [],
  })
  const example = lesson.match(/```ts\n(\/\/ plan: read the manifest head[\s\S]*?)```/u)?.[1]
  assert.ok(example)
  assert.deepEqual(violationsOf(analyzeProgram(example)), { plan: false, bypass: false, shape: false })
})

await test('trajectories use only the tools the current surface can reach', () => {
  const text = loadBatchingGuidance()
  const narrow = renderBatchingGuidance(text, {
    loader: false, resident: ['ops_inspect_local_file'], loadable: ['ops_read_files', 'ops_edit_file'],
  })
  assert.deepEqual([...narrow.matchAll(/tools\.(ops_\w+)\(/gu)].map(match => match[1]), ['ops_inspect_local_file'])
  assert.match(narrow, /## Common mistakes/)
  assert.doesNotMatch(narrow, /ops_(?:glob|grep|read_files|edit_file|stat)\b/)

  const readOnly = renderBatchingGuidance(text, {
    loader: true, resident: ['ops_inspect_local_file'],
    loadable: ['ops_glob', 'ops_grep', 'ops_read_files', 'ops_stat'], sandbox: 'read-only',
  })
  assert.match(readOnly, /## Trajectory 4 - paging/)
  assert.doesNotMatch(readOnly, /ops_edit_file/)

  const residentReads = renderBatchingGuidance(text, {
    loader: false, resident: ['ops_read_files'], loadable: [], sandbox: 'read-only',
  })
  assert.match(residentReads, /## Trajectory 4 - paging/)
  assert.doesNotMatch(residentReads, /tools\.ops_(?:glob|grep|stat|edit_file)\(/)
})

await test('a drifted sandbox anchor inserts the tier instead of silently dropping it', () => {
  const drifted = '# Batch tool calls\n\nintro\n## Step 0 - the plan line\nbody\n'
  const out = renderBatchingGuidance(drifted, { loader: true, resident: [], loadable: ['ops_read_files'], sandbox: 'danger-full-access', outputMode: 'return' })
  assert.match(out, /## Sandbox permissions - current mode: danger-full-access/)
  assert.ok(out.includes('## Step 0 - the plan line'), 'the following section survives')
  assert.ok(out.startsWith('# Batch tool calls'), 'the H1 stays first')
})

await test('a loader-less scope is never taught to load', () => {
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_glob', 'ops_grep'], loadable: [], outputMode: 'return' })
  // The defect this guards: the lesson named a call that cannot succeed in this scope.
  assert.equal(rendered.includes('ops_load_sdk'), false, 'the unreachable loader is gone')
  assert.equal(rendered.includes(LOAD_SECTION_HEADING), false, 'the load section is replaced')
  // The Step 1 prose taught the same entry without naming the loader tool, so its
  // wording must not survive beside a section that says there is no loader.
  assert.equal(rendered.includes('SDK loading'), false, 'the Step 1 load prose is gone')
  assert.equal(rendered.includes('separate program'), false, 'no load entry is advertised')
  assert.ok(rendered.includes('Run independent calls under Promise.all'), 'the shared split lesson survives')
  assert.ok(rendered.includes('## Step 3 - call what is published'), 'the step that remains is named')
  assert.ok(rendered.includes('ops_glob') && rendered.includes('ops_grep'), 'the resident names are listed instead')
  // Everything shared with the loader path survives verbatim: the lesson is not truncated.
  for (const kept of ['# Batch tool calls', '## Step 1 - split by dependency', '## Step 2 - reconcile', '## Common mistakes', '// plan:']) {
    assert.ok(rendered.includes(kept), kept)
  }
})

await test('a scope that publishes nothing says so', () => {
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: [], outputMode: 'return' })
  assert.equal(rendered.includes('ops_load_sdk'), false)
  assert.ok(rendered.includes('publishes no OPS API and no loader'), 'the empty surface is stated')
  assert.equal(rendered.includes('## Step 3 - call what is published'), false, 'no resident list is invented')
})

await test('the replacement survives a resident list that names the loader', () => {
  // The list is generated after the filter, so the filter can never eat it.
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_load_sdk', 'ops_glob'], loadable: [], outputMode: 'return' })
  assert.ok(rendered.includes('ops_load_sdk') && rendered.includes('ops_glob'), 'the list is rendered whole')
})

await test('a drifted file keeps its structure when the anchor is gone', () => {
  const drifted = '# Batch tool calls\n\nintro\n## Step 1 - split by dependency\nbody mentions ops_load_sdk once\n'
  const out = renderBatchingGuidance(drifted, { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'return' })
  assert.ok(out.startsWith('# Batch tool calls'), 'the H1 stays first')
  assert.ok(out.indexOf('call what is published') < out.indexOf('## Step 1'), 'the step precedes the first section')
  assert.equal(out.includes('ops_load_sdk'), false, 'no unreachable mention survives')
})

await test('a renamed load section does not survive beside its replacement', () => {
  // A drifted file keeps the old lesson under a different heading; two contradicting
  // Step 3 sections would teach both loading and direct calls.
  const drifted = '# Batch tool calls\n\nintro\n## Step 3 - loading tools\nload prose here\n## Step 1 - split\nbody\n'
  const out = renderBatchingGuidance(drifted, { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'return' })
  assert.equal((out.match(/## Step 3/g) ?? []).length, 1, 'exactly one Step 3 remains')
  assert.equal(out.includes('load prose here'), false, 'the old load section is dropped')
  assert.ok(out.startsWith('# Batch tool calls'), 'the H1 stays first')
})

await test('a fenced example that teaches loading is dropped whole', () => {
  // Deleting one line inside a fence would leave a half example that calls a name the
  // scope cannot reach, so the whole block goes with it.
  const drifted = '# Batch tool calls\n\nintro\n```js\nconst sdk = await tools.ops_load_sdk({ tools: ["edit_file"] })\nawait sdk.ops_edit_file({ path: "a" })\n```\n## Step 1 - split\nbody\n'
  const out = renderBatchingGuidance(drifted, { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'return' })
  assert.equal(out.includes('sdk.ops_edit_file'), false, 'the dangling call does not survive')
  assert.equal(out.includes('ops_load_sdk'), false, 'the load call does not survive')
  assert.equal((out.match(/```/g) ?? []).length, 0, 'no half-open fence is left behind')
})

await test('only a heading that means loading loses its section', () => {
  // A substring match would swallow "Payload" and drop a valid section with it.
  const drifted = '# Batch tool calls\n## Payload budget\nkeep me\n## Step 3 - loading tools\nload prose\n'
  const out = renderBatchingGuidance(drifted, { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'return' })
  assert.ok(out.includes('## Payload budget'), 'the ordinary section survives')
  assert.ok(out.includes('keep me'), 'its body survives too')
  assert.equal(out.includes('load prose'), false, 'the load section still goes')
})

await test('a heading inside a fence is example text, not a boundary', () => {
  // The fenced line must not cut the load section short, or half of it survives.
  const drifted = '# Batch tool calls\n## Step 3 - load before you call\nprose one\n```\n## not a heading\n```\nprose two\n## Trajectory 1 - next\nbody\n'
  const out = renderBatchingGuidance(drifted, { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'return' })
  assert.equal(out.includes('prose two'), false, 'the whole section is replaced')
  assert.ok(out.includes('## Trajectory 1 - next'), 'the next real section is kept')
})

await test('a fenced copy of the heading is not the anchor', () => {
  // Taking the quoted line for the anchor would slice the document inside the fence.
  const drifted = '# Batch tool calls\n```\n## Step 3 - load before you call\n```\nreal prose\n'
  const out = renderBatchingGuidance(drifted, { loader: false, resident: ['ops_glob'], loadable: [], outputMode: 'return' })
  assert.ok(out.includes('real prose'), 'the real body survives the fallback')
  assert.ok(out.startsWith('# Batch tool calls'), 'the H1 stays first')
})

await test('the shipped file still carries the anchors the renderer rewrites', () => {
  // The loader-less rendering edits prose by anchor: moving either one must fail here, not at runtime.
  const lines = loadBatchingGuidance().split('\n')
  assert.ok(lines.some(line => line.trim() === LOAD_SECTION_HEADING), 'the load heading is present')
  assert.ok(lines.some(line => line.trim() === SANDBOX_SECTION_HEADING), 'the sandbox heading is present')
  assert.ok(lines.some(line => line.startsWith(LOAD_TABLE_ROW_PREFIX)), 'the load row is present')
  // The Step 1 prose must sit on its own line, or the prose filter would cut a shared
  // line short and leave the split lesson truncated.
  assert.ok(lines.some(line => line.startsWith(LOAD_PROSE_ANCHOR)), 'the load prose is a whole line')
})

await test('a loader-less scope whose only file API is inspect states the paths it needs', () => {
  // The acceptance case: with no loader, no listing and no search, a directory cannot be
  // probed, so the lesson must say where the paths come from instead of letting the model
  // spend a round trip on a call that cannot succeed.
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_inspect_local_file', 'ops_stat'], loadable: [], outputMode: 'return' })
  assert.ok(rendered.includes('ops_inspect_local_file'), 'the resident reader is listed')
  assert.match(rendered, /rejects directories/, 'the directory rejection is stated')
  assert.match(rendered, /concrete file paths/, 'the exact-path requirement is stated')
  assert.equal(rendered.includes('ops_load_sdk'), false, 'the loader stays gone')
})

await test('the path statement stays silent while a listing or search API is published', () => {
  // A scope that can list or search discovers paths itself; the caveat would read as noise.
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_glob', 'ops_inspect_local_file'], loadable: [], outputMode: 'return' })
  assert.doesNotMatch(rendered, /rejects directories/, 'a scope that can list needs no caveat')
  assert.ok(rendered.includes('ops_glob') && rendered.includes('ops_inspect_local_file'), 'the published pair is listed')
})

await test('a scope with the directory API is taught to choose a tool, not to load one', () => {
  // The ops-ptc preset publishes the JSON directory instead of a loader, so its Step 3
  // must name the directory APIs. This is the PR's only new model-facing branch, and it
  // shipped without an assertion: reverting it left every other suite green.
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_discover_tool', 'ops_tool_info'], loadable: [], outputMode: 'return' })
  assert.ok(rendered.includes('## Step 3 - choose a tool'), 'the directory step is rendered')
  assert.ok(rendered.includes('ops_discover_tool'), 'the search API is named')
  assert.ok(rendered.includes('ops_tool_info'), 'the description API is named')
  // Exactly one Step 3 may survive: two of them would teach a search step and a direct
  // call at once, and the model would have no rule for choosing between them.
  assert.equal(rendered.includes('## Step 3 - call what is published'), false, 'the direct-call step is not rendered')
  assert.equal(rendered.includes('## Step 3 - what this scope publishes'), false, 'the empty-surface step is not rendered')
  assert.equal(rendered.includes('ops_load_sdk'), false, 'the loader stays unreachable')
})

await test('a scope without the directory API is never told to choose a tool', () => {
  // The reverse direction: an ordinary resident-only scope must not advertise a search
  // step it cannot take, or the model spends a round trip on an unpublished call.
  const rendered = renderBatchingGuidance(loadBatchingGuidance(), { loader: false, resident: ['ops_glob', 'ops_grep'], loadable: [], outputMode: 'return' })
  assert.equal(rendered.includes('choose a tool'), false, 'no directory step without the directory API')
  assert.ok(rendered.includes('## Step 3 - call what is published'), 'the direct-call step is rendered instead')
})

report('batching-guidance')
