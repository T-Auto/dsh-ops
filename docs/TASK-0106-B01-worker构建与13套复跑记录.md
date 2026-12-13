# TASK-0106 B0.1 主线原生 worker 构建与 13 套复跑记录

> 基线：`main @ 0d668cec18b492c942656e0e8eca208cd2f7056b`；任务 worktree：`D:\dsh-workstation\data\workstation\worktrees\TASK-0106`（分支 `task/task-0106`）。本文只新增文档；未改源码、测试、断言、超时或跳过策略，未合并、未 push。

## 1. 结论摘要

1. 本主线自己的 `native/src` 已用固定 Rust `1.97.1` 构建成功：`npm run build:ptc` 退出 0，`npm run check:ptc-runtime` 退出 0；产物 `dsh-ops-worker.exe` 为 **4,183,552 bytes**，SHA-256 为 `4c0c4174de2e323f88e4af00c48e9f18a53ce8f25a12ce12f23d906c5ab0c421`，staged 副本与 provenance 校验一致。
2. 13 套用该 worker 的**绝对路径**实际运行，**没有一套全绿**；但首错已不再是 `Native worker unavailable`。13 套中 10 套的首错是测试夹具调用 0.3 宿主已移除的 `tools.resolve()`，1 套（`bundle-startup`）首错是 `tools.schemas()`，`resident-tools` / `consumer-assembly` 的首个 30s 超时也源于 `test/lib/host.mjs` 中 `tools.schemas()` 缺失后返回空名称视图（`consumer-assembly` 随后还因 `tools.resolve()` 缺失未捕获退出）。
3. 因此 B0.1 的 worker 前置已解除、失败性质已改变：13 套按首错整体转入 **B1.1（DSH 0.3 工具注册表读取迁移）**，不再沿用 TASK-0103 的“环境/依赖缺失”分类。归因依据见第 5 节；逐套证据见第 4 节。

## 2. 运行环境与隔离

| 项 | 值 |
| --- | --- |
| OS | Microsoft Windows 10 家庭中文版 10.0.19045（64 位） |
| CPU | 16 逻辑核（8 物理核） |
| Node | `v24.22.3`（官方 zip，SHA-256 `e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f`） |
| npm | `11.19.1` |
| rustup | `1.29.3 (edbc831ce 2026-11-02)`；`rustup-init.exe` SHA-256 `38027D51D69A5D05493627A0634DBEA52D6CD793C8F072D2373D3F4163EEC7DB` |
| rustc / cargo | `rustc 1.97.1 (8bab26f4f 2026-07-14)` / `cargo 1.97.1 (c980f4866 2026-06-30)`，与 `native/rust-toolchain.toml` 固定的 `1.97.1` 一致 |
| 宿主依赖方言 | `@deepseek-ai/dsh-*@0.3.0-alpha.1`、`@deepseek-ai/cordis@4.2.0-alpha.4`（当前 `package-lock.json`） |

### 2.1 隔离目录（全部位于本任务 worktree 内）

所有 node/npm/cargo 命令执行前均显式设置下列变量；下表为最终验证命令输出中的实际值（`exists=True` 表示 `Test-Path` 通过）：

| 变量 | 实际值 |
| --- | --- |
| `HOME` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.home` |
| `USERPROFILE` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.userprofile` |
| `DSH_HOME` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.dsh-home` |
| `TEMP` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.temp` |
| `TMP` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.tmp` |
| `CARGO_HOME` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.cargo` |
| `RUSTUP_HOME` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.rustup` |
| `npm_config_cache` | `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\.npm-cache` |

`.tmp-0106-env/` 命中仓库 `.gitignore` 的 `.tmp-*`，不进入 git。

ACL 说明：套件夹具 `test/lib/harness.mjs` 的 `ownWindowsFixture` 会对自己的临时目录执行 `icacls /setowner`；D: 卷的默认继承 ACL 只给 `Authenticated Users` 的 `Modify`（不含 `WRITE_OWNER`），因此在该 worktree 的临时目录上会报 `Access is denied`。为让测试夹具在本机可用，对 gitignored 的 `.tmp-0106-env` 一次性授予 `DESKTOP-BA60D6A\Nicholas023:(OI)(CI)F`（子目录继承），随后 `icacls /setowner` 探针退出 0。该 ACL 只作用于任务本地 scratch 目录，不进入交付。

约束发布前的若干次探索性复跑曾使用系统 `%TEMP%`（`C:\Users\Nicholas023\AppData\Local\Temp`）；自约束发布起，所有 node/npm/cargo 命令改为上表的工作区内隔离目录，此前的日志不作为本文证据。既有系统临时目录未做任何删除。

### 2.2 安装、构建与产物

| 命令 | 退出码 | 关键输出 |
| --- | ---: | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` | 0 | `added 157 packages` |
| `npm run build` | 0 | `bundled 13 browser modules (114646 bytes)`；`generated PTC declarations for 18 capabilities (124326 bytes)`；`compiled src/ to lib/ and copied 60 assets` |
| `npm run build:ptc` | 0 | 首次完整构建 `Finished release profile [optimized] target(s) in 1m 22s`；最终复核增量 `1.11s`；`win32-x64: 4183552 bytes, sha256 4c0c4174…` |
| `npm run check:ptc-runtime` | 0 | `Validated 1 native runtime(s); no install-time scripts or permission changes.` |

