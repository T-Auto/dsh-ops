param($Context)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path ([string]$Context.RepoRoot) '.github\actions\windows-sandbox\steps\vm-common.ps1')

Initialize-VmContext $Context
Assert-VmToolchain ([string]$Context.RepoRoot)

Invoke-Native 'npm ci' { & npm.cmd ci --ignore-scripts --registry=https://registry.npmjs.org }
Invoke-Native 'verify-gate' { & node.exe scripts/verify-gate.mjs --skip-install --target win32-x64 }

$uncRoot = Join-Path ([string]$Context.RunRoot) 'unc'
$shareName = 'dshops-ci'
if (Get-SmbShare -Name $shareName -ErrorAction SilentlyContinue) {
  throw "SMB share $shareName already exists in the VM"
}
$failure = $null
New-SmbShare -Name $shareName -Path $uncRoot -FullAccess "$env:USERDOMAIN\$env:USERNAME" -ErrorAction Stop | Out-Null
try {
  $env:DSH_OPS_UNC_TEST_ROOT = "\\localhost\$shareName"
  Invoke-Native 'UNC regression' {
    & cargo.exe test --locked --manifest-path native/Cargo.toml -p ops-search unc_directory -- --ignored --nocapture
  }
} catch {
  $failure = $_
} finally {
  try {
    Remove-SmbShare -Name $shareName -Force -ErrorAction Stop
  } catch {
    if ($null -eq $failure) { $failure = $_ } else { Write-Output ("SANDBOX-exec ERROR: sharing cleanup also failed: " + $_.Exception.Message) }
  }
}
if ($null -ne $failure) { throw $failure }

$runtime = Join-Path ([string]$Context.RepoRoot) 'runtime\win32-x64'
if (-not (Test-Path -LiteralPath (Join-Path $runtime 'provenance.json') -PathType Leaf)) {
  throw 'runtime/win32-x64/provenance.json was not staged inside the VM'
}
if (-not (Test-Path -LiteralPath (Join-Path $runtime 'dsh-ops-worker.exe') -PathType Leaf)) {
  throw 'runtime/win32-x64/dsh-ops-worker.exe was not staged inside the VM'
}
