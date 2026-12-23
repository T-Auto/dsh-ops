#!/usr/bin/env node
// Structural lint for this repository's workflows.
//
// `actionlint` is not installed on the runners this project uses, and the failure mode a CI review
// cannot see is the silent one: a workflow that stops running, or that quietly stops blocking a
// merge. These assertions are cheap, depend only on the repository's own `yaml`, and pin exactly
// the properties that branch protection and a merge queue rely on.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const rootIndex = process.argv.indexOf('--root')
if (rootIndex !== -1 && !process.argv[rootIndex + 1]) {
  console.error('check-workflows: --root requires a directory')
  process.exit(2)
}
const root = rootIndex === -1
  ? fileURLToPath(new URL('..', import.meta.url))
  : resolve(process.argv[rootIndex + 1])
if (rootIndex !== -1 && !existsSync(root)) {
  console.error(`check-workflows: fixture root does not exist: ${root}`)
  process.exit(2)
}
const dir = join(root, '.github', 'workflows')
const notes = []
const failures = []
const check = (ok, message) => (ok ? notes.push(message) : failures.push(message))

// The blocking topology, in one place. Every job in `ci.yml` must be classified here; the
// aggregate check must wait on exactly the blocking set and its failure loop must judge exactly
// that set. The obsolete Node 22.19 floor was removed: package.json declares
// `^24.22.3 || >=26.13.1`, so the old lane tested a runtime this release does not support.
const EXPECTED_BLOCKING = [
  'validate',
  'tools-trial',
  'alpha2-node-floor',
  'workflow-lint',
  'source-size',
  'rust-lint',
]
// A job that is not deterministic enough to gate a merge belongs in another workflow, not here.
const EXPECTED_NON_BLOCKING = []

const FORBIDDEN_RUNNER = /windows-(?:latest|2022|2025)/
const FORBIDDEN_HOST_PATH = /(?<![A-Za-z])C:[\\/]|C\$|\\\\localhost\\|\/\/localhost\//i
const CONTROLLED_LABELS = ['self-hosted', 'windows', 'dsh-ops-sandbox']

const asList = value => (Array.isArray(value) ? value : value === undefined ? [] : [value])
const labelsOf = runner => asList(runner).map(String)
const sameLabelSet = labels => {
  const sorted = [...labels].sort()
  return JSON.stringify(sorted) === JSON.stringify([...CONTROLLED_LABELS].sort())
}
const stepCondition = step => String(step?.if ?? '')
const isCheckout = step => /^actions\/checkout@/.test(String(step?.uses ?? ''))
const isControlledStart = step => step?.uses === './.github/actions/windows-sandbox/start'
const isControlledExec = step => step?.uses === './.github/actions/windows-sandbox/exec'
const isControlledCleanup = step => step?.uses === './.github/actions/windows-sandbox/cleanup'

// Sandbox mappings are relative to the VM run root. Step scripts run with the repository checkout
// as their working root, so every imported artifact must land under `repo/` and every exported
// artifact must be produced there; the script text is checked too so a mapping cannot drift away
// from the directory the script actually reads or writes.
function parseMappingLines(raw, name, stepName) {
  const text = String(raw ?? '').trim()
  if (!text) return []
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const equals = line.indexOf('=')
    check(equals > 0 && equals < line.length - 1,
      `${stepName}: ${name} must be source=destination (got: ${line})`)
    if (equals <= 0 || equals >= line.length - 1) return null
    const source = line.slice(0, equals).replace(/\\/g, '/')
    const destination = line.slice(equals + 1).replace(/\\/g, '/')
    for (const [label, value] of [['source', source], ['destination', destination]]) {
      check(value.length > 0 && !value.startsWith('/') && !/^[A-Za-z]:/.test(value) && !value.split('/').includes('..'),
        `${stepName}: ${name} ${label} must stay relative to its controlled root (got: ${value})`)
    }
    return { source, destination }
  }).filter(Boolean)
}

function walkKeys(value, key, hits) {
  if (Array.isArray(value)) {
    for (const item of value) walkKeys(item, key, hits)
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) {
      if (name === key) hits.push(child)
      walkKeys(child, key, hits)
    }
  }
}
const continueOnErrorHits = doc => {
  const hits = []
  walkKeys(doc, 'continue-on-error', hits)
  return hits
}

const readText = relative => {
  const file = join(root, relative)
  return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : ''
}
function listFiles(directory) {
  if (!existsSync(directory)) return []
  const result = []
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry)
    if (statSync(full).isDirectory()) result.push(...listFiles(full))
    else result.push(full)
  }
  return result
}

