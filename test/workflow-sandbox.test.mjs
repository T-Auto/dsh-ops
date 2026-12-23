/** Positive and negative fixtures for the workflow isolation lint (`scripts/check-workflows.mjs`). */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, PACKAGE_ROOT, TEST_HOME } from './lib/harness.mjs'

const lint = path.join(PACKAGE_ROOT, 'scripts', 'check-workflows.mjs')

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

await test('positive: the repository workflows and sandbox action pass the structural lint', () => {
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

await test('negative: a hosted Windows runner is a forbidden fallback', () => {
  expectFailure('hosted runner', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '- { runner: [self-hosted, windows, dsh-ops-sandbox], target: win32-x64, timeout: 45 }',
      '- { runner: windows-latest, target: win32-x64, timeout: 45 }',
    ))
  }, /hosted Windows runner label|must use exactly \[self-hosted, windows, dsh-ops-sandbox\]/u)
})

await test('negative: continue-on-error on a Windows job is rejected', () => {
  expectFailure('continue-on-error', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '  tools-trial:\n    runs-on: ubuntu-24.04',
      '  tools-trial:\n    continue-on-error: true\n    runs-on: ubuntu-24.04',
    ))
  }, /continue-on-error/u)
})

await test('negative: a Windows step running on the host is rejected', () => {
  expectFailure('host execution', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '      - name: Run the Windows gate inside the isolated VM\n',
      '      - name: Host leak\n        if: matrix.target == \'win32-x64\'\n        run: npm ci\n      - name: Run the Windows gate inside the isolated VM\n',
    ))
  }, /Windows run steps must execute through Invoke-Command -VMName inside the VM/u)
})

await test('negative: setup action on the Windows host is rejected', () => {
  expectFailure('unisolated setup', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '      - uses: ./.github/actions/setup\n        if: matrix.target != \'win32-x64\'',
      '      - uses: ./.github/actions/setup\n        if: matrix.target == \'win32-x64\'',
    ))
  }, /repository setup action must not run on the Windows host/u)
})

await test('negative: cleanup gated on success instead of always is rejected', () => {
  expectFailure('conditional cleanup', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      'if: always() && matrix.target == \'win32-x64\'',
      'if: success() && matrix.target == \'win32-x64\'',
    ))
  }, /sandbox cleanup must run even when earlier steps fail/u)
})

await test('negative: a missing cleanup step is rejected', () => {
  expectFailure('missing cleanup', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '      - name: Clean up isolated Windows sandbox\n        if: always() && matrix.target == \'win32-x64\'\n        uses: ./.github/actions/windows-sandbox/cleanup\n        with:\n          vm-instance: ${{ steps.sandbox.outputs.vm-instance }}\n          run-id: ${{ steps.sandbox.outputs.run-id }}\n',
      '',
    ))
  }, /has exactly one sandbox cleanup step/u)
})

await test('negative: a failure() fallback branch is rejected', () => {
  expectFailure('failure fallback', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '      - uses: ./.github/actions/setup\n        if: matrix.target != \'win32-x64\'',
      '      - name: Host fallback\n        if: failure()\n        run: echo fallback\n      - uses: ./.github/actions/setup\n        if: matrix.target != \'win32-x64\'',
    ))
  }, /failure\(\)/u)
})

await test('negative: a host C: path in a workflow is rejected', () => {
  expectFailure('host path', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      "          disk-root: 'I:\\'",
      "          disk-root: 'C:\\'",
    ))
  }, /no host system drive/u)
})

await test('negative: recursive host deletion in the sandbox action is rejected', () => {
  expectFailure('recursive delete', root => {
    const file = path.join(root, '.github', 'actions', 'windows-sandbox', 'scripts', 'cleanup.ps1')
    fs.appendFileSync(file, "\nRemove-Item -Recurse -Force (Join-Path $env:GITHUB_WORKSPACE 'cleanup')\n")
  }, /never recursively deletes a concatenated host path/u)
})

await test('negative: an export relative to the run root instead of the VM repo is rejected', () => {
  expectFailure('export source drift', root => {
    mutate(root, '.github/workflows/ci.yml', text => text.replace(
      '            repo/runtime/win32-x64=runtime/win32-x64',
      '            runtime/win32-x64=runtime/win32-x64',
    ))
  }, /export source must come from inside the VM repo/u)
})

await test('negative: an import into the run root instead of the VM repo is rejected', () => {
  expectFailure('import destination drift', root => {
    mutate(root, '.github/workflows/release.yml', text => text.replace(
      '            runtime=repo/runtime',
      '            runtime=runtime',
    ))
  }, /import destination must land inside the VM repo/u)
})

await test('negative: a VM deletion command in the sandbox action is rejected', () => {
  expectFailure('VM delete', root => {
    const file = path.join(root, '.github', 'actions', 'windows-sandbox', 'scripts', 'cleanup.ps1')
    fs.appendFileSync(file, '\nRemove-VM -Name $env:DSH_SANDBOX_VM_INSTANCE -Force\n')
  }, /never deletes VMs, disks or snapshots/u)
})

report('workflow-sandbox')
