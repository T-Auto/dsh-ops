# CI 排错说明

`ci.yml` 里的每一个 job 都是合并门禁，`release.yml` 拒绝从未经验证的 commit 或被移动过的 tag 发布。所以一条红检查**一定**对应某种东西：缺陷、缺工具链、环境问题，或者在跑完之前被取消。本页是自查路径——先做 60 秒定位，再按日志关键字跳到对应小节。

英文版本：[ci-troubleshooting.md](ci-troubleshooting.md)。

## 0. 60 秒定位

```console
gh pr checks <pr>                                        # 哪一项红、对应 job URL
gh pr view <pr> --json mergeStateStatus,reviewDecision    # 这里的 BLOCKED 是「待审核」，不是 CI 红
gh run view <run-id> --json event,conclusion,jobs --jq '.jobs[] | .name + " => " + .conclusion'
gh run view <run-id> --log-failed                         # 失败 step 的日志
```

读堆栈之前先确认四件事：

1. **什么事件触发的？** `pull_request`、`push`、`merge_group` 或 `workflow_dispatch`。`ci.yml` 的 `push` 只覆盖 `main`、`0.3.2` 和 `release/0.4.0`；手动 dispatch `ci.yml` 会在所选 ref 上跑完整门禁。只有 `release.yml` 把分支上的 dispatch 当作 dry run（停在 `publish`，见 §4.6）。fork PR 的第一次 run 可能停在 `action_required`（见 §2.1）。
2. **是不是被取消了？** PR run 上的 `conclusion: cancelled` 通常表示有更新的 push 顶掉了同一 PR 的旧 run（`ci.yml` 只在 `github.event_name == 'pull_request'` 时设置 `cancel-in-progress`）。`push`、`merge_group` 与 dispatch 的 run 不会被更新的 run 取消，`release.yml` 也从不取消正在进行的发布。被顶掉的 PR run 不是缺陷信号——读该 head commit 最新的 run。如果取消前某个阻塞 job 已经真失败，那部分仍是真失败，要看那个 job。非「被顶掉」的取消（例如手动取消）同样不是对代码的裁决，重跑当前 commit 即可。
3. **是 job 红还是 run 红？** `gh run view <run-id> --json jobs` 指出哪个 job 失败。在 `ci.yml` 里 run 级红只会是 `CI required` 判到了某个 job 失败。
4. **是门禁还是发布链路？** `ci.yml` 与 `release.yml` 互相独立；tag run 只会在 `v*` tag（或手动 dispatch）出现。

如果 `gh run view --log-failed` 报 `stream error` 或漏掉失败行（大 step 会出现），直接下完整日志包：

```console
gh api repos/T-Auto/dsh-ops/actions/runs/<run-id>/logs > run.zip && unzip -o run.zip -d run-logs
# 或单个 job：
gh api repos/T-Auto/dsh-ops/actions/jobs/<job-id>/logs
```

## 1. 索引：日志行 → 小节

| 看到什么 | 去哪看 |
| --- | --- |
| 0 个 job、红叉、`action_required` | §2.1 fork 审批 |
| job 显示 `cancelled` | §2.2 被取消的 run |
| `npm ci` / `rustup` / cache 期间 `ENOTFOUND`、`ECONNRESET`、registry 报错 | §2.3 网络 |
| `No space left on device` | §2.4 磁盘 |
| `check-workflows: N of M check(s) failed` | §3.1 workflow-lint |
| `check-file-size: … FAIL` | §3.2 source-size |
| `rustfmt` diff / `warning: … clippy` / `error: could not compile` | §3.3 rust-lint |
| `verify-gate` 里 `step failed (…): <step>` | §3.4 门禁步骤 |
| `--- <suite> exited 1` | §3.4.7 某个套件失败 |
| `--- <suite> skipped while DSH_OPS_REQUIRE_RUNTIME=1` | §3.4.3 不允许的 skip |
| `suites skipped that must not skip on <target>` | §3.4.4 skip 策略 |
| `the runner discovered N suite(s); M test file(s) are on disk` | §3.4.2 套件清单 |
| `manifest checks: expected at least 59` | §3.4.5 manifest |
| `no suite summary line` | §3.4.6 runner 死掉/超时 |
| `grep -Eq 'statically linked'` 失败 | §3.4.8 musl |
| `native-runtime check` 报错 | §3.4.9 运行时闭包 |
| `required native suite …` | §3.4.10 必需原生套件 |
| `WINDOWS-PREFLIGHT …` / `Windows CI requires at least 10 GB` / `Node … is below the declared floor 24.22.3` | §3.5.1 Windows 预检 |
| `UNC-REGRESSION …` / `ran zero tests` / `SMB share already exists` | §3.5.2 UNC 回归 |
| `niu: line 1: … Permission denied` | §3.5.3 Niubash 执行 |
| `Pinned Bash is unavailable` / `DSH_OPS_TEST_BASH` | §3.5.4 Bash 载荷 |
| `EPERM … .tgz.modes-…` 重命名 | §3.5.5 EPERM |
| `ENAMETOOLONG … \dsh-ops\shells\niubash-prepared\<64 hex>.stage-XXXXXX` | §6.1 Windows 短临时根 |
| `niubash-consumer` 中 `npm error code ENOTCACHED … semver` | §6.1 npm 元数据预热 |
| `no FSEvents event … within 30s` | §3.6 macOS |
| `alpha2-node-floor` 仅在 Node 24.22.3 上红 | §3.7 Node 下限 |
| `tools-trial: N tool(s) failed` / `tools-trial-report.md` | §3.8 tools trial |
| `CI required` 打印出非 `success` 的 job | §3.9 聚合 |
| `tag vX does not match the package version` | §4.2 |
| `tag … points at …, but this run builds …` | §4.3 tag 被移动 |
| `no successful 'CI required' check` | §4.4 commit 未验证 |
| `check-release` / receipt / `SHA256SUMS` 不匹配 | §4.5 发布闭包 |
| `Publish the GitHub Release` 显示 skipped | §4.6 不是 tag / dry run |
| `gh release upload` 缺资产报错 | §4.7 只追加发布 |

