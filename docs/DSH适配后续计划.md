# DSH 适配后续计划（alpha.1 收尾与 rc.1 适配）

> 类型：备查计划。本文只记录已核实的事实、既定验收口径与顺序约束；不派生任务、不启动执行、不改动任何源码、依赖或既有文档。执行时仍以各任务书为唯一权威输入，本文只回答「先做什么、做到什么算完、按什么口径判」。
>
> 编写日期：2026-12-14 · 任务：TASK-0120 · 基线：`main @ 521cf4ad69a406cdc1101cb53f61d9da986c53a5`
>
> 事实界限：本文的**实测数字**全部引自既有任务证据文档（见 §7）；本次只做了静态复核（git 历史与冲突预演、文件计数与哈希、宿主源码检索），**未运行任何构建、测试或 CI**。凡标注「未复核」的项，后续任务必须自己重跑后再引用。

## 0. 一页速查

| 波次 | 目标 | 入口任务 | 出口（签收判据） | 当前状态 |
| --- | --- | --- | --- | --- |
| **W-A1** | alpha.1 收口 | TASK-0112（B1.1）、TASK-0115（B1.3） | 两任务合入主线，合入后各自套件在 0.3 与 0.2 双方言复跑全绿、0 skip、断言不缩水 | B1.1 可干净合入；B1.3 待 rebase 后合入 |
| **W-A2** | alpha.1 最终验收 | 收口后的 main | 0.3.0-alpha.1 全量 0 失败（只剩 2 个平台合法 skip）+ 0.2.3-alpha.2 不回归 + 真实宿主冒烟留证 + 发布门禁全绿 | 未开始 |
| **W-R0** | rc.1 差异扫描与事实底座 | 新任务（编号由台账分配） | 五类差异逐条有 rc.1 包内路径与行号；包级/宿主 API/依赖面地图更新完成 | 未开始（被 W-A2 阻塞） |
| **W-R1** | rc.1 依赖基线切换 | 新任务 | devDeps、peer/engines、锁文件切到 rc.1，独立提交，静态门禁全绿 | 未开始 |
| **W-R2** | rc.1 全量回归逐套归因 | 新任务 | 每个失败套件都有首错、分类、证据与波次归属；清单外新红单列 | 未开始 |
| **W-R3+** | 按缺口拆分的修复波次 | 逐波新任务 | 每波声明套件清单、双方言全绿、断言与超时口径不变 | 未开始 |

**三条铁律**

1. **顺序**：rc.1 的一切动作（含差异扫描）只在 alpha.1 全部收工（§2.6 的 DoD 全满足）后开始；G2 之前不创建、不启动任何 rc.1 波次任务，不混入当前波次。
2. **口径**：断言不缩水、不延长超时、不做 skip 掩盖、不做双方言单向验证；任何波次都不许为了「跑绿」放松（§4）。
3. **证据**：事实必须有出处（任务证据文档、宿主源码路径与行号、命令与退出码、检查数）；版本字符串本身不构成兼容结论。

## 1. 当前状态快照（2026-12-14）

### 1.1 代码与依赖

| 项 | 值 |
| --- | --- |
| 主线 | `main @ 521cf4ad`（`Merge TASK-0118: P4 三单：清理兼容层、样式开关、清单边界`） |
| 本任务分支 | `task/task-0120`（只新增本文） |
| 包版本 | `dsh-ops@0.5.7` |
| Node 声明 | `engines.node = ^24.22.3 \|\| >=26.13.1` |
| DSH 声明 | `engines.dsh` 与 `peerDependencies["@deepseek-ai/dsh"]` 同为 `>=0.2.2-rc.1 <0.2.3-0 \|\| >0.2.3-0 <0.3.0-0 \|\| 0.3.0-alpha.1` |
| 宿主依赖方言 | `@deepseek-ai/dsh-*@0.3.0-alpha.1`、`@deepseek-ai/cordis@4.2.0-alpha.4`（`package-lock.json` 锁定） |
| 套件清单 | 当前 `test/*.test.mjs` 共 **305** 个；TASK-0115 合并后再 +1（新增 `replacements-admission-legacy`），以合并后清单为准 |
| rc.1 的当前判定 | **被拒绝**：`0.3.0-rc.1` 不落入任何一段（TASK-0113 矩阵）——rc.1 适配必然包含声明面变更 |

### 1.2 已合入主线（不再重开）

| 任务 | 内容 | 证据 |
| --- | --- | --- |
| TASK-0106 / TASK-0107 / TASK-0110 / TASK-0109（含 TASK-0108 设计） | B0.1–B0.4 环境底盘：原生 worker、固定 Bash/MSYS、Niubash 冻结载荷、符号链接能力 | [B0.1](TASK-0106-B01-worker构建与13套复跑记录.md)、[B0.2](TASK-0107-B0.2-5套复跑与归因更新.md)、[B0.3](TASK-0110-4套发布门禁复跑与归因更新.md)、[B0.4](TASK-0109-settings-wizard复跑与阻塞记录.md)；环境分类见[归因文档](TASK-0103-全量测试逐套归因.md) §2、§5 |
| TASK-0113 | B2 `host-metadata` 边界声明收紧 | [边界版本判定矩阵](TASK-0113-边界版本判定矩阵.md) |
| TASK-0114 | B1.2 发布与重启语义 3 套 | [B1.2 修复记录](TASK-0114-B1.2-发布与重启语义3套修复记录.md) |
| TASK-0116 | B1.4 discovery 通知与 prompt ownership 2 套 | [B1.4 修复记录](TASK-0116-B1.4-discovery通知与prompt-ownership修复记录.md) |
| TASK-0117 | T-20 客户端行为 4 条解除阻塞核对（4 条 0 命中；浏览器实机未执行，见 N-01） | [需改项清单与后续建议](TASK-0117-需改项清单与后续任务建议.md) |
| TASK-0118 | P4 三单：客户端远端兼容层、样式开关类型、清单边界记录 | [P4 改动与验证证据](TASK-0118-P4-三单-改动与验证证据.md) |

### 1.3 待收口（W-A1）

