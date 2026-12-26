# CI troubleshooting

Every job in `ci.yml` is a merge gate, and `release.yml` refuses to publish from an unvalidated or
moved tag. A red check therefore always means something: a defect, a missing toolchain, an
environment problem, or a run that was cancelled before it could finish. This page is the
self-diagnosis path — start at the triage, then jump to the section that matches the log line.

中文版本：[ci-troubleshooting.zh.md](ci-troubleshooting.zh.md)。

## 0. Sixty-second triage

```console
gh pr checks <pr>                                        # which check is red, and its job URL
gh pr view <pr> --json mergeStateStatus,reviewDecision    # BLOCKED here is about reviews, not CI
gh run view <run-id> --json event,conclusion,jobs --jq '.jobs[] | .name + " => " + .conclusion'
gh run view <run-id> --log-failed                         # the failed step's log
```

Decide these four things before reading any stack trace:

1. **Which event?** `pull_request`, `push`, `merge_group` or `workflow_dispatch`. `ci.yml`'s
   `push` trigger covers only `main`, `0.3.2` and `release/0.4.0`; a manual `ci.yml` dispatch runs
   the full gate on whatever ref was selected. Only `release.yml` treats a branch dispatch as a dry
   run (it stops at `publish`, see §4.6). A fork PR's first run may sit at `action_required`
   (see §2.1).
2. **Was it cancelled?** `conclusion: cancelled` on a pull request run usually means a newer push
   to the same PR superseded it (`ci.yml` sets `cancel-in-progress` only when
   `github.event_name == 'pull_request'`). `push`, `merge_group` and dispatch runs are not cancelled
   by a newer run, and `release.yml` never cancels an in-flight release. A superseded PR run is not
   a defect signal — read the newest run for the head commit. If a blocking job had already failed
   before the cancellation, that failure is real; read that job. A cancellation that is not
   supersession (a manual cancel, for example) is not a code verdict either; re-run the current
   commit.
3. **Job-level or run-level?** `gh run view <run-id> --json jobs` tells you which job failed. A run
   can be red only because `CI required` judged a job that failed (in `ci.yml` it is the only
   aggregator).
4. **Is it in the gate or in the release path?** `ci.yml` and `release.yml` are independent; a tag
   run only exists for `v*` tags (or a manual dispatch).

If `gh run view --log-failed` prints `stream error` or omits the failing lines (this happens with
very large steps), fetch the full archive instead:

```console
gh api repos/T-Auto/dsh-ops/actions/runs/<run-id>/logs > run.zip && unzip -o run.zip -d run-logs
# or a single job:
gh api repos/T-Auto/dsh-ops/actions/jobs/<job-id>/logs
```

## 1. Index: log line → section

| What you see | Where to look |
| --- | --- |
| 0 jobs, red X, `action_required` | §2.1 fork PR approval |
| `cancelled` on a job | §2.2 cancelled runs |
| `ENOTFOUND`, `ECONNRESET`, registry/proxy errors during `npm ci` / `rustup` / cache | §2.3 network |
| `No space left on device` | §2.4 disk |
| `check-workflows: N of M check(s) failed` | §3.1 workflow-lint |
| `check-file-size: … FAIL` | §3.2 source-size |
| `rustfmt` diff / `warning: … clippy` / `error: could not compile` | §3.3 rust-lint |
| `step failed (…): <step>` inside `verify-gate` | §3.4 verify-gate steps |
| `--- <suite> exited 1` | §3.4.7 a suite failed |
| `--- <suite> skipped while DSH_OPS_REQUIRE_RUNTIME=1` | §3.4.3 forbidden skip |
| `suites skipped that must not skip on <target>` | §3.4.4 skip policy |
| `the runner discovered N suite(s); M test file(s) are on disk` | §3.4.2 inventory |
| `manifest checks: expected at least 59` | §3.4.5 manifest |
| `no suite summary line` | §3.4.6 runner died / timed out |
| `grep -Eq 'statically linked'` failure | §3.4.8 musl |
| `native-runtime check` error | §3.4.9 runtime closure |
| `required native suite …` | §3.4.10 native contract suites |
| `WINDOWS-PREFLIGHT …` / `Windows CI requires at least 10 GB` / `Node … is below the declared floor 24.22.3` | §3.5.1 Windows preflight |
| `UNC-REGRESSION …` / `ran zero tests` / `SMB share already exists` | §3.5.2 UNC regression |
| `niu: line 1: … Permission denied` | §3.5.3 Niubash execution |
| `Pinned Bash is unavailable` / `DSH_OPS_TEST_BASH` | §3.5.4 Bash payload |
| `EPERM … .tgz.modes-…` rename | §3.5.5 EPERM renames |
| `ENAMETOOLONG … \dsh-ops\shells\niubash-prepared\<64 hex>.stage-XXXXXX` | §6.1 short Windows temp root |
| `npm error code ENOTCACHED … semver` in `niubash-consumer` | §6.1 npm metadata prewarm |
| `no FSEvents event … within 30s` | §3.6 macOS |
| `alpha2-node-floor` red on Node 24.22.3 only | §3.7 Node floor |
| `tools-trial: N tool(s) failed` / `tools-trial-report.md` | §3.8 tools trial |
| `CI required` prints a job result that is not `success` | §3.9 aggregate |
| `tag vX does not match the package version` | §4.2 |
| `tag … points at …, but this run builds …` | §4.3 moved tag |
| `no successful 'CI required' check` | §4.4 unvalidated commit |
| `check-release` / receipt / `SHA256SUMS` mismatch | §4.5 release closure |
| `Publish the GitHub Release` skipped | §4.6 not a tag / dry run |
| `gh release upload` missing asset failure | §4.7 append-only publish |

