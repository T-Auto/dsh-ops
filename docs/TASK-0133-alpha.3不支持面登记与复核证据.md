# TASK-0133 alpha.3 两套测试“不在支持面”书面登记与复核证据

> 任务：TASK-0133（W-R7 alpha.3 方言支持面取舍）｜日期：2026-12-14｜工作树 `D:\dsh-workstation\data\workstation\worktrees\TASK-0133`｜基线 `main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385`。
>
> 本记录只做**书面登记与复核**：两套测试保留原文件、原检查数、原断言；发布说明逐套点名；不删除、不 skip、不弱化断言、不改产品代码。裁定内容与两选项分析见 [alpha.3 支持面决策与选项记录](TASK-0133-alpha.3支持面决策与选项记录.md)。

## 0. 登记摘要

| 套件 | 文件 | 检查数 | 支持面状态 | rc.1 预期结果 | 首个失败检查 / 锚点 | 断言 | 处置 |
| --- | --- | ---: | --- | --- | --- | --- | --- |
| `alpha3-tools-compat` | `test/alpha3-tools-compat.test.mjs` | 6 | **不在支持面** | FAIL，1/6 | `tools-compat distinguishes alpha.3 vs legacy APIs and checks PTC root cycle-safely` / `:185`（登记后） | 45 个 `assert.` 行，未改 | 保留并登记；预期失败，不跳过；rc.1 发布门禁移出执行清单（2026-12-14 追加裁决，见 §7） |
| `alpha3-publication-compat` | `test/alpha3-publication-compat.test.mjs` | 6 | **不在支持面** | FAIL，2/6 | `registrar publishedDefinition tracks un-entitled alpha.3 conditional grants and enforces toolStep` / `:237`（登记后）；第二个失败为 `:307` 的 3 秒 `waitFor` 超时 | 35 个 `assert.` 行，未改 | 保留并登记；预期失败，不跳过；rc.1 发布门禁移出执行清单（2026-12-14 追加裁决，见 §7） |

两套都在 `test/run.mjs` 的默认收集范围内（文件名仍为 `*.test.mjs`），默认全量（`npm test`/`npm run verify`）仍执行它们，失败按失败计入；本登记不是 skip，也不是通过。rc.1 发布门禁（`scripts/verify-gate.mjs`）自 2026-12-14 起不执行这两套（TASK-0143，见 §7）：文件与断言保留，门禁把登记清单经 `DSH_OPS_EXCLUDE_SUITES` 交给 runner，两套计为 skipped、永不计通过。

## 1. 支持面口径

