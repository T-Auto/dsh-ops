# TASK-0096 ptc-sdk evidence

Baseline: `b879f4e4790f475ebe25f3cdaeab27c9998531c5`.
Approved migration reference: `35f78aa1acc1eef790a078bf9e2248c89863dde8`.

## Fix scope

- `test/ptc-sdk.test.mjs`: retains the DSH 0.3 registry/ToolStep migration, the original presentation-probe counter/reset assertions, the catalog-only exact visible set assertions, and the mounted `stat` description equality assertion. The 0.3 explicit presentation inspection is used as the resolve-equivalent operation; no assertion was deleted or weakened.
- `src/publication/ptc.ts`: `tool_info` now reads the live publication definition for the calling scope before registry fallback. This uses the real Native runtime metadata contract; it does not add a tool, permission, or execution path.
- No package manifest, lockfile, configuration, main branch, or user configuration was changed.

## Worker

Absolute worker:

`D:\dsh-workstation\data\workstation\worktrees\TASK-0090\native\target\release\dsh-ops-worker.exe`

SHA-256: `23b299c19f6d846a102ebca82f4f8cb0435266c0546e7078aa72e09f00d9ce86`

## Final validation

Commands were run serially in the TASK-0096 worktree:

```powershell
npm run build
# exit 0
npm run typecheck
# exit 0
$env:DSH_OPS_WORKER_BIN='D:\dsh-workstation\data\workstation\worktrees\TASK-0090\native\target\release\dsh-ops-worker.exe'
$env:DSH_OPS_REQUIRE_RUNTIME='1'
$env:DSH_OPS_TEST_JOBS='1'
node test/run.mjs ptc-sdk.test.mjs
# exit 0
```

Result: `12 PASS, 0 FAIL, 0 SKIP`; the runner printed `dsh-ops ptc-sdk: all 12 checks passed`. This was run against tested code commit `97090726ad3ab85801783fc2ecf34c7f274fd625` with the absolute worker path above; the test command exited `0`.

### Per-check results from that run

| # | Check | Status |
|---:|---|:---:|
| 1 | `SDK config and request validation name unknown keys and reject unsupported selections atomically` | PASS |
| 2 | `real host SDK stays lean without Native file row and activates requested APIs only at next step` | PASS |
| 3 | `Native/PTC child scopes preserve projections and same-layer file rows yield without leaking advanced APIs` | PASS |
| 4 | `allowed pools, always-loaded selections, pending cancellation and retained callbacks remain scope bound` | PASS |
| 5 | `Native child restoration honors external ancestor masks and late parent file mounts` | PASS |
| 6 | `nearer overlapping PTC rows own their scopes without duplicate registration or event loops` | PASS |
| 7 | `Native to PTC and unsignalled executor changes admit the resident SDK` | PASS |
| 8 | `nested foreign ancestor masks cannot borrow an unrelated OPS attribution` | PASS |
| 9 | `an unattributed tools/change assembles no prompt for a live Native session` | PASS |
| 10 | `a scoped executor change is observed by the next resolved admission` | PASS |
| 11 | `registry and prompt notifications never spend an admission probe without a resolve` | PASS |
| 12 | `ops-ptc publishes only the JSON directory and tool info, then admits one exact tool on the next step` | PASS |

The probe check printed `after unattributed registration: probes=0` and `after a prompt change and a registration: probes=1`. The catalog-only check passed its exact initial set `['ops_discover_tool', 'ops_tool_info']`, next-step set, and `tool_info` description equality with the mounted `stat` definition.

## Handoff

Final commit is submitted from branch `fix/0096`; no merge or push was performed. The worktree is clean after commit.
