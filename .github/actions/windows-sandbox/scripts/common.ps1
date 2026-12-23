Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# One dedicated VM, one owner at a time. The name never comes from an untrusted string and the
# cleanup path never enumerates or deletes VMs/disks it did not mark itself.
$script:ControlledVm = 'dsh-ops-ci-sandbox'
$script:OwnerPrefix = 'dsh-ops-ci:'
$script:SafeToken = '^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$'
$script:SafeSnapshot = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'

function Get-OptionalEnv {
  param([Parameter(Mandatory = $true)][string]$Name)
  $value = [Environment]::GetEnvironmentVariable($Name)
  if ($null -eq $value) { return '' }
  return $value
}

function Get-RequiredEnv {
  param([Parameter(Mandatory = $true)][string]$Name)
  $value = [Environment]::GetEnvironmentVariable($Name)
  if ([string]::IsNullOrWhiteSpace($value)) { throw "required environment variable $Name is missing" }
  return $value
}

function Assert-SafeToken {
  param([string]$Value, [string]$Name, [string]$Pattern = $script:SafeToken)
  if ($Value -notmatch $Pattern) { throw "$Name contains characters outside the controlled pattern" }
  if ($Value.Contains('..')) { throw "$Name must not contain traversal segments" }
}

function Assert-ControlledVmName {
  param([string]$Name)
  if ([string]::IsNullOrWhiteSpace($Name)) { $Name = $script:ControlledVm }
  if ($Name -cne $script:ControlledVm) {
    throw "VM '$Name' is not the controlled sandbox VM; refusing to act on any other VM"
  }
  return $script:ControlledVm
}