产物（均 gitignored）：

| 路径 | 字节 | SHA-256 |
| --- | ---: | --- |
| `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\native\target\release\dsh-ops-worker.exe` | 4,183,552 | `4c0c4174de2e323f88e4af00c48e9f18a53ce8f25a12ce12f23d906c5ab0c421` |
| `D:\dsh-workstation\data\workstation\worktrees\TASK-0106\runtime\win32-x64\dsh-ops-worker.exe` | 4,183,552 | 同上（`check:ptc-runtime` 校验一致） |

`runtime/win32-x64/provenance.json` 实际内容：

```json
{
  "version": "0.5.7",
  "target": "win32-x64",
  "executable": "dsh-ops-worker.exe",
  "sha256": "4c0c4174de2e323f88e4af00c48e9f18a53ce8f25a12ce12f23d906c5ab0c421",
  "source": "native/Cargo.lock + native/src + native/windows-metadata; original MIT Rust core"
}
```

产物来源是本 SHA 的 `native/src`（`Cargo.lock` 未改动，`git status` 见第 6 节），不是 npm 已发布 0.5.7 的预编译二进制。

## 3. 复跑方法

- worker 选择：设置 `DSH_OPS_WORKER_BIN=D:\dsh-workstation\data\workstation\worktrees\TASK-0106\native\target\release\dsh-ops-worker.exe`，`src/execution/runtime.ts` 的 `resolveWorker` 以该绝对路径为显式选择。
- 运行器：`node test/run.mjs <filter>`，逐套独立进程、逐套独立 `DSH_HOME`（`test/lib/suite-runner.mjs` 在 `TEMP` 下 `mkdtemp`）；`DSH_OPS_TEST_JOBS=1`。
- `discovery` 例外：`node test/run.mjs discovery.test` 的子串过滤会同时选中 `external-discovery.test.mjs`（后者文件名以 `discovery.test.mjs` 结尾），因此该套直接以 `node test/discovery.test.mjs` 运行，并显式给独立的 `DSH_HOME`；其余 12 套均走运行器。
- 断言与超时未改动：未设置 `DSH_OPS_SUITE_TIMEOUT_MS`（默认 120s）、未设置 `DSH_OPS_REQUIRE_RUNTIME=1`、未设置 `DSH_OPS_ALLOW_SKIPS`；`resident-tools` 触发的 `120s suite deadline` 是运行器默认值，不是延长后的结果。
- 本节 13 套结果取自严格隔离下重新 `npm ci` / `npm run build` 之后的最终一轮；同一组首错在此前的工作区隔离轮次中完全一致。
- 证据日志（gitignored）：`D:\dsh-workstation\data\workstation\worktrees\TASK-0106\.tmp-0106-env\logs-strict\<suite>.log`，汇总 `results-strict.json`。

复现命令骨架（每个命令前都必须先设置第 2.1 节的 8 个变量）：

```powershell
$wt = 'D:\dsh-workstation\data\workstation\worktrees\TASK-0106'
$e  = Join-Path $wt '.tmp-0106-env'
$env:HOME = Join-Path $e '.home'
$env:USERPROFILE = Join-Path $e '.userprofile'
$env:DSH_HOME = Join-Path $e '.dsh-home'
$env:TEMP = Join-Path $e '.temp'
$env:TMP = Join-Path $e '.tmp'
$env:CARGO_HOME = Join-Path $e '.cargo'
$env:RUSTUP_HOME = Join-Path $e '.rustup'
$env:npm_config_cache = Join-Path $e '.npm-cache'
$env:PATH = "$e\node-v24.22.3-win-x64;$env:CARGO_HOME\bin;$env:PATH"
$env:DSH_OPS_WORKER_BIN = Join-Path $wt 'native\target\release\dsh-ops-worker.exe'
$env:DSH_OPS_TEST_JOBS = '1'
node "$wt\test\run.mjs" <filter>
```

## 4. 13 套逐套结果

