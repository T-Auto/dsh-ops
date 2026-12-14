# TASK-0089｜本地 main 验证环境复核

**可复现的是未安装项目依赖导致的本地失败。** 在同一份全新归档、相同 Node/npm 下，仅执行锁安装就让类型检查、构建和限定测试从 exit 1 变为 0。没有证据将这一现象追溯为用户原始 CI 红灯或 0084 的 API 回归。无需更改项目脚本、锁文件或生产代码。不是全量 CI 通过结论。

## 时序和历史矩阵（主会话转录的 task_board TASK-0084 reviews[1]）

第二轮 reject 的 at 为 2026-12-13T07:14:30.432Z（北京时间 15:14:30.432，.434Z 是账本更新时间），0089 派发为 07:21:21.014Z，晚 6 分 50.582 秒；派发后另按要求等待主会话放行。无后续通过记录。实际受验 HEAD `7e61f27a97405810becc2beab9cfda01513f7142`，不是另一个 main-based 分支的 `87f010241618342cbe737e8be53e5fc39b9f7f36`。本次仅验证本地 main `8ec7f961e43363acd708e110479271d80cd4da02`，不代表四 PR 后远端 main 快照 `b828c3a408236cd6f72f32de1905c2c60ffa9d21`。

0084 使用 Node 24.22.1 / npm 11.19.1，typecheck、build 均 PASS 0。以下为历史 `node test/run.mjs <filter>`，未在 0089 重跑这些失败或跳过项：

|filter|结果 / exit|证据与归类|
|---|---|---|
|publication-reentry|FAIL 1|8/9，tools.executable is not a function，接口不匹配|
|publication-reentry-rows|FAIL 1|9/10，tools.definitions is not a function，接口不匹配|
|ptc-deferred-rejection|FAIL 1|3 项各等待注册 30s 超时，注册行为回归|
|publication-registrar|FAIL 1|22 项中 18 失败，definitions/executable 方言与 AggregateError|
|replacements-admission|TIMEOUT（runner FAIL 1）|120s，官方工具与 replacements 并存，替换行为回归|
|ptc-sdk|SKIP 0|当时没有 native worker，非通过；没有据此认定工具链故障|

五项回归留独立代码任务处理。历史 PASS：adapter-boundary 3/3、settings-client 3/3、client-settings-plugin-manager 10/10、settings-ui 27/27、scoped-tools-delay 4/4、shells-incremental 2/2、probe-isolation 13/13、standard-mode-costs 5/5；未提供逐项退出码。

## 0089 首轮与返工对照

首稿 worker 未跑动态命令。之后独立验收者在 0089 基线环境（Node 24.22.1、npm 11.19.1，cargo 不在 PATH）观察到 `npm run build` FAIL 1（ERR_MODULE_NOT_FOUND，typescript）、`npm run typecheck` FAIL 1（找不到 tsc）、`npm test` FAIL 1（pretest 缺 typescript，尚未进入套件）。`npm exec --no -- <工具> --version` 对 tsdown、tsc、vitest 均为 1。tsdown/vitest 非项目依赖，不安装；tsc 来自 typescript 而非同名 npm 包。

返工准备时两次 npm ci 误在任务根启动，均取消，无有效退出码，留下被忽略的部分 node_modules，未作为验收输入。初探 `.tmp-89-clean`（报告分支归档、非正式隔离对照）用系统 Node 24.22.1 出现 EBADENGINE，锁安装、类型检查、构建、限定测试仍均为 0。以下正式对照不用该目录的依赖或缓存。

### 正式对照复现步骤

1. 在任务根用 `git archive --format=tar --output=.tmp-89-validation.tar 8ec7f961e43363acd708e110479271d80cd4da02`，解包到新建空目录 `D:\dsh-workstation\data\workstation\worktrees\TASK-0089\.tmp-89-validation`（下称 V）。归档无 .git，内部 rev-parse 向上找到的是报告分支 d91df2f7，不是归档源。
2. 使用 Node 官网 v24.22.3 的 node-v24.22.3-win-x64.zip，SHA256 与官方 SHASUMS256.txt 一致：`e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f`。将 V 下 `.tools\node-v24.22.3-win-x64` 置于进程 PATH 首位，用其中 npm.cmd（11.19.1）和 node.exe（24.22.3，满足 ^24.22.3 || >=26.13.1）。
3. 在 V 内创建并为每次 npm 进程设置 HOME、USERPROFILE、DSH_HOME、TEMP、TMP、NPM_CONFIG_CACHE，依次为 V 下 `.home`、`.userprofile`、`.dsh-home`、`.temp`、`.tmp`、`.npm-cache`。`test/run.mjs` 经 `test/lib/suite-runner.mjs` 在系统临时目录下为每套再创建独立 DSH_HOME。
4. 在 V 顺序执行表中命令，随后 `npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org` PASS 0（155 包，30s，lock v3），再按相同顺序执行。确认本地 `node_modules/typescript/lib/tsc.js` 存在，版本 6.0.3。下表为 npm 子命令退出码，不是外层循环状态。