| 项 | TASK-0112（B1.1） | TASK-0115（B1.3） |
| --- | --- | --- |
| 分支 | `task/task-0112` | `task/task-0115` |
| 相对主线 | 1 个提交 `712f9247`；已 rebase 到 `521cf4ad` | 7 个提交；基线 `e8905a17`（落后当前主线） |
| 冲突预演 | `git merge-tree --write-tree main task/task-0112` **退出 0**（无冲突） | 与当前 main 在 `src/publication/ptc.ts`、`test/lib/executor.mjs` **两文件冲突**（退出 1） |
| 交付面 | 双方言读面 `src/adapter/dsh/tools-compat.ts` + 27 套迁移 + 新增夹具读面 `test/lib/tools-service.mjs`；`git diff --stat main...task/task-0112` = 41 文件、+1070/−228 | 4 套修复 + 新套件 `replacements-admission-legacy`；`git diff --stat main...task/task-0115` = 10 文件、+935/−73 |
| 任务内证据 | 任务分支 `docs/TASK-0112-B1.1-工具注册表读取迁移与双方言验证.md`：27/27 双方言全绿，182 = 182 检查 | 任务分支 `docs/TASK-0115-B1.3-4套复跑证据.md`：0.3 与 0.2 均全绿、0 skip，主套件断言行逐行相同 |
| 状态 | **待合入** | **待 rebase 后合入** |

> 说明：TASK-0112 的证据文档位于其任务分支内，合入时随分支进入主线；TASK-0115 的文档同样在分支内。本文不复制其内容，只引用判据。

### 1.4 已登记但未归属主线的缺口（最终全量必须先复核）

| 编号 | 事实 | 来源 | 影响 |
| --- | --- | --- | --- |
| **G-01** | `settings-host` 在干净基线上 1/11 失败：`test/settings-host.test.mjs:36` 的 `assert.ok(scopedToolNames(ctx, agent).includes('read'))` | TASK-0117 O-02；TASK-0118 §5.1（在 `98357e5e` 复现） | 不在 B1.1/B1.3 清单内；当前 main 未复核，最终全量若仍红必须单列归属 |
| **G-02** | `native-ptc-shared-source` 在导入期从 `@deepseek-ai/dsh-tools` 读取 `ToolExecutorUnavailableError`（`test/native-ptc-shared-source.test.mjs:4`）；DSH 0.3 源 `packages/**` 检索该符号 0 命中（rc.1 源 zip 复核），TASK-0115 实测两树导入期失败 | TASK-0115 §5.1；本文 §7 静态复核 | 属 0.3 线适配缺口，未进入 45 行归因表，需单独立项或明确豁免 |
| **G-03** | B1.1 清单外仍有使用 0.2 读法的邻接套件：`mount` 的旧 PTC 组件发布用例、`discovery-composition`、`discovery-attachment`、`discovery-shared-source` | TASK-0112 §10 | 27 套绿不等于全绿；最终全量逐套复核，出现新红不得并入旧结论 |
| **G-04** | 环境四项：原生 worker（Rust 1.97.1）、固定 Bash/MSYS、Niubash v1.5.0 冻结载荷、符号链接权限 | TASK-0103 §7；TASK-0114 §8.4 | 缺任一环境项时，相关失败/skip 不能计入结论；全量签收前必须补齐或由维护者书面豁免 |

## 2. W-A1 / W-A2：alpha.1 收尾清单

### 2.1 收口 TASK-0112（B1.1）

**目标**：把 0.3 工具注册表的等价读面与 27 套夹具迁移合入主线，且不引入第二套读面。

**动作顺序**

1. 维护者审阅分支 `task/task-0112`（1 个提交，基线已是当前 main，无冲突）。
2. 合入主线。
3. 在**合入后的 main** 上重跑 B1.1 清单 27 套（0.3.0-alpha.1 方言 + 0.2.3-alpha.2 隔离依赖树，方法见 §4.3）。
4. 复核断言数量与语义：两方言检查数必须相同（记录值 182 = 182），夹具迁移只改 API 形状。
5. 把「已在 main 复跑」的命令、退出码、检查数写进收口记录；此后不再重开 B1.1。

**签收判据**

- [ ] 27/27 套在两种方言下全绿，0 skip。
- [ ] `src/adapter/dsh/tools-compat.ts` 在缺失读法时抛具名错误，不静默返回空集合；registered / admitted / published 三态保留。
- [ ] 夹具读面唯一：`test/lib/tools-service.mjs` 委托主线 `test/lib/host.mjs` 的 `registryDefinitions()`；不得复活第二套 capture/reader 实现。
- [ ] `test/lib/executor.mjs`、`test/lib/host.mjs` 保持主线版本（TASK-0114/0116 收敛版），未被任务分支覆盖。
- [ ] 收口记录含合入 SHA 与两侧复跑结果。

### 2.2 收口 TASK-0115（B1.3）

**目标**：把 replacements/PTC 表面语义 4 套修复合入主线，且不与 B1.1 的读面冲突。

**现状与冲突（已核实）**

- 分支 `task/task-0115` 有 7 个提交（代码 2 次、测试/证据 5 次），基线为 `e8905a17`，落后当前 main。
- 与当前 main 的合并预演在 `src/publication/ptc.ts`、`test/lib/executor.mjs` 两文件相撞；其中 `src/publication/ptc.ts` 也是 B1.1 的改动文件，`test/lib/executor.mjs` 是 TASK-0114/0116 已收敛的共享夹具。

**动作顺序（严格按下述次序）**

1. **先完成 §2.1**：B1.1 合入后再动 B1.3，让冲突只剩「主线（含 B1.1）↔ B1.3」两方。
2. 在 `task/task-0115` 上 `git rebase main`；冲突按 §4.4 的「主线已合入内容为基线 + 本任务增量叠加」逐文件收敛。
   - `test/lib/executor.mjs`：保留主线一份实现（`captureStep/admissionCarrier/captureToolSet/assembleStep/prepareStep`），B1.3 只允许在它之上补所需能力，禁止并存第二套捕获逻辑。
   - `src/publication/ptc.ts`：保留 B1.1 的 `toolLookup` 读法与主线 `emitToolChange` 导入，叠加 B1.3 的 `tool_info` live 描述与 `declared(agent)`。
