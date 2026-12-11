# 重跑 CI 与合并报告（PR #1140 / run 48822263579）

- 任务：TASK-0008 重跑 PR #1140 失败的 darwin-x64 job 并在通过后本地合并到 main
- 仓库：`T-Auto/dsh-ops`（本地工作树 `D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main`）
- PR：#1140 `feat(ptc): scope-lock the ops-ptc surface and add the catalog wizard`
- PR head：`feat/ptc-release-hardening` = `e18bc93f5d50cb9013ebbbd0212083de83cad8d1`（= run 的 `headSha`）
- 重跑前本地 `main`：`b958a236e3c482d891ef9738ed2c8846bb1430ca`
- 执行时间：2026-12-12 01:05:19–01:17（Asia/Shanghai）
- **最终结论：重跑后 run `conclusion=success`（11/11 job 全绿），已在本地 main 上 `--no-ff` 合并 PR head，合并提交 `27e121b2`。`native-guidance.test.mjs:59` 的失败未复现，确认为 flaky。**

## 1. 重跑命令与结果

### 1.1 重跑前状态（上一轮失败）

```console
$ gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion,headBranch,event,workflowName
{"conclusion":"failure","event":"pull_request","headBranch":"feat/ptc-release-hardening","status":"completed","workflowName":"Cross-platform validation"}
```

即上一轮 `validate (darwin-x64)` 失败（失败详情见 `CI结果与合并-报告.md`），聚合门禁 `CI required` 随之失败。

### 1.2 重跑命令（原文）

```console
$ gh run rerun 48822263579 --repo T-Auto/dsh-ops --failed
[无 stdout 输出，exit code 0]
```

- 执行时刻：`2026-12-12T01:05:19+08:00`（`2026-12-11T17:05:19Z`）
- run 状态不允许重跑的问题**未出现**，无需改用 `gh api` 等价 REST 调用。
- 重跑立即生效，`updatedAt` 由 `2026-12-11T16:46:41Z` 变为 `2026-12-11T17:05:21Z`：

```console
$ gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion,createdAt,updatedAt
{"conclusion":"","createdAt":"2026-12-11T16:12:18Z","status":"queued","updatedAt":"2026-12-11T17:05:15Z"}
```

- `--failed` 只重启失败分支：重跑后唯一重新执行的 validate job 是 `validate (darwin-x64)`（`startedAt` 从 `16:30:52Z` 变为 `17:05:21Z`，job id 由 `150126454903` 变为 `150149579242`），其余 9 个 job 保持上一轮的 success；`CI required` 在该 job 结束后重新聚合。
- 本次执行对应的 `run_attempt=3`（`gh run view … --json attempt` 返回 `3`；上一轮失败的 darwin-x64 job 为 attempt 2）。

## 2. 轮询与耗时

轮询命令（每 60 秒一次）：

```console
gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion,updatedAt
```

轮询轨迹（本地时间，原文）：

```text
01:05:19 重跑命令执行
01:06:15 poll#1 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:07:16 poll#2 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:08:18 poll#3 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:09:19 poll#4 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:10:20 poll#5 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:11:22 poll#6 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:12:23 poll#7 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:13:24 poll#8 status=in_progress conclusion= updatedAt=2026-12-11T17:05:21Z
01:14:26 poll#9 status=completed conclusion=success updatedAt=2026-12-11T17:13:31Z
```

- 重跑总耗时：`01:05:19 → 01:14:26`，约 **9 分 07 秒**（9 次轮询），远未触及 60 分钟上限。
- 其中棘手的 job `validate (darwin-x64)`：`startedAt 17:05:21Z → completedAt 17:13:24Z`，约 8 分 03 秒（上一轮失败时该 job 耗时约 16 分钟）。

## 3. 重跑后 run 的最终 conclusion 与各 job 状态

```console
$ gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion,createdAt,updatedAt,headSha,attempt
{"attempt":3,"conclusion":"success","createdAt":"2026-12-11T16:12:18Z","headSha":"e18bc93f5d50cb9013ebbbd0212083de83cad8d1","status":"completed","updatedAt":"2026-12-11T17:13:31Z"}
```

- run：**`status=completed`，`conclusion=success`**，`headSha=e18bc93f…`
- `run_attempt=3`；`createdAt=2026-12-11T16:12:18Z`，`updatedAt=2026-12-11T17:13:31Z`

| # | job name | status | conclusion | startedAt (UTC) | completedAt (UTC) |
|---|---|---|---|---|---|
| 1 | `source-size` | completed | **success** | 16:30:47 | 16:30:55 |
| 2 | `workflow-lint` | completed | **success** | 16:30:48 | 16:31:06 |
| 3 | `rust-lint` | completed | **success** | 16:30:47 | 16:31:15 |
| 4 | `tools-trial` | completed | **success** | 16:30:47 | 16:31:23 |
| 5 | `alpha2-node-floor` | completed | **success** | 16:30:47 | 16:33:35 |
| 6 | `node-floor` | completed | **success** | 16:30:47 | 16:34:22 |
| 7 | `validate (linux-x64)` | completed | **success** | 16:30:48 | 16:34:24 |
| 8 | `validate (darwin-arm64)` | completed | **success** | 16:30:48 | 16:35:40 |
| 9 | `validate (win32-x64)` | completed | **success** | 16:30:47 | 16:38:38 |
| 10 | `validate (darwin-x64)`（**attempt 3，本次重跑**） | completed | **success**（上轮 failure） | **17:05:21** | **17:13:24** |
| 11 | `CI required` | completed | **success**（上轮 failure） | 17:13:27 | 17:13:31 |

