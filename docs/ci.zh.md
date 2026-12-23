# CI

英文版本：[ci.md](ci.md)。

三个工作流、一个门禁——而且每个参与合并门禁的 job 都是真门禁。本页是地图：跑什么、什么真正阻塞合并、
怎样在本地复现，以及让门禁真正生效的仓库设置。目标是审阅者不必手工重跑就能信任一个绿灯的 PR，
并且红灯永远不是“看一眼就忽略”的东西。

## 运行内容

| 工作流 | 触发 | 阻塞合并？ | 用途 |
| --- | --- | --- | --- |
| `ci.yml` — **跨平台验证** | `push: main`、`pull_request`（无过滤）、`merge_group`、手动触发 | **是**（通过唯一的 `CI required` 检查） | 在 Linux x64、macOS arm64、macOS Intel 与 Windows x64 上跑功能门禁，另含声明的 Node 下限、文件大小门禁、工作流 lint、Rust lint 与工具试用。Windows 始终在专用 Hyper-V 沙箱内运行，绝不在 runner 宿主上运行 |
| `sync-master.yml` — **同步 master 与 main** | `push: main`、手动触发 | 否 | 快进镜像 `master`；只允许快进，因此分叉的 `master` 会大声失败 |
| `release.yml` — **发布** | `push: v*` 标签、手动触发 | 否（但会发布） | 构建声明的四个目标、过门禁并发布 GitHub Release。分支或 PR 不会触发它。Windows 原生构建与发布 gate 都在专用 Hyper-V 沙箱内运行。`release.yml` 已启用：v0.5.0 由它发布 |

`sync-master.yml` 不是门禁，也从不触碰 `main`。它存在只是为了让 `master` 镜像不会意外落后。

### `ci.yml` 中的 job——全部都是门禁

| Job | Runner | 阻塞？ | 证明什么 |
| --- | --- | --- | --- |
| `validate` | 矩阵：`ubuntu-24.04`（linux-x64）、`macos-latest`（darwin-arm64）、`macos-15-intel`（darwin-x64）、`[self-hosted, windows, dsh-ops-sandbox]`（win32-x64） | **是** | 每个交付平台执行 `scripts/verify-gate.mjs --target <leg>`：`cargo test --workspace --locked`、原生 worker 构建、不允许未经授权的 skip（POSIX 上 `DSH_OPS_REQUIRE_RUNTIME=1` 会把缺少运行时变成失败）、磁盘上每个套件文件都被收集，以及 staged 与 packed 产物通过 `native-runtime check`。`--target` 会让 gate 拒绝跑错平台的 runner。Linux 腿还会在套件运行前把 **musl static-pie worker 覆盖到宿主构建上**（`--worker-target x86_64-unknown-linux-musl`），所以套件测试的是用户实际拿到的二进制。Windows 腿先启动隔离 VM，在 VM 的 I: 卷内运行同一套 gate 和 UNC 目录回归，并使用新建的本地 SMB 共享。每条腿都上传 `native-<target>` |
| `tools-trial` | `ubuntu-24.04` | **是** | 启动真实宿主并逐个调用已发布工具；工具坏了就阻塞合并 |
| `alpha2-node-floor` | `ubuntu-24.04` | **是** | `package.json` 声明 Node `^24.22.3 \|\| >=26.13.1`；这条腿在声明的**下限**（24.22.3）上跑同一套 gate。过时的 22.19 腿已删除，因为它不再匹配 `engines.node` |
| `workflow-lint` | `ubuntu-24.04` | **是** | `scripts/check-workflows.mjs`：每个工作流都能解析、声明触发/job/权限、每个 job 有 `timeout-minutes`、不使用 `write-all` 与 `pull_request_target`，`ci.yml` 的聚合检查连到每个阻塞 job、所有 job 都被分类、发布路径守卫仍在、Windows 隔离边界完整。此 job 还运行 `test/workflow-sandbox.test.mjs`，即该 lint 的正反例 |
| `source-size` | `ubuntu-24.04` | **是** | `scripts/check-file-size.mjs`：每个受跟踪代码文件不超过 1000 行。文件集来自 `git ls-files`，新模块一加入就受检 |
| `rust-lint` | `ubuntu-24.04` | **是** | 对 Linux、Windows（`x86_64-pc-windows-msvc`）与 macOS（`aarch64-apple-darwin`）目标运行 `cargo fmt --all --check` 与 `cargo clippy --workspace --all-targets -- -D warnings`，工具链由 `native/rust-toolchain.toml` 固定。setup action 负责任务全部 target 的安装；没有任何工作流自己运行 `rustup target add`。`#![cfg(windows)]` 与 `cfg(target_os = "macos")` 背后的代码在 Linux 上编译为空，所以只在 Linux 跑 clippy 根本看不到它们；`clippy --target` 无需链接即可类型检查，因此不需要额外 runner |
| `ci-required` | `ubuntu-24.04` | —（这是要设为必需检查的那个） | 把各 job 折叠成一个状态：只要 `needs` 中任一条目不是 `success` 就失败（skipped 或 cancelled 也算失败）。判定直接读取 `toJSON(needs)`，因此 `needs` 里的 job 按构造被判 |