function Assert-RelativePath {
  param([string]$Value, [string]$Name)
  if ([string]::IsNullOrWhiteSpace($Value)) { throw "$Name is empty" }
  if ([IO.Path]::IsPathRooted($Value)) { throw "$Name must be relative: $Value" }
  if ($Value -match '[:*?"<>|]') { throw "$Name contains a forbidden character: $Value" }
  $normalized = $Value.Replace('\', '/')
  $segments = $normalized.Split('/')
  if ($segments -contains '..' -or $segments -contains '.' -or $segments -contains '') {
    throw "$Name must not contain empty, current or parent segments: $Value"
  }
  return $normalized
}

function Get-ContainedHostPath {
  param([string]$Root, [string]$Relative, [string]$Name)
  $rel = Assert-RelativePath $Relative $Name
  $rootFull = [IO.Path]::GetFullPath($Root).TrimEnd('\')
  $full = [IO.Path]::GetFullPath((Join-Path $rootFull ($rel.Replace('/', '\'))))
  if ($full -ne $rootFull -and -not $full.StartsWith($rootFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "$Name escapes its controlled root: $Relative"
  }
  return $full
}

function Get-ContainedVmPath {
  param([string]$Root, [string]$Relative, [string]$Name)
  $rel = Assert-RelativePath $Relative $Name
  $rootFull = $Root.TrimEnd('\')
  $full = $rootFull + '\' + $rel.Replace('/', '\')
  if (-not $full.StartsWith($rootFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "$Name escapes its controlled VM root: $Relative"
  }
  return $full
}

function Assert-NotHostSystemDrive {
  param([string]$Path, [string]$Name)
  $full = [IO.Path]::GetFullPath($Path)
  if ($full.StartsWith('\\')) { throw "$Name must be a local path, not a UNC or mapped share: $Path" }
  $system = [IO.Path]::GetPathRoot($env:SystemDrive + '\')
  $root = [IO.Path]::GetPathRoot($full)
  if ([string]::Equals($root, $system, [StringComparison]::OrdinalIgnoreCase)) {
    throw "$Name must not live on the host system drive: $Path"
  }
}

function Get-HostOutputRoot {
  param([string]$Workspace, [string]$RunId)
  $workspaceFull = [IO.Path]::GetFullPath($Workspace)
  Assert-NotHostSystemDrive $workspaceFull 'GITHUB_WORKSPACE'
  $relative = ".sandbox-out/$RunId"
  return Get-ContainedHostPath $workspaceFull $relative 'output-root'
}

function Get-VmRunRoot {
  param([string]$DiskRoot, [string]$RunId)
  if ([string]::IsNullOrWhiteSpace($DiskRoot)) { throw 'disk-root is missing' }
  if ($DiskRoot -notmatch '^[A-Za-z]:\\$') { throw "disk-root must be a local drive root ending in a backslash: $DiskRoot" }
  if ($DiskRoot -match '^[Cc]:') { throw 'disk-root must not be the VM system drive' }
  return $DiskRoot.TrimEnd('\') + '\ci\' + $RunId
}

function Get-VmOwner {
  param($Vm)
  $notes = [string]$Vm.Notes
  if ([string]::IsNullOrEmpty($notes)) { return $null }
  if (-not $notes.StartsWith($script:OwnerPrefix, [StringComparison]::Ordinal)) {
    throw 'the controlled VM carries unrecognized notes; refusing to touch it until an operator clears them'
  }
  try {
    $owner = $notes.Substring($script:OwnerPrefix.Length) | ConvertFrom-Json -ErrorAction Stop
  } catch {
    throw 'the controlled VM owner marker is unreadable; refusing to touch it'
  }
  if ([int]$owner.schema -ne 1 -or [string]::IsNullOrWhiteSpace([string]$owner.owner) `
      -or [string]::IsNullOrWhiteSpace([string]$owner.runId) -or [string]::IsNullOrWhiteSpace([string]$owner.job) `
      -or [string]::IsNullOrWhiteSpace([string]$owner.snapshot) -or [string]::IsNullOrWhiteSpace([string]$owner.diskRoot)) {
    throw 'the controlled VM owner marker is incomplete; refusing to touch it'
  }
  return $owner
}

function Set-VmOwner {
  param($Vm, [string]$RunId, [string]$Job, [string]$Snapshot, [string]$DiskRoot)
  $record = [ordered]@{
    schema = 1
    owner = "$RunId|$Job"
    runId = $RunId
    job = $Job
    snapshot = $Snapshot
    diskRoot = $DiskRoot
  }
  $text = $script:OwnerPrefix + ($record | ConvertTo-Json -Compress)
  Set-VM -Name $script:ControlledVm -Notes $text -ErrorAction Stop
  $readBack = Get-VM -Name $script:ControlledVm -ErrorAction Stop
  $parsed = Get-VmOwner $readBack
  if ($null -eq $parsed -or [string]$parsed.owner -ne [string]$record.owner) {
    throw 'failed to persist the VM owner marker'
  }
}

function Assert-VmOwner {
  param($Owner, [string]$RunId, [string]$Job)
  if ($null -eq $Owner) { throw 'the controlled VM has no owner marker for this run' }
  if ([string]$Owner.runId -cne $RunId -or [string]$Owner.job -cne $Job) {
    throw "the controlled VM is owned by another run ($($Owner.owner)); refusing to act on it"
  }
}

function Wait-VmState {
  param([string]$VmName, [string]$State, [int]$TimeoutSeconds)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $vm = Get-VM -Name $VmName -ErrorAction Stop
    if ([string]$vm.State -eq $State) { return }
    Start-Sleep -Seconds 2
  }
  throw "VM $VmName did not reach state $State within $TimeoutSeconds seconds"
}

function Wait-VmReady {
  param([string]$VmName, [int]$TimeoutSeconds)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $vm = Get-VM -Name $VmName -ErrorAction Stop
    if ([string]$vm.State -eq 'Running') {
      try {
        $answer = Invoke-Command -VMName $VmName -ScriptBlock { $true } -ErrorAction Stop
        if ($answer -eq $true) { return }
      } catch {
        # The guest has not finished booting yet; the deadline below is the only failure path.
      }
    }
    Start-Sleep -Seconds 2
  }
  throw "VM $VmName did not accept PowerShell Direct within $TimeoutSeconds seconds"
}

Function Invoke-SandboxCleanup {
  param([string]$VmName, [string]$RunId)
  $name = Assert-ControlledVmName $VmName
  $job = Get-RequiredEnv 'GITHUB_JOB'
  $vm = Get-VM -Name $name -ErrorAction Stop
  if (@($vm).Count -ne 1) { throw 'the controlled VM is missing or ambiguous' }
  $owner = Get-VmOwner $vm
  if ($null -eq $owner) {
    if ([string]$vm.State -eq 'Off') { return 'noop' }
    throw 'the controlled VM is not Off and carries no owner marker; refusing to destroy state'
  }
  if ([string]$owner.runId -cne $RunId -or [string]$owner.job -cne $job) {
    # A failed start caused by another owner must not stop or reset that owner's VM.
    return 'not-owned'
  }
  if ([string]$vm.State -ne 'Off') {
    Stop-VM -Name $name -TurnOff -Confirm:$false -ErrorAction Stop
  }
  Wait-VmState $name 'Off' 120
  Restore-VMSnapshot -VMName $name -Name ([string]$owner.snapshot) -Confirm:$false -ErrorAction Stop
  Wait-VmState $name 'Off' 120
  Set-VM -Name $name -Notes '' -ErrorAction Stop
  return 'cleaned'
}

function Write-GitHubOutput {
  param([hashtable]$Values)
  $path = Get-RequiredEnv 'GITHUB_OUTPUT'
  foreach ($key in $Values.Keys) {
    $value = [string]$Values[$key]
    if ($value.Contains("`n") -or $value.Contains("`r")) { throw "output $key contains a newline" }
    Add-Content -LiteralPath $path -Value "$key=$value" -Encoding utf8
  }
}
