# CI

中文版本：[ci.zh.md](ci.zh.md)。

Three workflows, one gate — and every merge-gating job is a real gate. This page is the map: what
runs, what actually blocks a merge, how to reproduce any of it locally, and the repository settings
that make the gate real. The intent is that a reviewer can trust a green PR without re-running
anything by hand, and that a red check is never something to "read and ignore".

## What runs

| Workflow | Trigger | Blocks a merge? | Purpose |
| --- | --- | --- | --- |
| `ci.yml` — **Cross-platform validation** | `push: main`, `pull_request` (no filters), `merge_group`, manual dispatch | **Yes** (via the single `CI required` check) | The functional gate on Linux x64, macOS arm64, macOS Intel and Windows x64, plus the declared Node floor, the source size gate, workflow lint, Rust lint and the tool trial. Windows runs on the GitHub-hosted `windows-2025` image |
| `sync-master.yml` — **Sync master with main** | `push: main`, manual dispatch | No | Fast-forwards the `master` mirror; fast-forward only, so a divergent `master` fails loudly |
| `release.yml` — **Release** | `push: v*` tags, manual dispatch | No (but it publishes) | Builds the four declared targets, gates them, and publishes the GitHub Release. Nothing here runs on a branch or a pull request. The Windows native build and the Windows release gate run on the GitHub-hosted `windows-2025` image. `release.yml` is **active**: v0.5.0 was published by it |

`sync-master.yml` is not a gate and never touches `main`. It exists so the `master` mirror cannot go
stale by accident.

### Jobs inside `ci.yml` — all of them are gates

| Job | Runner | Blocking? | What it proves |
| --- | --- | --- | --- |
| `validate` | matrix: `ubuntu-24.04` (linux-x64), `macos-latest` (darwin-arm64), `macos-15-intel` (darwin-x64), `windows-2025` (win32-x64) | **Yes** | `scripts/verify-gate.mjs --target <leg>` on each shipped platform: `cargo test --workspace --locked`, the native worker builds, no unauthorised skips (`DSH_OPS_REQUIRE_RUNTIME=1` on POSIX turns a missing runtime into a failure), every suite file on disk was collected, and the staged and packed artifact pass `native-runtime check`. `--target` makes the gate refuse a runner of another platform. The Linux leg also stages the **musl static-pie worker over the host build before the suites run** (`--worker-target x86_64-unknown-linux-musl`), so the suites exercise the binary that is published. The Windows leg runs a preflight (disk, ACL, pinned toolchain) and, after the gate, the UNC directory regression against a uniquely named local SMB share below `RUNNER_TEMP`. Each leg uploads `native-<target>` |
| `tools-trial` | `ubuntu-24.04` | **Yes** | Boots a real host and calls every published tool; a broken tool is a blocked merge |
| `alpha2-node-floor` | `ubuntu-24.04` | **Yes** | `package.json` declares Node `^24.22.3 \|\| >=26.13.1`; this runs the same gate on the declared **floor** (24.22.3). The obsolete 22.19 lane was removed because it no longer matches `engines.node` |
| `workflow-lint` | `ubuntu-24.04` | **Yes** | `scripts/check-workflows.mjs`: every workflow parses, declares triggers/jobs/permissions, bounds each job with `timeout-minutes`, avoids `write-all` and `pull_request_target`, keeps `ci.yml`'s aggregate check wired to every blocking job, every job classified, the release path's guards present, and the hosted-Windows rules intact (`windows-2025` only, no self-hosted runner, Hyper-V, in-VM command or historical sandbox action in an active workflow). The job also runs `test/workflow-sandbox.test.mjs`, the positive and negative fixtures for that lint |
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

The table below is the last hosted-runner measurement (30-day window ending 2026-11-07). Windows is
back on a GitHub-hosted image (`windows-2025`), so the pre-isolation Windows row is again the
reference; the `windows-2025` image itself has **not** been re-measured here. The Linux/macOS rows
remain the reference for those legs.