`ci.yml` 中**没有非阻塞 job**。从前的 `continue-on-error` 腿（Windows、Intel、tools-trial）现在都是
门禁：它们的红灯是真实缺陷——DACL 处理、Niubash 执行、包消费者——一个“只读不改”的红灯门禁就是合并
坏掉的 Windows 代码的门禁。每个工作流里的每个 job 都是门禁；不存在非阻塞的测量 job。

阻塞 job 集合只在 `scripts/check-workflows.mjs`（`EXPECTED_BLOCKING`）中声明一次。往 `ci.yml` 添加
job 却不分类会失败 `workflow-lint`；`needs` 与分类不一致、`validate` 矩阵丢掉四个交付目标之一，
或判定不再读取全部结果，也同样失败。job 无法悄悄退出门禁。

### 实测时长

下表是最后一次托管 runner 测量（截至 2026-11-07 的 30 天窗口）。对 Windows 腿它是历史数据：隔离 VM
增加了快照恢复、启动、源码 staging 与输出复制，且这些时长**尚未**重新实测。Linux/macOS 行仍是那两条腿
的参考。

| Job | p50 | p90 | p99 / max |
| --- | --- | --- | --- |
| `validate` (linux-x64) | 271 s | 389 s | 424 s |
| `validate` (darwin-arm64) | 249 s | 378 s | 581 s |
| `validate` (darwin-x64) | 494 s | 730 s | 1292 s |
| `validate` (win32-x64，隔离前托管测量) | 573 s | 1335 s | 1514 s |
| `tools-trial` | 42 s | 49 s | 209 s |
| `workflow-lint` | 11 s | 16 s | 193 s |
| `source-size` | 7 s | 12 s | 23 s |
| `ci-required` | 3 s | 4 s | 6 s |

超时按这些数字并留余量设置（POSIX 腿 20 分钟、Intel 30 分钟、隔离 Windows VM 45 分钟），因此挂死的 job
几分钟内就会失败，而不是旧的 35 分钟默认值。411 MB 的 Windows Bash 载荷在托管镜像上约 11 s 由 `npm ci`
安装完成；它不是 Windows 腿慢的原因——慢的是套件。

### Windows 隔离边界

Windows CI 从不在 runner 宿主上执行仓库代码。每个 Windows job 运行在带专用标签
`[self-hosted, windows, dsh-ops-sandbox]` 的 runner 上，第一个非 checkout 步骤一定是
`.github/actions/windows-sandbox/start`。宿主只做可信编排：`actions/checkout` 放源码、沙箱 action 管理
VM、`actions/upload-artifact` / `actions/download-artifact` 传递已声明的输出。构建、测试、gate、打包与
UNC 都在 VM 内通过 PowerShell Direct 执行。

