# TASK-0127 W-R1 声明矩阵测试同步（rc.1）：修复证据

TASK-0127 · W-R1 · 2026-12-14 · 基线 `main @ e55a46027f4db0910e58834034c420aad5809a68`（含 TASK-0126 的 rc.1 依赖切换）。

本记录只覆盖 TASK-0126 归因报告 §5.3 点名的两套声明面新增失败：`host-metadata` 的 Cordis 版本矩阵与 `integration-host-floor` 的 supported/unsupported 清单。`package.json` 声明、生产代码、其它测试与超时均未改动。

## 0. 结论摘要

| 项 | 同步前（基线） | 同步后（实测） |
| --- | --- | --- |
| `node test/run.mjs host-metadata` | **exit 1**，`1 of 4 check(s) failed`，首错 `test/host-metadata.test.mjs:24`（Cordis peer 字符串少 `\|\| ~4.2.0`） | **exit 0**，`all 4 checks passed` |
| `node test/run.mjs integration-host-floor` | **exit 1**，`1 of 22 check(s) failed`，首错 `test/integration-host-floor.test.mjs:51`（`0.3.0-rc.1` 已被声明接受，但仍在 unsupported 列表） | **exit 0**，`all 22 checks passed` |
| `node scripts/validate-manifest.mjs` | exit 0，`all 105 checks passed`（矩阵已由 TASK-0126 同步，本轮未改） | **exit 0**，`all 105 checks passed` |
| `package.json` 声明 | 基线即 `engines.dsh`/DSH peer 含 `0.3.0-rc.1`，Cordis peer 含 `~4.2.0`，devDependency `4.2.0` | **与基线逐字节相同**（`git diff e55a4602 -- package.json` 为空） |
| 断言数量 | `host-metadata` 第一条 check 内 41 条断言（含 2 条声明一致性断言）；`integration-host-floor` 18 个版本用例（8 接受 + 10 拒绝）、22 checks | **未缩水**：`host-metadata` 42 条（+1）；`integration-host-floor` 18 个版本用例（9 接受 + 9 拒绝）、22 checks |
| 被测边界 | 声明接受 `0.3.0-rc.1`、Cordis 4.2.0 稳定线，测试仍按 alpha.1/alpha.4 时代期望 | 声明与测试一致：仍拒绝 `0.2.3-0`、`0.3.0-0`、`0.3.0-alpha.0/2`、`0.3.0`、`4.2.0-alpha.3/beta/rc`，仍接受 0.2.x 线、`0.3.0-alpha.1`、`0.3.0-rc.1` |
| 代码提交 | — | `bd09ac57 test(host-metadata,integration-host-floor): sync the declaration matrix to rc.1`（2 文件，+14/−5） |
| 工作树 | — | 代码提交后 `git status --short` 仅剩本记录（随后单独 docs 提交）；不合并、不 push |

## 1. 事实底座

TASK-0126 报告 §5.3 把两套失败归因为“声明切换 × 未改断言”，并明确 W-R1 的修复面：

| 套件 | §5.3 首错记录 | 本任务落点 |
| --- | --- | --- |
| `host-metadata` | `test/host-metadata.test.mjs:24`：peer Cordis 字符串实际多 `\|\| ~4.2.0`；同一 `test` 内还有 devDependency 期望 `4.2.0-alpha.4`（实际 `4.2.0`）、`semver.satisfies('4.2.0'/'4.2.1')` 期望 `false`（实际 `true`）三处 | 同步 Cordis 三条断言并补注释；DSH 0.2.x 矩阵不动 |
| `integration-host-floor` | `test/integration-host-floor.test.mjs:51`：`0.3.0-rc.1` 的 `allowed=true` 但 `supported` 不含它，且它被列在第 46 行 unsupported | 把 `0.3.0-rc.1` 从 unsupported 移入 supported 并补注释；其余 17 个版本用例不动 |

## 2. 改动内容

### 2.1 `test/host-metadata.test.mjs`

| 断言 | 同步前 | 同步后 |
| --- | --- | --- |
| Cordis peer 字符串 | `~4.1.0 \|\| 4.2.0-alpha.1 \|\| 4.2.0-alpha.2 \|\| 4.2.0-alpha.4` | `~4.1.0 \|\| 4.2.0-alpha.1 \|\| 4.2.0-alpha.2 \|\| 4.2.0-alpha.4 \|\| ~4.2.0` |
| Cordis devDependency | `4.2.0-alpha.4` | `4.2.0` |
| 接受列表 | `4.1.0`、`4.1.9`、`4.2.0-alpha.1`、`4.2.0-alpha.2` | 同左，另加稳定线 `4.2.0`、`4.2.1` |
| 拒绝列表 | `4.2.0-alpha.3`、`4.2.0-beta.1`、`4.2.0-rc.1`、`4.2.0`、`4.2.1` | `4.2.0-alpha.3`、`4.2.0-beta.1`、`4.2.0-rc.1`、`4.3.0`（`4.2.0`/`4.2.1` 已按新声明移出拒绝面；新增 `~4.2.0` 上界外版本 `4.3.0` 的拒绝） |
| 注释 | 无 Cordis 线说明 | 新增 4 行注释：rc.1 宿主树把 Cordis 家族切到稳定 4.2.0 线，peer 因此接受整条 4.2 patch 线；alpha.1/alpha.2/alpha.4 仍按名保留给旧宿主，alpha.3/beta/rc 不在任何一段 |

