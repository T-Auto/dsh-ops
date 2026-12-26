# CI

英文版本：[ci.md](ci.md)。

三个工作流、一个门禁——而且每个参与合并门禁的 job 都是真门禁。本页是地图：跑什么、什么真正阻塞合并、
怎样在本地复现，以及让门禁真正生效的仓库设置。目标是审阅者不必手工重跑就能信任一个绿灯的 PR，
并且红灯永远不是“看一眼就忽略”的东西。

## 运行内容

| 工作流 | 触发 | 阻塞合并？ | 用途 |
| --- | --- | --- | --- |
| `ci.yml` — **跨平台验证** | `push: main`、`pull_request`（无过滤）、`merge_group`、手动触发 | **是**（通过唯一的 `CI required` 检查） | 在 Linux x64、macOS arm64、macOS Intel 与 Windows x64 上跑功能门禁，另含声明的 Node 下限、文件大小门禁、工作流 lint、Rust lint 与工具试用。Windows 运行在 GitHub 官方托管的 `windows-2025` 镜像上 |
| `sync-master.yml` — **同步 master 与 main** | `push: main`、手动触发 | 否 | 快进镜像 `master`；只允许快进，因此分叉的 `master` 会大声失败 |
| `release.yml` — **发布** | `push: v*` 标签、手动触发 | 否（但会发布） | 构建声明的四个目标、过门禁并发布 GitHub Release。分支或 PR 不会触发它。Windows 原生构建与 Windows 发布 gate 运行在 GitHub 官方托管的 `windows-2025` 镜像上。`release.yml` 已启用：v0.5.0 由它发布 |

`sync-master.yml` 不是门禁，也从不触碰 `main`。它存在只是为了让 `master` 镜像不会意外落后。

### `ci.yml` 中的 job——全部都是门禁

| Job | Runner | 阻塞？ | 证明什么 |
| --- | --- | --- | --- |
| `validate` | 矩阵：`ubuntu-24.04`（linux-x64）、`macos-latest`（darwin-arm64）、`macos-15-intel`（darwin-x64）、`windows-2025`（win32-x64） | **是** | 每个交付平台执行 `scripts/verify-gate.mjs --target <leg>`：`cargo test --workspace --locked`、原生 worker 构建、不允许未经授权的 skip（POSIX 上 `DSH_OPS_REQUIRE_RUNTIME=1` 会把缺少运行时变成失败）、磁盘上每个套件文件都被收集，以及 staged 与 packed 产物通过 `native-runtime check`。`--target` 会让 gate 拒绝跑错平台的 runner。Linux 腿还会在套件运行前把 **musl static-pie worker 覆盖到宿主构建上**（`--worker-target x86_64-unknown-linux-musl`），所以套件测试的是用户实际拿到的二进制。Windows 腿先跑 preflight（磁盘、ACL、固定工具链），随后在 gate 之后对 `RUNNER_TEMP` 下唯一命名的本地 SMB 共享运行 UNC 目录回归。每条腿都上传 `native-<target>` |
| `tools-trial` | `ubuntu-24.04` | **是** | 启动真实宿主并逐个调用已发布工具；工具坏了就阻塞合并 |
| `alpha2-node-floor` | `ubuntu-24.04` | **是** | `package.json` 声明 Node `^24.22.3 \|\| >=26.13.1`；这条腿在声明的**下限**（24.22.3）上跑同一套 gate。过时的 22.19 腿已删除，因为它不再匹配 `engines.node` |
| `workflow-lint` | `ubuntu-24.04` | **是** | `scripts/check-workflows.mjs`：每个工作流都能解析、声明触发/job/权限、每个 job 有 `timeout-minutes`、不使用 `write-all` 与 `pull_request_target`，`ci.yml` 的聚合检查连到每个阻塞 job、所有 job 都被分类、发布路径守卫仍在，托管 Windows 规则完整（只用 `windows-2025`；活动工作流中不得出现自托管 runner、Hyper-V、VM 内命令或历史沙箱 action）。此 job 还运行 `test/workflow-sandbox.test.mjs`，即该 lint 的正反例 |
| `source-size` | `ubuntu-24.04` | **是** | `scripts/check-file-size.mjs`：每个受跟踪代码文件不超过 1000 行。文件集来自 `git ls-files`，新模块一加入就受检 |
| `rust-lint` | `ubuntu-24.04` | **是** | 对 Linux、Windows（`x86_64-pc-windows-msvc`）与 macOS（`aarch64-apple-darwin`）目标运行 `cargo fmt --all --check` 与 `cargo clippy --workspace --all-targets -- -D warnings`，工具链由 `native/rust-toolchain.toml` 固定。setup action 负责全部 target 的安装；没有任何工作流自己运行 `rustup target add`。`#![cfg(windows)]` 与 `cfg(target_os = "macos")` 背后的代码在 Linux 上编译为空，所以只在 Linux 跑 clippy 根本看不到它们；`clippy --target` 无需链接即可类型检查，因此不需要额外 runner |
| `ci-required` | `ubuntu-24.04` | —（这是要设为必需检查的那个） | 把各 job 折叠成一个状态：只要 `needs` 中任一条目不是 `success` 就失败（skipped 或 cancelled 也算失败）。判定直接读取 `toJSON(needs)`，因此 `needs` 里的 job 按构造被判 |

