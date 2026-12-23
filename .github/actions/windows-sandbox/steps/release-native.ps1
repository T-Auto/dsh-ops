param($Context)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path ([string]$Context.RepoRoot) '.github\actions\windows-sandbox\steps\vm-common.ps1')

Initialize-VmContext $Context
$repo = [string]$Context.RepoRoot
Assert-VmToolchain $repo

Invoke-Native 'npm ci' { & npm.cmd ci --ignore-scripts --registry=https://registry.npmjs.org }
Invoke-Native 'npm run build' { & npm.cmd run build }
Invoke-Native 'cargo build release' {
  & cargo.exe build --release --locked --manifest-path native/Cargo.toml --target x86_64-pc-windows-msvc
}
Invoke-Native 'stage runtime' {
  & node.exe bin/native-runtime.mjs stage --platform win32-x64 --input native/target/x86_64-pc-windows-msvc/release
}

$fixture = Join-Path ([string]$Context.RunRoot) 'release-legacy-bash'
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
$env:DSH_HOME = Join-Path ([string]$Context.RunRoot) 'dsh-home'
Invoke-Native 'build bash ipc' { & npm.cmd run build:bash-ipc }
Invoke-Native 'stage niubash' { & npm.cmd run stage:niubash }

$runtime = Join-Path $repo 'runtime\win32-x64'
foreach ($relative in @('provenance.json', 'dsh-ops-worker.exe', 'niubash\niu.exe')) {
  if (-not (Test-Path -LiteralPath (Join-Path $runtime $relative) -PathType Leaf)) {
    throw "release runtime is missing $relative"
  }
}
foreach ($relative in @('bash-ipc\provenance.json', 'bash-ipc\opsipc.dll', 'bash-ipc\opsnt.dll')) {
  if (-not (Test-Path -LiteralPath (Join-Path $runtime $relative) -PathType Leaf)) {
    throw "release runtime is missing $relative"
  }
}
