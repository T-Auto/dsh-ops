# TASK-0135 rc.1 发布门禁执行记录

> 任务：TASK-0135 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0135`（分支 `task/task-0135`）｜ 基线：`main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385`（开工 `git status --porcelain` 为空）。
>
> 本记录只记录**实际执行的命令、退出码、产物哈希与 provenance**，不改任何源码、测试、断言、超时或依赖；不合并、不 push。配套书面裁定见 [D-01 / D-06 书面收口说明](TASK-0135-D-01-D-06书面收口说明.md)。
>
> **判定口径**：本记录是事实记录，不是发布签收。门禁结果按运行器输出原样登记；红就是红，skip 不计通过。

## 0. 结论摘要

| # | 命令（隔离环境，cwd = 工作树） | 退出码 | 关键结果 |
| ---: | --- | :---: | --- |
| 1 | `npm ci --ignore-scripts --registry=https://registry.npmjs.org` | **0** | 157 packages；Node 24.22.1 下 12.8s（引擎告警 EBADENGINE），在 Node 24.22.3 下复核重装 60.3s |
| 2 | `npm run build` | **0** | 12.2s；12 个浏览器模块、18 个 PTC 声明、`src/` → `lib/` 与 60 个资源 |
| 3 | `cargo test --workspace --locked`（cwd = `native/`） | **0** | 81s；**698 passed / 0 failed / 1 ignored**（UNC 用例需 `DSH_OPS_UNC_TEST_ROOT`）；27 个 test-result 段（含 doc-tests） |
| 4 | `npm run build:ptc` | **0** | 31.6s；worker **4,179,456 字节**、SHA-256 `443b9d26…`；staged 回执一致；PE `TimeDateStamp = 1797211429` |
| 5 | `node scripts/verify-gate.mjs --skip-install` | **1** | 614.6s；前 8 步全绿，**第 9 步 `full suite verification` 红**：`54 of 306 suite(s) failed, 4 skipped in 554s`，脚本在第一个失败步骤短路 |
| 5a | （补跑）`node bin/native-runtime.mjs check --platform win32-x64` | **0** | staged runtime closure；worker 哈希与回执一致 |
| 5b | （补跑）`npm pack --pack-destination <temp>\pack` | **0** | `dsh-ops-0.5.7.tgz`，65,773,209 字节，SHA-256 `d1521e67…` |
| 5c | （补跑）`tar -xzf dsh-ops-0.5.7.tgz`（cwd = pack 目录） | **0** | 解包成功 |
| 5d | （补跑）`node bin/native-runtime.mjs check --root <pack>\package --platform win32-x64` | **0** | packed runtime closure；worker 哈希与回执一致 |

**一句话**：构建、Rust 单测、worker 构建/staging、Niubash 载荷、Bash IPC、清单契约、运行期闭环、打包与打包后闭环全部退出 0；**唯一红的是 rc.1 全量套件步骤（54/306）**，且该红与 [TASK-0126](TASK-0126-rc.1全量归因报告.md) 的 51 套基线相比只多 5 套、少 2 套，逐套可归因（见 §5），**不是本任务引入的源码变化**（本任务未改任何 `src/`、`test/`、native、超时或跳过策略）。

## 1. 基线与源码身份

| 项 | 值 | 复核命令 |
| --- | --- | --- |
| HEAD | `9c7e31fd04f4573d30f5305d5bf028a4a023e385`（`task/task-0135`） | `git rev-parse HEAD` |
| `native` 树对象 | `6e88a2fca624780a49af20e42f501af56aeef3a8`；与 `0d668cec`、`3152ea4f` 的树对象相同 | `git rev-parse 'HEAD:native'`；`git diff --quiet 0d668cec HEAD -- native` → 0；`git diff --quiet 3152ea4f HEAD -- native` → 0 |
| `native/Cargo.lock` | SHA-256 `C4CBCB66014BFD473D4FE8527518F78A65EDE0F661DD2AD3EEB26C2E2D2BE0F3` | `Get-FileHash native\Cargo.lock -Algorithm SHA256` |
| `package-lock.json` | SHA-256 `3F133E5342F9B5643D5B73D92DE41D253F6B88AB80208650E04A41FB323A4C88` | `Get-FileHash package-lock.json -Algorithm SHA256` |
| 套件清单 | 306 个 `test/*.test.mjs`（运行器发现数 306，与磁盘一致） | `(Get-ChildItem test -Filter *.test.mjs).Count` |
| 包版本 | `dsh-ops@0.5.7`；native crate `dsh-ops-core 0.5.4` | `package.json` / `native/Cargo.toml` |