## 2. 任何 job 开始之前

### 2.1 fork PR：红叉但 0 个 job

fork PR 的第一次 run 需要维护者批准（`conclusion: action_required`）。有些 fork run 完全不启动，被记为 `failure` 但**没有任何 job**、没有 annotation——这是 fork 审批/权限门，**不是**贡献者的代码问题。不要让贡献者「修 CI」，批准即可：

```console
gh api -X POST repos/T-Auto/dsh-ops/actions/runs/<run-id>/approve
```

同样的机制也解释了「PR head 早于当前 `ci.yml`」的情况：`pull_request` 事件读的是 PR 自己的 workflow 文件，旧分支跑的是旧 workflow（或什么都不跑）。请对方 rebase。

### 2.2 被取消的 run

`ci.yml` 用 `concurrency: cross-platform-${{ github.ref }}`，`cancel-in-progress: ${{ github.event_name == 'pull_request' }}`。只有同一 PR 上更新的 push 会取消上一条 run；`push`、`merge_group` 与 dispatch 的 run 按 ref 排队，不会被更新的 run 取消。`release.yml` 用 `cancel-in-progress: false` 串行化 `release-${{ github.ref }}`，所以一次发布会让正在进行的发布先跑完。被顶掉的 PR run 不是缺陷证据——读该 head commit 最新的 run。只有在取消**之前**阻塞 job 已经真失败时才需要读被取消的 run；其它取消（手动或 workflow 级）同样不是对代码的裁决。

### 2.3 网络、registry 与缓存

如果只有这一步失败、重跑就绿，按环境问题处理：

- `npm ci` — `ENOTFOUND`、`ECONNRESET`、`EAI_AGAIN`、registry 5xx；workflow 用 `--ignore-scripts --registry=https://registry.npmjs.org`。
- `rustup toolchain install`（由 `.github/actions/setup` 执行）— 工具链下载失败。
- `actions/cache` — restore/save 的告警不致命，save 失败不会让 job 红。
- `actions/upload-artifact` — `Failed to CreateArtifact: … ENOTFOUND` 是 GitHub 侧 DNS 抖动，不是 action 版本问题；重跑即可（235 次里只出现过 1 次）。
- 发布门禁里的 `gh api` / `git ls-remote` — 5xx 或 DNS 失败会让 gate 红；重新 dispatch。

### 2.4 磁盘

托管 `windows-2025` 镜像文档标称约 14 GB 可用空间，Windows 预检要求 `RUNNER_TEMP` 所在卷至少有 10 GB 空闲，否则拒绝开始该腿（§3.5.1）。这条腿要装固定的 Bash 载荷（411 MB）与 Niubash 载荷、构建 worker 并解包打包后的 tarball。如果预检打印 `Windows CI requires at least 10 GB`，说明在任何构建之前卷空间就已经不足——按 runner 镜像漂移处理，而不是去清缓存依赖。如果预检通过后才出现 `No space left on device`，那么「恢复出来的旧的大 cargo 依赖缓存 + 载荷下载与 target 目录」仍可能把剩余空间耗尽。缓存只存依赖（见 `docs/ci.md`）；删缓存条目或改动 key 的某个哈希输入（`Cargo.lock`、`rust-toolchain.toml`、`.github/actions/setup/action.yml`），产品代码无需改动。

## 3. 逐个门禁的错误字典

### 3.1 `workflow-lint` — `scripts/check-workflows.mjs`

每条失败都是结构不变量，不是测试。消息本身说明了要改哪里；改 workflow 或 lint 常量，绝不改断言本身。

