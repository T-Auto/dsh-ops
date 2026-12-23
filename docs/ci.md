# CI

中文版本：[ci.zh.md](ci.zh.md)。

Three workflows, one gate — and every merge-gating job is a real gate. This page is the map: what
runs, what actually blocks a merge, how to reproduce any of it locally, and the repository settings
that make the gate real. The intent is that a reviewer can trust a green PR without re-running
anything by hand, and that a red check is never something to "read and ignore".

## What runs

| Workflow | Trigger | Blocks a merge? | Purpose |
| --- | --- | --- | --- |
| `ci.yml` — **Cross-platform validation** | `push: main`, `pull_request` (no filters), `merge_group`, manual dispatch | **Yes** (via the single `CI required` check) | The functional gate on Linux x64, macOS arm64, macOS Intel and Windows x64, plus the declared Node floor, the source size gate, workflow lint, Rust lint and the tool trial. Windows runs in the dedicated Hyper-V sandbox, never on the runner host |
| `sync-master.yml` — **Sync master with main** | `push: main`, manual dispatch | No | Fast-forwards the `master` mirror; fast-forward only, so a divergent `master` fails loudly |
| `release.yml` — **Release** | `push: v*` tags, manual dispatch | No (but it publishes) | Builds the four declared targets, gates them, and publishes the GitHub Release. Nothing here runs on a branch or a pull request. Windows native builds and the release gate run in the dedicated Hyper-V sandbox. `release.yml` is **active**: v0.5.0 was published by it |

`sync-master.yml` is not a gate and never touches `main`. It exists so the `master` mirror cannot go
stale by accident.

### Jobs inside `ci.yml` — all of them are gates

| Job | Runner | Blocking? | What it proves |
| --- | --- | --- | --- |
| `validate` | matrix: `ubuntu-24.04` (linux-x64), `macos-latest` (darwin-arm64), `macos-15-intel` (darwin-x64), `[self-hosted, windows, dsh-ops-sandbox]` (win32-x64) | **Yes** | `scripts/verify-gate.mjs --target <leg>` on each shipped platform: `cargo test --workspace --locked`, the native worker builds, no unauthorised skips (`DSH_OPS_REQUIRE_RUNTIME=1` on POSIX turns a missing runtime into a failure), every suite file on disk was collected, and the staged and packed artifact pass `native-runtime check`. `--target` makes the gate refuse a runner of another platform. The Linux leg also stages the **musl static-pie worker over the host build before the suites run** (`--worker-target x86_64-unknown-linux-musl`), so the suites exercise the binary that is published. The Windows leg starts the isolated VM first and runs the same gate plus the UNC directory regression inside the VM's I: volume, using a fresh local SMB share. Each leg uploads `native-<target>` |
| `tools-trial` | `ubuntu-24.04` | **Yes** | Boots a real host and calls every published tool; a broken tool is a blocked merge |
| `alpha2-node-floor` | `ubuntu-24.04` | **Yes** | `package.json` declares Node `^24.22.3 \|\| >=26.13.1`; this runs the same gate on the declared **floor** (24.22.3). The obsolete 22.19 lane was removed because it no longer matches `engines.node` |
| `workflow-lint` | `ubuntu-24.04` | **Yes** | `scripts/check-workflows.mjs`: every workflow parses, declares triggers/jobs/permissions, bounds each job with `timeout-minutes`, avoids `write-all` and `pull_request_target`, keeps `ci.yml`'s aggregate check wired to every blocking job, every job classified, the release path's guards present, and the Windows isolation boundaries intact. The job also runs `test/workflow-sandbox.test.mjs`, the positive and negative fixtures for that lint |
| `source-size` | `ubuntu-24.04` | **Yes** | `scripts/check-file-size.mjs`: every tracked code file stays at or under 1000 lines. The file set comes from `git ls-files`, so a new module is in scope the moment it is added |
| `rust-lint` | `ubuntu-24.04` | **Yes** | `cargo fmt --all --check` and `cargo clippy --workspace --all-targets -- -D warnings` for the Linux, Windows (`x86_64-pc-windows-msvc`) and macOS (`aarch64-apple-darwin`) targets, with the toolchain pinned by `native/rust-toolchain.toml`. The setup action installs every target; no workflow runs `rustup target add` itself. Code behind `#![cfg(windows)]` and `cfg(target_os = "macos")` compiles to nothing on Linux, so a Linux-only clippy never linted it; `clippy --target` type-checks without linking, so no extra runner is needed |
| `ci-required` | `ubuntu-24.04` | — (this is the check to require) | Collapses the jobs into one status: it fails unless every entry of `needs` is `success` (a skipped or cancelled job fails it too). The verdict is computed from `toJSON(needs)`, so a job in `needs` is judged by construction |