## 2. 隔离环境（红线执行情况）

所有命令都在任务专属目录下执行；`D:\dsh-workstation\data\workstation\temp\TASK-0135` 先对当前用户授予完全控制（`icacls <root> /grant *S-1-5-21-…-1000:(OI)(CI)F`，退出 0），否则 `icacls /setowner` 夹具会因 D: 盘继承 ACL 失败。环境脚本：`temp\TASK-0135\scripts\env.ps1`（不入库）。

| 变量 | 值 | 说明 |
| --- | --- | --- |
| `HOME` / `USERPROFILE` | `…\temp\TASK-0135\home` | 不写真实用户目录 |
| `TEMP` / `TMP` | `…\temp\TASK-0135\tmp` | 套件自建的一次性 `DSH_HOME`、符号链接与 ACL 夹具都落在这里 |
| `CARGO_HOME` | `…\temp\TASK-0135\cargo` | 任务专属 cargo/crates 缓存，不污染全局 |
| `RUSTUP_HOME` | `…\temp\TASK-0135\rustup` | 任务专属 rustup 工具链 |
| `CARGO_INCREMENTAL` / `CARGO_PROFILE_DEV_DEBUG` | `0` / `line-tables-only` | 与 `.github/actions/setup/action.yml` 一致 |
| `npm_config_cache` | `…\temp\TASK-0135\npm-cache` | 隔离 npm 缓存 |
| `PATH` 前置 | `…\cargo\bin`、`D:\nodejs\node-v24.22.3-win-x64` | 固定工具链与 Node 下限 |
| `DSH_OPS_TEST_BASH` | `D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe` | SHA-256 `6CC575E9112EFE6253B6A6999C12AA0240CB3F511AEDA3480AE026EDC0DC5280`，与 `src/shells/pins.ts` 的 `executableSha256` 一致 |
| `DSH_OPS_VCVARS64` | `D:\VS2022BT\VC\Auxiliary\Build\vcvars64.bat` | Bash IPC 构建 |
| `DSH_OPS_NIUBASH_ARCHIVE` | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` | 冻结载荷 |
| `DSH_OPS_TUI_ROOT` / `DSH_OPS_TUI_WORKER` | **不设置** | 无外部检出，TUI 两套保持 skip（见 D-06 文档） |

隔离结果：仓库内只新增本任务的两份 `docs/TASK-0135-*.md`；`node_modules/`、`lib/`、`runtime/`、`native/target/`、`dist/` 均被 `.gitignore` 覆盖（`git check-ignore -v` 已逐项确认）；任务命令的缓存与临时文件全部落在任务专属 temp 根。

## 3. Rust 1.97.1 隔离工具链的配置与 provenance

本机没有可用的 Rust：`cargo`/`rustc` 不在 PATH，`C:\Users\<用户>\.cargo\bin` 为空；`D:\_RESCUE_20261212\cargo\bin` 下的同名 exe 全部是 12,839,424 字节的 rustup-init 替身（`rustc --version` 退出 1），不可用。

| 步骤 | 命令 / 事实 | 结果 |
| --- | --- | --- |
| 下载 rustup-init | `https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe` | 12,839,424 字节；SHA-256 `38027D51D69A5D05493627A0634DBEA52D6CD793C8F072D2373D3F4163EEC7DB`，与官方 `.sha256`（`38027d51…eec7db`）**逐字符一致** |
| 首次安装（官方源） | `rustup-init.exe -y --no-modify-path --default-toolchain 1.97.1 --profile minimal --component rustfmt,clippy` | 5 个组件中 rustc 组件（72,391,072 字节 tarball）下载长期停滞（进程 CPU 冻结、`rustup\downloads` 不增长；同 URL 独立 curl 探针实测仅 157 KB/s），**主动终止**后重装 |
| 镜像校验 | 官方 vs `https://rsproxy.cn` 的 `channel-rust-1.97.1.toml` | 两份均 845,916 字节、SHA-256 均为 `03569b1886ceb5c05276b50c8431ab111de944cd6140fe1fa7d821dd8e0f29cf`（逐字节相同）；实测镜像 3.50 MB/s |
| 安装（镜像源） | `RUSTUP_DIST_SERVER=https://rsproxy.cn rustup toolchain install 1.97.1 --profile minimal --component rustfmt,clippy` | 退出 0，25.2s；`rustup default 1.97.1` 退出 0 |
| 最终工具链 | `rustup 1.29.3 (edbc831ce 2026-11-02)`；`rustc 1.97.1 (8bab26f4f 2026-07-14)`，commit `8bab26f4f68e0e26f0bb7960be334d5b520ea452`；`cargo 1.97.1 (c980f4866 2026-06-30)`；`rustup show`：默认工具链 `1.97.1-x86_64-pc-windows-msvc`，target `x86_64-pc-windows-msvc` | 与 `native/rust-toolchain.toml` 的 `channel = "1.97.1"` 一致 |