所有 13 套退出码均为 **1**；"检查数"取自套件自己的 `all N checks passed` / `X of N check(s) failed` 报告行。`resident-tools` 在默认 120s deadline 被终止，`consumer-assembly` 在 `report()` 之前因未捕获 `TypeError` 退出，这两套没有最终报告行，表中按已打印的 ok/FAIL 计数。

| # | 套件 | 退出码 | 检查数（ok / 失败 / 总数） | 首错检查 | 首错原文与位置 | 复跑归因 |
| ---: | --- | ---: | --- | --- | --- | --- |
| 1 | `bundle-startup.test.mjs` | 1 | 0 / 4 / 4 | default bundle publishes the matching preset surface with standard fs/search under read-only | `TypeError: ctx.get(...).schemas is not a function`（`test/bundle-startup.test.mjs:69`） | B1.1 夹具读面 |
| 2 | `discovery.test.mjs` | 1 | 5 / 9 / 14 | BM-04 discovery queues activation until the next model step without performing the action | `TypeError: ctx.get(...).resolve is not a function`（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 3 | `discovery-feedback-loop.test.mjs` | 1 | 0 / 3 / 3 | assembly-side tools changes do not amplify resolve or replace discovery identity | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 4 | `discovery-incremental.test.mjs` | 1 | 0 / 5 / 5 | creation and disposal do not assemble unrelated agents | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 5 | `discovery-lazy-family.test.mjs` | 1 | 0 / 1 / 1 | unknown changes do not eagerly traverse a family or replace its definitions | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 6 | `discovery-probe-memo.test.mjs` | 1 | 0 / 2 / 2 | attributed and unknown changes are lazy, repeated resolves do not reuse stale mode verdicts | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 7 | `presentation-readiness.test.mjs` | 1 | 0 / 6 / 6 | selected read replacement becomes ready on first attach (hiding first: true) | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 8 | `presentation-rebuild.test.mjs` | 1 | 0 / 1 / 1 | two presentation consumers cannot recursively rebuild one model request | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 9 | `prompt-budget.test.mjs` | 1 | 0 / 1 / 1 | each default preset stays within its resident per-request byte budget | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 10 | `publication-legacy-admission-surface.test.mjs` | 1 | 0 / 1 / 1 | a registered-but-unadmitted tool stays out of the legacy tooling table until admission | 同上（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |
| 11 | `resident-tools.test.mjs` | 1 | 0 / 3 已打印 / 4（未跑完） | the resident file row publishes one bounded reader even with the discovery entry disabled | `Error: timed out after 30000 ms waiting for condition`（`test/lib/harness.mjs:157`，`mount` 等待 `registryNames` 出现 `ops_read_files`；`registryNames` 依赖已缺失的 `tools.schemas()`，`test/lib/host.mjs:128` 返回空数组）；套件随后到 `120s suite deadline` 被终止 | B1.1 夹具读面（超时是空名称视图的后果） |
| 12 | `consumer-assembly.test.mjs` | 1 | 1 / 3 已打印 / 4+（未报告） | single-row custom consumers publish exact residents without discovery or unrelated presets | `Error: timed out after 30000 ms waiting for condition`（`waitFor` 等 `names(own)`；`scopedToolNames` 依赖 `tools.schemas()`，`test/lib/host.mjs:152` 返回空数组）；随后 `TypeError: ctx.get(...).resolve is not a function`（`test/lib/executor.mjs:32`）未捕获退出，约 90.8s | B1.1 夹具读面 |
| 13 | `preset-integration.test.mjs` | 1 | 3 / 10 / 13 | unknown presets stay unchanged, opted-in files retain official tools and unload revokes callbacks | `TypeError: ctx.get(...).resolve is not a function`（`test/lib/executor.mjs:32`） | B1.1 夹具读面 |

13 套中无 `skipped`、无 `Native worker unavailable`、无 `no native worker` 文本；worker 在每次相关启动中都被显式选中（日志中的 `native worker selected without provenance verification … DSH_OPS_WORKER_BIN` 提示）。

## 5. 归因更新（对照 TASK-0103）

TASK-0103 §4.1/§5 把这 13 套记为“环境/依赖缺失 · 原生 worker”，前提是 `resolveWorker` 在导入期或首次解析即抛错。本次 worker 产物存在且被显式选择后，该前提消失，按任务书边界“按首错重新归因，不得沿用环境分类”，更新如下：