| 消息片段 | 含义 | 处理 |
| --- | --- | --- |
| `every job is classified in EXPECTED_BLOCKING / EXPECTED_NON_BLOCKING` | `ci.yml` 加了 job 但没分类 | 把 id 加进 `scripts/check-workflows.mjs` 的 `EXPECTED_BLOCKING` 和 `ci-required` 的 `needs` |
| `"CI required" waits on exactly the blocking jobs` | `needs` 与常量不一致 | 改 `needs` |
| `"CI required" reads every result from toJSON(needs)` / `fails unless every result is "success"` / `never interpolates a result` | 判定步骤被改回手写名单、被弱化，或把 `needs.<job>.result` 直接插进脚本 | 恢复 `NEEDS: ${{ toJSON(needs) }}` 环境变量与 `jq -e 'all(.[]; .result == "success")'` 判定 |
| `validate covers exactly the four shipped targets` / `every validate leg bounds its own runtime` / `hands its matrix target to the gate` | 矩阵少了某个平台腿、腿丢了 `timeout`，或 gate 不再收到 `--target`（错误的 runner 不会被拒绝） | 恢复该腿或 `--target ${{ matrix.target }}` 参数 |
| `the Linux leg tests the musl worker that is published` | 删掉了 `worker_target`，suite 只测 glibc 构建 | 恢复 `worker_target: x86_64-unknown-linux-musl` |
| `clippy covers the Linux, Windows and macOS code paths` | clippy 步骤少了某个 `--target` | 恢复；否则 `cfg(windows)` / `cfg(target_os = "macos")` 后的代码永远不会被 lint |
| `no blocking job sets continue-on-error` | 有门禁「退出」了 | 去掉 `continue-on-error` |
| `"CI required" runs even when a dependency fails` | 丢了 `if: always()` | 加回来 |
| `ci.yml: serializes per ref and only cancels a superseded pull-request run` | 并发组或「只对 PR 取消」的表达式被改了 | 恢复 `group: cross-platform-${{ github.ref }}` 与 `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` |
| `ci.yml: the obsolete Node 22.19 floor job is removed` / `ci.yml: alpha2-node-floor validates the declared Node 24.22.3 minimum` / `… installs locked dependencies` / `… runs the full functional gate` | Node 下限腿被删、被改成别的最低版本，或不再安装依赖/跑门禁 | 保留一个在 Node 24.22.3 上跑 `npm ci` 与 `verify-gate.mjs --skip-install` 的阻塞 job `alpha2-node-floor`；绝不恢复已删除的 Node 22.19 job |
| `… Windows matrix leg must run on the GitHub-hosted windows-2025 runner …` / `Windows job must run on the GitHub-hosted windows-2025 runner` / `no self-hosted runner or unsupported hosted Windows label (use windows-2025)` | Windows 腿使用了 self-hosted 或不受支持的 runner 标签 | 用 `windows-2025`；不要加回退标签或自托管镜像 |
| `… runs the hosted Windows preflight (disk, ACL, toolchain)` / `preflight runs after the setup action installed the toolchain` / `preflight is gated to the Windows leg` | preflight 步骤被删、被挪到 `.github/actions/setup` 之前，或被门控到别的平台 | 恢复 Windows job 上 setup 之后的该步骤（或以 `if: runner.os == 'Windows'` 门控） |
| `… runs the UNC directory regression on a unique local SMB share` / `UNC regression is gated to the Windows leg` | UNC 回归被删，或它的平台条件被改 | 只在 Windows 腿恢复 `unc-regression.ps1` 步骤 |
| `Windows steps cannot opt out with continue-on-error` / `Windows steps cannot be skipped with a false condition` / `Windows job must be unconditional so a skip cannot hide it` | Windows 要求被做成可退出或有条件的 | 去掉退出开关；托管能力缺失必须让该腿失败 |
| `no Hyper-V, in-VM command or historical sandbox action in an active workflow` / `no failure() branch that could fall back to the host` / `no host system drive, administrative share or localhost C$ path` | 活跃 workflow 重新引入了旧的 VM/sandbox 路径或宿主回退 | 删掉；Windows CI 只跑在一次性托管 runner 上，只碰 `RUNNER_TEMP` |
| `native/rust-toolchain.toml pins a channel` / `installs Rust through the setup action, not rustup directly` / `does not pin a cargo version by hand` / `reads the Rust channel from native/rust-toolchain.toml and never spells the version` | workflow 或 setup action 写死了 Rust 版本，而不是从 toml 读取 | 通过 `uses: ./.github/actions/setup` 安装；版本只改 `native/rust-toolchain.toml` |
| `.github/actions/setup/action.yml: …`（缓存） | 缓存在 push 以外的事件上保存、丢了 job/系统/架构作用域、保存步骤与只恢复步骤不一致、工具链哈希移出了 key 的固定前缀，或开始存工作区产物 / `ops-*`、`dsh-ops-*` 之外的本地 crate | 恢复消息里点名的属性；它们保证 PR 不会挤掉 `main` 的缓存、一个 job 的缓存不会被另一个 job 取到 |
| `release.yml: refuses a tag that was force-moved …` / `requires a green CI required check` / `runs the same verify-gate` / `checks the release closure` / `publishing is append-only` | 发布守卫被删除或改名 | 按名字找回 step；删掉这些守卫只有 lint 会发现 |
| `release.yml: the gate may read the tagged commit's check runs` | 丢了 `checks: read` | 恢复 job 权限 |
| `does not ask for write-all` / `does not use pull_request_target` | 安全不变量 | 去掉；越权 workflow 应重设计，而不是豁免 |

### 3.2 `source-size` — `scripts/check-file-size.mjs`

某个被 git 跟踪的代码文件超过 1000 行。拆模块（仓库里已有 `src/shells/`、`scripts/lib/build/`、`src/capabilities/` 的先例）。不要提上限、不要加排除。本地 `node scripts/check-file-size.mjs` 会列出文件。

### 3.3 `rust-lint` — 格式与 clippy

工具链由 `native/rust-toolchain.toml`（1.97.1，含 rustfmt/clippy）钉住。本地必须用同一个：

```console
cargo +1.97.1 fmt --all --manifest-path native/Cargo.toml            # 修复
cargo +1.97.1 fmt --all --check --manifest-path native/Cargo.toml    # 校验（CI 跑的就是这条）
rustup target add x86_64-pc-windows-msvc aarch64-apple-darwin
cargo +1.97.1 clippy --workspace --all-targets --locked --manifest-path native/Cargo.toml \
  --target x86_64-unknown-linux-gnu --target x86_64-pc-windows-msvc --target aarch64-apple-darwin -- -D warnings
```

clippy 对三个系统族都要跑：`#![cfg(windows)]` 与 `cfg(target_os = "macos")` 后面的代码在 Linux 上编译为空。`--target` 只做类型检查，不需要链接器或异构宿主。

- `cargo fmt` 失败：永远用钉住的工具链跑 formatter，不要手改格式。不同 rustfmt 版本结果可能不同，这正是版本只写在一处的原因。
- `clippy` 失败：`-D warnings` 把每条 lint 变成错误。本地复现后，要么按建议改（`cargo clippy --fix`），要么在**该处**用注释说明并只静音那一条 lint。不要加 crate 级 `#![allow(...)]`。
- 新的 Rust 版本会引入新 lint；版本被钉住，所以 lint 集合只有在改 `native/rust-toolchain.toml` 时才会变——那应该在单独 PR 里做。

### 3.4 功能门禁（`validate` 的四条腿与 `alpha2-node-floor`）

它们跑同一个入口：

```console
node scripts/verify-gate.mjs --skip-install --target <platform>
# Linux 腿另加 --worker-target x86_64-unknown-linux-musl
# alpha2-node-floor 在 Node 24.22.3 上跑同一个门禁，不带 --target
```