DSH 的 `engines.dsh`/peer 双范围循环（0.2.x 接受项 7 + 拒绝项 7）未改。

### 2.2 `test/integration-host-floor.test.mjs`

| 列表 | 同步前 | 同步后 |
| --- | --- | --- |
| `supported` | 8 项：0.2.x 线 6 项 + `0.3.0-alpha.1` + `0.3.0-alpha.1+build.42` | 9 项：同左 + `0.3.0-rc.1` |
| `unsupported` | 10 项：含 `0.3.0-rc.1` | 9 项：移除 `0.3.0-rc.1`；`0.2.1`、`0.2.2-rc.0+build.42`、`0.3.0-0`、`0.3.0-alpha.0`、`0.3.0-alpha.2`、`0.3.0`、`0.3.0+build.42`、`0.3.1`、`1.0.0` 全部保留 |
| 注释 | 无 | 新增 3 行注释：清单镜像 `engines.dsh` 在宿主同参（`includePrerelease: true`）下的边界，rc.1 切换加入了 `0.3.0-rc.1` 段，`0.3.0-0`/`0.3.0-alpha.0/2`/`0.3.0` 仍拒绝 |

## 3. 声明一致性（静态判定）

`package.json` 未改，实际声明为：

```text
engines.dsh = peerDependencies["@deepseek-ai/dsh"]
            = >=0.2.2-rc.1 <0.2.3-0 || >0.2.3-0 <0.3.0-0 || 0.3.0-alpha.1 || 0.3.0-rc.1
peerDependencies["@deepseek-ai/cordis"]
            = ~4.1.0 || 4.2.0-alpha.1 || 4.2.0-alpha.2 || 4.2.0-alpha.4 || ~4.2.0
devDependencies["@deepseek-ai/cordis"] = 4.2.0
```

用 locked `semver@7.8.6` 按宿主同参逐项计算（`semver.satisfies(version, range, { includePrerelease: true })`）：

| 消费方 | 接受项 | 拒绝项 | 与新声明的静态偏差 |
| --- | :---: | :---: | :---: |
| `test/host-metadata.test.mjs` Cordis 矩阵 | 6（4.1.0、4.1.9、4.2.0-alpha.1、4.2.0-alpha.2、4.2.0、4.2.1） | 4（4.2.0-alpha.3、4.2.0-beta.1、4.2.0-rc.1、4.3.0） | 0 |
| `test/host-metadata.test.mjs` DSH 矩阵（未改） | 7（0.2.x 线） | 7（含 `0.2.3-0`、`0.3.0`） | 0 |
| `test/integration-host-floor.test.mjs` | 9（0.2.x 线 6 + alpha.1×2 + `0.3.0-rc.1`） | 9（含 `0.3.0-0`、`0.3.0-alpha.0/2`、`0.3.0`、`0.3.0+build.42`、`0.3.1`、`1.0.0`） | 0 |
| `scripts/validate-manifest.mjs`（TASK-0126 已同步，未改） | 10（0.2.x 线 8 + alpha.1 + rc.1） | 12 | 0 |

静态复现（worktree 根目录，纯计算，不启动套件）：

```js
import fs from 'node:fs'
import semver from 'semver'
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const cordis = pkg.peerDependencies['@deepseek-ai/cordis']
const dsh = pkg.engines.dsh
const okDsh = v => semver.satisfies(v, dsh, { includePrerelease: true }) === true
for (const v of ['4.1.0', '4.1.9', '4.2.0-alpha.1', '4.2.0-alpha.2', '4.2.0', '4.2.1']) console.log('cordis accept', v, semver.satisfies(v, cordis))
for (const v of ['4.2.0-alpha.3', '4.2.0-beta.1', '4.2.0-rc.1', '4.3.0']) console.log('cordis reject', v, semver.satisfies(v, cordis))
for (const v of ['0.2.2-rc.1', '0.2.2', '0.2.3-alpha.2', '0.2.3-alpha.3', '0.2.3', '0.2.99-beta.2', '0.3.0-alpha.1', '0.3.0-alpha.1+build.42', '0.3.0-rc.1']) console.log('dsh accept', v, okDsh(v))
for (const v of ['0.2.1', '0.2.2-rc.0+build.42', '0.3.0-0', '0.3.0-alpha.0', '0.3.0-alpha.2', '0.3.0', '0.3.0+build.42', '0.3.1', '1.0.0']) console.log('dsh reject', v, !okDsh(v))
```

关键边界结论：`0.3.0-rc.1+build.42` 也能通过（build 元数据不参与判定），但本任务按 §5.3 只移动报告点名的 `0.3.0-rc.1` 一项，未扩大用例集合。

## 4. 实测记录

