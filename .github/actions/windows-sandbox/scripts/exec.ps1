Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

function Read-Mappings {
  param([string]$Text, [string]$Name)
  $result = @()
  foreach ($raw in ($Text -split "`r?`n")) {
    $line = $raw.Trim()
    if ($line.Length -eq 0) { continue }
    $parts = $line.Split('=')
    if ($parts.Length -ne 2) { throw "$Name entry must be left=right: $line" }
    $left = Assert-RelativePath $parts[0].Trim() "$Name source"
    $right = Assert-RelativePath $parts[1].Trim() "$Name destination"
    $result += [pscustomobject]@{ Left = $left; Right = $right }
  }
  return $result
}

function Get-AllowedEnv {
  $names = @(
    'GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_REF_NAME', 'GITHUB_REF_TYPE', 'GITHUB_SHA',
    'GITHUB_REPOSITORY', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB',
    'GITHUB_EVENT_NAME', 'GITHUB_SERVER_URL'
  )
  $entries = @()
  foreach ($name in $names) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if (-not [string]::IsNullOrEmpty($value)) {
      $entries += [pscustomobject]@{ Name = $name; Value = $value }
    }
  }
  return ,$entries
}

$session = $null
try {
  $vmName = Assert-ControlledVmName (Get-OptionalEnv 'DSH_SANDBOX_VM_INSTANCE')
  $runId = Get-RequiredEnv 'DSH_SANDBOX_RUN_ID'
  $scriptRel = Assert-RelativePath (Get-RequiredEnv 'DSH_SANDBOX_SCRIPT') 'script'
  $job = Get-RequiredEnv 'GITHUB_JOB'
  $workspace = Get-RequiredEnv 'GITHUB_WORKSPACE'
  Assert-SafeToken $runId 'run-id'
  if ($scriptRel -notmatch '^\.github/actions/windows-sandbox/steps/[A-Za-z0-9._/-]+\.ps1$') {
    throw "exec only runs scripts under .github/actions/windows-sandbox/steps: $scriptRel"
  }

  $workspaceFull = [IO.Path]::GetFullPath($workspace)
  Assert-NotHostSystemDrive $workspaceFull 'GITHUB_WORKSPACE'
  $hostScript = Get-ContainedHostPath $workspaceFull $scriptRel 'script'
  if (-not (Test-Path -LiteralPath $hostScript -PathType Leaf)) { throw "script does not exist: $scriptRel" }

  $vm = @(Get-VM -Name $vmName -ErrorAction Stop)
  if ($vm.Count -ne 1) { throw "the controlled VM $vmName is missing or ambiguous" }
  $owner = Get-VmOwner $vm[0]
  Assert-VmOwner $owner $runId $job
  if ([string]$vm[0].State -ne 'Running') { throw "VM $vmName is not Running" }
  $diskRoot = [string]$owner.diskRoot
  $runRoot = Get-VmRunRoot $diskRoot $runId
  $vmRepo = $runRoot + '\repo'
  $outputRoot = Get-HostOutputRoot $workspaceFull $runId

  $imports = @(Read-Mappings (Get-OptionalEnv 'DSH_SANDBOX_IMPORTS') 'imports')
  $exports = @(Read-Mappings (Get-OptionalEnv 'DSH_SANDBOX_EXPORTS') 'exports')

  $session = New-PSSession -VMName $vmName -ErrorAction Stop
  foreach ($mapping in $imports) {
    $source = Get-ContainedHostPath $workspaceFull $mapping.Left 'import source'
    if (-not (Test-Path -LiteralPath $source)) { throw "import source does not exist: $($mapping.Left)" }
    $destination = Get-ContainedVmPath $runRoot $mapping.Right 'import destination'
    $exists = Invoke-Command -Session $session -ScriptBlock {
      param([string]$Path)
      Test-Path -LiteralPath $Path
    } -ArgumentList $destination -ErrorAction Stop
    if ($exists) { throw "import destination already exists in the VM: $($mapping.Right)" }
    $parent = Split-Path -Parent $destination
    Invoke-Command -Session $session -ScriptBlock {
      param([string]$Path)
      New-Item -ItemType Directory -Path $Path -Force | Out-Null
    } -ArgumentList $parent -ErrorAction Stop
    Copy-Item -LiteralPath $source -Destination $destination -ToSession $session -Recurse -Force -ErrorAction Stop
  }

  $context = [pscustomobject]@{
    RunRoot = $runRoot
    RepoRoot = $vmRepo
    RunId = $runId
    DiskRoot = $diskRoot
    Env = @(Get-AllowedEnv)
  }
  $result = Invoke-Command -VMName $vmName -FilePath $hostScript -ArgumentList $context -ErrorAction Stop
  if ($null -ne $result) { $result | ForEach-Object { Write-Output $_ } }

  if ($exports.Count -gt 0) {
    if (Test-Path -LiteralPath $outputRoot) { throw "output root already exists: $outputRoot" }
    New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null
  }
  foreach ($mapping in $exports) {
    $source = Get-ContainedVmPath $runRoot $mapping.Left 'export source'
    $destination = Get-ContainedHostPath $outputRoot $mapping.Right 'export destination'
    if (Test-Path -LiteralPath $destination) { throw "export destination already exists: $($mapping.Right)" }
    $parent = Split-Path -Parent $destination
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination -FromSession $session -Recurse -Force -ErrorAction Stop
    if (-not (Test-Path -LiteralPath $destination)) { throw "export did not land: $($mapping.Right)" }
  }

  Write-Output 'SANDBOX-exec OK'
} catch {
  Write-Output 'SANDBOX-exec FAIL'
  Write-Output ("SANDBOX-exec ERROR: " + $_.Exception.Message)
  throw
} finally {
  if ($null -ne $session) { Remove-PSSession $session -ErrorAction SilentlyContinue }
}