`--target` 必须等于宿主（`<platform>-<arch>`），所以标签错误的 runner 会让 gate 失败，而不是报告另一个平台的结果。`--worker-target` 在 `build:ptc` 之后构建该 triple 并覆盖 staged 的宿主 worker，因此所有经由 `runtime/<platform>/` 解析 worker 的 suite 测的都是发布的 musl 二进制；直接取 `native/target/release` 的 suite 仍使用 glibc 构建。门禁在每个目标上都设置 `DSH_OPS_REQUIRE_RUNTIME=1` 与 `DSH_OPS_ALLOW_SKIPS`，包括 `alpha2-node-floor`。

顺序是：`node --version`、`cargo --version`、`npm run build`（插件构建）、`cargo test --workspace --locked`、`npm run build:ptc`、可选的 `--worker-target` 构建、`npm run stage:niubash`、（Windows）legacy MSYS fixture + `npm run build:bash-ipc`、`npm run validate:manifest`、`node test/run.mjs`（全部套件）、`native-runtime check`、`npm pack`、解包、对包内再 check。失败会打印 `step failed (<code>): <step>` 和 summary。步骤之后的断言负责抓「静默失败」：manifest 下限、套件汇总行、套件清单、两套必需原生套件（§3.4.10）、skip 策略与汇总计数；最后以 `N assertion(s) failed` 结束。

#### 3.4.1 `step failed (101): native worker unit tests`

`cargo test --workspace --locked` 失败。这是 Rust 单测/集成测试，读 `---- <test> stdout ----`。本地：

```console
cargo +1.97.1 test --workspace --locked --manifest-path native/Cargo.toml
cargo +1.97.1 test --workspace --locked --manifest-path native/Cargo.toml <filter> -- --nocapture
```

macOS 专属测试（`ops-mac-index`、FSEvents、ACL clone 路径）与 Windows 专属测试（`windows-metadata`、UNC）在 Linux 上复现不了。如果失败的是托管 runner 上的计时测试，先看 §5 再改代码。

#### 3.4.2 `the runner discovered N suite(s); M test file(s) are on disk`

每个 `test/*.test.mjs` 都必须被收集。常见原因：套件文件改名但旧名仍被引用；套件在打印汇总行前崩溃；平台门槛写成了「发现过滤」而不是 skip。本地数一下即可：

```console
ls test/*.test.mjs | wc -l
DSH_HOME=$(mktemp -d) node test/run.mjs        # 打印 "N suite(s) passed, M skipped"
```

#### 3.4.3 `--- <suite> skipped while DSH_OPS_REQUIRE_RUNTIME=1`

门禁在每个目标上都设置 `DSH_OPS_REQUIRE_RUNTIME=1`，套件说「这台机器答不了」就变成失败。典型原因：

- 原生 worker 没构建/没 stage —— 先 `npm run build:ptc`（门禁自己会跑；若这里失败说明前一步 worker 构建已失败）；
- `niubash-consumer` / `niubash-payload-integration` 因缺 `DSH_OPS_NIUBASH_ARCHIVE` 而 skip —— 门禁会自己 stage 冻结归档，所以 skip 说明 `stage complete frozen Niubash payload` 失败了；
- Windows 上没设 `DSH_OPS_TEST_BASH` 且 legacy MSYS fixture provision 失败；
- `mount` 因没有可解析的原生 worker 而 skip（POSIX 只在这种情况允许 `mount` skip；其它原因跳过会同时触发下面的 skip 策略）。

允许跳过集合在 `scripts/verify-gate.mjs`，并以 `DSH_OPS_ALLOW_SKIPS` 传给 runner：

- POSIX（`linux-x64`、`darwin-arm64`、`darwin-x64`）：`mount`、`result-storage-cache-prep`、`windows-security`、`niubash-consumer`、`niubash-security-host`、`shells-full-access-confinement`、`shells-msys-shared-section`、`shells-niubash-prepared-boundary`，加上可选外部 checkout 的 `tui-host`、`tui-native`（`EXTERNAL_SUITE_DEPS`）。
- Windows（`win32-x64`）：`file-metadata`、`linux-attributes`、`linux-shell`，以及同一组外部套件。

其它任何 skip 都是缺陷——这是设计。不要为了转绿往集合里加名字：skip 不是通过。

#### 3.4.4 `suites skipped that must not skip on <target>`

同一条策略，按名字报出来：某套件跳出了平台允许集。修套件（或它需要的环境），不要在没有说明的同一 PR 里放宽集合。

#### 3.4.5 `manifest checks: expected at least 59, got none`

`npm run validate:manifest` 失败或打印的检查数低于下限。下限是下限、不是当前计数。读 `manifest contract` 步骤输出；validator 崩掉时什么都不会打印。

#### 3.4.6 `no suite summary line; the runner did not finish`

runner 死了（OOM、测试外的 panic、子进程死掉）。看 `full suite verification` 输出末尾。如果是 deadline，会打印 `--- <suite> exceeded the <N>s suite deadline`，直接判失败、不重试；检查挂死或资源争用，不要靠调大超时掩盖。

#### 3.4.7 `--- <suite> exited 1`

套件本身失败。每个套件会打印 `FAIL <检查名>` 与断言；读了之后本地复现：

```console
DSH_HOME=$(mktemp -d) node test/run.mjs <filter>
```

`DSH_HOME` 必须是新的临时目录，否则 harness 拒绝运行。带 `--keep-going` 时，如果某个套件失败但没有中止整轮，门禁的断言清单里还会多出 `the runner reported N failing suite(s); see its output above for the check names`；这一行不指向新的原因，仍然回到套件自己的输出。

#### 3.4.8 `file runtime/linux-x64/dsh-ops-worker | grep -Eq 'statically linked|static-pie linked'`

