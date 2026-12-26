# UNC directory regression for the hosted Windows CI leg.
#
# The ignored `ops-search` test needs a real SMB share. On the GitHub-hosted runner the share is
# created over a directory that is unique to this run, attempt and job, with a share name derived
# from the same values. The script refuses to reuse a pre-existing share or directory, removes only
# the share and directory it created itself, and fails the job when any phase fails. A run that
# executes no test is a failure, not a skipped capability check.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($name in @('RUNNER_TEMP', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB', 'GITHUB_WORKSPACE')) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
    throw "required environment variable $name is missing"
  }
}

$principal = if ([string]::IsNullOrWhiteSpace($env:USERDOMAIN)) { $env:USERNAME } else { "$env:USERDOMAIN\$env:USERNAME" }
$runKey = "$($env:GITHUB_RUN_ID)-$($env:GITHUB_RUN_ATTEMPT)-$($env:GITHUB_JOB)"
$shareName = "dshops-ci-$($env:GITHUB_RUN_ID)-$($env:GITHUB_RUN_ATTEMPT)-$($env:GITHUB_JOB)"
$uncRoot = Join-Path $env:RUNNER_TEMP "dsh-ops-unc-$runKey"
if ($shareName.Length -gt 80) { throw "SMB share name exceeds 80 characters: $shareName" }
if (Get-SmbShare -Name $shareName -ErrorAction SilentlyContinue) {
  throw "SMB share already exists; refusing to reuse it: $shareName"
}
if (Test-Path -LiteralPath $uncRoot) {
  throw "UNC directory already exists; refusing to reuse it: $uncRoot"
}

$directoryCreated = $false
$shareCreated = $false
$failure = $null
try {
  New-Item -ItemType Directory -Path $uncRoot -ErrorAction Stop | Out-Null
  $directoryCreated = $true
  & icacls.exe $uncRoot /grant "${principal}:(OI)(CI)F" /C /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls failed to grant full control on $uncRoot (exit $LASTEXITCODE)" }
  New-SmbShare -Name $shareName -Path $uncRoot -FullAccess $principal -ErrorAction Stop | Out-Null
  $shareCreated = $true
  Write-Output "UNC-REGRESSION share OK: \\localhost\$shareName -> $uncRoot"

  $env:DSH_OPS_UNC_TEST_ROOT = "\\localhost\$shareName"
  $output = (& cargo.exe test --locked --manifest-path native/Cargo.toml -p ops-search unc_directory -- --ignored --nocapture 2>&1 | Out-String)
  $code = $LASTEXITCODE
  Write-Output $output
  if ($code -ne 0) { throw "UNC regression failed with exit code $code" }
  if ($output -notmatch 'test result: ok\. [1-9]\d* passed') {
    throw 'UNC regression ran zero tests; a filtered or skipped run is not capability verification'
  }
  Write-Output 'UNC-REGRESSION test OK'
} catch {
  $failure = $_
} finally {
  if ($shareCreated) {
    try {
      Remove-SmbShare -Name $shareName -Force -Confirm:$false -ErrorAction Stop
      Write-Output "UNC-REGRESSION share removed: $shareName"
    } catch {
      if ($null -eq $failure) { $failure = $_ } else { Write-Output ("UNC-REGRESSION cleanup also failed: " + $_.Exception.Message) }
    }
  }
  if ($directoryCreated) {
    try {
      Remove-Item -LiteralPath $uncRoot -Recurse -Force -ErrorAction Stop
    } catch {
      if ($null -eq $failure) { $failure = $_ } else { Write-Output ("UNC-REGRESSION cleanup also failed: " + $_.Exception.Message) }
    }
  }
}
if ($null -ne $failure) { throw $failure }
Write-Output 'UNC-REGRESSION OK'
