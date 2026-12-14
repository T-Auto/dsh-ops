# TASK-0139 W-R2 移植记录：TASK-0128/0136 合入主线 main

> 任务：TASK-0139 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0139` ｜ 分支：`task/task-0139` ｜ 目标基线：`main @ 88ac7eaa` ｜ 源：TASK-0128 worktree HEAD `032f3cb8`（Merge TASK-0136）｜ 源共同祖先：`e55a4602`。
>
> 事实底座：源侧的 [TASK-0128 W-R2 读面与夹具 36 套修复记录](TASK-0128-W-R2-36套修复记录.md) 与 [TASK-0136 W-R2 收口记录](TASK-0136-W-R2收口记录.md)（本移植逐字节带入主仓库，未改一字）。
>
> 边界：只做移植与复跑；不改 TASK-0128 worktree、不重写已验收内容、不弱化断言、不延长超时、不 push、不合并。

## 0. 结论摘要

| # | 结论 | 依据 |
| --- | --- | --- |
| 1 | **源侧 6 个提交全部移植到 main**：TASK-0128 的 4 个 + TASK-0136 的 2 个；合并节点 `032f3cb8` 由两支提交物化（该合并无独有内容）。**零冲突、零改写**。 | §1、§2 |
| 2 | **等价性可核对**：38 个源改动文件在 HEAD 与 `032f3cb8` **逐字节相同**；`git range-diff` 6/6 对齐（唯一差异是 `-x` 记录的来源行）；6 对 patch-id 一一相同；`git merge-tree main HEAD` 退出 0（移植 tip tree `250cdb5a`；加入本记录后重跑同样退出 0）。 | §3 |
| 3 | **四道门禁全部 exit 0**：build、typecheck、check-file-size、validate-manifest；`src/**` 相对 main 零改动。 | §5 |
| 4 | **rc.1 36 套 = 35/36（43s）**：唯一失败 `ptc-cost-accounts`（`1 of 2 check(s) failed`）；`session-lifecycle` 3/3、`session-incremental` 2/2 且 **22.21s < 120s**。 | §5 |
| 5 | **唯一失败的断面前移（需交接）**：失败套件仍是 `ptc-cost-accounts`，但首错从 #961 断言（`:253`）前移为 D 前置「官方 provider 可见」（`:219`）。根因是 main 已含 W-R3/TASK-0129 的 #961 修复（`14d4d5e0` + `tools-compat` 遮罩投影）：rc.1 的遮罩会同时把被替换 official 从 `registered()`、`registrations.getAll()` 与 `ToolStep.declarations` 移除，而 W-R2 夹具用 `lookupOf`（`registered()`）测「official provider mounted」，因此在该修复落地后变为 `unmeasurable`。A/B 证据见 §6。 | §6 |
| 6 | **不变量**：36 套检查数、断言期望、120s 超时均未改；无新增 skip；`git status` 干净；未改 TASK-0128 worktree；未 push、未合并。 | §5、§7 |

> 口径说明：任务书验收写「36 套 35/36，唯一失败 `ptc-cost-accounts` 与已裁决口径一致」。本移植的实测是 **35/36 且唯一失败仍是该套件**，但它现在失败在 D 前置而非 #961 断言——因为验收口径写下时 main 尚无 #961 修复，而本任务要求保留该修复。该差异不冒充通过、不弱化断言，原因与证据见 §6，夹具重做交 W-R2/W-R3 后续。

## 1. 源、基线与移植提交

| # | 源提交（TASK-0128 worktree） | 移植提交（task/task-0139） | 说明 |
| ---: | --- | --- | --- |
| 1 | `2cfd2aa3` fix(test): migrate the rc.1 read surface and fixtures across 36 suites | `440c4dba` | 37 文件：36 套 + 共享夹具 + `bench/gates/host.mjs`、`bench/v5-run.mjs` + TASK-0128 记录 |
| 2 | `b8b32eba` docs(task): record the alpha.1 dialect replay for the W-R2 fixes | `edb44b61` | 文档 |
| 3 | `fa7e22ab` fix(test): preserve the 0.2 dialect expectations and record the rc.1 rework evidence | `41c27b17` | 4 套夹具 + 文档 |
| 4 | `54acd09a` docs(task): record the revised acceptance for the W-R2 blocked item | `26ce4d89` | 文档 |
| 5 | `cc34ad28` fix(test): replay held tool steps through the host and bound the incremental fixture | `306f0ff7` | `session-lifecycle`、`session-incremental` |
| 6 | `c2d4a6d2` docs(task): close W-R2 with the revised 35/36 acceptance | `deb3586c` | TASK-0136 记录 |

- 源 `032f3cb8` 是 `Merge TASK-0136`（父：`54acd09a`、`c2d4a6d2`）；其 `-m 1` 差异等于 TASK-0136 两支提交的内容，故以 **6 个非合并提交**逐条移植，内容等价。
- 移植方式：`git cherry-pick -x <6 个源提交>`（保留原作者与主题，提交消息附来源行）。分支 `task/task-0139` 基于 `main @ 88ac7eaa`。
- 源、目标范围内的文件统计：源 `e55a4602..032f3cb8` = 38 文件、+775/−164；移植 `88ac7eaa..HEAD` = 同样 38 文件、+775/−164。

## 2. 冲突处理与主线保留

- **冲突面为空**：源范围改动 38 个文件，main 自 `e55a4602` 起改动 50 个文件，两者**交集为 0**；6 个 cherry-pick 全部无冲突落地，无需冲突解决条目。
- **主线内容全部保留**：
  - W-R3/TASK-0129 的 #961 修复（`src/publication/*`、`src/adapter/dsh/tools-compat.ts`、`src/integration/diagnostics.ts`）；
  - W-R6/TASK-0132 的测试隔离（`test/lib/test-roots.mjs`、`test/lib/harness.mjs`、`test/run.mjs` 等）；
  - W-R8/TASK-0134 的**精确双版本声明**（`package.json` / `package-lock.json` 的 `dsh: 0.3.0-alpha.1 || 0.3.0-rc.1`）——源分支未触碰这两个文件，移植不改写；
  - W-R7/R4/R5 等主线的文档与测试。
- 源提交只在 `test/**`、`bench/**` 与 `docs/TASK-0128*`、`docs/TASK-0136*` 内改动，`src/**` 零改动；移植后 `git diff --stat main HEAD -- src` 为空。

## 3. 等价性证据

| # | 命令 | 结果 |
| ---: | --- | --- |
| 1 | `git diff --stat 032f3cb8 HEAD -- <38 个源改动文件>` | **空**：38 个文件逐字节等于源 tip |
| 2 | `git range-diff --diff-merges=off e55a4602..032f3cb8 88ac7eaa..HEAD` | 6 对全部 `=`；唯一差异是每条移植提交新增的 `(cherry picked from commit …)` 来源行；源合并 `032f3cb8` 显示为 `7: 032f3cb8 < -: --------`（合并节点已物化）。退出 0 |
| 3 | patch-id 配对（`git show <c> \| git patch-id --stable`） | 6 对逐条相同：`2cfd2aa3↔440c4dba a44dc0f9…`、`b8b32eba↔edb44b61 00b1fc31…`、`fa7e22ab↔41c27b17 59c40531…`、`54acd09a↔26ce4d89 7ff76a3d…`、`cc34ad28↔306f0ff7 e2891b84…`、`c2d4a6d2↔deb3586c 1bdf02d5…` |
| 4 | `git merge-tree --write-tree --name-only main HEAD` | 移植 tip `deb3586c`：tree `250cdb5a4e89271d254393a8af1f33c56792e047`；加入本记录后重跑，退出 0（无冲突） |
| 5 | `git diff --stat 88ac7eaa HEAD -- src` | **空**：生产代码与 main 完全一致 |
| 6 | `git status --porcelain` | 空（构建产物 `lib/`、`node_modules/`、`runtime/`、`native/target/` 均 gitignore） |

## 4. 验证环境

| 项 | 值 |
| --- | --- |
| OS / CPU | Windows 10 家庭中文版 `10.0.19045`，16 逻辑核（`test/run.mjs` 默认 16 worker） |
| Node / npm | `v24.22.1` / `11.19.1` |
| rc.1 依赖树 | `@deepseek-ai/dsh-*@0.3.0-rc.1` + `@deepseek-ai/cordis@4.2.0`；`node_modules` 复制自已验证的同依赖树（`package-lock.json` 与主树一致，差异仅 `package.json`/lock 的 peer/engines 文案） |
| 原生 worker | `native\target\release\dsh-ops-worker.exe`，4,183,552 B，SHA-256 `1096C5FE14DE4F57FC4F3AE6387A0C0FEE6811147B3006ED23E2F58F56CF06DA`；`native/**` 相对源与 main 均未改 |
| staged runtime | `runtime\win32-x64\{dsh-ops-worker.exe,provenance.json}`（同 SHA-256）；`node bin/native-runtime.mjs check --staged` → `Validated 1 native runtime(s)`，退出 0 |
| 隔离变量 | `HOME`/`USERPROFILE` = `temp\TASK-0139\home`；`TEMP`/`TMP` = `temp\TASK-0139\tmp`；`npm_config_cache` = `temp\TASK-0139\npm-cache`；每个套件的 `DSH_HOME` 由 `test/run.mjs` 建在 `TEMP` 下；另设 `DSH_OPS_REQUIRE_RUNTIME=1`（无 worker 的 skip 计为失败）。证据轮日志首行为 `temp root D:\dsh-workstation\data\workstation\temp\TASK-0139\tmp\dsh-ops-test-6c6e83a0` |
| ACL | 仅对 gitignored 的 `temp\TASK-0139` 授予一次 `DESKTOP-BA60D6A\Nicholas023:(OI)(CI)F`，使 `ownWindowsFixture()` 的 `icacls /setowner` 退出 0（与 TASK-0128/0136 相同做法）。授予前 runner 的候选根曾回退到系统临时目录，留下 3 个空目录（未删除，见 §7） |
| Rust | 不可用（`cargo` 不在 PATH）：`cargo test` / `verify-gate` 未运行，沿用 D-05 记录 |

## 5. 命令与结果

| # | 命令（cwd = 本工作树，除注明） | 退出码 | 关键输出 |
| ---: | --- | ---: | --- |
| 1 | `node scripts/build.mjs` | 0 | `compiled src/ to lib/ and copied 60 assets`（另：bundled 12 browser modules、PTC declarations 18 capabilities） |
| 2 | `npm run typecheck` | 0 | 无输出（`tsc -p . --noEmit` 通过） |
| 3 | `node scripts/check-file-size.mjs` | 0 | `914 code file(s) checked, all at or under 1000 lines (longest: native/windows-metadata/src/lib.rs (996))` |
| 4 | `node scripts/validate-manifest.mjs` | 0 | `validate-manifest: all 108 checks passed` |
| 5 | `node bin/native-runtime.mjs check --staged` | 0 | `win32-x64: 4183552 bytes, sha256 1096c5fe…`；`Validated 1 native runtime(s)` |
| 6 | `node test/run.mjs`（36 套清单见 TASK-0128 §2） | 1 | `1 of 36 suite(s) failed in 43s`；35 套 `all N checks passed`（`ptc` 以 6 个 `ok` 段、exit 0 计）；唯一失败 `ptc-cost-accounts`（`1 of 2 check(s) failed`） |
| 7 | `node test/run.mjs session-lifecycle.test.mjs` | 0 | `all 3 checks passed`（批量内 1.08s） |
| 8 | `node test/run.mjs session-incremental.test.mjs` | 0 | `all 2 checks passed`；批量内 **22.21s**（120s 预算） |
| 9 | `node test/run.mjs ptc-cost-accounts.test.mjs`（单套复现） | 1 | `1 of 2 check(s) failed`；`:219` `official read/glob/grep must be present: {"status":"unmeasurable",…}` |

36 套逐套报告行（35 套通过，检查数与 TASK-0128 §2 一致）：`discovery-attachment` 7、`prompt-user-teaching` 3、`ptc-config-truth` 13、`ptc-departure` 1、`ptc-guidance-cleanup` 6、`ptc-full-disclosure` 8、`ptc-hide-official` 13、`ptc-two-tier-matrix` 16、`publication-reload` 8、`resident-switch` 25、`native-result` 13、`settings-disclosure-e2e` 3、`shared-file-mutations` 1、`shared-file-read-contracts` 1、`mode-contract-audit` 4、`discovery-shared-source` 1、`ptc-composition` 5、`ptc-grant-lifecycle` 1、`session-incremental` 2、`session-lifecycle` 3、`discovery-composition` 7、`native-providers-view` 2（报告行标签为 `undefined`，基线即如此）、`standard-mode-costs` 5、`result-storage-cache-prep` 8、`ptc` 6 个 `ok` 段、`ptc-cost` 1、`ptc-sdk` 12、`bench-call-versions` 6、`credential-denial` 3、`ops-ptc-mode` 3、`prompt-injection` 10、`progressive-loop` 8、`canonical-file-runtime` 2、`context-read-files` 5（报告行标签为 `context-read-many`，基线即如此）、`context-read-dedup` 18。

## 6. `ptc-cost-accounts`：唯一失败的根因与交接

### 6.1 现象

- 移植树（main + W-R2）：`:219` `assert.equal(official.status, 'mounted', …)` 失败，实测 `unmeasurable`（`official provider absent: read, glob, grep`）。该检查是 D 前置，`#961` 断言（`:253`）之后不再执行。
- 计数不变：仍是 `1 of 2 check(s) failed`，仍是 36 套里的唯一失败。

### 6.2 根因与 A/B

main 自 `e55a4602` 起已含 W-R3/TASK-0129 的 #961 修复；`docs/TASK-0129-W-R3-修复记录.md` §3.3.2 明确：rc.1 的遮罩用 `restrict({deny})` 落地，限制会**同时**把被替换 official 从 `registered()`、`registrations.getAll()` 与 `ToolStep.declarations` 三处移除。`test/ptc-cost-accounts.test.mjs` 的 `officialFacts()` 用 `lookupOf`（即 `toolLookup` → `registered()`）判断「official provider mounted」，在该修复落地后必然读到 absent。

A/B 三轮（同机、同依赖树、同一隔离根）：

| 树 | 内容 | 首错 | 说明 |
| --- | --- | --- | --- |
| A：源树 `032f3cb8`（复制到 `temp\TASK-0139\ab-source`，同 `node_modules`/`lib`/worker） | 源测试 + 源 `src/**` | `:253` `#961 landed: the official read is withdrawn from the PTC SDK` | `:219` 通过（mounted）——与 TASK-0128/0136 记录一致 |
| B：移植树（HEAD，main + W-R2），同上环境 | 源测试 + main `src/**`（含 W-R3） | `:219` `official read/glob/grep must be present` | 遮罩已落地，`registered()` 不再列出 official |
| C：HEAD 测试 + 回退到 `e55a4602` 的 `src/**`（`temp\TASK-0139\ab-no961`，重新 build） | 源测试 + 无 W-R3 `src/**`（回退的是 main 相对 `e55a4602` 变更的全部 5 个 src 文件；4 个属 W-R3，另 1 个是 `settings/wizard-actions.ts` 的无关改动） | `:253` | 回到 A 的断面，确认差异来自 main 的 `src/**`（W-R3），与 W-R6 隔离 / 依赖树 / 环境无关 |

结论：`ptc-cost-accounts` 在 main 上的失败**不是移植缺陷**，而是 W-R3 的 #961 修复与 W-R2 夹具 D 前置读法的交接点——#961 修复本身在 `ptc-hide-official`（13/13）与 `ptc-two-tier-matrix`（16/16）等专用套件里仍然全绿。

### 6.3 处置

- 本任务按边界**不修改**该夹具、不弱化断言、不把 unmeasurable 当作通过；失败如实单列。
- 建议由 W-R2/W-R3 的后续任务重做该套的 D 前置：从 official 插件自身或独立层次取官方 schema（而不是从已遮罩的注册视图读），并让 `:253` 断言在真实可见性上可证伪。TASK-0136 记录 §4 已预留「TASK-0129 合入 #961 修复后重跑该套、把 §3 改为已修复」的收口动作，本记录给出的断面可作为该步的输入。

## 7. 不变量与残余风险

- **断言与超时**：36 套检查数、期望值、文案与 TASK-0128/0136 逐项一致；未延长 120s、未新增 skip；`DSH_OPS_REQUIRE_RUNTIME=1` 使缺 runtime 的 skip 直接失败。
- **生产代码**：`git diff --stat main HEAD -- src` 为空；移植只动 `test/**`、`bench/**`、`docs/**`。
- **git**：`git status` 干净；分支 `task/task-0139` 基于 `main @ 88ac7eaa`，W-R2 移植 tip 为 `deb3586c`（其上为本文档提交）；未 push、未合并；TASK-0128 worktree 只读引用（`git status` 仍干净、HEAD 仍 `032f3cb8`）。
- **残余风险**：
  1. #961 与 W-R2 D 前置的交接（§6）；
  2. 计时受同机负载影响（本轮全量 43s；`session-incremental` 22.21s，预算是 120s）；
  3. Rust 门禁未跑（`cargo` 不可用，沿用 D-05）；
  4. ACL 授予前 runner 曾回退到系统临时根，留下 3 个空目录（`C:\Users\Nicholas023\AppData\Local\Temp\dsh-ops-test-*`，内容为空）；按任务约束未删除、未写入，交由操作者处置。