There are **no non-blocking jobs in `ci.yml`**. The former `continue-on-error` legs (Windows, Intel,
tools-trial) are gates: their red runs were real defects — DACL handling, Niubash execution, the pack
consumer — and a gate that "reads" a red leg is a gate that merges broken Windows code. Every job
in every workflow is a gate; there is no non-blocking measurement job.

The set of blocking jobs is stated once, in `scripts/check-workflows.mjs` (`EXPECTED_BLOCKING`).
Adding a job to `ci.yml` without classifying it fails `workflow-lint`; so does a `needs` list that
disagrees with the classification, a `validate` matrix that loses one of the four shipped targets,
or a verdict that stops reading every result. A job cannot quietly opt out of the gate.

### Measured durations

The table below is the last hosted-runner measurement (30-day window ending 2026-11-07). It is
historical for the Windows leg: the isolated VM adds snapshot restore, boot, source staging and
output copy, and those timings have **not** been re-measured here. The Linux/macOS rows remain the
reference for those legs.

| Job | p50 | p90 | p99 / max |
| --- | --- | --- | --- |
| `validate` (linux-x64) | 271 s | 389 s | 424 s |
| `validate` (darwin-arm64) | 249 s | 378 s | 581 s |
| `validate` (darwin-x64) | 494 s | 730 s | 1292 s |
| `validate` (win32-x64, pre-isolation hosted measurement) | 573 s | 1335 s | 1514 s |
| `tools-trial` | 42 s | 49 s | 209 s |
| `workflow-lint` | 11 s | 16 s | 193 s |
| `source-size` | 7 s | 12 s | 23 s |
| `ci-required` | 3 s | 4 s | 6 s |

Timeouts are set from these numbers with headroom (20 minutes for the POSIX legs, 30 for Intel,
45 for the isolated Windows VM), so a hung job fails in minutes rather than in the old 35-minute
default. The 411 MB Windows Bash payload is installed by `npm ci` in ~11 s on the hosted image; it
is not the reason the Windows leg is slow — the suites are.

### Windows isolation boundary

Windows CI never executes repository code on the runner host. Every Windows job runs on a runner
carrying the dedicated labels `[self-hosted, windows, dsh-ops-sandbox]`, and the first non-checkout
step is `.github/actions/windows-sandbox/start`. The host performs only trusted orchestration:
`actions/checkout` stages the source, the sandbox actions manage the VM, and `actions/upload-artifact`
/ `actions/download-artifact` transfer declared outputs. Build, test, gate, packaging and UNC work
all execute inside the VM through PowerShell Direct.

| Phase | Action | What it does |
| --- | --- | --- |
| Start | `.github/actions/windows-sandbox/start` | Validates inputs, takes an exclusive VM lock and owner marker, requires the controlled VM to be `Off`, restores the `clean-ci` snapshot, starts the VM, waits for PowerShell Direct, creates `I:\ci\<run>\{repo,home,tmp,dsh-home,npm-cache,cargo,unc}`, applies and reads back the ACL, and copies the checkout **one-way** into `repo`. Emits `vm-instance`, `run-id`, `vm-root` and `output-root` |
| Exec | `.github/actions/windows-sandbox/exec` | Copies declared `imports` from the host workspace into the VM under the `repo/` checkout, executes the named checked-in script with `Invoke-Command -VMName ... -FilePath ...` (the script writes artifacts under `repo/`), and copies declared `exports` back into the host staging directory `.sandbox-out/<run-id>`. Mapping paths are relative to the VM run root, so mappings name `repo/...` explicitly. Emits `SANDBOX-exec OK/FAIL` |
| Cleanup | `.github/actions/windows-sandbox/cleanup` | Runs with `if: always()`, stops the controlled VM, restores the clean snapshot and clears only this run's owner marker. It emits `SANDBOX-cleanup OK/FAIL`; a cleanup failure fails the job without masking an earlier failure |

The action interface is:

- inputs: `snapshot` (default `clean-ci`), `run-id`, `disk-root` (default `I:\`), `repo-source`
- output: `vm-instance` (plus `run-id`, `vm-root`, `output-root`)
- logs: `SANDBOX-start OK/FAIL`, `SANDBOX-exec OK/FAIL`, `SANDBOX-cleanup OK/FAIL`

Host and guest boundaries:

- **Host:** only trusted orchestration. No repository build, test, install or packaging command
  runs on the host. The checkout is an input, never executed there.
- **Guest:** all CI data lives below `I:\ci\<run>\`; the VM system drive is not used for data,
  caches or test roots. Windows environment variables (`USERPROFILE`, `TEMP`, `TMP`, `DSH_HOME`,
  `npm_config_cache`, `CARGO_HOME`) are pinned inside the run root, and `DSH_OPS_REQUIRE_RUNTIME=1`
  is set. The host system drive, administrative shares and `localhost` administrative shares are
  forbidden in workflows and in the sandbox scripts.
- **Inputs:** the checkout is copied one-way from host to VM; the VM cannot write the host path.
- **Outputs:** only declared `exports` cross back, into a new `.sandbox-out/<run-id>` directory;
  cleanup never recursively deletes a concatenated host path.
- **UNC regression:** the VM creates a fresh local SMB share for `I:\ci\<run>\unc`, runs the
  ignored `ops-search` UNC test against it, and removes the share. No administrative share is used.
- **Exclusivity:** one controlled VM, one owner marker and one named lifecycle lock. A busy or
  stale VM fails the start instead of waiting or sharing. Cleanup only touches the VM when the
  owner marker matches the run and job; it never deletes VMs, disks, snapshots or host paths.

Runner prerequisites for the self-hosted host:

1. A Windows runner with Hyper-V and the labels `self-hosted`, `windows`, `dsh-ops-sandbox` only
   (never shared with generic jobs). Its working directory must be on a non-system volume because
   the sandbox refuses a host path on the system drive.
2. One dedicated VM named `dsh-ops-ci-sandbox`, kept `Off` between jobs, with a snapshot named
   `clean-ci` and an `I:` data disk. The snapshot has Node 24.22.3+, the Rust channel pinned by
   `native/rust-toolchain.toml` with `rustfmt`/`clippy` and the shipped targets, Visual Studio
   Build Tools (with `DSH_OPS_VCVARS64` pointing at `vcvars64.bat`), `git` and `gh` on `PATH`.
3. No other workflow or operator job uses that VM. The VM's notes field is reserved for the owner
   marker; a non-empty unrelated note makes the action fail closed until an operator clears it.

Failure acceptance:

- Create, lock, snapshot restore, ACL write or read-back, start, PowerShell readiness, exec or
  cleanup failure makes the job red. There is no `continue-on-error`, no retry that hides a
  failure, no hosted-runner fallback and no host-side fallback step.
- Cleanup always runs after a failed start or exec. If cleanup itself fails, the job stays red and
  the earlier failure is still reported.
- Safe static checks: `node scripts/check-workflows.mjs` and
  `node test/run.mjs workflow-sandbox` (positive and negative fixtures). They verify structure and
  anti-fallback rules only; they are **not** a VM execution.
- Real VM acceptance is done on the self-hosted host with a dedicated run and must show all three
  lines `SANDBOX-start OK`, `SANDBOX-exec OK`, `SANDBOX-cleanup OK`. To exercise failure paths,
  use a disposable test VM or a deliberately bad input (for example a missing snapshot or an
  already-owned VM) and confirm `SANDBOX-start FAIL` plus `SANDBOX-cleanup OK/FAIL`; never test by
  deleting host files or VMs.
- This task was validated statically only: no self-hosted Hyper-V runner or VM is available in the
  task sandbox, so no VM run was claimed or performed.

### Toolchains and the cargo cache

Every POSIX workflow installs Node and Rust through `.github/actions/setup`. It reads the Rust channel from
`native/rust-toolchain.toml`, the only place a workflow or the action states the version, and it owns
the `rust-components` and `rust-targets` inputs so no workflow runs `rustup target add` itself;
`workflow-lint` rejects a hand-written `rustup toolchain install`, `rustup target add` or
`cargo +<version>`. The commands in these docs still name the channel, because they run from the
repository root where rustup sees no `rust-toolchain.toml`.

The Windows sandbox does not run the setup action on the host (it is repository code). The clean VM
snapshot already carries the pinned Node/Rust toolchain, and each Windows step script verifies the
versions before running; the snapshot prerequisites are listed under
[Windows isolation boundary](#windows-isolation-boundary).

The cargo cache stores **dependencies only**. A checkout resets every mtime, so incremental state and
the workspace crates' own artifacts are rebuilt whatever the cache held; excluding them (and building
with `CARGO_INCREMENTAL=0` and line-table debuginfo) shrinks a test build's `native/target` from
1027 MiB to 478 MiB, of which 287 MiB is dependencies, and compiles it in 9 s instead of 14 s. Those
numbers are from a Linux arm64 container, not a hosted runner; the runners' own cache sizes are in
the run logs. Cache rules:

- The key is scoped by job, OS and architecture, because jobs build different profiles and targets
  and a shared key lets whichever job missed first decide what the others restore.
- `rust-toolchain.toml` and the action itself are hashed into the fixed part of the key; only the
  `Cargo.lock` hash may fall back. A new compiler or new flags therefore start cold, instead of
  restoring the old compiler's tree and saving it again with new artifacts piled on top. A dependency
  bump still reuses everything else.
- Only a push saves. A pull request, merge group or manual run restores what protected branches
  saved and writes nothing, so a feature branch cannot evict the entries the next merge needs. A
  pull request after a lockfile change compiles the changed dependencies once; the push to `main`
  that follows saves the new entry.
- `release.yml` passes `cache: 'false'`: shipped bytes are never produced from a restored artifact,
  and a dispatch would never hit an entry only pushes write.
- The exclusions match crate names by prefix (`ops-*`, `dsh-ops-*`), so `workflow-lint` fails if
  `native/Cargo.lock` gains a local crate outside them.

## Reproduce it locally

CI commands are only run inside the compliant isolated environment. On Linux/macOS the recipe
below runs in a disposable container or VM; on Windows it must run inside the dedicated Hyper-V VM
or another disposable isolated VM, never on the shared host. The Windows section below is written
for the VM's `I:` volume. No local recipe is a substitute for the VM acceptance in the previous
section.

```bash
npm ci --ignore-scripts --registry=https://registry.npmjs.org
cargo test --workspace --locked --manifest-path native/Cargo.toml
npm run build:ptc

# The gate, exactly as CI runs it (POSIX: a skipped runtime suite is a failure, not a pass)
DSH_HOME=$(mktemp -d) node scripts/verify-gate.mjs --skip-install

# The structural gates
node scripts/check-workflows.mjs
node scripts/check-file-size.mjs
node test/run.mjs workflow-sandbox

# Rust formatting and lints, with the toolchain the repository pins, for every shipped OS family.
# A local POSIX checkout can add the foreign targets once; CI installs them through setup.
rustup target add x86_64-pc-windows-msvc aarch64-apple-darwin
cargo +1.97.1 fmt --all --check --manifest-path native/Cargo.toml
cargo +1.97.1 clippy --workspace --all-targets --locked --manifest-path native/Cargo.toml \
  --target x86_64-unknown-linux-gnu --target x86_64-pc-windows-msvc --target aarch64-apple-darwin -- -D warnings

# The tool trial (a gate in CI)
node scripts/tools-trial.mjs
```

### Windows local gate inside the isolated VM

Run this recipe **inside the VM** at a short task root under `I:\ci` (about 40 characters or less),
never on the runner host. Two Windows Niubash suites prepare a version directory named after the
pinned payload digest with a `mkdtemp` suffix below the suite home. Windows limits a directory path
to 248 characters (measured: 250 fails, 213 passes), so a long temporary root fails with
`ENAMETOOLONG` before any assertion runs even though the payload is intact. `niubash-consumer` also
installs the packed artifact with `npm install --offline`, and `npm ci` caches the `semver@7.8.6`
tarball but not its packument, so a cold isolated cache fails with `ENOTCACHED`.

Keep `USERPROFILE`, `DSH_HOME`, `CARGO_HOME` and the npm cache inside that root, and shorten only
`TEMP`/`TMP`. Never assign `HOME`/`$HOME`: the harness refuses a home it did not create, and an
override has moved user data before. A task root directly below a volume root inherits an ACL that
grants `Authenticated Users` only Modify, while the runner claims every fixture with
`icacls /setowner`; grant the account full control on the task root once, or the runner silently
falls back to another temporary directory.

```powershell
# Inside the disposable VM only. The task root is on the VM's isolated I: volume.
$task = 'I:\ci\local\short'                     # about 40 characters or less, below I:\ci
New-Item -ItemType Directory -Force "$task\tmp", "$task\logs", "$task\npm-cache", "$task\home", "$task\dsh-home", "$task\cargo" | Out-Null
icacls $task /grant "$($env:USERNAME):(OI)(CI)F" /T /C /Q

$env:TEMP = "$task\tmp"; $env:TMP = "$task\tmp"; $env:TMPDIR = "$task\tmp"
$env:USERPROFILE = "$task\home"                  # account files stay in the task root
$env:DSH_HOME = "$task\dsh-home"
$env:npm_config_cache = "$task\npm-cache"        # never the repository or the account cache
$env:CARGO_HOME = "$task\cargo"
$env:DSH_OPS_REQUIRE_RUNTIME = '1'               # a skip is not a pass, as on POSIX
$env:DSH_OPS_SUITE_TIMEOUT_MS = '300000'         # the gate's own deadline, unchanged

# Check the preinstalled toolchain matches native/rust-toolchain.toml before building.
rustc --version
node --version

# npm ci caches the tarball but not the packument the offline consumer needs.
npm cache add semver@7.8.6 --registry=https://registry.npmjs.org

npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run build
npm run stage:niubash                           # downloads the pinned 33 MB archive once
$env:DSH_OPS_NIUBASH_ARCHIVE = "$(Get-Location)\dist\downloads\niubash-v1.5.0-win-x64.tar.gz"
$env:DSH_OPS_TEST_NIUBASH = "$(Get-Location)\runtime\win32-x64\niubash\niu.exe"

# The three environment-sensitive suites, one at a time: niubash-consumer's npm pack rebuilds
# shared lib/, so it must not overlap a suite that imports lib/.
node test/run.mjs niubash-preparation.test.mjs     # 18/18
node test/run.mjs niubash-workspace-mode.test.mjs  # 1/1
node test/run.mjs niubash-consumer.test.mjs        # 1/1, including security-host 11/11
```

The recipe measured 18/18 (5.67 s), 1/1 (0.34 s) and 1/1 including `niubash-security-host` 11/11
(41.22 s), each exit code 0, with no source, assertion or deadline change; commands, exit codes and
logs are in [the recipe record](TASK-0142-门禁环境配方修复记录.md). If a run still prints
`ENAMETOOLONG` or `ENOTCACHED`, the temporary root or the cache is wrong — these are environment
failures, not source regressions, so do not extend a timeout or widen a skip list. The runner prints
the fixed `temp root` it actually selected on its second line; a path other than the short one means
the candidate was rejected by the fixture-ownership probe above.

`native/rust-toolchain.toml` is the single source of the Rust version: it lists 1.97.1 with `rustfmt`
and `clippy`. POSIX workflows install the channel and any extra targets only through
`.github/actions/setup`; the Windows VM snapshot must match that channel and target set
(`workflow-lint` asserts the workflow/setup split, and the Windows step scripts verify the snapshot).

`DSH_OPS_SUITE_TIMEOUT_MS` is set in CI (300 s on every platform). A deadline is a
failure, never retried. Suites run in a bounded worker pool (host available parallelism by default);
set `DSH_OPS_TEST_JOBS=1` for serial diagnosis or a positive integer for an explicit concurrency cap.
Each suite keeps its own process, temporary home and deadline. The runner picks a fixed, per-checkout
temporary root outside the repository — from the ambient TEMP through the account's own temporary
directories, never the checkout itself — and gives each suite a private pair of sibling directories
below that root: one as `DSH_HOME`, one as TEMP/TMP. A fixture root inside the checkout would otherwise
resolve the checkout's own `node_modules` by walking up the tree and inherit an ACL that refuses the
harness's owner claim, so the same suite answered differently depending on the caller's TEMP. Output is printed as a completed suite
block with elapsed time, followed by the ten slowest suites. Three suites run exclusively after the
pool: `niubash-consumer` because prepack rebuilds shared `lib/`, `permissions` because its real
PowerShell ACL work, host boot and PTC launches fit the 120-second deadline alone but exceed it
alongside a dozen CPU-bound suites, and `niubash-faces-consistency` because one `winuxcmd` spawn per
declared face fits alone but exceeded its unchanged deadline during a 16-worker run. The runner also
pre-warms the legacy MSYS fixture for `permissions` before that suite's deadline starts: one cold
staging pass costs 12–34 s on a loaded host against the suite's own 10-second command budget, and that
setup is fixture work rather than the behaviour under test. The suite still calls production
`confinedBash` and still asserts the prepared runtime lives below its `DSH_HOME`. The deadlines
themselves are unchanged. Other Niubash suites copy the frozen source into their own temporary homes,
and the suites that execute the staged Niubash tree (`niubash-faces-consistency`,
`niubash-security-host`) get a private copy of it below their own home, so a shared staged tree is
never executed or written concurrently.

## The required check and the ruleset

`main`, `0.3.2` and `release/0.4.0` are protected by the ruleset template in
`.github/required-ci-ruleset.json`: pull request required, `CI required` required as a status check,
strict (up to date with the base), no bypass actors, no force pushes — and a merge queue, which is
part of the same ruleset write.

Applying it is a **one-time admin action**; the repository cannot grant it to itself:

```bash
# Dry run: prints the desired vs live fingerprint and writes nothing.
node scripts/apply-ruleset.mjs

# Apply once, from a machine holding an admin token. The merge queue is enabled by the same write.
GH_ADMIN_TOKEN=… node scripts/apply-ruleset.mjs --apply
```

`scripts/check-workflows.mjs` keeps the template honest offline; `scripts/apply-ruleset.mjs` is the
only thing that talks to the live API and it is never run by CI.

Require **`CI required`**, not the per-platform names: the matrix expands into one check per runner,
so requiring those names by hand means keeping them in sync forever and losing the gate the day a
runner label changes.

## Fork pull requests

Two GitHub mechanics decide whether a pull request runs anything at all:

- For a `pull_request` event GitHub reads the workflow files **from the pull request itself**, not
  from `main`. A branch whose head predates the live `ci.yml` therefore starts no run, and the
  checks listed above only appear once the branch carries a `pull_request` trigger.
- The first run for a pull request opened from a fork waits for a maintainer to approve it
  (`action_required`); every later push to that branch runs without a new approval. A fork PR whose
  run never starts shows a red X with no jobs — that is the approval gate, not a code failure.
  Approving one is a write on the run, not on the branch:

  ```bash
  gh api -X POST repos/T-Auto/dsh-ops/actions/runs/<run-id>/approve
  ```

A pull request whose head is a branch of this repository runs immediately and needs neither.

## How to add a job

1. Add it to `ci.yml`, installing POSIX toolchains with `uses: ./.github/actions/setup`.
   A Windows job must use the `[self-hosted, windows, dsh-ops-sandbox]` labels, start with
   `.github/actions/windows-sandbox/start`, run every build/test/package command through
   `.github/actions/windows-sandbox/exec` (or an `Invoke-Command -VMName ... -FilePath ...` run
   step inside the VM), and end with an `if: always()` cleanup step. Do not run the repository
   setup action or any build command on the Windows host.
2. Add its id to `EXPECTED_BLOCKING` in `scripts/check-workflows.mjs` and to `ci-required`'s `needs`.
   The verdict reads `needs` itself, so there is no second list to edit.
3. Run `node scripts/check-workflows.mjs` and `node test/run.mjs workflow-sandbox` locally — both
   fail until the workflow, action interface and fixtures agree.

A job that genuinely cannot gate a merge does not belong in `ci.yml`. Every current workflow is a
gate; there is no non-blocking measurement workflow.

## When it is red

Every gate has a log line with a meaning and a local command that reproduces it. The dictionary is
[ci-troubleshooting.md](ci-troubleshooting.md) (中文：[ci-troubleshooting.zh.md](ci-troubleshooting.zh.md)):
start there before changing a timeout, widening a skip list, or re-running a deterministic failure.

## Known limits, stated rather than hidden

- **`actionlint` is not used.** It cannot be installed on these runners without network installs, so
  `scripts/check-workflows.mjs` covers the structural half of what it does (triggers, permissions,
  job shape, the aggregate-check wiring, the release guards, and the Windows isolation/fallback
  rules), with positive and negative fixtures in `test/workflow-sandbox.test.mjs`. Expression-level
  type checking is not covered.
- **The Windows VM path is statically validated here, not executed here.** This task had no
  self-hosted Hyper-V runner or VM; the first real run must confirm the three `SANDBOX-* OK` lines
  and exercise the failure boundaries on a disposable VM. Ops tasks that create or clean VMs on the
  host are outside the repository and must follow the same fail-closed rules.
- **One native concurrency window is still open.** `linux-protocol`'s "concurrent replaces of one
  file are atomic" has failed on `macos-latest` in unrelated runs (#163). It is a real window in the
  native publication path (#168), not a test defect; a stress reproduction is the prerequisite for
  fixing it, and until then it is tracked rather than papered over with a retry.
