Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-Native {
  param([string]$Label, [scriptblock]$Action)
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "$Label exited with code $LASTEXITCODE" }
}

function Initialize-VmContext {
  param($Context)
  $runRoot = [string]$Context.RunRoot
  $repoRoot = [string]$Context.RepoRoot
  if ($runRoot -notmatch '^I:\\ci\\[A-Za-z0-9][A-Za-z0-9._-]*$') {
    throw "VM run root is not under the isolated I: volume: $runRoot"
  }
  if (-not (Test-Path -LiteralPath $repoRoot -PathType Container)) {
    throw "VM repository copy is missing: $repoRoot"
  }
  foreach ($dir in @('home', 'tmp', 'dsh-home', 'npm-cache', 'cargo', 'unc')) {
    if (-not (Test-Path -LiteralPath (Join-Path $runRoot $dir) -PathType Container)) {
      throw "VM run directory is missing: $dir"
    }
  }
  if ($null -ne $Context.Env) {
    foreach ($entry in @($Context.Env)) {
      $key = [string]$entry.Name
      if ($key -notmatch '^(GH_TOKEN|GITHUB_[A-Z_]+)$') {
        throw "refusing to inject unexpected environment variable: $key"
      }
      Set-Item -Path "Env:$key" -Value ([string]$entry.Value)
    }
  }
  $env:USERPROFILE = Join-Path $runRoot 'home'
  $env:HOME = $env:USERPROFILE
  $env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'AppData\Local'
  $env:TEMP = Join-Path $runRoot 'tmp'
  $env:TMP = $env:TEMP
  $env:TMPDIR = $env:TEMP
  $env:DSH_HOME = Join-Path $runRoot 'dsh-home'
  $env:npm_config_cache = Join-Path $runRoot 'npm-cache'
  $env:CARGO_HOME = Join-Path $runRoot 'cargo'
  $env:DSH_OPS_REQUIRE_RUNTIME = '1'
  $env:DSH_OPS_SUITE_TIMEOUT_MS = '300000'
  $env:CI = 'true'
  New-Item -ItemType Directory -Path $env:LOCALAPPDATA -Force | Out-Null
  foreach ($p in @($env:USERPROFILE, $env:TEMP, $env:DSH_HOME, $env:npm_config_cache, $env:CARGO_HOME)) {
    if (-not ([IO.Path]::GetFullPath($p)).StartsWith([IO.Path]::GetFullPath($runRoot), [StringComparison]::OrdinalIgnoreCase)) {
      throw "environment path escaped the VM run root: $p"
    }
  }
  Set-Location -LiteralPath $repoRoot
}

function Assert-VmToolchain {
  param([string]$RepoRoot)
  $toolchain = Get-Content -Raw -LiteralPath (Join-Path $RepoRoot 'native\rust-toolchain.toml')
  $match = [regex]::Match($toolchain, 'channel\s*=\s*"([^"]+)"')
  if (-not $match.Success) { throw 'native/rust-toolchain.toml pins no Rust channel' }
  $channel = $match.Groups[1].Value
  $rustc = (& rustc.exe --version 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'rustc is not available inside the sandbox image' }
  if ($rustc -notmatch ('^rustc ' + [regex]::Escape($channel) + '(\s|\()')) {
    throw "sandbox Rust does not match native/rust-toolchain.toml (want $channel, got $rustc)"
  }
  $node = (& node.exe --version 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Node.js is not available inside the sandbox image' }
  if ($node -notmatch '^v(\d+)\.(\d+)\.(\d+)$') { throw "unexpected Node.js version: $node" }
  $major = [int]$Matches[1]
  $minor = [int]$Matches[2]
  $patch = [int]$Matches[3]
  $atLeast24223 = $major -gt 24 -or ($major -eq 24 -and ($minor -gt 22 -or ($minor -eq 22 -and $patch -ge 3)))
  $atLeast26131 = $major -gt 26 -or ($major -eq 26 -and ($minor -gt 13 -or ($minor -eq 13 -and $patch -ge 1)))
  if (-not ($atLeast24223 -or $atLeast26131)) {
    throw "Node.js $node is outside the declared range ^24.22.3 || >=26.13.1"
  }
  Write-Output "toolchain node $node rust $channel"
}

function Assert-PathWithinRunRoot {
  param([string]$RunRoot, [string]$Path, [string]$Name)
  $root = [IO.Path]::GetFullPath($RunRoot).TrimEnd('\')
  $full = [IO.Path]::GetFullPath($Path)
  if ($full -ne $root -and -not $full.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "$Name escaped the VM run root: $Path"
  }
}
