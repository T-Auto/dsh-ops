Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$mutex = $null
$acquired = $false
$marked = $false
$vmName = $script:ControlledVm
$runId = ''
$snapshot = ''
$diskRoot = ''
$job = ''

try {
  $snapshot = Get-RequiredEnv 'DSH_SANDBOX_SNAPSHOT'
  $runId = Get-RequiredEnv 'DSH_SANDBOX_RUN_ID'
  $diskRoot = Get-RequiredEnv 'DSH_SANDBOX_DISK_ROOT'
  $repoSource = Get-RequiredEnv 'DSH_SANDBOX_REPO_SOURCE'
  $workspace = Get-RequiredEnv 'GITHUB_WORKSPACE'
  $job = Get-RequiredEnv 'GITHUB_JOB'
  Assert-SafeToken $snapshot 'snapshot' $script:SafeSnapshot
  Assert-SafeToken $runId 'run-id'
  $vmName = Assert-ControlledVmName $vmName
  $null = Get-VmRunRoot $diskRoot $runId

  $workspaceFull = [IO.Path]::GetFullPath($workspace)
  $sourceFull = [IO.Path]::GetFullPath($repoSource)
  Assert-NotHostSystemDrive $workspaceFull 'GITHUB_WORKSPACE'
  Assert-NotHostSystemDrive $sourceFull 'repo-source'
  if (-not $sourceFull.StartsWith($workspaceFull.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) `
      -and $sourceFull -ne $workspaceFull) {
    throw 'repo-source must be inside the checked-out workspace'
  }
  if (-not (Test-Path -LiteralPath $sourceFull -PathType Container)) {
    throw "repo-source is not a directory: $sourceFull"
  }
  $outputRoot = Get-HostOutputRoot $workspaceFull $runId
  if (Test-Path -LiteralPath $outputRoot) { throw "output root already exists: $outputRoot" }

  $mutex = [System.Threading.Mutex]::new($false, 'Global\dsh-ops-ci-sandbox-vm')
  try {
    $acquired = $mutex.WaitOne(0)
  } catch [System.Threading.AbandonedMutexException] {
    $acquired = $true
  }
  if (-not $acquired) { throw 'another sandbox lifecycle operation owns the VM lock' }

  $vm = @(Get-VM -Name $vmName -ErrorAction Stop)
  if ($vm.Count -ne 1) { throw "expected exactly one controlled VM named $vmName" }
  if ([string]$vm[0].State -ne 'Off') { throw "VM $vmName is not Off; refusing to share or reset a live VM" }
  if ($null -ne (Get-VmOwner $vm[0])) { throw "VM $vmName still carries an owner marker" }
  $snap = @(Get-VMSnapshot -VMName $vmName -Name $snapshot -ErrorAction Stop)
  if ($snap.Count -ne 1) { throw "snapshot $snapshot is missing or ambiguous on $vmName" }

  Set-VmOwner -Vm $vm[0] -RunId $runId -Job $job -Snapshot $snapshot -DiskRoot $diskRoot
  $marked = $true
  Restore-VMSnapshot -VMName $vmName -Name $snapshot -Confirm:$false -ErrorAction Stop
  Start-VM -Name $vmName -ErrorAction Stop
  Wait-VmReady $vmName 180

  $runRoot = Get-VmRunRoot $diskRoot $runId
  $vmRepo = $runRoot + '\repo'
  $session = New-PSSession -VMName $vmName -ErrorAction Stop
  try {
    Invoke-Command -Session $session -ScriptBlock {
      param([string]$RunRoot, [string]$RepoRoot)
      $ErrorActionPreference = 'Stop'
      if (Test-Path -LiteralPath $RunRoot) { throw "VM run root already exists: $RunRoot" }
      New-Item -ItemType Directory -Path $RepoRoot -Force | Out-Null
      foreach ($name in @('home', 'tmp', 'dsh-home', 'npm-cache', 'cargo', 'unc')) {
        New-Item -ItemType Directory -Path (Join-Path $RunRoot $name) -Force | Out-Null
      }
      $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      & icacls.exe $RunRoot /inheritance:r /grant:r "*${sid}:(OI)(CI)F" /grant:r '*S-1-5-18:(OI)(CI)F' /grant:r '*S-1-5-32-544:(OI)(CI)F' /T /C /Q
      if ($LASTEXITCODE -ne 0) { throw "icacls failed with exit code $LASTEXITCODE" }
      $acl = Get-Acl -LiteralPath $RunRoot
      $fullControl = [System.Security.AccessControl.FileSystemRights]::FullControl
      $verified = @($acl.Access | Where-Object {
        $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
        (([System.Security.AccessControl.FileSystemRights]$_.FileSystemRights) -band $fullControl) -eq $fullControl -and
        $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq $sid
      })
      if ($verified.Count -lt 1) { throw 'ACL read-back did not grant the runner full control' }
      foreach ($name in @('home', 'tmp', 'dsh-home', 'npm-cache', 'cargo', 'unc')) {
        $child = Join-Path $RunRoot $name
        $childAcl = Get-Acl -LiteralPath $child
        $ok = @($childAcl.Access | Where-Object {
          $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
          (([System.Security.AccessControl.FileSystemRights]$_.FileSystemRights) -band $fullControl) -eq $fullControl -and
          $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq $sid
        })
        if ($ok.Count -lt 1) { throw "ACL read-back failed for $child" }
      }
    } -ArgumentList $runRoot, $vmRepo -ErrorAction Stop
    $sourceItems = @(Get-ChildItem -LiteralPath $sourceFull -Force)
    foreach ($item in $sourceItems) {
      Copy-Item -LiteralPath $item.FullName -Destination $vmRepo -ToSession $session -Recurse -Force -ErrorAction Stop
    }
    $copied = Invoke-Command -Session $session -ScriptBlock {
      param([string]$RepoRoot)
      @(Get-ChildItem -LiteralPath $RepoRoot -Force).Count
    } -ArgumentList $vmRepo -ErrorAction Stop
    if ([int]$copied -le 0) { throw 'the read-only source copy into the VM is empty' }
  } finally {
    Remove-PSSession $session -ErrorAction SilentlyContinue
  }

  Write-Output 'SANDBOX-start OK'
  Write-GitHubOutput @{
    'vm-instance' = $vmName
    'run-id' = $runId
    'vm-root' = $runRoot
    'output-root' = ".sandbox-out/$runId"
  }
} catch {
  $failure = $_
  Write-Output 'SANDBOX-start FAIL'
  Write-Output ("SANDBOX-start ERROR: " + $failure.Exception.Message)
  if ($marked) {
    try {
      $null = Invoke-SandboxCleanup -VmName $vmName -RunId $runId
      Write-Output 'SANDBOX-cleanup OK'
    } catch {
      Write-Output 'SANDBOX-cleanup FAIL'
      Write-Output ("SANDBOX-cleanup ERROR: " + $_.Exception.Message)
    }
  } else {
    Write-Output 'SANDBOX-cleanup OK'
  }
  throw $failure
} finally {
  if ($acquired -and $null -ne $mutex) {
    try { $mutex.ReleaseMutex() } catch { }
  }
  if ($null -ne $mutex) { $mutex.Dispose() }
}
