# CI 结果与合并报告（PR #1140 / run 48822263579）

- 任务：TASK-0006 批准 PR #1140 云端 CI 并在通过后本地合并到 main
- 仓库：`T-Auto/dsh-ops`
- PR：#1140 `feat(ptc): scope-lock the ops-ptc surface and add the catalog wizard`
- PR head 分支：`feat/ptc-release-hardening`，head SHA `e18bc93f5d50cb9013ebbbd0212083de83cad8d1`
- 执行时间：2026-12-12 00:29–00:50（Asia/Shanghai）
- **最终结论：run 失败（conclusion=failure），按任务书第 5 步的要求未执行本地合并。**

## 1. 批准 CI 运行

### 1.1 批准前状态

命令：

```console
gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion,workflowName,headBranch,event,createdAt,displayTitle
```

输出（原文）：

```json
{"conclusion":"action_required","createdAt":"2026-12-11T16:12:18Z","displayTitle":"feat(ptc): scope-lock the ops-ptc surface and add the catalog wizard","event":"pull_request","headBranch":"feat/ptc-release-hardening","status":"completed","workflowName":"Cross-platform validation"}
```

即 run 处于 `action_required`（等待批准），尚未真正执行。

### 1.2 批准操作

任务书给的 `gh run approve` 在当前 gh 版本不存在：

```console
$ gh --version
gh version 2.103.2 (2026-10-23)

$ gh run approve 48822263579 --repo T-Auto/dsh-ops
gh : unknown command "approve" for "gh run"
Usage:  gh run <command> [flags]
Available commands:
  cancel
  delete
  download
  list
  rerun
  view
  watch
[exit code: 1]
```

因此改用等价的 REST API 批准同一个 run（唯一对外动作仍然是“批准 CI 运行”，未做任何合并/推送/发布）：

```console
$ gh api --method POST repos/T-Auto/dsh-ops/actions/runs/48822263579/approve
{}
[exit code: 0]
```

**批准结果：成功。** 随后立即复查：

```console
$ gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion
{"conclusion":"","status":"in_progress"}
```

状态由 `action_required` 变为 `in_progress`；11 个 job 的 `startedAt` 均为 `2026-12-11T16:30:47Z` 之后，确认这是本次批准的**首次真实执行**。

### 1.3 等待方式

用后台轮询 `gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion`，每 60 秒一次，从 `2026-12-12T00:31:23+08:00` 轮询到 `2026-12-12T00:46:42+08:00` 得到 `completed/failure`，全程约 15 分钟，未触发 40 分钟上限。轮询期间的 `status/conclusion` 快照与 `--log-failed` 原始输出在核对后已从工作区清理，复现命令见上文。

## 2. 最终 conclusion 与各 job 状态

命令：

```console
gh run view 48822263579 --repo T-Auto/dsh-ops --json status,conclusion,jobs
```

- run：`createdAt = 2026-12-11T16:12:18Z`，`updatedAt = 2026-12-11T16:46:41Z`
- **status = `completed`，conclusion = `failure`**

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
| 10 | `validate (darwin-x64)` | completed | **failure** | 16:30:52 | 16:46:33 |
| 11 | `CI required` | completed | **failure** | 16:46:36 | 16:46:40 |

统计：11 个 job，9 个 success，2 个 failure（其中 `CI required` 是聚合门禁，因 #10 失败而按设计失败）。

## 3. 失败详情与原因分类

### 3.1 失败位置

- 失败 job：`validate (darwin-x64)`，job id `150126454903`
  - https://github.com/T-Auto/dsh-ops/actions/runs/48822263579/job/150126454903
- 失败 step：`Functional gate (skips, suite inventory, packed artifact)`（step 6，`2026-12-11T16:32:47Z` 开始，约 13.5 分钟）
- 失败 suite：`test/native-guidance.test.mjs`
- 失败检查项：`Native guidance follows readiness, dynamic publication, hiding and mode changes`
- 失败断言：`assert.ok(!hidden.names.includes('read'))`（`test/native-guidance.test.mjs:59:54`）

聚合门禁 `CI required` 的失败是级联结果，不是独立原因：

```text
CI required	Fail unless every blocking job succeeded	validate: failure
CI required	Fail unless every blocking job succeeded	::error::a blocking job did not succeed; read the failing job above
```

### 3.2 关键日志片段（`gh run view 48822263579 --repo T-Auto/dsh-ops --log-failed`，原文）

```text
=== native-guidance.test.mjs (4.73s)
  ok   directory refusal does not route to an absent file tool
  FAIL Native guidance follows readiness, dynamic publication, hiding and mode changes
       AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:

         assert.ok(!hidden.names.includes('read'))

           at file:///Users/runner/work/dsh-ops/dsh-ops/test/native-guidance.test.mjs:59:54
           at async withTempDir (file:///Users/runner/work/dsh-ops/dsh-ops/test/lib/harness.mjs:116:12)
           at async test (file:///Users/runner/work/dsh-ops/dsh-ops/test/lib/harness.mjs:80:5)
           at async file:///Users/runner/work/dsh-ops/dsh-ops/test/native-guidance.test.mjs:24:1

dsh-ops native-guidance: 1 of 2 check(s) failed
```