3. rebase 后重跑：4 套双方言 + 邻接回归组（至少包含 TASK-0115 §5.1 列出的回归组）。
4. 更新证据文档中的 SHA、rebase 记录、命令与计数；保持原有提交逻辑独立（不把 7 个提交压成一个）。
5. 合入主线；在合入后的 main 上再复跑一次 4 套双方言。

**签收判据**

- [ ] `ptc-surface-lock` 8/8、`ptc-directory` 22/22、`ptc-deferred-rejection` 4/4，两方言 0 skip。
- [ ] `replacements-admission`：0.3 主套件 11/11 + legacy 套件 3/3；0.2 主套件 12/12 + legacy 套件 3/3；0.3 侧按 TASK-0095 已验收分线的第 2 条以 `n/a` 明示上游缺口，**不计为通过、也不得写成 skip**。
- [ ] 主套件 39 条 `assert.` 行与基线逐行相同；断言总数不减少。
- [ ] 官方注册、宿主 `restrict` 语义、30s/120s 超时预算均未改动。
- [ ] 合入后 main 的冲突文件内容与证据文档描述一致（`git diff --stat main..HEAD` 可复核）。

### 2.3 最终全量复跑（0.3.0-alpha.1 全量 + 0.2.3-alpha.2 不回归）

#### 2.3.1 前置环境（缺一不可，否则结果不可签收）

| 项 | 要求 | 判据 |
| --- | --- | --- |
| Node | 满足 `engines.node`（记录实测版本） | `node --version` 入证据 |
| 原生 worker | 由**本 SHA 源码**构建，禁用已发布旧二进制 | `npm run build:ptc` 退出 0；`npm run check:ptc-runtime` 退出 0；记录 worker 路径与 SHA-256 |
| 固定 Bash/MSYS | 校验过的 pin 或已 stage 载荷 | `node bin/dsh-ops.mjs provision-shells --bash`（或 `--pin <file>`）退出 0；`npm run build:bash-ipc` 退出 0 |
| Niubash | v1.5.0 冻结归档，版本与摘要固定 | `npm run stage:niubash -- --archive <绝对路径> --offline` 退出 0 |
| 符号链接能力 | 测试进程可创建目录符号链接 | 否则 `settings-wizard` 属环境失败（G-04） |
| 隔离变量 | 见 §4.5 | 任务专属目录；不写 `C:\Users\Nicholas023` |

#### 2.3.2 0.3.0-alpha.1 全量

| 步骤 | 命令 | 期望 |
| --- | --- | --- |
| 安装 | `npm ci --ignore-scripts` | 退出 0；依赖树与 `package-lock.json` 一致 |
| 构建 | `npm run build` | 退出 0 |
| 静态 | `npm run typecheck`、`npm run check:size`、`npm run validate:manifest` | 全部退出 0（以当次输出为准；历史记录：代码文件 910–912 个、清单检查 105 项，随合并浮动） |
| 全量 | `npm test` | **0 failed**；skip 只剩 2 个平台合法项：`linux-shell`（仅 POSIX 主机）与 TUI（可选检出） |
| 发布门禁 | `node scripts/verify-gate.mjs --skip-install` | 退出 0；该门禁会设 `DSH_OPS_REQUIRE_RUNTIME=1`、拒绝平台白名单外的 skip、自动 stage Niubash |

判读规则：

- 套件总数以合并后的 `test/*.test.mjs` 清单为准（当前 305，合并 B1.3 后预计 306），**不要把数字写死为通过条件**。
- 出现清单外红（G-01～G-03 或任何新失败）→ 先逐套归因，再交维护者裁定（§6 D-04）；不得沿用「环境」分类，也不得并进 B1.x 的已验收结论。
- `DSH_OPS_SUITE_TIMEOUT_MS`、`DSH_OPS_ALLOW_SKIPS` 保持默认；不设 `DSH_OPS_REQUIRE_RUNTIME=1` 去「制造」87 个失败，也不靠它替代门禁。

#### 2.3.3 0.2.3-alpha.2 不回归

| 项 | 口径 |
| --- | --- |
| 方言构造 | 隔离副本：以 `404fca21` 的依赖清单为准建 0.2 树（`dsh-tools@0.2.3-alpha.2`、`dsh-tool-executor-native/-ptc@0.2.3-alpha.2`、Cordis `4.2.0-alpha.1`），被测源码与 `lib/` 用**同一份**当前 main 构建产物（方法见 TASK-0112 §2、TASK-0115 §6） |
| 验证范围 | 至少覆盖本轮受影响的清单：B1.1 的 27 套、B1.2 的 3 套、B1.3 的 4 套主套件 + 新增 `replacements-admission-legacy`、B1.4 的 2 套、`host-metadata` |
| 判定 | 上述套件在 0.2 树全绿、0 skip；断言数与 0.3 侧一致 |
| 已知限制 | 0.2 依赖树下 `node scripts/build.mjs` 有 **6 个未改动文件**的既有类型错误（`src/adapter/dsh/browser.ts`、`src/adapter/dsh/host-floor.ts`、`src/adapter/dsh/types.ts`、`src/client/index.tsx`、`src/client/locales.ts`、`src/components/tui/index.ts`，见 TASK-0114 §4.1）。既有做法是用 0.3 构建产物 + `--noEmitOnError false` 生成 0.2 侧 `lib/`；**不得**用 `--force`/`--legacy-peer-deps` 掩盖依赖冲突，也不得把这 6 个错误记为「不回归通过」 |
| 残余 | 是否要求 0.2 树全量通过，见 §6 D-05；默认按「受影响集合 + 明示残余」签收 |

#### 2.3.4 证据要求

- 每套一行：套件名、方言、退出码、检查数、首错（若红）、日志路径。
- 日志放任务专属临时目录（仓库 `.tmp-*` 或 `D:\dsh-workstation\data\workstation\temp\<任务号>`，均 gitignored），不入库。
- 记录 `git rev-parse HEAD`、依赖方言清单、Node/npm 版本、worker SHA-256、shells/Niubash 载荷来源。