## 2. Before any job starts

### 2.1 Fork PR: red X with zero jobs

A first run for a pull request from a fork waits for a maintainer (`conclusion: action_required`).
Some fork runs never start at all and are recorded as `failure` with **no jobs** and no annotation —
that is the fork approval/permission gate, **not** the contributor's code. Do not ask the contributor
to "fix the CI". Approve it:

```console
gh api -X POST repos/T-Auto/dsh-ops/actions/runs/<run-id>/approve
```

The same registration applies when the pull request's head predates the current `ci.yml`: GitHub
reads the workflow file from the pull request itself, so an old branch runs an old workflow (or
nothing). Ask for a rebase.

### 2.2 Cancelled runs

`ci.yml` uses `concurrency: cross-platform-${{ github.ref }}` with
`cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Only a newer push to the same PR
cancels the previous run; `push`, `merge_group` and dispatch runs are queued per ref and never
cancelled by a newer run. `release.yml` serializes `release-${{ github.ref }}` with
`cancel-in-progress: false`, so a release waits for the one in flight. A superseded PR run is not
evidence of a defect — read the newest run for the head commit. Only read a cancelled run when a
blocking job already shows a real failure before the cancellation; another cancellation (manual or
workflow-level) is not a verdict on the code either.

### 2.3 Network, registry and cache

Any of these are environment, not code, when they are the only failure and a re-run is green:

- `npm ci` — `ENOTFOUND`, `ECONNRESET`, `EAI_AGAIN`, registry 5xx. The workflow installs with
  `--ignore-scripts --registry=https://registry.npmjs.org`.
- `rustup toolchain install` (run by `.github/actions/setup`) — toolchain download failure.
- `actions/cache` — restore/save warnings are non-fatal; a failed save does not fail the job.
- `actions/upload-artifact` — `Failed to CreateArtifact: … ENOTFOUND` is a GitHub-side DNS blip,
  not an action-version problem. Re-run; it happened once in 235 runs.
- `gh api` / `git ls-remote` in the release gate — a 5xx or DNS error fails the gate; re-dispatch.

### 2.4 Disk

The hosted `windows-2025` image is documented at roughly 14 GB free, and the Windows preflight
refuses to start the leg unless the `RUNNER_TEMP` volume has at least 10 GB free (§3.5.1). The leg
installs the pinned Bash payload (411 MB) and the Niubash payload, builds the worker and unpacks the
packed tarball. If preflight prints `Windows CI requires at least 10 GB`, the volume was already
short before any build — treat it as runner-image drift, not as a cached dependency to clear. If
`No space left on device` appears after preflight passed, a restored cargo dependency cache from an
older, larger tree plus the payload downloads and target directory can still exhaust the remaining
space. The cache holds dependencies only (see `docs/ci.md`); delete the entry or change a hash input
of its key (`Cargo.lock`, `rust-toolchain.toml` or `.github/actions/setup/action.yml`). Nothing in
the product needs to change.

## 3. Gate-by-gate dictionary

### 3.1 `workflow-lint` — `scripts/check-workflows.mjs`

Every failure is a structural invariant, not a test. The message names it; the fix is in the
workflow, never in the lint.