`ci.yml` 中**没有非阻塞 job**。从前的 `continue-on-error` 腿（Windows、Intel、tools-trial）现在都是
门禁：它们的红灯是真实缺陷——DACL 处理、Niubash 执行、包消费者——一个“只读不改”的红灯门禁就是合并
坏掉的 Windows 代码的门禁。每个工作流里的每个 job 都是门禁；不存在非阻塞的测量 job。

阻塞 job 集合只在 `scripts/check-workflows.mjs`（`EXPECTED_BLOCKING`）中声明一次。往 `ci.yml` 添加
job 却不分类会失败 `workflow-lint`；`needs` 与分类不一致、`validate` 矩阵丢掉四个交付目标之一，
或判定不再读取全部结果，也同样失败。job 无法悄悄退出门禁。

### 实测时长

下表是最后一次托管 runner 测量（截至 2026-11-07 的 30 天窗口）。Windows 已回到 GitHub 托管镜像
（`windows-2025`），因此“隔离前”的 Windows 行重新成为参考；`windows-2025` 镜像本身**尚未**重新实测。
Linux/macOS 行仍是那两条腿的参考。

| Job | p50 | p90 | p99 / max |
| --- | --- | --- | --- |
| `validate` (linux-x64) | 271 s | 389 s | 424 s |
| `validate` (darwin-arm64) | 249 s | 378 s | 581 s |
| `validate` (darwin-x64) | 494 s | 730 s | 1292 s |
| `validate` (win32-x64，托管测量) | 573 s | 1335 s | 1514 s |
| `tools-trial` | 42 s | 49 s | 209 s |
| `workflow-lint` | 11 s | 16 s | 193 s |
| `source-size` | 7 s | 12 s | 23 s |
| `ci-required` | 3 s | 4 s | 6 s |

超时按这些数字并留余量设置（POSIX 腿 20 分钟、Intel 30 分钟、Windows 腿 45 分钟），因此挂死的 job
几分钟内就会失败，而不是旧的 35 分钟默认值。411 MB 的 Windows Bash 载荷在托管镜像上约 11 s 由 `npm ci`
安装完成；它不是 Windows 腿慢的原因——慢的是套件。

### Windows 运行在 GitHub 官方托管 runner 上

Windows CI 与 Windows 发布 job 执行在 GitHub 官方托管的 `windows-2025` 镜像上。每个 job 拿到一台全新、
一次性的机器，因此没有 runner 宿主、VM、快照或共享状态跨越一次运行。不存在自托管 runner 标签、Hyper-V、
VM 内命令或回退标签：`scripts/check-workflows.mjs` 拒绝活动工作流中的 `self-hosted`、`dsh-ops-sandbox`、
`windows-latest`、`windows-2022`、`windows-2019`、`windows-2016`、`Invoke-Command`、`VMName`、`Hyper-V`
以及对历史沙箱 action 的任何引用，并要求每个 Windows job 与矩阵腿恰好使用 `windows-2025`。