|命令|安装前|安装后|
|---|---|---|
|`npm run typecheck`|FAIL 1，tsc 不可识别|PASS 0，tsc -p . --noEmit|
|`npm run build`|FAIL 1，TypeScript is missing; run npm ci --ignore-scripts first|PASS 0，13 个浏览器模块、18 项声明、60 个资源|
|`npm test -- adapter-boundary`|FAIL 1，pretest 同上|PASS 0，1 suite、3/3，0 skip、0 timeout|

只验证上述过滤项；未执行无过滤 npm test 或完整 verify-gate，避免重跑排除项。恢复方法是先锁安装再构建，不依赖全局 tsc；隔离目录不进入交付。

## Native worker 复核

仓库固定 Rust 为 `1.97.1`（`native/rust-toolchain.toml`，profile minimal，rustfmt/clippy）。本机初始 `cargo`/`rustc` 不在 PATH。按授权在 V 的 `.rustup`/`.cargo` 安装 rustup 固定 1.97.1；rustup-init SHA256 为 `38027D51D69A5D05493627A0634DBEA52D6CD793C8F072D2373D3F4163EEC7DB`。首轮异步安装的 rustup-init 在报告编辑时仍运行；之后完成，输出 `1.97.1-x86_64-pc-windows-msvc installed - rustc 1.97.1 (8bab26f4f 2026-07-14)`、`rustup-init EXIT=0`、`cargo 1.97.1`、`rustc 1.97.1`。此前并发探测命令恰在安装过程中执行，故一次 `rustup run ... rustc --version` 得到 `missing manifest` 是时序竞态，不代表最终安装损坏。

首轮 `npm run build:ptc` 在 Rust 安装尚未完成的竞态中 exit 1，首错为 `no working Rust toolchain found`；该次 `check:ptc-runtime` 未执行。随后 rustup-init 完成并报告 Rust 1.97.1/rustc 1.97.1，第二次构建曾因我设置了 `CARGO_TARGET_DIR=.cargo-target` 而 staging 找不到项目预期的 `native/target/release`，exit 1；这不是仓库脚本修复，也不是生产代码问题。移除该进程级覆盖后，在同一 V 和专属 `.cargo`/`.rustup` 中重跑成功：`npm run build:ptc` exit 0，生成 Windows x64 worker 4,184,576 bytes，sha256 `833ef7132051643c3161d3f51a282f9ffdc6c89a67a165e220f4733768334305`；`npm run check:ptc-runtime` exit 0，验证 1 个 staged runtime。V 最终包含 `runtime/win32-x64/dsh-ops-worker.exe` 和 provenance receipt。上述 staging 失败属于验证者错误的 target-dir 隔离设置，已通过恢复仓库默认路径解决。

按“仅限单物理核”要求，最后一次复核设置 `CARGO_BUILD_JOBS=1`，并移除 `CARGO_TARGET_DIR` 覆盖：`npm run build:ptc` exit 0（增量 release 构建 0.32s），`npm run check:ptc-runtime` exit 0；worker 4,184,576 bytes，sha256 仍为 `833ef7132051643c3161d3f51a282f9ffdc6c89a67a165e220f4733768334305`。

## 最终判定

发现并复现了本地验证前置问题：空 checkout 不含 `node_modules` 时直接运行门禁会因未执行 `npm ci` 而缺 TypeScript；`npm ci --ignore-scripts --no-audit --no-fund` 在 V 的专属 npm 缓存中恢复依赖，且 typecheck/build/adapter-boundary 限定测试均 PASS 0。还验证了仓库固定 Rust 1.97.1、native build 和 staged runtime 均可在专属工具链/路径下完成 PASS 0。恢复步骤是：使用官方校验的 Node 24.22.3，设置专属 HOME/USERPROFILE/DSH_HOME/TEMP/TMP/npm cache/CARGO_HOME/RUSTUP_HOME，执行锁安装，然后不设置 CARGO_TARGET_DIR 覆盖，依次运行 typecheck、build、限定测试、build:ptc、check:ptc-runtime。

这证明了本机环境的可恢复性，但不能证明 0084 的五组 API 回归由环境造成；五组历史 FAIL 和 ptc-sdk SKIP 保持原分类，未重跑。没有修改项目脚本、锁文件、Rust 配置或生产代码；未执行无过滤全量 test/verify-gate。
