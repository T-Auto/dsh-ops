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
  'build-niubash-launcher',
  'validate',
  'tools-trial',
  'alpha2-node-floor',
  'workflow-lint',
  'source-size',
  'rust-lint',
]
// A job that is not deterministic enough to gate a merge belongs in another workflow, not here.
const EXPECTED_NON_BLOCKING = []

// Windows runs on the GitHub-hosted image; no other Windows label is accepted. Self-hosted
// runners, Hyper-V and the historical in-VM sandbox action are forbidden in active workflows.
const HOSTED_WINDOWS_RUNNER = 'windows-2025'
const FORBIDDEN_RUNNER = /\bwindows-(?:latest|2022|2019|2016)\b|\bself-hosted\b|dsh-ops-sandbox/i
const FORBIDDEN_HOST_PATH = /(?<![A-Za-z])C:[\\/]|C\$|\\\\localhost\\|\/\/localhost\//i
const FORBIDDEN_VIRTUALIZATION = /\bHyper-V\b|\bInvoke-Command\b|\bVMName\b|\bRestore-VMSnapshot\b|\bStart-VM\b|\bStop-VM\b|windows-sandbox/i
const PREFLIGHT_SCRIPT = '.github/actions/windows-hosted/scripts/preflight.ps1'
const UNC_SCRIPT = '.github/actions/windows-hosted/scripts/unc-regression.ps1'