托管镜像必须满足旧隔离 VM 曾预置的同等能力。两个签入脚本负责核验：preflight 在每个 Windows job 上运行，
UNC 回归在 `ci.yml` 的 Windows 腿上运行。任一失败即红——没有 skip、没有只记警告的路径、没有
`continue-on-error`：

| 要求 | 检查者 | 核验内容 |
| --- | --- | --- |
| 磁盘容量 | `.github/actions/windows-hosted/scripts/preflight.ps1` | 持有 `RUNNER_TEMP` 的卷至少 **10 GB** 可用（托管镜像文档约 14 GB 可用；该腿要安装 411 MB Bash 载荷与冻结 Niubash 载荷、构建 worker 并解包 tarball）。实测值打印为 `WINDOWS-PREFLIGHT disk OK` |
| ACL | preflight | 新建任务根 `RUNNER_TEMP\dsh-ops-<run_id>-<run_attempt>-<job>`，用 `icacls /grant` 给 runner 账户完全控制、回读确认账户名出现，并用一次真实写入探测。已存在的任务根被拒绝，绝不复用 |
| 工具链 | preflight | `node`、`npm`、`cargo`、`rustc`、`git` 在 `PATH` 上；`rustc --version` 包含 `native/rust-toolchain.toml` 固定的通道；Node 不低于声明的下限 **24.22.3**。工具链由 `.github/actions/setup` 在 preflight 之前安装，Windows 与其它平台一样 |
| UNC 能力 | `.github/actions/windows-hosted/scripts/unc-regression.ps1` | 见下面的 UNC 规则 |

UNC 回归规则（这是能力核验，不是 skip）：

- 共享限本次运行自己的目录。目录为 `RUNNER_TEMP\dsh-ops-unc-<run_id>-<run_attempt>-<job>`；共享名为
  `dshops-ci-<run_id>-<run_attempt>-<job>`，按运行、尝试与 job 唯一。
- 已存在的共享或目录会被拒绝（`throw`），绝不复用或删除。
- 脚本显式授予目录完全控制 ACL，用 `New-SmbShare` 创建 SMB 共享，把 `DSH_OPS_UNC_TEST_ROOT` 指向
  `\\localhost\<share>`，并运行
  `cargo test --locked --manifest-path native/Cargo.toml -p ops-search unc_directory -- --ignored`。
- 测试必须退出 0 **且**打印 `test result: ok. <N> passed` 且 N ≥ 1。被过滤掉或跳过的运行算失败，不算通过。
- 清理只删除本脚本创建的共享（在 `if ($shareCreated)` 内）和本脚本创建的目录。清理失败会让 job 变红，
  且绝不掩盖原始失败。不触碰本次运行自有资源之外的任何东西。

故障验收：

- preflight（磁盘、ACL、工具链）或 UNC 创建/测试/清理失败都会让 job 变红。没有 `continue-on-error`、
  没有掩盖失败的重试、没有 `if: false`、没有可跳过的 Windows 步骤，也没有回退 runner。
- 每个 Windows 步骤只由 `runner.os == 'Windows'` 或 `matrix.target == 'win32-x64'` 控制；Windows job 本身
  无额外条件。`CI required` 判定对任何非 `success` 结果失败，因此缺失、跳过、取消或失败的 Windows 腿
  永远不是绿色。
- VM 内的历史沙箱保留在磁盘上的 `.github/actions/windows-sandbox/`，作为**不调用的历史实现**。没有任何
  活动工作流引用它。在云端确认托管镜像能力与故障路径之前不物理删除；lint 仍钉住其破坏性命令防护
  （无 `Remove-Item`、不删除 VM/磁盘/快照、不触碰宿主 `C:` 路径），使将来重启不会从更不安全的状态开始。

