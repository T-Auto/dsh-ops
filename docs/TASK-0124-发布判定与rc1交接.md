# TASK-0124 alpha.1 发布判定结论与 rc.1 交接要点

> 配套证据：[TASK-0124 最终全量验收报告](TASK-0124-最终全量验收报告.md)。本文只做判定与交接，不改任何源码、测试、断言、超时或依赖；判定依据是 2026-12-14 在 `main @ 3152ea4f` 上的实测（0.3 全量、0.2 全量、单套复跑、真实宿主冒烟、静态门禁）。
>
> **判定：不可按「可发布」签收。** alpha.1 不满足 [DSH 适配后续计划](DSH适配后续计划.md) §2.6 的 DoD：0.3 全量不是 0 失败（55/306，其中 4 超时），skip 也不是只剩 2 个平台合法项（另有 2 个 TUI 可选检出 skip）；发布门禁 `verify-gate`/`npm run verify` 因本机缺 Rust 未执行；已修复套件在最终 main 上出现 2 套回归。**是否以「范围缩减 + 书面豁免」发布，是维护者决策，不是执行会话可以自行签收的。**

## 1. 判定摘要

| 维度 | 实测 | 是否满足 alpha.1 发布条件 |
| --- | --- | --- |
| 0.3.0-alpha.1 全量 | `55 of 306 suite(s) failed, 4 skipped in 237s`，退出 1 | **否**（要求 0 failed，只剩 2 个平台合法 skip） |
| 0.2.3-alpha.2 不回归 | `14 of 306 suite(s) failed, 4 skipped in 175s`；0103 的 45 行中 43 行通过 | **基本满足受影响集合**；14 中含 3 个 0.2 树构造限制、2 个并发超时、2 个双方言真实问题 |
| 真实宿主冒烟 | 0.3.0-alpha.1 组合成功；单行 dsh-ops；工具表含 6 个 `ops_*`；`ops_inspect_local_file` 经真实宿主执行；设置页 12 开关/9 分组渲染 | **满足 A 层**；浏览器实机（TASK-0117 N-01）**未执行** |
| 静态门禁 | build / typecheck / check:size / validate-manifest 全部退出 0 | **满足** |
| 发布门禁 | `node scripts/verify-gate.mjs --skip-install` 与 `npm run verify` 未执行（缺 Rust，cargo 步骤不可用） | **否/未验证** |
| 证据可复核 | 命令、退出码、逐套 JSON/CSV、首错、日志路径齐全；工作树干净、未 push | **满足** |

## 2. 可发布面（已实测为绿，可作为继续推进的基础）

1. **环境底盘已就位**：原生 worker 收据校验通过并经真实宿主执行；固定 Bash 2.56.0.2 + Bash IPC 兼容层、Niubash v1.5.0 冻结载荷均可用。TASK-0103 的「原生 worker 缺失 13 套 / 固定 Bash 缺失 5 套 / Niubash 缺失 4 套」在本轮全部清零（0.3 与 0.2 均如此）。
2. **0103 的 45 行中 41 行在 0.3 转绿**，含 B1.1 的 27 套读面迁移、B1.2 的 3 套发布/重启、B1.3 的 4 套 PTC 表面、B1.4 的 2 套 discovery/prompt；`host-metadata` 的 0.3 边界矩阵 4/4 通过。
3. **0.2 线没有出现新的产品回归证据**：43/45 通过；剩余 `host-metadata`（0.2 清单差异）、`settings-wizard`（符号链接 + 双方言行为断言）都不构成 0.2 回归；0.2 全量的其它红全部能归到构造限制/并发/双方言共同问题。
4. **静态门禁与宿主组合可用**：四静态门禁全绿；真实 0.3.0-alpha.1 宿主能加载本地构建、单行组合、模型请求工具表正确、worker 真实执行、设置页可渲染。
5. **B1.1 的三态读面与 schema 字节比较未被放宽**：`official-tool-hiding` 36/36（0.3 与 0.2），`tools-contract-compat` 4/4，`bundle-startup` 4/4；`replacements-admission` 0.3 11/11、0.2 12/12。

## 3. 阻断项清单（按性质分组，逐项有据）

### 3.1 0.3 全量的 55 套失败