// These entry points import generated lib modules. A fresh checkout must build before
// reaching them; the release gate and verify commands perform that build themselves. Windows
// commands live in checked-in step scripts executed through the sandbox exec action, so their
// lines participate in the same ordering check.
function stepLines(step) {
  const lines = String(step?.run ?? '').split(/\r?\n/)
  if (isControlledExec(step)) {
    const script = String(step?.with?.script ?? '')
    if (script) lines.push(...readText(script).split(/\r?\n/))
  }
  return lines
}
function checkPluginBuild(file, jobs, ids) {
  for (const id of ids) {
    const commands = (jobs[id]?.steps ?? []).flatMap(stepLines)
    let built = false
    const premature = []
    for (const command of commands) {
      if (/npm(?:\.cmd)?\s+run\s+(?:build|verify(?::release)?)(?:\s|$)/.test(command)
          || /node(?:\.exe)?\s+scripts\/verify-gate\.mjs(?:\s|$)/.test(command)) built = true
      const consumesPlugin = /node(?:\.exe)?\s+(?:bin\/|scripts\/(?:tools-trial|validate-manifest|build-platform-packages)\.mjs|test\/run\.mjs)|npm(?:\.cmd)?\s+run\s+(?:build:|stage:|check:ptc-runtime|validate:manifest)/.test(command)
      if (consumesPlugin && !built) premature.push(command.trim())
    }
    check(built, `${file}: job ${id} builds the plugin directly or through verification`)
    check(premature.length === 0, `${file}: job ${id} builds before lib consumers (${premature.join('; ') || 'ordered'})`)
  }
}

const files = (await readdir(dir).catch(() => [])).filter((name) => /\.ya?ml$/.test(name)).sort()
check(files.length > 0, 'at least one workflow exists')

const workflows = new Map()
for (const file of files) {
  const text = await readFile(join(dir, file), 'utf8')
  let doc
  try {
    doc = parse(text)
  } catch (error) {
    check(false, `${file}: not valid YAML (${error.message})`)
    continue
  }
  workflows.set(file, { doc, text })
  check(doc !== null && typeof doc === 'object', `${file}: parses to a mapping`)
  check(doc?.on !== undefined, `${file}: declares triggers`)
  const jobs = doc?.jobs
  check(jobs && typeof jobs === 'object' && Object.keys(jobs).length > 0, `${file}: declares jobs`)
  check(doc?.permissions !== undefined, `${file}: declares top-level permissions`)
  check(!/permissions:\s*write-all/.test(text), `${file}: does not ask for write-all`)
  // `pull_request_target` runs a fork's code with this repository's token: nothing here needs it.
  check(!/\bpull_request_target\b/.test(text), `${file}: does not use pull_request_target`)
  for (const [id, job] of Object.entries(jobs ?? {})) {
    check(job?.['runs-on'] !== undefined, `${file}: job ${id} declares runs-on`)
    check(job?.['timeout-minutes'] !== undefined, `${file}: job ${id} bounds its runtime`)
  }
}

// One toolchain version, stated once: `native/rust-toolchain.toml` is the source. Workflows never
// name a version; they install Rust through the setup action, which reads the channel from that
// file. A hand-written `rustup toolchain install` or `cargo +<version>` is how the copies drifted.
const toolchain = readText('native/rust-toolchain.toml')
const channel = /channel\s*=\s*"([^"]+)"/.exec(toolchain)?.[1]
check(channel !== undefined, 'native/rust-toolchain.toml pins a channel')
check(/"rustfmt"/.test(toolchain) && /"clippy"/.test(toolchain), 'native/rust-toolchain.toml installs rustfmt and clippy')
const setupPath = join('.github', 'actions', 'setup', 'action.yml')
const setupText = readText(setupPath)
let setup
try { setup = parse(setupText) } catch (error) { check(false, `${setupPath}: not valid YAML (${error.message})`) }
const setupRuns = (setup?.runs?.steps ?? []).map(step => String(step.run ?? '')).join('\n')
check(setup?.runs?.using === 'composite', `${setupPath}: is a composite action`)
check(/native\/rust-toolchain\.toml/.test(setupRuns) && channel !== undefined && !setupText.includes(channel),
  `${setupPath}: reads the Rust channel from native/rust-toolchain.toml and never spells the version`)
