# Preflight for the GitHub-hosted Windows runner used by ci.yml and release.yml.
#
# The Windows CI legs depend on capabilities of the hosted image: enough free disk for the pinned
# Bash payload, the frozen Niubash payload, the worker build and the packed artifact; a writable
# per-run task root whose ACL the runner account controls; and the toolchain the repository pins.
# Every requirement is verified here, before any dependency install or build. A missing capability
# fails the job with a named reason; nothing is skipped or downgraded to a warning.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($name in @('RUNNER_TEMP', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB', 'GITHUB_WORKSPACE')) {
  if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
    throw "required environment variable $name is missing"
  }
}

$principal = if ([string]::IsNullOrWhiteSpace($env:USERDOMAIN)) { $env:USERNAME } else { "$env:USERDOMAIN\$env:USERNAME" }

# 1. Disk capacity. The hosted Windows image is documented at roughly 14 GB free; the leg installs
#    the 411 MB Bash payload and the Niubash payload and still needs room for the worker target
#    directory and the unpacked tarball. Require 10 GB so a smaller image fails here, by name.
$volume = (Split-Path -Qualifier $env:RUNNER_TEMP).TrimEnd(':')
$freeGb = [math]::Round((Get-PSDrive -Name $volume).Free / 1GB, 1)
if ($freeGb -lt 10) {
  throw "runner volume $volume has $freeGb GB free; Windows CI requires at least 10 GB"
}
Write-Output "WINDOWS-PREFLIGHT disk OK: $freeGb GB free on $volume"

# 2. ACL. The task root is new for this run, attempt and job, owned by the runner account and
#    granted full control. A directory directly below a volume root can inherit an ACL that only
#    grants `Authenticated Users` Modify, so the grant is made explicitly, read back, and probed
#    with a real write instead of being assumed.
$taskRoot = Join-Path $env:RUNNER_TEMP "dsh-ops-$($env:GITHUB_RUN_ID)-$($env:GITHUB_RUN_ATTEMPT)-$($env:GITHUB_JOB)"
if (Test-Path -LiteralPath $taskRoot) { throw "task root already exists; refusing to reuse it: $taskRoot" }
New-Item -ItemType Directory -Path $taskRoot -ErrorAction Stop | Out-Null
& icacls.exe $taskRoot /grant "${principal}:(OI)(CI)F" /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw "icacls failed to grant full control on $taskRoot (exit $LASTEXITCODE)" }
$aclText = (& icacls.exe $taskRoot 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) { throw "icacls failed to read back the ACL of $taskRoot (exit $LASTEXITCODE)" }
if ($aclText -notmatch [regex]::Escape($env:USERNAME)) { throw "ACL read-back on $taskRoot does not name $env:USERNAME" }
$probe = Join-Path $taskRoot 'acl-probe.txt'
Set-Content -LiteralPath $probe -Value 'ok' -Encoding ascii -ErrorAction Stop
if ((Get-Content -Raw -LiteralPath $probe -ErrorAction Stop).Trim() -ne 'ok') { throw "write probe failed in $taskRoot" }
Remove-Item -LiteralPath $probe -Force -ErrorAction Stop
Write-Output "WINDOWS-PREFLIGHT acl OK: $taskRoot full control for $principal"

# 3. Toolchain. The legs build with Node and Rust installed by .github/actions/setup; the Rust
#    channel must match native/rust-toolchain.toml and Node must satisfy the declared floor. `git`
#    is needed by the release tag guard and the checkout, `npm` by every leg.
foreach ($tool in @('node', 'npm', 'cargo', 'rustc', 'git')) {
  if ($null -eq (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool is not available on the Windows runner"
  }
}
$toolchainFile = Join-Path $env:GITHUB_WORKSPACE 'native/rust-toolchain.toml'
$toolchain = Get-Content -Raw -LiteralPath $toolchainFile -ErrorAction Stop
$channel = [regex]::Match($toolchain, 'channel\s*=\s*"([^"]+)"').Groups[1].Value
if ([string]::IsNullOrWhiteSpace($channel)) { throw 'native/rust-toolchain.toml pins no Rust channel' }
$rustcVersion = ((& rustc --version) | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw "rustc --version failed (exit $LASTEXITCODE)" }
if ($rustcVersion -notmatch [regex]::Escape($channel)) {
  throw "rustc reports '$rustcVersion', which does not match the pinned channel $channel"
}
$nodeVersion = ((& node --version) | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw "node --version failed (exit $LASTEXITCODE)" }
$nodeParsed = $null
if (-not [version]::TryParse(($nodeVersion.TrimStart('v') -replace '-.*$', ''), [ref]$nodeParsed)) {
  throw "cannot parse the Node version '$nodeVersion'"
}
if ($nodeParsed -lt [version]'24.22.3') {
  throw "Node $nodeVersion is below the declared floor 24.22.3"
}
Write-Output "WINDOWS-PREFLIGHT toolchain OK: node $nodeVersion, rustc $rustcVersion (channel $channel), git on PATH"
Write-Output 'WINDOWS-PREFLIGHT OK'