说明：镜像只改变传输路径；工具链清单（channel manifest）与官方逐字节相同，tar 包完整性仍由清单哈希校验，所以 provenance 仍锚定官方 1.97.1 发布。安装日志：`logs\rustup-install.log`（首次）、`logs\rustup-install-rsproxy.log`（最终）；清单比对文件：`downloads\channel-official.toml` 与 `downloads\channel-rsproxy.toml`（各自的 `.sha256` 也保留）。

## 4. 命令执行明细

### 4.1 安装锁定依赖

```text
npm ci --ignore-scripts --registry=https://registry.npmjs.org
```

| 轮次 | Node | 退出码 | 输出 |
| --- | --- | --- | --- |
| 首轮 | v24.22.1（PATH 全局） | 0 | `added 157 packages in 12s`；仅 `EBADENGINE` 告警（`engines.node` 要求 `^24.22.3 || >=26.13.1`） |
| 复核轮 | **v24.22.3**（`D:\nodejs\node-v24.22.3-win-x64`，`package.json` 的下限） | **0** | `added 157 packages in 57s`，无引擎告警 |

日志：`logs\npm-ci.log`、`logs\npm-ci-node24223.log`。

### 4.2 构建插件

```text
npm run build
```

退出 **0**，12.2s：`build: bundled 12 browser modules (115607 bytes)`、`build: generated PTC declarations for 18 capabilities (124326 bytes)`、`build: compiled src/ to lib/ and copied 60 assets`。日志：`logs\npm-build.log`。

### 4.3 Rust 单测

```text
cargo test --workspace --locked        # cwd = native/
```

退出 **0**，81s。汇总：**698 passed / 0 failed / 1 ignored**（`ops-search` 的 `unc_directory_is_walked_for_glob_grep_and_replace` 需要 `DSH_OPS_UNC_TEST_ROOT`，显式 `ignored`）；27 个 `test result:` 段（12 + 21 + 25 + 452 + 7 + 5 + 91 + 85 及若干 0 测试段与 doc-tests）。首次执行即包含 crates.io 依赖下载与全量 debug 编译（`Finished test profile … in 1m 05s`）。日志：`logs\cargo-test.log`。

### 4.4 worker 构建与 staging

```text
npm run build:ptc
```

退出 **0**，31.6s。关键输出与产物：