| Job | p50 | p90 | p99 / max |
| --- | --- | --- | --- |
| `validate` (linux-x64) | 271 s | 389 s | 424 s |
| `validate` (darwin-arm64) | 249 s | 378 s | 581 s |
| `validate` (darwin-x64) | 494 s | 730 s | 1292 s |
| `validate` (win32-x64, hosted measurement) | 573 s | 1335 s | 1514 s |
| `tools-trial` | 42 s | 49 s | 209 s |
| `workflow-lint` | 11 s | 16 s | 193 s |
| `source-size` | 7 s | 12 s | 23 s |
| `ci-required` | 3 s | 4 s | 6 s |

Timeouts are set from these numbers with headroom (20 minutes for the POSIX legs, 30 for Intel,
45 for the Windows leg), so a hung job fails in minutes rather than in the old 35-minute default.
The 411 MB Windows Bash payload is installed by `npm ci` in ~11 s on the hosted image; it is not
the reason the Windows leg is slow — the suites are.

### Windows on GitHub-hosted runners

Windows CI and the Windows release jobs execute on the GitHub-hosted `windows-2025` image. Each job
gets a fresh, ephemeral machine, so no runner host, VM, snapshot or shared state outlives a run.
There is no self-hosted runner label, no Hyper-V, no in-VM command and no fallback label:
`scripts/check-workflows.mjs` rejects `self-hosted`, `dsh-ops-sandbox`, `windows-latest`,
`windows-2022`, `windows-2019`, `windows-2016`, `Invoke-Command`, `VMName`, `Hyper-V` and any
reference to the historical sandbox action in an active workflow, and requires every Windows job and
matrix leg to use `windows-2025` exactly.

The hosted image has to satisfy the same capabilities the old isolated VM was provisioned with. Two
checked-in scripts verify them: the preflight runs on every Windows job, and the UNC regression runs
on the `ci.yml` Windows leg. Any failure is red — there is no skip, no warning-only path and no
`continue-on-error`:

| Requirement | Checked by | What is verified |
| --- | --- | --- |
| Disk capacity | `.github/actions/windows-hosted/scripts/preflight.ps1` | At least **10 GB** free on the volume that holds `RUNNER_TEMP` (the hosted image is documented at roughly 14 GB free; the leg installs the 411 MB Bash payload, the frozen Niubash payload, builds the worker and unpacks the tarball). The measured value is printed as `WINDOWS-PREFLIGHT disk OK` |
| ACL | preflight | A new task root `RUNNER_TEMP\dsh-ops-<run_id>-<run_attempt>-<job>` is created, granted full control to the runner account with `icacls /grant`, read back to confirm the account is named, and probed with a real write. A pre-existing root is refused, never reused |
| Toolchain | preflight | `node`, `npm`, `cargo`, `rustc` and `git` are on `PATH`; `rustc --version` contains the channel pinned in `native/rust-toolchain.toml`; Node is at least the declared floor **24.22.3**. Toolchains are installed by `.github/actions/setup` before the preflight, on every platform including Windows |
| UNC capability | `.github/actions/windows-hosted/scripts/unc-regression.ps1` | See the UNC rules below |

UNC regression rules (the capability check, not a skip):

- The share is limited to this run's own directory. The directory is
  `RUNNER_TEMP\dsh-ops-unc-<run_id>-<run_attempt>-<job>`; the share name is
  `dshops-ci-<run_id>-<run_attempt>-<job>`, unique per run, attempt and job.
- A pre-existing share or directory is refused (`throw`), never reused or deleted.
- The script creates the directory with an explicit full-control ACL, creates the SMB share with
  `New-SmbShare`, points `DSH_OPS_UNC_TEST_ROOT` at `\\localhost\<share>`, and runs
  `cargo test --locked --manifest-path native/Cargo.toml -p ops-search unc_directory -- --ignored`.