check(setup?.inputs?.['rust-targets'] !== undefined, `${setupPath}: owns the rust-targets input instead of workflows running rustup`)
for (const [file, { text }] of workflows) {
  check(!/rustup toolchain install/.test(text), `${file}: installs Rust through the setup action, not rustup directly`)
  check(!/rustup target add/.test(text), `${file}: installs Rust targets through the setup action, not rustup directly`)
  check(!/cargo \+\d/.test(text), `${file}: does not pin a cargo version by hand`)
  check(!FORBIDDEN_RUNNER.test(text), `${file}: no hosted Windows runner label is allowed anywhere in the workflow`)
  check(!FORBIDDEN_HOST_PATH.test(text), `${file}: no host system drive, administrative share or localhost C$ path`)
  check(!/failure\s*\(\s*\)/.test(text), `${file}: no failure() branch that could fall back to the host`)
}
// The cache is where a wrong key silently serves the wrong bytes, so its shape is pinned. The
// property that matters most is that the saving and the restore-only step agree on everything but
// their action and condition: if they drift, pull requests silently miss what `main` saved.
const cacheSteps = (setup?.runs?.steps ?? []).filter(step => /^actions\/cache(\/restore)?@/.test(String(step.uses ?? '')))
const saver = cacheSteps.find(step => /^actions\/cache@/.test(step.uses))
const restorer = cacheSteps.find(step => /^actions\/cache\/restore@/.test(step.uses))
check(cacheSteps.length === 2 && saver !== undefined && restorer !== undefined, `${setupPath}: has exactly one saving and one restore-only cache step`)
check(JSON.stringify(saver?.with) === JSON.stringify(restorer?.with), `${setupPath}: the saving and the restore-only step use the same path, key and restore-keys`)
check(/github\.event_name == 'push'/.test(saver?.if) && /github\.event_name != 'push'/.test(restorer?.if),
  `${setupPath}: only a push saves the cache; every other event restores without writing`)
check(/github\.job/.test(saver?.with?.key) && /runner\.os/.test(saver?.with?.key) && /runner\.arch/.test(saver?.with?.key),
  `${setupPath}: the cache key is scoped by job, OS and architecture`)
const prefixHash = "${{ hashFiles('native/rust-toolchain.toml', '.github/actions/setup/action.yml') }}"
check(String(saver?.with?.key).endsWith(`${prefixHash}-\${{ hashFiles('native/Cargo.lock') }}`)
  && String(saver?.with?.['restore-keys']).trim().endsWith(`${prefixHash}-`)
  && !String(saver?.with?.['restore-keys']).includes('Cargo.lock'),
  `${setupPath}: the toolchain and this action are in the fixed key prefix; only the lockfile may fall back`)
// Workspace artifacts are rebuilt after every checkout, so storing them is dead weight. The
// exclusions match crate names by prefix, so every local crate must fall under one of them.
const excluded = ['incremental', '.fingerprint/ops-*', '.fingerprint/dsh-ops-*', 'deps/ops_*', 'deps/libops_*', 'deps/dsh_ops*', 'deps/libdsh_ops*']
const missing = excluded.filter(pattern => !String(saver?.with?.path).includes(`!native/target/**/${pattern}`))
check(missing.length === 0, `${setupPath}: the cache excludes incremental state and workspace artifacts (missing: ${missing.join(', ') || 'none'})`)
const lock = readText('native/Cargo.lock')
const localCrates = [...lock.matchAll(/name = "((?:dsh-)?ops[^"]*)"/g)].map(match => match[1])
const strays = localCrates.filter(name => !/^(dsh-)?ops-/.test(name) && name !== 'ops')
check(localCrates.length > 0 && strays.length === 0,
  `native/Cargo.lock: every local crate matches a cache exclusion prefix (ops-*, dsh-ops-*; outside: ${strays.join(', ') || 'none'})`)

