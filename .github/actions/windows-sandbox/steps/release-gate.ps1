param($Context)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path ([string]$Context.RepoRoot) '.github\actions\windows-sandbox\steps\vm-common.ps1')

Initialize-VmContext $Context
$repo = [string]$Context.RepoRoot
Assert-VmToolchain $repo

foreach ($tool in @('git.exe', 'gh.exe', 'cargo.exe', 'node.exe', 'npm.cmd')) {
  if ($null -eq (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool is not available inside the sandbox image"
  }
}
$refType = [string]$env:GITHUB_REF_TYPE
$refName = [string]$env:GITHUB_REF_NAME
$sha = [string]$env:GITHUB_SHA
$repository = [string]$env:GITHUB_REPOSITORY
if ([string]::IsNullOrWhiteSpace($refType) -or [string]::IsNullOrWhiteSpace($refName) -or
    [string]::IsNullOrWhiteSpace($sha) -or [string]::IsNullOrWhiteSpace($repository)) {
  throw 'GitHub ref context is missing inside the VM'
}

if ($refType -eq 'tag') {
  $peeledOutput = (& git.exe ls-remote origin "refs/tags/$refName^{}" 2>&1 | Out-String)
  if ($LASTEXITCODE -ne 0) { throw 'git ls-remote failed while checking the tag' }
  $peeled = (($peeledOutput -split "`r?`n") | Where-Object { $_ -match '\S' } | Select-Object -First 1)
  if ($peeled) { $peeled = ($peeled -split "`t")[0] } else { $peeled = '' }
  if ([string]::IsNullOrWhiteSpace($peeled)) {
    $plainOutput = (& git.exe ls-remote origin "refs/tags/$refName" 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'git ls-remote failed while resolving the tag' }
    $plain = (($plainOutput -split "`r?`n") | Where-Object { $_ -match '\S' } | Select-Object -First 1)
    if ($plain) { $peeled = ($plain -split "`t")[0] } else { $peeled = '' }
  }
  if ($peeled -cne $sha) {
    throw "tag $refName points at $(if ($peeled) { $peeled } else { '<missing>' }), but this run builds $sha; publish a new version instead of moving a released tag"
  }

  $conclusion = (& gh.exe api "repos/$repository/commits/$sha/check-runs" --jq '[.check_runs[] | select(.name == "CI required" and .conclusion != null)] | sort_by(.completed_at) | last | .conclusion' 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'gh api failed while reading the CI required check' }
  if ($conclusion -cne 'success') {
    throw "the tagged commit $sha has no successful 'CI required' check (got '$conclusion')"
  }
}

Invoke-Native 'npm ci' { & npm.cmd ci --ignore-scripts --registry=https://registry.npmjs.org }

if ($refType -eq 'tag') {
  $packageJson = Get-Content -Raw -LiteralPath (Join-Path $repo 'package.json') | ConvertFrom-Json
  if ("v$($packageJson.version)" -cne $refName) {
    throw "tag $refName does not match the package version v$($packageJson.version)"
  }
}

foreach ($target in @('win32-x64', 'linux-x64', 'darwin-arm64', 'darwin-x64')) {
  $receipt = Join-Path $repo "runtime\$target\provenance.json"
  if (-not (Test-Path -LiteralPath $receipt -PathType Leaf)) { throw "release artifact is missing $target/provenance.json" }
}
if (-not (Test-Path -LiteralPath (Join-Path $repo 'runtime\win32-x64\niubash\niu.exe') -PathType Leaf)) {
  throw 'release artifact is missing the Windows niubash payload'
}
if (-not (Test-Path -LiteralPath (Join-Path $repo 'runtime\win32-x64\bash-ipc\opsipc.dll') -PathType Leaf)) {
  throw 'release artifact is missing the Windows bash IPC proxy'
}

Invoke-Native 'prepare host worker' { & cargo.exe build --release --locked --manifest-path native/Cargo.toml }
Invoke-Native 'npm run build' { & npm.cmd run build }

$fixture = Join-Path ([string]$Context.RunRoot) 'release-gate-legacy-bash'
$env:DSH_HOME = $fixture
New-Item -ItemType Directory -Path $fixture -Force | Out-Null
$pinScript = "import fs from 'node:fs'; import { SHELL_UPSTREAM_PINS } from './lib/shells/pins.js'; fs.writeFileSync(process.env.DSH_HOME + '/pins.json', JSON.stringify(SHELL_UPSTREAM_PINS.filter(pin => pin.name === 'bash')))"
Invoke-Native 'write shell pins' { & node.exe --input-type=module -e $pinScript }
Invoke-Native 'provision legacy bash' {
  & node.exe bin/dsh-ops.mjs provision-shells --bash --pin "$fixture/pins.json"
}
$bashOutput = (& node.exe --input-type=module -e "import { pinnedBashExecutable } from './lib/shells/pinned.js'; console.log(pinnedBashExecutable())" 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($bashOutput)) { throw 'failed to resolve the provisioned legacy bash executable' }
$env:DSH_OPS_TEST_BASH = $bashOutput
$env:DSH_OPS_TEST_NIUBASH = Join-Path $repo 'runtime\win32-x64\niubash\niu.exe'
$env:DSH_HOME = Join-Path ([string]$Context.RunRoot) 'dsh-home'

Invoke-Native 'verify-gate' { & node.exe scripts/verify-gate.mjs --skip-install }
Invoke-Native 'check-release' { & node.exe bin/check-release.mjs }
Invoke-Native 'assemble release' { & node.exe scripts/build-platform-packages.mjs --dist dist-release }
Invoke-Native 'check release' { & node.exe scripts/build-platform-packages.mjs check --dist dist-release }

if (-not (Test-Path -LiteralPath (Join-Path $repo 'dist-release\SHA256SUMS') -PathType Leaf)) {
  throw 'dist-release/SHA256SUMS was not produced inside the VM'
}