| Message fragment | Meaning | Fix |
| --- | --- | --- |
| `every job is classified in EXPECTED_BLOCKING / EXPECTED_NON_BLOCKING` | a job was added to `ci.yml` without being classified | add the id to `EXPECTED_BLOCKING` in `scripts/check-workflows.mjs` and to `ci-required`'s `needs` |
| `"CI required" waits on exactly the blocking jobs` | `needs` and the list disagree | edit `needs` |
| `"CI required" reads every result from toJSON(needs)` / `fails unless every result is "success"` / `never interpolates a result` | the verdict step was rewritten into a hand-kept list, weakened, or interpolates `needs.<job>.result` into the script | restore the `NEEDS: ${{ toJSON(needs) }}` env and the `jq -e 'all(.[]; .result == "success")'` check |
| `validate covers exactly the four shipped targets` / `every validate leg bounds its own runtime` / `hands its matrix target to the gate` | a platform leg was dropped from the matrix, lost its `timeout`, or the gate no longer gets `--target` (so a wrong runner would not be refused) | restore the leg or the `--target ${{ matrix.target }}` argument |
| `the Linux leg tests the musl worker that is published` | `worker_target` was removed, so the suites test only the glibc build | restore `worker_target: x86_64-unknown-linux-musl` |
| `clippy covers the Linux, Windows and macOS code paths` | a `--target` was dropped from the clippy step | restore it; code behind `cfg(windows)` / `cfg(target_os = "macos")` is otherwise never linted |
| `no blocking job sets continue-on-error` | a gate opted out | remove `continue-on-error` |
| `"CI required" runs even when a dependency fails` | lost `if: always()` | restore it |
| `ci.yml: serializes per ref and only cancels a superseded pull-request run` | the concurrency group or the pull-request-only `cancel-in-progress` expression was changed | restore `group: cross-platform-${{ github.ref }}` and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` |
| `ci.yml: the obsolete Node 22.19 floor job is removed` / `ci.yml: alpha2-node-floor validates the declared Node 24.22.3 minimum` / `… installs locked dependencies` / `… runs the full functional gate` | the Node floor lane was dropped, retargeted, or stopped installing/gating | keep one blocking `alpha2-node-floor` job on Node 24.22.3 running `npm ci` and `verify-gate.mjs --skip-install`; never reintroduce the removed Node 22.19 job |
| `… Windows matrix leg must run on the GitHub-hosted windows-2025 runner …` / `Windows job must run on the GitHub-hosted windows-2025 runner` / `no self-hosted runner or unsupported hosted Windows label (use windows-2025)` | a Windows leg names a self-hosted or unsupported runner label | use `windows-2025`; do not add a fallback label or a self-hosted mirror |
| `… runs the hosted Windows preflight (disk, ACL, toolchain)` / `preflight runs after the setup action installed the toolchain` / `preflight is gated to the Windows leg` | the preflight step was removed, reordered before `.github/actions/setup`, or gated to another platform | restore the step after setup on the Windows job (or gated with `if: runner.os == 'Windows'`) |
| `… runs the UNC directory regression on a unique local SMB share` / `UNC regression is gated to the Windows leg` | the UNC regression was removed or its platform condition changed | restore the `unc-regression.ps1` step on the Windows leg only |
| `Windows steps cannot opt out with continue-on-error` / `Windows steps cannot be skipped with a false condition` / `Windows job must be unconditional so a skip cannot hide it` | a Windows requirement was made opt-out or conditional | remove the opt-out; a missing hosted capability must fail the leg |
| `no Hyper-V, in-VM command or historical sandbox action in an active workflow` / `no failure() branch that could fall back to the host` / `no host system drive, administrative share or localhost C$ path` | an active workflow reintroduced the old VM/sandbox path or a host fallback | delete it; Windows CI runs only on the ephemeral hosted runner and touches only `RUNNER_TEMP` |
| `native/rust-toolchain.toml pins a channel` / `installs Rust through the setup action, not rustup directly` / `does not pin a cargo version by hand` / `reads the Rust channel from native/rust-toolchain.toml and never spells the version` | a workflow or the setup action names a Rust version instead of reading it from the toml | install via `uses: ./.github/actions/setup`; change the version only in `native/rust-toolchain.toml` |
| `.github/actions/setup/action.yml: …` (cache) | the cache saves on an event other than a push, lost its job/OS/arch scope, drifted between its saving and restore-only step, moved the toolchain hash out of the fixed key prefix, or started storing workspace artifacts or a local crate outside `ops-*`/`dsh-ops-*` | restore the property named in the message; they exist so a PR cannot evict `main`'s cache and one job's cache cannot be served to another |
| `release.yml: refuses a tag that was force-moved …` / `requires a green CI required check` / `runs the same verify-gate` / `checks the release closure` / `publishing is append-only` | a release guard was deleted or renamed | restore the step (grep the step name in `release.yml`); the lint is the only thing that notices these disappear |
| `release.yml: the gate may read the tagged commit's check runs` | lost `checks: read` | restore the job permission |
| `does not ask for write-all` / `does not use pull_request_target` | security invariant | remove it; an escaped workflow should be redesigned, not exempted |

### 3.2 `source-size` — `scripts/check-file-size.mjs`

A tracked code file exceeded 1000 lines. Split it into modules (the repo already does this in
`src/shells/`, `scripts/lib/build/`, `src/capabilities/`). Do not raise the limit and do not add an
exclusion. Run `node scripts/check-file-size.mjs` locally for the list.

### 3.3 `rust-lint` — formatting and clippy

The toolchain is `native/rust-toolchain.toml` (1.97.1, with rustfmt and clippy). Local commands must
use it:

```console
cargo +1.97.1 fmt --all --manifest-path native/Cargo.toml            # fix
cargo +1.97.1 fmt --all --check --manifest-path native/Cargo.toml    # verify, what CI runs
rustup target add x86_64-pc-windows-msvc aarch64-apple-darwin
cargo +1.97.1 clippy --workspace --all-targets --locked --manifest-path native/Cargo.toml \
  --target x86_64-unknown-linux-gnu --target x86_64-pc-windows-msvc --target aarch64-apple-darwin -- -D warnings
```

Clippy runs for all three OS families because code behind `#![cfg(windows)]` and
`cfg(target_os = "macos")` compiles to nothing on Linux. `--target` only type-checks, so no linker or
foreign host is needed.

- `cargo fmt` failure — always fix by running the formatter with the pinned toolchain; never hand-edit
  formatting. A different rustfmt version can produce a different result, which is why the version is
  pinned in one file.
- `clippy` failure — `-D warnings` turns every lint into an error. Reproduce locally, then either
  apply the suggestion (`cargo clippy --fix`) or, when the lint is wrong for the code, silence that
  one lint at that one item with a comment. Never add a crate-level `#![allow(...)]`.
- A new Rust release can add lints; the version is pinned, so the lint set only changes when
  `native/rust-toolchain.toml` changes — do that in its own PR.

### 3.4 The functional gate (`validate`, all four legs, and `alpha2-node-floor`)

All of these run the same entry point:

```console
node scripts/verify-gate.mjs --skip-install --target <platform>
# the Linux leg adds --worker-target x86_64-unknown-linux-musl
# alpha2-node-floor runs the same gate without --target on Node 24.22.3
```