### 2.4 真实宿主冒烟

**目标**：证明真实宿主 + 本仓库构建能组合启动，而不是只有测试夹具通过。分三层，前两层是签收项，第三层可选但必须如实记录。

| 层 | 内容 | 判据 | 备注 |
| --- | --- | --- | --- |
| **A. headless 组合（必做）** | 在任务专属目录隔离安装 `@deepseek-ai/dsh@0.3.0-alpha.1`；隔离 profile + 本地链接构建；`dsh --version` 精确等于 `0.3.0-alpha.1`；headless 启动直到缺凭据检查退出 | 退出路径命中缺凭据检查；日志无插件错误；记录宿主版本、OPS 构建 SHA、profile 路径、日志 | 沿用 [宿主集成](宿主集成.md) 的冒烟口径；该先例明确「不覆盖模型回合」 |
| **B. 浏览器实机（TASK-0117 N-01）** | 一个可登录模型、装好本树 OPS 构建的 0.3 Web profile：Plugins 页 `dsh-ops` 行打开原表单；通用设置页无 OPS 行；控制台无 `slot … is not declared`；有活动时开关显示宿主活动图标；明暗切换 OPS token 随动；反馈列/评/撤与重启复列 | 逐项留证（录屏/控制台/截图）；**未执行不得签通过** | 是否作为 alpha.1 发布硬门槛见 §6 D-03；TASK-0117 已把「未执行」单列，本文沿用 |
| **C. 真实模型回合（可选）** | 有凭据时跑一个最小真实回合，至少触发一次真实工具调用 | 记录请求/响应摘要与工具调用证据 | 未执行时按 A 的先例写明「未覆盖模型回合」，不得暗示已覆盖 |

### 2.5 发布验收

**定位**：为维护者的发布决策提供可复核证据；合并、打 tag、GitHub Release 等动作由维护者执行，本文不代替。

| 检查 | 命令/材料 | 判据 |
| --- | --- | --- |
| 静态门禁 | `npm run typecheck`、`npm run build`、`npm run check:size`、`npm run validate:manifest` | 全部退出 0 |
| 全量验证 | `npm run verify`（build + 清单 + 全量套件） | 退出 0（与 §2.3 同一环境） |
| 发布门禁 | `node scripts/verify-gate.mjs --skip-install` | 退出 0；无平台白名单外 skip |
| 发布产物 | `npm run verify:release`（含 `bin/check-release.mjs`） | 退出 0；四个声明目标、receipt 哈希、清单白名单一致 |
| 声明面 | `package.json` / `package-lock.json` 根 `engines.dsh` 与 peer 一致；`test/host-metadata` 绿 | alpha.1 精确接受、其他预发行不接受（TASK-0113 矩阵） |
| 文档 | `docs/CHANGELOG.md` 的 `## [Unreleased]` 中英成对；行为/随包文档变化在同一处记录 | 缺条目即不签收 |
| 证据包 | §2.3 的逐套日志、§2.4 的冒烟证据、各门禁输出 | 路径、退出码、检查数、SHA 齐全 |

> 版本号是否随本次收尾提升、是否发布 `docs/release-notes/v<version>.md`，属维护者决策，不在本计划预设。

### 2.6 alpha.1 收工定义（DoD）

同时满足以下 7 条，才允许开启 rc.1 波次（G2）：

- [ ] B1.1、B1.3 已合入主线，且合入后在 main 上复跑通过（§2.1、§2.2）。
- [ ] 0.3.0-alpha.1 全量 0 失败，skip 只剩 2 个平台合法项（§2.3.2）。
- [ ] 0.2.3-alpha.2 受影响集合不回归，残余已明示（§2.3.3）。
- [ ] 清单外红（G-01～G-03）全部有归属：已修、单独立项、或维护者书面豁免（§1.4、§6 D-04）。
- [ ] 真实宿主冒烟 A 通过，B 已执行或按 D-03 裁定（§2.4）。
- [ ] 发布验收全表通过（§2.5）。
- [ ] 证据包可复核：命令、退出码、检查数、日志路径、SHA 齐全，且未使用任何放松口径（§4）。

## 3. W-R0～W-R3：rc.1 适配五步

### 3.0 输入件与路径（已核实）

| 输入 | 路径 / 事实 |
| --- | --- |
| rc.1 发布包（主输入） | `D:\dsh-workstation\data\attachments\v1\files\56\5664cc3e43dc54cd240c619085bbaeaf89b13208d131359df49231a2c67ce542\deepseek-harness-dsh-v0.3.0-rc.1.zip` |
| 大小 / 条目 | 72,602,516 字节；29,713 个条目；根目录 `deepseek-harness-dsh-v0.3.0-rc.1/` |
| SHA-256 | `5664CC3E43DC54CD240C619085BBAEAF89B13208D131359DF49231A2C67CE542`（路径倒数第二级目录名即该散列的十六进制小写，`56/` 是分片前缀，可自校验） |
| 顶层结构 | `packages/`（16,626 条目）、`apps/`、`docs/`、`snapshots/`、`scripts/`、`vendor/`、`native/`、`.agents/` 等 |
| 源码目录（对照与历史） | `D:\DSH-Files-v2\02-DSH开发\历代dsh源码`；含同名 rc.1 zip（与主输入 **SHA-256 相同**，可互为校验）与 `deepseek-harness-dsh-v0.3.0-alpha.1.zip`（72,794,936 字节，29,739 条目）等历史版本 |
| 解包位置 | 只解到任务专属临时目录（如 `D:\dsh-workstation\data\workstation\temp\<任务号>\rc1-src`）；目录名含非 ASCII 时优先用 `Expand-Archive` 或 .NET `ZipFile`（仓库 AGENTS.md 已记录本地 `tar` 在非 ASCII 文件名上的已知问题） |
| 读法边界 | 对 zip 只读；不改源码目录；不写 `C:\Users\Nicholas023`；不在仓库内放解包产物 |

