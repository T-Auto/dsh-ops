# TASK-0109 settings-wizard 复跑与阻塞记录

> 范围：在符号链接能力检测之后复跑 `node test/run.mjs settings-wizard`，逐项记录结果、退出码与阻塞归因；不以 skip 掩盖，不改测试断言。
>
> 基线：`main @ 734c94011e3b34bf6d1f435e91c594ebd7abf15e`，工作树 `D:\dsh-workstation\data\workstation\worktrees\TASK-0109`。
>
> 能力检测与授权记录：[TASK-0109-符号链接能力检测与授权记录.md](TASK-0109-符号链接能力检测与授权记录.md)。

## 1. 复跑环境与准备

| 项 | 值 |
| --- | --- |
| 时间 | `2026-12-13T23:31+08:00` |
| 系统 | Windows 10 家庭中文版 `10.0.19045` |
| Node / npm | `v24.22.1` / `11.19.1` |
| 基线提交 | `734c94011e3b34bf6d1f435e91c594ebd7abf15e` |
| 工作树状态 | 复跑前 `git status --short` 为空 |
| 依赖 | `npm ci --ignore-scripts`（exit 0） |
| 构建 | `npm run build`（exit 0）：`bundled 13 browser modules (114646 bytes)`、`generated PTC declarations for 18 capabilities (124326 bytes)`、`compiled src/ to lib/ and copied 60 assets` |

## 2. 复跑命令与退出码

```console
PS> node test/run.mjs settings-wizard
dsh-ops test: 2 suites, 16 worker(s); exclusive suites run afterwards
...
dsh-ops test: 1 of 2 suite(s) failed in 1s
（exit 1）
```

| 套件 | 退出码 | 结果 |
| --- | --- | --- |
| `settings-wizard.test.mjs` | 1 | **16 / 17 通过，1 项失败**（符号链接用例） |
| `settings-wizard-ui.test.mjs` | 0 | **5 / 5 通过** |
| `test/run.mjs` 汇总 | 1 | `1 of 2 suite(s) failed` |

本次复跑**不是** skip：两个套件都真实执行，`settings-wizard` 由自身断言/夹具失败，runner 计为失败。

## 3. `settings-wizard.test.mjs` 逐项结果

| # | 检查项 | 结果 |
| --- | --- | --- |
| 1 | wizard RPCs accept zero, one and one argument without a caller signal | ok |
| 2 | registry failures stop the wizard before a model call | ok |
| 3 | the dropdown lists every route the host offers and the row catalog path | ok |
| 4 | legacy enumerates the profile and writes a validated catalog | ok |
| 5 | alpha3 enumerates the profile and writes a validated catalog | ok |
| 6 | v030 enumerates the profile and writes a validated catalog | ok |
| 7 | a second identical run reports unchanged and does not rewrite the file | ok |
| 8 | a failed call, an unusable answer and a missing tool list all write nothing | ok |
| 9 | a catalog path that would escape the DSH home is refused before any model call | ok |
| 10 | an unconfigured row gets the default catalog and the setting that reads it | ok |
| 11 | an id the bundled catalog already uses is refused instead of written | ok |
| 12 | a second click during a run is refused instead of racing the same document | ok |
| 13 | a symlinked directory cannot carry the write outside the DSH home | **FAIL（EPERM）** |
| 14 | a row that cannot be configured reports it instead of claiming a clean write | ok |
| 15 | a stream that never ends still returns instead of holding the card | ok |
| 16 | the host services are reached through context.get, not only through injected hooks | ok |
| 17 | a route the host does not offer is refused before anything is streamed | ok |

套件汇总行：

```text
dsh-ops settings-wizard: 1 of 17 check(s) failed
```

## 4. `settings-wizard-ui.test.mjs` 逐项结果

| # | 检查项 | 结果 |
| --- | --- | --- |
| 1 | the card preselects the remembered route and runs only the chosen one | ok |
| 2 | a failed run reports the host text and an empty catalog disables the button | ok |
| 3 | a second click while the first run is pending does not spend the quota twice | ok |
| 4 | every wizard string the card needs exists in both dictionaries | ok |
| 5 | a failed run that also refused entries stays a failure, and a finished run re-reads the row | ok |

套件汇总行：

```text
dsh-ops settings-wizard-ui: all 5 checks passed
```

## 5. 失败详情与归因

原始输出（节选；临时 home 路径为本次复跑随机生成，长行按显示宽度换行）：