`--target` must equal the host (`<platform>-<arch>`), so a mislabelled runner fails the gate instead of
reporting another platform's result. `--worker-target` builds that triple right after `build:ptc` and
stages it over the host worker, so every suite that resolves `runtime/<platform>/` runs against the
shipped musl binary; suites that call the host build directly under `native/target/release` still use
the glibc one. The gate sets `DSH_OPS_REQUIRE_RUNTIME=1` and `DSH_OPS_ALLOW_SKIPS` on every target,
including `alpha2-node-floor`.

It runs, in order: `node --version`, `cargo --version`, `npm run build` (tsc), `cargo test
--workspace --locked`, `npm run build:ptc`, the optional `--worker-target` build, `npm run
stage:niubash`, Windows-only legacy MSYS fixture + `npm run build:bash-ipc`, `npm run
validate:manifest`, `node test/run.mjs` (all suites), `native-runtime check`, `npm pack`, unpack, packed
`native-runtime check`. A failure prints `step failed (<code>): <step>` and then a summary block. The
assertions after the steps catch the silent failures: the manifest floor, the suite summary line, the
suite inventory, the two required native suites (§3.4.10), the skip policy and the summary counts;
they end with `N assertion(s) failed`.

#### 3.4.1 `step failed (101): native worker unit tests`

`cargo test --workspace --locked` failed. This is a Rust unit/integration test — read the
`---- <test> stdout ----` block. Local reproduction:

```console
cargo +1.97.1 test --workspace --locked --manifest-path native/Cargo.toml
cargo +1.97.1 test --workspace --locked --manifest-path native/Cargo.toml <filter> -- --nocapture
```

macOS-only tests (`ops-mac-index`, FSEvents, the ACL clone path) and Windows-only tests
(`windows-metadata`, UNC) cannot be reproduced on Linux. If the failing test is a timing test on a
hosted runner, see §5 before changing the code.

#### 3.4.2 `the runner discovered N suite(s); M test file(s) are on disk`

Every `test/*.test.mjs` must be collected. The common causes: a suite file was renamed and the old
name is still referenced; a suite crashed before its summary line; a platform gate turned the suite
into a *discovery* filter instead of a skip. Listing the files and re-running the runner locally is
enough:

```console
ls test/*.test.mjs | wc -l
DSH_HOME=$(mktemp -d) node test/run.mjs        # prints "N suite(s) passed, M skipped"
```

#### 3.4.3 `--- <suite> skipped while DSH_OPS_REQUIRE_RUNTIME=1`

The gate sets `DSH_OPS_REQUIRE_RUNTIME=1` on every target, so a suite that says "this host cannot
answer" becomes a failure. Typical causes:

- the native worker was not built/staged — run `npm run build:ptc` first (the gate does this, so a
  failure here means the worker build failed earlier);
- `niubash-consumer` / `niubash-payload-integration` skipped for lack of `DSH_OPS_NIUBASH_ARCHIVE` —
  the gate stages the frozen archive itself, so a skip means staging failed (see the
  `stage complete frozen Niubash payload` step);
- `DSH_OPS_TEST_BASH` was not set on Windows and the legacy MSYS fixture could not be provisioned;
- `mount` skipped because no native worker could be resolved (POSIX allows `mount` to skip only in
  that case — if it skips for another reason the skip policy below fails too).

The allowed-skip lists live in `scripts/verify-gate.mjs` and are exported to the runner as
`DSH_OPS_ALLOW_SKIPS`:

- POSIX (`linux-x64`, `darwin-arm64`, `darwin-x64`): `mount`, `result-storage-cache-prep`,
  `windows-security`, `niubash-consumer`, `niubash-security-host`,
  `shells-full-access-confinement`, `shells-msys-shared-section`,
  `shells-niubash-prepared-boundary`, plus the optional external-checkout suites `tui-host`,
  `tui-native` (`EXTERNAL_SUITE_DEPS`).
- Windows (`win32-x64`): `file-metadata`, `linux-attributes`, `linux-shell`, plus the same external
  suites.

Anything else that skips is a defect, by design. Do not add a name to the list to make a run green —
a skip is not a pass.

#### 3.4.4 `suites skipped that must not skip on <target>`

Same policy, reported by name: a suite skipped outside the platform's allowed set. Fix the suite (or
the environment it needs). Do not widen the list without a documented reason in the same PR.

#### 3.4.5 `manifest checks: expected at least 59, got none`

`npm run validate:manifest` failed or printed fewer checks than the floor. The floor is deliberately
a floor, not the current count. Read the `manifest contract` step output; a validator that collapses
prints nothing.

#### 3.4.6 `no suite summary line; the runner did not finish`

The suite runner died (OOM, a panic outside a test, a dead child). Look at the end of the
`full suite verification` output. If it is a deadline, the runner prints
`--- <suite> exceeded the <N>s suite deadline` and fails without retrying. Diagnose the hang or
resource contention; do not raise the timeout to hide it.

#### 3.4.7 `--- <suite> exited 1`

The suite itself failed. Every suite prints `FAIL <check name>` and an assertion; read that, then
reproduce locally:

```console
DSH_HOME=$(mktemp -d) node test/run.mjs <filter>
```

`DSH_HOME` must be a fresh temp directory or the harness refuses to run. With `--keep-going` the
gate also adds `the runner reported N failing suite(s); see its output above for the check names` to
the assertion list when a suite failed without stopping the run; that line names no new cause and
points back to the suites' own output.