const asList = value => (Array.isArray(value) ? value : value === undefined ? [] : [value])
const labelsOf = runner => asList(runner).map(String)
const isHostedWindowsRunner = labels => labels.length === 1 && labels[0] === HOSTED_WINDOWS_RUNNER
const stepCondition = step => String(step?.if ?? '')
const selectsWindows = condition => /matrix\.target\s*==\s*'win32-x64'|runner\.os\s*==\s*'Windows'/.test(condition)
const selectsOtherPlatform = condition => /matrix\.target\s*!=\s*'win32-x64'|runner\.os\s*!=\s*'Windows'/.test(condition)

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
// reaching them; the release gate and verify commands perform that build themselves.
function stepLines(step) {
  return String(step?.run ?? '').split(/\r?\n/)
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
  check(!FORBIDDEN_RUNNER.test(text), `${file}: no self-hosted runner or unsupported hosted Windows label (use ${HOSTED_WINDOWS_RUNNER})`)
  check(!FORBIDDEN_HOST_PATH.test(text), `${file}: no host system drive, administrative share or localhost C$ path`)
  check(!FORBIDDEN_VIRTUALIZATION.test(text), `${file}: no Hyper-V, in-VM command or historical sandbox action in an active workflow`)
  check(!/failure\s*\(\s*\)/.test(text), `${file}: no failure() branch that could fall back to the host`)
  check(!/\bif:\s*(?:false|\$\{\{\s*false\s*\}\})\s*$/m.test(text), `${file}: no step is disabled with a false condition`)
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

// Windows CI runs on the GitHub-hosted `windows-2025` image. These checks pin the runner, the
// setup action (toolchain), the preflight (disk, ACL, toolchain), and the UNC regression (unique
// local share) for every Windows job and matrix leg. A hosted Windows job may not silently drop a
// requirement, skip a step, or reintroduce a self-hosted runner, VM or sandbox action.
function checkWindowsJob(file, id, job, options = {}) {
  const mustRunUnc = options.unc === true
  const matrixLegs = job?.strategy?.matrix?.include
  const hasMatrix = Array.isArray(matrixLegs) && matrixLegs.length > 0
  const windowsLegs = hasMatrix
    ? matrixLegs.filter(leg => leg?.target === 'win32-x64' || labelsOf(leg?.runner).some(label => /windows/i.test(label)))
    : []
  const directLabels = labelsOf(job?.['runs-on'])
  if (hasMatrix && windowsLegs.length === 0) return
  const directWindows = !hasMatrix && directLabels.some(label => /windows/i.test(label))
  if (!hasMatrix && !directWindows) return
  const label = `${file}: job ${id}`
  const matrixWindows = windowsLegs.length > 0
  check(job?.if === undefined, `${label}: Windows job must be unconditional so a skip cannot hide it`)
  if (matrixWindows) {
    for (const leg of windowsLegs) {
      check(isHostedWindowsRunner(labelsOf(leg?.runner)),
        `${label}: Windows matrix leg must run on the GitHub-hosted ${HOSTED_WINDOWS_RUNNER} runner (has: ${labelsOf(leg?.runner).join(', ') || 'none'})`)
    }
    for (const leg of matrixLegs) {
      if (!windowsLegs.includes(leg) && labelsOf(leg?.runner).some(value => /windows/i.test(value))) {
        check(false, `${label}: non-Windows matrix leg names a Windows runner`)
      }
    }
  } else {
    check(isHostedWindowsRunner(directLabels),
      `${label}: Windows job must run on the GitHub-hosted ${HOSTED_WINDOWS_RUNNER} runner (has: ${directLabels.join(', ') || 'none'})`)
  }
  const steps = job?.steps ?? []
  const windowsSteps = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => {
      if (!matrixWindows) return true
      const condition = stepCondition(step)
      if (selectsOtherPlatform(condition)) return false
      if (selectsWindows(condition)) return true
      return !/matrix\.target|runner\.os/.test(condition)
    })
  check(windowsSteps.length > 0, `${label}: has Windows steps`)
  const setupStep = windowsSteps.find(({ step }) => String(step?.uses ?? '') === './.github/actions/setup')
  check(setupStep !== undefined, `${label}: installs the pinned toolchains through the repository setup action`)
  const preflight = windowsSteps.find(({ step }) => String(step?.run ?? '').includes(PREFLIGHT_SCRIPT))
  check(preflight !== undefined, `${label}: runs the hosted Windows preflight (disk, ACL, toolchain)`)
  if (setupStep !== undefined && preflight !== undefined) {
    check(setupStep.index < preflight.index, `${label}: preflight runs after the setup action installed the toolchain`)
  }
  if (preflight !== undefined) {
    const condition = stepCondition(preflight.step)
    check(condition === '' || selectsWindows(condition), `${label}: preflight is gated to the Windows leg`)
  }
  const unc = windowsSteps.find(({ step }) => String(step?.run ?? '').includes(UNC_SCRIPT))
  if (mustRunUnc) {
    check(unc !== undefined, `${label}: runs the UNC directory regression on a unique local SMB share`)
    if (unc !== undefined) {
      check(selectsWindows(stepCondition(unc.step)), `${label}: UNC regression is gated to the Windows leg`)
    }
  }
  for (const { step, index } of windowsSteps) {
    const stepName = `${label} step ${String(step?.name ?? step?.uses ?? index)}`
    check(step?.['continue-on-error'] !== true, `${stepName}: Windows steps cannot opt out with continue-on-error`)
    const condition = stepCondition(step).trim()
    check(condition !== 'false' && !/^\$\{\{\s*false\s*\}\}$/.test(condition),
      `${stepName}: Windows steps cannot be skipped with a false condition`)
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
  check(ci.doc?.concurrency?.group === 'cross-platform-${{ github.ref }}'
      && ci.doc?.concurrency?.['cancel-in-progress'] === "${{ github.event_name == 'pull_request' }}",
    'ci.yml: serializes per ref and only cancels a superseded pull-request run')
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
  check(legs.find(leg => leg.target === 'win32-x64')?.runner === HOSTED_WINDOWS_RUNNER,
    `ci.yml: the Windows leg runs on the GitHub-hosted ${HOSTED_WINDOWS_RUNNER} runner`)
  const gateRun = (jobs.validate?.steps ?? []).map(step => String(step.run ?? '')).find(run => /verify-gate\.mjs/.test(run)) ?? ''
  check(/--target \$?\{\{ matrix\.target \}\}/.test(gateRun) || /--target \$?\{?matrix\.target/.test(gateRun),
    'ci.yml: every validate leg hands its matrix target to the gate')
  const validateRuns = (jobs.validate?.steps ?? []).map(step => String(step.run ?? '')).join('\n')
  check(/npm ci --ignore-scripts --registry=https:\/\/registry\.npmjs\.org/.test(validateRuns),
    'ci.yml: validate installs locked dependencies from the public registry')
  const lintJob = jobs['rust-lint'] ?? {}
  const lintSetup = (lintJob.steps ?? []).find(step => step.uses === './.github/actions/setup')
  const lintTargets = String(lintSetup?.with?.['rust-targets'] ?? '')
  check(['x86_64-pc-windows-msvc', 'aarch64-apple-darwin'].every(target => lintTargets.includes(target)),
    'ci.yml: rust-lint obtains its cross targets from the setup action')
  const lint = (lintJob.steps ?? []).map(step => String(step.run ?? '')).join('\n')
  check(['x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc', 'aarch64-apple-darwin'].every(triple => lint.includes(`--target ${triple}`)),
    'ci.yml: clippy covers the Linux, Windows and macOS code paths')
  for (const [id, job] of Object.entries(jobs)) checkWindowsJob('ci.yml', id, job, { unc: id === 'validate' })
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

// The hosted Windows scripts are the capability gate: preflight (disk, ACL, toolchain) and the
// UNC regression (unique share, created-resource-only cleanup, zero-test runs rejected). Their
// rules are pinned here so a later edit cannot turn a requirement into a silent skip.
const preflightText = readText(PREFLIGHT_SCRIPT)
const uncText = readText(UNC_SCRIPT)
for (const script of [PREFLIGHT_SCRIPT, UNC_SCRIPT]) {
  check(existsSync(join(root, script)), `${script}: exists`)
}
for (const marker of ['RUNNER_TEMP', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB', 'Get-PSDrive', 'GB free', 'at least 10 GB', 'icacls', 'rust-toolchain.toml', 'rustc --version', 'node --version', '24.22.3', 'WINDOWS-PREFLIGHT OK', 'throw']) {
  check(preflightText.includes(marker), `${PREFLIGHT_SCRIPT}: keeps the ${marker} requirement`)
}
check(!/\bcontinue-on-error\b/.test(preflightText), `${PREFLIGHT_SCRIPT}: cannot set continue-on-error`)
check(!/(?<![A-Za-z])C:[\\/]|C\$/i.test(preflightText), `${PREFLIGHT_SCRIPT}: never touches a C: path or C$ share`)
for (const marker of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB', 'dshops-ci-', 'New-SmbShare', 'Get-SmbShare', '$shareCreated = $false', '$shareCreated = $true', 'Remove-SmbShare', 'DSH_OPS_UNC_TEST_ROOT', 'unc_directory', '--ignored', '[1-9]\\d* passed', 'UNC-REGRESSION OK', 'throw']) {
  check(uncText.includes(marker), `${UNC_SCRIPT}: keeps the ${marker} rule`)
}
check(/dshops-ci-\$\(\$env:GITHUB_RUN_ID\)-\$\(\$env:GITHUB_RUN_ATTEMPT\)-\$\(\$env:GITHUB_JOB\)/.test(uncText),
  `${UNC_SCRIPT}: share name is unique per run, attempt and job`)
check(uncText.indexOf('if ($shareCreated)') > uncText.indexOf('$shareCreated = $true')
  && uncText.indexOf('if ($shareCreated)') < uncText.indexOf('Remove-SmbShare'),
  `${UNC_SCRIPT}: removes the SMB share only inside the guard for a share this script created`)
check(!/(?<![A-Za-z])C:[\\/]|C\$/i.test(uncText), `${UNC_SCRIPT}: never touches a C: path or C$ share`)

// The in-VM sandbox is a historical, uninvoked implementation: no active workflow may reference
// it (checked above), and the scripts stay on disk until the hosted-image capabilities have been
// confirmed on the cloud. Its destructive-command guards remain pinned so a revival cannot start
// from a less safe state.
const sandboxRoot = join('.github', 'actions', 'windows-sandbox')
const sandboxScripts = listFiles(join(root, sandboxRoot)).filter(file => /\.(?:ps1|ya?ml)$/.test(file))
const sandboxText = sandboxScripts.map(file => readFileSync(file, 'utf8')).join('\n')
check(sandboxScripts.length > 0, 'windows-sandbox: historical implementation is kept on disk until the hosted capabilities are confirmed')
check(/\bRemove-Item\b/.test(sandboxText) === false, 'windows-sandbox: never recursively deletes a concatenated host path')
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
// path that no longer refuses a moved tag or an unvalidated commit. The Windows jobs run on the
// hosted image; publishing stays behind a tag-only job with write access and nowhere else.
const release = workflows.get('release.yml')
if (release) {
  const text = release.text
  checkPluginBuild('release.yml', release.doc.jobs ?? {}, ['native', 'gate'])
  check(release.doc?.concurrency?.group === 'release-${{ github.ref }}' && release.doc?.concurrency?.['cancel-in-progress'] === false,
    'release.yml: serializes per ref without cancelling an in-flight release')
  check(JSON.stringify(release.doc?.permissions) === JSON.stringify({ contents: 'read' }),
    'release.yml: read-only by default; only the publish job may write')
  check(release.doc?.on?.pull_request === undefined && release.doc?.on?.pull_request_target === undefined,
    'release.yml: never runs for a pull request, so no publish permission reaches a PR')
  for (const [id, job] of Object.entries(release.doc.jobs ?? {})) checkWindowsJob('release.yml', id, job, { unc: false })
  check(release.doc?.jobs?.gate?.['runs-on'] === HOSTED_WINDOWS_RUNNER,
    `release.yml: the release gate runs on the GitHub-hosted ${HOSTED_WINDOWS_RUNNER} runner`)
  const nativeLegs = release.doc?.jobs?.native?.strategy?.matrix?.include ?? []
  check(nativeLegs.length === 4 && nativeLegs.find(leg => leg.target === 'win32-x64')?.runner === HOSTED_WINDOWS_RUNNER,
    `release.yml: the native matrix covers the four targets and builds win32-x64 on the GitHub-hosted ${HOSTED_WINDOWS_RUNNER} runner`)
  const publishJob = release.doc.jobs?.publish
  if (publishJob) {
    check(publishJob.if === "github.ref_type == 'tag'", 'release.yml: publish only runs for a tag')
    check(JSON.stringify(publishJob.permissions) === JSON.stringify({ contents: 'write' }),
      'release.yml: publish asks only for contents: write')
    check(!/\$\{\{\s*secrets\./.test(text), 'release.yml: the gated publish path consumes no repository secrets')
  } else {
    notes.push('note: release.yml still carries the legacy npm publish path (`NPM_TOKEN`); #177 replaces it with a secret-free gated release')
  }
  const gateJob = release.doc.jobs?.gate
  if (gateJob) {
    const permissionKeys = Object.keys(gateJob.permissions ?? {}).sort()
    check(JSON.stringify(permissionKeys) === JSON.stringify(['checks', 'contents'])
        && gateJob.permissions?.contents === 'read' && gateJob.permissions?.checks === 'read',
      'release.yml: gate reads contents and checks only')
  }
  const publishRuns = (publishJob?.steps ?? []).map(step => String(step.run ?? '')).join('\n')
  check(!/--clobber/.test(publishRuns), 'release.yml: publishing is append-only (no --clobber)')
  check(/name: Refuse a moved tag/.test(text) && /git ls-remote origin/.test(text),
    'release.yml: refuses a tag that was force-moved away from the built commit')
  check(/name: Require a green CI required check on the tagged commit/.test(text) && /CI required/.test(text),
    'release.yml: requires a green CI required check on the tagged commit')
  check(/scripts\/verify-gate\.mjs --skip-install/.test(text), 'release.yml: the release gate runs the same verify-gate as CI')
  check(/node bin\/check-release\.mjs/.test(text), 'release.yml: the release gate checks the release closure')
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