Linux worker 不是 musl 静态二进制。前一步（`build-ptc --target x86_64-unknown-linux-musl`）必须执行；`gnu` 构建或缺 target 会产出带 GLIBC 下限的动态二进制，在更老的宿主上会坏。

#### 3.4.9 `native-runtime check` —— staged 或 packed 运行时闭包

`runtime/<target>/` 或包内 `runtime/` 缺 worker、架构不对，或丢了 `provenance.json` 收据。检查构建产物：

```console
node bin/native-runtime.mjs check --platform linux-x64
ls runtime/linux-x64/
tar -tzf dist/*.tgz | grep '^package/runtime/' | head
```

#### 3.4.10 必需原生套件

`scripts/verify-gate.mjs` 固定了 `REQUIRED_NATIVE_SUITES = ['native-tools-registration', 'native-publication']`：它们合起来覆盖声明的 DSH `>=0.3.0-rc.1 <0.3.1-0` 契约，所以每个目标上都必须执行。套件跑完后，门禁会用以下之一失败：

- `required native suite file(s) missing: …` —— `test/<name>.test.mjs` 文件被删或改名；恢复它（或在同一个 PR 里同时改契约与本清单）。
- `required native suite(s) not executed: …` —— 文件在，但 runner 没有打印 `=== <name>.test.mjs (` 块：套件被过滤掉、在打印标题前崩溃，或没被收集。
- `required native suite(s) skipped on <target>: …` —— 套件被 skip；这两个套件的 skip 不是通过。
- `required native suite(s) failed: …` —— 套件在失败集合里；读它的 `FAIL` 行（§3.4.7）。

### 3.5 Windows 专属（`windows-2025`）

Windows 验证与 Windows 发布腿跑在 GitHub 托管的 `windows-2025` runner 上。每个 job 拿到一台全新的临时机器；没有运维托管 runner、VM、快照或共享宿主状态，加自托管回退是 workflow lint 会拒绝的回归（§3.1）。托管路径——runner 标签、`preflight.ps1` 与 `unc-regression.ps1`——已提交，并由 `scripts/check-workflows.mjs` 做静态校验；尚未经过首次真实云端运行确认（`docs/ci.md`，"Pending cloud verification"）。下面的行是已提交脚本会打印的内容，不是云端已跑绿的记录。不要在共享运维宿主机上复现 Windows CI 失败，也不要回退到自托管 runner；使用一次性的 Windows 环境或托管 runner，并让预检来判定能力，而不是弱化它。

#### 3.5.1 Windows runner 预检 —— `preflight.ps1`

该步骤（`Windows runner preflight (disk, ACL, toolchain)`）在两个 workflow 的每个 Windows job 上、`.github/actions/setup` 之后、`npm ci` 之前运行。能力缺失时按名字让 job 失败；没有任何跳过或降级为告警。它的输出行与失败片段：

| 看到什么 | 含义 | 处理 |
| --- | --- | --- |
| `required environment variable <name> is missing` | 该步骤不在 GitHub Actions 下运行；必须设置 `RUNNER_TEMP`、`GITHUB_RUN_ID`、`GITHUB_RUN_ATTEMPT`、`GITHUB_JOB` 与 `GITHUB_WORKSPACE` | 只在 workflow 里运行它；不要拿它当宿主配方 |
| `WINDOWS-PREFLIGHT disk OK: <N> GB free on <X>` | `RUNNER_TEMP` 所在卷通过了 10 GB 下限 | — |
| `runner volume <X> has <N> GB free; Windows CI requires at least 10 GB` | 托管镜像在任何构建之前空间就已不足 | 按 runner 镜像漂移处理：记录 `ImageOS`/`ImageVersion` 并上报；不要降低阈值 |
| `WINDOWS-PREFLIGHT acl OK: <path> full control for <principal>` | 每次运行新建的任务根通过了 ACL 回读与写入探测 | — |
| `task root already exists; refusing to reuse it` / `icacls failed to grant full control` / `ACL read-back on … does not name` / `write probe failed` | 无法创建仅授予 runner 用户的每次运行任务根 | 按 runner 镜像或 runner 用户漂移处理；上报日志；不要预先创建或复用该目录 |
| `WINDOWS-PREFLIGHT toolchain OK: node …, rustc … (channel …), git on PATH` | Node、钉住的 Rust 通道与 git 都符合预期 | — |
| `<tool> is not available on the Windows runner` / `native/rust-toolchain.toml pins no Rust channel` / `rustc reports '…', which does not match the pinned channel` / `Node … is below the declared floor 24.22.3` / `cannot parse the Node version '…'` | `.github/actions/setup` 没有装上预期的工具链，或镜像在其下发生了变化 | 修 setup action 或版本钉；低于 24.22.3 的 Node 不在声明的 `engines` 范围内，不要弱化检查 |
| `WINDOWS-PREFLIGHT OK` | 三项检查全部通过；该腿继续 | — |

三条 `* OK` 行按 disk、ACL、toolchain 的顺序打印，之后是 `WINDOWS-PREFLIGHT OK`；日志里没有最后这行，说明在能力确认之前就停了。

#### 3.5.2 UNC 目录回归 —— `unc-regression.ps1`

该步骤（`UNC directory regression (unique local share)`）只在 `ci.yml` 的 Windows `validate` 腿运行，不在 `release.yml` 运行。它在 `<RUNNER_TEMP>\dsh-ops-unc-<run_id>-<run_attempt>-<job>` 创建本次运行唯一的目录，显式授予 runner 用户完全控制 ACL，在上面创建唯一命名的本地 SMB 共享 `dshops-ci-<run_id>-<run_attempt>-<job>`，把 `DSH_OPS_UNC_TEST_ROOT` 设为 `\\localhost\<share>`，并在 `ops-search` crate 里跑被忽略的 `unc_directory` 测试。它从不挂载 `\\localhost\C$` 或任何管理共享；只碰自己创建的目录与共享，并在有保护的清理里只删除这些。测试运行必须以 0 退出，并打印 `test result: ok. <N> passed` 且 `<N>` 至少为 1——执行了零个测试的过滤运行会被拒绝。