| 阶段 | Action | 做什么 |
| --- | --- | --- |
| Start | `.github/actions/windows-sandbox/start` | 校验输入，获取独占 VM 锁并写入 owner 标记，要求受控 VM 为 `Off`，恢复 `clean-ci` 快照，启动 VM，等待 PowerShell Direct，创建 `I:\ci\<run>\{repo,home,tmp,dsh-home,npm-cache,cargo,unc}`，设置并回读 ACL，然后把 checkout **单向**复制到 `repo`。输出 `vm-instance`、`run-id`、`vm-root` 与 `output-root` |
| Exec | `.github/actions/windows-sandbox/exec` | 把声明的 `imports` 从宿主工作区复制到 VM 的 `repo/` checkout 下，用 `Invoke-Command -VMName ... -FilePath ...` 执行指定的受控脚本（脚本在 `repo/` 下写产物），再把声明的 `exports` 复制回宿主 staging 目录 `.sandbox-out/<run-id>`。映射路径以 VM run root 为基准，因此必须显式写 `repo/...`。输出 `SANDBOX-exec OK/FAIL` |
| Cleanup | `.github/actions/windows-sandbox/cleanup` | 以 `if: always()` 运行，停止受控 VM、恢复干净快照、只清除本次 run 的 owner 标记。输出 `SANDBOX-cleanup OK/FAIL`；清理失败会让 job 变红，但不会覆盖先前失败 |

Action 接口：