| 项 | 值 |
| --- | --- |
| 工具链行 | `toolchain: cargo 1.97.1 (c980f4866 2026-06-30)` |
| 编译 | `Finished release profile [optimized] target(s) in 29.27s` |
| staging 输出 | `win32-x64: 4179456 bytes, sha256 443b9d26384f5861fe0be124d68241a43c416fbaad2efc7f56aa39b3e8d2ff00`；`Validated 1 native runtime(s); no install-time scripts or permission changes.` |
| `native/target/release/dsh-ops-worker.exe` | 4,179,456 字节；SHA-256 `443B9D26384F5861FE0BE124D68241A43C416FBAAD2EFC7F56AA39B3E8D2FF00` |
| `runtime/win32-x64/dsh-ops-worker.exe` | 同上（staged 副本一致） |
| staged 回执 `runtime/win32-x64/provenance.json` | `{"version":"0.5.7","target":"win32-x64","executable":"dsh-ops-worker.exe","sha256":"443b9d26…","source":"native/Cargo.lock + native/src + native/windows-metadata; original MIT Rust core"}`；`native-runtime check` 比对通过 |
| 可执行性 | `dsh-ops-worker.exe --version` → `dsh-ops-worker 0.5.4`（crate 版本，非 package 版本；见 D-06 的 `tui-native` 阻塞） |
| PE 身份 | `TimeDateStamp = 1797211429`（2026-12-14 01:23:49 UTC） |

**与历史产物对比**：`4c0c4174…`（任务书点名，4,183,552 字节）与 `1096C5FE…`（TASK-0106 评审重建，4,183,552 字节）在本轮产物中**均不出现**；全盘 68 个 `dsh-ops-worker.exe`、23 个不同哈希里也没有 `4c0c4174…`。原因与判据见 [D-01 收口说明](TASK-0135-D-01-D-06书面收口说明.md) §1（同源码、不同链接身份 ⇒ 哈希不可复现）。日志：`logs\build-ptc.log`。

### 4.5 发布门禁 `verify-gate`

```text
node scripts/verify-gate.mjs --skip-install
```

退出 **1**，总耗时 **614.6s**（09:28:53 启动 → 09:39:07 结束）。脚本按设计在第一个失败步骤短路；在此之前的所有步骤退出 0：

| 步骤（脚本标题） | 退出码 | 备注 |
| --- | :---: | --- |
| `versions` | 0 | `node --version` → `v24.22.3` |
| `cargo version` | 0 | `cargo 1.97.1 (c980f4866 2026-06-30)` |
| `install locked dependencies` | — | `--skip-install` 且 `node_modules` 存在，打印显式跳过行（不计为步骤） |
| `build the plugin` | 0 | `npm run build` |
| `native worker unit tests` | 0 | `cargo test --workspace --locked --manifest-path native/Cargo.toml`（698/0/1） |
| `build and stage the native worker` | 0 | `4179456 bytes sha256 443b9d26…`（与 §4.4 同一产物） |
| `stage complete frozen Niubash payload` | 0 | archive 指向 §2 的冻结 v1.5.0 tarball；`Niubash 1.5.0: …\runtime\win32-x64\niubash\niu.exe (verified …)` |
| `Legacy Windows IPC payloads` | 0 | `npm run build:bash-ipc`（vcvars64 + 固定 Bash） |
| `manifest contract` | 0 | `validate-manifest: all 105 checks passed` |
| **`full suite verification`** | **1** | `node test/run.mjs` → `dsh-ops test: 54 of 306 suite(s) failed, 4 skipped in 554s` |
| `staged runtime closure` | 未执行（短路） | 见 §4.6 补跑 |
| `pack the release artifact` | 未执行（短路） | 见 §4.6 补跑 |
| `unpack the release artifact` | 未执行（短路） | 见 §4.6 补跑 |
| `packed runtime closure` | 未执行（短路） | 见 §4.6 补跑 |

脚本随后打印 `step failed (1): node test/run.mjs`，并以 1 退出。日志：`logs\verify-gate.log`（约 1.6 MB，含逐套输出）。

### 4.6 因短路而补跑的门禁尾步骤

按 `scripts/verify-gate.mjs` L240-256 的**同一命令行**在隔离环境逐条补跑（不延长任何超时、不改变断言）：

| 步骤 | 命令 | 退出码 | 输出 |
| --- | --- | :---: | --- |
| staged runtime closure | `node bin/native-runtime.mjs check --platform win32-x64` | **0** | `win32-x64: 4179456 bytes, sha256 443b9d26…`；`Validated 1 native runtime(s)` |
| pack the release artifact | `npm pack --pack-destination <temp>\pack` | **0** | `dsh-ops-0.5.7.tgz`，65,773,209 字节，SHA-256 `D1521E67FE61DC38B7C73BE6A175DE5314F4518684A0D4975D6AD8BB9A606667`；`package size: 65.8 MB` / `unpacked size: 126.5 MB` / `total files: 1194` |
| unpack the release artifact | `tar -xzf dsh-ops-0.5.7.tgz`（cwd = pack 目录） | **0** | 解包成功 |
| packed runtime closure | `node bin/native-runtime.mjs check --root <pack>\package --platform win32-x64` | **0** | 同哈希 `443b9d26…` |