### 3.1 第一步：差异扫描

**产出**：`docs/<任务号>-rc.1差异扫描.md`（任务号由台账分配），逐条给出「rc.1 包内路径 + 行号 + OPS 调用点 + 结论」。

**必须覆盖的五类差异**

| 类别 | 扫描对象 | 要回答的问题 |
| --- | --- | --- |
| **包级** | `packages/*/*/package.json`、根 `package.json`/workspace 定义、CLI 与 worker 目标 | 有哪些包新增/改名/删除；包名与目录的对应关系；exports 与入口变了哪些 |
| **宿主 API** | 工具注册表读法（`definitions`/`executable`/`resolve`/`view` 与 `registered`/`registrations.getAll`/`getAll`/`ToolStep`）、发布/准入/`restrict`、会话、沙箱、权限、提示装配 | 每个 OPS 依赖的读面在 rc.1 的等价读法是什么；缺失的是否有替代；哪些是行为变化而不是签名变化 |
| **依赖面** | 根 `package.json`、`pnpm-lock.yaml`、各包 peer 声明 | devDeps / peer / runtime 依赖分别是什么版本；Cordis、Schemastery、semver、React 与客户端包配套到哪一版；Node 引擎是否变化 |
| **指南** | `docs/upgrade-guide/**`（按版本目录逐条） | rc.1 新增/删除了哪些升级条目；每条对应 OPS 的哪个文件、哪一行 |
| **行为与测试** | 宿主自带契约测试/端到端夹具中与 OPS 读法相同的位置 | 宿主自己如何断言新契约；能否作为等价读面的证据 |

**方法要点**

- rc.1 与 alpha.1 并列对照（两份 zip 都可读），差异按目录/包/文件三级汇总后再下钻到行。
- 任何结论都必须落到「包内路径 + 行号」；**版本字符串本身不算兼容结论**（与 [宿主集成](宿主集成.md) 的口径一致）。
- 只读扫描，不在仓库产生改动；扫描记录中不得出现已被本仓库淘汰的旧工具名（`docs-facts` 套件会扫描 `docs/*.md`）。
- 对「rc.1 只是重命名」与「rc.1 真的改了语义」必须分开写；后者要给出宿主侧调用链证据。

**完成判据**

- [ ] 五类差异各有一张表，条目可点回包内路径与行号。
- [ ] 每个 OPS 调用点都有「rc.1 是否受影响」的结论，未受影响也要写明依据。
- [ ] 无法判定的条目单列「待实测」，不得写成结论。

### 3.2 第二步：更新事实底座（包级 / 宿主 API / 依赖面地图）

**产出**：更新后的双语宿主集文档 + 三张地图（包级 / 宿主 API / 依赖面）+ 调用点地图 + 指南索引。

| 地图 | 列 | 落点 |
| --- | --- | --- |
| **包级地图** | DSH 包名 → rc.1 版本 → 本仓库使用位置（devDependency / peer / 运行时导入）→ 入口与 exports → 兼容结论 | [宿主集成](宿主集成.md) 与 `docs/host-integration.md` 同步；`package.json` 声明处引用 |
| **宿主 API 地图** | 能力 → alpha.1 读法 → rc.1 读法 → 本仓库调用点（文件:行）→ 差异与迁移动作 | 同上，另加 `src/adapter/dsh/**` 调用点索引 |
| **依赖面地图** | 依赖 → alpha.1 版本 → rc.1 版本 → 本仓库声明方式（精确/范围） → 影响 | 宿主集文档的依赖小节 + `docs/CHANGELOG.md`（仅行为变化） |
| **调用点地图** | `src/adapter/dsh/**` 每个文件 → 使用的能力 → rc.1 是否变化 → 对应测试 | 源码旁注释与任务证据文档 |
| **指南索引** | 版本目录 → 条目 → 结论 → 本仓库落点 | 证据文档；随任务提交 |

**纪律**

- 双语成对更新（`docs/host-integration.md` ↔ `docs/宿主集成.md`）；只改一侧视为未完成。
- `docs/PROVENANCE.md` 的宿主契约来源若因 rc.1 变化，同批更新。
- 文档改动走独立提交；不夹带源码修复。

**完成判据**

- [ ] 三张地图齐全，每条事实有来源（包内路径/行号或本仓库文件:行）。
- [ ] 双语同步；`docs-facts` 套件通过。
- [ ] 「事实底座」中不再残留 alpha.1 的过时断言（或明确标注为历史）。

### 3.3 第三步：依赖基线切换 rc.1

**前置**：W-R0 完成；维护者已裁定声明面（§6 D-01）。

**步骤**

1. 从 rc.1 根 `package.json` / `pnpm-lock.yaml` 读出精确配套版本：`@deepseek-ai/dsh-*`、`@deepseek-ai/cordis`、`@deepseek-ai/schemastery`、客户端与 React 包、Node 引擎。
2. 先改**测试与矩阵**：按 TASK-0113 的做法把 `test/host-metadata.test.mjs` 的接受/拒绝矩阵改成新声明（rc.1 按名称接受；其他预发行仍拒绝），再改声明本身。
3. 改 `package.json` 的 `devDependencies`、`peerDependencies["@deepseek-ai/dsh"]`、`engines.dsh`；按 D-01 决定是否保留 `0.3.0-alpha.1`。
4. 同步 `package-lock.json` 根 `packages[""].engines.dsh` 与 peer 字符串（TASK-0113 已示范手工同步；不要顺手改依赖条目）。
5. 在任务 worktree 内 `npm ci --ignore-scripts`（禁止 `--force` / `--legacy-peer-deps`）；若出现 `ERESOLVE`，如实记为阻塞并回到第 1 步核对配套版本，不得掩盖。
6. 跑静态门禁：`npm run typecheck`、`npm run build`、`npm run validate:manifest`、`npm run check:size`。
7. 独立提交（依赖与声明一个提交，证据文档另一个提交）；**不夹带任何源码修复**——此步产生的失败集合就是第四步的输入。

**完成判据**