环境：任务 worktree `D:\dsh-workstation\data\workstation\worktrees\TASK-0127`（分支 `task/task-0127`）；Windows 10 19045；Node `v24.22.1`；npm `11.19.1`；semver `7.8.6`。`npm ci --ignore-scripts` 与 `node scripts/build.mjs` 均 exit 0（构建仅用于生成被套件导入的 `lib/`，未改源码）。

隔离前置：任务命令的 `TEMP`/`TMP` 与 npm cache 指向 `D:\dsh-workstation\data\workstation\temp\TASK-0127\`；每个套件由 `test/run.mjs` 在 `TEMP` 下创建一次性 `DSH_HOME`。该任务专属 temp 根先对当前用户授予完全控制（`icacls <root> /grant *<SID>:(OI)(CI)F`），否则套件夹具的 `icacls /setowner` 在 D: 盘继承 ACL 下返回 exit 5（`Access is denied`），`integration-host-floor` 会因夹具错误而不是断言失败全红；这是运行环境前置，不是代码改动。

| 命令 | 同步前 | 同步后 |
| --- | --- | --- |
| `node test/run.mjs host-metadata` | **exit 1**：`FAIL explicit host compatibility is consistent and bounded (0.3.0-rc.1)`；`AssertionError` actual `'~4.1.0 \|\| 4.2.0-alpha.1 \|\| 4.2.0-alpha.2 \|\| 4.2.0-alpha.4 \|\| ~4.2.0'` vs expected（无 `\|\| ~4.2.0`），`test/host-metadata.test.mjs:24:10`；`1 of 4 check(s) failed` | **exit 0**：4 项全 `ok`（含 `explicit host compatibility … (0.3.0-rc.1)`），`dsh-ops host-metadata: all 4 checks passed` |
| `node test/run.mjs integration-host-floor` | **exit 1**：`FAIL activation matches DSH preflight for 0.3.0-rc.1`；`true !== false`，`test/integration-host-floor.test.mjs:51:14`；`1 of 22 check(s) failed` | **exit 0**：22 项全 `ok`（含 `activation matches DSH preflight for 0.3.0-rc.1`），`dsh-ops integration-host-floor: all 22 checks passed` |
| `node scripts/validate-manifest.mjs` | 未在本任务重跑；基线仓库中该门禁矩阵已由 TASK-0126 同步（`temp/TASK-0126/logs-manifest.log`：`all 105 checks passed`） | **exit 0**：`validate-manifest: all 105 checks passed`（检查数未变） |

原始日志（任务专属 temp，未入库）：`logs/before-host-metadata.log`、`logs/before-integration-host-floor.log`、`logs/after-host-metadata.log`、`logs/after-integration-host-floor.log`、`logs/after-validate-manifest.log`（目录 `D:\dsh-workstation\data\workstation\temp\TASK-0127\`）。

## 5. 断言强度与约束遵守

- 未弱化断言：`host-metadata` 的拒绝面保留了 `4.2.0-alpha.3`、`4.2.0-beta.1`、`4.2.0-rc.1`，并新增 `4.3.0` 上界拒绝；`integration-host-floor` 的 unsupported 9 项全部保留，`0.3.0-rc.1` 只是按声明从拒绝面移入接受面。
- 数量不缩水：`host-metadata` 第一条 check 内断言 41 → 42（Cordis 段 11 → 12，DSH 段 28 与 2 条声明一致性断言不变）；`integration-host-floor` 版本用例 18 → 18、套件 checks 22 → 22。
- 未改超时（仍用 `test/run.mjs` 默认 120s/300s），未使用任何 skip/跳过开关。
- 仅两个测试文件的版本矩阵与注释改动；`package.json`、`package-lock.json`、`scripts/`、`src/`、`native/`、其它 `test/**` 全部未动（代码提交 `bd09ac57` 的 2 文件 +14/−5 可复核）。
- 全程在任务 worktree 内完成，未合并、未 push；命令未向 `C:\Users\Nicholas023` 主动写入任务数据（TEMP/npm cache/DSH_HOME 均指向上述任务专属目录）。
- 未执行：`npm run verify`、`npx tsc -p . --noEmit`、`cargo test`、`npm run build:ptc`、`node scripts/verify-gate.mjs --skip-install`（本任务交付物只要求两套 + `validate-manifest`；发布门禁仍按 TASK-0126 §6 留给后续波次）。

## 6. 可复核性

| 项 | 位置 |
| --- | --- |
| 基线 | `git rev-parse HEAD` = `e55a46027f4db0910e58834034c420aad5809a68`；开工 `git status --short` 为空 |
| 代码提交 | `bd09ac57`：`test/host-metadata.test.mjs`、`test/integration-host-floor.test.mjs`（+14/−5） |
| 本记录 | 单独 docs 提交，不改代码 |
| 复跑命令 | `node test/run.mjs host-metadata`、`node test/run.mjs integration-host-floor`、`node scripts/validate-manifest.mjs` |
| 结果 | exit 0 / exit 0 / exit 0；4/4、22/22、105/105 |
