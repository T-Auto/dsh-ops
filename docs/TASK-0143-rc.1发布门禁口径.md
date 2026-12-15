# TASK-0143 rc.1 发布门禁口径：alpha.3 移出执行清单、环境限制与 W-R3 书面豁免

> 任务：TASK-0143 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0143`（分支 `task/task-0143`）｜ 基线：`main @ 58f5ce95ae479c800f3320dbf98390105e9bccd1`。
>
> 本文件固定 **rc.1 发布门禁（`node scripts/verify-gate.mjs`）如何计算三类已知项**：alpha.3 两套移出执行清单、`settings-wizard` 符号链接环境限制、TASK-0129 五套 W-R3 书面豁免。它不改任何套件的断言、超时或内容，也不把任何失败转成“通过”；只把“门禁执行什么、如何计数、依据是什么、何时撤销”写清楚，避免后来者把已登记项当新回归重复调查。
>
> 配套记录：[TASK-0133 alpha.3 登记](TASK-0133-alpha.3不支持面登记与复核证据.md)（§7 为本次追加登记）、[TASK-0129 W-R3 修复记录](TASK-0129-W-R3-修复记录.md) §3.2.1、[TASK-0138 rc.1 最终全量门禁报告](TASK-0138-rc.1最终全量门禁报告.md) §7.4、[TASK-0138 修复任务清单](TASK-0138-剩余失败按根因拆分的修复任务清单.md) §3 与 §8（D-2）。

## 0. 口径摘要

| 类别 | 套件 | rc.1 发布门禁行为 | 计入通过 | 依据 |
| --- | --- | --- | --- | --- |
| 支持面外，移出执行清单 | `alpha3-tools-compat`、`alpha3-publication-compat` | **不执行**；runner 报 `skipped`（registered exclusion），门禁分列打印 | 否 | 维护者 2026-12-14 裁决（TASK-0133 §0/§6）；TASK-0138 任务清单 §3/§8（D-2） |
| 环境限制 | `settings-wizard`（16/17） | 仍执行、仍按 1 个失败计；书面登记为符号链接能力限制 | 否 | TASK-0131 §3/§7.2；TASK-0138 §7.4 |
| 失败但书面豁免（W-R3） | `modes`、`tool-change-scopes`、`native-guidance`、`publication-reentry-rows`、`mount` | 仍执行、仍按失败计；书面豁免，不新增代码改动 | 否 | 维护者 2026-12-14 追加裁决；TASK-0129 §3.2.1 A 案 |

本文件不声称 rc.1 门禁已全绿：按上述口径，门禁仍会因 §2、§3 的登记项（以及任何其它真实失败）为红；release 判定按本文口径读取这些已知项，其它任何失败都必须当失败处理。

## 1. alpha.3 两套：移出 rc.1 门禁执行清单

### 1.1 裁决依据与时间

- **时间**：2026-12-14（TASK-0133 裁定；TASK-0143 落地为门禁执行清单排除）。
- **依据**：维护者裁定 DSH `0.2.3-alpha.3` 及所有 `0.3.0` 以前的宿主**不在支持面**；支持面仅精确版本 `0.3.0-alpha.1` 与 `0.3.0-rc.1`，不承诺后续版本（原文见 [TASK-0133 决策记录 §6](TASK-0133-alpha.3支持面决策与选项记录.md)）。
- **待决问题已收口**：TASK-0138 任务清单 §3（G-ALPHA3）与 §8 的 D-2 问“门禁如何计这两套（known-unsupported 集合还是全绿后才发）”；本任务按维护者裁决选择“从 rc.1 门禁执行清单排除”，并保留书面登记，不是删除、改名、放宽断言或静默 skip。

### 1.2 实现位置与行为

| 位置 | 内容 |
| --- | --- |
| `scripts/verify-gate.mjs` `EXCLUDED_SUITES` | 唯一定义处：恰好两个套件名，注释写明裁决、依据、影响面与撤销条件 |
| `scripts/verify-gate.mjs` 全量套件步骤 | 把登记清单经 `DSH_OPS_EXCLUDE_SUITES` 交给 runner；JSON 结果新增 `excludedSuites`，summary 单列 `registered exclusions (not executed, not passed)` |
| `test/run.mjs` | 读取 `DSH_OPS_EXCLUDE_SUITES`；命中套件**不选择、不执行**，输出 `--- <suite> skipped (registered exclusion: outside the supported host surface, TASK-0143)`，并计入 summary 的 skipped |
| `npm test` / `npm run verify` | 不设置该变量，仍执行全部 306 套（含这两套）；排除只属于发布门禁口径 |

计数口径：门禁的发现总数断言仍是 **306**（304 套执行 + 2 套登记排除）；无失败的门禁读数要求 `passed + skipped` 等于 306。两套永远不计入 `passed`；`suitesSkipped` 会列出它们，`excludedSuites` 单列登记清单。

### 1.3 门禁如何防止“悄悄转绿”

`scripts/verify-gate.mjs` 对登记排除新增三项断言，任一不成立即门禁失败：

1. **文件仍在盘**：`test/<name>.test.mjs` 必须存在；删除或改名 → `registered exclusion(s) missing from test/: …`。
2. **没有被执行**：runner 输出中不得出现 `=== <name>.test.mjs (` 执行块；若被实际执行 → `registered exclusion(s) were executed: …`。
3. **发现总数不变**：无失败的门禁读数中，`passed + skipped` 必须等于 `test/*.test.mjs` 文件数（306）；runner 静默少收集任何套件都会失败。

此外，平台允许的 skip 与登记排除在常量与打印上分开（`ALLOWED_SKIPS` / `EXTERNAL_SUITE_DEPS` / `EXCLUDED_SUITES`），登记排除不会给其它“未知 skip”开口子。

### 1.4 验收证据（本任务实测）

| 项 | 命令/方法 | 结果 |
| --- | --- | --- |
| 套件文件数 | `git ls-files 'test/*.test.mjs'` 计数 | **306**，两套文件仍在 |
| 门禁自检 | `node test/run.mjs verify-gate` | **exit 0**：`dsh-ops verify-gate: all 1 checks passed` |
| runner 自检 | `node test/run.mjs suite-runner` | **exit 0**：`dsh-ops suite-runner: all 8 checks passed` |
| 不设变量仍收集两套 | `node test/run.mjs alpha3` | **exit 1**（符合登记）：`1 of 6`、`2 of 6`，`2 of 2 suite(s) failed` — 文件未被删除，默认全量仍执行 |
| 排除变量生效 | `DSH_OPS_EXCLUDE_SUITES=alpha3-tools-compat,alpha3-publication-compat node test/run.mjs alpha3` | **exit 1**：两条 `--- … skipped (registered exclusion …)`，随后 `no suites matched`（两套均未被选中执行） |
| 计数口径 | `DSH_OPS_EXCLUDE_SUITES=… node test/run.mjs -compat` | **exit 0**：`1 suite(s) passed, 2 skipped`（命中 3 套，2 套登记排除） |
| 门禁判定（模拟 runner） | 以 stub 子进程模拟“304 passed + 2 skipped”的 runner 输出 | **exit 0**，`failures` 为空，JSON `excludedSuites` 为两项 |
| 门禁防执行（模拟 runner） | 同上前提但在输出中加入 `=== alpha3-tools-compat.test.mjs (0.4s)` | **exit 1**：`registered exclusion(s) were executed: alpha3-tools-compat` |
| 语法 | `node --check scripts/verify-gate.mjs`、`node --check test/run.mjs` | 均 exit 0 |

说明：`test/verify-gate.test.mjs` 自身用 stub 把 runner 输出固定为“306 套全部通过”，因此上面第 7–8 行的模拟器用于验证登记分支本身；该自检套件（exit 0）同时证明既有门禁判定未被改坏。模拟器与日志放在任务临时目录，不入库。

### 1.5 撤销条件

只有在维护者**新的范围决定**把 `0.2.3-alpha.3`（或对应宿主版本）重新放回支持面时，才允许从 `EXCLUDED_SUITES` 删除条目并恢复门禁执行；届时必须同时恢复真实宿主复验（TASK-0133 §4 已说明本仓库当前没有真实 alpha.3 宿主证据）。

## 2. settings-wizard 符号链接检查：环境限制登记

### 2.1 事实（本任务复验）

| 项 | 结果 |
| --- | --- |
| 门禁读数 | `node test/run.mjs settings-wizard`：**16/17**，`1 of 17 check(s) failed` |
| 失败检查 | `a symlinked directory cannot carry the write outside the DSH home`，`Error: EPERM: operation not permitted, symlink …` |
| 会话权限 | `whoami /groups`：`Medium Mandatory Level`；`whoami /priv` 无 `SeCreateSymbolicLinkPrivilege`；`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock\AllowDevelopmentWithoutDevLicense` 未设置（未启用 Developer Mode） |
| 路径长度 | TASK-0138 §7.4 已在短临时根复跑：仍 **16/17**、同样 `EPERM`，排除路径长度因素 |

### 2.2 口径

- **断言、超时、套件内容零改动**；不把 16/17 记为通过，也不把该失败从门禁计数中扣除。
- 该失败检查属**环境能力缺失**（需要 `SeCreateSymbolicLinkPrivilege` 或 Developer Mode），不是源码回归；在具备该能力的会话重跑预期达到 17/17。
- 登记位置：本文件 §2；[TASK-0133 登记文档 §7](TASK-0133-alpha.3不支持面登记与复核证据.md)；`docs/CHANGELOG.md` `## [Unreleased]` 既有环境限制条目（2026-12-14 之前写入，本任务不重复新增）。

### 2.3 撤销条件

在启用 Developer Mode 或提权（具备符号链接创建权限）的会话中重跑 `node test/run.mjs settings-wizard` 达到 **17/17** 后，删除本条环境限制登记；若届时仍需要在无该能力的会话保留覆盖，必须另立测试设计任务并证明不弱化“符号链接不能把写带出 DSH home”的原断言。

## 3. TASK-0129 五套 W-R3：失败但书面豁免（rc.1 追加裁决）

### 3.1 裁决与依据

- **时间**：2026-12-14。TASK-0129 §3.2.1 的 A 案（逐套书面豁免）已经维护者批准，批准硬条件为每套同时具备 ①断言字面未动的证据 ②不可达/自激的实测证据（探针输出原文）③豁免理由 ④撤销条件；本任务收到的 **rc.1 追加裁决**明确：这 5 套在 rc.1 发布门禁中保持“失败但书面豁免”口径。
- **依据**：TASK-0129 §3.2.1（逐套四要素与撤销条件）、§3.4（后续专项 T-A…T-E 边界）；TASK-0138 §4 确认本轮数值与既有豁免记录一致，不重复拆单。
- **不新增代码改动**：门禁仍执行这 5 套、仍按失败计数；本任务不为它们改 gate 脚本、测试或断言。

### 3.2 逐套口径

| 套件 | 本轮数值 | 首错锚点 | 豁免/专项 | 撤销条件（TASK-0129 §3.2.1 原文摘要） |
| --- | --- | --- | --- | --- |
| `modes` | 12 项中 4 项失败（8/12 通过；TASK-0129 记 4/12 失败） | `test/modes.test.mjs:131` `conditional counterpart retains official visibility`；另三处 30s `waiting for {,cordis ,standard }mode applied` | 豁免 1 / T-A“0.3 第三态遮罩模型” | 宿主提供“已注册未准入”第三态读面或等价机制，且本仓库完成 `setHosts` 遮罩改造后，删除豁免并恢复 `:131` 与三处等待（原断言、原超时不变） |
| `tool-change-scopes` | 0/1 通过 | `test/tool-change-scopes.test.mjs:75` `only an actual resolve pays its admission probe` | 豁免 2 / T-B“每 resolve 一次的准入探针” | 宿主提供可按 scope 计数的等价准入 reader，或 OPS 实现“一次 resolve 一次探针”，使 `:75` 在不改断言与超时的前提下通过 |
| `native-guidance` | 3/4 通过 | `test/native-guidance.test.mjs:76` `keep = true` 后官方工具未回归 | 豁免 3 / T-C“keepOfficial 物化解闭环” | 实现幂等的“解除遮罩”闭环后，在 `:76` 原样断言下复现绿 |
| `publication-reentry-rows` | 9/10 通过 | `test/publication-reentry-rows.test.mjs:95` 缺 `registry publication recovered` 日志 | 豁免 4 / T-D“重入队列忙时唤醒” | 重入队列在忙时提交下稳定唤醒且不自激，探针改走 `publicationRegistration()` 后该行产生一次恢复日志 |
| `mount` | 53/54 通过 | `test/mount.test.mjs:92` 纯 PTC scope 5s 等不到 `ops_batch`/`ops_result` | 豁免 5 / T-E“PTC 条件发布准入” | 纯 PTC scope 在 `agent/created` 后稳定出现 `ops_batch`/`ops_result`（`scopedToolNames` 原样断言通过） |

### 3.3 边界

- 5 套仍按失败计入门禁；**不计通过**，不得在发布材料里写成绿。
- 断言、超时、检查数均未动；后续任一专项完成时按上表撤销条件恢复执行，并重跑对应套件与 `ptc`/`publication-*` 邻接套件（TASK-0129 §3.4）。
- 本任务只登记 rc.1 的接受口径；不承接 T-A…T-E 的实现。

## 4. 门禁计数汇总

| 输入 | 门禁行为 | 是否计入 passed | 出现位置 |
| --- | --- | --- | --- |
| 正常执行并通过的套件 | 执行，exit 0 | 是 | `suitesPassed` |
| 平台/外部检出允许的 skip | 不执行/自 skip，登记 | 否 | `suitesSkipped` + `allowedSkips`/`EXTERNAL_SUITE_DEPS` |
| 登记排除（alpha.3 两套） | 不执行，runner 报 skipped | 否 | `excludedSuites` + `suitesSkipped` |
| 环境限制（`settings-wizard`） | 执行并按失败计 | 否 | `suitesFailed` |
| W-R3 书面豁免（5 套） | 执行并按失败计 | 否 | `suitesFailed` |
| 其它任何失败 | 执行并按失败计 | 否 | `suitesFailed`（门禁红） |

门禁的 `gate green` 仍要求 `failures` 为空，因此本口径不会把 §2/§3 的失败伪装成通过；发布签收需按本文件读取这些已知项。

## 5. 未完成项与残余风险

1. **未运行 306 套全量门禁**：本任务只做定向验证（门禁自检、runner 自检、两套 alpha.3 的“有/无排除变量”行为、`settings-wizard` 复跑、静态门禁）。全量门禁的红面至少包含 §2/§3 的登记项，可能还有其它存量失败，须在 rc.1 发布判定时逐项对读，不能把本文件当作“全绿”证据。
2. **排除的已知代价**：alpha.3 方言行为在 rc.1 门禁中没有任何执行证据；这是排除口径的代价，登记与注释是为了让后来者可复核地恢复，而不是遗忘。
3. **排除机制依赖 runner 读变量**：门禁用“文件必须在盘 + 不得出现执行块 + 发现总数 306”三项断言约束；若未来有人把 `DSH_OPS_EXCLUDE_SUITES` 从 runner 删除，两套会重新执行并按预期失败，门禁变红——不会被静默吞掉。
4. **门禁自检的 stub 限制**：`test/verify-gate.test.mjs` 把 runner 输出固定为“306 套全部通过”，因此门禁对“runner 是否真的报告了 2 个 skipped”不做硬断言（模拟器实测该分支正常；见 §1.4）。登记排除的强约束仍是 1.3 节三项。
5. **未合并、未 push**：改动在 `task/task-0143` worktree 内；验收以提交后 `git status` 干净为准。

## 6. 复核入口

```powershell
# 口径定义（唯一来源）
Select-String -Path scripts\verify-gate.mjs -Pattern 'EXCLUDED_SUITES|DSH_OPS_EXCLUDE_SUITES|excludedSuites'
Select-String -Path test\run.mjs -Pattern 'DSH_OPS_EXCLUDE_SUITES|registered exclusion'

# 清单未变
(git ls-files 'test/*.test.mjs').Count            # 306
git diff --stat -- test/alpha3-tools-compat.test.mjs test/alpha3-publication-compat.test.mjs test/settings-wizard.test.mjs   # 空

# 门禁/runner 自检
node test/run.mjs verify-gate                     # exit 0，all 1 checks passed
node test/run.mjs suite-runner                    # exit 0，all 8 checks passed

# 排除行为
node test/run.mjs alpha3                          # exit 1：1/6、2/6（默认全量仍执行）
$env:DSH_OPS_EXCLUDE_SUITES='alpha3-tools-compat,alpha3-publication-compat'
node test/run.mjs alpha3                          # exit 1：两条 skipped + no suites matched
node test/run.mjs -compat                         # exit 0：1 suite(s) passed, 2 skipped
Remove-Item Env:DSH_OPS_EXCLUDE_SUITES

# 环境限制
node test/run.mjs settings-wizard                 # exit 1：16/17，EPERM symlink
whoami /priv | Select-String SeCreateSymbolicLinkPrivilege   # 无输出

# 静态门禁
node scripts/check-file-size.mjs                  # exit 0
node scripts/validate-manifest.mjs                # exit 0
```

本地自检所需的已 staged Niubash 载荷与 `runtime/` 是 gitignored 构建产物；本任务从同一来源的冻结载荷复制后通过 `verifyNiubashTree` 校验，仅用于让 `test/verify-gate.test.mjs` 在本机可运行，不随提交入库。