#### 迁移映射（TASK-0021 VM 内路径 → 托管 `windows-2025`）

这是逐步骤映射，不是整体回滚：门禁、载荷、打包与产物传递全部保留；改变的只是执行位置与能力核验。

| 区域 | 迁移前（自托管 Hyper-V） | 迁移后（GitHub 托管） |
| --- | --- | --- |
| `ci.yml` Windows 矩阵腿 | `runner: [self-hosted, windows, dsh-ops-sandbox]` | `runner: windows-2025` |
| `ci.yml` 构建前的 Windows 步骤 | `windows-sandbox/start` → `exec`（`ci-validate.ps1`）→ `cleanup` | `actions/setup` → `preflight.ps1` → `npm ci` → gate → `unc-regression.ps1`；无沙箱 start/exec/cleanup |
| `ci.yml` 工具链安装 | setup action 在 Windows 上被跳过；Node/Rust 由 VM 快照携带 | setup action 也在 Windows 上运行；`preflight.ps1` 核验 Node ≥ 24.22.3 与固定 Rust 通道 |
| `ci.yml` gate | 在 `ci-validate.ps1` 内经 `Invoke-Command -VMName` 运行 `verify-gate.mjs --skip-install --target win32-x64` | 同一命令作为托管 runner 上的普通 `shell: bash` 步骤运行 |
| `ci.yml` UNC 回归 | VM 内 `I:\ci\<run>\unc` + `New-SmbShare dshops-ci` | 经 `unc-regression.ps1` 在 `RUNNER_TEMP` 下使用本次运行独有的目录/共享名；零测试运行判失败 |
| `ci.yml` 产物上传 | `${{ steps.sandbox.outputs.output-root }}/runtime/win32-x64/` | `runtime/win32-x64/` |
| `ci.yml` 并发 | `group: sandbox-${{ github.ref }}`，从不取消 | `group: cross-platform-${{ github.ref }}`，只取消被取代的 pull-request 运行 |
| `release.yml` 原生腿 | `[self-hosted, windows, dsh-ops-sandbox]` + 沙箱 start/exec/cleanup（`release-native.ps1`） | `windows-2025`；托管步骤：setup（`cache: false`）→ preflight → `npm ci` → 构建插件 → cargo 构建 → stage runtime → legacy Bash 夹具 + IPC → stage Niubash → 上传 `runtime/win32-x64/` |
| `release.yml` gate | `[self-hosted, windows, dsh-ops-sandbox]` + 沙箱 start/exec/cleanup（`release-gate.ps1`） | `windows-2025`；托管步骤：setup（`cache: false`）→ preflight → 标签移动防护 → `CI required` 检查 → npm ci → 标签/版本检查 → 下载四个产物 → 宿主 worker 构建 → 插件构建 + legacy Bash 夹具 → `verify-gate.mjs --skip-install` + `bin/check-release.mjs` → 组装/检查 `dist-release` → 上传 `release-dist` |
| `release.yml` 权限 | 顶层 `contents: read`；gate `contents: read` + `checks: read`；publish `contents: write` | 不变；lint 钉住只读默认、仅标签可发布与仅追加上传 |
| 工作流 lint | 绑定 VM 的断言 + 沙箱接口检查 | 托管 Windows 断言（runner、setup、preflight、UNC、无虚拟化）、固定的 preflight/UNC 规则、历史沙箱防护、发布权限检查 |
| 文档 | “Windows 隔离边界”（Hyper-V VM） | 本节 |

#### 验证清单

本地可做的静态检查（不联网、不上云；审阅 agent 不执行项目测试）：

- [ ] `node scripts/check-workflows.mjs` —— 退出 0，计数包含托管 Windows 规则。
- [ ] `node test/run.mjs workflow-sandbox`（或 `DSH_HOME=$(mktemp -d) node test/workflow-sandbox.test.mjs`）
      —— 正反例全部通过；每个反例都按具名规则被拒绝。