- 输入：`snapshot`（默认 `clean-ci`）、`run-id`、`disk-root`（默认 `I:\`）、`repo-source`
- 输出：`vm-instance`（另有 `run-id`、`vm-root`、`output-root`）
- 日志：`SANDBOX-start OK/FAIL`、`SANDBOX-exec OK/FAIL`、`SANDBOX-cleanup OK/FAIL`

宿主与来宾边界：

- **宿主：** 只做可信编排。宿主机上不运行仓库的构建、测试、安装或打包命令。checkout 只是输入，绝不在
  宿主上执行。
- **来宾：** 所有 CI 数据都在 `I:\ci\<run>\` 下；VM 系统盘不用于数据、缓存或测试根。Windows 环境变量
  （`USERPROFILE`、`TEMP`、`TMP`、`DSH_HOME`、`npm_config_cache`、`CARGO_HOME`）固定在 run root 内，
  并设置 `DSH_OPS_REQUIRE_RUNTIME=1`。宿主系统盘、管理共享与 `localhost` 管理共享在工作流和沙箱脚本中
  一律禁止。
- **输入：** checkout 从宿主单向复制到 VM；VM 不能写宿主路径。
- **输出：** 只有声明的 `exports` 会跨回宿主，进入新建的 `.sandbox-out/<run-id>` 目录；清理绝不对拼接的
  宿主路径做递归删除。
- **UNC 回归：** VM 为 `I:\ci\<run>\unc` 新建本地 SMB 共享，对共享运行被忽略的 `ops-search` UNC 测试，
  然后删除共享。不触碰任何管理共享。
- **独占：** 一台受控 VM、一个 owner 标记、一把具名生命周期锁。忙或残留的 VM 会让启动直接失败，而不是等待
  或共享。清理只在 owner 标记与 run/job 完全匹配时操作 VM；它绝不删除 VM、磁盘、快照或宿主路径。

自托管宿主的前置条件：

1. 一台带 Hyper-V 的 Windows runner，只注册 `self-hosted`、`windows`、`dsh-ops-sandbox` 标签（绝不与通用
   job 共享）。其工作目录必须在非系统卷上，因为沙箱拒绝位于宿主系统盘的路径。
2. 一台专用 VM，名为 `dsh-ops-ci-sandbox`，job 之间保持 `Off`，带名为 `clean-ci` 的快照和 `I:` 数据盘。
   快照内有 Node 24.22.3+、由 `native/rust-toolchain.toml` 固定的 Rust 通道（含 `rustfmt`/`clippy` 与交付
   目标）、Visual Studio Build Tools（`DSH_OPS_VCVARS64` 指向 `vcvars64.bat`）、PATH 中的 `git` 与 `gh`。
3. 没有其他工作流或人工操作使用该 VM。VM 的 notes 字段专用于 owner 标记；非空的无关 note 会让 action
   直接按失败关闭，直到操作员清除。

故障验收：

- 创建、加锁、快照恢复、ACL 写入或回读、启动、PowerShell 就绪、执行、清理任一失败，job 直接变红。没有
  `continue-on-error`，没有掩盖失败的重试，没有回退到托管 runner，也没有回退到宿主的步骤。
- start 或 exec 失败后 cleanup 总会运行。若 cleanup 自身失败，job 保持红色，且先前失败仍会被报告。
- 安全的静态检查：`node scripts/check-workflows.mjs` 与 `node test/run.mjs workflow-sandbox`（正反例）。
  它们只验证结构与反回退规则；**不是** VM 实测。
- 真实 VM 验收在自托管宿主上进行，日志必须出现 `SANDBOX-start OK`、`SANDBOX-exec OK`、
  `SANDBOX-cleanup OK` 三行。要演练失败路径，请使用一次性测试 VM 或故意错误的输入（例如不存在的快照、
  已被占用的 VM），并确认出现 `SANDBOX-start FAIL` 以及 `SANDBOX-cleanup OK/FAIL`；不要通过删除宿主文件
  或 VM 来测试。
- 本任务只做了静态验证：任务沙箱中没有自托管 Hyper-V runner 或 VM，因此没有声称或执行任何 VM 运行。

### 工具链与 cargo 缓存

每个 POSIX 工作流都通过 `.github/actions/setup` 安装 Node 与 Rust。它从
`native/rust-toolchain.toml` 读取 Rust 通道（这是工作流与 action 声明版本的唯一位置），并负责
`rust-components` 与 `rust-targets` 输入，因此没有工作流自己运行 `rustup target add`；`workflow-lint`
会拒绝手写的 `rustup toolchain install`、`rustup target add` 或 `cargo +<version>`。文档里的命令仍会
写出通道，因为这些命令在仓库根运行，rustup 在那里看不到 `rust-toolchain.toml`。

Windows 沙箱不在宿主上运行 setup action（它是仓库代码）。干净的 VM 快照已经带有固定的 Node/Rust
工具链，每个 Windows 步骤脚本在运行前校验版本；快照前置条件列在 [Windows 隔离边界](#windows-隔离边界)。

cargo 缓存只存**依赖**。每次 checkout 都会重置所有 mtime，因此无论缓存里有什么，增量状态与工作区 crate
产物都会重建；排除它们（并使用 `CARGO_INCREMENTAL=0` 与 line-table debuginfo）把测试构建的
`native/target` 从 1027 MiB 缩到 478 MiB，其中 287 MiB 是依赖，编译从 14 s 降到 9 s。这些数字来自
Linux arm64 容器，不是托管 runner；runner 自己的缓存大小在运行日志里。缓存规则：

- key 按 job、OS 与架构隔离，因为不同 job 构建不同 profile 与目标，共享 key 会让先未命中的 job 决定其他
  job 恢复什么。
- `rust-toolchain.toml` 与 action 自身进入 key 的固定部分；只有 `Cargo.lock` 哈希可以回退。新编译器或
  新 flags 因而从冷缓存开始，而不是恢复旧编译器树、再在上面堆新产物保存回去。依赖升级仍复用其他内容。
- 只有 push 保存。PR、merge group 或手动运行只恢复受保护分支保存的内容，不写入，因此功能分支不会挤掉
  下一次合并需要的条目。lockfile 变更后的 PR 只会重编变更依赖一次；随后进入 `main` 的 push 保存新条目。
- `release.yml` 传 `cache: 'false'`：发布的字节绝不来自恢复的产物，而且手动触发永远打不到只有 push 才会
  写的条目。
- 排除规则按 crate 名前缀匹配（`ops-*`、`dsh-ops-*`），所以 `native/Cargo.lock` 一旦加入前缀之外的本地
  crate，`workflow-lint` 就失败。

## 本地复现

CI 命令只在合规的隔离环境中运行。Linux/macOS 的配方在一次性容器或 VM 中运行；Windows 必须在专用 Hyper-V
VM 或其他一次性隔离 VM 中运行，绝不在共享宿主上运行。下面的 Windows 小节按 VM 的 `I:` 卷编写。任何本地
配方都不能替代上一节所述的 VM 验收。

```bash
npm ci --ignore-scripts --registry=https://registry.npmjs.org
cargo test --workspace --locked --manifest-path native/Cargo.toml
npm run build:ptc

