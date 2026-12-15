# TASK-0108 Niubash 冻结载荷供给现状与取回记录

> 决策前提：D4=A（维护者/权威源提供并固定摘要）。维护者 2026-12-13 方向调整：**沿用仓库既有的 Niubash pin + 固定摘要机制，不主动追新版本**；本任务只做 pin 源核实、归档取回与记录，不设计新的供给链。
>
> 配套证据文档：[TASK-0108-Niubash-v1.5.0-provenance.md](TASK-0108-Niubash-v1.5.0-provenance.md)。
>
> 基线：`main @ 0d668cec`（任务分支 `task/task-0108`）。本任务只新增本文件与配套证据文档：**不改源码、不改测试断言、不弱化门禁、不 push、不合并**。

## 1. 结论摘要

| 事项 | 结论 | 证据 |
| --- | --- | --- |
| pin 源是否仍有效 | **有效**。仓库 pin 的下载 URL 返回 HTTP 200，`Content-Length` 与 pin 的 `archiveBytes` 一致，归档可取回 | 见 §3.1 |
| 取回摘要是否与仓库一致 | **一致**。取回归档 SHA-256 `da28cdc4…349b87`、32931587 字节，与 `src/cli/niubash-payload-manifest.json` 的 `archiveSha256`/`archiveBytes` 完全相同；上游 `SHA256SUMS` 与 GitHub 资产摘要同值 | 见 §3、§4 |
| 归档是否落盘 | **已落盘**到仓库外固定目录 `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\`，附 `PROVENANCE.json`、上游 `SHA256SUMS`、`README.md` | 见 §4.1 |
| 版本策略 | **维持 v1.5.0**。上游已在 v1.5.0 之后发布 v1.5.1–v1.5.7（最新 v1.5.7，2026-12-12），本轮**只记录不采用** | 见 §3.2、§5 |
| 本轮改动范围 | 仅两份文档；`src/`、`test/`、`scripts/`、`package.json`、门禁断言零改动 | `git status`/`git show --stat` |

## 2. 现状机制（沿用，不做新设计）

### 2.1 pin 的唯一来源是编译进包的清单，不是 `SHELL_UPSTREAM_PINS`

Niubash 的固定版本与摘要记录在 `src/cli/niubash-payload-manifest.json`（编译进 `lib` 后由 `src/cli/niubash-payload.ts` 导出为 `NIUBASH_PIN`）：

| 字段 | 当前值 |
| --- | --- |
| `upstreamVersion` | `1.5.0` |
| `archive` | `niubash-v1.5.0-win-x64.tar.gz` |
| `url` | `https://github.com/unixwin/niubash/releases/download/v1.5.0/niubash-v1.5.0-win-x64.tar.gz` |
| `archiveSha256` | `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` |
| `archiveBytes` | `32931587` |
| `prefix` | `niubash-v1.5.0-win-x64/` |
| `executable` / `executableSha256` | `niu.exe` / `7ec3ec04ce91bae64c23d7150e6b16574e9d91df8fcf0df997006e2b37bf2f1e` |
| `directories` | 35 个目录 |
| `files` / `sizes` | 158 个文件，逐个记录 SHA-256 与字节数 |
| `NIUBASH_MANIFEST_SHA256` | `e3765d439d5d873f50e910706e380ece9fa29d6349c02cf383cb54aeae4e4701`（`{directories, files, sizes}` 的规范 JSON 摘要，同时是 `niubash-prepared/<hash>` 的版本键） |

说明：`src/shells/pins.ts` 的 `SHELL_UPSTREAM_PINS` 只登记 **Git for Windows PortableGit（bash）** 与 **PowerShell（pwsh）** 两类上游 pin，**不含 Niubash**。任务书里并列提到的“现有 `SHELL_UPSTREAM_PINS` / `stage:niubash` 的 pin 源”，在本仓库对应的是**清单 pin**（`niubash-payload-manifest.json`）+ **stage 入口**（`scripts/lib/build/niubash.mjs`），而不是 `SHELL_UPSTREAM_PINS`。

### 2.2 摘要固定发生在哪些环节

| 环节 | 入口 | 校验内容 | 失败行为 |
| --- | --- | --- | --- |
| 归档进入（stage） | `stageNiubashArchive()` → `verifiedNiubashArchive()` | 先比长度 + 整体 SHA-256；再严格 ustar 解析（拒绝链接/设备/PAX/越界成员），逐成员比对 `files`/`sizes`，目录集合必须与 `directories` 完全一致 | 直接抛错，**不写入**目标树 |
| 安装树校验 | `verifyNiubashTree()` | 全量重算每个文件摘要、拒绝链接/未知目录/未知文件，并校验 `provenance.json` 回执复述清单 | 抛错，prepack/发布检查失败 |
| 打包前 | `bin/prepack.mjs` → `scripts/build.mjs` + `scripts/lib/build/niubash.mjs --check` | 上述树校验 | `npm pack` 失败 |
| 打包产物 | `checkNiubashTarball()` | 直接读实际 tarball，逐成员对清单比对摘要/大小，并校验回执 | 发布检查失败 |
| 发布检查 | `bin/check-release.mjs`、`scripts/lib/build/publish-dir.js` | 对 `runtime/win32-x64/niubash` 与发布目录跑树校验 | 发布检查失败 |
| 用户安装 | `dsh-ops provision-shells --bash` / `bash-runtime install` | `DSH_OPS_NIUBASH_ARCHIVE` 指向的归档，或按 pin `url` 取回；都过同一个 `stageNiubashArchive()` | 报错并保持原状，无 Git Bash 回退 |
| 运行时准备 | `src/niubash/runtime.ts` | 选择阶段只按清单校验存在性与大小；准备目录按 `NIUBASH_MANIFEST_SHA256` 命名 | 缺件则移走并重建一次 |