- [ ] `git diff --check` —— 无空白错误。
- [ ] 没有活动工作流匹配 `self-hosted`、`dsh-ops-sandbox`、`windows-latest`、`windows-2022`、
      `windows-2019`、`windows-2016`、`Hyper-V`、`Invoke-Command`、`windows-sandbox` 或宿主 `C:` 路径。

必须由首次真实运行确认的云端检查（见下表；**尚未运行**）：

- [ ] PR、merge-group 运行与 push 到 `main` 上的 `CI required`：`validate (win32-x64)` 在 `windows-2025`
      上成功，没有 job 被跳过或取消，且四个腿与其它阻塞 job 全部为 `success` 时 `CI required` 才绿。
- [ ] Windows 日志出现 `WINDOWS-PREFLIGHT disk OK`、`WINDOWS-PREFLIGHT acl OK`、
      `WINDOWS-PREFLIGHT toolchain OK`、`WINDOWS-PREFLIGHT OK`、`UNC-REGRESSION share OK`、
      `UNC-REGRESSION test OK`、`UNC-REGRESSION share removed`、`UNC-REGRESSION OK`。
- [ ] 在分支上手动触发 `release.yml`，`native` 与 `gate` 在 `windows-2025` 上完成并在 `publish` 前停止；
      标签发布只上传缺失的资产。
- [ ] 托管镜像上的故障路径：故意缩短磁盘/ACL 或预先存在同名共享会让该腿变红，而不是变绿。

#### 待云端验证项

本任务以**静态、仅本地**方式完成：没有上传或触发任何工作流，没有启动 CI 运行，也没有发布任何 Release。
以下各项明确**尚未验证**，必须由首次真实的 `windows-2025` 运行确认：

1. 当前 `windows-2025` 镜像的可用磁盘达到 10 GB 阈值，并足以容纳 Bash 载荷、Niubash 载荷、worker 构建与
   tarball 解包。
2. `actions/setup-node@v7` 与 setup action 的 `rustup` 安装在 `windows-2025` 上可用，且安装的 Node/Rust
   版本满足 `preflight.ps1`。
3. 在托管镜像上，runner 账户能在 `RUNNER_TEMP` 下创建唯一命名的本地 SMB 共享、通过 `\\localhost\<share>`
   访问并删除它；`ops-search` UNC 测试至少通过一个测试。
4. legacy Bash 夹具、`npm run build:bash-ipc` 与 `npm run stage:niubash` 在托管工作区成功；
   `DSH_OPS_TEST_BASH` / `DSH_OPS_TEST_NIUBASH` 被传给 gate。
5. Windows 发布 gate（`verify-gate.mjs --skip-install`、`bin/check-release.mjs`、
   `build-platform-packages.mjs`）以及产物下载/上传在 `windows-2025` 上可用。
6. 实际耗时落在 20/30/45 分钟超时内（Windows 行是隔离前的托管测量，不是 `windows-2025` 测量）。

### 工具链与 cargo 缓存

每个工作流——Windows 与 POSIX 一样——都通过 `.github/actions/setup` 安装 Node 与 Rust。它从
`native/rust-toolchain.toml` 读取 Rust 通道（这是工作流与 action 声明版本的唯一位置），并负责
`rust-components` 与 `rust-targets` 输入，因此没有工作流自己运行 `rustup target add`；`workflow-lint`
会拒绝手写的 `rustup toolchain install`、`rustup target add` 或 `cargo +<version>`。文档里的命令仍会
写出通道，因为这些命令在仓库根运行，rustup 在那里看不到 `rust-toolchain.toml`。

Windows preflight 在 setup action 之后运行，按同样的固定值核验已安装的工具链（Node ≥ 24.22.3、
`native/rust-toolchain.toml` 中的 Rust 通道）。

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