#### 3.4.8 `file runtime/linux-x64/dsh-ops-worker | grep -Eq 'statically linked|static-pie linked'`

The Linux worker is not a musl static binary. The step before it (`build-ptc --target
x86_64-unknown-linux-musl`) must have run; a `gnu` build or a missing target produces a dynamically
linked binary with a GLIBC floor that would break older hosts.

#### 3.4.9 `native-runtime check` — staged or packed runtime closure

The staged `runtime/<target>/` or the packed tarball's `runtime/` is missing the worker, has a
foreign-architecture binary, or lost its `provenance.json` receipt. Check what the build staged:

```console
node bin/native-runtime.mjs check --platform linux-x64
ls runtime/linux-x64/
tar -tzf dist/*.tgz | grep '^package/runtime/' | head
```

#### 3.4.10 Required native suites

`scripts/verify-gate.mjs` pins `REQUIRED_NATIVE_SUITES = ['native-tools-registration',
'native-publication']`: together they cover the declared DSH `>=0.3.0-rc.1 <0.3.1-0` contract, so
both must execute on every target. After the suite run, the gate fails with one of these lines:

- `required native suite file(s) missing: …` — the `test/<name>.test.mjs` file was deleted or
  renamed; restore it (or change the contract and this list in the same PR).
- `required native suite(s) not executed: …` — the file exists, but the runner printed no
  `=== <name>.test.mjs (` block: the suite was filtered out, crashed before its header, or was not
  collected.
- `required native suite(s) skipped on <target>: …` — the suite skipped; a skip is not a pass for
  these two.
- `required native suite(s) failed: …` — the suite is in the failing set; read its `FAIL` line
  (§3.4.7).

### 3.5 Windows-specific (`windows-2025`)

Windows validation and the Windows release legs run on the GitHub-hosted `windows-2025` runner. Each
job gets a fresh ephemeral machine; there is no operator-hosted runner, VM, snapshot or shared host
state, and adding a self-hosted fallback is a regression the workflow lint rejects (§3.1). The hosted
path — runner label, `preflight.ps1` and `unc-regression.ps1` — is checked in and statically validated
by `scripts/check-workflows.mjs`; it has not yet been confirmed by a first real cloud run (`docs/ci.md`,
"Pending cloud verification"). The lines below are what the checked-in scripts print, not a record of
a green cloud run. Do not reproduce a Windows CI failure on a shared operator host, and do not fall
back to a self-hosted runner; use a disposable Windows environment or the hosted runner, and let the
preflight decide the capability instead of weakening it.

#### 3.5.1 Windows runner preflight — `preflight.ps1`

This step (`Windows runner preflight (disk, ACL, toolchain)`) runs after `.github/actions/setup` and
before `npm ci` on every Windows job in both workflows. It fails the job by name when a capability is
missing; nothing is skipped or downgraded to a warning. Its output lines and failure fragments:

| What you see | Meaning | Action |
| --- | --- | --- |
| `required environment variable <name> is missing` | the step is not running under GitHub Actions; `RUNNER_TEMP`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `GITHUB_JOB` and `GITHUB_WORKSPACE` must be set | run it only from the workflow; do not reuse it as a host recipe |
| `WINDOWS-PREFLIGHT disk OK: <N> GB free on <X>` | the `RUNNER_TEMP` volume passed the 10 GB floor | — |
| `runner volume <X> has <N> GB free; Windows CI requires at least 10 GB` | the hosted image is already short before any build | treat as runner-image drift: record `ImageOS`/`ImageVersion` and report; do not lower the threshold |
| `WINDOWS-PREFLIGHT acl OK: <path> full control for <principal>` | a fresh per-run task root passed the ACL read-back and write probe | — |
| `task root already exists; refusing to reuse it` / `icacls failed to grant full control` / `ACL read-back on … does not name` / `write probe failed` | the per-run task root could not be created and granted exclusively to the runner user | treat as runner-image or runner-user drift; report the log; do not pre-create or reuse the directory |
| `WINDOWS-PREFLIGHT toolchain OK: node …, rustc … (channel …), git on PATH` | Node, the pinned Rust channel and git are the expected ones | — |
| `<tool> is not available on the Windows runner` / `native/rust-toolchain.toml pins no Rust channel` / `rustc reports '…', which does not match the pinned channel` / `Node … is below the declared floor 24.22.3` / `cannot parse the Node version '…'` | `.github/actions/setup` did not install the expected toolchain, or the image changed under it | fix the setup action or the pin; a Node version below 24.22.3 is outside the declared `engines` range, so do not weaken the check |
| `WINDOWS-PREFLIGHT OK` | all three checks passed; the leg continues | — |

The three `* OK` lines are printed in the order disk, ACL, toolchain, followed by
`WINDOWS-PREFLIGHT OK`; a log without that final line stopped before the capability was confirmed.

#### 3.5.2 UNC directory regression — `unc-regression.ps1`

The step (`UNC directory regression (unique local share)`) runs only in `ci.yml`'s Windows `validate`
leg, not in `release.yml`. It creates the run-unique directory
`<RUNNER_TEMP>\dsh-ops-unc-<run_id>-<run_attempt>-<job>` with an explicit full-control ACL for the
runner user, creates a uniquely named local SMB share
`dshops-ci-<run_id>-<run_attempt>-<job>` over it, sets `DSH_OPS_UNC_TEST_ROOT` to
`\\localhost\<share>`, and runs the ignored `unc_directory` test in the `ops-search` crate. It never
mounts `\\localhost\C$` or any administrative share; it touches only the directory and share it
created and removes only those in a guarded cleanup. The test run must exit 0 and print
`test result: ok. <N> passed` with `<N>` at least 1 — a filtered run that executed zero tests is
rejected.