# 门禁，与 CI 运行方式一致（POSIX：运行时套件被 skip 算失败，不是通过）
DSH_HOME=$(mktemp -d) node scripts/verify-gate.mjs --skip-install

# 结构门禁
node scripts/check-workflows.mjs
node scripts/check-file-size.mjs
node test/run.mjs workflow-sandbox

# 用仓库固定的工具链对每个交付 OS 家族做格式与 lint。
# 本地 POSIX checkout 可以手动补一次外部 target；CI 通过 setup 安装。
rustup target add x86_64-pc-windows-msvc aarch64-apple-darwin
cargo +1.97.1 fmt --all --check --manifest-path native/Cargo.toml
cargo +1.97.1 clippy --workspace --all-targets --locked --manifest-path native/Cargo.toml \
  --target x86_64-unknown-linux-gnu --target x86_64-pc-windows-msvc --target aarch64-apple-darwin -- -D warnings

# 工具试用（CI 中的门禁）
node scripts/tools-trial.mjs
```

### 隔离 VM 内的 Windows 本地门禁

请在**VM 内**、`I:\ci` 下的短任务根（约 40 字符以内）运行本配方，绝不在 runner 宿主上运行。两个 Windows
Niubash 套件会在套件 home 下创建以固定载荷摘要命名、带 `mkdtemp` 后缀的版本目录。Windows 目录路径上限
248 字符（实测：250 失败、213 通过），因此过长临时根会在任何断言之前以 `ENAMETOOLONG` 失败，即使载荷完好。
`niubash-consumer` 还会用 `npm install --offline` 安装打包产物，而 `npm ci` 缓存了 `semver@7.8.6` 的
tarball 却没有它的 packument，所以冷隔离缓存会以 `ENOTCACHED` 失败。

把 `USERPROFILE`、`DSH_HOME`、`CARGO_HOME` 与 npm 缓存都留在该根内，只缩短 `TEMP`/`TMP`。绝不要赋值
`HOME`/`$HOME`：harness 拒绝不是它创建的家目录，而且覆盖曾移动过用户数据。直接位于卷根之下的任务根继承
只给 `Authenticated Users` Modify 的 ACL，而 runner 用 `icacls /setowner` 认领每个夹具；请一次性给任务根
授予账户完全控制，否则 runner 会静默回退到另一个临时目录。

```powershell
# 只在一次性 VM 内运行。任务根位于 VM 的隔离 I: 卷。
$task = 'I:\ci\local\short'                     # 约 40 字符以内，位于 I:\ci 下
New-Item -ItemType Directory -Force "$task\tmp", "$task\logs", "$task\npm-cache", "$task\home", "$task\dsh-home", "$task\cargo" | Out-Null
icacls $task /grant "$($env:USERNAME):(OI)(CI)F" /T /C /Q

$env:TEMP = "$task\tmp"; $env:TMP = "$task\tmp"; $env:TMPDIR = "$task\tmp"
$env:USERPROFILE = "$task\home"                  # 账户文件留在任务根内
$env:DSH_HOME = "$task\dsh-home"
$env:npm_config_cache = "$task\npm-cache"        # 绝不使用仓库或账户缓存
$env:CARGO_HOME = "$task\cargo"
$env:DSH_OPS_REQUIRE_RUNTIME = '1'               # 与 POSIX 一样，skip 不算通过
$env:DSH_OPS_SUITE_TIMEOUT_MS = '300000'         # 门禁自身时限，保持不变

# 构建前先确认预装工具链与 native/rust-toolchain.toml 一致。
rustc --version
node --version

# npm ci 缓存的 tarball 不含离线消费者需要的 packument。
npm cache add semver@7.8.6 --registry=https://registry.npmjs.org

npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run build
npm run stage:niubash                           # 下载一次固定的 33 MB 归档
$env:DSH_OPS_NIUBASH_ARCHIVE = "$(Get-Location)\dist\downloads\niubash-v1.5.0-win-x64.tar.gz"
$env:DSH_OPS_TEST_NIUBASH = "$(Get-Location)\runtime\win32-x64\niubash\niu.exe"