```text
  FAIL a symlinked directory cannot carry the write outside the DSH home
       Error: EPERM: operation not permitted, symlink
       'C:\Users\Nicholas023\AppData\Local\Temp\dsh-ops-test-home-Qbllvc\wizard-symlink-PsgaNi\outside'
       -> 'C:\Users\Nicholas023\AppData\Local\Temp\dsh-ops-test-home-Qbllvc\wizard-symlink-PsgaNi\home\nested'
           at Object.symlinkSync (node:fs:1937:11)
           at file:///D:/dsh-workstation/data/workstation/worktrees/TASK-0109/test/settings-wizard.test.mjs:212:6
           at withTempDir (file:///D:/dsh-workstation/data/workstation/worktrees/TASK-0109/test/lib/harness.mjs:116:18)
           at file:///D:/dsh-workstation/data/workstation/worktrees/TASK-0109/test/settings-wizard.test.mjs:208:87
           at test (file:///D:/dsh-workstation/data/workstation/worktrees/TASK-0109/test/lib/harness.mjs:80:11)
           at file:///D:/dsh-workstation/data/workstation/worktrees/TASK-0109/test/settings-wizard.test.mjs:208:7
```

归因链：

1. 失败点是夹具建立阶段：`test/settings-wizard.test.mjs:212` 的 `fs.symlinkSync(outside, home/nested, 'dir')`，**不是** `WizardActions` 的 containment 逻辑。
2. 错误码 `EPERM`（Node `errno=-4048`）表示进程没有创建符号链接的特权；与本机 `whoami /priv` 缺少 `SeCreateSymbolicLinkPrivilege`、Developer Mode 关闭一致（检测记录见配套文档 §3–§4）。
3. 不是本任务引入的回归：该用例在 `e2f3d60e`（向导功能）引入时就已存在；`aa5a70f3`（移植 #1152）的提交说明已记录同一 `EPERM` 在该提交与未改动的基线上都失败，`docs/TASK-0100-集成核对.md`、`docs/TASK-0103-全量测试逐套归因.md`（归为环境/依赖缺失，B0.4 符号链接权限）、`docs/TASK-0105-剩余未合入项与阻塞清单.md` 均有记录。
4. 不是 skip：该套件没有能力 skip 分支，测试如实失败；本任务**未**添加 `note:`/skip，也未修改断言或超时。
5. 其余 16 项与 UI 5 项真实执行并通过，说明向导的生产逻辑在本基线无回归。

## 6. 阻塞记录

| 项 | 内容 |
| --- | --- |
| 阻塞事实 | 测试进程无法创建目录符号链接（`EPERM`），`settings-wizard` 的 1 个用例只能停在夹具阶段 |
| 阻塞范围 | 仅 `settings-wizard.test.mjs` 第 13 项；同套其余 16 项与 `settings-wizard-ui` 5 项不受影响 |
| 根因 | 当前账户令牌无 `SeCreateSymbolicLinkPrivilege`，Developer Mode 关闭；授权需要管理员（`HKLM` 写入 `Access is denied.`，UAC 需交互同意） |
| 所需操作 | 由管理员执行配套文档 §5 的方案 A（推荐，立即生效、可逆）或 B（仅授该账户，需重新登录）；或方案 C 在提升会话中跑门禁 |
| 解除判据 | 能力探针输出 `SYMLINK_OK`；`node test/run.mjs settings-wizard` exit 0，`settings-wizard` 17/17、`settings-wizard-ui` 5/5 |
| 当前是否可达 | **不可达**：本执行会话无管理员权限，任务边界要求如实记录、不绕过 |

配套文档给出的回退命令均为单值/单权限项操作：方案 A 删除 `AllowDevelopmentWithoutDevLicense` 值即恢复原状，方案 B 移除账户 SID 后重放策略或从导出件恢复。

## 7. 复现命令

```console
npm ci --ignore-scripts
npm run build
node test/run.mjs settings-wizard
```

- 当前环境（无符号链接能力）预期：exit 1，`settings-wizard` 16/17，失败项为 `a symlinked directory cannot carry the write outside the DSH home`，错误 `EPERM`。
- 授权后预期：exit 0，`settings-wizard` 17/17、`settings-wizard-ui` 5/5。

## 8. 本次改动清单

- 只新增文档：本文件与 [TASK-0109-符号链接能力检测与授权记录.md](TASK-0109-符号链接能力检测与授权记录.md)。
- `test/`、`src/` 无改动（`git diff --stat HEAD -- test/ src/` 为空）；`npm ci` 与 `npm run build` 的产物（`node_modules/`、`lib/`）均为 gitignore。
- 未 push、未合并、未修改任务书。