| What you see | Meaning | Action |
| --- | --- | --- |
| `UNC-REGRESSION share OK: \\localhost\… -> …` / `UNC-REGRESSION test OK` / `UNC-REGRESSION share removed: …` / `UNC-REGRESSION OK` | share created, the ignored test passed, every created resource was removed | — |
| `required environment variable … is missing` / `icacls failed to grant full control` / `UNC regression failed with exit code …` | the step's prerequisites, grant or the cargo run failed | read the line above it; treat a setup/grant failure as a script/runner capability failure, not a product defect or a flake |
| `SMB share already exists; refusing to reuse it` / `UNC directory already exists; refusing to reuse it` / `SMB share name exceeds 80 characters` | the unique per-run share or directory was already present, or the name is over the limit | re-running the same run/attempt/job on the same machine collides by design; do not delete another run's share or switch to an administrative share — re-run the job so it gets fresh IDs |
| `UNC regression ran zero tests; a filtered or skipped run is not capability verification` / missing `test result: ok.` | the ignored test was filtered out or did not run | the regression verified nothing; find why the test name or selection missed it, and do not accept the green build |
| a Rust assertion failure after the test starts | a real `ops-search` UNC defect | fix the product; the runner capability is not the cause |

The share is local to the runner. If the image stops allowing local SMB share creation, the step
fails; that is a capability the hosted image is required to provide, not a reason to point the test at
a host share or to move the leg off the hosted runner.

#### 3.5.3 `niu: line 1: … Permission denied`

The Niubash payload cannot execute the file it was asked to run. Known real defects are tracked in
the open `niu: Permission denied` issues; a run that repeats this is a product defect, not a runner
problem. Collect the full `replace`/`bash` stderr from the suite (it prints the command and exit
status) before filing.

#### 3.5.4 `Pinned Bash is unavailable. Run dsh-ops bash-runtime install, or set DSH_OPS_TEST_BASH …`

The pinned legacy Bash payload is missing from `node_modules/@dsh-ops/bash-win32-x64` (the package is
installed by `npm ci`) and no explicit `DSH_OPS_TEST_BASH` was provided. The release gate provisions
the fixture explicitly; the CI legs rely on `npm ci`. Check that `npm ci` ran with
`--ignore-scripts` (it still installs the payload package) and that the platform filter step did not
delete it.

#### 3.5.5 `EPERM: operation not permitted, rename '….tgz.modes-…' -> '….tgz'`

The tar-mode repair renames a sibling file over the packed tarball; Windows can hold a handle on the
tarball (antivirus, an open `npm pack` child). It is environment-dependent: re-run the job and check
whether the same commit fails again. If it reproduces on a second run, treat it as a defect in the
pack path, not as flake.

### 3.6 macOS-specific

- `no FSEvents event for … within 30s` — the FSEvents delivery bound in
  `native/crates/ops-mac-index/src/fsevents_tests.rs`. It is a bounded wait, not a latency
  assertion; on a loaded hosted runner delivery can take a dozen seconds. If it fires repeatedly,
  treat the stream code as broken rather than raising the bound again.
- `macos-15-intel` leg is slower (median ~494 s, p99 ~1292 s). The 30-minute job timeout is there for
  that; do not "fix" a slow run by lowering the workload.
- Case-insensitive filesystem: a test that creates `Foo` and `foo` in one directory behaves
  differently here. Use distinct names.

### 3.7 `alpha2-node-floor`

`alpha2-node-floor` runs the same functional gate (`verify-gate.mjs --skip-install`) on Node
**24.22.3** — the lower bound declared by `package.json` `engines.node`
(`^24.22.3 || >=26.13.1`) — on `ubuntu-24.04`, as a separate blocking lane. It is the Node-floor
coverage; the obsolete Node 22.19 lane has been removed and the workflow lint refuses to restore it
(§3.1). A failure that reproduces only on 24.22.3 is a support-boundary bug (an API newer than the
declared floor), not a reason to raise the floor or drop the lane. The Windows preflight enforces the
same floor before any build (§3.5.1).

### 3.8 `tools-trial`

`node scripts/tools-trial.mjs` boots a real host under a temp `DSH_HOME` and calls every published
tool. A `FAIL` is a broken published tool: fix it or revert the change that broke it. `skipped` with
a reason is not a failure (a tool that this build does not publish yet), and the report is uploaded
as `tools-trial-report`. Reproduce with `node scripts/tools-trial.mjs` after `npm run build` and
`npm run build:ptc`.

### 3.9 `CI required`

The aggregate prints one line per blocking job. A red here means one of those lines is not
`success`; there is no separate failure to debug. If the aggregate itself is red while every job
line is `success`, the workflow wiring is broken (see §3.1, `needs`/loop assertions).

If `CI required` says `skipped` for a job because the workflow was cancelled, re-run.

## 4. Release path (`release.yml`)

`release.yml` is read-only by default (`permissions: contents: read`). `gate` adds only
`checks: read` so it can read the tagged commit's check runs; the single write job is `publish`, which
runs only for a tag, raises `contents: write` and uses the workflow's scoped `github.token` — never
a repository secret. npm publishing is not part of this workflow (§4.8).