| 组 | 数量 | 性质 | 处置建议 |
| --- | ---: | --- | --- |
| A. 仍用 0.2 读法（`definitions/executable/schemas`）的邻接套件 | 27 | 迁移缺口（B1.1 清单外；G-03 实际范围） | 单独立项 B1.5（读面迁移第二批）；不修不得签 alpha.1 的 0 失败 DoD |
| B. 夹具 `agents: []` 传给 0.3 `agent-loop` | 6 | 夹具/宿主配置契约 | 与 A 同批迁移夹具；断言期望不变 |
| C. 夹具手工 `session/event` 缺 `seq` | 3 | 夹具/宿主会话契约 | 夹具补齐真实 seq/事件形状；不是产品逻辑 |
| D. alpha.3 方言兼容套件 | 2 | 0.2.3-alpha.3 方言分支 | 单独立项或明确 alpha.3 不在本发布范围 |
| E. G-02 `ToolExecutorUnavailableError` 导入 | 1 | 0.3 宿主导出差异 | 单独立项（计划 §1.4 G-02） |
| F. 已修复套件在最终 main 回归 | 2 | **真实 0.3 回归** | **发布阻断，先修**：`discovery-external-lazy`、`publication-reentry-rows` |
| G. 0.3 特有行为断言差异 | 5 | 行为回归/契约差异 | 逐套归因后进修复波次（`modes`、`tool-change-scopes`、`native-guidance`、`integration-diagnostics`、`mount`） |
| H. 并发/时限/隔离 | 5 | 环境与测试隔离 | 修测试隔离与调度（不改超时断言）：`bash-ipc`、`bash-ipc-cache`、`permissions`、`file-operations`、`niubash-security-host` |
| I. 双方言共同（期望/环境） | 3 | 期望/能力 | `preset-registration`（旧行名 + npm 提升布局）、`settings-wizard`（EPERM + `failed`/`unavailable`）、`wsl-prepare-merge`（临时根盘符假设） |
| J. 双方言共同（打包/载荷真实缺陷） | 1 | **真实打包缺陷** | **发布阻断或书面豁免**：`niubash-consumer`（prepared 载荷 `awk` 命令 127） |

**已知超时明细**（全部按失败计，未改超时）：`bash-ipc` 120s、`file-operations` 120s、`permissions` 120s、`ptc-sdk` 120s（`ptc-sdk` 单套仍到期限，属 A 组真实读面问题；其余三套单套通过，属并发争用）。

### 3.2 合法 skip 超出发布判据

4 套 skip：`linux-attributes`、`linux-shell`（2 个平台合法项，可接受）；`tui-host`、`tui-native`（无 `DSH_OPS_TUI_ROOT`/`DSH_OPS_TUI_WORKER` 外部检出）。后两套在发布判据里不合法：需提供可选 TUI 检出复跑，或由维护者书面豁免；不得按通过计。

### 3.3 发布门禁与证据前提

| 项 | 事实 | 影响/建议 |
| --- | --- | --- |
| Rust 工具链缺失 | `cargo`/`rustc` 不可用，`D:\_RESCUE_20261212` 仅为 rustup-init 替身 | `npm run verify`、`node scripts/verify-gate.mjs`（cargo + build:ptc 步骤）、`cargo test` 均未执行；发布门禁不能算绿 |
| worker 哈希 | 任务书点名 `4c0c4174…`；本机无该产物，只用同源码（`git diff 0d668cec..3152ea4f -- native` 为空）重建的 `1096C5FE…` | **需维护者确认**是否接受该证据前提；否则应在有 Rust 1.97.1 的环境重建并复跑受影响的 27+ 套 |
| 符号链接能力 | 目录符号链接创建 `EPERM` | `settings-wizard` 的该检查无法在本机判定；需授权能力或书面豁免 |
| Niubash 共享载荷 | 多套件并发执行会在 staged 载荷创建 `winuxcmd/dev` | 单套通过、全量误红；修测试隔离，不改「执行后不变」断言 |
| 0.2 树构建 | 6 个既有类型错误，`prepack` 会删空 `lib` | 0.2 全量用 `ignore-scripts` + 0.3 构建产物；`host-metadata`/`install-channel`/`kernel-types` 不计回归 |

## 4. 需维护者裁定的事项