// The Windows isolation boundary is structural: a Windows job may only run trusted host
// orchestration around the controlled sandbox actions, and every build/test/package command must
// execute inside the VM. These checks reject host execution, unisolated setup, hosted fallback,
// skipped cleanup, cleanup that masks failures, and missing phase wiring.
function checkWindowsJob(file, id, job) {
  const matrixLegs = job?.strategy?.matrix?.include
  const hasMatrix = Array.isArray(matrixLegs) && matrixLegs.length > 0
  const windowsLegs = hasMatrix
    ? matrixLegs.filter(leg => leg?.target === 'win32-x64' || labelsOf(leg?.runner).some(label => /windows/i.test(label)))
    : []
  const directLabels = labelsOf(job?.['runs-on'])
  const directWindows = !hasMatrix && directLabels.some(label => /windows/i.test(label) || label === 'dsh-ops-sandbox')
  const isWindowsJob = directWindows || windowsLegs.length > 0
  if (!isWindowsJob) return
  const label = `${file}: job ${id}`
  const matrixWindows = windowsLegs.length > 0
  if (matrixWindows) {
    for (const leg of windowsLegs) {
      check(sameLabelSet(labelsOf(leg?.runner)),
        `${label}: Windows matrix leg must use exactly [self-hosted, windows, dsh-ops-sandbox] (has: ${labelsOf(leg?.runner).join(', ') || 'none'})`)
    }
    for (const leg of matrixLegs) {
      if (!windowsLegs.includes(leg) && labelsOf(leg?.runner).some(value => /windows/i.test(value))) {
        check(false, `${label}: non-Windows matrix leg names a Windows runner`)
      }
    }
  } else {
    check(sameLabelSet(directLabels),
      `${label}: Windows job must use exactly [self-hosted, windows, dsh-ops-sandbox] (has: ${directLabels.join(', ') || 'none'})`)
  }
  const steps = job?.steps ?? []
  const windowsSteps = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => {
      if (!matrixWindows) return true
      const condition = stepCondition(step)
      if (/matrix\.target\s*==\s*'win32-x64'/.test(condition)) return true
      return !/matrix\.target/.test(condition)
    })
  check(windowsSteps.length > 0, `${label}: has Windows steps`)
  const startIndex = windowsSteps.findIndex(({ step }) => isControlledStart(step))
  check(startIndex !== -1, `${label}: starts the isolated sandbox`)
  if (startIndex !== -1) {
    const before = windowsSteps.slice(0, startIndex).map(({ step }) => step)
    check(before.every(step => isCheckout(step)),
      `${label}: only actions/checkout may precede the sandbox start on the Windows path`)
  }
  const starts = windowsSteps.filter(({ step }) => isControlledStart(step))
  const execs = windowsSteps.filter(({ step }) => isControlledExec(step))
  const cleanups = windowsSteps.filter(({ step }) => isControlledCleanup(step))
  check(starts.length === 1, `${label}: has exactly one sandbox start step`)
  check(execs.length >= 1, `${label}: runs work through the sandbox exec action`)
  check(cleanups.length === 1, `${label}: has exactly one sandbox cleanup step`)
  if (starts.length === 1) {
    const { step } = starts[0]
    if (matrixWindows) check(/matrix\.target\s*==\s*'win32-x64'/.test(stepCondition(step)),
      `${label}: sandbox start is gated to the win32-x64 matrix leg`)
    check(step?.with?.snapshot === 'clean-ci', `${label}: sandbox start restores the clean-ci snapshot`)
    check(String(step?.with?.['disk-root'] ?? '').replace(/\\/g, '\\') === 'I:\\',
      `${label}: sandbox start uses the isolated I: volume`)
    check(/github\.workspace/.test(String(step?.with?.['repo-source'] ?? '')),
      `${label}: sandbox start stages the checkout as repo-source`)
    check(/github\.run_id/.test(String(step?.with?.['run-id'] ?? '')) && /github\.job/.test(String(step?.with?.['run-id'] ?? '')),
      `${label}: sandbox run-id is unique per run and job`)
  }
  const runIds = new Set()
  for (let i = 0; i < windowsSteps.length; i += 1) {
    const { step, index } = windowsSteps[i]
    const stepName = `${label} step ${String(step?.name ?? step?.uses ?? index)}`
    check(step?.['continue-on-error'] !== true, `${stepName}: Windows steps cannot opt out with continue-on-error`)
    const afterStart = startIndex !== -1 && i > startIndex
    if (isControlledStart(step)) continue
    if (isCheckout(step)) {
      check(!afterStart, `${stepName}: checkout must precede sandbox start`)
      continue
    }
    const uses = String(step?.uses ?? '')
    if (uses) {
      if (/^(?:\.\/)?\.github\/actions\/setup$/.test(uses)) {
        check(false, `${stepName}: repository setup action must not run on the Windows host; provision inside the VM`)
      } else if (isControlledExec(step)) {
        check(afterStart, `${stepName}: sandbox exec must follow sandbox start`)
        const script = String(step?.with?.script ?? '')
        check(/^\.github\/actions\/windows-sandbox\/steps\/[A-Za-z0-9._/-]+\.ps1$/.test(script),
          `${stepName}: sandbox exec runs a controlled step script`)
        check(existsSync(join(root, script)), `${stepName}: sandbox exec script exists (${script || 'missing'})`)
        if (matrixWindows) check(/matrix\.target\s*==\s*'win32-x64'/.test(stepCondition(step)),
          `${stepName}: sandbox exec is gated to the win32-x64 matrix leg`)
        check(/steps\.[A-Za-z0-9_-]+\.outputs\.vm-instance/.test(String(step?.with?.['vm-instance'] ?? '')),
          `${stepName}: sandbox exec consumes the start action's vm-instance output`)
        const runId = String(step?.with?.['run-id'] ?? '')
        check(runId.length > 0, `${stepName}: sandbox exec receives run-id`)
        if (runId) runIds.add(runId)
        const scriptText = readText(script).replace(/\\/g, '/').toLowerCase()
        for (const mapping of parseMappingLines(step?.with?.imports, 'imports', stepName)) {
          check(mapping.destination.startsWith('repo/'),
            `${stepName}: import destination must land inside the VM repo (got: ${mapping.destination}; sandbox mappings resolve against the run root)`)
          const relative = mapping.destination.slice('repo/'.length).replace(/\/+$/u, '')
          check(relative.length > 0 && scriptText.includes(relative.toLowerCase()),
            `${stepName}: import destination ${mapping.destination} must be read by ${script}`)
        }
        for (const mapping of parseMappingLines(step?.with?.exports, 'exports', stepName)) {
          check(mapping.source.startsWith('repo/'),
            `${stepName}: export source must come from inside the VM repo (got: ${mapping.source}; sandbox mappings resolve against the run root)`)
          const relative = mapping.source.slice('repo/'.length).replace(/\/+$/u, '')
          check(relative.length > 0 && scriptText.includes(relative.toLowerCase()),
            `${stepName}: export source ${mapping.source} must be produced by ${script}`)
        }
      } else if (isControlledCleanup(step)) {
        check(afterStart, `${stepName}: sandbox cleanup must follow sandbox start`)
        const condition = stepCondition(step)
        check(/always\s*\(\s*\)/.test(condition) && !/success\s*\(\s*\)/.test(condition),
          `${stepName}: sandbox cleanup must run even when earlier steps fail`)
        if (matrixWindows) check(/matrix\.target\s*==\s*'win32-x64'/.test(condition),
          `${stepName}: sandbox cleanup is gated to the win32-x64 matrix leg`)
        check(/steps\.[A-Za-z0-9_-]+\.outputs\.vm-instance/.test(String(step?.with?.['vm-instance'] ?? '')),
          `${stepName}: sandbox cleanup consumes the start action's vm-instance output`)
        const runId = String(step?.with?.['run-id'] ?? '')
        check(runId.length > 0, `${stepName}: sandbox cleanup receives run-id`)
        if (runId) runIds.add(runId)
        check(i === windowsSteps.length - 1, `${stepName}: sandbox cleanup is the last Windows step`)
      } else if (/^actions\/(?:upload-artifact|download-artifact)@/.test(uses)) {
        check(afterStart, `${stepName}: artifact transfer must follow sandbox start`)
      } else {
        check(false, `${stepName}: unapproved action on the Windows path (${uses})`)
      }
      continue
    }
    if (step?.run !== undefined) {
      check(afterStart, `${stepName}: host run step must follow sandbox start`)
      const run = String(step.run)
      check(/Invoke-Command\b[\s\S]*-VMName\b/.test(run),
        `${stepName}: Windows run steps must execute through Invoke-Command -VMName inside the VM`)
      check(/-FilePath\b/.test(run), `${stepName}: Windows run steps must pass a script file inside the VM`)
    }
  }
  check(runIds.size <= 1, `${label}: start, exec and cleanup share one run-id (found ${runIds.size})`)
  if (cleanups.length === 1) {
    const cleanup = cleanups[0]
    check(windowsSteps[windowsSteps.length - 1]?.step === cleanup.step,
      `${label}: cleanup is the final Windows step`)
  }
}