| 原分类（TASK-0103） | 复跑后的首错 | 新分类 | 归属批次 |
| --- | --- | --- | --- |
| 13 套均为“环境/依赖缺失 · B0.1 原生 worker” | 10 套：`tools.resolve is not a function`（`test/lib/executor.mjs:32`）；`bundle-startup`：`tools.schemas is not a function`；`resident-tools` / `consumer-assembly`：`tools.schemas()` 缺失导致 `registryNames`/`scopedToolNames` 返回空数组，先表现为 30s 等待超时，`consumer-assembly` 随后再抛 `tools.resolve` | 真实回归 · DSH 0.3 宿主契约（测试夹具读面） | **B1.1** |

要点：

- 首错全部落在**测试夹具/套件自身**（`test/lib/executor.mjs` 的 `prepareStep`、`test/lib/host.mjs` 的 `registryNames`/`scopedToolNames`、`test/bundle-startup.test.mjs:69`），而不是 `src/` 产品代码。这说明当前阻塞是“0.3 宿主下夹具仍调用 0.2 读面”，与 TASK-0103 的 B1.1 主题一致；尚不能据此判定 13 套对应的产品行为已回归。
- TASK-0103 §7 第 5 条列出的“shell-slot、consumer-assembly、preset-integration、publication-legacy-admission-surface、prompt-budget、5 个 discovery* 的残余风险”在本轮全部实际触发：它们的后段断言未执行，原因已经不是 worker 缺失，而是夹具无法在 0.3 宿主上组装步骤。
- `resident-tools` 与 `consumer-assembly` 的 30s 超时不是独立的发布语义回归证据：`registryNames`/`scopedToolNames` 在 `tools.schemas` 缺失时以 `?? []` 静默降级为空数组，等待条件永远不成立；先修 B1.1 的读面迁移后，这两套必须重跑才能判断是否还有 B1.2 发布/重启问题。
- 本轮没有把任何失败写成通过：13 套退出码全为 1，`resident-tools` 的 120s deadline 与 `consumer-assembly` 的未捕获异常都如实保留；未延长超时、未跳过、未改断言。

### 5.1 对 B1.1 的具体落点（供后续专项任务）

| 落点 | 需要的迁移 | 影响套件 |
| --- | --- | --- |
| `test/lib/executor.mjs:32` | `prepareStep` 用 0.3 registry 的等价“解析本步 toolSet”读法替换 `ctx.get('tools').resolve(...)`；不得把缺失读法静默成空 toolSet | 10 套首错直接命中；`consumer-assembly` 随后也在此崩溃；其余走 `executeCall` 的套件同样依赖该迁移 |
| `test/lib/host.mjs:128,152` | `registryNames`/`scopedToolNames` 改用 0.3 的 registry 名称视图（如按 agent/scope 读 names），保留“取不到就必须显式失败”的语义，不能继续 `?? []` | `resident-tools`、`consumer-assembly`、依赖名称视图的 discovery 夹具 |
| `test/bundle-startup.test.mjs:69,153` | 名称读取改用同一 0.3 封装 | `bundle-startup` |
| `test/lib/discovery.mjs:42` | `admittedNames` 的 `tools.schemas` 读法 | discovery 系列 |

## 6. 断言、超时与工作树状态

- `git status --short`：提交后为空；构建产物与 `.tmp-*` 均被 `.gitignore` 覆盖。
- 未修改 `test/`、`src/`、`package.json`、`package-lock.json` 或 `native/` 下任何文件；提交只新增本文档。
- 未设置 `DSH_OPS_SUITE_TIMEOUT_MS`（默认 120s）、`DSH_OPS_REQUIRE_RUNTIME`、`DSH_OPS_ALLOW_SKIPS`。
- 13 套运行均使用本 SHA 产物绝对路径 `D:\…\TASK-0106\native\target\release\dsh-ops-worker.exe`。

## 7. 可复核证据

- 构建：`npm run build:ptc` = 0；`npm run check:ptc-runtime` = 0；产物 SHA-256 `4c0c4174de2e323f88e4af00c48e9f18a53ce8f25a12ce12f23d906c5ab0c421`（`native/target/release` 与 `runtime/win32-x64` 两份一致）。
- Provenance：`runtime/win32-x64/provenance.json`（内容见 §2.2）。
- 逐套日志：`.tmp-0106-env\logs-strict\<suite>.log`；汇总 `.tmp-0106-env\logs-strict\results-strict.json`。
- 环境变量实际值与本轮验证命令输出：`.tmp-0106-env\logs-strict` 同批终端记录（`ENV_BEGIN…ENV_END` 段），值见 §2.1。
- 与 TASK-0103 的原始分类对照：`docs/TASK-0103-全量测试逐套归因.md` §4.1 第 3–9、12–16、20 行与 §5；与 TASK-0105 的阻塞提示对照：`docs/TASK-0105-剩余未合入项与阻塞清单.md` §5。