统计：11 个 job 全部 success（11/11），无 failure、无 cancelled。第 1–9 项沿用上一轮 attempt 的成功结果，第 10、11 项为本次重跑新执行。

### 3.1 flaky 判定证据（关键）

重跑后的 `validate (darwin-x64)`（job https://github.com/T-Auto/dsh-ops/actions/runs/48822263579/job/150149579242）step 全部成功，失败过的 `Functional gate (skips, suite inventory, packed artifact)` 这次 success（`17:06:06Z → 17:13:15Z`，约 7 分 09 秒）。该 job 日志原文片段（`gh run view 48822263579 --repo T-Auto/dsh-ops --job 150149579242 --log`）：

```text
2026-12-11T17:10:23.5954320Z === native-guidance.test.mjs (4.46s)
2026-12-11T17:10:24.1534960Z dsh-ops native-guidance: all 2 checks passed
2026-12-11T17:08:23.5159920Z dsh-ops test: 299 suites, 4 worker(s); exclusive suites run afterwards
2026-12-11T17:12:48.7942090Z dsh-ops test: 290 suite(s) passed, 9 skipped in 265s
```

结论：

1. 上一轮失败的断言 `assert.ok(!hidden.names.includes('read'))`（`test/native-guidance.test.mjs:59:54`）在同一份代码（`headSha` 同为 `e18bc93f…`）、同一平台（darwin-x64）、同一 suite 上重跑后**通过**（`all 2 checks passed`）。
2. 本轮 `290 suit(e) passed, 9 skipped`，与上一轮“299 个 suite 中只有 1 个失败、9 skipped”完全对齐，说明这次没有换一个 suite 继续红。
3. 因此 **`native-guidance.test.mjs:59` 的失败是 flaky（时序/环境相关），不是 PR 代码的确定性回归**；本次重跑即为该 flaky 的人工处置（重跑确认），与上一轮报告的分类一致，无需再补测试改动。

## 4. 合并详情

### 4.1 合并前核对

```console
$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" branch --show-current
main

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" rev-parse HEAD main feat-ptc-release-hardening
b958a236e3c482d891ef9738ed2c8846bb1430ca
b958a236e3c482d891ef9738ed2c8846bb1430ca
e18bc93f5d50cb9013ebbbd0212083de83cad8d1

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" status --short --branch
## main...origin/main [ahead 6]
?? .codex/
```

- 已在 `main`，无需 `git checkout`。
- 本地分支 `feat-ptc-release-hardening` 已存在且等于 PR head `e18bc93f5d50cb9013ebbbd0212083de83cad8d1`，无需 `git fetch origin pull/1140/head:…`。
- `?? .codex/` 是合并前就存在的未跟踪目录，未触碰。

### 4.2 合并命令与输出（原文）

```console
$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" merge feat-ptc-release-hardening --no-ff -m "Merge PR #1140: feat(ptc): scope-lock the ops-ptc surface and add the catalog wizard"
Merge made by the 'ort' strategy.
 docs/CHANGELOG.md                 |  12 +-
 docs/PTC按需加载.md               |  10 +-
 docs/configuration-reference.md   |  41 ++++-
 docs/dynamic-tool-directory.md    | 134 +++++++++++++++
 docs/presets.md                   |  11 +-
 docs/ptc-sdk-loading.md           |  10 +-
 docs/动态工具目录.md              |  65 ++++++++
 docs/配置参考.md                  |  29 +++-
 docs/预设与默认模式.md            |  10 +-
 presets/ops-ptc.patch.yml         |  11 +-
 src/client/index.tsx              |  18 ++-
 src/client/locales.ts             |  24 +++
 src/client/wizard.tsx             | 101 ++++++++++++
 src/presets/ops-ptc/register.ts   |  19 ++-
 src/ptc/surface-lock.ts           | 153 ++++++++++++++++++
 src/ptc/tool-index.ts             |  90 +++++++++--
 src/publication/ptc.ts            | 118 ++++++++++++--
 src/settings/merged.ts            |   4 +
 src/settings/runtime-actions.ts   |  39 ++++-
 src/settings/runtime-contract.ts  |  10 +-
 src/settings/runtime-host.ts      |   6 +-
 src/settings/wizard-actions.ts    | 331 ++++++++++++++++++++++++++++++++++++++
 src/settings/wizard-contract.ts   |  95 +++++++++++
 src/settings/wizard-file.ts       | 120 ++++++++++++++
 src/settings/wizard-parse.ts      | 122 ++++++++++++++
 src/settings/wizard-prompt.ts     |  35 ++++
 src/settings/wizard-tools.ts      |  43 +++++
 test/preset-registration.test.mjs |  24 ++-
 test/ptc-directory.test.mjs       | 134 ++++++++++++++-
 test/ptc-surface-lock.test.mjs    | 124 ++++++++++++++
 test/settings-client.test.mjs      |   7 +-
 test/settings-rows.test.mjs        |   8 +-
 test/settings-wizard-ui.test.mjs  | 143 ++++++++++++++++
 test/settings-wizard.test.mjs     | 264 ++++++++++++++++++++++++++++++
 test/tool-index.test.mjs           |  30 +++-
 test/wizard-parse.test.mjs         |  91 +++++++++++
 36 files changed, 2397 insertions(+), 89 deletions(-)
 create mode 100644 src/client/wizard.tsx
 create mode 100644 src/ptc/surface-lock.ts
 create mode 100644 src/settings/wizard-actions.ts
 create mode 100644 src/settings/wizard-contract.ts
 create mode 100644 src/settings/wizard-file.ts
 create mode 100644 src/settings/wizard-parse.ts
 create mode 100644 src/settings/wizard-prompt.ts
 create mode 100644 src/settings/wizard-tools.ts
 create mode 100644 test/ptc-surface-lock.test.mjs
 create mode 100644 test/settings-wizard-ui.test.mjs
 create mode 100644 test/settings-wizard.test.mjs
 create mode 100644 test/wizard-parse.test.mjs
[exit code 0]
```

