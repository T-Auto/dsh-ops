/** Positive and negative fixtures for the workflow lint (`scripts/check-workflows.mjs`).
 *
 * The lint pins the GitHub-hosted Windows path: `windows-2025` for every Windows leg, the
 * repository setup action, the checked-in preflight (disk, ACL, toolchain) and the UNC
 * regression (unique local share, created-resource-only cleanup, zero-test runs rejected), with
 * no self-hosted runner, Hyper-V, in-VM command or historical sandbox action in an active
 * workflow. Each negative fixture below removes or weakens exactly one of those rules.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, PACKAGE_ROOT, TEST_HOME } from './lib/harness.mjs'

const lint = path.join(PACKAGE_ROOT, 'scripts', 'check-workflows.mjs')
const CI = '.github/workflows/ci.yml'
const RELEASE = '.github/workflows/release.yml'
const PREFLIGHT = '.github/actions/windows-hosted/scripts/preflight.ps1'
const UNC = '.github/actions/windows-hosted/scripts/unc-regression.ps1'

function copyTree(source, destination) {
  fs.mkdirSync(destination, { recursive: true })
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name)
    const to = path.join(destination, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else fs.copyFileSync(from, to)
  }
}

function fixture() {
  const root = fs.mkdtempSync(path.join(TEST_HOME, 'workflow-sandbox-'))
  copyTree(path.join(PACKAGE_ROOT, '.github'), path.join(root, '.github'))
  fs.mkdirSync(path.join(root, 'native'), { recursive: true })
  for (const name of ['rust-toolchain.toml', 'Cargo.lock']) {
    fs.copyFileSync(path.join(PACKAGE_ROOT, 'native', name), path.join(root, 'native', name))
  }
  return root
}

let runCounter = 0
function run(root) {
  // File-backed stdio instead of pipes: the lint output is identical and this works in
  // sandboxes that refuse named pipes between processes.
  runCounter += 1
  const base = path.join(TEST_HOME, `workflow-sandbox-lint-${process.pid}-${runCounter}`)
  const stdoutFile = `${base}.out`
  const stderrFile = `${base}.err`
  const stdoutFd = fs.openSync(stdoutFile, 'w')
  const stderrFd = fs.openSync(stderrFile, 'w')
  let result
  try {
    result = spawnSync(process.execPath, [lint, '--root', root], {
      cwd: PACKAGE_ROOT,
      stdio: ['ignore', stdoutFd, stderrFd],
      timeout: 30_000,
    })
  } finally {
    fs.closeSync(stdoutFd)
    fs.closeSync(stderrFd)
  }
  const stdout = fs.readFileSync(stdoutFile, 'utf8')
  const stderr = fs.readFileSync(stderrFile, 'utf8')
  fs.rmSync(stdoutFile, { force: true })
  fs.rmSync(stderrFile, { force: true })
  return { status: result.status, stdout, stderr, error: result.error }
}

function mutate(root, relative, change) {
  const file = path.join(root, relative)
  const before = fs.readFileSync(file, 'utf8')
  const after = change(before)
  assert.notEqual(after, before, `mutation did not change ${relative}`)
  fs.writeFileSync(file, after)
}

function expectFailure(label, mutation, pattern) {
  const root = fixture()
  try {
    mutation(root)
    const result = run(root)
    assert.equal(result.error, undefined, `${label}: lint did not start: ${result.error?.message}`)
    assert.notEqual(result.status, 0, `${label}: lint must reject the fixture\n${result.stdout}${result.stderr}`)
    assert.match(`${result.stdout}\n${result.stderr}`, pattern, `${label}: failure did not explain the rule`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const WINDOWS_LEG = "          - { runner: windows-2025, target: win32-x64, timeout: 45 }"
const PREFLIGHT_STEP = `      - name: Windows runner preflight (disk, ACL, toolchain)
        if: runner.os == 'Windows'
        shell: pwsh
        run: ./.github/actions/windows-hosted/scripts/preflight.ps1
`
const UNC_STEP = `      - name: UNC directory regression (unique local share)
        if: runner.os == 'Windows'
        shell: pwsh
        run: ./.github/actions/windows-hosted/scripts/unc-regression.ps1
`

await test('positive: the repository workflows pass the hosted-Windows structural lint', () => {
  const root = fixture()
  try {
    const result = run(root)
    assert.equal(result.error, undefined, `lint did not start: ${result.error?.message}`)
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /check-workflows: all \d+ checks passed/u)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

await test('negative: a self-hosted Windows runner is rejected', () => {
  expectFailure('self-hosted runner', root => {
    mutate(root, CI, text => text.replace(WINDOWS_LEG,
      '          - { runner: [self-hosted, windows, dsh-ops-sandbox], target: win32-x64, timeout: 45 }'))
  }, /no self-hosted runner or unsupported hosted Windows label|Windows matrix leg must run on the GitHub-hosted windows-2025/u)
})

await test('negative: windows-latest is not the supported hosted image', () => {
  expectFailure('windows-latest', root => {
    mutate(root, CI, text => text.replace(WINDOWS_LEG,
      "          - { runner: windows-latest, target: win32-x64, timeout: 45 }"))
  }, /no self-hosted runner or unsupported hosted Windows label|Windows matrix leg must run on the GitHub-hosted windows-2025/u)
})

await test('negative: an active workflow calling the historical sandbox action is rejected', () => {
  expectFailure('historical sandbox action', root => {
    mutate(root, CI, text => text.replace(UNC_STEP, `      - name: Historical sandbox
        uses: ./.github/actions/windows-sandbox/start
${UNC_STEP}`))
  }, /no Hyper-V, in-VM command or historical sandbox action in an active workflow/u)
})

await test('negative: an in-VM Invoke-Command step on the Windows leg is rejected', () => {
  expectFailure('in-VM command', root => {
    mutate(root, CI, text => text.replace(PREFLIGHT_STEP, `${PREFLIGHT_STEP}      - name: VM leak
        shell: pwsh
        run: Invoke-Command -VMName dsh-ops-ci-sandbox -FilePath steps/x.ps1
`))
  }, /no Hyper-V, in-VM command or historical sandbox action in an active workflow/u)
})

await test('negative: continue-on-error on a Windows step is rejected', () => {
  expectFailure('continue-on-error', root => {
    mutate(root, CI, text => text.replace(PREFLIGHT_STEP, PREFLIGHT_STEP.replace(
      "        if: runner.os == 'Windows'\n",
      "        if: runner.os == 'Windows'\n        continue-on-error: true\n",
    )))
  }, /continue-on-error/u)
})

await test('negative: a Windows step disabled with a false condition is rejected', () => {
  expectFailure('disabled step', root => {
    mutate(root, CI, text => text.replace(
      '      - name: Install locked dependencies\n        run: npm ci --ignore-scripts --registry=https://registry.npmjs.org\n',
      '      - name: Install locked dependencies\n        if: false\n        run: npm ci --ignore-scripts --registry=https://registry.npmjs.org\n',
    ))
  }, /no step is disabled with a false condition/u)
})

await test('negative: a missing UNC regression step is rejected', () => {
  expectFailure('missing UNC regression', root => {
    mutate(root, CI, text => text.replace(UNC_STEP, ''))
  }, /runs the UNC directory regression on a unique local SMB share/u)
})

await test('negative: a missing hosted Windows preflight is rejected', () => {
  expectFailure('missing preflight', root => {
    mutate(root, CI, text => text.replace(PREFLIGHT_STEP, ''))
  }, /runs the hosted Windows preflight \(disk, ACL, toolchain\)/u)
})

await test('negative: a Windows leg without the repository setup action is rejected', () => {
  expectFailure('missing setup', root => {
    mutate(root, CI, text => text.replace(
      '      - uses: ./.github/actions/setup\n        with:\n          rust-targets: ${{ matrix.worker_target }}\n',
      '      - name: No toolchain setup\n        run: echo skip\n',
    ))
  }, /installs the pinned toolchains through the repository setup action/u)
})

await test('negative: a host C: path in a workflow is rejected', () => {
  expectFailure('host path', root => {
    mutate(root, CI, text => text.replace(PREFLIGHT_STEP, `${PREFLIGHT_STEP}      - name: Host path
        shell: pwsh
        run: echo 'C:\\dsh-ops-unc'
`))
  }, /no host system drive, administrative share or localhost C\$/u)
})

await test('negative: a failure() fallback branch is rejected', () => {
  expectFailure('failure fallback', root => {
    mutate(root, CI, text => text.replace(PREFLIGHT_STEP, `${PREFLIGHT_STEP}      - name: Host fallback
        if: failure()
        run: echo fallback
`))
  }, /failure\(\)/u)
})

await test('negative: dropping the Windows leg from the matrix is rejected', () => {
  expectFailure('missing Windows leg', root => {
    mutate(root, CI, text => text.replace(`${WINDOWS_LEG}\n`, ''))
  }, /validate covers exactly the four shipped targets/u)
})

await test('negative: a release gate on a non-Windows hosted runner is rejected', () => {
  expectFailure('release gate runner', root => {
    mutate(root, RELEASE, text => text.replace(
      '    runs-on: windows-2025\n    timeout-minutes: 45\n',
      '    runs-on: ubuntu-24.04\n    timeout-minutes: 45\n',
    ))
  }, /Windows job must run on the GitHub-hosted windows-2025 runner|the release gate runs on the GitHub-hosted windows-2025 runner/u)
})

await test('negative: a UNC share name that is not unique per run is rejected', () => {
  expectFailure('static share name', root => {
    mutate(root, UNC, text => text.replace(
      '"dshops-ci-$($env:GITHUB_RUN_ID)-$($env:GITHUB_RUN_ATTEMPT)-$($env:GITHUB_JOB)"',
      '"dshops-ci-shared"',
    ))
  }, /share name is unique per run, attempt and job/u)
})

await test('negative: UNC cleanup that is not guarded by the created-share flag is rejected', () => {
  expectFailure('unguarded cleanup', root => {
    mutate(root, UNC, text => text.replace('  if ($shareCreated) {\n', () => '  if ($true) {\n'))
  }, /removes the SMB share only inside the guard for a share this script created/u)
})

await test('negative: a UNC regression that accepts a zero-test run is rejected', () => {
  expectFailure('zero-test acceptance', root => {
    mutate(root, UNC, text => text.replace(/\[1-9\]\\d\* passed/u, '.* passed'))
  }, /keeps the \[1-9\]\\d\* passed rule/u)
})

await test('negative: write permission at the top of release.yml is rejected', () => {
  expectFailure('top-level write', root => {
    mutate(root, RELEASE, text => text.replace('permissions:\n  contents: read\n', 'permissions:\n  contents: write\n'))
  }, /read-only by default; only the publish job may write/u)
})

await test('negative: a publish job that is not tag-gated is rejected', () => {
  expectFailure('ungated publish', root => {
    mutate(root, RELEASE, text => text.replace(
      "    if: github.ref_type == 'tag'\n    runs-on: ubuntu-24.04\n",
      '    runs-on: ubuntu-24.04\n',
    ))
  }, /publish only runs for a tag/u)
})

report('workflow-sandbox')