按计划 §6 的决策风格，以下各项需要维护者给出书面选项；**执行会话不代替决定**。

| 编号 | 决策点 | 选项 | 证据/影响 | 建议 |
| --- | --- | --- | --- | --- |
| **D-01** | worker 证据前提 | A. 接受 TASK-0106 评审同源码重建的 `1096C5FE…`；B. 必须重建出任务书点名的 `4c0c4174…` 才能签收 | `native` 源码 diff 为空；本机无 Rust | A（若维护者接受「同源码」等价）；否则先补 Rust 环境 |
| **D-02** | A/B/C 组（36 套）的 0.3 迁移缺口 | A. 立 B1.5 修复波次后再发布；B. 明确列为 alpha.1 已知限制并书面豁免；C. 缩减 alpha.1 发布范围 | 27+6+3；其中很多是 0.3 用户可见的读面/夹具缺口 | A；若选 B，必须在 release notes 里逐套点名 |
| **D-03** | F 组 2 套已修套件回归 | A. 发布阻断，先修；B. 书面豁免 | 单套仍红、0.2 树绿；属已验收能力回归 | **A（阻断）** |
| **D-04** | J 组 `niubash-consumer` awk 127 | A. 修打包/face/载荷映射；B. 豁免（声明 `awk` 不在 alpha.1 支持面） | 双方言单套复跑均红，用户安装后同样会遇到 | A；若 B，需同步文档与测试期望 |
| **D-05** | 发布门禁未跑（缺 Rust） | A. 在具备 Rust 1.97.1 的环境补跑 `verify-gate`/`verify:release`；B. 以「静态门禁 + 双方言全量 + 冒烟」替代并书面说明 | 计划 §2.5 要求全表通过 | A |
| **D-06** | TUI 两套 skip | A. 提供 `DSH_OPS_TUI_ROOT`/`DSH_OPS_TUI_WORKER` 检出复跑；B. 书面豁免 | 发布判据只允许 2 个平台 skip | A/B 需明确 |
| **D-07** | 符号链接能力 | A. 授予 Developer Mode/策略后复跑 `settings-wizard`；B. 只豁免该条检查 | 另一条 `failed`/`unavailable` 与方言无关，仍需修 | A（能力）+ 单独立项（行为断言） |
| **D-08** | 0.2 不回归的签收口径 | A. 受影响集合 + 明示残余（与计划 D-05 一致）；B. 0.2 树全量（需先清理 6 个已知类型错误） | 本轮已做到全量 14 红且全部可归因；A 的残余可明示 | A |
| **D-09** | rc.1 是否可按期启动 | A. 严格按计划 G1/G2：alpha.1 收工后再启动；B. 并行启动 rc.1 差异扫描（不发布 alpha.1） | 计划 §5.1 明确顺序；A 是既定纪律 | A；若因时间压力选 B，必须先书面记录「alpha.1 延后发布」 |

## 5. rc.1 适配交接要点

### 5.1 门禁状态与顺序

- **G1 未满足**：0.3 全量 55 失败，skip 超判据，发布门禁未跑 → 不能进入「alpha.1 收工」。
- **G2 未满足**：真实宿主冒烟 A 层通过，但浏览器实机未执行；发布验收不完整。
- **结论**：按计划 §5.1/§5.2，**rc.1 的差异扫描/依赖切换不得在 alpha.1 收工前启动**；若维护者选择并行，只能做只读扫描，不得改仓库依赖/声明，也不得把 rc.1 结论写回 alpha.1 的已签收项。

### 5.2 直接可复用的输入

