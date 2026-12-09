/** Current component routing: advertise only tools actually visible to the model. */
import * as policy from '../lib/policy.js'
import { BASH_TOOL, FILE_TOOLS, TOOLING_SECTION, HOST_SHELL_SECTION,
  TOOL_PREFIX, publicToolName, renderToolingPolicy, renderHostShellPolicy,
  ladderLevels, hostShellRefusal, hostShellEnforcement } from '../lib/policy.js'
import { assert, report, test } from './lib/harness.mjs'
const files = FILE_TOOLS.map(publicToolName)
// The tools the removed FastCtx background component used to publish.
const removed = ['ops_run', 'ops_run_background', 'ops_job_output', 'ops_job_list', 'ops_job_kill']
await test('an empty registry produces no tooling guidance', () => {
  assert.equal(renderToolingPolicy({ published: [] }), '')
})
await test('file guidance names exactly the available file tools', () => {
  const text = renderToolingPolicy({ published: files, shellComponent: false })
  assert.match(text, /^# Repository file tools/)
  for (const name of files) assert.ok(text.includes(name))
  for (const name of [BASH_TOOL, ...removed, 'PowerShell 7']) assert.equal(text.includes(name), false)
  assert.match(text, /Single-file tools use `path`/)
  assert.equal(text.includes(publicToolName('result')), false, 'a hidden pager is not advertised')
  const pager = renderToolingPolicy({ published: [publicToolName('result')] })
  assert.match(pager, /Page \/ release owned result references/)
  assert.equal(text.includes('Legacy ops_* file paths are absolute'), false)
  assert.equal(text.includes('FastCtx’s own session cwd'), false)
  assert.match(text, /do not switch to a shell workaround/)
  assert.doesNotMatch(text, /pass only declared fields/, 'strict fields are declared by schemas')
})
await test('each discovered file capability has routing only while it is visible', () => {
  for (const visible of files) {
    const text = renderToolingPolicy({ published: [visible] })
    assert.ok(text.includes(visible), visible)
    for (const hidden of files.filter(name => name !== visible)) assert.equal(text.includes(hidden), false, hidden)
  }
})
await test('routing keeps path and recovery rules without repeating tool schemas (#817)', () => {
  const text = renderToolingPolicy({ published: files, shellComponent: false })
  assert.doesNotMatch(text, /ARRAYS? of globs|ops_grep has no|ops_replace `pattern`|aggregate file\/match totals/)
  assert.match(text, /Single-file tools use `path`, resolved relative to the current DSH session cwd/)
  assert.match(text, /destination `to` uses the same session cwd base/)
  assert.doesNotMatch(text, /ops file tools never throw|Published searches exclude|accepts the original reference root/)
  assert.match(text, /Follow error.nextAction/)
  assert.match(text, /inspect postconditions/)
  assert.doesNotMatch(text, /Windows preserves|Edit hunks/, 'mutation contracts belong to tool descriptions')
  const globOnly = renderToolingPolicy({ published: [publicToolName('glob')], shellComponent: false })
  assert.equal(globOnly.includes('ops_grep') || globOnly.includes('ops_replace'), false)
  const bash = renderToolingPolicy({ published: [BASH_TOOL] })
  assert.doesNotMatch(bash, /requires description|failure\.code|foreground, background|script_path/)
  assert.equal(bash.includes('never throw'), false, 'no file-tool contract without file tools')
})
await test('partial tool availability never advertises missing tools', () => {
  const text = renderToolingPolicy({ published: [files[0]] })
  assert.ok(text.includes(files[0]))
  for (const name of files.slice(1)) assert.equal(text.includes(name), false)
})
await test('resident-only routing omits unavailable operation hints and includes discovery only when published', () => {
  const reader = renderToolingPolicy({ published: [publicToolName('read_files')], shellComponent: false })
  for (const text of ['glob', 'grep', 'copy/move', 'ops_stat', 'ops_discover_tools']) assert.equal(reader.includes(text), false)
  const discovery = renderToolingPolicy({ published: [publicToolName('discover_tools')], shellComponent: false })
  assert.ok(discovery.includes(publicToolName('discover_tools')))
  assert.match(discovery, /next model step/)
  assert.match(discovery, /^# On-demand tools\n/)
  assert.equal(discovery.includes('# Repository file tools'), false)
  for (const name of files) assert.equal(discovery.includes(name), false)
})
// #408: the document readers are only reachable through discovery, so the only routing
// sentence a model sees before selecting them has to state the document case it can
// evaluate, and has to concede Office authoring to the host skill that competes for it.
// Naming formats rather than tools keeps an unpublished reader unadvertised.
await test('discovery routing names the document case and the Office-authoring boundary (#408)', () => {
  const text = renderToolingPolicy({ published: [publicToolName('discover_tools')], shellComponent: false })
  assert.match(text, /- Discover a capability when a task needs a reader for a `\.pdf`, `\.docx`, `\.csv` or `\.tsv` file whose reader is absent from the tool table;/)
  assert.match(text, /next model step and performs no file action/)
  assert.match(text, /Creating, editing, rendering or exporting Office documents belongs to the host office skill, and a document read that fails falls back to it rather than retrying the reader/)
  for (const name of ['ops_read_pdf', 'ops_read_docx', 'ops_read_table']) assert.equal(text.includes(name), false, `${name} is a format example, never an advertisement`)
  // The document case exists only where discovery itself is published.
  const residentOnly = renderToolingPolicy({ published: [publicToolName('read_files')], shellComponent: false })
  assert.equal(residentOnly.includes('.pdf'), false)
  assert.equal(residentOnly.includes('office skill'), false)
})
// #1133: the discovery section reuses this renderer, so a shared pool would print the
// file-tool heading twice. The caller pins its own heading; a derived heading stays the
// default when the pool really is the resident file table.
await test('an explicit heading replaces the derived one and leaves the table intact (#1133)', () => {
  const shared = [publicToolName('discover_tools'), publicToolName('read_pdf')]
  assert.match(renderToolingPolicy({ published: shared, shellComponent: false }), /^# Repository file tools\n/)
  const discovery = renderToolingPolicy({ published: shared, shellComponent: false, heading: '# On-demand tools' })
  assert.match(discovery, /^# On-demand tools\n/)
  assert.equal(discovery.includes('# Repository file tools'), false)
  assert.match(discovery, /Read supported PDF text-layer pages/, 'only the heading changes')
  assert.match(renderToolingPolicy({ published: shared, shellComponent: false, heading: '   ' }), /^# Repository file tools\n/,
    'a blank override falls back to the derived heading')
})
await test('shell routing prefers bash and leaves PowerShell ownership with the host', () => {
  const text = renderToolingPolicy({ published: [BASH_TOOL, 'pwsh'] })
  assert.match(text, new RegExp(`^# Bash command execution: ${BASH_TOOL}`))
  assert.match(text, /pwsh \(host PowerShell\)/)
  const bashOnly = renderToolingPolicy({ published: [BASH_TOOL] })
  assert.match(bashOnly, /No host pwsh tool is visible/)
  assert.doesNotMatch(bashOnly, /host PowerShell|pwsh \(/)
  assert.match(text, /Fix ops_bash errors in ops_bash; do not mix shell syntax/i)
  assert.doesNotMatch(text, /longer than about 1 KB/, 'script guidance has one owner in the Bash section')
  assert.equal(renderToolingPolicy({ published: ['pwsh'] }).includes('bundled PowerShell'), false)
  assert.equal(renderToolingPolicy({ published: ['pwsh'], shellComponent: false }), '')
})
// #298: the model called `bash` 15 times in one session and got `unknown tool`
// each time, because the prompt named the shell `bash` while the registry only
// publishes `ops_bash`. `\bbash\b` cannot match `ops_bash` — an underscore is a
// word character — so a match here is a bare name the registry never publishes.
await test('the tooling policy never names a shell the registry does not publish', () => {
  const text = renderToolingPolicy({ published: [BASH_TOOL, 'pwsh'], extraGuidance: '' })
  assert.match(text, /Fix ops_bash errors in ops_bash; do not mix shell syntax/i)
  assert.doesNotMatch(text, /\|\s*bash\s*\|/i, 'prompt must name the published ops_bash tool, not a bare tool name')
  // Without the shell published, nothing names a shell at all.
  const fileOnly = renderToolingPolicy({ published: files, shellComponent: false })
  assert.equal(/\bbash\b/i.test(fileOnly), false)
})
await test('the removed background tools are never advertised, even if a registry still lists them', () => {
  assert.equal(renderToolingPolicy({ published: removed, shellComponent: false }), '')
  const mixed = renderToolingPolicy({ published: [...files, BASH_TOOL, ...removed] })
  for (const name of removed) assert.equal(mixed.includes(name), false, `${name} is not advertised`)
  assert.equal(mixed.includes('job IDs'), false)
  for (const name of ['BACKGROUND_TOOLS', 'SHELL_TOOLS']) assert.equal(name in policy, false, `${name} is no longer exported`)
})
await test('levels are registry facts, never just resolved executables', () => {
  assert.deepEqual(ladderLevels({ published: [], pwsh: true }), { files: false, bash: false, pwsh: false })
  assert.deepEqual(ladderLevels({ published: [files[0], BASH_TOOL, 'pwsh'], pwsh: true }),
    { files: true, bash: true, pwsh: true })
})
await test('deployment guidance is appended and transport vocabulary stays hidden', () => {
  const text = renderToolingPolicy({ published: files, extraGuidance: 'Never edit vendor/.' })
  assert.ok(text.endsWith('Never edit vendor/.'))
  assert.equal(text.includes('mcp__'), false)
  assert.equal(TOOL_PREFIX, 'ops_')
  assert.equal(BASH_TOOL, publicToolName('bash'))
})
// #1085: the image reader stays host-owned (#728, #960), so `published` can never carry
// it. It is routed from the assembly's admission list instead, and disambiguated only
// where a text reader exists to confuse it with.
await test('the host image reader is advertised only while the step admits it (#1085)', () => {
  const text = renderToolingPolicy({ published: files, hosted: ['read_image'], shellComponent: false })
  assert.match(text, /^\| Images \| read_image \(host\) \|$/m)
  assert.match(text, /^- `read_image` reads images only\.$/m)
  const disambiguation = text.split('\n').find(line => line.includes('`read_image`'))
  assert.doesNotMatch(disambiguation, /ops_inspect_local_file/, 'the replacement note owns the text-reader reminder')
  // Registered but unadmitted is the state that produced #1085: never advertise it.
  assert.equal(renderToolingPolicy({ published: files, shellComponent: false }).includes('read_image'), false)
  // Without a text reader there is nothing to disambiguate, but the row still routes it.
  const alone = renderToolingPolicy({ published: [publicToolName('glob')], hosted: ['read_image'], shellComponent: false })
  assert.match(alone, /^\| Images \| read_image \(host\) \|$/m)
  assert.equal(alone.includes('reads images only'), false)
  assert.match(renderToolingPolicy({ published: [], hosted: ['read_image'], shellComponent: false }), /^# Repository file tools/)
})
await test('explicit deny refuses only configured names even without ops commands', () => {
  const denied = new Set(['pwsh', 'bash'])
  for (const toolName of denied) {
    const result = hostShellRefusal({ toolName, denied })
    assert.equal(result.kind, 'deny')
    assert.match(result.reason, /operator policy change/)
  }
  for (const toolName of ['read', 'edit', BASH_TOOL]) assert.equal(hostShellRefusal({ toolName, denied }), undefined)
  for (const levels of [{}, { bash: false }, { bash: true }]) {
    assert.deepEqual(hostShellEnforcement({ shellPolicy: 'deny-host-shell', levels }), { hide: true, reason: undefined })
    assert.deepEqual(hostShellEnforcement({ shellPolicy: 'advise', levels }), { hide: false, reason: undefined })
  }
})
await test('legacy second section is retired; component section prefix stays stable', () => {
  assert.equal(renderHostShellPolicy(), '')
  assert.equal(HOST_SHELL_SECTION, 'dsh-ops:host-shell-policy')
  assert.equal(TOOLING_SECTION, 'dsh-ops:repository-tooling')
})
report('policy')