| 看到什么 | 含义 | 处理 |
| --- | --- | --- |
| `UNC-REGRESSION share OK: \\localhost\… -> …` / `UNC-REGRESSION test OK` / `UNC-REGRESSION share removed: …` / `UNC-REGRESSION OK` | 共享已创建、被忽略的测试已通过、所有创建的资源已删除 | — |
| `required environment variable … is missing` / `icacls failed to grant full control` / `UNC regression failed with exit code …` | 该步骤的前置条件、授权或 cargo 运行失败 | 读它上面一行；把 setup/授权失败当作脚本或 runner 能力失败，而不是产品缺陷或 flake |
| `SMB share already exists; refusing to reuse it` / `UNC directory already exists; refusing to reuse it` / `SMB share name exceeds 80 characters` | 每次运行唯一的共享或目录已存在，或名字超过上限 | 在同一台机器上重跑同一 run/attempt/job 会按设计冲突；不要删除别的 run 的共享，也不要切到管理共享——重跑该 job 以获得新的 ID |
| `UNC regression ran zero tests; a filtered or skipped run is not capability verification` / 缺少 `test result: ok.` | 被忽略的测试被过滤掉或没有运行 | 回归没有验证任何东西；找出测试名或选择为什么没命中，不要接受这个绿的构建 |
| 测试开始后的 Rust 断言失败 | 真实的 `ops-search` UNC 缺陷 | 修产品；不是 runner 能力造成的 |

共享是 runner 本地的。如果镜像不再允许创建本地 SMB 共享，该步骤会失败；这是托管镜像必须提供的能力，不是把测试指向宿主共享或把该腿移出托管 runner 的理由。

#### 3.5.3 `niu: line 1: … Permission denied`

Niubash 载荷无法执行被指定的文件。已知的真实缺陷在相关 issue 里跟踪；重复出现就是产品缺陷，不是 runner 问题。先收集套件打印的完整 `replace`/`bash` stderr（命令与退出码），再开 issue。

#### 3.5.4 `Pinned Bash is unavailable. Run dsh-ops bash-runtime install, or set DSH_OPS_TEST_BASH …`

固定的 legacy Bash 载荷不在 `node_modules/@dsh-ops/bash-win32-x64`（由 `npm ci` 安装），且没有显式 `DSH_OPS_TEST_BASH`。发布门禁会显式 provision；CI 腿依赖 `npm ci`。检查 `npm ci` 是否按 `--ignore-scripts` 跑过（它仍会安装该载荷包）、以及平台过滤步骤没有把它删掉。

#### 3.5.5 `EPERM: operation not permitted, rename '….tgz.modes-…' -> '….tgz'`

tar 模式修复会把兄弟文件 rename 覆盖打包后的 tarball；Windows 上可能有人（杀软、未退出的 `npm pack` 子进程）持有句柄。它是环境相关的：先重跑该 job，看同一 commit 是否再次失败。**第二次仍失败**就按打包路径缺陷处理，不要当 flake。

### 3.6 macOS 专属

- `no FSEvents event for … within 30s` —— `native/crates/ops-mac-index/src/fsevents_tests.rs` 里的投递上界。它是**有界等待**，不是延迟断言；忙碌的托管 runner 上投递可能晚十几秒。如果反复触发，应按 stream 代码缺陷处理，而不是继续调大上界。
- `macos-15-intel` 腿更慢（中位 ~494 s，p99 ~1292 s），30 分钟 job 超时就是为它留的；不要用「减少工作量」来让慢 run 变绿。
- 大小写不敏感文件系统：同一目录里创建 `Foo` 与 `foo` 的测试在这里行为不同，用可区分的名字。

### 3.7 `alpha2-node-floor`

`alpha2-node-floor` 在 `ubuntu-24.04` 上以阻塞腿的形式，用 Node **24.22.3** 跑同一个功能门禁（`verify-gate.mjs --skip-install`）——这是 `package.json` `engines.node`（`^24.22.3 || >=26.13.1`）声明的下限。它覆盖 Node 下限；已过时的 Node 22.19 腿已删除，workflow lint 拒绝恢复它（§3.1）。只在 24.22.3 上复现的失败是支持边界缺陷（用了高于声明下限的 API），不是抬高下限或删掉该腿的理由。Windows 预检在任何构建之前执行同一个下限（§3.5.1）。

### 3.8 `tools-trial`

`node scripts/tools-trial.mjs` 在临时 `DSH_HOME` 下启动真实宿主并调用每个已发布工具。`FAIL` 就是工具坏了：修掉或回滚破坏它的改动。带原因的 `skipped` 不是失败（这个 build 还没发布的工具），报告会以 `tools-trial-report` 上传。本地复现：先 `npm run build`、`npm run build:ptc`，再跑该脚本。

### 3.9 `CI required`

聚合 job 会逐行打印每个阻塞 job 的结果。这里红说明某一行不是 `success`，没有别的失败要查。如果每行都是 `success` 而聚合仍红，是 workflow 接线坏了（见 §3.1 的 `needs`/失败循环断言）。某 job 因 run 被取消而 `skipped`，重跑即可。

## 4. 发布链路（`release.yml`）

`release.yml` 默认只读（`permissions: contents: read`）。`gate` 只额外要 `checks: read` 来读 tag commit 的 check runs；唯一有写权限的 job 是 `publish`，它只在 tag 上运行，提升为 `contents: write`，并使用 workflow 作用域的 `github.token`——从不使用仓库 secret。npm 发布不在这个 workflow 里（§4.8）。

