# TASK-0126 rc.1 依赖切换与全量回归归因报告

> 任务：TASK-0126 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0126` ｜ 基线：`main @ dfca5fb63c063c068970732c29d17f54840455e8`（开工时 `git status --porcelain` 为空，且相对 `3152ea4f` 只多 TASK-0124/0125 文档）。
>
> 事实底座：[TASK-0125 rc.1 差异扫描](TASK-0125-rc.1差异扫描.md)。对照基线：[TASK-0124 最终全量验收报告](TASK-0124-最终全量验收报告.md) §4.2 的 55 套失败与 §5.2 的计数，以及 [TASK-0124 发布判定与 rc.1 交接](TASK-0124-发布判定与rc1交接.md)。
>
> 边界：**本任务只做依赖切换与归因，不修任何失败、不改 `test/**` 中的任何断言、不延长任何超时、不改 `src/**`、不 push、不合并。** 文中的“转绿”只描述本轮测量结果，不当作已修复能力。

## 0. 结论摘要

| # | 结论 | 依据 |
| --- | --- | --- |
| 1 | **依赖切换完成且逐包有据**：32 个 `@deepseek-ai/dsh-*` 全部 `0.3.0-alpha.1 → 0.3.0-rc.1`，Cordis 生态 6 包换成 rc.1 配套稳定版（`cordis 4.2.0`、`cordis-plugin-* 1.2.0`、`cosmokit 1.10.0`、`schemastery 3.20.0`）；`package.json` 与 `package-lock.json` 38/38 声明版本一致，锁内包集合**新增 0、删除 0**。 | §2.1、§2.2、§2.3 |
| 2 | **没有引入扫描之外的升级**：全量重新解析时 4 个非 DSH 传递包出现范围漂移，已回退为 alpha.1 锁文件版本（`@eslint-community/regexpp 4.12.2`、`acorn 8.19.0`、`csstype 3.2.3`、`ws 8.22.1`），锁差异只剩 70 个 DSH 包、6 个 Cordis 家族包与根清单元数据。 | §2.2 |
| 3 | **rewind 结论明确、无需迁移**：`src/`、`package.json`、`package-lock.json`、`dsh-plugin.json`、`cordis.patch.yml`、`bin/`、`scripts/`、`test/`、`prompts/`、`presets/`、`catalogs/`、`native/`、`locale/` 对 `rewind` 的检索命中为 **0**；npm 上 `@deepseek-ai/dsh-client-ui-rewind@0.3.0-rc.1` 为 **404**，alpha.1 仍存在。无阻塞项。 | §2.4.1 |
| 4 | **cua-animations 对 OPS 无动作**：该包不在 OPS 依赖树（`npm ls` 为空）；rc.1 对它新增的依赖只落在宿主侧包里。 | §2.4.2 |
| 5 | **声明面已按 0125 §6.2 P0 补齐**：`engines.dsh` 与 `peerDependencies['@deepseek-ai/dsh']` 加入 `0.3.0-rc.1`（保留 alpha.1 与更早范围），Cordis peer 加入 `~4.2.0`；`scripts/validate-manifest.mjs` 的接受/拒绝矩阵同步，静态门禁 105 项全过。 | §2.4.3、§3.3 |
| 6 | **rc.1 全量：51/306 套失败、4 套 skip、239s**（49 套 FAIL + 2 套 TIMEOUT）。与 alpha.1 的 55 套失败相比：**49 套逐套保留**（首错检查名与套件报告行完全相同）、**6 套转绿**、**2 套新增**、4 套 skip 集合完全一致、245 套继续通过。 | §4、§5 |
| 7 | **唯一新增失败来自本任务的声明切换**：`host-metadata`（版本矩阵断言仍固定 alpha.1/Cordis 预发行）与 `integration-host-floor`（`0.3.0-rc.1` 仍列在 unsupported）。两条都属“断言未动”的预期结果，列入 W-R1 首波。 | §5.3 |
| 8 | **alpha.1 的 A–J 组在 rc.1 原样复现**：A 27 套 0.2 读法、B 6 套 `agents: []`、C 3 套 session/event 缺 `seq`、D 2 套 alpha.3 方言、E 1 套 G-02 导入；F 2 套真实回归、G 5 套行为断言、H 1 套并发超时（`permissions`）、I 2 套双方言期望/环境（`settings-wizard`、`wsl-prepare-merge`）全部保留，首错不变。 | §4.3、§5.1 |
| 9 | **6 个“转绿”不能算 rc.1 修复**：4 套是 16 worker 时序（`bash-ipc`、`bash-ipc-cache`、`file-operations`、`niubash-security-host`），`preset-registration` 是 **TEMP 位置差异**（0124 的 TEMP 在工作树内，模块解析走进仓库 `node_modules`；本轮 TEMP 在仓库外），`niubash-consumer` 在干净载荷上单套复跑通过、0124 的 `awk` 失败本轮无法复现，需受控复测后才能解除 D-04。 | §5.2 |
| 10 | **修复波次按依赖顺序拆分**：W-R1（声明矩阵测试同步，P0，先做）→ W-R2（A/B/C 组 36 套读面与夹具，P0）→ W-R3（F/G 组真实回归与行为断言，P0）→ W-R4（G-02，P1）/ W-R5（载荷与环境裁定，P1）/ W-R6（测试隔离，P1）→ W-R7（alpha.3 取舍，P2）/ W-R8（事实底座与 rc.1 冒烟，P2）；发布门禁（Rust、worker 证据前提、TUI skip）为最后一道 P0。 | §6 |
| 11 | **隔离与干净**：全部测试在 `temp\TASK-0126` 的 HOME/USERPROFILE/TEMP/TMP/DSH_HOME/npm 缓存下执行；未写 `C:\Users\Nicholas023`；仓库内只改 `package.json`、`package-lock.json`、`scripts/validate-manifest.mjs`、`docs/CHANGELOG.md`，外加本报告；未改 `test/**`、未改超时、未 push、未合并。 | §3.1、§7 |

## 1. 任务、基线与输入

| 项 | 值 |
| --- | --- |
| 任务书 | `D:\dsh-workstation\data\workstation\tasks\TASK-0126-rc1-依赖切换与全量回归归因.md`（只读，未修改） |
| 工作树 | `D:\dsh-workstation\data\workstation\worktrees\TASK-0126` |
| 基线 | `dfca5fb63c063c068970732c29d17f54840455e8`（`main`，相对 `3152ea4f` 仅多 0124/0125 文档；`git diff --quiet 3152ea4f HEAD -- src/ native/ test/ scripts/` 为空） |
| 包版本 | `dsh-ops@0.5.7` |
| 事实底座 | [TASK-0125 rc.1 差异扫描](TASK-0125-rc.1差异扫描.md)：核心 API 面 rc.1 与 alpha.1 逐字节相同；唯一删包为 `@deepseek-ai/dsh-client-ui-rewind`；新增依赖只落在 `cua-animations` |
| 对照基线 | [TASK-0124 最终全量验收报告](TASK-0124-最终全量验收报告.md) §4.2（55 套失败）与 `temp\TASK-0124\logs\per-suite-0.3-run2.json`（306 套逐套机器可读结果） |

## 2. 依赖切换证据

### 2.1 `package.json` 的逐包变更

变更本身是 38 个 `@deepseek-ai/*` 开发依赖的直接升级：32 个 DSH 包到 `0.3.0-rc.1`，3 个 Cordis 插件包（`cordis-plugin-group`/`include`/`loader`）到 `1.2.0`，`cordis` 到 `4.2.0`，`cosmokit` 到 `1.10.0`，`schemastery` 到 `3.20.0`；11 个非 DSH 开发依赖（`@dsh-std/manifest`、`@types/*`、`js-tiktoken`、`jsdom`、`react`、`react-dom`、`typescript`、`yaml`）按 0125 §4.1 C 组保持不动。下表从 `package.json` 与 `package-lock.json` 直接生成，`declared == locked` 为 38/38：

| # | package | package.json | package-lock resolved version | integrity (prefix) |
| ---: | --- | --- | --- | --- |
| 1 | `@deepseek-ai/cordis` | 4.2.0 | 4.2.0 | `sha512-NOniEv7DkGADqTlj/…` |
| 2 | `@deepseek-ai/cordis-plugin-group` | 1.2.0 | 1.2.0 | `sha512-SpkmeBcyFk4HxMXcH…` |
| 3 | `@deepseek-ai/cordis-plugin-include` | 1.2.0 | 1.2.0 | `sha512-8Z0pHyXfORoMWSSKm…` |
| 4 | `@deepseek-ai/cordis-plugin-loader` | 1.2.0 | 1.2.0 | `sha512-XiaU9pEP9T0wXTfa4…` |
| 5 | `@deepseek-ai/cosmokit` | 1.10.0 | 1.10.0 | `sha512-VsMEVAWWunVrksLYk…` |
| 6 | `@deepseek-ai/dsh-agent-loop` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-2BVH3OqXQnO52gf7s…` |
| 7 | `@deepseek-ai/dsh-api-gateway` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-mrzXjhEsL6y696qf9…` |
| 8 | `@deepseek-ai/dsh-api-remotes` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-Z0fuyDtGSBb3hMmZc…` |
| 9 | `@deepseek-ai/dsh-app-boot` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-y+wbt2YAphNgJH4Hl…` |
| 10 | `@deepseek-ai/dsh-client-locale` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-IvOgGy1leSus04nLQ…` |
| 11 | `@deepseek-ai/dsh-client-modules` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-1x9xua6zrS0NLg7ZY…` |
| 12 | `@deepseek-ai/dsh-client-store` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-p0hJbWoywhxDAglBV…` |
| 13 | `@deepseek-ai/dsh-client-ui-plugin-manager` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-XeMtSCLzJ+GR6vqjG…` |
| 14 | `@deepseek-ai/dsh-client-ui-primitives` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-oGytZLqlAxZpu66bC…` |
| 15 | `@deepseek-ai/dsh-client-ui-renderer` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-J4XjKuGQZcC54Ud7L…` |
| 16 | `@deepseek-ai/dsh-client-ui-settings` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-LPVUyRVqYFweojAeJ…` |
| 17 | `@deepseek-ai/dsh-client-ui-slots` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-imhz1hZzoaBD64lxW…` |
| 18 | `@deepseek-ai/dsh-config-editor` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-vmQhsc8RY/jsKJRU+…` |
| 19 | `@deepseek-ai/dsh-fs-local` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-+qe5gdt+8zm/mtQjc…` |
| 20 | `@deepseek-ai/dsh-fs-observation-policy` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-ZWPXv5SUB9QEiQpMO…` |
| 21 | `@deepseek-ai/dsh-jobs-local` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-eZenu7o2J2+U5c+IB…` |
| 22 | `@deepseek-ai/dsh-ptc-runtime-node` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-4dtvakuNaxRC0bxkQ…` |
| 23 | `@deepseek-ai/dsh-sandbox-local` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-orq4RzLEZUBRyJ9EQ…` |
| 24 | `@deepseek-ai/dsh-scope` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-Zo5n3L/Fat2b5ONV5…` |
| 25 | `@deepseek-ai/dsh-settings` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-VC4dw00v4mNX4gRdt…` |
| 26 | `@deepseek-ai/dsh-subprocess` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-dfI4h+5Ve03/8PQrz…` |
| 27 | `@deepseek-ai/dsh-subprocess-local` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-+9PCHCMAqEcWvePik…` |
| 28 | `@deepseek-ai/dsh-system-prompt` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-InSJbhc9Cjp/5LJgK…` |
| 29 | `@deepseek-ai/dsh-tool-call-timeout-policy` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-0Vm52cJVjAHuZovIc…` |
| 30 | `@deepseek-ai/dsh-tool-fs` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-8e6vBcdKm8FgYMJ/d…` |
| 31 | `@deepseek-ai/dsh-tool-fs-search` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-AYRArm2EjbJgTHHgW…` |
| 32 | `@deepseek-ai/dsh-tool-registry-native` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-sp2pGRTJzbOMmqXSz…` |
| 33 | `@deepseek-ai/dsh-tool-registry-ptc` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-Wf9HhCsbwDML3vNJi…` |
| 34 | `@deepseek-ai/dsh-tools` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-UYJB/IMRx5D9+lUpK…` |
| 35 | `@deepseek-ai/dsh-typert-protocol` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-7B0wh1P4akDh39SGL…` |
| 36 | `@deepseek-ai/dsh-typert-registry` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-aCZdug7s5vNR1+ZTK…` |
| 37 | `@deepseek-ai/dsh-working-directory` | 0.3.0-rc.1 | 0.3.0-rc.1 | `sha512-d6VpLQ4cBHHPBHrfz…` |
| 38 | `@deepseek-ai/schemastery` | 3.20.0 | 3.20.0 | `sha512-5jjK2uORfj3SK+mco…` |

目标版本的事实来源：0125 §4.1 的 A/B 两组逐包映射（32 个 `dsh-*` 的包内 `version`、vendor 包版本）与本轮 `npm view`/锁文件 `resolved`+`integrity` 双向核对。锁文件里每个条目都带 npm registry 的 tarball URL 与完整性哈希，不是手写版本号。

### 2.2 锁文件同步与“不引入扫描之外升级”

**第一次 `npm install --package-lock-only` 失败（如实记录）**：在旧 alpha.1 锁文件上做增量解析时 npm 报 `ERESOLVE`（`Found: @deepseek-ai/dsh-agent-loop@0.3.0-alpha.1`，新包 peer 要求 `@deepseek-ai/dsh-llm@0.3.0-rc.1`）。旧锁的 alpha.1 传递树与新 rc.1 peer 面互斥。按 0125 “不得 `--force`”的要求，**没有使用 `--force`/`--legacy-peer-deps`**；改为按新声明从零生成锁（`npm install --package-lock-only`，退出 0，13s），再对全量树做差异审计。

**差异审计**（脚本对比旧锁 `package-lock.alpha1.json` 与新锁）：

- 包集合：**新增 0、删除 0**（`added 0 / removed 0`）；
- 发生变化 77 个条目：70 个 `@deepseek-ai/dsh-*`（`0.3.0-alpha.1 → 0.3.0-rc.1`，其中 36 个同时更新 `dependencies`/`peerDependencies`，34 个只更新 `peerDependencies`）、6 个 Cordis 家族包（`4.2.0-alpha.4 → 4.2.0`、`1.2.0-alpha.4 → 1.2.0`、`1.10.0-alpha.4 → 1.10.0`、`3.20.0-alpha.4 → 3.20.0`）、1 个根条目（`engines`/`peerDependencies` 声明）；
- **4 个非 DSH 传递包的范围漂移已回退**：全新解析把 `@eslint-community/regexpp` 4.12.2→4.12.4、`acorn` 8.19.0→8.19.2、`csstype` 3.2.3→3.2.4、`ws` 8.22.1→8.23.2 选成了更高版本。它们分别由 `dsh-app-boot ^4.12.2`、`dsh-ptc-runtime-node ^8.18.0`/`acorn-walk ^8.11.0`、`@types/react ^3.2.2`、`dsh-api-gateway ^8.21.3`/`jsdom ^8.18.0` 的**范围**允许，但不是 rc.1 迁移所需。按“不引入扫描之外的升级”，把这 4 个条目回退为 alpha.1 锁文件版本（版本/`resolved`/`integrity` 三字段原样恢复），回退后仍满足全部父级范围（语义由 `npm ci` 成功安装验证）。

**后果**：锁文件差异可完全归因到“32 个 DSH 包 + 6 个 Cordis 家族包换号 + 根声明补齐”，没有夹带第三方升级，也没有包被悄悄增删。

### 2.3 安装与树核对

```text
npm ci --ignore-scripts --no-audit --no-fund     → exit 0，added 157 packages in 7s
npm ls --depth=0                                  → exit 0，38 个 @deepseek-ai 直接依赖全部为
                                                    目标版本；@deepseek-ai/dsh 仍显示
                                                    UNMET OPTIONAL DEPENDENCY（optional peer，
                                                    与 alpha.1 树一致）
node -e "import('@deepseek-ai/dsh-app-boot')…"     → getDshRuntimeVersion() = 0.3.0-rc.1
```

安装包数与 0124 的 alpha.1 树相同（157），说明这次切换没有新增/删除依赖包。

### 2.4 三个实质差异的处理

#### 2.4.1 `@deepseek-ai/dsh-client-ui-rewind` 移除：无引用、无需迁移

- **仓库检索**：`git grep -i rewind -- src package.json package-lock.json dsh-plugin.json cordis.patch.yml bin scripts test prompts presets catalogs native locale` 退出 **1**（零命中）。`package.json` 的 `dsh.client.inject` 五项为 `api-gateway`、`client-ui-renderer`、`client-locale`、`client-ui-plugin-manager`、`client-ui-primitives`，不含 rewind；依赖集合里也没有任何名为 `*rewind*` 的包。
- **npm 侧证据**：`npm view @deepseek-ai/dsh-client-ui-rewind@0.3.0-rc.1 version` → **E404**；同一命令在 `@0.3.0-alpha.1` → `0.3.0-alpha.1`。这与 0125 §2.2/§5.2 的“rc.1 删除该包并新增 `client-ui-rewind-removed` 指南”一致。
- **结论**：该项是宿主侧移除，对 OPS 是零动作；**不登记阻塞**。OPS 也不消费 `ctx.rewind` 服务（`src/` 检索零命中）。

#### 2.4.2 `cua-animations` 新增依赖：宿主侧，OPS 不消费

- `npm ls @deepseek-ai/dsh-cua-animations --all` → 空（exit 1），该包不在 OPS 依赖树。
- rc.1 源码里 `packages/experimental/cua-animations/package.json` 的 `devDependencies` 新增 `@deepseek-ai/dsh-session: workspace:*`（0125 §2.4 已记录；本轮从 TASK-0125 解包树复核）。发布 tarball 的元数据（`npm pack` 后读 `package/package.json`）把该条目归在 `devDependencies`，运行期 `dependencies` 仍是 `zod 4.6.6`、`@deepseek-ai/schemastery ~3.20.0`、`@deepseek-ai/dsh-util-values 0.3.0-rc.1`。
- **结论**：OPS 没有 `@deepseek-ai/dsh-cua-*` 依赖，也没有对应读面，无动作。

#### 2.4.3 `engines.dsh` / peer 范围与 validate-manifest 矩阵

按 0125 §6.2 的 P0 与“版本矩阵测试固定 alpha.1”事实，三处声明同步为：

| 声明 | 变更后 | 说明 |
| --- | --- | --- |
| `engines.dsh` | `>=0.2.2-rc.1 <0.2.3-0 \|\| >0.2.3-0 <0.3.0-0 \|\| 0.3.0-alpha.1 \|\| 0.3.0-rc.1` | 并列保留 alpha.1，不删除既有支持面 |
| `peerDependencies['@deepseek-ai/dsh']` | 同上（逐字符一致，`validate-manifest` 的相等检查通过） | 宿主预检的旧读法（peer）与新读法（engines）都接受 rc.1 |
| `peerDependencies['@deepseek-ai/cordis']` | `~4.1.0 \|\| 4.2.0-alpha.1 \|\| 4.2.0-alpha.2 \|\| 4.2.0-alpha.4 \|\| ~4.2.0` | rc.1 宿主自带 `~4.2.0`，本插件对稳定版 4.2.x 采用与现有 `~4.1.0` 相同的写法 |
| `scripts/validate-manifest.mjs` 矩阵 | `0.3.0-rc.1` 从“拒绝”移到“接受”；`0.3.0`/`0.3.0-alpha.0`/`0.3.0-alpha.2` 仍拒绝 | 门禁与声明不再漂移 |

由此产生的**预期副作用**（见 §5.3）：`test/host-metadata.test.mjs` 与 `test/integration-host-floor.test.mjs` 仍固定 alpha.1 的字符串/矩阵，本轮按任务要求**没有改断言**，因此成为 rc.1 的 2 个新增失败；修复动作单列 W-R1。

## 3. 隔离环境、命令与静态门禁

### 3.1 环境

| 项 | 值 |
| --- | --- |
| OS / CPU | Windows 10 家庭中文版 `10.0.19045`，16 逻辑核（`test/run.mjs` 默认 16 worker） |
| Node / npm | `v24.22.3` / `11.19.1`（使用 `D:\nodejs\node-v24.22.3-win-x64`，满足 `engines.node`） |
| DSH 依赖树 | `@deepseek-ai/dsh-*@0.3.0-rc.1`、`@deepseek-ai/cordis@4.2.0`；`npm ci --ignore-scripts` 157 包 |
| 隔离变量 | `HOME`/`USERPROFILE` = `temp\TASK-0126\home`；`TEMP`/`TMP` = `temp\TASK-0126\tmp`；`npm_config_cache` = `temp\TASK-0126\npm-cache`；每个套件另由 `test/run.mjs` 在 `TEMP` 下创建独立 `DSH_HOME`；未使用 `C:\Users\Nicholas023` |
| 固定 Bash | `D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe`，SHA-256 `6CC575E9112EFE6253B6A6999C12AA0240CB3F511AEDA3480AE026EDC0DC5280`；通过 `DSH_OPS_TEST_BASH` 交给 runner，由 `pinnedBashExecutable` 校验 pin |
| Bash IPC | 本轮 `node bin/build-bash-ipc.mjs` 现场构建（VS 2022 BuildTools 17.14.44 + vcvars64）：`opsipc.dll` 126,976 字节、`opsnt.dll` 146,944 字节；`runtime/win32-x64/bash-ipc/provenance.json` 记录源文件与 MSYS 哈希（`msysSha256=2a89b7c3…`） |
| Niubash 载荷 | `runtime/win32-x64/niubash`（159 文件、112,859,468 字节；`verifyNiubashTree` 通过；归档 `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz`、`archiveSha256=da28cdc4…349b87`）。全量运行同时设置 `DSH_OPS_NIUBASH_ARCHIVE` 与 `DSH_OPS_TEST_NIUBASH`，否则两套 Niubash 会 skip |
| 原生 worker | 复用同源码重建产物：`native\target\release\dsh-ops-worker.exe` 与 `runtime\win32-x64\dsh-ops-worker.exe`，4,183,552 字节，SHA-256 `1096C5FE14DE4F57FC4F3AE6387A0C0FEE6811147B3006ED23E2F58F56CF06DA`；`git diff --quiet 0d668cec HEAD -- native` 与 `3152ea4f HEAD -- native` 均退出 0；`node bin/native-runtime.mjs check --staged` 通过收据校验 |
| Rust | 不可用（与 0124 §9.2 相同）：`cargo`/`rustc` 不可执行，`cargo test`、`npm run build:ptc`、`node scripts/verify-gate.mjs` 未运行 |
| 符号链接 | 不可用（与 0124 §9.1 相同：创建目录符号链接报 `EPERM`）：`settings-wizard` 的符号链接检查仍为环境阻塞 |
| ACL | 只对 gitignored 的任务 scratch（`temp\TASK-0126`）授予一次 `DESKTOP-BA60D6A\Nicholas023:(OI)(CI)F`，使 `ownWindowsFixture()` 的 `icacls /setowner` 退出 0；该授权不进入交付，也不触碰用户目录 |
| 日志 | `D:\dsh-workstation\data\workstation\temp\TASK-0126\logs-*.log`、`single-*.log`、`per-suite-rc1.{json,csv}`（均不入库） |

### 3.2 命令、退出码与关键输出

| # | 命令（cwd = 本工作树） | 退出码 | 关键输出 |
| ---: | --- | ---: | --- |
| 1 | `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`（首次，旧锁增量） | **1** | `ERESOLVE`（旧 alpha.1 树 vs 新 rc.1 peer；详见 §2.2，未用 `--force`） |
| 2 | `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`（新声明从零解析） | 0 | `up to date in 13s`；随后按 §2.2 回退 4 个非 DSH 漂移条目 |
| 3 | `npm ci --ignore-scripts --no-audit --no-fund` | 0 | `added 157 packages in 7s` |
| 4 | `npm run build` | 0 | `bundled 12 browser modules (115607 bytes)`；`generated PTC declarations for 18 capabilities (124326 bytes)`；`compiled src/ to lib/ and copied 60 assets` |
| 5 | `npm run typecheck` | 0 | `tsc -p . --noEmit` |
| 6 | `npm run check:size` | 0 | `913 code file(s) checked, all at or under 1000 lines (longest: native/windows-metadata/src/lib.rs (996))` |
| 7 | `npm run validate:manifest` | 0 | `validate-manifest: all 105 checks passed` |
| 8 | `node bin/native-runtime.mjs check --staged` | 0 | `win32-x64: 4183552 bytes, sha256 1096c5fe…`；`Validated 1 native runtime(s)` |
| 9 | `node bin/build-bash-ipc.mjs` | 0 | `Built and staged Windows Bash IPC compatibility proxies.` |
| 10 | `node -e "verifyNiubashTree('runtime/win32-x64/niubash')"` | 0 | `niubash tree verified` |
| 11 | `node test/run.mjs`（rc.1 权威轮） | **1** | `dsh-ops test: 51 of 306 suite(s) failed, 4 skipped in 239s` |
| 12 | 单套复跑（§5.2、§5.3） | 见各节 | `permissions` 61s 通过；`niubash-consumer` 39s 通过；`preset-registration` 2s 通过；`host-metadata`/`integration-host-floor` 仍失败 |

### 3.3 静态门禁

`npm run build`、`npm run typecheck`、`node scripts/check-file-size.mjs`、`node scripts/validate-manifest.mjs` 全部退出 0（manifest 105 项）；`validate-manifest` 的 DSH 版本矩阵已把 `0.3.0-rc.1` 移到接受列表。`verify-gate` 因缺 Rust 未运行（沿用 0124 的 D-05 阻塞，不是本任务引入）。

> 首轮全量曾因未设置 `DSH_OPS_NIUBASH_ARCHIVE`/`DSH_OPS_TEST_NIUBASH` 被主动中止（该轮会让两套 Niubash 变成 skip，与 0124 的 4 套 skip 集合不可比），日志保存在 `logs-full-rc1.log`（非权威）。本节第 11 行起均为权威轮。

## 4. rc.1 全量结果

### 4.1 计数口径

- 套件清单：`test/*.test.mjs` 共 **306** 个（与 `scripts/verify-gate.mjs` 的 `EXPECTED_SUITES` 同源），16 worker。
- 运行器三态：`status===0` 通过、`status===77` 跳过、其余失败；超时单独标记并按失败计。逐套结果由权威日志 `logs-full-rc1b.log` 解析为 `per-suite-rc1.{json,csv}`，共 **306/306** 行（`notRun=0`）。
- **权威轮计数**：251 通过 + 49 失败 + 2 超时 + 4 跳过 = 306；汇总行 `51 of 306 suite(s) failed, 4 skipped in 239s`，退出码 1。
- **跳过集合与 alpha.1 完全一致（4 套）**：`linux-attributes`、`linux-shell`（POSIX-only）、`tui-host`、`tui-native`（缺 `DSH_OPS_TUI_ROOT`/`DSH_OPS_TUI_WORKER` 外部检出）。按 0124 的判据，后两者仍属“发布判据外 skip”，不得按通过计。
- **无 harness 报告行的套件只有 3 套**：`consumer-identity`（无输出、导入期断言）、`download-guard-detect` 与 `download-guard-policy`（各自打印 `PASS …: N checks`）。这里更正 0124 §4.1 的“10 套无报告行”：其中 `download-guard-row`/`download-guard-mount` 与 5 套 TUI 面板套件的报告标签含空格（如 `dsh-ops TUI activity: all 12 checks passed`），0124 的解析器只匹配单词标签才漏计；两版实际退出码与检查结果不受影响。
- 到期限判读：`permissions` 120.81s（单套 61s 通过，见 §5.2）、`ptc-sdk` 120.09s（内层 30s 等待 `PTC row has attached stable scoped definitions` 未满足，属 A 组真实读面问题，不能按并发解释）。`file-operations` 在本轮 119.53s、`bash-ipc` 97.62s，均在 120s 内完成并全检查通过（alpha.1 两套均到期限）。

### 4.2 非通过套件（51 失败 + 4 skip）

> 排序为套件名字母序；“首错”取该套件的第一条 `FAIL` 检查及其错误首行；`TIMEOUT` 套件没有套件报告行。

| # | suite | seconds | runner | suite report | first failing check | first error |
| ---: | --- | ---: | --- | --- | --- | --- |
| 1 | `alpha3-publication-compat` | 3.41 | FAIL | 2 of 6 check(s) failed | registrar publishedDefinition tracks un-entitled alpha.3 conditional grants and enforces toolStep | AssertionError [ERR_ASSERTION]: unselected binding is hidden from tools.registered |
| 2 | `alpha3-tools-compat` | 0.43 | FAIL | 1 of 6 check(s) failed | tools-compat distinguishes alpha.3 vs legacy APIs and checks PTC root cycle-safely | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 3 | `bench-call-versions` | 0.79 | FAIL | 3 of 6 check(s) failed | two builds use separate policies and workers in one process with AB/BA rounds | ValidationError: invalid config: |
| 4 | `canonical-file-runtime` | 4.99 | FAIL | 1 of 2 check(s) failed | real read finalize keeps canonical data while deduplicating Native text | AggregateError: one or more listeners of event "session/event" failed |
| 5 | `context-read-dedup` | 14.29 | FAIL | 18 of 18 check(s) failed | only exact prior Native body in a completed ordinary provider request permits a compact repeat | AggregateError: one or more listeners of event "session/event" failed |
| 6 | `context-read-files` | 5.32 | FAIL | 5 of 5 check(s) failed | multi-file repeats require every fresh file and the exact prior batch in current provider context | AggregateError: one or more listeners of event "session/event" failed |
| 7 | `credential-denial` | 1.68 | FAIL | 2 of 3 check(s) failed | real Native denials preserve authority without disclosing external credential paths | ValidationError: invalid config: |
| 8 | `discovery-attachment` | 5.91 | FAIL | 2 of 7 check(s) failed | background discovery conflict is observed, leaves no partial state and recovers | TypeError: tools.definitions is not a function |
| 9 | `discovery-composition` | 10.34 | FAIL | 6 of 7 check(s) failed | combined Native/PTC/discovery preserves next-step snapshots and late file rows: discovery first | TypeError: ctx.get(...).schemas is not a function |
| 10 | `discovery-external-lazy` | 1.13 | FAIL | 1 of 1 check(s) failed | external-only discovery defers unknown notifications until each requesting resolve | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 11 | `discovery-shared-source` | 1.69 | FAIL | 1 of 1 check(s) failed | discovery commits stat/grep next step and withdraws without stopping PTC | TypeError: tools.executable is not a function |
| 12 | `host-metadata` | 1.12 | FAIL | 1 of 4 check(s) failed | explicit host compatibility is consistent and bounded (0.3.0-rc.1) | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 13 | `integration-diagnostics` | 1.82 | FAIL | 2 of 6 check(s) failed | external-only diagnostics need no worker and distinguish pending from active | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 14 | `integration-host-floor` | 2.23 | FAIL | 1 of 22 check(s) failed | activation matches DSH preflight for 0.3.0-rc.1 | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 15 | `linux-attributes` | 0.16 | SKIP | skipped (inode identity, POSIX mode bits and sparse allocation are POSIX-only concepts) | — | — |
| 16 | `linux-shell` | 0.7 | SKIP | skipped (this suite's subject is the POSIX bash rung; it asserts Windows separately and runs on a POSIX host) | — | — |
| 17 | `mode-contract-audit` | 62.41 | FAIL | 4 of 4 check(s) failed | ptc-control provider request and nested SDK agree with its declared replacement policy | TypeError: ctx.tools.definitions is not a function |
| 18 | `modes` | 96.5 | FAIL | 6 of 12 check(s) failed | mode-standard publishes resident OPS tools only for its preset and hides its official counterparts | AssertionError [ERR_ASSERTION]: conditional counterpart retains official visibility |
| 19 | `mount` | 19.65 | FAIL | 1 of 54 check(s) failed | PTC batch/result mount only in pure PTC scopes and withdraw on presentation teardown | Error: timed out after 5000 ms waiting for ops_batch, ops_result |
| 20 | `native-guidance` | 2.11 | FAIL | 3 of 4 check(s) failed | Native guidance follows readiness, dynamic publication, hiding and mode changes | AssertionError [ERR_ASSERTION]: a scope that hides read must not keep the host sentence |
| 21 | `native-providers-view` | 0.77 | FAIL | 1 of 2 check(s) failed | one provider scan rebuilds the scope view exactly once | TypeError: Cannot read properties of undefined (reading 'bind') |
| 22 | `native-ptc-shared-source` | 0.91 | FAIL | — | — | SyntaxError: The requested module '@deepseek-ai/dsh-tools' does not provide an export named 'ToolExecutorUnavailableError' |
| 23 | `native-result` | 35.76 | FAIL | 6 of 13 check(s) failed | Native discovery without PTC SDK execution pages/releases with cwd binding, defaults and no business writes | TypeError: ctx.get(...).definitions is not a function |
| 24 | `ops-ptc-mode` | 2.2 | FAIL | 3 of 3 check(s) failed | the production assembly publishes only the typed directory in the first round | ValidationError: invalid config: |
| 25 | `permissions` | 120.81 | TIMEOUT | — | — | — |
| 26 | `progressive-loop` | 2.08 | FAIL | 7 of 8 check(s) failed | real Native loop exposes discovery at startup and activates exactly in the next provider request | ValidationError: invalid config: |
| 27 | `prompt-injection` | 0.56 | FAIL | 10 of 10 check(s) failed | sections preserve literal braces, stable id ordering, exact agent scope, complete optout and disposal | ValidationError: invalid config: |
| 28 | `prompt-user-teaching` | 2.1 | FAIL | 3 of 3 check(s) failed | the opening lesson rides the first accepted pre-step as user-role text | TypeError: ctx.get(...).definitions is not a function |
| 29 | `ptc-composition` | 1.54 | FAIL | 5 of 5 check(s) failed | one real run_code passes the observed line and revision into CAS while preserving CRLF/BOM and EOF | TypeError: ctx.get(...).executable is not a function |
| 30 | `ptc-config-truth` | 3.45 | FAIL | 9 of 13 check(s) failed | row 1 (defaults): first round is inspect + loader; grep loads for the next step | TypeError: ctx.get(...).definitions is not a function |
| 31 | `ptc-cost-accounts` | 2.26 | FAIL | 2 of 2 check(s) failed | the four accounts of one PTC group: system, its SDK subset, the wire, and the notice history | ValidationError: invalid config: |
| 32 | `ptc-cost` | 6.8 | FAIL | 1 of 1 check(s) failed | measure PTC enhancement separately from the existing file/shell declaration cost | Error: PTC declarations did not become available |
| 33 | `ptc-departure` | 1.76 | FAIL | 1 of 1 check(s) failed | an agent departure republishes without re-probing the survivors | TypeError: ctx.get(...).definitions is not a function |
| 34 | `ptc-full-disclosure` | 2.75 | FAIL | 8 of 8 check(s) failed | row T: full + allowedTools=[grep,stat] publishes the whole pool in the first round, loader-less | TypeError: ctx.get(...).definitions is not a function |
| 35 | `ptc-grant-lifecycle` | 1.6 | FAIL | 1 of 1 check(s) failed | unchanged ancestor step/end preserves descendant file identity and real run_code execution | TypeError: tools.executable is not a function |
| 36 | `ptc-guidance-cleanup` | 1.9 | FAIL | 6 of 6 check(s) failed | hidden read, glob and grep retire the provider guidance that names them | TypeError: ctx.get(...).definitions is not a function |
| 37 | `ptc-hide-official` | 2.4 | FAIL | 13 of 13 check(s) failed | ptc hides the replaced official file tools and keeps the rest | TypeError: ctx.get(...).definitions is not a function |
| 38 | `ptc-sdk` | 120.09 | TIMEOUT | — | real host SDK stays lean without Native file row and activates requested APIs only at next step | Error: timed out after 30000 ms waiting for the PTC row has attached stable scoped definitions |
| 39 | `ptc-two-tier-matrix` | 3.03 | FAIL | 16 of 16 check(s) failed | matrix row legacy-default: three views and the diagnostic view agree with the row | TypeError: ctx.get(...).definitions is not a function |
| 40 | `ptc` | 36.1 | FAIL | — | — | Error: timed out after 30000 ms waiting for the PTC row attaches each scoped definition |
| 41 | `publication-reentry-rows` | 8.78 | FAIL | 1 of 10 check(s) failed | replacements controller recovers owed publication and teardown without another host event | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 42 | `publication-reload` | 0.75 | FAIL | 1 of 8 check(s) failed | fallback owner teardown cannot drop a refused withdrawal or let its replacement overtake it | TypeError: tools.definitions is not a function |
| 43 | `resident-switch` | 4.94 | FAIL | 24 of 25 check(s) failed | standard: resident=true, dynamic=true | TypeError: ctx.get(...).definitions is not a function |
| 44 | `result-storage-cache-prep` | 20.77 | FAIL | 1 of 8 check(s) failed | spill alone and refused or changed grants cannot authorize a cached location | Error: The host tools service does not expose definitions(); a caller that needs it cannot read the tool registry |
| 45 | `session-incremental` | 1.69 | FAIL | 2 of 2 check(s) failed | new native sessions preserve unrelated definitions with bounded probes and registry events | TypeError: tools.executable is not a function |
| 46 | `session-lifecycle` | 1.36 | FAIL | 2 of 3 check(s) failed | PTC presentation waterfall accepts sections without pre-attached tools (#387) | TypeError: tools.executable is not a function |
| 47 | `settings-disclosure-e2e` | 2.71 | FAIL | 3 of 3 check(s) failed | a full choice saved through the real writer boots a loader-less first round | TypeError: ctx.get(...).definitions is not a function |
| 48 | `settings-wizard` | 1.08 | FAIL | 2 of 17 check(s) failed | registry failures stop the wizard before a model call | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 49 | `shared-file-mutations` | 1.39 | FAIL | 1 of 1 check(s) failed | Native and real run_code preserve mutation effects, CAS and read-only refusal | TypeError: tools.definitions is not a function |
| 50 | `shared-file-read-contracts` | 1.4 | FAIL | 1 of 1 check(s) failed | four audited reads preserve typed data, Native text and single worker execution | TypeError: tools.definitions is not a function |
| 51 | `standard-mode-costs` | 0.75 | FAIL | 3 of 5 check(s) failed | a name-only read matches the schemas() projection for every scope shape | TypeError: Cannot read properties of undefined (reading 'apply') |
| 52 | `tool-change-scopes` | 4.66 | FAIL | 1 of 1 check(s) failed | a host-attributed tools/change probes only the named scope, while a bare one stays conservative | AssertionError [ERR_ASSERTION]: only an actual resolve pays its admission probe |
| 53 | `tui-host` | 0.1 | SKIP | skipped (set DSH_OPS_TUI_ROOT to a dsh-TUI checkout or built package) | — | — |
| 54 | `tui-native` | 0.21 | SKIP | skipped (set DSH_OPS_TUI_ROOT and DSH_OPS_TUI_WORKER (an explicitly source-built native worker)) | — | — |
| 55 | `wsl-prepare-merge` | 0.9 | FAIL | 1 of 3 check(s) failed | WSL read preparation is one fixed positional-parameter shell call plus the worker (#576) | AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: |

### 4.3 首错分组（与 0124 A–J 组逐组对应）

| 组 | rc.1 套件数 | 套件 | 首错特征 | 与 alpha.1 对照 |
| --- | ---: | --- | --- | --- |
| A. 仍用 0.2 工具注册表读法（`definitions()`/`executable()`/`schemas()`） | 27 | `discovery-attachment`、`prompt-user-teaching`、`ptc-config-truth`、`ptc-departure`、`ptc-guidance-cleanup`、`ptc-full-disclosure`、`ptc-hide-official`、`ptc-two-tier-matrix`、`publication-reload`、`resident-switch`、`native-result`、`settings-disclosure-e2e`、`shared-file-mutations`、`shared-file-read-contracts`、`mode-contract-audit`、`discovery-shared-source`、`ptc-composition`、`ptc-grant-lifecycle`、`session-incremental`、`session-lifecycle`、`discovery-composition`、`native-providers-view`、`standard-mode-costs`、`result-storage-cache-prep`、`ptc`、`ptc-cost`、`ptc-sdk` | `TypeError: …definitions/executable/schemas is not a function`、`Cannot read properties of undefined`、`The host tools service does not expose definitions()`、`PTC declarations did not become available`、两个 30s PTC 等待 | 27/27 保留，首错逐套相同 |
| B. 夹具把 `agents: []` 传给 0.3 `agent-loop` | 6 | `bench-call-versions`、`credential-denial`、`ops-ptc-mode`、`prompt-injection`、`progressive-loop`、`ptc-cost-accounts` | `ValidationError: invalid config: - $.agents expected nullable but got` | 6/6 保留 |
| C. 夹具手工 `session/event` 缺 `seq` | 3 | `canonical-file-runtime`、`context-read-files`、`context-read-dedup` | `AggregateError: one or more listeners of event "session/event" failed`（成员错误为 `SessionSeq must be a non-negative safe integer, got NaN`） | 3/3 保留 |
| D. alpha.3 方言兼容套件 | 2 | `alpha3-tools-compat`、`alpha3-publication-compat` | `AssertionError`（1/6、2/6；含 3s 等不到 alpha.3 PTC replacements restrict） | 2/2 保留 |
| E. 已知 G-02 导入期失败 | 1 | `native-ptc-shared-source` | `SyntaxError: … does not provide an export named 'ToolExecutorUnavailableError'` | 1/1 保留（rc.1 仍无该导出） |
| F. 已修复套件在 0.3 单套回归 | 2 | `discovery-external-lazy`、`publication-reentry-rows` | 单套仍失败：`2 !== 1`、`true !== false` | 2/2 保留 |
| G. 0.3 特有行为断言差异 | 5 | `modes`、`tool-change-scopes`、`native-guidance`、`integration-diagnostics`、`mount` | `conditional counterpart retains official visibility`、`only an actual resolve pays its admission probe`、`a scope that hides read must not keep the host sentence`、`'active' !== 'available'`、`timed out 5s waiting ops_batch, ops_result` | 5/5 保留 |
| H. 并发/时限 | 5 | `permissions`（TIMEOUT 保留）、`bash-ipc`、`bash-ipc-cache`、`file-operations`、`niubash-security-host`（后四套本轮转绿；见 §5.2） | 16 worker 并发下 120s 到期限；单套不复现 | alpha.1 全量 5 套红，本轮只剩 `permissions` |
| I. 双方言共同（期望/环境） | 3 | `settings-wizard`、`wsl-prepare-merge`（保留）、`preset-registration`（转绿，TEMP 位置差异） | 符号链接 EPERM、`failed`≠`unavailable`、临时根盘符顺序、旧行名/提升布局 | 3 套在 alpha.1 双方言红；本轮 2 保留 1 转绿 |
| J. 打包/载荷真实缺陷 | 1 | `niubash-consumer`（本轮全量与单套均绿；见 §5.2） | alpha.1：`winuxcmd: command not found: awk`（exit 127） | 本轮无法复现 |
| **K. 本任务声明切换的新增失败** | **2** | `host-metadata`、`integration-host-floor` | 版本矩阵断言仍固定 alpha.1/Cordis 预发行，或把 `0.3.0-rc.1` 列在 unsupported | **新增**；见 §5.3 |

合计：A27 + B6 + C3 + D2 + E1 + F2 + G5 + H1 + I2 + K2 = **51**。alpha.1 的 A–J 组 55 套中，本轮保留 49、转绿 6。

## 5. 与 TASK-0124 alpha.1 的逐行对照

### 5.1 alpha.1 的 55 套失败 → rc.1 状态（逐行）

> alpha.1 侧数据取自 `temp\TASK-0124\logs\per-suite-0.3-run2.json`（与 0124 报告 §4.2 同一轮）。按**套件文件名**配对（不按套件自报标签，避免 0124 的解析器把含空格标签漏掉）。49 套保留失败中，**首错检查名与套件报告行 49/49 与 alpha.1 完全相同**（逐行核对后与 0124 §4.2 一致），说明 rc.1 没有改变任何遗留失败的首因。

| # | suite | alpha.1 status | alpha.1 suite report | rc.1 status | rc.1 suite report | delta | rc.1 first error |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | `alpha3-publication-compat` | FAIL | 2 of 6 check(s) failed | FAIL | 2 of 6 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: unselected binding is hidden from tools.registered |
| 2 | `alpha3-tools-compat` | FAIL | 1 of 6 check(s) failed | FAIL | 1 of 6 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 3 | `bash-ipc-cache` | FAIL | 1 of 9 check(s) failed | PASS | all 9 checks passed | cleared | — |
| 4 | `bash-ipc` | TIMEOUT | — | PASS | all 8 checks passed | cleared | — |
| 5 | `bench-call-versions` | FAIL | 3 of 6 check(s) failed | FAIL | 3 of 6 check(s) failed | retained-failure | ValidationError: invalid config: |
| 6 | `canonical-file-runtime` | FAIL | 1 of 2 check(s) failed | FAIL | 1 of 2 check(s) failed | retained-failure | AggregateError: one or more listeners of event "session/event" failed |
| 7 | `context-read-dedup` | FAIL | 18 of 18 check(s) failed | FAIL | 18 of 18 check(s) failed | retained-failure | AggregateError: one or more listeners of event "session/event" failed |
| 8 | `context-read-files` | FAIL | 5 of 5 check(s) failed | FAIL | 5 of 5 check(s) failed | retained-failure | AggregateError: one or more listeners of event "session/event" failed |
| 9 | `credential-denial` | FAIL | 2 of 3 check(s) failed | FAIL | 2 of 3 check(s) failed | retained-failure | ValidationError: invalid config: |
| 10 | `discovery-attachment` | FAIL | 2 of 7 check(s) failed | FAIL | 2 of 7 check(s) failed | retained-failure | TypeError: tools.definitions is not a function |
| 11 | `discovery-composition` | FAIL | 6 of 7 check(s) failed | FAIL | 6 of 7 check(s) failed | retained-failure | TypeError: ctx.get(...).schemas is not a function |
| 12 | `discovery-external-lazy` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 13 | `discovery-shared-source` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | TypeError: tools.executable is not a function |
| 14 | `file-operations` | TIMEOUT | all 14 checks passed | PASS | all 14 checks passed | cleared | — |
| 15 | `integration-diagnostics` | FAIL | 2 of 6 check(s) failed | FAIL | 2 of 6 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 16 | `mode-contract-audit` | FAIL | 4 of 4 check(s) failed | FAIL | 4 of 4 check(s) failed | retained-failure | TypeError: ctx.tools.definitions is not a function |
| 17 | `modes` | FAIL | 6 of 12 check(s) failed | FAIL | 6 of 12 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: conditional counterpart retains official visibility |
| 18 | `mount` | FAIL | 1 of 54 check(s) failed | FAIL | 1 of 54 check(s) failed | retained-failure | Error: timed out after 5000 ms waiting for ops_batch, ops_result |
| 19 | `native-guidance` | FAIL | 3 of 4 check(s) failed | FAIL | 3 of 4 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: a scope that hides read must not keep the host sentence |
| 20 | `native-providers-view` | FAIL | 1 of 2 check(s) failed | FAIL | 1 of 2 check(s) failed | retained-failure | TypeError: Cannot read properties of undefined (reading 'bind') |
| 21 | `native-ptc-shared-source` | FAIL | — | FAIL | — | retained-failure | SyntaxError: The requested module '@deepseek-ai/dsh-tools' does not provide an export named 'ToolExecutorUnavailableError' |
| 22 | `native-result` | FAIL | 6 of 13 check(s) failed | FAIL | 6 of 13 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 23 | `niubash-consumer` | FAIL | 1 of 11 check(s) failed | PASS | all 11 checks passed | cleared | — |
| 24 | `niubash-security-host` | FAIL | 1 of 11 check(s) failed | PASS | all 11 checks passed | cleared | — |
| 25 | `ops-ptc-mode` | FAIL | 3 of 3 check(s) failed | FAIL | 3 of 3 check(s) failed | retained-failure | ValidationError: invalid config: |
| 26 | `permissions` | TIMEOUT | — | TIMEOUT | — | retained-failure | — |
| 27 | `preset-registration` | FAIL | 3 of 24 check(s) failed | PASS | all 24 checks passed | cleared | — |
| 28 | `progressive-loop` | FAIL | 7 of 8 check(s) failed | FAIL | 7 of 8 check(s) failed | retained-failure | ValidationError: invalid config: |
| 29 | `prompt-injection` | FAIL | 10 of 10 check(s) failed | FAIL | 10 of 10 check(s) failed | retained-failure | ValidationError: invalid config: |
| 30 | `prompt-user-teaching` | FAIL | 3 of 3 check(s) failed | FAIL | 3 of 3 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 31 | `ptc-composition` | FAIL | 5 of 5 check(s) failed | FAIL | 5 of 5 check(s) failed | retained-failure | TypeError: ctx.get(...).executable is not a function |
| 32 | `ptc-config-truth` | FAIL | 9 of 13 check(s) failed | FAIL | 9 of 13 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 33 | `ptc-cost-accounts` | FAIL | 2 of 2 check(s) failed | FAIL | 2 of 2 check(s) failed | retained-failure | ValidationError: invalid config: |
| 34 | `ptc-cost` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | Error: PTC declarations did not become available |
| 35 | `ptc-departure` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 36 | `ptc-full-disclosure` | FAIL | 8 of 8 check(s) failed | FAIL | 8 of 8 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 37 | `ptc-grant-lifecycle` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | TypeError: tools.executable is not a function |
| 38 | `ptc-guidance-cleanup` | FAIL | 6 of 6 check(s) failed | FAIL | 6 of 6 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 39 | `ptc-hide-official` | FAIL | 13 of 13 check(s) failed | FAIL | 13 of 13 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 40 | `ptc-sdk` | TIMEOUT | — | TIMEOUT | — | retained-failure | Error: timed out after 30000 ms waiting for the PTC row has attached stable scoped definitions |
| 41 | `ptc-two-tier-matrix` | FAIL | 16 of 16 check(s) failed | FAIL | 16 of 16 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 42 | `ptc` | FAIL | — | FAIL | — | retained-failure | Error: timed out after 30000 ms waiting for the PTC row attaches each scoped definition |
| 43 | `publication-reentry-rows` | FAIL | 1 of 10 check(s) failed | FAIL | 1 of 10 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 44 | `publication-reload` | FAIL | 1 of 8 check(s) failed | FAIL | 1 of 8 check(s) failed | retained-failure | TypeError: tools.definitions is not a function |
| 45 | `resident-switch` | FAIL | 24 of 25 check(s) failed | FAIL | 24 of 25 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 46 | `result-storage-cache-prep` | FAIL | 1 of 8 check(s) failed | FAIL | 1 of 8 check(s) failed | retained-failure | Error: The host tools service does not expose definitions(); a caller that needs it cannot read the tool registry |
| 47 | `session-incremental` | FAIL | 2 of 2 check(s) failed | FAIL | 2 of 2 check(s) failed | retained-failure | TypeError: tools.executable is not a function |
| 48 | `session-lifecycle` | FAIL | 2 of 3 check(s) failed | FAIL | 2 of 3 check(s) failed | retained-failure | TypeError: tools.executable is not a function |
| 49 | `settings-disclosure-e2e` | FAIL | 3 of 3 check(s) failed | FAIL | 3 of 3 check(s) failed | retained-failure | TypeError: ctx.get(...).definitions is not a function |
| 50 | `settings-wizard` | FAIL | 2 of 17 check(s) failed | FAIL | 2 of 17 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: |
| 51 | `shared-file-mutations` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | TypeError: tools.definitions is not a function |
| 52 | `shared-file-read-contracts` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | TypeError: tools.definitions is not a function |
| 53 | `standard-mode-costs` | FAIL | 3 of 5 check(s) failed | FAIL | 3 of 5 check(s) failed | retained-failure | TypeError: Cannot read properties of undefined (reading 'apply') |
| 54 | `tool-change-scopes` | FAIL | 1 of 1 check(s) failed | FAIL | 1 of 1 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: only an actual resolve pays its admission probe |
| 55 | `wsl-prepare-merge` | FAIL | 1 of 3 check(s) failed | FAIL | 1 of 3 check(s) failed | retained-failure | AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: |

### 5.2 6 套“转绿”的确认：都不能算 rc.1 修复

| 套件 | alpha.1 | rc.1 | 确认证据 | 归因 |
| --- | --- | --- | --- | --- |
| `bash-ipc` | TIMEOUT 122.32s | PASS，97.62s，all 8 checks | 0124 §5.2 已记录同一现象：过滤组单套 34s 全绿；本轮全量也在 120s 内 | 16 worker 时序，不是产品修复 |
| `bash-ipc-cache` | FAIL 1/9（并发下 `forced.removed` 期望 `['stage-being-written']` 实得 `[]`） | PASS 9/9 | 0124 §6.5 的过滤组单套已全绿；本轮全量也未复现 | 并发时序 |
| `file-operations` | TIMEOUT 122.27s（套件已打印 all 14 checks passed） | PASS，119.53s，all 14 checks | 0124 §6.5 单套 47s 通过 | 退出/句柄与并发，不是产品修复 |
| `niubash-security-host` | FAIL 1/11（执行后载荷非逐字节相同） | PASS 11/11，49.97s | 0124 §6.5 干净载荷单套 11/11；本轮全量未出现共享载荷被并发执行的情况 | 测试隔离/载荷状态 |
| `preset-registration` | FAIL 3/24（旧行名 `tool-executor-ptc` 未产出；`dsh-app-boot` 意外可解析） | PASS 24/24（全量 3.31s、单套 2s） | **本轮 TEMP 在仓库外**：在仓库内的临时夹具上 `createRequire(…).resolve('@deepseek-ai/dsh-tool-registry-ptc')` 会沿目录上溯命中工作树的 `node_modules`（实测可解析），在仓库外返回 `MODULE_NOT_FOUND`（实测不可解析）。0124 §2 记录全部临时变量指向 `.tmp-0124-env` 与 `temp\TASK-0124`，目录布局也含 `tmp-0.3`/`tmp-0.2`，即 TEMP 在工作树内，因此走了“已解析”分支 | **环境布局差异**，不是 rc.1 修复；修复方向是夹具临时根必须在仓库外（W-R6） |
| `niubash-consumer` | FAIL 1/11（`external cat and awk resolve inside the reusable prepared payload`，`winuxcmd: command not found: awk`，exit 127） | PASS 1/1（全量 239s 轮内、单套 39s；含逐条 `ok external cat and awk resolve inside the reusable prepared payload`） | 载荷 `verifyNiubashTree` 通过（159 文件、112,859,468 字节，与冻结清单一致）；单套复跑仍绿 | **本轮无法复现**；0124 的单套“干净载荷”复跑仍红，说明两轮环境/载荷状态不同。不能当作 rc.1 修复，也不能据此解除 0124 的 D-04；需在受控干净载荷环境重做对照（W-R5） |

> 结论：6 套转绿中，4 套已由 alpha.1 自己的单套证据解释为并发/时序；1 套是本任务 TEMP 位置造成的环境差异；1 套无法复现且原因未定。**没有任何一套能归因到 rc.1 的主机 API 或本仓库代码变化**（rc.1 与 alpha.1 的 `src/` 读面文件逐字节相同，见 0125 §8.2）。

### 5.3 2 套新增失败：声明切换 × 未改断言

| 套件 | rc.1 结果 | 首错断言 | 直接原因 | 修复归属 |
| --- | --- | --- | --- | --- |
| `host-metadata` | FAIL 1/4（单套复现） | `test/host-metadata.test.mjs:24`：`assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '~4.1.0 \|\| 4.2.0-alpha.1 \|\| 4.2.0-alpha.2 \|\| 4.2.0-alpha.4')`，实际值多了 `\|\| ~4.2.0` | 该测试把 Cordis peer 字符串钉死为 alpha.4 时代的值；同一测试内还有两处会随后失败：`devDependencies['@deepseek-ai/cordis']` 期望 `4.2.0-alpha.4`（实际 `4.2.0`），以及 `semver.satisfies('4.2.0'/'4.2.1', cordisRange)` 期望 `false`（实际 `true`）。测试在第一条就中止，后两条未执行到 | **W-R1**（同步版本矩阵断言；不改声明） |
| `integration-host-floor` | FAIL 1/22（单套复现） | `test/integration-host-floor.test.mjs:51`：`assert.equal(allowed, supported.includes(version))`，`0.3.0-rc.1` 的 `allowed=true` 但 `supported` 数组不含它（该测试还把 `0.3.0-rc.1` 放在 `unsupported` 列表第 46 行） | 测试的接受/拒绝清单固定为 alpha.1 边界；新声明正确接受 rc.1，测试未同步 | **W-R1** |

这两套是本任务**唯一的 rc.1 新增失败**，且都只与声明面有关；它们不改变 §4.3 的 A–J 归因，也不影响 `validate-manifest`（矩阵已同步）。按任务“断言未动”的要求，本轮不做修复。

### 5.4 对照结论

- **保留（49）**：A–J 组首错逐套相同，rc.1 没有把任何遗留问题变成新的产品问题，也没有把任何遗留问题掩盖成通过。
- **清零（6）**：见 §5.2，均有环境/时序/载荷解释，不写入 rc.1 成果。
- **新增（2）**：见 §5.3，是声明面与未同步测试的预期碰撞。
- **skip（4）**：集合与 alpha.1 完全一致。
- **继续通过（245）**：即 alpha.1 的 247 套通过减去本轮 2 套新增失败；0124 报告中 0103 的 41 行已清零项继续通过（其中 `preset-registration` 见 §5.2 的环境说明）。

## 6. rc.1 修复波次拆分建议

> 划分原则：先让“测量工具”正确（W-R1），再迁移读面/夹具（最大的 A/B/C 组），再修真实回归（F/G），然后处理需要维护者裁定的载荷/环境项（R4/R5），最后是观测与文档。**所有波次都不得通过弱化断言或延长超时达成**；超时预算保持 `test/run.mjs` 的 120s/300s 默认值。

| 波次 | 优先级 | 范围 | 依赖 | 验收口径 |
| --- | --- | --- | --- | --- |
| **W-R1 声明矩阵同步** | P0（先做） | `test/host-metadata.test.mjs` 的 3 处 Cordis 断言、`test/integration-host-floor.test.mjs` 的 `supported`/`unsupported` 清单；若维护者选择精确 `4.2.0` 而非本任务采用的 `~4.2.0`（0125 建议写法），同步改 peer 与两处断言 | 无（本任务的声明已就位） | 两套全绿；矩阵仍拒绝 `0.2.3-0`、`0.3.0`、`0.3.0-alpha.0/2`，仍接受 0.2.x 线与 alpha.1/rc.1 |
| **W-R2 读面与夹具迁移** | P0（最大） | W-R2a：A 组 27 套改用 `registrations.getAll`/`registered`/`names`/`ToolStep` 等 0.3 读法（rc.1 与 alpha.1 字节相同，0125 §3 的结论可直接复用）；W-R2b：B 组 6 套夹具的 `agents` 配置、C 组 3 套夹具补齐真实 `seq`/事件形状 | W-R1（否则声明失败与读面失败混在一起） | 30 套（A+B+C）全绿；断言期望不改，只改夹具/调用面 |
| **W-R3 真实回归与行为断言** | P0 | F 组 `discovery-external-lazy`、`publication-reentry-rows`（alpha.1 已判定真实回归，**先摘掉**，不能算 rc.1 新增）；G 组 `modes`、`tool-change-scopes`、`native-guidance`、`integration-diagnostics`、`mount` | W-R2a（G 组部分断言依赖读面） | 7 套全绿或逐套给出维护者豁免；每套保留独立首错证据 |
| **W-R4 G-02 导出差异** | P1 | `native-ptc-shared-source`：`@deepseek-ai/dsh-tools` 的 `ToolExecutorUnavailableError` 在 rc.1 仍不存在；决定是改用新错误面还是登记为宿主导出差异 | 可与 W-R2/W-R3 并行 | 导入期不再 `SyntaxError`；错误码语义在测试中固定 |
| **W-R5 载荷与环境裁定** | P1 | `niubash-consumer`（D-04：干净载荷受控复测，确认 awk 路径）、`settings-wizard`（符号链接能力 + `failed`/`unavailable` 双方言断言）、`wsl-prepare-merge`（TEMP 盘符假设） | 需要维护者给 D-04/D-07/D-08 的裁定（0124 §4） | 每项有“修”或“书面豁免”的明确结论；不得只靠改测试期望 |
| **W-R6 测试隔离** | P1 | `permissions` 的 120s 到期限（单套 61s）、共享 Niubash staged 载荷、临时根必须在仓库外（解释 `preset-registration` 与部分模块解析差异）、16 worker 调度 | 无（与环境波次可并行） | 全量中 `permissions` 不再到期限；`preset-registration` 在任何 TEMP 位置都稳定；不延长超时 |
| **W-R7 alpha.3 方言取舍** | P2 | `alpha3-tools-compat`、`alpha3-publication-compat`：rc.1 仍红（与 alpha.1 相同）；明确 alpha.3 是否仍在支持面 | 维护者范围决策（0124 D-02/D-09 风格） | 要么纳入修复，要么在发布说明中列为不在支持面 |
| **W-R8 事实底座与 rc.1 冒烟** | P2 | `docs/宿主集成.md`/`docs/host-integration.md`、`docs/EXECUTOR-COMPAT.md`、TASK-0104 系列中的 `0.3.0-alpha.1` 断言刷新；真实 rc.1 宿主加载/工具可见/设置页/worker 冒烟；Windows Job `JOB_OBJECT_LIMIT_BREAKAWAY_OK` 的定向实测；浏览器实机（0124 N-01） | W-R1 之后；冒烟可并行 | 文档与声明一致；冒烟四项有实机证据；breakaway 观察有结论 |
| **发布门禁** | P0（最后） | `cargo test --workspace --locked`、`npm run build:ptc`、`node scripts/verify-gate.mjs --skip-install`（0124 D-05）；worker 证据前提（D-01）；TUI 2 套 skip（D-06） | Rust 1.97.1 环境与维护者裁定 | 全门禁退出 0；worker 来源/哈希有书面接受；TUI 有复跑或豁免 |

**依赖顺序**：`W-R1 → (W-R2a ∥ W-R2b) → W-R3 → W-R5/W-R6（并行）→ W-R4（任意时点）→ W-R7（范围决策前置，但修复最后）→ W-R8 → 发布门禁`。不允许跳 W-R1 直接全量“判绿”，否则声明失败会持续污染读数。

**不得混入的项**：不得把 §5.2 的 6 套转绿当作 rc.1 成果写进发布说明；不得把 alpha.1 的 F/G 组问题记成 rc.1 新增；不得用 `--force`/`--legacy-peer-deps` 解决 `ERESOLVE`；不得降低 306 套清单或跳过任何套件来提升通过率。

## 7. 边界、未做的事与残余风险

1. **未修任何失败**：本轮没有改 `test/**`、`src/**`、`lib/**`、`native/**`；没有改任何断言、没有改超时、没有 `DSH_OPS_ALLOW_SKIPS`/`DSH_OPS_REQUIRE_RUNTIME` 之类的掩盖开关。新增的 2 套声明失败是预期结果，交给 W-R1。
2. **未跑真实 rc.1 宿主冒烟**：本任务只做依赖切换与全量归因，未安装独立 `@deepseek-ai/dsh@0.3.0-rc.1` profile；因此**不能**把“依赖树可安装 + 全量结果与 alpha.1 一致”外推成“rc.1 宿主可加载 OPS”。该证据在 W-R8。
3. **未跑发布门禁**：缺 Rust，`cargo test`、`build:ptc`、`verify-gate` 未执行（0124 D-05 原样保留）。静态门禁（build/typecheck/size/manifest）全绿。
4. **worker 证据前提**：复用的是同源码重建的 `1096C5FE…` 产物，不是 0124 D-01 点名的 `4c0c4174…`；`git diff --quiet 0d668cec HEAD -- native` 与 `3152ea4f HEAD -- native` 均退出 0。是否接受该前提仍需维护者按 D-01 裁定。
5. **符号链接能力缺失**：`settings-wizard` 的 EPERM 与 `failed`/`unavailable` 断言两项原样保留（0124 D-07）。
6. **TUI 两套 skip**：`tui-host`、`tui-native` 仍缺外部检出（0124 D-06）；发布判据不变的结论是“不得按通过计”。
7. **`niubash-consumer` 的不可复现**：本轮全量与单套都绿，但 0124 的单套干净载荷复跑曾稳定复现 `awk` 127；本报告不宣布 D-04 解除，只登记“需要受控对照”。
8. **`preset-registration` 的环境敏感性**：本轮转绿已被证明与 TEMP 是否在仓库内有关（§5.2），不是产品状态；任何后续“绿/红”读数都必须带上临时根位置这个前提。
9. **不变量**：`test/**` 的断言、超时、套件清单（306）都未动；`git status` 最终只含本任务的 4 个源码/文档改动加本报告。

## 8. 可复核性

| 项 | 位置 |
| --- | --- |
| 基线 | `git rev-parse HEAD` = `dfca5fb63c063c068970732c29d17f54840455e8`；开工 `git status --porcelain` 为空；无 upstream、未 push |
| 权威全量日志 | `temp\TASK-0126\logs-full-rc1b.log`（`51 of 306 … in 239s`）；非权威首轮 `logs-full-rc1.log`（未设 Niubash 变量，已主动中止） |
| 逐套机器可读结果 | `temp\TASK-0126\per-suite-rc1.{json,csv}`（306 行，含 `status/seconds/report/firstFailCheck/firstError`） |
| 对照基线 | `temp\TASK-0124\logs\per-suite-0.3-run2.json`（alpha.1，306 行） |
| 单套复跑 | `temp\TASK-0126\single-{permissions,preset-registration,niubash-consumer,host-metadata,integration-host-floor}.log`；`ptc-sdk` 单套在外部截止后终止，结果以全量 TIMEOUT 为准 |
| 依赖证据 | `package-lock.alpha1.json`（旧锁副本）、`temp\TASK-0126\version-table.md`（38 包声明/锁版本表）、`npm ls` 输出 |
| 静态门禁 | `temp\TASK-0126\logs-{build,typecheck,size,manifest}.log` |
| 环境收据 | worker `runtime\win32-x64\provenance.json`、`bash-ipc\provenance.json`、Niubash `runtime\win32-x64\niubash\provenance.json`；Bash/worker 哈希见 §3.1 |
| 证据生成脚本 | `temp\TASK-0126\{compare-lock,freeze-unrelated,version-table,parse-suites,compare-suites,emit-tables,check-markers}.mjs`（均在工作树外，可重跑） |

## 附录 A：全量 306 套逐套状态

> 由 `per-suite-rc1.json` 直接生成；`PASS` 为退出 0 且无失败标记，`FAIL` 为退出非 0，`TIMEOUT` 为超过套件期限，`SKIP` 为显式 skip。

| suite | status | seconds | suite report |
| --- | --- | ---: | --- |
| `adapter-boundary` | PASS | 3.7 | all 4 checks passed |
| `additional-write-roots` | PASS | 1.15 | all 3 checks passed |
| `alpha3-publication-compat` | FAIL | 3.41 | 2 of 6 check(s) failed |
| `alpha3-tools-compat` | FAIL | 0.43 | 1 of 6 check(s) failed |
| `audit-store-paths` | PASS | 4.74 | all 63 checks passed |
| `authority` | PASS | 3.85 | all 12 checks passed |
| `bash-ipc-build` | PASS | 0.99 | all 2 checks passed |
| `bash-ipc-cache` | PASS | 0.77 | all 9 checks passed |
| `bash-ipc-roots` | PASS | 49.37 | all 4 checks passed |
| `bash-ipc` | PASS | 97.62 | all 8 checks passed |
| `bash-runtime-diagnostics` | PASS | 0.5 | all 7 checks passed |
| `bash-unavailable-notice` | PASS | 0.73 | all 1 checks passed |
| `bash-workdir` | PASS | 0.18 | all 8 checks passed |
| `batching-examples` | PASS | 3.57 | all 4 checks passed |
| `batching-guidance` | PASS | 0.55 | all 37 checks passed |
| `batching-trigger` | PASS | 0.16 | all 26 checks passed |
| `bench-aggregate` | PASS | 0.17 | all 10 checks passed |
| `bench-call-versions` | FAIL | 0.79 | 3 of 6 check(s) failed |
| `bench-calls` | PASS | 0.6 | all 19 checks passed |
| `bench-ci` | PASS | 0.21 | all 6 checks passed |
| `bench-cli` | PASS | 0.43 | all 12 checks passed |
| `bench-compare-core` | PASS | 0.2 | all 12 checks passed |
| `bench-compare` | PASS | 0.56 | all 11 checks passed |
| `bench-conditions` | PASS | 2.09 | all 6 checks passed |
| `bench-fixtures` | PASS | 0.9 | all 16 checks passed |
| `bench-gates` | PASS | 2.38 | all 11 checks passed |
| `bench-index-ab` | PASS | 12.3 | all 3 checks passed |
| `bench-integrity` | PASS | 3.87 | all 5 checks passed |
| `bench-observe` | PASS | 0.38 | all 8 checks passed |
| `bench-panel` | PASS | 1.15 | all 6 checks passed |
| `bench-platform` | PASS | 0.53 | all 6 checks passed |
| `bench-run-session` | PASS | 1.75 | all 9 checks passed |
| `bench-schedule` | PASS | 0.96 | all 19 checks passed |
| `bench-seal` | PASS | 1.22 | all 13 checks passed |
| `bench-setup-preflight` | PASS | 1.02 | all 14 checks passed |
| `bench-setup-profile` | PASS | 1.01 | all 15 checks passed |
| `bench-switches` | PASS | 1.75 | all 10 checks passed |
| `bench-tools` | PASS | 18.59 | all 12 checks passed |
| `bench-tracks` | PASS | 0.49 | all 10 checks passed |
| `bench-verify` | PASS | 1.94 | all 8 checks passed |
| `bin` | PASS | 38.97 | all 21 checks passed |
| `build` | PASS | 23.9 | all 4 checks passed |
| `bundle-startup` | PASS | 24.84 | all 4 checks passed |
| `cache-cli` | PASS | 5.43 | all 9 checks passed |
| `call-budget` | PASS | 0.7 | all 3 checks passed |
| `canonical-file-runtime` | FAIL | 4.99 | 1 of 2 check(s) failed |
| `canonical-output` | PASS | 0.3 | all 10 checks passed |
| `canonical-projection-prototype` | PASS | 2.28 | all 2 checks passed |
| `capabilities` | PASS | 0.27 | all 7 checks passed |
| `catalogue-consistency` | PASS | 1.02 | all 6 checks passed |
| `cli-integrity` | PASS | 20.2 | all 3 checks passed |
| `client-remote-access` | PASS | 1.8 | all 4 checks passed |
| `client-settings-plugin-manager` | PASS | 2.25 | all 10 checks passed |
| `compat-alias` | PASS | 0.26 | all 4 checks passed |
| `component-migration` | PASS | 2.32 | all 3 checks passed |
| `config-updates` | PASS | 1.08 | all 20 checks passed |
| `config` | PASS | 0.21 | all 6 checks passed |
| `consumer-assembly` | PASS | 3.5 | all 17 checks passed |
| `consumer-identity` | PASS | 0.15 | — |
| `context-read-dedup` | FAIL | 14.29 | 18 of 18 check(s) failed |
| `context-read-files` | FAIL | 5.32 | 5 of 5 check(s) failed |
| `context-root` | PASS | 0.2 | all 5 checks passed |
| `credential-denial` | FAIL | 1.68 | 2 of 3 check(s) failed |
| `credential-fence` | PASS | 1.06 | all 11 checks passed |
| `discovery-attachment` | FAIL | 5.91 | 2 of 7 check(s) failed |
| `discovery-catalog` | PASS | 2.18 | all 12 checks passed |
| `discovery-composition` | FAIL | 10.34 | 6 of 7 check(s) failed |
| `discovery-deferred-rejection` | PASS | 1.19 | all 5 checks passed |
| `discovery-external-lazy` | FAIL | 1.13 | 1 of 1 check(s) failed |
| `discovery-feedback-loop` | PASS | 2.3 | all 3 checks passed |
| `discovery-incremental` | PASS | 30.05 | all 5 checks passed |
| `discovery-lazy-family` | PASS | 2.02 | all 1 checks passed |
| `discovery-lazy-invalidation` | PASS | 45.01 | all 1 checks passed |
| `discovery-probe-memo` | PASS | 2.87 | all 2 checks passed |
| `discovery-shared-source` | FAIL | 1.69 | 1 of 1 check(s) failed |
| `discovery` | PASS | 5.42 | all 14 checks passed |
| `disk-ownership` | PASS | 0.42 | all 10 checks passed |
| `disk-status` | PASS | 3.93 | all 10 checks passed |
| `docs-facts` | PASS | 0.87 | all 7 checks passed |
| `docx-host` | PASS | 22.52 | all 5 checks passed |
| `docx-worker` | PASS | 3.86 | all 13 checks passed |
| `download-guard-detect` | PASS | 0.16 | — |
| `download-guard-dispatch` | PASS | 1.99 | all 1 checks passed |
| `download-guard-edge` | PASS | 2.87 | all 7 checks passed |
| `download-guard-mount` | PASS | 1.39 | all 5 checks passed |
| `download-guard-policy` | PASS | 0.33 | — |
| `download-guard-row` | PASS | 0.41 | all 7 checks passed |
| `external-discovery` | PASS | 2.07 | all 7 checks passed |
| `file-args` | PASS | 0.3 | all 8 checks passed |
| `file-asar-path` | PASS | 0.54 | all 2 checks passed |
| `file-batching-worker` | PASS | 2.63 | all 8 checks passed |
| `file-contract` | PASS | 0.21 | all 8 checks passed |
| `file-escaped-edit` | PASS | 0.56 | all 5 checks passed |
| `file-metadata` | PASS | 67.16 | all 5 checks passed |
| `file-operations` | PASS | 119.53 | all 14 checks passed |
| `file-sdk-render` | PASS | 0.43 | all 15 checks passed |
| `fixture-owner` | PASS | 2.15 | all 7 checks passed |
| `gate-output` | PASS | 0.67 | all 1 checks passed |
| `grep-definitions` | PASS | 0.85 | all 4 checks passed |
| `grep-multiline` | PASS | 1.22 | all 6 checks passed |
| `grep-pagination` | PASS | 2.7 | all 4 checks passed |
| `hardening` | PASS | 0.58 | all 2 checks passed |
| `host-metadata` | FAIL | 1.12 | 1 of 4 check(s) failed |
| `host-scope-source` | PASS | 1.12 | all 6 checks passed |
| `index-cache` | PASS | 0.22 | all 8 checks passed |
| `index-mode-diagnostics` | PASS | 1.91 | all 1 checks passed |
| `inspect-hex` | PASS | 0.64 | all 2 checks passed |
| `install-channel` | PASS | 17.08 | all 4 checks passed |
| `integration-diagnostics` | FAIL | 1.82 | 2 of 6 check(s) failed |
| `integration-host-floor` | FAIL | 2.23 | 1 of 22 check(s) failed |
| `integration-status-builtin` | PASS | 1.55 | all 3 checks passed |
| `job-wait-guidance` | PASS | 2.23 | all 2 checks passed |
| `kernel-errors` | PASS | 0.11 | all 3 checks passed |
| `kernel-types` | PASS | 7.8 | all 1 checks passed |
| `linux-args` | PASS | 3.37 | all 14 checks passed |
| `linux-attributes` | SKIP | 0.16 | skipped (inode identity, POSIX mode bits and sparse allocation are POSIX-only concepts) |
| `linux-paths` | PASS | 1.49 | all 8 checks passed |
| `linux-protocol` | PASS | 1.65 | all 4 checks passed |
| `linux-sandbox` | PASS | 0.66 | all 5 checks passed |
| `linux-scope` | PASS | 0.88 | all 5 checks passed |
| `linux-shell` | SKIP | 0.7 | skipped (this suite's subject is the POSIX bash rung; it asserts Windows separately and runs on a POSIX host) |
| `lock-sidecar` | PASS | 1.2 | all 4 checks passed |
| `manifest` | PASS | 0.36 | all 16 checks passed |
| `mode-contract-audit` | FAIL | 62.41 | 4 of 4 check(s) failed |
| `modes` | FAIL | 96.5 | 6 of 12 check(s) failed |
| `mount` | FAIL | 19.65 | 1 of 54 check(s) failed |
| `native-guidance` | FAIL | 2.11 | 3 of 4 check(s) failed |
| `native-line-encoding` | PASS | 0.66 | all 2 checks passed |
| `native-projection` | PASS | 2.39 | all 5 checks passed |
| `native-providers-view` | FAIL | 0.77 | 1 of 2 check(s) failed |
| `native-ptc-shared-source` | FAIL | 0.91 | — |
| `native-ranges` | PASS | 0.6 | all 4 checks passed |
| `native-result` | FAIL | 35.76 | 6 of 13 check(s) failed |
| `native-summary` | PASS | 0.24 | all 6 checks passed |
| `niubash-consumer` | PASS | 39.11 | all 11 checks passed |
| `niubash-faces-consistency` | PASS | 36.25 | all 6 checks passed |
| `niubash-payload-integration` | PASS | 42.38 | all 3 checks passed |
| `niubash-payload` | PASS | 0.42 | all 3 checks passed |
| `niubash-preparation` | PASS | 26.75 | all 18 checks passed |
| `niubash-prepared-cache` | PASS | 0.35 | all 2 checks passed |
| `niubash-security-host` | PASS | 49.97 | all 11 checks passed |
| `niubash-security` | PASS | 0.58 | all 4 checks passed |
| `niubash-workspace-mode` | PASS | 2.68 | all 1 checks passed |
| `official-tool-hiding` | PASS | 2.39 | all 36 checks passed |
| `ops-panel-collect` | PASS | 2.91 | all 17 checks passed |
| `ops-ptc-mode` | FAIL | 2.2 | 3 of 3 check(s) failed |
| `output-budget` | PASS | 3.13 | all 4 checks passed |
| `package-source` | PASS | 19.04 | all 1 checks passed |
| `panel-capture-dom` | PASS | 1.49 | all 1 checks passed |
| `panel-event-fields` | PASS | 0.39 | all 12 checks passed |
| `panel-prune-fold` | PASS | 2.26 | all 15 checks passed |
| `panel-ptc-host` | PASS | 3.73 | all 4 checks passed |
| `panel-records` | PASS | 0.75 | all 3 checks passed |
| `panel-recovery` | PASS | 1.51 | all 11 checks passed |
| `panel-serve` | PASS | 2.62 | all 7 checks passed |
| `panel-stop` | PASS | 1.08 | all 3 checks passed |
| `pdf-host` | PASS | 20.35 | all 5 checks passed |
| `pdf-indirect-length` | PASS | 0.65 | all 3 checks passed |
| `pdf-worker` | PASS | 3.55 | all 14 checks passed |
| `permissions` | TIMEOUT | 120.81 | — |
| `platform-defaults` | PASS | 2.07 | all 6 checks passed |
| `policy` | PASS | 0.21 | all 15 checks passed |
| `prepack` | PASS | 2.14 | all 3 checks passed |
| `presentation-context` | PASS | 1.34 | all 5 checks passed |
| `presentation-readiness` | PASS | 9.75 | all 6 checks passed |
| `presentation-rebuild` | PASS | 1.48 | all 1 checks passed |
| `preset-default-leftover` | PASS | 0.56 | all 4 checks passed |
| `preset-fragment` | PASS | 0.54 | all 4 checks passed |
| `preset-integration` | PASS | 3.26 | all 13 checks passed |
| `preset-registration` | PASS | 3.08 | all 24 checks passed |
| `probe-isolation` | PASS | 2.83 | all 13 checks passed |
| `profile-temp` | PASS | 4.52 | all 12 checks passed |
| `progressive-loop` | FAIL | 2.08 | 7 of 8 check(s) failed |
| `prompt-budget` | PASS | 5.17 | all 1 checks passed |
| `prompt-injection-types` | PASS | 1.83 | all 1 checks passed |
| `prompt-injection` | FAIL | 0.56 | 10 of 10 check(s) failed |
| `prompt-ownership` | PASS | 1.63 | all 4 checks passed |
| `prompt-user-teaching` | FAIL | 2.1 | 3 of 3 check(s) failed |
| `provision-reclaim` | PASS | 0.88 | all 7 checks passed |
| `ptc-audit-refs` | PASS | 14.21 | all 10 checks passed |
| `ptc-composition` | FAIL | 1.54 | 5 of 5 check(s) failed |
| `ptc-config-truth` | FAIL | 3.45 | 9 of 13 check(s) failed |
| `ptc-cost-accounts` | FAIL | 2.26 | 2 of 2 check(s) failed |
| `ptc-cost` | FAIL | 6.8 | 1 of 1 check(s) failed |
| `ptc-declaration-surface` | PASS | 1.6 | all 11 checks passed |
| `ptc-deferred-rejection` | PASS | 1.33 | all 4 checks passed |
| `ptc-departure` | FAIL | 1.76 | 1 of 1 check(s) failed |
| `ptc-directory` | PASS | 11.62 | all 22 checks passed |
| `ptc-disclosure-policy` | PASS | 0.24 | all 8 checks passed |
| `ptc-full-disclosure` | FAIL | 2.75 | 8 of 8 check(s) failed |
| `ptc-grant-lifecycle` | FAIL | 1.6 | 1 of 1 check(s) failed |
| `ptc-guidance-cleanup` | FAIL | 1.9 | 6 of 6 check(s) failed |
| `ptc-hide-official` | FAIL | 2.4 | 13 of 13 check(s) failed |
| `ptc-native-precheck` | PASS | 1.24 | all 2 checks passed |
| `ptc-outcome` | PASS | 0.3 | all 17 checks passed |
| `ptc-projection-worker` | PASS | 1.66 | all 10 checks passed |
| `ptc-schema` | PASS | 0.31 | all 2 checks passed |
| `ptc-sdk-declarations` | PASS | 0.2 | all 2 checks passed |
| `ptc-sdk` | TIMEOUT | 120.09 | — |
| `ptc-surface-lock` | PASS | 0.45 | all 8 checks passed |
| `ptc-surface` | PASS | 0.95 | all 4 checks passed |
| `ptc-two-tier-matrix` | FAIL | 3.03 | 16 of 16 check(s) failed |
| `ptc` | FAIL | 36.1 | — |
| `publication-boundary` | PASS | 0.17 | all 2 checks passed |
| `publication-controller-restart` | PASS | 1.15 | all 4 checks passed |
| `publication-fail-open` | PASS | 1.14 | all 4 checks passed |
| `publication-lease-state` | PASS | 0.52 | all 5 checks passed |
| `publication-legacy-admission-surface` | PASS | 1 | all 1 checks passed |
| `publication-lifecycle` | PASS | 0.56 | all 10 checks passed |
| `publication-reentry-rows` | FAIL | 8.78 | 1 of 10 check(s) failed |
| `publication-reentry` | PASS | 3.54 | all 9 checks passed |
| `publication-registrar` | PASS | 1.01 | all 22 checks passed |
| `publication-reload` | FAIL | 0.75 | 1 of 8 check(s) failed |
| `publication-root-guard` | PASS | 0.18 | all 3 checks passed |
| `publication-scope-owner` | PASS | 0.95 | all 3 checks passed |
| `pwsh-upgrade` | PASS | 29.32 | all 10 checks passed |
| `read-files-host` | PASS | 1.27 | all 4 checks passed |
| `release-scope` | PASS | 19.54 | all 11 checks passed |
| `release-tar-modes` | PASS | 37.17 | all 5 checks passed |
| `replace-concurrency` | PASS | 0.56 | all 2 checks passed |
| `replace-size` | PASS | 0.97 | all 3 checks passed |
| `replacements-admission-legacy` | PASS | 0.18 | all 3 checks passed |
| `replacements-admission` | PASS | 1.46 | all 11 checks passed |
| `replacements-lifecycle` | PASS | 0.98 | all 7 checks passed |
| `resident-switch` | FAIL | 4.94 | 24 of 25 check(s) failed |
| `resident-tools` | PASS | 5.75 | all 4 checks passed |
| `result-cache-gc` | PASS | 1.42 | all 4 checks passed |
| `result-lifecycle` | PASS | 0.63 | all 5 checks passed |
| `result-references` | PASS | 13.67 | all 12 checks passed |
| `result-spill` | PASS | 2.08 | all 12 checks passed |
| `result-storage-cache-prep` | FAIL | 20.77 | 1 of 8 check(s) failed |
| `result-storage-host` | PASS | 16.39 | all 5 checks passed |
| `review-snapshot` | PASS | 4.38 | all 7 checks passed |
| `runtime-version` | PASS | 0.4 | all 3 checks passed |
| `safety-atomicity` | PASS | 7.82 | all 4 checks passed |
| `scoped-native-inheritance` | PASS | 1.36 | all 1 checks passed |
| `scoped-tools-delay` | PASS | 0.89 | all 4 checks passed |
| `search-coverage` | PASS | 1.46 | all 10 checks passed |
| `search-early-exit` | PASS | 0.94 | all 6 checks passed |
| `search-profiling` | PASS | 0.29 | all 1 checks passed |
| `session-cwd` | PASS | 4.77 | all 6 checks passed |
| `session-idempotent-reconcile` | PASS | 1.02 | all 4 checks passed |
| `session-incremental` | FAIL | 1.69 | 2 of 2 check(s) failed |
| `session-lifecycle` | FAIL | 1.36 | 2 of 3 check(s) failed |
| `settings-client` | PASS | 2.51 | all 3 checks passed |
| `settings-disclosure-e2e` | FAIL | 2.71 | 3 of 3 check(s) failed |
| `settings-editor` | PASS | 2.1 | all 13 checks passed |
| `settings-host` | PASS | 2.69 | all 11 checks passed |
| `settings-rows` | PASS | 0.29 | all 16 checks passed |
| `settings-runtime` | PASS | 1.25 | all 14 checks passed |
| `settings-ui` | PASS | 3.87 | all 27 checks passed |
| `settings-wizard-ui` | PASS | 1.31 | all 5 checks passed |
| `settings-wizard` | FAIL | 1.08 | 2 of 17 check(s) failed |
| `shared-file-cancellation` | PASS | 2.69 | all 1 checks passed |
| `shared-file-mutations` | FAIL | 1.39 | 1 of 1 check(s) failed |
| `shared-file-read-contracts` | FAIL | 1.4 | 1 of 1 check(s) failed |
| `shell-slot` | PASS | 8.95 | all 21 checks passed |
| `shells-bash-run` | PASS | 0.82 | all 16 checks passed |
| `shells-bash-tool` | PASS | 0.47 | all 6 checks passed |
| `shells-electron-runner` | PASS | 0.21 | all 7 checks passed |
| `shells-env` | PASS | 0.28 | all 2 checks passed |
| `shells-execution` | PASS | 0.22 | all 5 checks passed |
| `shells-full-access-confinement` | PASS | 5.47 | all 1 checks passed |
| `shells-guards` | PASS | 0.71 | all 7 checks passed |
| `shells-host` | PASS | 0.66 | all 30 checks passed |
| `shells-incremental` | PASS | 0.68 | all 2 checks passed |
| `shells-input` | PASS | 1.78 | all 2 checks passed |
| `shells-job-promoted-guidance` | PASS | 0.24 | all 2 checks passed |
| `shells-json-digest` | PASS | 2.81 | all 8 checks passed |
| `shells-manager` | PASS | 3.95 | all 9 checks passed |
| `shells-msys-shared-section` | PASS | 4.74 | all 1 checks passed |
| `shells-niubash-prepared-boundary` | PASS | 1.87 | all 1 checks passed |
| `shells-patch` | PASS | 0.42 | all 5 checks passed |
| `shells-presentation` | PASS | 0.22 | all 5 checks passed |
| `shells-preset-handoff` | PASS | 0.83 | all 5 checks passed |
| `shells-resolution` | PASS | 1.12 | all 22 checks passed |
| `shells-session` | PASS | 6.69 | all 6 checks passed |
| `shells-spill-ledger` | PASS | 1.61 | all 6 checks passed |
| `shells-spill-retention` | PASS | 2.62 | all 13 checks passed |
| `shells-windows-startup` | PASS | 0.24 | all 2 checks passed |
| `standard-mode-costs` | FAIL | 0.75 | 3 of 5 check(s) failed |
| `suite-runner` | PASS | 9.65 | all 6 checks passed |
| `table-host` | PASS | 17.85 | all 6 checks passed |
| `table-worker` | PASS | 2.92 | all 12 checks passed |
| `tool-change-scopes` | FAIL | 4.66 | 1 of 1 check(s) failed |
| `tool-changes` | PASS | 0.09 | all 1 checks passed |
| `tool-index` | PASS | 0.25 | all 8 checks passed |
| `tools-contract-compat` | PASS | 0.21 | all 4 checks passed |
| `tui-activity` | PASS | 0.14 | all 12 checks passed |
| `tui-attention` | PASS | 0.09 | all 4 checks passed |
| `tui-host` | SKIP | 0.1 | skipped (set DSH_OPS_TUI_ROOT to a dsh-TUI checkout or built package) |
| `tui-native` | SKIP | 0.21 | skipped (set DSH_OPS_TUI_ROOT and DSH_OPS_TUI_WORKER (an explicitly source-built native worker)) |
| `tui-navigation` | PASS | 0.14 | all 5 checks passed |
| `tui-panel` | PASS | 0.21 | all 7 checks passed |
| `tui-result` | PASS | 0.18 | all 10 checks passed |
| `verify-gate` | PASS | 8.3 | all 1 checks passed |
| `windows-security` | PASS | 19.6 | all 4 checks passed |
| `wizard-parse` | PASS | 0.13 | all 7 checks passed |
| `worker-boundary` | PASS | 1.37 | all 10 checks passed |
| `worker-protocol` | PASS | 1.98 | all 6 checks passed |
| `workspace-acl` | PASS | 20.69 | all 8 checks passed |
| `workspace-language` | PASS | 3.06 | all 2 checks passed |
| `workspace-reparse-ready` | PASS | 20.74 | all 3 checks passed |
| `workspace-wsl-redirector` | PASS | 14.35 | all 2 checks passed |
| `wsl-prepare-merge` | FAIL | 0.9 | 1 of 3 check(s) failed |
| `wsl-readonly` | PASS | 0.42 | all 6 checks passed |

## 附录 B：与 0124 对照表的口径说明

- 0124 §4.2 的“55 套失败”= 51 FAIL + 4 TIMEOUT（`bash-ipc`、`file-operations`、`permissions`、`ptc-sdk`）；本轮“51 套失败”= 49 FAIL + 2 TIMEOUT（`permissions`、`ptc-sdk`）。两轮都以运行器三态为准，未把 skip 计入失败。
- 0124 §4.1 的“10 套导入期断言/无报告行”在本报告更正为 **3 套无报告行**（`consumer-identity`、`download-guard-detect`、`download-guard-policy`）；其余 7 套的套件报告标签含空格，实际跑过检查并打印了报告行。该更正不改变任何通过/失败计数。
- `niubash-consumer` 在 0124 的逐套 JSON 中标签被记成 `niubash-security-host`（该轮解析器串行标签问题）；本报告按**套件文件名**配对，避免标签错配。