- The test must exit 0 **and** print `test result: ok. <N> passed` with N ≥ 1. A filtered or skipped
  run is a failure, not a pass.
- Cleanup removes only the share this script created (inside `if ($shareCreated)`) and only the
  directory it created. A cleanup failure turns the job red and never masks the original failure.
  Nothing outside the run's own resources is removed.

Failure acceptance:

- Preflight (disk, ACL, toolchain) or UNC create/test/cleanup failure makes the job red. There is
  no `continue-on-error`, no retry that hides a failure, no `if: false`, no skippable Windows step
  and no fallback runner.
- Every Windows step is gated only by `runner.os == 'Windows'` or
  `matrix.target == 'win32-x64'`; the Windows job itself is unconditional. The `CI required`
  verdict fails on any non-`success` result, so a missing, skipped, cancelled or failed Windows leg
  is never green.
- The historical in-VM sandbox remains on disk at `.github/actions/windows-sandbox/` as an
  **uninvoked historical implementation**. No active workflow references it. It is not deleted
  until the hosted-image capabilities and failure paths have been confirmed on the cloud; the lint
  still pins its destructive-command guards (no `Remove-Item`, no VM/disk/snapshot deletion, no host
  `C:` path) so a revival cannot start from a less safe state.

#### Migration map (TASK-0021 in-VM path → hosted `windows-2025`)

This is a step-by-step mapping, not a rollback: the gates, payloads, packaging and artifact
transfer stay; only the execution location and its capability checks changed.

| Area | Before (self-hosted Hyper-V) | After (GitHub-hosted) |
| --- | --- | --- |
| `ci.yml` Windows matrix leg | `runner: [self-hosted, windows, dsh-ops-sandbox]` | `runner: windows-2025` |
| `ci.yml` Windows steps before build | `windows-sandbox/start` → `exec` (`ci-validate.ps1`) → `cleanup` | `actions/setup` → `preflight.ps1` → `npm ci` → gate → `unc-regression.ps1`; no sandbox start/exec/cleanup |
| `ci.yml` toolchain install | setup action skipped on Windows; VM snapshot carried Node/Rust | setup action runs on Windows too; `preflight.ps1` verifies Node ≥ 24.22.3 and the pinned Rust channel |
| `ci.yml` gate | `verify-gate.mjs --skip-install --target win32-x64` inside `ci-validate.ps1` via `Invoke-Command -VMName` | same command as a normal `shell: bash` step on the hosted runner |
| `ci.yml` UNC regression | `I:\ci\<run>\unc` + `New-SmbShare dshops-ci` inside the VM | unique directory/share below `RUNNER_TEMP` via `unc-regression.ps1`; zero-test runs fail |
| `ci.yml` artifact upload | `${{ steps.sandbox.outputs.output-root }}/runtime/win32-x64/` | `runtime/win32-x64/` |
| `ci.yml` concurrency | `group: sandbox-${{ github.ref }}`, never cancel | `group: cross-platform-${{ github.ref }}`, cancel only a superseded pull-request run |
| `release.yml` native leg | `[self-hosted, windows, dsh-ops-sandbox]` + sandbox start/exec/cleanup (`release-native.ps1`) | `windows-2025`; hosted steps: setup (`cache: false`) → preflight → `npm ci` → build → cargo build → stage runtime → legacy Bash fixture + IPC → stage Niubash → upload `runtime/win32-x64/` |
| `release.yml` gate | `[self-hosted, windows, dsh-ops-sandbox]` + sandbox start/exec/cleanup (`release-gate.ps1`) | `windows-2025`; hosted steps: setup (`cache: false`) → preflight → moved-tag guard → `CI required` check → npm ci → tag/version check → download all four artifacts → host worker build → plugin build + legacy Bash fixture → `verify-gate.mjs --skip-install` + `bin/check-release.mjs` → assemble/check `dist-release` → upload `release-dist` |
| `release.yml` permissions | top-level `contents: read`; gate `contents: read` + `checks: read`; publish `contents: write` | unchanged; lint pins read-only default, tag-only publish and append-only upload |
| Workflow lint | VM-bound assertions + sandbox interface checks | hosted-Windows assertions (runner, setup, preflight, UNC, no virtualization), pinned preflight/UNC rules, historical-sandbox guards, release permission checks |
| Docs | “Windows isolation boundary” (Hyper-V VM) | this section |