### 4.1 它根本没跑

`release.yml` 只对 `v*` tag 的 `push` 或手动 dispatch 运行。分支 push、PR 永远不会发布。run 按 ref 串行化（`concurrency: release-${{ github.ref }}`）且 `cancel-in-progress: false`，所以更新的 run 会等正在进行的发布跑完，而不是取消它；发布是只追加的，不会被新的 push 取消。

### 4.2 `tag <name> does not match the package version v<version>`

tag 与 `package.json` 不一致。在 PR 里改版本、合并，然后给合并 commit 打 tag——绝不要移动 tag。

### 4.3 `tag <name> points at <commit>, but this run builds <commit>`

tag 在 run 排队后被 force-move 了（或 dispatch 的 ref 不是 tag 的 commit）。发布不可变，因此拒绝。发新版本。如果 tag 确实指向本次构建的 commit，重新 dispatch 同一 tag 来补齐中断的发布——它只追加缺失资产。

### 4.4 `the tagged commit <sha> has no successful 'CI required' check`

发布门禁要求 tag commit 的 `CI required` 为 `success`。原因：commit 直推 main 没跑 CI；跑失败；check 超出保留期；check 名变了。让 commit 走 PR 过 CI，或选对 commit——不要绕过这个守卫。

### 4.5 `check-release` / receipt / `SHA256SUMS` 失败

门禁会校验：四个目标齐全；每个 `provenance.json` 收据与 staged 字节一致；Windows IPC 二进制与源码摘要一致；manifest 与 runtime 白名单一致。按它指出的目标/收据排查：

```console
node bin/check-release.mjs
ls runtime/*/provenance.json
```

部分 artifact 下载、过期收据（重建了 worker 但没重新 stage）、缺目标，都会在这里失败而不是发出去。

### 4.6 `Publish the GitHub Release` 显示 skipped

`publish` 只在 `github.ref_type == 'tag'` 时运行。在分支（包括 `main`）上 dispatch 就是 dry run：构建、门禁、打包，然后停住——这是推荐的演练方式。

### 4.7 `publish` 因缺资产/已存在资产失败

发布是「只追加」：已有 Release 只接收缺失的资产。同名资产已存在且字节不同时不会替换（没有 `--clobber`）——请升版本。如果确实是文件缺失导致上传失败，重新 dispatch 同一 tag 与 commit。

### 4.8 npm 没有被发布

这是设计。`npm publish` 需要本仓库不授予 Actions 的 `NPM_TOKEN`；见 [release-process.md](release-process.md)。

## 5. 噪音还是缺陷？

- **被取消** → 不是裁决。被顶掉的 PR run 会被同一 head 上更新的 run 取代；读新的那个。其它原因的取消（例如手动取消）重跑即可。如果取消前某个阻塞 job 已经真失败，那部分仍是真失败。
- **fork 审批 / 0-job 失败** → 不是代码，批准。
- **网络 / DNS / registry** → 只有这一步失败且重跑绿时算噪音；同一步反复出现就开 issue。
- **托管 runner 上的计时测试** → 看同一 commit 在其它平台（Intel vs arm64、Windows vs Linux）是否绿、断言是否有有界等待。如果只是等待时间不够，那是**该宿主**的上界太紧——在修复里说明，不要改成重试循环来掩盖真实的 stream 缺陷。
- **flake 还是缺陷** → 同一 commit 跑两次。同一 job 第二次仍红 = 缺陷；同 commit 重跑变绿 = flake 候选：带上两个 run id 记录，让下一个人能判断比例。
- **runner 镜像漂移**（同一 commit，某个平台因镜像/工具假设失败）→ 从日志记下镜像版本（`ImageOS`、`ImageVersion`），再调整步骤。

噪音可以重跑，**但重跑不是缺陷的修复**：门禁翻转前 30 天的审计里 20 次重跑，没有一次把真实失败变成绿。

## 6. 本地复现

使用一次性环境。这些命令用于诊断、复现套件与构建失败；它们复现不了只在托管环境里存在的能力检查（`preflight.ps1` 与 `unc-regression.ps1`），本地门禁变绿也不能作为托管 Windows 腿已通过的证据。Windows 上请使用一次性 VM 或 GitHub 托管的 `windows-2025` runner——不要用共享的运维宿主机——也不要加自托管回退。托管 Windows 脚本已提交，但首次真实云端运行仍待完成（`docs/ci.md`）。

```console
npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run build                                            # tsc + 资源
npm run build:ptc                                        # 原生 worker（多数套件需要）
cargo +1.97.1 test --workspace --locked --manifest-path native/Cargo.toml
node scripts/check-workflows.mjs                          # workflow lint
node scripts/check-file-size.mjs                          # 1000 行门禁
node scripts/tools-trial.mjs                              # 工具试用
node test/run.mjs <filter>                                # 单个/少量套件
DSH_HOME=$(mktemp -d) node scripts/verify-gate.mjs --skip-install   # 完整门禁
node scripts/apply-ruleset.mjs                            # admin：规则集 dry run（永不在 CI 跑）
```