# 三个环境敏感套件，逐个运行：niubash-consumer 的 npm pack 会重建共享 lib/，
# 因此不能与导入 lib/ 的套件重叠。
node test/run.mjs niubash-preparation.test.mjs     # 18/18
node test/run.mjs niubash-workspace-mode.test.mjs  # 1/1
node test/run.mjs niubash-consumer.test.mjs        # 1/1，含 security-host 11/11
```

该配方实测为 18/18（5.67 s）、1/1（0.34 s）和 1/1 含 `niubash-security-host` 11/11（41.22 s），退出码均为
0，未修改源码、断言或时限；命令、退出码与日志见[配方记录](TASK-0142-门禁环境配方修复记录.md)。如果仍打印
`ENAMETOOLONG` 或 `ENOTCACHED`，说明临时根或缓存不对——它们是环境失败，不是源码回归，因此不要延长超时或
放宽 skip 列表。runner 会在第二行打印它实际选择的 `temp root`；路径不是短根说明候选被上面的夹具归属探测
拒绝。

`native/rust-toolchain.toml` 是 Rust 版本的唯一来源：它列出 1.97.1 以及 `rustfmt` 与 `clippy`。POSIX
工作流只通过 `.github/actions/setup` 安装该通道和额外 target；Windows VM 快照必须匹配该通道和 target 集合
（`workflow-lint` 断言工作流/setup 的分工，Windows 步骤脚本会校验快照）。

`DSH_OPS_SUITE_TIMEOUT_MS` 在 CI 中设置（所有平台 300 s）。超时就是失败，永不重试。套件在有界 worker 池
中运行（默认按宿主可用并行度）；串行诊断可设 `DSH_OPS_TEST_JOBS=1`，或设为正整数显式限制并发。每个套件
保留自己的进程、临时家目录与时限。runner 在仓库外选择一个固定的、每 checkout 独立的临时根——从环境
TEMP 再到账户自己的临时目录，绝不在 checkout 内——并给每个套件在该根下分配一对兄弟目录：一个作
`DSH_HOME`，一个作 TEMP/TMP。位于 checkout 内的夹具根会向上解析到 checkout 自己的 `node_modules` 并继承
拒绝 harness 所有权认领的 ACL，因此同一个套件会因调用者 TEMP 不同而给出不同答案。输出按已完成套件块打印
耗时，随后列出最慢的十个套件。三个套件在池后独占运行：`niubash-consumer` 因为 prepack 会重建共享 `lib/`；
`permissions` 因为其真实 PowerShell ACL 工作、宿主启动与 PTC 启动单独能塞进 120 秒时限，但与十几个 CPU
密集套件并行就会超时；`niubash-faces-consistency` 因为每个声明 face 一次 `winuxcmd` 启动单独能过，但在
16 worker 运行中超过了未变的时限。runner 还会在该套件时限开始前预热 `permissions` 的 legacy MSYS 夹具：
一次冷 staging 在负载宿主要花 12–34 s，而套件自身命令预算只有 10 秒，那属于夹具准备工作而非被测行为。
套件仍然调用生产 `confinedBash`，仍然断言准备出的运行时位于其 `DSH_HOME` 下。时限本身未改。其他 Niubash
套件把冻结源码复制进自己的临时 home；执行 staged Niubash 树的套件（`niubash-faces-consistency`、
`niubash-security-host`）会在自己的 home 下拿到私有副本，因此共享 staged 树绝不会被并发执行或写入。

## 必需检查与规则集

`main`、`0.3.2` 与 `release/0.4.0` 由 `.github/required-ci-ruleset.json` 中的规则集模板保护：要求 pull
request、把 `CI required` 设为必需状态检查、严格模式（必须与 base 同步）、无绕过 actor、禁止强推——并启用
合并队列，它与规则集在同一次写入中生效。

应用它是一次**管理员操作**；仓库不能自己授予：

```bash
# 干跑：打印期望与线上的指纹，不写任何内容。
node scripts/apply-ruleset.mjs