### 4.1 It did not run at all

`release.yml` only runs for `push` of a `v*` tag or a manual dispatch. A branch push or a pull
request never publishes. Runs are serialized per ref (`concurrency: release-${{ github.ref }}`) with
`cancel-in-progress: false`, so a newer run waits for the release in flight instead of cancelling it;
a release is append-only and is never cancelled by a new push.

### 4.2 `tag <name> does not match the package version v<version>`

The tag and `package.json` disagree. Fix the version in the PR, merge it, then tag the merge commit —
never force-move the tag.

### 4.3 `tag <name> points at <commit>, but this run builds <commit>`

The tag was force-moved after the run was queued (or the dispatch ref is not the tag's commit).
Publishing is immutable, so the run refuses. Release a new version. If the tag already points at the
built commit, re-dispatch the same tag to finish an interrupted release — it only appends missing
assets.

### 4.4 `the tagged commit <sha> has no successful 'CI required' check`

The release gate requires the tagged commit's `CI required` to be `success`. Causes: the commit was
pushed straight to `main` without a CI run; the run failed; the check is older than the retention
window; the check name changed. Push the commit through a PR and let CI pass, or pick the right
commit — do not bypass this guard.

### 4.5 `check-release` / receipt / `SHA256SUMS` failures

The gate verifies: all four targets present; every `provenance.json` receipt matches the staged
bytes; the Windows IPC binary and source digests match; the manifest and the runtime allow-list
agree. Read which target/receipt it names:

```console
node bin/check-release.mjs
ls runtime/*/provenance.json
```

A partial artifact download, a stale receipt (rebuilt worker but not re-staged) or a missing target
fails here instead of shipping.

### 4.6 `Publish the GitHub Release` is `skipped`

`publish` only runs for `github.ref_type == 'tag'`. A dispatch on a branch (or on `main`) is a dry
run by design: it builds, gates and packs, then stops. That is the recommended rehearsal.

### 4.7 `publish` fails on a missing asset / already-published asset

Publishing is append-only: an existing Release only receives the assets that are missing. If an
asset name exists with different bytes, the run will not replace it (no `--clobber`); bump the
version instead. If upload fails for a file that is genuinely absent, re-dispatch the same tag and
commit.

### 4.8 npm was not published

By design. `npm publish` needs an `NPM_TOKEN` this repository does not grant to Actions; see
[release-process.md](release-process.md).

## 5. Noise or defect?

- **Cancelled** → not a verdict. A superseded PR run is replaced by the newer run on the same head;
  read that one. A cancellation for any other reason (for example a manual cancel) is re-run. If a
  blocking job had already failed before the cancellation, that failure is real.
- **Fork approval / 0-job failure** → not code; approve.
- **Network / DNS / registry** → noise when the only failure and a re-run is green; open an issue if
  it repeats for the same step.
- **Timing test on a hosted runner** → check whether the same commit passed elsewhere (Intel vs
  arm64, Windows vs Linux) and whether the assertion has a bounded wait. If the wait is the only
  thing that failed, the bound may be too tight *for that host* — say so in the fix, and do not turn
  it into a retry loop that hides a real stream bug.
- **Flake or defect** → run the same commit twice. A second red on the same job is a defect. A green
  re-run of the same commit is a candidate flake: file it with both run ids so the next person can
  judge the rate.
- **Runner image drift** (unchanged commit, one platform fails on a tool/image assumption) → record
  the image version from the log (`ImageOS`, `ImageVersion`), then adapt the step.

Rerunning is fine for noise. Rerunning is **not** a fix for a defect: the audit of the 30 days before
the gate flip found 20 reruns, none of which turned a real failure green.

## 6. Local reproduction

Use a disposable environment. These commands reproduce suite and build failures for diagnosis; they
do not reproduce the hosted-only capability checks (`preflight.ps1` and `unc-regression.ps1`), and a
green local gate is not evidence that the hosted Windows legs have passed. On Windows, use a
disposable VM or the GitHub-hosted `windows-2025` runner — not a shared operator host — and never add
a self-hosted fallback. The hosted Windows scripts are checked in but their first real cloud run is
still pending (`docs/ci.md`).

```console
npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run build                                            # tsc + assets
npm run build:ptc                                        # native worker (most suites need it)
cargo +1.97.1 test --workspace --locked --manifest-path native/Cargo.toml
node scripts/check-workflows.mjs                          # the workflow lint
node scripts/check-file-size.mjs                          # the 1000-line gate
node scripts/tools-trial.mjs                              # the tools trial
node test/run.mjs <filter>                                # one or a few suites
DSH_HOME=$(mktemp -d) node scripts/verify-gate.mjs --skip-install   # the whole gate
node scripts/apply-ruleset.mjs                            # admin: ruleset dry run (never in CI)
```

On Windows, `DSH_OPS_TEST_BASH` points at a verified pinned `bash.exe` (the gate provisions one) and
`DSH_OPS_TEST_NIUBASH` at the staged `niu.exe`. CI sets `DSH_OPS_SUITE_TIMEOUT_MS` (300 s on every
platform); `DSH_HOME` must be a temp directory. `DSH_OPS_TEST_JOBS` overrides the bounded worker
pool size (default: host available parallelism; `1`: serial). Each completed suite prints one output
block and its duration; the ten slowest suites follow. The runner places every suite under a fixed,
per-checkout temporary root outside the repository and gives it a private pair of sibling directories
below that root: one as `DSH_HOME`, one as TEMP/TMP; an in-checkout TEMP therefore cannot move
fixtures into the checkout. Three suites run exclusively after the pool: `niubash-consumer` because
prepack rebuilds shared `lib/`, `permissions` because its real PowerShell/ACL, host and PTC work fits
its 120-second deadline only when it is not competing with the pool, and `niubash-faces-consistency`
because its one-spawn-per-face probe exceeds its unchanged deadline under pool load. The runner
pre-warms the legacy MSYS fixture for `permissions` outside that suite's deadline (a cold staging pass
costs 12–34 s on a loaded host, above the suite's own 10-second command budget); the suite still runs
production `confinedBash` and still asserts the prepared runtime lives below its `DSH_HOME`. Other Niubash
suites prepare private copies under their own homes instead of changing shared source inodes, and the
suites that execute the staged payload (`niubash-faces-consistency`, `niubash-security-host`) receive a
private copy of the staged tree so no shared payload is executed concurrently.

### 6.1 Windows local gate: short temp root and npm metadata prewarm

`niubash-preparation` and `niubash-workspace-mode` fail with
`EXECUTOR_UNAVAILABLE: … ENAMETOOLONG: … \dsh-ops\shells\niubash-prepared\<64 hex>.stage-XXXXXX`
when the suite's temporary root is too long: the prepared-version directory reaches Windows'
248-character directory-path limit before any assertion runs, and the payload itself is fine. The
runner tries the ambient TEMP first, so a long task root is the cause — TASK-0138 measured
`D:\dsh-workstation\data\workstation\temp\TASK-0138\tmp` (54 characters, 250-character stage path)
failing while `D:\dsh-t-0142\tmp` (17 characters, 213) passes. `niubash-consumer` instead fails with
`npm error code ENOTCACHED … semver`, because its `npm install --offline` needs the `semver@7.8.6`
packument and `npm ci` caches the tarball but not the packument.

Run the recipe in [docs/ci.md](ci.md#windows-local-gate) ("Windows local gate") in a disposable
Windows environment or on the hosted `windows-2025` runner, at a short task root below `RUNNER_TEMP`.
Keep `USERPROFILE`, `DSH_HOME`, `CARGO_HOME` and the npm cache inside that root, and shorten only
`TEMP`/`TMP`. A task root directly below a volume root inherits an ACL that grants `Authenticated
Users` only Modify while every fixture is claimed with `icacls /setowner`; grant the account full
control on the task root once, or the runner falls back to another temporary directory. Prewarm the
metadata with `npm cache add semver@7.8.6 --registry=https://registry.npmjs.org`. Never assign
`HOME`/`$HOME`: the harness refuses a home it did not create, and an override has moved user data
before. `niubash-consumer` must run alone because its `npm pack` rebuilds shared `lib/`. The recipe
measured 18/18 (5.67 s), 1/1 (0.34 s) and 1/1 including `niubash-security-host` 11/11 (41.22 s), each
exit code 0, with no source, assertion or deadline change; commands, exit codes and logs are in
[the recipe record](TASK-0142-门禁环境配方修复记录.md).

To reproduce the hosted Windows gate exactly, run
`node scripts/verify-gate.mjs --skip-install --target win32-x64` and
`.github/actions/windows-hosted/scripts/unc-regression.ps1` in the same disposable environment or on
the hosted runner. Never run them on a shared operator host and never fall back to a self-hosted
runner. If a run still prints `ENAMETOOLONG` or `ENOTCACHED`, the temporary root or the cache is
wrong — these are environment failures, not source regressions, so do not extend a timeout or widen
a skip list. The runner prints the fixed `temp root` it actually selected on its second line; a path
other than the short one means the candidate was rejected by the fixture-ownership probe above.

## 7. Do not

- **Do not** move or delete a published tag to make a release green; release a new version.
- **Do not** add `--clobber` to the publish step.
- **Do not** delete or weaken the skip assertions to turn a red gate green; provision the runtime or
  fix the suite.
- **Do not** widen `ALLOWED_SKIPS` or `EXPECTED_NON_BLOCKING` without a documented reason and a test.
- **Do not** raise a job timeout to hide a hang, or a suite deadline to hide a slow test.
- **Do not** use a retry to pass a deterministic failure; deadline failures are not retried either.
- **Do not** push a fix straight to `main`; the `CI required` guard is what a release gate checks.

## 8. Known issues register

| Symptom | Issue | Status |
| --- | --- | --- |
| `linux-protocol` "concurrent replaces of one file are atomic" fails on macOS in unrelated runs | #163 / #168 | open; real native concurrency window, needs a stress reproduction |
| Three npm-pack suites failed on Windows + Node 22.19 (`ETIMEDOUT`, `EPERM` renames) | #774 | historical; the 22.19 lane was removed and `alpha2-node-floor` now runs on the declared 24.22.3 floor |
| `replay_from_a_persisted_id_reports_a_new_file` misses its FSEvents delivery bound | #775 | mitigated (30 s bound); root cause open |
| Fork PR run is red with zero jobs | #150 / this page §2.1 | not a defect; approval flow |
| `Release` used to be `disabled_manually`, tags were force-moved | #767 | fixed; publishing is immutable now |

## 9. When you add a gate

Add a section to this page **in the same PR**: what the gate asserts, the exact log line a human
will see, the local command that reproduces it, and what to do when it fires. A gate without an entry
here is a gate whose first red will be debugged from scratch.