哈希只在**字节进入本机**时（stage、包构建）做一次；之后选择与执行只依赖清单与回执，这是既有设计，本轮不变。

### 2.3 stage 的既有两条路径

离线（正式路径，也是门禁推荐路径）：

```powershell
npm run stage:niubash -- --archive <绝对路径的冻结归档> --offline
# 或对门禁/套件统一设置：
#   DSH_OPS_NIUBASH_ARCHIVE=<归档绝对路径>
#   DSH_OPS_OFFLINE=1
```

在线（开发机便利，经配置代理）：

```powershell
npm run stage:niubash                 # 按 pin url 取回到 dist/downloads/<archive> 后再 stage
```

两条路径最终都调用同一个 `stageNiubashArchive()`：在线路径先校验下载字节数（`expectedBytes`），离线路径缺少归档即**硬失败**（`Missing Niubash archive: …; no Git Bash fallback`），不存在“缺载荷就退回环境 Bash”的分支。

### 2.4 门禁与套件的消费点

- `scripts/verify-gate.mjs` 在测试与打包前固定执行 `stage:niubash`，把 `--archive`/`--offline` 透传；随后为套件设置 `DSH_OPS_NIUBASH_ARCHIVE`（未显式给出时指向 `dist/downloads/<archive>`），Windows 上另设 `DSH_OPS_TEST_NIUBASH` 指向校验后的 `niu.exe`。
- 依赖该载荷的 4 个发布/门禁套件：`release-tar-modes`、`release-scope`、`pwsh-upgrade`、`verify-gate`（缺 `runtime/win32-x64/niubash` 时它们以 ENOENT 失败，见 TASK-0103 归因）。
- 需要显式冻结归档的 2 个套件：`niubash-consumer`、`niubash-payload-integration`（没有 `DSH_OPS_NIUBASH_ARCHIVE` 就 skip；Windows 门禁的允许 skip 列表里没有它们，skip 会被判为发现项）。
- 因此**同一份冻结归档**同时决定了 4 个发布门禁套件与 2 个 Niubash 套件能否真实执行；本轮把这份输入固定并留证，就是为了让上述步骤可审计、可重复。

## 3. pin 源有效性核实（2026-12-13）

### 3.1 仓库 pin 的下载地址仍可用

对 `https://github.com/unixwin/niubash/releases/download/v1.5.0/niubash-v1.5.0-win-x64.tar.gz` 直接 `HEAD`：

| 观测项 | 值 | 与 pin 对照 |
| --- | --- | --- |
| HTTP 状态 | 200 | 可达 |
| `Content-Length` | 32931587 | 等于 `archiveBytes` |
| `Last-Modified` | `Tue, 03 Nov 2026 09:13:30 GMT` | 与 v1.5.0 发布时间线一致 |
| `ETag` | `"0x8DF398ABA57DF3D"` | 仅作记录 |

实际 `GET` 取回后本地计算 SHA-256 = `da28cdc4…349b87`，与 pin 一致（过程见 §4 与证据文档）。

### 3.2 上游现状（只记录，不据此升级）

| 事实 | 证据 |
| --- | --- |
| 仓库 `unixwin/niubash`，MIT，未归档（`archived=false`），最近推送 `2026-12-13T10:37:08Z` | GitHub REST `repos/unixwin/niubash` |
| v1.5.0 发布于 `2026-11-03T08:21:09Z`，tag commit `c99cfed469abbe0e2cb66bce839867fd4e9dd6fe` | GitHub REST `releases/tags/v1.5.0`、`tags` |
| 上游最新为 **v1.5.7**，发布于 `2026-12-12T07:02:57Z`；此前 v1.5.6（12-11）、v1.5.5（12-09）、v1.5.4（12-08），v1.5.1–v1.5.3 tag 均存在 | GitHub REST `releases/latest`、`releases.atom`、`tags` |
| v1.5.0 资产 `niubash-v1.5.0-win-x64.tar.gz` 的官方摘要 | GitHub REST 记录 `sha256:da28cdc4…349b87`（与 pin 同值）；同版本 `SHA256SUMS` 中该行同值 |
| 仓库热度/维护信号（参考） | 356 stars、20 forks、36 open issues、Rust 实现、CI + SignPath 签名发布 |