- [ ] 依赖树精确解析到 rc.1（`npm ls` 或锁文件逐项核对，记录版本）。
- [ ] 声明面与矩阵一致，`host-metadata` 绿。
- [ ] 静态门禁全绿；动态失败作为「待归因集合」整体移交，不在本步逐个修。

### 3.4 第四步：全量回归逐套归因

**前置**：W-R1 完成；§2.3.1 的环境项齐备（worker、Bash、Niubash、符号链接）。

**流程**

1. `npm ci --ignore-scripts` → `npm run build` → `npm test`，全程保留原始日志。
2. 首跑只归因、不修；每个失败套件填一行：

| 列 | 内容 |
| --- | --- |
| 套件 | `test/*.test.mjs` 名 |
| 首错 | 检查名 + `test 文件:行` + 原文（截断） |
| 分类 | 环境缺失 / 真实回归（rc.1 契约） / 既有边界（两代复现） / 夹具形状 / 清单外新红 |
| 证据 | 退出码、检查数、日志路径 |
| 波次归属 | R-ENV / R-REG / R-PUB / R-PTC / R-DISC / R-CLIENT / R-MANIFEST / 待定 |

3. 与 alpha.1 基线集合逐套对比，列三张差集：**消失**（alpha.1 红、rc.1 绿）、**保留**（两边都红）、**新增**（alpha.1 绿、rc.1 红）。新增项必须逐套给首错与调用点。
4. 对「保留」项要判断：是环境没补齐，还是 alpha.1 的修复在 rc.1 上不成立。后者属真实回归，必须进波次。
5. 产出：`docs/<任务号>-rc.1全量测试逐套归因.md` 与 `docs/<任务号>-rc.1修复批次规划.md`。

**完成判据**

- [ ] 每个失败套件都有分类与波次归属；「待定」为零。
- [ ] 新增红全部有首错与源码级归因（不是「版本不同」）。
- [ ] 环境缺失项有补齐记录或豁免记录；skip 不计通过。
- [ ] 归因文档不含未经实测的结论。

### 3.5 第五步：按缺口拆分修复波次

**拆分模板**（实际波次以第四步的归因为准，下表是按 alpha.1 经验给出的参考骨架）：

| 波次 | 覆盖缺口 | 典型套件来源 | 依赖 |
| --- | --- | --- | --- |
| **R-ENV** | 环境底盘（worker/Bash/Niubash/符号链接） | B0.x 谱系 | 无 |
| **R-REG** | 工具注册表读面与夹具形状 | B1.1 同类 | R-ENV |
| **R-PUB** | 发布/准入/重启/替换语义 | B1.2 同类 | R-REG |
| **R-PTC** | PTC 表面、目录投影、池注册时序 | B1.3 同类 | R-REG |
| **R-DISC** | discovery 通知、prompt ownership、提示预算 | B1.4 同类 | R-REG |
| **R-CLIENT** | 客户端插槽、设置页、主题、远端访问 | TASK-0117/0118 同类 | 可并行 |
| **R-MANIFEST** | 清单边界、版本声明、兼容矩阵 | TASK-0113 同类 | 依赖切换完成后 |

**拆分规则**

- 一单一批次：一个任务只修一个波次的缺口，套件清单写进任务书；不把「环境 + 语义 + 夹具」混进一单。
- 共享文件冲突按 §4.4 处理；每个任务在任务分支内先 rebase 到当时 main，再动手。
- 每个新行为必须有「回退即失败」的断言；测试夹具迁移只改 API 形状，断言期望零变化。
- 波次顺序即合并顺序：R-ENV → R-REG → R-PUB / R-PTC / R-DISC → R-CLIENT / R-MANIFEST；后续波次不得跳过前置波。
- 每波完成后在**合并后的 main** 上复跑「本波清单 + 前置波清单」，防止修一处退一处。

**完成判据**

- [ ] 每波有独立任务书、独立分支、独立证据文档。
- [ ] 每波在 rc.1 与第二方言下全绿、0 skip、断言不缩水（§4）。
- [ ] rc.1 全量最终达到「0 失败 + 2 个平台合法 skip」，比照 §2.3.2 的判读规则。

## 4. 既定验收口径（跨波次恒定）

### 4.1 断言不缩水

| 允许 | 不允许 |
| --- | --- |
| 测试夹具从旧读法迁到新读法，断言期望与数量不变 | 删除、注释掉、放宽任何断言；把 `assert` 改成「有值就行」 |
| 增加更强的断言（新契约、回退反证） | 用 try/catch 吞掉失败、用 `note:` 把失败改写成 skip |
| 依据**已验收**的宿主契约做分线（如 TASK-0095 的 replacements 分线），并在证据里写明 `n/a` 与上游缺口 | 自创分线、把 `n/a` 计入通过、把 skip 写成 pass |
| 按方言分别断言（0.3 与 0.2 文案不同） | 用「任一来源匹配」替代精确断言 |

执行要求：

- 每套记录检查数；双方言检查数必须一致（分线项除外，且必须点名）。
- 新增行为必须做**回退反证**：把修复撤掉后断言必须失败，并记录失败输出。
- 合入前用 `git diff` 核对断言行：不得出现「少了几条 assert」的净删除。

### 4.2 不延长超时

- 套件 120s、等待轮询 30s（个别 10s）是既有预算，**不得调整** `DSH_OPS_SUITE_TIMEOUT_MS` 或测试内超时。
- 超时就是失败，必须归因（真实挂起 / 环境慢 / 契约不满足），不得改成更大的值「等它过去」。
- 不设 `DSH_OPS_ALLOW_SKIPS`；`DSH_OPS_REQUIRE_RUNTIME=1` 只用于门禁判定，不用来制造失败或跳过。
- skip 不计通过；任何「为了让结果变绿」的环境变量都属违规。

### 4.3 双方言验证

| 方言 | 构造 | 判定 |
| --- | --- | --- |
| **新线**（alpha.1 阶段为 `0.3.0-alpha.1`；rc.1 阶段为 `0.3.0-rc.1`） | 仓库声明的 `devDependencies` 锁文件 | 清单套件全绿、0 skip |
| **旧线**（`0.2.3-alpha.2`） | 隔离依赖树：按 `404fca21` 清单建 0.2 树，被测源码与 `lib/` 用当前构建产物；不修改仓库 `package.json`/`package-lock.json` | 受影响套件全绿、0 skip；检查数与新线一致 |