| 输入 | 位置/值 |
| --- | --- |
| 环境配方 | worker `1096C5FE…`（同源码重建；见 D-01）、固定 Bash `2.56.0.2`、Bash IPC 构建（VS BuildTools 14.44 + vcvars64）、Niubash v1.5.0 归档 `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` |
| 0.3 全量脚本 | `.tmp-0124-env/run-full.ps1`（隔离变量、无 `DSH_OPS_ALLOW_SKIPS`、无超时覆盖） |
| 单套/受限脚本 | `.tmp-0124-env/run-one.ps1`、`run-bounded.ps1`（外部期限，不改测试超时） |
| 0.2 隔离树构造 | `.tmp-0124-env/setup-legacy.ps1` + `stage-runtime.ps1`：BOM 去除、`bench` 同步、worker 收据、`runtime/win32-x64/bash-ipc` 复制；0.2 全量必须 `npm_config_ignore_scripts=1`（否则 prepack 删空 `lib`） |
| 宿主冒烟 | `.tmp-0124-env/setup-smoke.ps1`、`run-host-smoke.ps1`、`render-settings.mjs`；宿主安装来自 TASK-0117 已验证的 0.3.0-alpha.1 隔离树 |
| 逐套证据 | `logs/per-suite-0.3-run2.{json,csv}`、`logs/per-suite-0.2-official.{json,csv}`、`logs/table-*.md`、`logs/cross-dialect.txt` |
| 归因基线 | TASK-0103 §4/§5；本轮 [报告](TASK-0124-最终全量验收报告.md) §4/§6 |

### 5.3 rc.1 扫描时的已知风险清单（不要重新发现）

1. **读面家族**：`definitions()/executable()/schemas()` 的邻接套件至少 27 套（A 组），rc.1 脚本扫描应把它们全部列入「工具注册表读法」核对，不要只按 27 套 B1.1 清单判断。
2. **夹具家族**：`agents: []`（6 套）与手工 `session/event` 缺 seq（3 套）在 rc.1 很可能继续红；先按宿主新契约改夹具，再判断产品。
3. **已回归的两套**：`discovery-external-lazy`、`publication-reentry-rows` 在 alpha.1 最终 main 已回归，rc.1 首轮若仍红不能算「rc.1 新增」，要先摘掉 alpha.1 遗留。
4. **G-02**：`ToolExecutorUnavailableError` 在 0.3.0-alpha.1 已不存在；rc.1 扫描要确认 rc.1 是否有替代导出，否则按 G-02 单独立项。
5. **alpha.3 方言**：`alpha3-*` 两套在双方言均红；rc.1 阶段若只做 alpha.1/0.2 双方言，需明确 alpha.3 的取舍，不要误记为 rc.1 新增。
6. **打包/载荷**：`niubash-consumer` 的 `awk` 127 是当前发布阻断候选；rc.1 若升级 Niubash 或 face 列表，需把该路径作为回归门禁。
7. **测试隔离**：共享 staged 载荷、16 worker 下的 120s 到期限、TEMP 在 D: 的盘符假设都会在 rc.1 复制出现；先修测试环境再判产品。
8. **0.2 树限制**：`host-metadata`/`install-channel`/`kernel-types` 的红是清单/构建限制；rc.1 的 0.2 不回归应按「受影响集合 + 明示残余」而不是逐套全绿来签收（计划 D-05）。

### 5.4 建议的 rc.1 前置顺序（与计划一致）

1. 先关闭/豁免本文件 §3 的阻断项（F/J 必修，A/B/C 组按 D-02 决策，H 组修测试隔离）。
2. 补齐 D-01/D-05/D-06/D-07 的证据前提（worker 哈希、Rust 门禁、TUI 检出、符号链接）。
3. 在 alpha.1 DoD 满足后再启动 rc.1 差异扫描；扫描时把本报告 §4.3 的分组作为 alpha.1 基线，逐套写「消失/保留/新增」三张差集。
4. rc.1 依赖切换仍按计划 §3.3：先改测试矩阵与声明，再切锁文件；静态门禁全绿后才进入全量归因。
5. 全量归因表沿用 TASK-0103 的列（套件/首错/分类/证据/波次归属），不沿用「环境」分类掩盖契约问题。

## 6. 结论

- **可发布面**：环境底盘、0103 的 41/45 清零、0.2 受影响集合、静态门禁、真实宿主 A 层冒烟。
- **不可发布面**：0.3 全量 55 红（含 2 套已修复套件回归、1 套打包载荷真实缺陷、27 套读面迁移缺口、6+3 套夹具契约、5 套行为断言、5 套并发/隔离）；发布门禁因缺 Rust 未执行；TUI 2 套 skip 超出判据。
- **判定**：**alpha.1 不可按当前口径发布**；需要维护者就 §4 的 D-01～D-09 给出裁定，并在修正 F/J 与 D-05 门禁后重新全量验收。**rc.1 适配应等 alpha.1 收工（计划 G2）后再启动**。