Windows 上 `DSH_OPS_TEST_BASH` 指向校验过的固定 `bash.exe`（门禁会 provision），`DSH_OPS_TEST_NIUBASH` 指向 staged 的 `niu.exe`。CI 会设 `DSH_OPS_SUITE_TIMEOUT_MS`（各平台均为 300 s）；`DSH_HOME` 必须是临时目录。`DSH_OPS_TEST_JOBS` 可覆盖有界工作池的并发数（默认宿主可用并行度，`1` 为串行）。每套完成后整块打印输出与耗时，末尾列出最慢的十套。运行器在仓库外选一个固定的、按检出区分的临时根，并在其下为每套件建一对并列目录：一个作 `DSH_HOME`，一个作 TEMP/TMP；TEMP 即使指向仓库内也不会把夹具根移进检出区。并行池结束后有三套独占运行：`niubash-consumer` 因 prepack 重建共享 `lib/`；`permissions` 因真实 PowerShell/ACL、宿主装配与 PTC 启动在独占时能落在 120 秒期限内，与十几个 CPU 密集套件并行时则超出；`niubash-faces-consistency` 因逐个 face 启动 `winuxcmd` 的探测在并行池负载下超出未改的期限。运行器还在该套件期限开始前预热 legacy MSYS 夹具——高负载下冷准备一次需 12–34 秒，超过套件自身 10 秒的命令预算，而这段准备属于夹具工作、不是被测行为；套件仍走生产 `confinedBash`，并仍断言准备运行时位于其 `DSH_HOME` 之下。期限本身均未改。其他 Niubash 套件在各自临时 home 中准备独立副本，不再修改共享源 inode；真正执行 staged 载荷的 `niubash-faces-consistency` 与 `niubash-security-host` 还会在自己的 home 下拿到载荷私有副本，共享 staged 树不会被并发执行或写入。

### 6.1 Windows 本地门禁：短临时根 + npm 元数据预热

`niubash-preparation` 与 `niubash-workspace-mode` 在套件临时根过长时报
`EXECUTOR_UNAVAILABLE: … ENAMETOOLONG: … \dsh-ops\shells\niubash-prepared\<64 hex>.stage-XXXXXX`：prepared 版本目录在断言执行前就撞上 Windows 248 字符的目录路径上限，载荷本身完好。运行器优先取 ambient TEMP，所以长任务根就是原因——TASK-0138 实测 `D:\dsh-workstation\data\workstation\temp\TASK-0138\tmp`（54 字符，stage 路径 250 字符）失败，而 `D:\dsh-t-0142\tmp`（17 字符，213 字符）通过。`niubash-consumer` 则以 `npm error code ENOTCACHED … semver` 失败：它的 `npm install --offline` 需要 `semver@7.8.6` 的 packument，而 `npm ci` 只缓存 tarball、不缓存 packument。

在一次性 Windows 环境或托管的 `windows-2025` runner 上、短任务根（位于 `RUNNER_TEMP` 之下）里运行 [ci.md](ci.zh.md#windows-本地门禁) 的「Windows 本地门禁」配方。把 `USERPROFILE`、`DSH_HOME`、`CARGO_HOME` 与 npm 缓存都留在该根内，只缩短 `TEMP`/`TMP`。直接位于卷根下的任务根会继承一份只给 `Authenticated Users` Modify 的 ACL，而每个夹具都会用 `icacls /setowner` 认领；须一次性给该任务根授予账户完全控制，否则运行器会静默回退到另一个临时目录。用 `npm cache add semver@7.8.6 --registry=https://registry.npmjs.org` 预热元数据。绝不要给 `HOME`/`$HOME` 赋值：harness 拒绝不是自己创建的 home，历史上一次覆盖还搬动过用户数据。`niubash-consumer` 必须独占运行，因为它的 `npm pack` 会重建共享 `lib/`。配方实测 18/18（5.67 s）、1/1（0.34 s）与含 `niubash-security-host` 11/11 的 1/1（41.22 s），退出码均为 0，未改任何源码、断言或期限；命令、退出码与日志见[配方修复记录](TASK-0142-门禁环境配方修复记录.md)。

要精确复现托管 Windows 门禁，请在同样的一次性环境或托管 runner 上运行 `node scripts/verify-gate.mjs --skip-install --target win32-x64` 与 `.github/actions/windows-hosted/scripts/unc-regression.ps1`。绝不要在共享运维宿主机上运行它们，也绝不回退到自托管 runner。如果运行仍打印 `ENAMETOOLONG` 或 `ENOTCACHED`，是临时根或缓存不对——这些是环境失败，不是源码回归，因此不要延长超时或放宽 skip 列表。运行器会在第二行打印它实际选中的固定 `temp root`；若它不是短目录，说明候选被上面的夹具所有权探测拒绝了。

## 7. 不要做

- **不要**为了转绿移动或删除已发布的 tag；发新版本。
- **不要**给发布步骤加 `--clobber`。
- **不要**删除或削弱 skip 断言来让门禁变绿；补齐运行时或修套件。
- **不要**在没有说明和测试的情况下放宽 `ALLOWED_SKIPS` 或 `EXPECTED_NON_BLOCKING`。
- **不要**用调大 job 超时掩盖挂死、或用调大套件 deadline 掩盖慢测试。
- **不要**用重试通过确定性失败；deadline 失败也不重试。
- **不要**把修复直接 push 到 `main`；发布门禁检查的 `CI required` 就在那条路径上。

## 8. 已知问题登记

| 症状 | Issue | 状态 |
| --- | --- | --- |
| `linux-protocol` 的 "concurrent replaces of one file are atomic" 在 macOS 无关 run 中偶发失败 | #163 / #168 | 未关闭；真实原生并发窗口，需要 stress 复现 |
| Windows + Node 22.19 下三个 npm-pack 套件曾失败（`ETIMEDOUT`、`EPERM` rename） | #774 | 历史问题；22.19 腿已删除，`alpha2-node-floor` 现在跑在声明的 24.22.3 下限上 |
| `replay_from_a_persisted_id_reports_a_new_file` 打不满 FSEvents 投递上界 | #775 | 已缓解（30 s 上界）；根因未关 |
| fork PR run 红但 0 个 job | #150 / 本页 §2.1 | 不是缺陷；审批流程 |
| `Release` 曾是 `disabled_manually`、tag 被 force-move | #767 | 已修复；发布已不可变 |

## 9. 新增门禁时

在**同一个 PR** 里给本页加一节：它断言什么、人看到的原始日志行、本地复现命令、触发时怎么办。没有登记的门禁，第一次红一定会被从零开始 debug。