CI 命令只在合规的隔离环境中运行。Linux/macOS 的配方在一次性容器或 VM 中运行；Windows 使用一次性 VM
或 GitHub 官方托管的 `windows-2025` runner，绝不在共享机器上运行。下面的 Windows 小节按 `RUNNER_TEMP`
下的短任务根编写。任何本地配方都不能替代上一节所述的云端验收。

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

### Windows 本地门禁

请在一次性 Windows 环境或托管 `windows-2025` runner 上、`RUNNER_TEMP` 下的短任务根运行本配方。两个
Windows Niubash 套件会在套件 home 下创建以固定载荷摘要命名、带 `mkdtemp` 后缀的版本目录。Windows 目录
路径上限 248 字符（实测：250 失败、213 通过），因此过长临时根会在任何断言之前以 `ENAMETOOLONG` 失败，
即使载荷完好。`niubash-consumer` 还会用 `npm install --offline` 安装打包产物，而 `npm ci` 缓存了
`semver@7.8.6` 的 tarball 却没有它的 packument，所以冷隔离缓存会以 `ENOTCACHED` 失败。

把 `USERPROFILE`、`DSH_HOME`、`CARGO_HOME` 与 npm 缓存都留在该根内，只缩短 `TEMP`/`TMP`。绝不要赋值
`HOME`/`$HOME`：harness 拒绝不是它创建的家目录，而且覆盖曾移动过用户数据。直接位于卷根之下的任务根继承
只给 `Authenticated Users` Modify 的 ACL，而 runner 用 `icacls /setowner` 认领每个夹具；请一次性给任务根
授予账户完全控制，否则 runner 会静默回退到另一个临时目录。CI preflight 会在它自己的每次运行任务根上
执行同样的授予。

```powershell
# 只在一次性 Windows 环境或托管 windows-2025 runner 内运行。
$task = Join-Path $env:RUNNER_TEMP 'dsh-ops-ci-local'   # 短路径；远低于 248 字符
New-Item -ItemType Directory -Force "$task\tmp", "$task\logs", "$task\npm-cache", "$task\home", "$task\dsh-home", "$task\cargo" | Out-Null
icacls $task /grant "$($env:USERDOMAIN)\$($env:USERNAME):(OI)(CI)F" /T /C /Q

$env:TEMP = "$task\tmp"; $env:TMP = "$task\tmp"; $env:TMPDIR = "$task\tmp"
$env:USERPROFILE = "$task\home"                  # 账户文件留在任务根内
$env:DSH_HOME = "$task\dsh-home"
$env:npm_config_cache = "$task\npm-cache"        # 绝不使用仓库或账户缓存
$env:CARGO_HOME = "$task\cargo"
$env:DSH_OPS_REQUIRE_RUNTIME = '1'               # 与 POSIX 一样，skip 不算通过
$env:DSH_OPS_SUITE_TIMEOUT_MS = '300000'         # 门禁自身时限，保持不变

# 构建前确认工具链与 native/rust-toolchain.toml 一致。CI 腿运行的
# .github/actions/windows-hosted/scripts/preflight.ps1 还会核验磁盘与 ACL。
rustc --version
node --version

# npm ci 缓存的 tarball 不含离线消费者需要的 packument。
npm cache add semver@7.8.6 --registry=https://registry.npmjs.org

npm ci --ignore-scripts --registry=https://registry.npmjs.org
npm run build
npm run stage:niubash                           # 下载一次固定的 35.6 MB 归档
$env:DSH_OPS_NIUBASH_ARCHIVE = "$(Get-Location)\dist\downloads\niubash-v1.5.8-win-x64.tar.gz"
$env:DSH_OPS_TEST_NIUBASH = "$(Get-Location)\runtime\win32-x64\niubash\niu.exe"

# 三个环境敏感套件，逐个运行：niubash-consumer 的 npm pack 会重建共享 lib/，
# 因此不能与导入 lib/ 的套件重叠。
node test/run.mjs niubash-preparation.test.mjs     # 18/18
node test/run.mjs niubash-workspace-mode.test.mjs  # 1/1
node test/run.mjs niubash-consumer.test.mjs        # 1/1，含 security-host 11/11
```