#### Verification checklist

Static checks that run here (no network, no cloud, no project test execution by a review agent):

- [ ] `node scripts/check-workflows.mjs` — exits 0, counts the hosted-Windows rules.
- [ ] `node test/run.mjs workflow-sandbox` (or `DSH_HOME=$(mktemp -d) node test/workflow-sandbox.test.mjs`)
      — positive + negative fixtures pass; every negative case is rejected with the named rule.
- [ ] `git diff --check` — no whitespace errors.
- [ ] No active workflow matches `self-hosted`, `dsh-ops-sandbox`, `windows-latest`,
      `windows-2022`, `windows-2019`, `windows-2016`, `Hyper-V`, `Invoke-Command`,
      `windows-sandbox` or a host `C:` path.

Cloud checks that the first real run must confirm (see the table below; **not yet run**):

- [ ] `CI required` on a PR, a merge-group run and a push to `main`: `validate (win32-x64)` succeeds
      on `windows-2025`, no job is skipped or cancelled, and `CI required` is green only when all
      four legs and the other blocking jobs are.
- [ ] Windows logs contain `WINDOWS-PREFLIGHT disk OK`, `WINDOWS-PREFLIGHT acl OK`,
      `WINDOWS-PREFLIGHT toolchain OK`, `WINDOWS-PREFLIGHT OK`, `UNC-REGRESSION share OK`,
      `UNC-REGRESSION test OK`, `UNC-REGRESSION share removed`, `UNC-REGRESSION OK`.
- [ ] `release.yml` dispatch on a branch completes `native` and `gate` on `windows-2025` and stops
      at `publish`; a tag release uploads only missing assets.
- [ ] Failure paths on the hosted image: a deliberately short disk/ACL or an existing share makes
      the leg red, not green.

#### Pending cloud verification

This task was completed as a **static, local-only** change: no workflow was uploaded or triggered,
no CI run was started, and no release was published. The following are explicitly **unverified** and
must be confirmed by the first real `windows-2025` runs:

1. Free disk on the current `windows-2025` image is at least the 10 GB threshold and sufficient for
   the Bash payload, Niubash payload, worker build and tarball unpack.
2. `actions/setup-node@v7` + the setup action's `rustup` install work on `windows-2025`, and the
   installed Node/Rust versions satisfy `preflight.ps1`.
3. A uniquely named local SMB share below `RUNNER_TEMP` can be created, mounted as
   `\\localhost\<share>` and removed by the runner account on the hosted image; the `ops-search`
   UNC test passes at least one test.
4. The legacy Bash fixture, `npm run build:bash-ipc` and `npm run stage:niubash` succeed in the
   hosted workspace; `DSH_OPS_TEST_BASH` / `DSH_OPS_TEST_NIUBASH` are passed to the gate.
5. The Windows release gate (`verify-gate.mjs --skip-install`, `bin/check-release.mjs`,
   `build-platform-packages.mjs`) and artifact download/upload work on `windows-2025`.
6. Actual durations fit the 20/30/45-minute timeouts (the Windows row is a pre-isolation hosted
   measurement, not a `windows-2025` measurement).

### Toolchains and the cargo cache

Every workflow installs Node and Rust through `.github/actions/setup`, on Windows as on POSIX. It
reads the Rust channel from `native/rust-toolchain.toml`, the only place a workflow or the action
states the version, and it owns the `rust-components` and `rust-targets` inputs so no workflow runs
`rustup target add` itself; `workflow-lint` rejects a hand-written `rustup toolchain install`,
`rustup target add` or `cargo +<version>`. The commands in these docs still name the channel,
because they run from the repository root where rustup sees no `rust-toolchain.toml`.

