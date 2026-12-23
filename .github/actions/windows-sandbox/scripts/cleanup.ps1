Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

try {
  $vmName = Assert-ControlledVmName (Get-OptionalEnv 'DSH_SANDBOX_VM_INSTANCE')
  $runId = Get-RequiredEnv 'DSH_SANDBOX_RUN_ID'
  Assert-SafeToken $runId 'run-id'
  $result = Invoke-SandboxCleanup -VmName $vmName -RunId $runId
  Write-Output 'SANDBOX-cleanup OK'
  Write-Output "SANDBOX-cleanup state: $result"
} catch {
  Write-Output 'SANDBOX-cleanup FAIL'
  Write-Output ("SANDBOX-cleanup ERROR: " + $_.Exception.Message)
  throw
}