全局汇总：

```text
dsh-ops test: 1 of 299 suite(s) failed, 9 skipped in 493s

step failed (1): node test/run.mjs

=== summary of the steps that ran
  ok   versions
  ok   cargo version
  ok   build the plugin
  ok   native worker unit tests
  ok   build and stage the native worker
  ok   stage complete frozen Niubash payload
  ok   manifest contract
  FAIL full suite verification
##[error]Process completed with exit code 1.
```

即：构建、Rust 单测、worker 构建与暂存、打包载荷、manifest 契约、源码体积、workflow lint、`tools-trial`、`node-floor`/`alpha2-node-floor`、以及 `validate` 的 linux-x64 / darwin-arm64 / win32-x64 三个平台**全部通过**；299 个 suite 中只有 1 个失败。

### 3.3 原因分类

**分类：单平台（darwin-x64）环境相关 / 疑似竞态的断言失败；不是编译、构建、打包或契约失败，也不是本次 PR 代码改动引入的确定性回归。**

判定依据：

1. **同一份代码在其他 3 个平台全部通过**：`validate (linux-x64)`、`validate (darwin-arm64)`、`validate (win32-x64)` 均 success，同一 suite 在 darwin-arm64 上通过，说明不是代码在所有平台都必然触发的逻辑错误。
2. **失败点是一个“隐藏官方 read 工具”的时序断言**：失败前一行 `waitFor(() => Boolean(ctx.tools.get(target, agent)))` 之后立刻断言官方 `read` 已从装配列表中消失；darwin-x64 runner 本次异常慢（该 job 16 分钟 vs 其余平台 1–8 分钟，仅 functional gate 就 13.5 分钟），符合“替换/隐藏尚未完成就做了断言”的竞态特征。
3. **上一次同分支 run 在同一平台上通过**：上一次完成执行的 run `48392324972`（head `7154d7c4`）中 `validate (darwin-x64)` 是 **success**，`native-guidance` 通过。
4. **本次新增的差异与失败无关**：从 `7154d7c4` 到本次 head `e18bc93f` 只有一个提交 `fix(test): make the settings wizard permission assert cross-platform`，仅改 `test/settings-wizard.test.mjs`（+6 / -1），与 `native-guidance` 无关；且本次 PR 整体 diff 并未修改 `test/native-guidance.test.mjs`（`git diff --stat main feat-ptc-release-hardening -- test/native-guidance.test.mjs` 输出为空）。

结论上属于“该 suite 在 darwin-x64 上偶发失败（flaky）”，需人工处置（重跑该 job 或修复时序），**本次任务范围内不处理**。

## 4. 合并动作：未执行

因为 `conclusion = failure`，按任务书第 5 步“不执行合并”，未运行 `git merge`。合并前状态已核对且保持原样：

```console
$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" branch --show-current
main

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" rev-parse HEAD
77b4a80e9b33636084e04e5ff39b40ce94d35875

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" log --oneline -1
77b4a80e Merge TASK-0005: 修复 PR #1140 的 win32 CI 断言并推送触发云端 CI

$ git -C "D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main" status --short --branch
## main...origin/main [ahead 4]
?? .codex/
```

- 本地 `main` 仍停在基线 `77b4a80e`，未前进、无 `MERGE_HEAD`、无冲突残留。
- 本地 `feat-ptc-release-hardening` 分支保持 `e18bc93f…`（= PR head），未被改动。

（补充记录，未据以合并：合并预演 `git merge-tree --write-tree main feat-ptc-release-hardening` 退出码 0，说明**若** CI 全绿，`--no-ff` 合并不会产生冲突；实际合并仍被本次失败阻止。）

## 5. 未做的动作（合规确认）

- 未在 GitHub 上合并、关闭或重开 PR #1140（PR 仍为 `OPEN`）。
- 未推送到远程 `main`，未 force-push，未 rebase，未 reset。
- 未跑本地 `npm` / `cargo` 构建；全部查询只用只读的 `gh run view` / `gh run list` / `git` 读命令。
- 唯一对外写动作是 `gh api --method POST .../actions/runs/48822263579/approve`（批准 CI 运行），与任务书授权范围一致。

## 6. 下一步建议（供主会话决策，不在本任务范围）

1. 重跑失败的 `validate (darwin-x64)` job，确认是否为 flaky：`gh run rerun 48822263579 --repo T-Auto/dsh-ops --failed`（需另行授权）。
2. 若在 darwin-x64 可稳定复现，则为 `test/native-guidance.test.mjs:59` 的时序断言补一个等待条件（例如等待官方 `read` 被撤下），作为独立 PR。
3. CI 全绿后再执行任务书第 4 步的 `--no-ff` 合并。