CI 的 Windows 腿还会运行 `node scripts/verify-gate.mjs --skip-install --target win32-x64` 与
`.github/actions/windows-hosted/scripts/unc-regression.ps1`；要精确复现托管门禁，请用它们代替上面的两条
`npm`/套件命令。该配方实测为 18/18（5.67 s）、1/1（0.34 s）和 1/1 含 `niubash-security-host` 11/11
（41.22 s），退出码均为 0，未修改源码、断言或时限；命令、退出码与日志见
[配方记录](TASK-0142-门禁环境配方修复记录.md)。如果仍打印 `ENAMETOOLONG` 或 `ENOTCACHED`，说明临时根或
缓存不对——它们是环境失败，不是源码回归，因此不要延长超时或放宽 skip 列表。runner 会在第二行打印它
实际选择的 `temp root`；路径不是短根说明候选被上面的夹具归属探测拒绝。

`native/rust-toolchain.toml` 是 Rust 版本的唯一来源：它列出 1.97.1 以及 `rustfmt` 与 `clippy`。工作流
只通过 `.github/actions/setup` 安装该通道和额外 target；Windows preflight 按同一文件核验已安装工具链
（`workflow-lint` 断言工作流/setup 的分工）。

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

1. 把它加到 `ci.yml`，在每个平台都用 `uses: ./.github/actions/setup` 安装工具链。Windows job 必须使用
   `runs-on: windows-2025`，先运行 setup action，再运行
   `.github/actions/windows-hosted/scripts/preflight.ps1`，直接在托管 runner 上执行构建/测试命令（绝不
   经自托管标签、Hyper-V、VM 内命令或历史沙箱 action），需要 UNC 能力时使用
   `.github/actions/windows-hosted/scripts/unc-regression.ps1`。不要跳过任何要求，也不要加
   `continue-on-error`。
2. 把它的 id 加入 `scripts/check-workflows.mjs` 的 `EXPECTED_BLOCKING` 和 `ci-required` 的 `needs`。判定
   直接读取 `needs`，因此没有第二份列表要改。
3. 本地运行 `node scripts/check-workflows.mjs` 与 `node test/run.mjs workflow-sandbox`——工作流、脚本规则
   与夹具不一致时两者都会失败。

确实不能门禁合并的 job 不属于 `ci.yml`。当前每个工作流都是门禁；没有非阻塞测量工作流。

## 变红时

每个门禁都有带含义的日志行与可在本地复现的命令。字典是
[ci-troubleshooting.md](ci-troubleshooting.md)（中文：[ci-troubleshooting.zh.md](ci-troubleshooting.zh.md)）：
先读那里，再改超时、放宽 skip 列表或重跑确定性失败。

## 已知限制，明确写出而不是隐藏

- **不使用 `actionlint`。** 它无法在无需网络安装的情况下装到这些 runner 上，因此
  `scripts/check-workflows.mjs` 覆盖它能做的结构部分（触发、权限、job 形状、聚合检查接线、发布守卫，以及
  托管 Windows/runner 规则），并由 `test/workflow-sandbox.test.mjs` 提供正反例。表达式级类型检查不在覆盖
  范围内。
- **托管 Windows 路径在此只做静态验证，未在此执行。** 本次变更只做静态检查：没有上传、触发或在云端运行
  任何工作流，也没有发布任何 Release。首次真实的 `windows-2025` 运行必须确认 preflight 各行、UNC 共享
  创建/测试/删除各行、发布 gate 与打包，以及上面“待云端验证项”列出的故障路径。旧 VM 内沙箱在此之前保持
  不调用。
- **仍有一个原生并发窗口未关闭。** `linux-protocol` 的“并发替换同一文件是原子的”在无关运行中于
  `macos-latest` 失败过（#163）。它是原生发布路径中的真实窗口（#168），不是测试缺陷；压力复现是修复的
  前提，在那之前只跟踪，不用重试掩盖。