const ci = workflows.get('ci.yml')
if (!ci) {
  check(false, 'ci.yml exists')
} else {
  const triggers = ci.doc.on
  check(triggers?.push !== undefined, 'ci.yml: runs on push to the protected branch')
  check(triggers?.pull_request !== undefined, 'ci.yml: runs on pull_request before a merge')
  check(triggers?.merge_group !== undefined, 'ci.yml: runs on merge_group, so a merge queue can use it')
  for (const event of ['push']) {
    check(triggers?.[event]?.branches?.includes('release/0.4.0'), `ci.yml: ${event} includes the 0.4.0 staging branch`)
  }
  check(triggers?.pull_request?.branches === undefined && triggers?.pull_request?.['branches-ignore'] === undefined,
    'ci.yml: pull_request has no target-branch filter, including stacked PRs')
  check(triggers?.pull_request?.paths === undefined && triggers?.pull_request?.['paths-ignore'] === undefined,
    'ci.yml: pull_request has no path filter')
  check(ci.doc?.concurrency?.group === 'sandbox-${{ github.ref }}' && ci.doc?.concurrency?.['cancel-in-progress'] === false,
    'ci.yml: serializes sandbox use per ref without cancelling in-flight work')
  const jobs = ci.doc.jobs ?? {}
  checkPluginBuild('ci.yml', jobs, ['validate', 'alpha2-node-floor', 'tools-trial'])
  check(jobs['node-floor'] === undefined, 'ci.yml: the obsolete Node 22.19 floor job is removed')
  check(jobs['alpha2-node-floor']?.steps?.find(step => step.uses === './.github/actions/setup')?.with?.['node-version'] === '24.22.3',
    'ci.yml: alpha2-node-floor validates the declared Node 24.22.3 minimum')
  const alphaRuns = jobs['alpha2-node-floor']?.steps?.map(step => step.run).filter(Boolean) ?? []
  check(alphaRuns.some(run => run.includes('npm ci')), 'ci.yml: alpha2-node-floor installs locked dependencies')
  check(alphaRuns.some(run => run.includes('verify-gate.mjs --skip-install')), 'ci.yml: alpha2-node-floor runs the full functional gate')
  // Dropping a leg from the matrix would silently shrink what "green" means, so the shipped
  // targets are pinned here. Each leg also hands its own name to the gate, which refuses a runner
  // of another platform (the old standalone identity step).
  const legs = jobs.validate?.strategy?.matrix?.include ?? []
  check(JSON.stringify(legs.map(leg => leg.target).sort()) === JSON.stringify(['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64']),
    `ci.yml: validate covers exactly the four shipped targets (has: ${legs.map(leg => leg.target).join(', ') || 'none'})`)
  check(legs.every(leg => Number(leg.timeout) > 0), 'ci.yml: every validate leg bounds its own runtime')
  check(legs.find(leg => leg.target === 'linux-x64')?.worker_target === 'x86_64-unknown-linux-musl',
    'ci.yml: the Linux leg tests the musl worker that is published')
  const gateRun = (jobs.validate?.steps ?? []).map(step => String(step.run ?? '')).find(run => /verify-gate\.mjs/.test(run)) ?? ''
  check(/--target \$?\{\{ matrix\.target \}\}/.test(gateRun) || /--target \$?\{?matrix\.target/.test(gateRun),
    'ci.yml: the POSIX validate legs hand their matrix target to the gate')
  const lintJob = jobs['rust-lint'] ?? {}
  const lintSetup = (lintJob.steps ?? []).find(step => step.uses === './.github/actions/setup')
  const lintTargets = String(lintSetup?.with?.['rust-targets'] ?? '')
  check(['x86_64-pc-windows-msvc', 'aarch64-apple-darwin'].every(target => lintTargets.includes(target)),
    'ci.yml: rust-lint obtains its cross targets from the setup action')
  const lint = (lintJob.steps ?? []).map(step => String(step.run ?? '')).join('\n')
  check(['x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc', 'aarch64-apple-darwin'].every(triple => lint.includes(`--target ${triple}`)),
    'ci.yml: clippy covers the Linux, Windows and macOS code paths')
  for (const [id, job] of Object.entries(jobs)) checkWindowsJob('ci.yml', id, job)
  const entry = Object.entries(jobs).find(([, job]) => job?.name === 'CI required')
  check(entry !== undefined, 'ci.yml: exposes one aggregate check named "CI required"')
  if (entry) {
    const [id, job] = entry
    const others = Object.keys(jobs).filter((name) => name !== id)
    const classified = new Set([...EXPECTED_BLOCKING, ...EXPECTED_NON_BLOCKING])
    const unclassified = others.filter((name) => !classified.has(name))
    check(unclassified.length === 0, `ci.yml: every job is classified in EXPECTED_BLOCKING / EXPECTED_NON_BLOCKING (missing: ${unclassified.join(', ') || 'none'})`)
    const stale = [...classified].filter((name) => !others.includes(name))
    check(stale.length === 0, `ci.yml: the expected job list still exists (stale: ${stale.join(', ') || 'none'})`)
    const blocking = others.filter((name) => EXPECTED_BLOCKING.includes(name))
    const nonBlocking = others.filter((name) => EXPECTED_NON_BLOCKING.includes(name))
    const waiting = blocking.filter((name) => jobs[name]?.['continue-on-error'] === true)
    check(waiting.length === 0, `ci.yml: no blocking job sets continue-on-error (opted out: ${waiting.join(', ') || 'none'})`)
    const escaped = nonBlocking.filter((name) => jobs[name]?.['continue-on-error'] !== true)
    check(escaped.length === 0, `ci.yml: every non-blocking job sets continue-on-error: true explicitly (implicit: ${escaped.join(', ') || 'none'})`)
    const needs = [].concat(job.needs ?? [])
    check(JSON.stringify([...needs].sort()) === JSON.stringify([...EXPECTED_BLOCKING].sort()),
      `ci.yml: "CI required" waits on exactly the blocking jobs (waits on: ${needs.join(', ') || 'none'})`)
    const verdict = (job.steps ?? []).find((step) => /toJSON\(needs\)/.test(JSON.stringify(step.env ?? {})))
    check(verdict !== undefined, 'ci.yml: "CI required" reads every result from toJSON(needs), not from a separate job list')
    const verdictRun = String(verdict?.run ?? '')
    check(/all\(\.\[\]; \.result == "success"\)/.test(verdictRun),
      'ci.yml: "CI required" fails unless every result is "success" (skipped and cancelled fail too)')
    check(!/\$\{\{\s*needs\./.test(verdictRun), 'ci.yml: "CI required" never interpolates a result into the script')
    check(job.if === 'always()', 'ci.yml: "CI required" runs even when a dependency fails, so the result is reported')
  }
  const coe = continueOnErrorHits(ci.doc)
  check(coe.length === 0, `ci.yml: no continue-on-error anywhere (found ${coe.length})`)
}

// The sandbox action is the only gateway to the Windows VM. Its interface and destructive
// boundaries are pinned here so a later edit cannot quietly swap the VM for a host command.
const sandboxRoot = join('.github', 'actions', 'windows-sandbox')
const startActionPath = join(sandboxRoot, 'start', 'action.yml')
const execActionPath = join(sandboxRoot, 'exec', 'action.yml')
const cleanupActionPath = join(sandboxRoot, 'cleanup', 'action.yml')
let startAction
let execAction
let cleanupAction
try { startAction = parse(readText(startActionPath)) } catch (error) { check(false, `${startActionPath}: not valid YAML (${error.message})`) }
try { execAction = parse(readText(execActionPath)) } catch (error) { check(false, `${execActionPath}: not valid YAML (${error.message})`) }
try { cleanupAction = parse(readText(cleanupActionPath)) } catch (error) { check(false, `${cleanupActionPath}: not valid YAML (${error.message})`) }
for (const [path, action] of [[startActionPath, startAction], [execActionPath, execAction], [cleanupActionPath, cleanupAction]]) {
  check(action?.runs?.using === 'composite', `${path}: is a composite action`)
  check(continueOnErrorHits(action ?? {}).length === 0, `${path}: cannot set continue-on-error`)
}
for (const input of ['snapshot', 'run-id', 'disk-root', 'repo-source']) {
  check(startAction?.inputs?.[input] !== undefined, `${startActionPath}: declares input ${input}`)
}
check(String(startAction?.inputs?.snapshot?.default) === 'clean-ci', `${startActionPath}: default snapshot is clean-ci`)
check(/I:/.test(String(startAction?.inputs?.['disk-root']?.default)), `${startActionPath}: default disk-root is I:`)
check(startAction?.outputs?.['vm-instance'] !== undefined, `${startActionPath}: exposes the vm-instance output`)
check(/outputs\.vm-instance/.test(String(startAction?.outputs?.['vm-instance']?.value)), `${startActionPath}: output maps the start step output`)
for (const input of ['vm-instance', 'run-id', 'script']) {
  check(execAction?.inputs?.[input] !== undefined, `${execActionPath}: declares input ${input}`)
}
for (const input of ['vm-instance', 'run-id']) {
  check(cleanupAction?.inputs?.[input] !== undefined, `${cleanupActionPath}: declares input ${input}`)
}
const sandboxScripts = listFiles(join(root, sandboxRoot)).filter(file => /\.(?:ps1|ya?ml)$/.test(file))
const sandboxText = sandboxScripts.map(file => readFileSync(file, 'utf8')).join('\n')
for (const marker of ['Restore-VMSnapshot', 'Start-VM', 'Stop-VM', 'dsh-ops-ci-sandbox', 'Global\\dsh-ops-ci-sandbox-vm',
  'SANDBOX-start', 'SANDBOX-exec', 'SANDBOX-cleanup', 'Invoke-Command -VMName', '-FilePath', 'icacls', 'Copy-Item']) {
  check(sandboxText.includes(marker), `windows-sandbox: lifecycle keeps ${marker}`)
}
check(!/\bRemove-Item\b/.test(sandboxText), 'windows-sandbox: never recursively deletes a concatenated host path')
check(!/\bRemove-(?:VM|VMHardDiskDrive|VHD|VMSnapshot)\b/.test(sandboxText), 'windows-sandbox: never deletes VMs, disks or snapshots')
check(!/(?<![A-Za-z])C:[\\/]|C\$/i.test(sandboxText), 'windows-sandbox: never touches a host C: path or C$ share')

// The ruleset template is what an admin one-shot applies to the live repository; the merge queue is
// part of the same write, so the template has to carry it or the gate is only half configured.
const ruleset = JSON.parse(readText('.github/required-ci-ruleset.json'))
check(ruleset.target === 'branch' && ruleset.enforcement === 'active', 'ruleset template enforces branches')
check(JSON.stringify(ruleset.conditions?.ref_name) === JSON.stringify({ include: ['refs/heads/main', 'refs/heads/0.3.2', 'refs/heads/release/0.4.0'], exclude: [] }), 'ruleset template targets the three maintained branches')
check(Array.isArray(ruleset.bypass_actors) && ruleset.bypass_actors.length === 0, 'ruleset template has no bypass actors')
check(ruleset.rules.some(rule => rule.type === 'pull_request'), 'ruleset template requires a pull request')
check(ruleset.rules.some(rule => rule.type === 'merge_queue'), 'ruleset template enables the merge queue')
const statusRule = ruleset.rules.find(rule => rule.type === 'required_status_checks')?.parameters
check(statusRule?.strict_required_status_checks_policy === true, 'ruleset template requires validation against current base')
check(JSON.stringify(statusRule?.required_status_checks) === JSON.stringify([{ context: 'CI required', integration_id: 15368 }]), 'ruleset template requires CI required from GitHub Actions')

// The release path is deliberately secret-free and immutable (see its header); those promises are
// enforced, not documented, because a half-wired publish is worse than none. Each guard below has
// a name a reviewer can grep for, and deleting one fails this lint instead of shipping a release
// path that no longer refuses a moved tag or an unvalidated commit.
const release = workflows.get('release.yml')
if (release) {
  const text = release.text
  checkPluginBuild('release.yml', release.doc.jobs ?? {}, ['native', 'gate'])
  check(release.doc?.concurrency?.group === 'sandbox-${{ github.ref }}' && release.doc?.concurrency?.['cancel-in-progress'] === false,
    'release.yml: serializes sandbox use per ref without cancelling an in-flight release')
  for (const [id, job] of Object.entries(release.doc.jobs ?? {})) checkWindowsJob('release.yml', id, job)
  if (release.doc.jobs?.publish) {
    check(!/\$\{\{\s*secrets\./.test(text), 'release.yml: the gated publish path consumes no repository secrets')
  } else {
    notes.push('note: release.yml still carries the legacy npm publish path (`NPM_TOKEN`); #177 replaces it with a secret-free gated release')
  }
  check(/name: Run the release gate inside the isolated VM/.test(text), 'release.yml: the release gate runs inside the sandbox exec action')
  check(/name: Refuse a moved tag/.test(text) || /git\.exe ls-remote origin/.test(readText('.github/actions/windows-sandbox/steps/release-gate.ps1')),
    'release.yml: refuses a tag that was force-moved away from the built commit')
  check(/CI required/.test(readText('.github/actions/windows-sandbox/steps/release-gate.ps1')),
    'release.yml: requires a green CI required check on the tagged commit')
  check(/scripts\/verify-gate\.mjs --skip-install/.test(text) || /scripts\/verify-gate\.mjs --skip-install/.test(readText('.github/actions/windows-sandbox/steps/release-gate.ps1')),
    'release.yml: the release gate runs the same verify-gate as CI')
  check(/node bin\/check-release\.mjs/.test(text) || /bin\/check-release\.mjs/.test(readText('.github/actions/windows-sandbox/steps/release-gate.ps1')),
    'release.yml: the release gate checks the release closure')
  const publishRuns = (release.doc.jobs?.publish?.steps ?? []).map(step => String(step.run ?? '')).join('\n')
  check(!/--clobber/.test(publishRuns), 'release.yml: publishing is append-only (no --clobber)')
  check(/checks:\s*read/.test(text), 'release.yml: the gate may read the tagged commit\'s check runs')
  const coe = continueOnErrorHits(release.doc)
  check(coe.length === 0, `release.yml: no continue-on-error anywhere (found ${coe.length})`)
}

for (const note of notes) console.log(`  ok   ${note}`)
if (failures.length > 0) {
  for (const failure of failures) console.error(`  FAIL ${failure}`)
  console.error(`\ncheck-workflows: ${failures.length} of ${notes.length + failures.length} check(s) failed`)
  process.exit(1)
}
console.log(`check-workflows: all ${notes.length} checks passed`)
