# TASK-0138 rc.1 最新主线最终全量门禁报告

> 任务：TASK-0138 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0138`（分支 `task/task-0138`）｜ 基线：`main @ 88ac7eaa36152d8fdf161be39bf5b0d3c4a36391`（`Merge TASK-0132: W-R6 测试隔离四项修复`）。
>
> 本报告只记录**实际执行**的命令、退出码、逐套状态与归因；本任务未改 `src/`、`test/`、断言、超时或依赖，不合并、不 push。全部运行在 D 盘任务专属隔离环境内（环境变量见 §2）。
>
> **判定口径**：skip 不计通过；到期限按失败登记；门禁步骤按脚本本身退出码判定，不以补跑尾步骤替代整体结论。

## 0. 结论摘要

| # | 结论 | 依据 |
| ---: | --- | --- |
| 1 | **最终全量门禁为红**：`node scripts/verify-gate.mjs --skip-install --json` 退出 **1**，总耗时 **479.2s**；第 9 步 `full suite verification` 红：**`48 of 306 suite(s) failed, 4 skipped in 451s`**，脚本按设计短路，尾 4 步未执行（已按同一命令补跑，全部退出 0）。 | §3、§4 |
| 2 | 逐套计数：**254 PASS + 48 FAIL + 4 SKIP = 306**；**0 TIMEOUT**。4 套 skip 与 TASK-0135 完全相同：`linux-attributes`、`linux-shell`（平台合法项）、`tui-host`、`tui-native`（无 `DSH_OPS_TUI_ROOT` 外部检出）。 | §4、[per-suite JSON](TASK-0138-per-suite.json) |
| 3 | 48 套失败的构成（互不重叠）：**36 套因 main 缺少 W-R2（TASK-0128 + TASK-0136）的 36 套读面/夹具修复**；**5 套为 W-R3 已书面豁免**（`modes`、`mount`、`native-guidance`、`publication-reentry-rows`、`tool-change-scopes`）；**2 套 alpha.3 支持面外**（TASK-0133 裁定）；**1 套真实回归**（`external-discovery`）；**4 套环境条件**（3 套路径长度/npm 冷缓存 + 1 套符号链接能力）。 | §6、§7、§8 |
| 4 | **36 套 W-R2 缺失组与 TASK-0128/0136 的 36 套验证范围逐套一致**，不是新回归，也不拆新任务；TASK-0139 正在把 W-R2 移植进 main，移植完成后应复跑本门禁再判定。 | §6 |
| 5 | **`external-discovery` 是本轮唯一「0135 通过、当前确定性失败、且不属于 W-R2/豁免/环境」的代码回归**：0135 为 PASS（4.78s，7/7），当前门禁 6/7、30s 等待超时；单套连跑 2 次均失败（30.64s），短临时根下仍失败。根因在 W-R3（`d791fe6e`）把 0.3 的 `toolDefinitions()` 改为直接返回 `ToolStep.declarations`，撤下外部 provider 后冻结的 step 快照仍声明该名字，`waitFor` 永不为真。 | §8 |
| 6 | 环境组已复验：`niubash-preparation`、`niubash-workspace-mode`、`niubash-consumer` 在**短临时根**（`D:\t138`，使 prepared-stage 总路径 ≤ 约 250 字符）下分别 **18/18、1/1、1/1 通过**（consumer 需预热 npm 元数据）；`settings-wizard` 的 `EPERM symlink` 在短根下仍失败，是符号链接能力缺失，不是路径问题。 | §7 |
| 7 | 与 TASK-0135（54/306）对照：**9 套转绿**（含 3 套 300s 到期限全部转绿）、**3 套新红**（`external-discovery` 代码回归 + 2 套环境路径长度）、**45 套仍红**；skip 集合 4 套不变；时长 554s → 451s。 | §5 |
| 8 | 与任务书所称「TASK-0136（15/306）」对照：磁盘上唯一的 15/306 记录是 TASK-0132 全量轮（`84 skipped`，无 worker），**不是同一判定口径**；TASK-0136 自身只验证了 36 套批量（35/36 + `ptc-cost-accounts` #961 blocked）。本报告按逐套状态对照并明确标注该口径差异。 | §5.1、§5.4 |
| 9 | 按当前状态，rc.1 门禁**不能按通过计**；即便完成 TASK-0139 移植并把环境配方改短，仍有 **5 套豁免 + 2 套支持面外 + 1 套 `settings-wizard` 能力项**（外加需修复的 `external-discovery`）使门禁保持红，需要维护者裁定门禁口径或安排对应专项。 | §6、§10 |
| 10 | 本任务未改源码/测试/断言/超时；`git status` 只有本任务的报告与逐套证据文件；无 push、无合并。 | §9.3 |

## 1. 基线与源码身份

| 项 | 值 | 复核命令 |
| --- | --- | --- |
| HEAD | `88ac7eaa36152d8fdf161be39bf5b0d3c4a36391`（`task/task-0138`） | `git rev-parse HEAD`、`git rev-parse --abbrev-ref HEAD` |
| 合入状态 | `032f3cb8`（TASK-0136 / W-R2 收口）**不是** HEAD 的祖先 | `git merge-base --is-ancestor 032f3cb8 HEAD` → 1 |
| `native` 树对象 | `6e88a2fca624780a49af20e42f501af56aeef3a8`（与 TASK-0135 相同） | `git rev-parse 'HEAD:native'` |
| `native/Cargo.lock` | SHA-256 `C4CBCB66014BFD473D4FE8527518F78A65EDE0F661DD2AD3EEB26C2E2D2BE0F3` | `Get-FileHash native\Cargo.lock -Algorithm SHA256` |
| `package-lock.json` | SHA-256 `719CCCC18A49A631C3A3372FA1739C7E3E380E60CC82407D2AFB0F618499F417`（相对 0135 仅 TASK-0134 的 4 行 `engines`/peer 声明变化，依赖版本未变） | `Get-FileHash`；`git log 9c7e31fd..HEAD -- package.json package-lock.json` |
| 套件清单 | 306 个 `test/*.test.mjs`；`scripts/verify-gate.mjs` 的 `EXPECTED_SUITES` 同源 | `(Get-ChildItem test -Filter *.test.mjs).Count` |
| 包 / crate 版本 | `dsh-ops@0.5.7`；`dsh-ops-core 0.5.4` | `package.json` / `native/Cargo.toml` |
| 依赖树 | `@deepseek-ai/dsh-*@0.3.0-rc.1`、`cordis 4.2.0`；`npm ci` 157 包 | §3.1 |

## 2. 隔离环境与红线

任务根：`D:\dsh-workstation\data\workstation\temp\TASK-0138`（已在运行前对当前用户授予 `(OI)(CI)F`，使 `icacls /setowner` 夹具可用）。所有变量在 `scripts\env.ps1` 中显式设置（脚本不入库），不得使用 `$home`/`$HOME` 赋值。

| 变量 | 实际值 | 说明 |
| --- | --- | --- |
| `HOME` / `USERPROFILE` | `D:\dsh-workstation\data\workstation\temp\TASK-0138\home` | 不写真实用户目录 |
| `TEMP` / `TMP` / `TMPDIR` | `…\TASK-0138\tmp` | 门禁与套件的临时根都在此（运行器自选 `…\tmp\dsh-ops-test-8ce8ae29`） |
| `DSH_HOME` | `…\TASK-0138\dsh-home` | 直接命令使用；套件由运行器另建每套件 `DSH_HOME` |
| `CARGO_HOME` / `RUSTUP_HOME` | `…\TASK-0138\cargo` / `…\TASK-0138\rustup` | 从 TASK-0135 的任务专属工具链目录复制（同一 1.97.1 工具链），不污染全局 |
| `npm_config_cache` | `…\TASK-0138\npm-cache` | 隔离 npm 缓存；冷缓存是 `niubash-consumer` 首轮失败的直接原因（§7.2） |
| `CARGO_INCREMENTAL` / `CARGO_PROFILE_DEV_DEBUG` | `0` / `line-tables-only` | 与 `.github/actions/setup/action.yml` 一致 |
| `DSH_OPS_TEST_BASH` | `D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe` | SHA-256 `6CC575E9112EFE6253B6A6999C12AA0240CB3F511AEDA3480AE026EDC0DC5280`（与 `src/shells/pins.ts` 一致） |
| `DSH_OPS_NIUBASH_ARCHIVE` | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` | SHA-256 `DA28CDC4E2E87F777EE0EAE71386276F9C6A0ED135C1E2BAAD943ACD8D349B87`，32,931,587 B；只读复用，不下载 |
| `DSH_OPS_VCVARS64` | `D:\VS2022BT\VC\Auxiliary\Build\vcvars64.bat` | Bash IPC 构建 |
| `DSH_OPS_TEST_JOBS` | `16` | 运行器 16 worker |
| `DSH_OPS_SUITE_TIMEOUT_MS` | **未设置** | 运行器默认 120s；门禁对套件步骤按自身默认 `300000` 传入（未在外部延长） |
| `DSH_OPS_TEST_NIUBASH` | **未设置** | 门禁自己从 staged 树推导 |
| PATH 前置 | `…\TASK-0138\cargo\bin`、`D:\nodejs\node-v24.22.3-win-x64` | Node 满足 `engines.node ^24.22.3` |

| 守卫项 | 结果 |
| --- | --- |
| 用户目录写入目标 | **无**：上表所有可写目标均在 D 盘任务根；套件临时根由运行器选择 `D:\…\TASK-0138\tmp\dsh-ops-test-8ce8ae29`（日志可复核），未回退到 `%LOCALAPPDATA%\Temp` |
| 仓库内产物 | `node_modules/`、`lib/`、`runtime/`、`native/target/`、`dist/` 均被 `.gitignore` 覆盖；`git status` 仅含本任务 `docs/TASK-0138-*` |
| **需披露的越界探针** | 11:46 左右做符号链接能力探针时，一次未加载 `env.ps1` 的 pwsh 使用了环境默认 `%TEMP%`，在 `C:\Users\NICHOL~1\AppData\Local\Temp\symlink-probe` 创建并**立即删除**该探针目录（EPERM 后 `rmSync` 清理）；除该一次性探针外，门禁、套件与构建全程未对 `C:\Users\Nicholas023` 写入/删除。此后所有命令均先加载 `env.ps1`。 |

工具链 provenance：`cargo 1.97.1 (c980f4866 2026-06-30)`、`rustc 1.97.1 (8bab26f4f 2026-07-14)`，与 `native/rust-toolchain.toml` 的 `channel = "1.97.1"` 一致；工具链目录复制自 TASK-0135 的任务专属 rustup/cargo（同一 manifest 安装产物），本轮未重新下载。

## 3. 命令与退出码

### 3.1 安装、构建、Rust 单测、worker

| # | 命令（cwd = 工作树，除注明） | 退出码 | 关键结果 / 日志 |
| ---: | --- | :---: | --- |
| 1 | `npm ci --ignore-scripts --registry=https://registry.npmjs.org` | **0** | `added 157 packages in 32s`（Node v24.22.3，无引擎告警）；`logs\npm-ci.log` |
| 2 | `npm run build` | **0** | `bundled 12 browser modules (115607 bytes)`、`generated PTC declarations for 18 capabilities (124326 bytes)`、`compiled src/ to lib/ and copied 60 assets`；`logs\npm-build.log` |
| 3 | `cargo test --workspace --locked`（cwd = `native/`） | **0** | **698 passed / 0 failed / 1 ignored**；27 个 `test result:` 段；`logs\cargo-test.log` |
| 4 | `npm run build:ptc` | **0** | `toolchain: cargo 1.97.1`；`win32-x64: 4179456 bytes, sha256 8eaec7d52fa3b67190c69f3422a463738d9506b5061108f2e01c0d36c8d0a3c8`；`Validated 1 native runtime(s)`；`logs\build-ptc.log` |

worker 产物与回执（两条路径同一哈希）：

| 项 | 值 |
| --- | --- |
| `native\target\release\dsh-ops-worker.exe` | 4,179,456 B，SHA-256 `8EAEC7D52FA3B67190C69F3422A463738D9506B5061108F2E01C0D36C8D0A3C8` |
| `runtime\win32-x64\dsh-ops-worker.exe` | 同哈希（staged 副本） |
| `runtime\win32-x64\provenance.json` | `{"version":"0.5.7","target":"win32-x64","executable":"dsh-ops-worker.exe","sha256":"8eaec7d5…","source":"native/Cargo.lock + native/src + native/windows-metadata; original MIT Rust core"}` |
| 与历史哈希 | 与 TASK-0135 的 `443b9d26…` 不同（同源码、不同链接身份；D-01 已裁定哈希不可跨机器复现） |

### 3.2 发布门禁（完整）

```text
node scripts/verify-gate.mjs --skip-install --json
```

退出 **1**，总耗时 **479.2s**（`2026-12-14T11:27:31.5697321+08:00` → `11:35:30.7975100+08:00`；主机负载 5% → 37%）。脚本在第一个失败步骤短路，已执行步骤：

| 步骤（脚本标题） | 退出码 | 关键输出 |
| --- | :---: | --- |
| `versions` | 0 | `v24.22.3` |
| `cargo version` | 0 | `cargo 1.97.1 (c980f4866 2026-06-30)` |
| `install locked dependencies` | — | `--skip-install` 且 `node_modules` 存在，打印显式跳过行（不计步骤） |
| `build the plugin` | 0 | 同 §3.1 #2 |
| `native worker unit tests` | 0 | 同 §3.1 #3（698/0/1） |
| `build and stage the native worker` | 0 | 同 §3.1 #4 |
| `stage complete frozen Niubash payload` | 0 | `Niubash 1.5.0: …\runtime\win32-x64\niubash\niu.exe (verified …\dist\stage\niubash-win32-x64)` |
| `Legacy Windows IPC payloads` | 0 | `npm run build:bash-ipc`（vcvars64 + 固定 Bash） |
| `manifest contract` | 0 | `validate-manifest: all 108 checks passed`（门禁下限 59） |
| **`full suite verification`** | **1** | `dsh-ops test: 48 of 306 suite(s) failed, 4 skipped in 451s` |
| `staged runtime closure` | 未执行（短路） | 见 §3.3 |
| `pack the release artifact` | 未执行（短路） | 见 §3.3 |
| `unpack the release artifact` | 未执行（短路） | 见 §3.3 |
| `packed runtime closure` | 未执行（短路） | 见 §3.3 |

完整日志：`D:\dsh-workstation\data\workstation\temp\TASK-0138\logs\verify-gate.log`（约 660 KB，含逐套输出与 `--json` 摘要）。运行器头两行可复核临时根与独占套件：`306 suites, 16 worker(s); temp root D:\…\TASK-0138\tmp\dsh-ops-test-8ce8ae29`、`exclusive suites run afterwards: permissions, niubash-consumer, niubash-faces-consistency`。

### 3.3 因短路而补跑的门禁尾步骤（同一命令行，不延长超时）

| 步骤 | 命令 | 退出码 | 输出 |
| --- | --- | :---: | --- |
| staged runtime closure | `node bin/native-runtime.mjs check --platform win32-x64` | **0** | `win32-x64: 4179456 bytes, sha256 8eaec7d5…`；`Validated 1 native runtime(s)` |
| pack the release artifact | `npm pack --pack-destination <task temp>\pack` | **0** | `dsh-ops-0.5.7.tgz`，65,863,207 B，SHA-256 `B74853820DD329D33B267F8F381DCE46BF6EA866296B09FE1CF50D1DCA650E11`；`package size: 65.9 MB` / `unpacked size: 126.8 MB` / `total files: 1204` |
| unpack the release artifact | `tar -xzf dsh-ops-0.5.7.tgz`（cwd = pack 目录） | **0** | 解包成功 |
| packed runtime closure | `node bin/native-runtime.mjs check --root <pack>\package --platform win32-x64` | **0** | 同哈希 `8eaec7d5…`；`Validated 1 native runtime(s)` |

日志：`logs\verify-gate-tail.log`。**说明**：尾 4 步转绿不改变 `verify-gate` 的整体退出码 **1**。

### 3.4 逐套证据

| 文件（已随本任务提交） | 内容 |
| --- | --- |
| [TASK-0138-per-suite.json](TASK-0138-per-suite.json) | 306 行：suite、status、checks（通过数/总数）、duration_s、exit_code、marker、failures（首错原文） |
| [TASK-0138-per-suite.csv](TASK-0138-per-suite.csv) | 同数据的 CSV 视图（suite,status,checks,duration_s,exit_code,failures） |

生成器为任务临时目录内、不入库的 `scripts\parse-gate-log.mjs`（只解析门禁日志，不改测试）：对 `verify-gate.log` 解析结果为 **254 PASS / 48 FAIL / 4 SKIP / 0 TIMEOUT**，与门禁汇总行一致。

## 4. 全量结果

- 套件总数 **306**；16 worker；套件步骤耗时 **451s**（0135 为 554s）。
- **254 通过 / 48 失败 / 4 跳过 / 0 到期限**。
- 4 套 skip 与 0135 逐套相同，均按“skip 不计通过”登记：`linux-attributes`、`linux-shell`、`tui-host`、`tui-native`。
- 最慢 10 套：`ptc-sdk` **272.86s**（W-R2 缺失导致两个 30s PTC 等待，未到 300s 期限）、`file-operations` 127.76s（PASS）、`bash-ipc` 107.76s（PASS）、`modes` 98.60s（W-R3 豁免）、`file-metadata` 73.93s（PASS）、`permissions` 65.61s（PASS，W-R6 独占生效）、`niubash-security-host` 63.36s（PASS）、`mode-contract-audit` 62.41s（W-R2）、`bash-ipc-roots` 54.74s（PASS）、`discovery-lazy-invalidation` 50.07s（PASS）。
- **无 TIMEOUT**：0135 的 3 套 300s 到期限（`permissions` 304.74s、`release-tar-modes` 302.55s、`niubash-payload-integration` 303.01s）本轮全部在预算内通过（65.61s / 42.69s / 47.49s）。
- 48 套失败的逐套状态、checks 与首错见 §6 与 [per-suite JSON](TASK-0138-per-suite.json)；本报告不把任何 skip 或未运行计为通过。

## 5. 与 TASK-0135 / 任务书「TASK-0136（15/306）」对照

### 5.1 两个基线的口径

| 基线 | 来源 | 计数 | 口径与局限 |
| --- | --- | --- | --- |
| TASK-0135 | `temp\TASK-0135\logs\verify-gate.log`（`main @ 9c7e31fd`，完整门禁） | **54 / 306**：51 FAIL + 3 TIMEOUT，4 SKIP，248 PASS | 与本次同一门禁配方（`DSH_OPS_REQUIRE_RUNTIME=1`、worker/staged Niubash/Bash 齐备、300s 套件预算）；可直接逐套对照 |
| 任务书写作「TASK-0136（15/306）」 | 磁盘上唯一的 15/306 记录是 `temp\TASK-0132-review-fullrun.log`（10:47，TASK-0132 worktree；`15 of 306 failed, 84 skipped in 178s`）；TASK-0136 自身的收口证据是 36 套批量（35/36 + `ptc-cost-accounts` #961 blocked，见 `worktrees\TASK-0128\docs\TASK-0136-W-R2收口记录.md`） | **15 FAIL + 84 SKIP + 207 PASS** | **不同判定口径**：该轮缺 worker/载荷，84 套被 skip（skip 不计通过）；不能与门禁的 4 skip 直接比通过率。本报告按逐套状态列出差异，并明确标注 |

### 5.2 与 TASK-0135 逐套差集

计数：0135 = 248 PASS + 51 FAIL + 3 TIMEOUT + 4 SKIP（54 非通过）；0138 = 254 PASS + 48 FAIL + 4 SKIP（48 非通过）。**9 套转绿、3 套新红、45 套仍红**。

**转绿 9 套**（0135 非通过 → 0138 PASS）：

| suite | 0135 | 0138 | 说明 |
| --- | --- | --- | --- |
| `cli-integrity` | FAIL 55.28s | PASS 22.50s | 0135 的子进程 5s 超时未复现（时序） |
| `discovery-external-lazy` | FAIL 5.70s | PASS 1.18s | W-R3 单次准入通知修复（`d791fe6e`） |
| `integration-diagnostics` | FAIL 6.09s | PASS 1.87s | W-R3 准入快照修复 |
| `native-ptc-shared-source` | FAIL 2.46s | PASS 15.63s | W-R4 G-02 错误面迁移 |
| `niubash-payload-integration` | **TIMEOUT 303.01s** | PASS 47.49s | 300s 内完成（未延长预算） |
| `niubash-security-host` | FAIL 131.26s | PASS 63.36s | 私有载荷副本（W-R6） |
| `permissions` | **TIMEOUT 304.74s** | PASS 65.61s | W-R6 独占隔离，未延长超时 |
| `release-tar-modes` | **TIMEOUT 302.55s** | PASS 42.69s | 300s 内完成（未延长预算） |
| `wsl-prepare-merge` | FAIL 2.14s | PASS 0.50s | W-R5 环境裁定/夹具 |

**新红 3 套**（0135 PASS → 0138 非通过）：

| suite | 0135 | 0138 | 归因 |
| --- | --- | --- | --- |
| `external-discovery` | PASS 4.78s（7/7） | FAIL 31.89s（6/7，30s 等待超时） | **真实回归**：W-R3 `d791fe6e` 的 step 快照读面，见 §8；不属于 W-R2 |
| `niubash-preparation` | PASS 119.59s | FAIL 4.74s（5/18，`ENAMETOOLONG`） | **环境路径长度**：任务临时根过长，短根下 18/18 通过，见 §7.1 |
| `niubash-workspace-mode` | PASS 20.05s | FAIL 0.62s（`ENAMETOOLONG`） | **环境路径长度**：短根下 1/1 通过，见 §7.1 |

**仍红 45 套**的构成：36 套 W-R2 缺失组 + 5 套 W-R3 豁免 + 2 套 alpha.3 支持面外 + `niubash-consumer`（环境，见 §7.3）+ `settings-wizard`（环境能力，见 §7.4）。

### 5.3 与 15/306 记录逐套差集

| 差集 | 套件 | 说明 |
| --- | --- | --- |
| 15/306 FAIL → 当前 PASS（3） | `discovery-external-lazy`、`integration-diagnostics`、`native-ptc-shared-source` | W-R3/W-R4 合入后转绿（与 §5.2 一致） |
| 15/306 FAIL → 当前 FAIL（12） | `alpha3-publication-compat`、`alpha3-tools-compat`、`bench-call-versions`、`mount`、`native-providers-view`、`niubash-consumer`、`prompt-injection`、`ptc-cost`、`publication-reentry-rows`、`publication-reload`、`settings-wizard`、`standard-mode-costs` | 其中 6 套属 W-R2 缺失组，2 套 alpha.3 支持面外，`mount`/`publication-reentry-rows` 属 W-R3 豁免；`niubash-consumer`/`settings-wizard` 为环境 |
| 15/306 SKIP → 当前 FAIL（33） | 15/306 的 84 套 skip 在本轮门禁中被要求运行，33 套失败：W-R2 组 30 套 + W-R3 豁免 3 套（`modes`、`native-guidance`、`tool-change-scopes`） | **skip 不是通过**：15/306 的 207 PASS 不能与本轮 254 PASS 直接比较；这 33 套在 15/306 中根本没有给出结论 |
| 15/306 SKIP → 当前 PASS（47） | 其余 47 套 | 本轮在 worker/载荷齐备下真实通过 |
| 15/306 SKIP → 当前 SKIP（4） | `linux-attributes`、`linux-shell`、`tui-host`、`tui-native` | 与 0135/0138 同一允许 skip 集合 |

### 5.4 口径结论

- 0135 → 0138 的**净变化**：-6 套非通过（54 → 48），其中 9 套转绿、3 套新红；同一 skip 集合；0 到期限（0135 为 3）。
- 新红中只有 `external-discovery` 是代码回归；另 2 套是**本任务隔离根过长**导致的环境失败，已在 §7.1 用短根复验为通过。因此**不把环境组算作源码回归**。
- 任务书「15/306」与门禁不是同一口径（84 skip），本报告只把其逐套状态作为历史记录对照，**不以 207 PASS 或 15 FAIL 作为验收通过率**。

### 5.5 时序波动观察（不改变判定）

| 套件 | 0135 | 0138 | 说明 |
| --- | ---: | ---: | --- |
| `permissions` | 304.74s TIMEOUT | 65.61s PASS | W-R6 独占 + 预热，未延长 300s 预算 |
| `niubash-security-host` | 131.26s FAIL | 63.36s PASS | W-R6 私有载荷副本，耗时减半 |
| `release-tar-modes` | 302.55s TIMEOUT | 42.69s PASS | 0135 的并发/冷启动时限问题未复现 |
| `niubash-payload-integration` | 303.01s TIMEOUT | 47.49s PASS | 同上 |
| `ptc-sdk` | 274.92s FAIL | 272.86s FAIL | 两轮都在 300s 内但余量 < 30s；W-R2 的两个 30s 等待未变，移植后应显著下降，需关注是否会贴线 |
| `cli-integrity` | 55.28s FAIL | 22.50s PASS | 0135 的 PowerShell 子进程 5s 超时未复现（时序） |
| `modes` | 103.46s FAIL 4/12 | 98.60s FAIL 4/12 | W-R3 豁免项，数值一致 |
| `mount` | 41.31s FAIL | 20.55s FAIL | W-R3 豁免项，失败检查一致 |
| `context-read-dedup` | 55.89s FAIL | 16.10s FAIL | W-R2 组，等待/环境压力下降但首错不变 |

结论：本轮**没有**把任何 0135 的到期限套件“靠延长预算”转绿（预算仍为运行器默认 120s / 门禁 300s）；转绿项要么是 W-R3/W-R4/W-R5/W-R6 的修复，要么是 0135 记载的时序抖动未复现。`ptc-sdk` 的 272.86s 是当前最接近 300s 期限的通过/失败边界项，W-R2 移植后应重点复核。

## 6. 48 套失败的根因分组（拆分清单见配套文档）

> 完整逐套任务映射、优先级、依赖与验收条件见 [TASK-0138-剩余失败按根因拆分的修复任务清单](TASK-0138-剩余失败按根因拆分的修复任务清单.md)。

| 组 | 套件数 | 套件 | 性质与处置 |
| --- | ---: | --- | --- |
| **G-WR2（缺少 W-R2 移植）** | **36** | `bench-call-versions`、`canonical-file-runtime`、`context-read-dedup`、`context-read-files`、`credential-denial`、`discovery-attachment`、`discovery-composition`、`discovery-shared-source`、`mode-contract-audit`、`native-providers-view`、`native-result`、`ops-ptc-mode`、`progressive-loop`、`prompt-injection`、`prompt-user-teaching`、`ptc`、`ptc-composition`、`ptc-config-truth`、`ptc-cost`、`ptc-cost-accounts`、`ptc-departure`、`ptc-full-disclosure`、`ptc-grant-lifecycle`、`ptc-guidance-cleanup`、`ptc-hide-official`、`ptc-sdk`、`ptc-two-tier-matrix`、`publication-reload`、`resident-switch`、`result-storage-cache-prep`、`session-incremental`、`session-lifecycle`、`settings-disclosure-e2e`、`shared-file-mutations`、`shared-file-read-contracts`、`standard-mode-costs` | 与 TASK-0128/0136 的 36 套验证范围**逐套相同**；`main @ 88ac7eaa` 不含 `032f3cb8`（`git merge-base --is-ancestor` 退出 1）。TASK-0139 正在移植。**不拆新任务、不算新回归**；移植后复跑本门禁即可验证 |
| **G-EXT-READ（真实回归）** | **1** | `external-discovery` | W-R3 `d791fe6e` 把 0.3 `toolDefinitions()` 改为直接返回 `ToolStep.declarations`（不再回读实时注册表确认），`remove()` 后未重新捕获 step 的 `names()` 仍看到 `acme_lookup`，30s `waitFor` 超时；0135 PASS 4.78s，本轮单套连跑 2 次仍失败。需独立修复/口径裁定（§8、任务清单 §2） |
| **G-WR3-EXEMPT（已书面豁免）** | **5** | `modes`、`mount`、`native-guidance`、`publication-reentry-rows`、`tool-change-scopes` | TASK-0129 §3.2.1 维护者批准 A 案（逐套书面豁免），并已给出 T-A～T-E 后续专项边界；本轮数值与豁免记录一致：`modes` 8/12、`mount` 53/54、`native-guidance` 3/4、`publication-reentry-rows` 9/10、`tool-change-scopes` 0/1。**不重复拆任务**，按原 T-A～T-E 推进或由维护者裁定门禁口径 |
| **G-ALPHA3（支持面外）** | **2** | `alpha3-tools-compat`、`alpha3-publication-compat` | TASK-0133 裁定 DSH `0.2.3-alpha.3` 及 `0.3.0` 以前宿主不在支持面；两套保留原断言并加“不在支持面”头部登记。**门禁仍按 FAIL 计数**，需维护者裁定“支持面外套件如何计入门禁”（任务清单 §3） |
| **G-ENV-PATH（环境路径长度/npm 冷缓存）** | **3** | `niubash-preparation`、`niubash-workspace-mode`、`niubash-consumer` | 任务临时根 `D:\…\TASK-0138` 过长，`mkdtemp` 的 prepared-stage 路径超过 Windows MAX_PATH：`ENAMETOOLONG`；`niubash-consumer` 另因隔离 npm 缓存缺 `semver` 元数据首轮 `ENOTCACHED`。短根 + 预热缓存下 3 套全部通过（§7）。**非源码问题**；建议固定门禁配方（短临时根 + 预热 semver 元数据） |
| **G-ENV-SYMLINK（能力缺失）** | **1** | `settings-wizard` | `fs.symlinkSync` 在当前 Medium 完整性、未开 Developer Mode 的会话中 `EPERM`（短根复跑同样 EPERM）；与 D-07/TASK-0131 已记录的能力前提一致。**非源码问题**；需提权/Developer Mode 环境或书面列入环境限制 |

合计：36 + 1 + 5 + 2 + 3 + 1 = **48**。

## 7. 环境组复验证据（关键）

短临时根：`D:\t138`（诊断用；ACL 授予同法，跑完删除），其余变量仍指向任务根；不改变任何测试/超时/断言。

### 7.1 G-ENV-PATH：路径长度

| 套件 | 原门禁 | 短根复跑 | 证据日志 |
| --- | --- | --- | --- |
| `niubash-preparation` | FAIL 5/18，`ENAMETOOLONG: …niu-first-…\dsh-ops\shells\niubash-prepared\<64hex>.stage-XXXXXX` | **PASS 18/18（5.15s）** | `logs\rerun-niubash-preparation-shortroot-alone.log` |
| `niubash-workspace-mode` | FAIL 0/1，同一 `ENAMETOOLONG` | **PASS 1/1（0.39s）** | `logs\rerun-niubash-shortroot.log` |
| `niubash-consumer` | FAIL 0/1，首轮 `npm error code ENOTCACHED … semver` | 预热后短根 **PASS 1/1（39.65s，含 security-host 11/11）** | `logs\rerun-shortroot-extconsumer.log` |

一次说明：首次将 `niubash-preparation` 与 `niubash-consumer` 并发复跑时，`niubash-preparation` 的 1/18 失败为 `ERR_MODULE_NOT_FOUND: …lib/niubash/runtime.js`——`niubash-consumer` 的 `npm pack` 触发 `prepack` 重建 `lib/`，与并发进程发生窗口竞争；单独复跑 `niubash-preparation` 18/18 通过（上表），故不计为源码问题。该现象本身是“不要并发运行会重建 `lib/` 的套件”的操作注意项。

根因量化：失败路径形如
`<TEMP>\dsh-ops-test-<8>\run-<6>\dsh-ops-test-suite-<6>\home\niu-*\home\dsh-ops\shells\niubash-prepared\<64 hex>.stage-XXXXXX`。
任务根 `D:\dsh-workstation\data\workstation\temp\TASK-0138`（53 字符）使总长超过 259；短根 `D:\t138`（7 字符）降到约 200，`mkdtemp` 成功。**门禁配方建议**：在 D 盘用短任务根（≤ 约 40 字符，如 `D:\dsh-t-0138`），或由 `test/lib/test-roots.mjs` 对“候选根过长”直接给出可操作错误（现为下游 `ENAMETOOLONG`），见任务清单 §5。

### 7.2 缓存预热

```text
npm cache add semver@7.8.6 --registry=https://registry.npmjs.org   # 退出 0
```

`niubash-consumer` 的 `npm install --offline` 需要 `semver 7.8.6` 的 packument；`npm ci` 只缓存 tarball，不缓存元数据，故冷隔离缓存必然 `ENOTCACHED`。预热后短根复跑通过。

### 7.3 `settings-wizard`：符号链接能力

- 门禁：16/17，`EPERM: operation not permitted, symlink …`。
- 短根复跑：仍 16/17，同样 `EPERM`（`logs\rerun-settings-wizard-shortroot.log`），排除路径长度。
- 能力探针：`fs.symlinkSync(..., 'dir')` → `EPERM`；`whoami /priv` 未见 `SeCreateSymbolicLinkPrivilege`。当前会话为 Medium 完整性、未启用 Developer Mode。
- 结论：环境能力项；不属源码/测试问题（与 D-07/TASK-0131 记录一致）。

## 8. `external-discovery`：本轮唯一非 W-R2 代码回归

### 8.1 事实

| 轮次 | 命令/环境 | 结果 |
| --- | --- | --- |
| TASK-0135 门禁（`9c7e31fd`） | 完整门禁，同一配方 | **PASS 4.78s**，`unload drops pending/active tokens…` 通过（7/7） |
| 15/306 记录（TASK-0132 worktree） | 无 worker 全量 | PASS 2.07s（7/7） |
| **TASK-0138 门禁（`88ac7eaa`）** | 完整门禁 | **FAIL 6/7，31.89s**：`Error: timed out after 30000 ms waiting for condition`（`test/external-discovery.test.mjs:67`） |
| 单套复跑 ×2（任务根） | `node test/run.mjs external-discovery.test.mjs` | **FAIL 30.64s**（两次均 6/7） |
| 单套复跑（短根 `D:\t138`） | 同上 | **FAIL**（排除路径长度） |

日志：`logs\verify-gate.log`、`logs\rerun-external-discovery.log`、`logs\rerun-shortroot-extconsumer.log`。

### 8.2 根因（可复核的代码路径）

1. 测试的读取面：`test/external-discovery.test.mjs:22`
   ```js
   names: agent => definitionNamesOf(ctx.get('tools'), agent, agent.prepared.toolSet)
   ```
   `agent.prepared.toolSet` 是在 `mint`/`commit` 时捕获的 **ToolStep 快照**。
2. 第 67 行在不重新 `commit` 的情况下等待撤下 provider：
   ```js
   remove(); await waitFor(() => !names(a).includes('acme_lookup'))
   ```
3. W-R3（`d791fe6e`）的 `src/adapter/dsh/tools-compat.ts` 把 0.3 步骤分支改为直接返回 `step.declarations`，并删除了旧的“回读实时注册表确认”过滤（为满足 #1103 的“一次 resolve 一次通知”）。因此：
   - 冻结的 step 仍声明 `acme_lookup`；
   - `names(a)` 不再随 `remove()` 变化；
   - `waitFor` 30s 永不为真。
4. 0135 基线使用旧代码（回读 `registeredDefinitions()` 并按身份过滤），撤下后名字立即消失，故 PASS。

即：这是 **W-R3 读面契约变化**与 `external-discovery` 既有断言之间的冲突，不是 W-R2 夹具问题，也不是本任务或 TASK-0139 引入。

### 8.3 处置建议（见任务清单 §2）

两种方向，需要维护者/任务负责人裁定：

- **A（推荐，产品侧）**：为“外部 provider 撤下”提供与 `noteMaskedNames()` 同类的本地撤下/失效记录，或在 `remove()` 后使已捕获 step 的声明投影失效（不增加第二次注册表读，保持 #1103）；同时补一条“撤下后旧 step 执行被拒”的可证伪断言。
- **B（夹具侧）**：承认 0.3 的 step 是准入快照，断言改为“旧 step 的执行被拒（`stale.execute` 已在下一条断言）+ 新 step 不再声明该名字”，即在 `remove()` 后重新 `prepareStep` 再读；但这会改变该检查的语义，需要单独评审，不能由本任务擅自修改。

在此之前，`external-discovery` 保持 FAIL 计数，不弱化、不 skip。

## 9. 可复核性

### 9.1 复跑命令（在隔离环境加载 `temp\TASK-0138\scripts\env.ps1` 后）

```powershell
node scripts/verify-gate.mjs --skip-install --json
node bin/native-runtime.mjs check --platform win32-x64
npm pack --pack-destination <task temp>\pack
tar -xzf dsh-ops-0.5.7.tgz            # cwd = pack 目录
node bin/native-runtime.mjs check --root <pack>\package --platform win32-x64
node test/run.mjs external-discovery.test.mjs
# 短根诊断（仅用于归因，不替代门禁）：
#   TEMP/TMP/DSH_HOME/HOME/USERPROFILE -> D:\t138\...
node test/run.mjs niubash-preparation.test.mjs niubash-workspace-mode.test.mjs
node test/run.mjs niubash-consumer.test.mjs
node test/run.mjs settings-wizard.test.mjs
```

### 9.2 证据位置

| 项 | 位置 |
| --- | --- |
| 门禁原始日志（约 660 KB） | `D:\dsh-workstation\data\workstation\temp\TASK-0138\logs\verify-gate.log` |
| 门禁尾步骤日志 | `…\logs\verify-gate-tail.log` |
| 门禁计时/负载 | `…\logs\verify-gate.meta.txt`（`duration_s=479.2 exit=1 load_start=5 load_end=37`） |
| 逐套 JSON/CSV | 仓库 [TASK-0138-per-suite.json](TASK-0138-per-suite.json)、[TASK-0138-per-suite.csv](TASK-0138-per-suite.csv) |
| 环境复验日志 | `…\logs\rerun-niubash-shortroot.log`、`…\logs\rerun-niubash-preparation-shortroot-alone.log`、`…\logs\rerun-shortroot-extconsumer.log`、`…\logs\rerun-settings-wizard-shortroot.log`、`…\logs\rerun-external-discovery.log`、`…\logs\npm-cache-add-semver.log` |
| 基线日志 | `…\TASK-0135\logs\verify-gate.log`、`…\TASK-0132-review-fullrun.log` |
| 环境脚本（不入库） | `…\TASK-0138\scripts\env.ps1` |

### 9.3 工作树状态

- 本任务仓库内仅新增 `docs/TASK-0138-rc.1最终全量门禁报告.md`、`docs/TASK-0138-剩余失败按根因拆分的修复任务清单.md`、`docs/TASK-0138-per-suite.json`、`docs/TASK-0138-per-suite.csv`；`src/`、`test/`、`scripts/`、`native/`、依赖与超时**零改动**（`git diff --stat` 可复核）。
- 未合并、未 push。临时根 `D:\t138` 在复验后删除；任务根日志、缓存、工具链保留在 `temp\TASK-0138` 供验收复核。

## 10. 未执行项与边界

| 项 | 状态 | 理由 |
| --- | --- | --- |
| 等待 TASK-0139 完成后再复跑 | 未等待 | 任务书要求“立即完成 rc.1 最终全量复跑”；用户补充说明明确不需要等 0139。移植后的门禁状态需另轮复验 |
| `npm run verify` | 未执行 | 内容 = build + manifest + 全量套件；已分别执行，套件红会使 `verify` 同样退出 1 |
| `npm run typecheck` / `check:size` / `verify:release` | 未执行 | 不在 `verify-gate` 步骤内；本任务不改源码 |
| 修复 `external-discovery`、豁免项或 alpha.3 套件 | 未执行 | 任务范围只做复跑与拆分，不修改生产代码/测试/断言/超时 |
| 在高权限/Developer Mode 下复跑 `settings-wizard` | 未执行 | 当前会话无符号链接权限；提权属环境决策 |
| 以短根重跑完整门禁 | 未执行 | 短根只用于环境归因；正式门禁按任务根执行，避免替换判定条件 |