要点：

- 0.2 树 `node scripts/build.mjs` 的 6 个既有类型错误属主线 0.3 化遗留（§2.3.3），不得计入不回归结论，也不得为了让 0.2 构建通过而改源码。
- 0.3 与 0.2 的 `lib/` 必须是同一份产物（记录 SHA-256），排除「两套构建各绿一半」。
- rc.1 阶段的第二方言取决于 D-02：默认旧线 `0.2.3-alpha.2`；若 D-01 保留 alpha.1，则 alpha.1 作为第三方言加入。

### 4.4 合并冲突 rebase 流程

适用于任何任务分支落后主线、或在共享文件（`src/publication/*.ts`、`test/lib/executor.mjs`、`docs/CHANGELOG.md` 等）相撞的情况。

1. **预演**：`git merge-tree --write-tree --name-only main <任务分支>`，把冲突文件清单先写进证据文档；不预演不 rebase。
2. **rebase**：`git fetch --no-tags origin main`（只用于核对上游公开线；rebase 目标是本地 `main`，不是 `origin/main`）→ `git rebase main`。
3. **逐文件收敛规则**：以主线已合入内容为基线，把本任务增量叠加其上；主线已收敛的共享实现（如 `test/lib/executor.mjs` 的 `captureStep/admissionCarrier/captureToolSet/assembleStep`）不得被任务分支的旧版本覆盖，也不得并存第二套实现。
4. **提交保持独立**：三单三提交、证据单独提交；不把逻辑提交压成一个，不改写已推送的共享历史。
5. **等价性复核**：用固定提交对的 `git diff --stat` 核对 rebase 前后内容等价；排除证据文档后再比较，避免「文档行数变化」污染结论。
6. **rebase 后重跑**：静态门禁 + 本任务套件 + 邻接回归组，全部重跑；旧结果一律作废。
7. **记录**：冲突文件、收敛规则、等价性数字、重跑结果写进任务证据文档的 rebase 节。
8. **禁止**：`git push --force` 到共享分支、把 rebase 冲突用「取一边」糊过去、在没有重跑的情况下宣称等价。

**当前实例**：`task/task-0115` 与当前 main 在 `src/publication/ptc.ts`、`test/lib/executor.mjs` 冲突；因此 §2.2 规定「先合 B1.1，再 rebase B1.3」。

### 4.5 隔离环境红线

| 变量 | 指向 | 说明 |
| --- | --- | --- |
| `HOME`、`USERPROFILE` | `<任务 worktree>\.tmp-<任务号>-env\home` | 不写真实用户目录 |
| `DSH_HOME` | 任务专属目录下的 `dsh-home`；`node test/run.mjs` 会为每个套件另建系统临时 home，直接跑单个套件时必须落在系统临时目录内（harness 拒绝其他位置） | 不写真实用户 home |
| `TEMP`、`TMP` | 任务专属 `tmp` | 夹具临时目录与符号链接测试都落在这里 |
| `CARGO_HOME`、`RUSTUP_HOME` | 任务专属 `cargo`/`rustup` | 构建 worker 时不污染全局 |
| `npm_config_cache` | 任务专属 `npm-cache`（0.2 方言可另设 `npm-cache-alpha2`） | 两方言缓存分开 |

红线：

- **禁止写入 `C:\Users\Nicholas023`**；禁止递归清理任何目录（`Remove-Item -Recurse` 只在任务专属 scratch 内、且路径已核对）。
- 只改本任务 worktree 内的文件；不改其他 worktree、任务书、台账或 `D:\dsh-workstation` 之外的目录。
- 证据与日志放任务临时目录（`.tmp-*` 与 `D:\dsh-workstation\data\workstation\temp\<任务号>` 均不入库）。
- 需要 `WRITE_OWNER` 的夹具（`test/lib/harness.mjs` 的 `ownWindowsFixture`）只对任务本地 scratch 授权，授权记录写进证据。
- 不安装、不升级真实运行时的宿主；冒烟用隔离 profile 与隔离安装目录。

## 5. 顺序保证：rc.1 不混入当前波次

### 5.1 门禁顺序

| 门 | 进入条件 | 退出条件 |
| --- | --- | --- |
| **G0** | 当前（本文件已落盘） | B1.1、B1.3 已合入 main 并在 main 上复跑通过（DoD 第 1 条） |
| **G1** | G0 | 0.3.0-alpha.1 全量 0 失败（只剩 2 个平台合法 skip）+ 0.2.3-alpha.2 不回归 + 清单外红全部有归属（DoD 第 2–4 条） |
| **G2** | G1 | 真实宿主冒烟 + 发布验收 + 证据包齐全 → DoD 7 条全满足；**alpha.1 收工，rc.1 波次方可创建** |
| **G3** | G2 | W-R0 完成（差异扫描 + 事实底座） |
| **G4** | G3 | W-R1 完成（依赖基线切换，独立提交，静态门禁绿） |
| **G5** | G4 | W-R2 完成（逐套归因，无「待定」）→ 修复波次立项 |

### 5.2 当前波次边界

- **当前波次 = alpha.1 收尾**：只包含 B1.1/B1.3 的收口、最终全量、真实宿主冒烟、发布验收。本文件（TASK-0120）是该波次唯一新增的文档产物。
- **G2 之前**：不创建 rc.1 任务、不建 rc.1 分支、不改依赖与声明、不开始「顺手预研」式的仓库改动。
- **同一提交**不得同时包含 alpha.1 修复与 rc.1 适配；同一分支不得同时承载两波次。
- B1.3 的 rebase 属于 alpha.1 收尾（G0），不是新波次。

### 5.3 例外与上报