结论：**pin 源有效，且上游仍在活跃发布**。但这不构成升级理由——本仓库分发的是 v1.5.0 的完整冻结树，升级会改变 158 个文件的清单与所有门禁基线，属于维护者决策，见 §5。

## 4. 取回与落盘结果

### 4.1 仓库外固定目录

| 项 | 值 |
| --- | --- |
| 目录 | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\`（不在任何 git 检出内） |
| 归档 | `niubash-v1.5.0-win-x64.tar.gz` |
| 大小 | 32931587 字节 |
| SHA-256 | `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` |
| 取回时间 | `2026-12-13T23:17:35+08:00` |
| 附带记录 | `PROVENANCE.json`（机器可读）、`SHA256SUMS`（上游原件，未修改）、`README.md`（用途与离线用法） |

`PROVENANCE.json` 的字段与本文件、以及证据文档一一对应；`SHA256SUMS` 中 `niubash-v1.5.0-win-x64.tar.gz` 一行与 pin 同值。

### 4.2 校验矩阵

| 核对项 | 期望（pin / 上游） | 实测 | 结果 |
| --- | --- | --- | --- |
| 归档字节数 | 32931587 | 32931587 | 一致 |
| 归档 SHA-256 | `da28cdc4…349b87` | `da28cdc4…349b87` | 一致 |
| GitHub 资产摘要 | `sha256:da28cdc4…349b87` | 同值 | 一致 |
| 上游 `SHA256SUMS` 行 | `da28cdc4…349b87  niubash-v1.5.0-win-x64.tar.gz` | 同值 | 一致 |
| 既有本地副本（维护者 `dist/downloads`、`wt/w5-opsstatus`） | 同摘要 | 两份均 32931587 字节、同 SHA-256 | 一致 |
| 归档成员（158 文件 / 35 目录） | 逐成员 SHA-256 与大小 | 158/158、35/35 全部匹配，0 处不符 | 一致 |
| `niu.exe` | `7ec3ec04…f2f1e`，14545408 字节 | 同值 | 一致 |
| `licenses/niubash/PROVENANCE.md` | `6d6fd1cf…4ec16`，772 字节 | 同值 | 一致 |

成员级校验使用仓库清单作为唯一期望值，独立解包比对（`tar -xzf` + 逐文件 SHA-256），不依赖网络也不改动仓库文件；详细命令与输出见证据文档。

### 4.3 对既有流程的直接用途

冻结副本就位后，既有门禁可直接离线消费它，无需新流程：

```powershell
$env:DSH_OPS_NIUBASH_ARCHIVE = 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz'
$env:DSH_OPS_OFFLINE = '1'
npm run stage:niubash -- --archive $env:DSH_OPS_NIUBASH_ARCHIVE --offline
```

`stage` 会再次按 pin 校验同一份字节，然后才生成 `runtime/win32-x64/niubash` 与回执；本任务没有代为执行该步骤（原因见 §6）。

## 5. 更新策略

**默认策略：沿用既有 pin，不主动升级。** 上游发布新版本（本轮记录的 v1.5.1–v1.5.7）不是本仓库升级的理由；分发内容、清单摘要与门禁基线都以 `niubash-payload-manifest.json` 为准。

只有出现下列情况之一，才由维护者决定是否动作（本轮不做、也不预设方案）：

1. **pin 源失效**：pin 的 URL 不可达、资产被移除、长度或摘要与 pin 不符，且本地冻结副本也丢失。
2. **上游停止维护**：仓库归档/停止发布、或长期无发布与提交，导致安全修复不再产生。
3. **安全问题**：已分发载荷中出现需要处置的漏洞或供应链事件。

若触发，候选动作与最低要求（决策后另立任务执行）：

- **同一份字节换存放位置**：把已冻结的 v1.5.0 归档镜像到受控存储（摘要不变），只改获取位置、不改清单；
- **重新 pin 新版本**：必须重算归档摘要与全部 158 个成员摘要，并全量复跑 4 个发布门禁套件与 2 个 Niubash 套件，任何断言不得放宽；
- **自维护 fork/镜像**：保留 MIT 与随包第三方（gawk/niugit/ripgrep/fd 及 DLL closure）的许可证与对应源声明，见根目录 `NOTICE`。

明确不做的事：不把任意下载当冻结资产；不在门禁里用新版本静默替换旧 pin；不为“跑绿”放宽断言或把这些套件当 skip。

## 6. 边界与本轮未做的事

- **未改源码/测试/门禁**：本提交只有文档；`src/`、`test/`、`scripts/`、`package.json` 无改动，门禁断言与允许 skip 列表原样。
- **未执行 `npm run build` / `stage:niubash` / 完整门禁**：本 worktree 没有 `lib/` 与 `node_modules/`，构建会额外引入工具链与下载；按任务书约定，实际 stage 与门禁复跑属于另立的执行任务。本轮用“整体摘要 + 逐成员摘要”校验替代，等价地证明了归档就是 pin 描述的那份字节。
- **归档不入 git**：冻结副本存放在仓库外固定目录，git 里只保留本文与证据文档；移动目录时需同步更新记录与 `DSH_OPS_NIUBASH_ARCHIVE`。