维护者裁定（原文见 [决策记录 §6](TASK-0133-alpha.3支持面决策与选项记录.md#6-维护者裁定原文)）：

- DSH `0.2.3-alpha.3` 及所有 `0.3.0` 以前的版本**不再支持**；
- 支持面仅 **`0.3.0-alpha.1`** 与 **`0.3.0-rc.1`** 两个精确版本，不承诺未来版本；
- 两套 alpha.3 方言测试按“不在支持面”路线登记，发布说明明确列出不支持。

本任务的安装/准入声明面未改：`package.json` 的 `engines.dsh`/DSH peer 仍为

```text
>=0.2.2-rc.1 <0.2.3-0 || >0.2.3-0 <0.3.0-0 || 0.3.0-alpha.1 || 0.3.0-rc.1
```

`scripts/validate-manifest.mjs` 仍接受 `0.2.3-alpha.3`（静态门禁实测 105 项全过，见 §4.4）。因此“支持面收窄”与“安装范围不变”是两层口径；若要让声明面也只接受两个精确版本，必须另立任务并同步 W-R1 的矩阵测试与 0.2 不回归口径。

## 2. 发布说明登记

位置：`docs/CHANGELOG.md` 的 `## [Unreleased]`，紧跟 rc.1 依赖切换条目之后。新增中英双语各一条，逐套点名：

> - Declare DSH `0.2.3-alpha.3`, and every pre-`0.3.0` host, outside the supported host surface: the support claim is exactly `0.3.0-alpha.1` and `0.3.0-rc.1`, and no later release is promised. The declared install range is unchanged. The `alpha3-tools-compat` and `alpha3-publication-compat` suites are kept with unchanged assertions as a written registration, listed as unsupported in [the registration record](TASK-0133-alpha.3不支持面登记与复核证据.md), and are expected to fail instead of being silently deleted or skipped.
> - 声明 DSH `0.2.3-alpha.3` 及所有 `0.3.0` 以前的宿主不在受支持宿主面内：支持面仅精确版本 `0.3.0-alpha.1` 与 `0.3.0-rc.1`，不承诺后续版本；声明的安装范围不变。`alpha3-tools-compat` 与 `alpha3-publication-compat` 两套测试保留原断言作为书面登记，在[登记记录](TASK-0133-alpha.3不支持面登记与复核证据.md)中列为不在支持面，按预期失败，不静默删除、不跳过。

说明：仓库的 `docs/release-notes/v*.md` 按已发布版本归档；下一个版本号尚未确定，因此未新建版本文件，`CHANGELOG.md` 的 `[Unreleased]` 是当前发布说明的唯一落点。

## 3. 测试内书面登记

### 3.1 头部注释

两个测试文件的首个 JSDoc 之前各新增 8 行注释（英文，符合代码注释规范），两处注释文本完全相同：

```text
/**
 * OUTSIDE THE SUPPORTED HOST SURFACE (TASK-0133). DSH 0.2.3-alpha.3, and every
 * pre-0.3.0 host, is not supported; the support claim is exactly 0.3.0-alpha.1
 * and 0.3.0-rc.1. This suite is retained as a written registration with its
 * assertions unchanged and is expected to fail because it pins the pre-0.3
 * registered/callable contract. Do not delete it, skip it, or relax these
 * assertions without a new maintainer scope decision; see
 * docs/TASK-0133-alpha.3不支持面登记与复核证据.md.
 *
```

该注释让后来者在套件失败时先看到“这是已登记的预期失败”，而不是把它当回归重复调查；同时明确禁止删除、skip 或放宽断言，除非有新的维护者范围决定。

### 3.2 文件与断言账目

| 项 | `alpha3-tools-compat` | `alpha3-publication-compat` |
| --- | ---: | ---: |
| 文件行数（HEAD / 登记后） | 357 / 365 | 510 / 518 |
| 检查数（`await test(`） | 6 / 6 | 6 / 6 |
| `assert.` 行数（HEAD / 登记后） | 45 / 45 | 35 / 35 |
| SHA-256（HEAD） | `80DD52B3B6A158B610C15314CE6B5F0B79E578181FA459C4242A5F9AEC061003` | `97C6EE17B80609E445FFBCE4B06EC251FCBD4B44823DBA602DFDDD0272FF3DF1` |
| SHA-256（登记后） | `C0117D05309558CEB741FC67B2F9BEBE5FFCC040C279894898819AB667CCA0E9` | `96C794ED1CCBA3637763FE89DBE472FDD31D33809C921BF4E1708A6A8B6B01B0` |

`git diff --stat` 对两套文件的结论是各 `8 ++++++++`（只增 8 行、0 删除）；`git diff -U0` 的新增行全部以 `+ *` 开头，没有一条是 `assert`/`await test`/`waitFor` 语句。断言数量、检查数量与测试逻辑均未变。

## 4. 复核证据

### 4.1 复跑命令与结果

环境：Windows 10 19045；Node `v24.22.3`；npm `11.19.1`；依赖树 `@deepseek-ai/dsh-*@0.3.0-rc.1`；`TEMP`/`TMP`/`USERPROFILE`/npm cache 指向 `D:\dsh-workstation\data\workstation\temp\TASK-0133\`，`DSH_HOME` 由 `test/run.mjs` 在 `TEMP` 下一次性创建。工作树内先执行 `npm ci --ignore-scripts`（exit 0，157 包）与 `npm run build`（exit 0），仅生成 gitignored 的 `node_modules/`/`lib/`。

| # | 命令（cwd = 本工作树） | exit | 关键输出 |
| ---: | --- | ---: | --- |
| 1 | `node test/run.mjs alpha3-tools-compat` | **1** | `FAIL tools-compat distinguishes alpha.3 vs legacy APIs and checks PTC root cycle-safely`；`AssertionError … Expected values to be strictly equal`；actual 为 `ops_read_files` 定义、expected `undefined`；`test/alpha3-tools-compat.test.mjs:185:10`；`dsh-ops alpha3-tools-compat: 1 of 6 check(s) failed` |
| 2 | `node test/run.mjs alpha3-publication-compat` | **1** | 首错 `AssertionError … unselected binding is hidden from tools.registered`，`test/alpha3-publication-compat.test.mjs:237:12`；第二错 `Error: timed out after 3000 ms waiting for alpha.3 PTC replacements restrict read, glob, and grep even when glob/grep are unselected`，`:307:5`；`dsh-ops alpha3-publication-compat: 2 of 6 check(s) failed` |
| 3 | `node test/run.mjs alpha3-tools-compat alpha3-publication-compat` | **1** | `dsh-ops test: 2 suites, 16 worker(s)`；两套分别 `1 of 6`、`2 of 6`；`dsh-ops test: 2 of 2 suite(s) failed in 3s`（证明两套仍被 runner 同时收集，不是删除或改名） |

原始日志（任务专属 temp，不入库）：`logs\alpha3-tools-after.log`、`logs\alpha3-publication-after.log`；登记注释前的对照日志为 `logs\alpha3-tools-before.log`、`logs\alpha3-publication-before.log`。登记前后的失败检查名、错误文本与套件报告行一致；行号仅因头部 8 行注释整体后移 8 行（HEAD 为 `177:10`、`229:12`、`299:5`）。

### 4.2 与 alpha.1 的逐行对照

alpha.1 权威证据：`D:\dsh-workstation\data\workstation\temp\TASK-0124\logs\per-suite-0.3-run2.json`（SHA-256 `160F9A53AE2E78CC65705BE83E705975C984BDA21B17572350B2F80EF50E7C7A`）及同目录 `full-0.3-run2.log`（TASK-0124 在 `main @ 3152ea4f` 的 0.3.0-alpha.1 全量轮）。

| 套件 | alpha.1 JSON 记录 | alpha.1 首错检查（firstFail） | alpha.1 firstError | alpha.1 套件块行数 | rc.1 套件块行数 | 归一化差异 |
| --- | --- | --- | --- | ---: | ---: | ---: |
| `alpha3-tools-compat.test.mjs` | `1 of 6 check(s) failed`，0.38s | `tools-compat distinguishes alpha.3 vs legacy APIs and checks PTC root cycle-safely` | `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:` | 34 | 34 | **0** |
| `alpha3-publication-compat.test.mjs` | `2 of 6 check(s) failed`，3.39s | `registrar publishedDefinition tracks un-entitled alpha.3 conditional grants and enforces toolStep` | `AssertionError [ERR_ASSERTION]: unselected binding is hidden from tools.registered` | 36 | 36 | **0** |

归一化规则：把工作树路径 `TASK-0124`/`TASK-0133` 统一替换、去掉套件时长、剔除 runner 尾部（`10 slowest suites:`、`node.exe : …`、`dsh-ops test: …`）与 worker 提示；保留 `=== suite`、`FAIL`/`ok`、断言 actual/expected、堆栈行、套件报告行。

结论：**rc.1 两套的失败首错、actual/expected、堆栈位置与 alpha.1 完全一致**；与 TASK-0126 §4.3/§5.1 的 `retained-failure` 判定一致，不是 rc.1 新增失败，也不是 rc.1 宿主差异。

### 4.3 断言未动与“不静默删除”核对

| 核对项 | 命令 | 结果 |
| --- | --- | --- |
| 只有注释新增 | `git diff -U0 -- test/alpha3-tools-compat.test.mjs test/alpha3-publication-compat.test.mjs` | 两个 hunk 均位于文件头，新增行全部是 `+ *` 注释；无删除行，无 `assert`/`await test`/`waitFor` 改动 |
| 断言数量不变 | `Select-String`/正则统计 `^\s*assert\.` | 45 / 35，与 HEAD 相同 |
| 检查数不变 | 正则统计 `^await test\(` | 6 / 6，与 HEAD 相同 |
| 未被删除 | `Test-Path` 与 `test/run.mjs` 收集结果 | 两个文件都在；命令 `node test/run.mjs alpha3-tools-compat alpha3-publication-compat` 可选中两套（单套复跑见 §4.1 行 1–2，同时收集见行 3） |
| 未 skip | 日志中没有 `skipped` 行；exit 为 1 | 两套均执行 6 个检查，失败按失败计 |
| 未改超时 | `git diff` 无 `timeoutMs` 改动 | 两套既有 `waitFor` 仍为 2000/3000/4000ms；runner 仍用默认 120s/300s |

### 4.4 静态门禁与安装/构建

| 命令 | exit | 关键输出 |
| --- | ---: | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` | 0 | `added 157 packages in 15s` |
| `npm run build` | 0 | `bundled 12 browser modules (115607 bytes)`；`generated PTC declarations for 18 capabilities (124326 bytes)`；`compiled src/ to lib/ and copied 60 assets` |
| `node scripts/check-file-size.mjs` | 0 | `913 code file(s) checked, all at or under 1000 lines (longest: native/windows-metadata/src/lib.rs (996))` |
| `node scripts/validate-manifest.mjs` | 0 | `validate-manifest: all 105 checks passed`；矩阵仍接受 `0.2.3-alpha.3`（安装范围未改），仅支持面声明收窄 |

本任务未改 `package.json`、`package-lock.json`、`src/**`、`native/**`、`scripts/**`、其它 `test/**`；`lib/`、`node_modules/`、`runtime/` 均为 gitignored 构建产物。未运行 `npm run typecheck`（无 TypeScript 改动）、`node scripts/verify-gate.mjs`、`cargo test`、`npm run build:ptc` 与 306 套全量；这些不属于本任务交付物，且发布门禁仍受 TASK-0124 D-05（缺 Rust）等遗留项阻塞。

## 5. 已知红面、后续与边界

1. **全量门禁的红面**：两套仍在 `test/*.test.mjs` 的 306 套清单内；`node test/run.mjs` 会把它们按失败计入。本次没有跑全量，不能声称“306 套全绿”；main 上还有其它波次遗留失败。任何全量读数都应把这两套的首错当已知项核对，避免掩盖套件内的新失败。
2. **要转绿必须再决策**：若未来发布门禁要求 0 失败，需要维护者新的范围决定——要么按当前契约改写陈旧断言（选项 A，需真实 alpha.3 宿主证据与断言强度论证），要么把两套从默认收集面移除并保留书面记录。**不得**用 skip、删除文件、放宽断言或过滤命令悄悄转绿。**2026-12-14 追加裁决**：维护者选择“从 rc.1 发布门禁执行清单排除”（TASK-0143，见 §7）——这是在保留文件、断言与书面登记前提下的显式口径变更，不是删除、改名、放宽断言或静默 skip；`npm test`/`npm run verify` 仍执行全部套件。
3. **声明面未同步**：`engines.dsh`/peer/`validate-manifest` 仍接受 `0.2.x` 线（含 `0.2.3-alpha.3`）；本任务只收窄运行时支持声明。若维护者要求声明面仅保留 `0.3.0-alpha.1` 与 `0.3.0-rc.1`，需单独立项并同步 W-R1 矩阵测试、`validate-manifest`、README/宿主集成文档与 0.2 不回归口径。
4. **未做真实 alpha.3 宿主复验**：当前环境只有 rc.1 依赖树与 mock fixture；本记录不声称 alpha.3 宿主可用/不可用，只登记“不在支持面”。若未来恢复 alpha.3 支持，必须先安装真实宿主复验，再做选项 A。
5. **未合并、未 push**：改动提交在 `task/task-0133` worktree 内；验收以提交后 `git status` 干净为准。

## 6. 可复核性

| 项 | 位置/命令 |
| --- | --- |
| 基线 | `git rev-parse HEAD` = `9c7e31fd04f4573d30f5305d5bf028a4a023e385`；开工 `git status --short` 为空 |
| 发布说明 | `docs/CHANGELOG.md` `## [Unreleased]` 的中英双语条目（本记录 §2 有原文） |
| 测试登记 | `test/alpha3-tools-compat.test.mjs`、`test/alpha3-publication-compat.test.mjs` 文件头 8 行注释（本记录 §3.1 有原文） |
| 复跑 | `node test/run.mjs alpha3-tools-compat`（exit 1，1/6）、`node test/run.mjs alpha3-publication-compat`（exit 1，2/6） |
| 日志 | `D:\dsh-workstation\data\workstation\temp\TASK-0133\logs\alpha3-tools-{before,after}.log`、`alpha3-publication-{before,after}.log`、`ci.log`、`build.log`、`after-check-size.log`、`after-validate-manifest.log`（均不入库） |
| alpha.1 对照 | `D:\dsh-workstation\data\workstation\temp\TASK-0124\logs\per-suite-0.3-run2.json`（SHA-256 见 §4.2）、`full-0.3-run2.log` |
| 归因提交 | `4eaa6eff`（2026-12-14 02:05，registered 视图改为非门控）、`330e933a`（2026-12-14 04:02，registered/callable 分离）；两者均为 alpha.1 基线 `3152ea4f` 的祖先；`alpha3-tools-compat` 最后修改 `82605707`（2026-12-12 18:12）、`alpha3-publication-compat` 最后修改 `7bef9b1b`（2026-12-12 20:28），均早于两者 |
| 落地提交 | `667a14f7 docs(release): register the alpha.3 dialect suites outside the support surface`（3 文件，+18/−0）；本记录随后单独提交 |
| 决策记录 | [TASK-0133-alpha.3支持面决策与选项记录.md](TASK-0133-alpha.3支持面决策与选项记录.md) |
| rc.1 门禁追加登记 | 本文 §7；[TASK-0143 rc.1 发布门禁口径](TASK-0143-rc.1发布门禁口径.md)；`node test/run.mjs verify-gate` exit 0 |

## 7. rc.1 发布门禁追加登记（2026-12-14，TASK-0143）

本节只追加登记，不回溯修改 §0–§6 的历史结论；完整口径见 [TASK-0143 rc.1 发布门禁口径](TASK-0143-rc.1发布门禁口径.md)。

### 7.1 alpha.3 两套移出门禁执行清单

| 项 | 内容 |
| --- | --- |
| 裁决 | 维护者 2026-12-14 追加裁决：按 TASK-0138 任务清单 §3（G-ALPHA3）与 §8（D-2）的“known-unsupported 集合”方向，rc.1 发布门禁把 `alpha3-tools-compat`、`alpha3-publication-compat` 移出执行清单 |
| 实现 | `scripts/verify-gate.mjs` 的 `EXCLUDED_SUITES`（唯一来源，含依据注释）经 `DSH_OPS_EXCLUDE_SUITES` 交给 `test/run.mjs`；runner 不执行这两套，输出 `--- <suite> skipped (registered exclusion …)` 并计入 skipped |
| 断言/文件 | 两套测试文件、断言、超时零改动（本任务 `git diff --stat` 对两文件为空，见 TASK-0143 口径 §6）；306 个 `test/*.test.mjs` 仍在 |
| 门禁约束 | 文件缺失、被执行（`=== <suite>` 块出现）或发现总数不等于 306 均使门禁失败；两套永不计入 `passed` |
| 默认全量 | `npm test`/`npm run verify` 不设排除变量，仍执行全部 306 套；两套按预期失败（本任务实测 1/6、2/6） |
| 复核 | `node test/run.mjs verify-gate` exit 0；`node test/run.mjs alpha3` exit 1（1/6、2/6）；`DSH_OPS_EXCLUDE_SUITES=… node test/run.mjs alpha3` exit 1（两条 skipped + no suites matched） |

撤销条件：只有维护者新的范围决定把 alpha.3 放回支持面时，才删除 `EXCLUDED_SUITES` 条目并恢复门禁执行；届时必须补真实 alpha.3 宿主复验。

### 7.2 settings-wizard 符号链接检查：环境限制登记

| 项 | 内容 |
| --- | --- |
| 现象 | `node test/run.mjs settings-wizard` = **16/17**；失败检查 `a symlinked directory cannot carry the write outside the DSH home`；`Error: EPERM: operation not permitted, symlink …` |
| 环境证据 | 会话为 `Medium Mandatory Level`；`whoami /priv` 无 `SeCreateSymbolicLinkPrivilege`；Developer Mode 未启用（`AllowDevelopmentWithoutDevLicense` 未设置）；TASK-0138 §7.4 已在短临时根复跑，仍 16/17 同样 EPERM |
| 口径 | 断言、超时、套件内容零改动；**不计通过**，门禁仍按 1 个失败计；这是环境能力缺失（需要符号链接创建权限），不是源码回归 |
| 撤销条件 | 在启用 Developer Mode 或提权的会话重跑 `node test/run.mjs settings-wizard` 达到 **17/17** 后解除登记 |
| 复核 | `node test/run.mjs settings-wizard`（exit 1，`1 of 17 check(s) failed`）；`whoami /priv` 无 `SeCreateSymbolicLinkPrivilege` |