日志：`logs\verify-gate-tail.log`（17s）。**说明**：这四步的绿不能替代 `verify-gate` 的整体绿；按门禁定义，`verify-gate` 的退出码是 **1**。

## 5. 全量套件红的逐项登记与归因边界

### 5.1 计数与名单（原样）

- `dsh-ops test: 54 of 306 suite(s) failed, 4 skipped in 554s`；54 = **51 断言失败** + **3 期限超时**。
- 3 套超时（300s 期限，脚本以 `DSH_OPS_SUITE_TIMEOUT_MS=300000` 运行，**未延长**）：`release-tar-modes`（302.55s）、`niubash-payload-integration`（303.01s）、`permissions`（304.74s）。
- 4 套 skip：`linux-attributes`、`linux-shell`（平台合法项）、`tui-host`、`tui-native`（无外部检出，见 D-06 文档）。**skip 不计通过。**
- 51 套断言失败：`alpha3-tools-compat`、`alpha3-publication-compat`、`bench-call-versions`、`ptc`、`canonical-file-runtime`、`credential-denial`、`context-read-files`、`discovery-external-lazy`、`discovery-attachment`、`discovery-composition`、`discovery-shared-source`、`cli-integrity`、`context-read-dedup`、`niubash-security-host`、`integration-diagnostics`、`native-guidance`、`native-providers-view`、`native-ptc-shared-source`、`ops-ptc-mode`、`mount`、`mode-contract-audit`、`progressive-loop`、`prompt-injection`、`prompt-user-teaching`、`ptc-composition`、`ptc-cost-accounts`、`ptc-config-truth`、`ptc-cost`、`ptc-departure`、`ptc-grant-lifecycle`、`ptc-guidance-cleanup`、`ptc-full-disclosure`、`native-result`、`ptc-hide-official`、`modes`、`ptc-two-tier-matrix`、`publication-reload`、`publication-reentry-rows`、`resident-switch`、`session-lifecycle`、`session-incremental`、`settings-disclosure-e2e`、`settings-wizard`、`shared-file-mutations`、`shared-file-read-contracts`、`standard-mode-costs`、`tool-change-scopes`、`wsl-prepare-merge`、`result-storage-cache-prep`、`ptc-sdk`、`niubash-consumer`。

### 5.2 与 TASK-0126 基线的差集（逐套可复核）

以 [TASK-0126 附录 A](TASK-0126-rc.1全量归因报告.md) 的 51 套红为基线（49 FAIL + 2 TIMEOUT）：

| 差集 | 套件 | 归因（本轮证据） |
| --- | --- | --- |
| **转绿（2 套）** | `host-metadata`、`integration-host-floor` | TASK-0127（W-R1）声明矩阵同步已合入基线（`bd09ac57`）；本轮分别 4/4、22/22 通过 |
| **本轮新增（5 套）** | `niubash-consumer` | 套件内 `npm install --ignore-scripts --offline` 报 `ENOTCACHED`（`semver` 不在隔离 npm 缓存）：**本轮环境冷缓存**，非源码问题；命中缓存的运行应通过 |
| | `release-tar-modes`、`niubash-payload-integration` | 触发 300s 套件期限（302.55s / 303.01s，均超出不到 5s）：**并发/冷启动时限**；未延长超时（任务硬约束） |
| | `cli-integrity`、`niubash-security-host` | 断言内等待被 PowerShell 子进程 `ETIMEDOUT`（`integrity-labels.ps1` 多次 5s 超时）与 5s 原生子进程就绪等待打断：**同一并发压力下的时序**；非源码语义变化 |
| **保持红（49 套）** | 0126 的 51 套红除上述 2 套转绿外的其余全部 | 本轮以 **48 套断言失败 + 1 套期限超时**（`permissions`，0126 时是 120s 超时，本轮 300s 期限仍超）的形式呈现；与 TASK-0126 §4/§5 的 A–J 分组一致，属尚未合入的 W-R2～W-R8 修复波次 |