The Windows preflight runs after the setup action and verifies the installed toolchain against the
same pins (Node ≥ 24.22.3, Rust channel from `native/rust-toolchain.toml`).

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
below runs in a disposable container or VM; on Windows use a disposable VM or the GitHub-hosted
`windows-2025` runner, never a shared machine. The Windows section below is written for a short
per-run task root below `RUNNER_TEMP`. No local recipe is a substitute for the cloud acceptance in
the previous section.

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

### Windows local gate

Run this recipe in a disposable Windows environment or on the hosted `windows-2025` runner, at a
short task root below `RUNNER_TEMP`. Two Windows Niubash suites prepare a version directory named
after the pinned payload digest with a `mkdtemp` suffix below the suite home. Windows limits a
directory path to 248 characters (measured: 250 fails, 213 passes), so a long temporary root fails
with `ENAMETOOLONG` before any assertion runs even though the payload is intact.
`niubash-consumer` also installs the packed artifact with `npm install --offline`, and `npm ci`
caches the `semver@7.8.6` tarball but not its packument, so a cold isolated cache fails with
`ENOTCACHED`.

Keep `USERPROFILE`, `DSH_HOME`, `CARGO_HOME` and the npm cache inside that root, and shorten only
`TEMP`/`TMP`. Never assign `HOME`/`$HOME`: the harness refuses a home it did not create, and an
override has moved user data before. A task root directly below a volume root inherits an ACL that
grants `Authenticated Users` only Modify, while the runner claims every fixture with
`icacls /setowner`; grant the account full control on the task root once, or the runner silently
falls back to another temporary directory. The CI preflight does exactly that on its own per-run
root.

```powershell
# Disposable Windows environment or the hosted windows-2025 runner only.
$task = Join-Path $env:RUNNER_TEMP 'dsh-ops-ci-local'   # short path; keep it well under 248 characters
New-Item -ItemType Directory -Force "$task\tmp", "$task\logs", "$task\npm-cache", "$task\home", "$task\dsh-home", "$task\cargo" | Out-Null
icacls $task /grant "$($env:USERDOMAIN)\$($env:USERNAME):(OI)(CI)F" /T /C /Q

$env:TEMP = "$task\tmp"; $env:TMP = "$task\tmp"; $env:TMPDIR = "$task\tmp"
$env:USERPROFILE = "$task\home"                  # account files stay in the task root
$env:DSH_HOME = "$task\dsh-home"
$env:npm_config_cache = "$task\npm-cache"        # never the repository or the account cache
$env:CARGO_HOME = "$task\cargo"
$env:DSH_OPS_REQUIRE_RUNTIME = '1'               # a skip is not a pass, as on POSIX
$env:DSH_OPS_SUITE_TIMEOUT_MS = '300000'         # the gate's own deadline, unchanged

# Confirm the toolchain is what native/rust-toolchain.toml pins before building. The CI legs run
# .github/actions/windows-hosted/scripts/preflight.ps1 for the same checks plus disk and ACL.
rustc --version
node --version

# npm ci caches the tarball but not the packument the offline consumer needs.
npm cache add semver@7.8.6 --registry=https://registry.npmjs.org

npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run build
npm run stage:niubash                           # downloads the pinned 35.6 MB archive once
$env:DSH_OPS_NIUBASH_ARCHIVE = "$(Get-Location)\dist\downloads\niubash-v1.5.8-win-x64.tar.gz"
$env:DSH_OPS_TEST_NIUBASH = "$(Get-Location)\runtime\win32-x64\niubash\niu.exe"

# The three environment-sensitive suites, one at a time: niubash-consumer's npm pack rebuilds
# shared lib/, so it must not overlap a suite that imports lib/.
node test/run.mjs niubash-preparation.test.mjs     # 18/18
node test/run.mjs niubash-workspace-mode.test.mjs  # 1/1
node test/run.mjs niubash-consumer.test.mjs        # 1/1, including security-host 11/11
```