### 4.3 合并后 HEAD 与最近提交

```console
$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" rev-parse HEAD
27e121b2836f1f83f4df9fcdd2fc570e506d4421

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" log --oneline -3
27e121b2 Merge PR #1140: feat(ptc): scope-lock the ops-ptc surface and add the catalog wizard
b958a236 Merge TASK-0006: 批准 PR #1140 云端 CI 并在通过后本地合并到 main
8c7b3706 docs(report): record the PR 1140 CI run 48822263579 approval and its darwin-x64 failure

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" rev-list --parents -1 HEAD
27e121b2836f1f83f4df9fcdd2fc570e506d4421 b958a236e3c482d891ef9738ed2c8846bb1430ca e18bc93f5d50cb9013ebbbd0212083de83cad8d1
```

- 新 HEAD = `27e121b2836f1f83f4df9fcdd2fc570e506d4421`，两个父提交分别是旧 main `b958a236…` 与 PR head `e18bc93f…`，确认是 `--no-ff` 合并提交。

### 4.4 PR 改动已进入 main 的证明

```console
$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" diff --stat HEAD~1 HEAD | tail -5
 test/settings-wizard-ui.test.mjs  | 143 ++++++++++++++++
 test/settings-wizard.test.mjs     | 264 ++++++++++++++++++++++++++++++
 test/tool-index.test.mjs           |  30 +++-
 test/wizard-parse.test.mjs         |  91 +++++++++++
 36 files changed, 2397 insertions(+), 89 deletions(-)
```

- 合并提交相对旧 main 的 `diff --stat` 与合并前 `git diff --stat main...feat-ptc-release-hardening` 完全一致（36 files changed, 2397 insertions(+), 89 deletions(-)），并新出现 PR 带来的 12 个 `create mode` 文件（含 `src/ptc/surface-lock.ts`、`src/settings/wizard-actions.ts`、`test/ptc-surface-lock.test.mjs` 等），说明 PR 的代码与测试文件已全部落到本地 main。

### 4.5 合并后仓库状态

```console
$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" status --short --branch
## main...origin/main [ahead 22]
?? .codex/
```

- 本地 main 领先 `origin/main` 22 个提交，**未推送**（本任务不推送）。
- 无 `MERGE_HEAD`、无未合并路径；唯一未跟踪项 `?? .codex/` 为合并前既有。

## 5. 合规确认（未做的动作）

- 未修改任何代码/文档/测试：本任务在 dsh-ops 仓库只做了 `git merge`（任务书第 3 步授权）与只读 `gh` / `git` 查询；交付物报告写在任务工作区（`TASK-0008` worktree），未改动 dsh-ops 仓库工作树里的源码文件。
- 未推送任何分支：本地 main 仍 `[ahead 22]`，`feat-ptc-release-hardening` 与 `origin` 均未 push；未 force-push、未 rebase、未 reset。
- 未在 GitHub 上合并/关闭/重开 PR #1140（PR 保持 `OPEN`，`mergeable=MERGEABLE`）。
- 未跑本地 `npm` / `cargo` 构建（本任务明确不跑本地构建）。
- 对外仅有两个写动作，均在任务书授权范围内：上一任务已完成的 CI 批准（TASK-0006）与本次 `gh run rerun 48822263579 --repo T-Auto/dsh-ops --failed`（重跑 CI）。

## 6. 后续（不在本任务范围）

1. CI 已全绿、本地 main 已含 PR #1140，可交由主会话/维护者决定是否推送 `main` 或走 GitHub 侧合并 PR #1140。
2. `test/native-guidance.test.mjs:59` 的 flaky 若在 darwin-x64 反复出现，可作为独立 issue 补一个等待官方 `read` 被撤下的时序条件（本轮重跑未复现，不构成本任务交付物）。