结论边界：**本轮没有出现可由本任务改动解释的新红**——本任务只新增两份 `docs/TASK-0135-*.md`，`git diff 0d668cec HEAD -- native` 为 0，且未改 `src/`、`test/`、`scripts/`。同时，**门禁不绿是事实**：全量步骤按设计阻断了 release gate，不能按通过计；要得到绿门禁，需先合入 W-R2～W-R8 并预热 `niubash-consumer` 的 npm 缓存，再在同一隔离配方下重跑 `node scripts/verify-gate.mjs --skip-install`。

### 5.3 其它观察（不改变判定）

- `ptc-sdk` 本轮 274.92s、11/12 检查失败（未到期）：属 TASK-0126 A 组「工具注册表读法」的真实读面缺口，不是时限。
- `bash-ipc`（266.07s）、`file-operations`（270.34s）在 300s 预算内**通过**；这两套在 TASK-0124 的 120s 预算下曾超时，本轮绿是预算差异而非修复，**不计为转绿能力**。
- `settings-wizard` 的符号链接用例仍因 `EPERM` 失败（D-07 记录的能力前提未变），属环境能力，不是本轮新增。
- 逐套输出中的 `worker selected without provenance verification …` 行是套件**显式选择** worker 路径时的既有提示，不是错误。

## 6. 未执行项与理由

| 项 | 状态 | 理由 |
| --- | --- | --- |
| `npm run verify` | 未执行 | 内容 = `build + validate-manifest + 全量套件`，本轮已分别执行（§4.2/§4.5/§5）；套件红会使 `verify` 同样退出 1 |
| `npm run typecheck`、`npm run check:size` | 未执行 | 不在任务书点名的三条门禁命令内，`verify-gate` 也不含这两步（CI 为独立 job） |
| `npm run verify:release` / `bin/check-release.mjs` | 未执行 | 同上；打包后的 `native-runtime check --root` 已覆盖运行期闭环（§4.6） |
| 0.2.3-alpha.2 双方言不回归 | 未执行 | 不在本任务范围（TASK-0126 已记录其口径） |
| `tui-host` / `tui-native` 实跑 | 尝试但不可执行 | 见 [D-06 收口说明](TASK-0135-D-01-D-06书面收口说明.md) §2.2：全盘无 dsh-TUI 源码检出；唯一安装包缺未打包 `lib/types/*.js`；`tui-native` 另被 worker 版本前置断言挡住 |

## 7. 可复核性

| 项 | 位置 |
| --- | --- |
| 基线 / 分支 | `git rev-parse HEAD` → `9c7e31fd04f4573d30f5305d5bf028a4a023e385`；`git rev-parse --abbrev-ref HEAD` → `task/task-0135` |
| 源码身份 | `git rev-parse 'HEAD:native'` → `6e88a2fca624780a49af20e42f501af56aeef3a8`；`git diff --quiet 0d668cec HEAD -- native` → 0 |
| worker 哈希 | `Get-FileHash native\target\release\dsh-ops-worker.exe -Algorithm SHA256` → `443B9D26…`；`runtime\win32-x64\provenance.json` 同哈希 |
| 全部门禁原始日志（任务 temp，不入库） | `logs\npm-ci-node24223.log`、`logs\npm-build.log`、`logs\cargo-test.log`、`logs\build-ptc.log`、`logs\verify-gate.log`、`logs\verify-gate-tail.log`、`logs\rustup-install.log`、`logs\rustup-install-rsproxy.log`、`logs\tui-rerun.log`、`logs\tui-adapter-scan.log`、`logs\worker-artifact-scan.log`、`logs\relink-probe.log` |
| 复跑命令 | 见 §4.1–§4.6 的命令行；环境变量见 §2（脚本 `temp\TASK-0135\scripts\env.ps1`、`gate-tail.ps1`，均不入库） |
| 工作树状态 | 本记录与 D-01/D-06 说明是本任务仅有的仓库改动（两份 `docs/TASK-0135-*.md`）；未合并、未 push |