The CI Windows leg additionally runs `node scripts/verify-gate.mjs --skip-install --target win32-x64`
and `.github/actions/windows-hosted/scripts/unc-regression.ps1`; run those instead of the two
`npm`/suite lines to reproduce the hosted gate exactly. The recipe measured 18/18 (5.67 s), 1/1
(0.34 s) and 1/1 including `niubash-security-host` 11/11 (41.22 s), each exit code 0, with no
source, assertion or deadline change; commands, exit codes and logs are in
[the recipe record](TASK-0142-门禁环境配方修复记录.md). If a run still prints `ENAMETOOLONG` or
`ENOTCACHED`, the temporary root or the cache is wrong — these are environment failures, not source
regressions, so do not extend a timeout or widen a skip list. The runner prints the fixed `temp
root` it actually selected on its second line; a path other than the short one means the candidate
was rejected by the fixture-ownership probe above.

`native/rust-toolchain.toml` is the single source of the Rust version: it lists 1.97.1 with `rustfmt`
and `clippy`. Workflows install the channel and any extra targets only through
`.github/actions/setup`; the Windows preflight verifies the installed toolchain against the same
file (`workflow-lint` asserts the workflow/setup split).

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

1. Add it to `ci.yml`, installing toolchains with `uses: ./.github/actions/setup` on every platform.
   A Windows job must use `runs-on: windows-2025`, run the setup action and then
   `.github/actions/windows-hosted/scripts/preflight.ps1`, execute its build/test commands directly
   on the hosted runner (never through a self-hosted label, Hyper-V, an in-VM command or the
   historical sandbox action), and use `.github/actions/windows-hosted/scripts/unc-regression.ps1`
   when it needs the UNC capability. Do not skip a requirement or add `continue-on-error`.
2. Add its id to `EXPECTED_BLOCKING` in `scripts/check-workflows.mjs` and to `ci-required`'s `needs`.
   The verdict reads `needs` itself, so there is no second list to edit.
3. Run `node scripts/check-workflows.mjs` and `node test/run.mjs workflow-sandbox` locally — both
   fail until the workflow, script rules and fixtures agree.

A job that genuinely cannot gate a merge does not belong in `ci.yml`. Every current workflow is a
gate; there is no non-blocking measurement workflow.

## When it is red

Every gate has a log line with a meaning and a local command that reproduces it. The dictionary is
[ci-troubleshooting.md](ci-troubleshooting.md) (中文：[ci-troubleshooting.zh.md](ci-troubleshooting.zh.md)):
start there before changing a timeout, widening a skip list, or re-running a deterministic failure.

## Known limits, stated rather than hidden

- **`actionlint` is not used.** It cannot be installed on these runners without network installs, so
  `scripts/check-workflows.mjs` covers the structural half of what it does (triggers, permissions,
  job shape, the aggregate-check wiring, the release guards, and the hosted-Windows/runner rules),
  with positive and negative fixtures in `test/workflow-sandbox.test.mjs`. Expression-level
  type-checking is not covered.
- **The hosted Windows path is statically validated here, not executed here.** This change was made
  with static checks only: no workflow was uploaded, triggered or run in the cloud, and no release
  was published. The first real `windows-2025` runs must confirm the preflight lines, the UNC share
  create/test/remove lines, the release gate and packaging, and the failure paths listed under
  *Pending cloud verification* above. The old in-VM sandbox is kept uninvoked until then.
- **One native concurrency window is still open.** `linux-protocol`'s "concurrent replaces of one
  file are atomic" has failed on `macos-latest` in unrelated runs (#163). It is a real window in the
  native publication path (#168), not a test defect; a stress reproduction is the prerequisite for
  fixing it, and until then it is tracked rather than papered over with a retry.