# 一次性应用，需要在持有管理员 token 的机器上运行。合并队列在同一次写入中启用。
GH_ADMIN_TOKEN=… node scripts/apply-ruleset.mjs --apply
```

`scripts/check-workflows.mjs` 离线保持模板诚实；`scripts/apply-ruleset.mjs` 是唯一与线上 API 通信的
东西，CI 从不运行它。

要求 **`CI required`**，而不是各平台名字：矩阵会展开成每个 runner 一个检查，手工要求那些名字就意味着永远
维护同步，并在 runner 标签变化的那天丢掉门禁。

## Fork PR

两个 GitHub 机制决定一个 pull request 到底会不会运行任何东西：

- 对于 `pull_request` 事件，GitHub 从**pull request 自身**读取工作流文件，而不是从 `main` 读取。因此
  head 早于线上 `ci.yml` 的分支根本不会启动运行，只有分支带上 `pull_request` 触发后，上面的检查才会
  出现。
- 来自 fork 的 pull request 的首次运行会等待维护者批准（`action_required`）；该分支之后的每次 push 都
  无需再次批准。运行从未启动的 fork PR 会显示红 X 且没有 job——那是批准门禁，不是代码失败。批准是对
  运行写入，不是对分支：

  ```bash
  gh api -X POST repos/T-Auto/dsh-ops/actions/runs/<run-id>/approve
  ```

head 是本仓库分支的 pull request 会立即运行，两者都不需要。

## 如何添加 job

1. 把它加到 `ci.yml`。POSIX 工具链用 `uses: ./.github/actions/setup` 安装。Windows job 必须使用
   `[self-hosted, windows, dsh-ops-sandbox]` 标签，以 `.github/actions/windows-sandbox/start` 开始，所有
   构建/测试/打包命令都通过 `.github/actions/windows-sandbox/exec`（或在 VM 内执行
   `Invoke-Command -VMName ... -FilePath ...` 的 run 步骤）运行，并以 `if: always()` 的 cleanup 步骤结束。
   不要在 Windows 宿主上运行仓库 setup action 或任何构建命令。
2. 把它的 id 加入 `scripts/check-workflows.mjs` 的 `EXPECTED_BLOCKING` 和 `ci-required` 的 `needs`。判定
   直接读取 `needs`，因此没有第二份列表要改。
3. 本地运行 `node scripts/check-workflows.mjs` 与 `node test/run.mjs workflow-sandbox`——工作流、action
   接口与夹具不一致时两者都会失败。

确实不能门禁合并的 job 不属于 `ci.yml`。当前每个工作流都是门禁；没有非阻塞测量工作流。

## 变红时

每个门禁都有带含义的日志行与可在本地复现的命令。字典是
[ci-troubleshooting.md](ci-troubleshooting.md)（中文：[ci-troubleshooting.zh.md](ci-troubleshooting.zh.md)）：
先读那里，再改超时、放宽 skip 列表或重跑确定性失败。

## 已知限制，明确写出而不是隐藏

- **不使用 `actionlint`。** 它无法在无需网络安装的情况下装到这些 runner 上，因此
  `scripts/check-workflows.mjs` 覆盖它能做的结构部分（触发、权限、job 形状、聚合检查接线、发布守卫，以及
  Windows 隔离/回退规则），并由 `test/workflow-sandbox.test.mjs` 提供正反例。表达式级类型检查不在覆盖
  范围内。
- **Windows VM 路径在此只做静态验证，未在此执行。** 本任务没有自托管 Hyper-V runner 或 VM；首次真实
  运行必须确认三行 `SANDBOX-* OK`，并在一次性 VM 上演练故障边界。在宿主上创建或清理 VM 的运维任务位于
  仓库之外，也必须遵守同样的失败关闭规则。
- **仍有一个原生并发窗口未关闭。** `linux-protocol` 的“并发替换同一文件是原子的”在无关运行中于
  `macos-latest` 失败过（#163）。它是原生发布路径中的真实窗口（#168），不是测试缺陷；压力复现是修复的
  前提，在那之前只跟踪，不用重试掩盖。