| 情形 | 处理 |
| --- | --- |
| 最终全量出现清单外红（G-01～G-03 或新失败） | 先只读归因，再由维护者按 D-04 裁定「并入 alpha.1 收尾 / 单独立项 / 书面豁免」；执行会话不得自行扩大范围或掩盖 |
| rc.1 扫描发现 alpha.1 的修复在 rc.1 上不成立 | 记为 rc.1 缺口并进第四步归因；不改 alpha.1 已签收结论（alpha.1 面向已发布的 alpha.1 宿主） |
| rc.1 扫描发现会影响 alpha.1 发布安全/正确性的问题 | 交维护者决策是否阻断 alpha.1；不得自行开启 rc.1 修复 |
| 环境能力（符号链接、凭据、浏览器 profile）不可得 | 如实记录「未执行」；需要豁免时由维护者书面裁定，执行会话不得默认通过 |

### 5.4 命名与台账约定

- 新任务编号由任务台账分配；任务书写明「一个波次、一个套件清单、一条验收口径」。
- 分支命名沿用 `task/task-<编号>`；证据文档命名沿用 `docs/TASK-<编号>-<主题>.md`。
- 证据放任务临时目录，文档进仓库；两者都在任务证据文档里互相引用。
- 本文件随波次推进只更新状态与证据引用（§0、§1、§2.6）；已完成波次的历史结论不改写，新结论写入对应任务的证据文档。

## 6. 待维护者裁定

以下各项会影响 rc.1 波次的任务书内容；本文给出建议与影响面，但**不代替决定**。

| 编号 | 决策点 | 选项 | 建议 | 影响 |
| --- | --- | --- | --- | --- |
| **D-01** | rc.1 声明面是否保留 `0.3.0-alpha.1` | A. 只接受 `0.3.0-rc.1`（移除 alpha.1）；B. 两者都接受 | **A**：按 TASK-0113 的既有做法只精确接受已实测预发行，同线其他预发行不承诺 | 版本矩阵、双/三方言集合、文档声明 |
| **D-02** | rc.1 适配的「第二方言」 | A. `0.2.3-alpha.2`（旧线）；B. `0.3.0-alpha.1`（同线前预发行）；C. 两者都跑 | **A**（契约仍覆盖 0.2.2+ 线）；若 D-01 选 B，则按 C 增补第三方言 | 每波复跑成本与验收矩阵 |
| **D-03** | 浏览器实机（TASK-0117 N-01）是否作为 alpha.1 发布硬门槛 | A. 硬门槛；B. 记录「未执行」并豁免；C. 转由后续任务补 | **A**；若长期无可登录的 0.3 Web profile，需维护者书面豁免，不得默认通过 | alpha.1 能否签收、§2.4 B 层 |
| **D-04** | 清单外红（G-01～G-03）的处置 | A. 先归因再单独立项；B. 并入 alpha.1 收尾（发布阻断）；C. 记为已知限制 | **A**；G-02 若确属 0.3 适配缺口，应阻断 alpha.1 或明确豁免 | alpha.1 收工范围、波次拆分 |
| **D-05** | `0.2.3-alpha.2 不回归` 的验证范围 | A. 受影响套件集合 + 明示残余；B. 0.2 树全量（需先清理 6 个既有类型错误） | **A**（B 需另立 0.2 构建清理任务） | §2.3.3 的签收口径与工作量 |

## 7. 复核入口

本文引用的静态事实可用以下命令复现（均为只读）：

```powershell
# 基线、分支、任务差距
git rev-parse HEAD
git branch --show-current
git log --oneline main..task/task-0112
git log --oneline main..task/task-0115

# 合并冲突预演（0112 期望退出 0；0115 期望列出两个冲突文件）
git merge-tree --write-tree --name-only main task/task-0112
git merge-tree --write-tree --name-only main task/task-0115

# 套件清单与依赖声明
(Get-ChildItem test -Filter *.test.mjs).Count
node -e "const p=require('./package.json');console.log(p.version,p.engines,p.peerDependencies)"

# rc.1 输入件
Get-FileHash -LiteralPath 'D:\dsh-workstation\data\attachments\v1\files\56\5664cc3e43dc54cd240c619085bbaeaf89b13208d131359df49231a2c67ce542\deepseek-harness-dsh-v0.3.0-rc.1.zip' -Algorithm SHA256
```

**事实来源文档**（均为已合入主线的证据）：

- [全量测试逐套归因](TASK-0103-全量测试逐套归因.md)、[修复批次规划](TASK-0103-修复批次规划.md)
- [B1.2 修复记录](TASK-0114-B1.2-发布与重启语义3套修复记录.md)
- [B1.4 修复记录](TASK-0116-B1.4-discovery通知与prompt-ownership修复记录.md)
- [T-20 需改项清单与后续建议](TASK-0117-需改项清单与后续任务建议.md)
- [P4 改动与验证证据](TASK-0118-P4-三单-改动与验证证据.md)
- [边界版本判定矩阵](TASK-0113-边界版本判定矩阵.md)
- 任务分支内证据：`docs/TASK-0112-B1.1-工具注册表读取迁移与双方言验证.md`（`task/task-0112`）、`docs/TASK-0115-B1.3-4套复跑证据.md`（`task/task-0115`）

## 8. 术语

| 术语 | 含义 |
| --- | --- |
| **alpha.1** | DSH `0.3.0-alpha.1`，本仓库当前锁定的宿主依赖方言 |
| **rc.1** | DSH `0.3.0-rc.1`，下一适配目标；当前声明面不接受它 |
| **新线 / 旧线** | 新线指当前锁定的 0.3 预发行（alpha.1，rc.1 阶段为 rc.1）；旧线指 `0.2.3-alpha.2` |
| **方言** | 同一份源码面对的两套宿主依赖与契约（注册表读法、发布语义等） |
| **B0 / B1 / B2** | [修复批次规划](TASK-0103-修复批次规划.md) 中的环境底盘 / 0.3 契约迁移 / 既有边界 |
| **波次** | 本文的交付单位：W-A（alpha.1 收尾）、W-R（rc.1 适配）；修复波次 R-ENV 等 |
| **清单外红** | 不在已验收套件清单内、但最终全量中失败或导入失败的套件 |
