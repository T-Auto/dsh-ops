# TASK-0137 gh 健康检查：认证与连通性只读核查报告

> 任务：TASK-0137（gh 健康检查：认证与连通性只读核查）｜日期：2026-12-14（Asia/Shanghai）｜工作树 `D:\dsh-workstation\data\workstation\worktrees\TASK-0137`（分支 `task/task-0137`）｜基线 `main @ 79dc9ab94f1a5220edf8e2e3513023ca2f734603`。
>
> 性质：**只读核查**。未执行登录/重认证，未修改任何 gh 配置，未 push，未运行 CI/构建/测试。报告内不含 token 或凭据明文；全部命令输出按 §1.3 的掩码规则处理后再引用。

## 0. 结论摘要

| # | 项 | 结论 | 一句话证据 |
| ---: | --- | --- | --- |
| 1 | 可执行性 | **正常** | `gh --version` 退出码 0，输出 `gh version 2.103.2 (2026-10-23)`；`gh.exe` 为 41,781,560 字节，Authenticode 签名 `Valid`（`CN="GitHub, Inc."`） |
| 2 | 认证状态 | **受损/缺失（未登录）** | `gh auth status` 退出码 **1**，输出 `You are not logged into any GitHub hosts.` |
| 3 | 配置存在性 | **缺失** | `%APPDATA%\GitHub CLI`（Windows 默认配置目录）与 `%USERPROFILE%\.config\gh` 均不存在；`hosts.yml` / `config.yml` 均不存在；`GH_CONFIG_DIR`、`XDG_CONFIG_HOME` 未设置 |
| 4 | 连通性 | **正常** | DNS `api.github.com` → `20.205.243.168`（退出码 0）；未认证 HTTPS GET `https://api.github.com/rate_limit` → **HTTP 200**；`https://github.com/T-Auto/dsh-ops` HEAD → **HTTP 200** |
| 5 | gh 侧 API 调用 | **被认证前置检查拦下** | `gh repo view T-Auto/dsh-ops --json nameWithOwner` 与 `gh api rate_limit` 均退出码 **4**，提示先 `gh auth login`；`gh help exit-codes` 明确“退出码 4 = 需要认证” |
| 6 | 额度余量 | 未认证额度检查初期 **0/60**（IP 级），09:54:16 重置后 **57/60**；认证额度 **登录后才可得**，按 GitHub 文档为 5,000 次/小时 | 三次未认证探测：09:43:29、09:48:00 为 `core.remaining=0`（reset 09:54:07 +08）；09:54:16 重置后 `core.remaining=57`（reset 10:54:13 +08） |
| 7 | 总体判定 | **gh 程序本身未损坏；认证与本地配置缺失，当前等价于“未登录”状态。** 无需重装，重新 `gh auth login` 即可恢复 | §3.1 分层判定；§4 修复步骤 |
| 8 | 与用户目录事故的关系 | **一致但不可完全归因**：gh 的 Windows 配置位于被 TASK-0111 记录为清空目标的 `AppData` 下；但现有证据不能证明事故前 gh 曾登录，也不能区分“配置被删”与“事故后从未登录” | §3.2 |

**给使用者的最短结论：** gh 没有被装坏，网络也是通的；只是本机现在没有任何 GitHub 认证与 gh 配置文件。执行一次交互式 `gh auth login`（见 §4.1），再按 §5 复验即可。

## 1. 核查范围与环境

### 1.1 范围

- **做**（全部只读）：`gh --version`；`gh auth status`（不使用 `--show-token`）；检查 `%USERPROFILE%\.config\gh\hosts.yml`、`%APPDATA%\GitHub CLI` 及 `%LOCALAPPDATA%\GitHub CLI` 的存在性与元数据；`gh repo view T-Auto/dsh-ops --json nameWithOwner`；`gh api rate_limit`；DNS/HTTPS 旁证连通性；`gh config list`、`gh help environment`、`gh help exit-codes` 读取文档性信息；`cmdkey /list` 过滤 gh 条目。
- **不做**：不输出/不记录任何 token、密码、凭据明文；不读取 `hosts.yml` 内容；不修改任何配置；不重新认证；不 push；不运行 CI/构建/测试；不删除任何文件；不执行 `gh auth token` 或 `gh auth status --show-token`。
- **边界**：认证已失效时只报告事实与恢复步骤（`gh auth login`），不代为执行登录。

### 1.2 环境

| 项 | 值 |
| --- | --- |
| 主机 / 用户 | `DESKTOP-BA60D6A` / `Nicholas023`，用户目录 `C:\Users\Nicholas023` |
| 系统 | Microsoft Windows NT 10.0.19045.0（Windows 10 22H2） |
| Shell | Windows PowerShell `5.1.19041.6456` |
| gh | `C:\Program Files\GitHub CLI\gh.exe`，`gh version 2.103.2 (2026-10-23)` |
| git | `git version 2.56.0.windows.3` |
| 仓库 | `D:\dsh-workstation\data\workstation\worktrees\TASK-0137`，分支 `task/task-0137` |
| 基线 | `79dc9ab94f1a5220edf8e2e3513023ca2f734603`（`main`，合并 TASK-0133 之后） |
| remote | `origin https://github.com/T-Auto/dsh-ops.git`；`fork ssh://git@github.com/Nicholas023/dsh-ops.git` |
| 核查时间 | 2026-12-14 09:40–09:55（+08） |

### 1.3 只读与掩码方法

- 所有 gh 调用只使用读命令；`gh auth status` 不带 `--show-token`，从未执行 `gh auth token`。
- 未读取任何 `hosts.yml`；对用户配置只检查存在性与文件系统元数据。
- 输出在进入本报告前统一掩码：`gh[pousr]_[A-Za-z0-9]{20,}` → `gh*_***REDACTED***`；`github_pat_[A-Za-z0-9_]{20,}` → `github_pat_***REDACTED***`；连续 40 位以上 `[A-Za-z0-9_]` → `***REDACTED-LONGVALUE***`。本次实际输出中没有命中任何掩码规则（因为根本没有 token 被打印）。

## 2. 逐项检查

### 2.0 检查总表（命令、退出码、结果）

| # | 检查 | 命令（工作树根） | 退出码 | 关键结果 |
| ---: | --- | --- | ---: | --- |
| 1 | 可执行文件定位 | `Get-Command gh -All` / `where.exe gh` | 0 | 唯一命中 `C:\Program Files\GitHub CLI\gh.exe` |
| 2 | 版本与可执行性 | `gh --version` | **0** | `gh version 2.103.2 (2026-10-23)` |
| 3 | 安装文件完整性旁证 | `Get-Item` / `Get-AuthenticodeSignature` | N/A | 41,781,560 字节；签名 `Valid`，签署者 `GitHub, Inc.` |
| 4 | 认证状态 | `gh auth status` | **1** | `You are not logged into any GitHub hosts.` |
| 5 | 退出码语义 | `gh help exit-codes` | 0 | 需要认证时退出码为 **4** |
| 6 | 默认配置目录存在性 | `Test-Path "$env:APPDATA\GitHub CLI"` | N/A | **False** |
| 7 | 任务书点名路径 | `Test-Path "$env:USERPROFILE\.config\gh\hosts.yml"` | N/A | **False** |
| 8 | 本地状态目录 | `Get-ChildItem "$env:LOCALAPPDATA\GitHub CLI"` | N/A | 仅 `device-id`（36 B，gh 遥测自动生成，见 §6.3） |
| 9 | 用户配置读取 | `gh config list` | 0 | 只输出内建默认值；`telemetry=enabled` |
| 10 | 仓库只读查询 | `gh repo view T-Auto/dsh-ops --json nameWithOwner` | **4** | 提示先 `gh auth login` |
| 11 | 额度只读查询 | `gh api rate_limit` | **4** | 提示先 `gh auth login` |
| 12 | DNS 连通性 | `Resolve-DnsName api.github.com -Type A` | 0 | `api.github.com 20.205.243.168` |
| 13 | HTTPS/API 连通性 | 未认证 GET `https://api.github.com/rate_limit` | 0（HTTP **200**） | 可解析并取回 JSON 额度 |
| 14 | 仓库网页可达性 | 未认证 HEAD `https://github.com/T-Auto/dsh-ops` | 0（HTTP **200**） | 公共网页可达 |
| 15 | 凭据存储旁证 | `cmdkey /list` + `gh|github` 过滤 | 0 | 未发现 gh/github 凭据条目 |
| 16 | 环境 token 旁证 | 读取 `GH_TOKEN` 等环境变量是否为空 | N/A | 全部 UNSET（只判断存在性，不打印值） |

> 注：`Test-Path`、`Get-Item` 等 PowerShell cmdlet 不设置原生进程退出码，因此表中记为 N/A；其布尔结果已在“关键结果”列给出。

### 2.1 可执行性：正常

```console
PS> Get-Command gh -All | Select-Object Name,Source
gh.exe    C:\Program Files\GitHub CLI\gh.exe

PS> where.exe gh
C:\Program Files\GitHub CLI\gh.exe
[exit 0]

PS> gh --version
gh version 2.103.2 (2026-10-23)
https://github.com/cli/cli/releases/tag/v2.103.2
[exit 0]
```

安装文件与签名：

| 项 | 值 |
| --- | --- |
| 路径 | `C:\Program Files\GitHub CLI\gh.exe` |
| 大小 | 41,781,560 字节 |
| 文件时间 | Creation/LastWrite 均为 `2026/10/23 20:18:30` |
| ProductVersion | `2.103.2`（FileDescription: GitHub CLI） |
| Authenticode | `Valid` |
| 签署者 | `CN="GitHub, Inc.", O="GitHub, Inc.", L=San Francisco, S=California, C=US` |
| 证书指纹 | `B7C9356448D927F64BD6DE91964F27CCB617B75D` |
| PATH 命中数 | 1（`where.exe gh` 只有一行，无同名 shim 抢先） |

判读：**gh 可执行文件存在、可运行、版本正确、签名有效，未发现文件损坏或被替换的迹象。** 安装目录里只有 `gh.exe` 一个文件，符合官方安装器布局。

### 2.2 认证状态：缺失（未登录）

```console
PS> gh auth status
You are not logged into any GitHub hosts. To log in, run: gh auth login
[exit 1]
```

`gh auth status` 在“无任何已登录主机”时按文档退出 1。本次**没有**使用 `--show-token`，也没有执行 `gh auth token`，因此输出中没有任何 token。

退出码 4 的语义由 gh 自己的帮助文本确认：

```console
PS> gh help exit-codes
gh follows normal conventions regarding exit codes.

- If a command completes successfully, the exit code will be 0
- If a command fails for any reason, the exit code will be 1
- If a command is running but gets cancelled, the exit code will be 2
- If a command requires authentication, the exit code will be 4
[exit 0]
```

环境 token 旁证（只判断是否为空，不打印值）：

| 变量 | 状态 |
| --- | --- |
| `GH_TOKEN` | UNSET |
| `GITHUB_TOKEN` | UNSET |
| `GH_ENTERPRISE_TOKEN` | UNSET |
| `GITHUB_ENTERPRISE_TOKEN` | UNSET |
| `GH_HOST` | UNSET |
| `GH_CONFIG_DIR` | UNSET |

判读：**gh 没有可用的认证来源。** 既没有已登录主机，也没有用环境变量注入 token。`gh` 的存储位置在 `gh auth status` 有登录时会显示为 `(keyring)` 或 `(GH_TOKEN)`；当前两者都不存在。

### 2.3 配置存在性：缺失

gh 帮助文本给出的目录优先级（`gh help environment`，原文照录）：

```text
`GH_CONFIG_DIR`: the directory where gh will store configuration files. If not specified,
the default value will be one of the following paths (in order of precedence):
  - `$XDG_CONFIG_HOME/gh` (if `$XDG_CONFIG_HOME` is set),
  - `$AppData/GitHub CLI` (on Windows if `$AppData` is set), or
  - `$HOME/.config/gh`.
```

本机 `GH_CONFIG_DIR` 与 `XDG_CONFIG_HOME` 均未设置，`%APPDATA%` 已设置，因此 gh 的默认配置目录应为 `C:\Users\Nicholas023\AppData\Roaming\GitHub CLI`。实测：

| 路径 | 存在 | 说明 |
| --- | --- | --- |
| `C:\Users\Nicholas023\AppData\Roaming\GitHub CLI` | **否** | Windows 默认配置目录；`gh auth login` 成功后通常在此写入 `hosts.yml` |
| `C:\Users\Nicholas023\AppData\Roaming\GitHub CLI\hosts.yml` | **否** | 任务书点名的 AppData 位置；认证主机配置缺失 |
| `C:\Users\Nicholas023\AppData\Roaming\GitHub CLI\config.yml` | **否** | 用户级 gh 设置缺失 |
| `C:\Users\Nicholas023\.config\gh` | **否** | 任务书提到的 Unix 风格备选；在 Windows 且 `XDG_CONFIG_HOME` 未设置时不是默认路径 |
| `C:\Users\Nicholas023\.config\gh\hosts.yml` | **否** | 同上 |
| `C:\Users\Nicholas023\AppData\Local\GitHub CLI` | **是** | **不是配置目录**，是 gh 遥测的本地状态目录；本次检查期间由 gh 自身创建，仅含 `device-id`（见 §6.3） |
| `C:\Users\Nicholas023\AppData\Local\GitHub CLI\hosts.yml` | **否** | 配置文件不存在 |

`gh config list` 在无用户配置文件时仍会成功退出并打印内建默认值（这不等同于存在 `config.yml`）：

```console
PS> gh config list
api_host=
git_protocol=https
editor=
prompt=enabled
prefer_editor_prompt=disabled
expiring_credentials=disabled
pager=
http_unix_socket=
browser=
clipboard=enabled
color_labels=disabled
accessible_colors=disabled
accessible_prompter=disabled
spinner=enabled
telemetry=enabled
[exit 0]
```

判读：**gh 的配置目录与认证配置文件都不存在，用户级设置为空，当前全部使用内建默认值。** `git_protocol=https` 是默认值，不是事故后残留的用户设置（因为没有 `config.yml`）。

### 2.4 连通性：网络正常，gh 的失败是认证前置检查

先看 gh 侧：

```console
PS> gh repo view T-Auto/dsh-ops --json nameWithOwner
To get started with GitHub CLI, please run:  gh auth login
Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.
[exit 4]

PS> gh api rate_limit
To get started with GitHub CLI, please run:  gh auth login
Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.
[exit 4]
```

这两条都是 **4 = 需要认证**，发生在 gh 的认证前置检查阶段。因此它们**不能**用来判定 GitHub API 是否可达。为区分“认证缺失”与“网络不通”，追加了不读取任何凭据的只读旁证：

```console
PS> Resolve-DnsName api.github.com -Type A
Name           IPAddress
api.github.com 20.205.243.168
[exit 0]

PS> Invoke-WebRequest -Uri 'https://api.github.com/rate_limit' -Method Get `
      -Headers @{ 'User-Agent'='gh-healthcheck-readonly'; 'Accept'='application/vnd.github+json' }
[HTTP 200，2026-12-14T09:43:29+08；2026-12-14T09:48:00+08 复测仍为 200]

PS> Invoke-WebRequest -Uri 'https://github.com/T-Auto/dsh-ops' -Method Head `
      -Headers @{ 'User-Agent'='gh-healthcheck-readonly' }
[HTTP 200]
```

判读：

- DNS 解析成功，TLS/HTTPS 到 `api.github.com` 与 `github.com` 均返回 200，说明本机到 GitHub 的网络路径（含代理/TLS 信任链）正常。
- `T-Auto/dsh-ops` 的公共网页返回 200，说明仓库存在且可被未认证访问；登录后 `gh repo view` 预期可直接成功。
- **gh 报错的原因仅是缺少认证，不是连通性问题。**

### 2.5 额度余量

`gh api rate_limit` 因未登录退出 4，无法读取“以本账号身份”的额度。未认证探测返回的额度如下（`https://api.github.com/rate_limit`，未携带任何 token）：

| 探测时刻（+08） | core limit / remaining | core reset（+08） | search remaining | graphql remaining |
| --- | ---: | --- | ---: | ---: |
| 2026-12-14 09:43:29 | 60 / **0** | 2026-12-14 09:54:07 | 10 | 0 |
| 2026-12-14 09:48:00 | 60 / **0** | 2026-12-14 09:54:07 | 10 | 0 |
| 2026-12-14 09:54:16（重置后） | 60 / **57** | 2026-12-14 10:54:13 | 10 | 0 |

前两次探测均显示 `core.remaining=0`：这是**按出口 IP 共享的未认证额度**，GitHub 文档规定未认证请求 60 次/小时/IP；它与“某个账号的额度”无关，也不能据此判断该账号的额度状况。09:54:07 的窗口重置后，第三次探测显示 `core.remaining=57`，说明额度计数按小时窗口正常刷新，网络与 API 均可正常返回额度数据。未认证 GraphQL 的 limit 为 0，符合 GitHub 只对认证请求提供 GraphQL 的规则。

已认证额度的预期（待登录后实测）：GitHub REST 文档规定，personal access token / OAuth 用户请求计入 **5,000 次/小时**的个人额度（企业版组织场景另有更高上限）。登录后 `gh api rate_limit` 应返回 `core.limit=5000`，与当前未认证的 60 次/小时是两套独立预算。参考：[GitHub Docs — Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)。

> 结论：**“额度余量”检查期间先为未认证的 IP 级 0/60，09:54:07 重置后为 57/60；账号额度在重新登录前不可得。** 未认证额度是 REST API 的 IP 级限制，通常不阻塞 `gh auth login` 的浏览器/设备码流程；登录后按 token 计算的 5,000 次/小时与这套未认证预算相互独立。

### 2.6 凭据存储与环境旁证

```console
PS> cmdkey /list | Where-Object { $_ -match 'gh|github' }
[无输出；exit 0]
```

`cmdkey /list` 未列出任何包含 `gh` / `github` 的凭据条目。结合 `hosts.yml` 不存在、`GH_TOKEN` 未设置，三条独立来源一致指向“本机没有可用的 gh 认证”。

另外记录（仅作环境上下文，不作为认证依据）：

| 项 | 值 |
| --- | --- |
| `git config --get credential.helper` | `manager`（Git Credential Manager） |
| 说明 | GCM 服务 git 的 HTTPS 凭据；gh 自己的 API 认证独立存储，不读取该 helper。因此 GCM 存在不代表 gh 已登录 |

## 3. 受损判定与归因

### 3.1 分层判定

| 层 | 状态 | 证据 | 影响 |
| --- | --- | --- | --- |
| 程序/安装 | **正常** | `gh --version` exit 0；签名 Valid；单一 PATH 命中 | gh 命令本身可用 |
| 网络 | **正常** | DNS 成功；`api.github.com` 与 `github.com` 均 HTTP 200 | 不存在网络层故障 |
| 本地配置 | **缺失** | 默认配置目录与 `hosts.yml`/`config.yml` 均不存在；`gh config list` 仅默认值 | 无主机记录、无用户设置 |
| 认证 | **缺失** | `gh auth status` exit 1；无 token 环境变量；无凭据条目 | 所有需要认证的命令不可用 |
| 未认证额度 | **检查初期耗尽（IP 级），09:54:07 重置后恢复** | 09:43/09:48 `core.remaining=0`；09:54:16 `remaining=57/60` | 只影响未认证 REST 调用，不影响登录 |
| 账号额度 | **不可得** | `gh api rate_limit` exit 4 | 登录后应恢复为 5,000 次/小时 |
| 综合 | **功能受损（未登录），非程序损坏** | 上述各行 | 重新登录即可恢复；无需重装 |

“受损”在这里指**可执行但不可用**：gh 二进制与网络都正常，而认证状态与配置状态缺失，导致 `gh repo view`、`gh api` 等需要认证的命令全部被前置检查拦下。

### 3.2 与用户目录事故的关系

[TASK-0111 事故来源审计报告](../TASK-0111-事故来源审计报告.md) 记录：`C:\Users\Nicholas023` 在 2026-12-12 22:37 起被多次递归删除，`AppData` 与 `.config` 的内容均在删除路径上（§1、§3、§5.1/§5.2）。gh 在 Windows 上的默认配置目录正是 `%APPDATA%\GitHub CLI`，位于 `AppData` 之下；本次实测该目录不存在。

| 时间（+08） | 事件 | 与 gh 的关系 |
| --- | --- | --- |
| 2026-10-22 13:31 | 当前用户目录创建 | gh 尚未安装 |
| 2026-10-23 20:18 | `gh.exe` 安装时间 | 安装位置在 `C:\Program Files`，不在用户目录 |
| 2026-12-12 22:37–22:43 | 第一次整目录递归删除（TASK-0111 §4.1） | `AppData`、`.config` 内容落入删除路径 |
| 2026-12-13 19:44、23:18、23:26 | 后续删除轮次（TASK-0111 §4.2–§4.4） | 同上 |
| 2026-12-14 09:40 | 本次检查开始 | `gh auth status` 报未登录；`%APPDATA%\GitHub CLI` 不存在 |

**可以下的结论：** gh 的配置缺失与 TASK-0111 记录的用户目录清空在位置与时间上一致；`gh.exe` 在 `Program Files` 中，未受用户目录删除影响，这与“程序正常、配置/认证缺失”的分层判定一致。

**不能下的结论（如实登记）：**

1. 无法证明事故前 gh 曾经登录过。TASK-0111 的 89 条顶层快照只列到 `.config`/`AppData` 这一层，没有 gh 子目录内容；仓库内现有文档（含 TASK-0111 的两份报告）也没有事故前 gh 登录过的记录（本次没有解压全部会话日志复核这一点）。
2. 因而无法区分两种情形：**(A)** 事故前已登录、`hosts.yml` 与凭据随 `AppData` 一起丢失；**(B)** 事故后从未登录。两种情形的当前状态完全一致，修复动作也完全一致（一次 `gh auth login`），所以不影响处置。
3. `cmdkey` 当前没有 gh 条目。若事故前凭据在 Windows 凭据管理器中，它是否随用户配置文件重建而丢失取决于凭据存储位置；本报告只能确认“现在没有”，不能反推“以前有没有”。

### 3.3 影响面

- 需要认证的日常操作不可用：`gh repo view`、`gh issue`、`gh pr`、`gh api`、`gh run` 等。
- 不需要认证的命令仍可用：`gh --version`、`gh help`、`gh config list`（默认值）等。
- git 本身不受影响：仓库、remote、提交历史与本地分支均正常；`git log`/`git status` 可正常使用。
- 不存在数据损坏：本任务未发现 gh 缓存、扩展或仓库本地状态的损坏证据；问题边界只在“认证 + 用户配置缺失”。

## 4. 修复步骤

> 以下命令由用户在自己的交互式终端执行；本核查会话没有代为执行登录，也没有写入或修改任何配置。

### 4.1 推荐路径：交互式浏览器登录

```powershell
gh auth login --hostname github.com --git-protocol https --web --clipboard
```

- 默认流程会在浏览器打开 GitHub 授权页，并在终端显示一次性设备码；`--clipboard` 会顺便把设备码复制到剪贴板（剪贴板不可用时去掉该参数）。
- 登录成功后，gh 默认把 token 存入系统凭据存储；若凭据存储不可用，gh 会回退为把 token 写入 `hosts.yml` 明文（`gh auth login --help` 明示）。用 `gh auth status` 可看到存储位置。
- `--git-protocol https` 与当前默认值一致；如希望 git 走 SSH，可改为 `--git-protocol ssh`（会涉及 SSH key 探测，本任务不建议顺手改变协议）。
- 如果当前会话没有浏览器：直接运行 `gh auth login --hostname github.com --git-protocol https`，按提示选择浏览器设备码或粘贴 token。

**无浏览器/自动化场景（可选，不推荐把 token 写进命令历史）：**

```powershell
# 从一个权限受控的文件读入 classic PAT；不要把 token 直接写在命令行或本报告里
Get-Content -LiteralPath C:\path\to\token.txt | gh auth login --hostname github.com --git-protocol https --with-token
```

`gh auth login --help` 给出的 classic PAT 最小 scope 为 `repo`、`read:org`、`gist`。若使用 fine-grained PAT，优先用 `GH_TOKEN` 环境变量而不是 `--with-token`（帮助文本明确建议）。

### 4.2 登录后验证

```powershell
gh auth status
# 期望：exit 0；出现 "Logged in to github.com account <account>"，并显示 token 存储位置

gh repo view T-Auto/dsh-ops --json nameWithOwner
# 期望：exit 0；输出 {"nameWithOwner":"T-Auto/dsh-ops"}

gh api rate_limit --jq '.resources.core'
# 期望：exit 0；limit=5000（认证用户额度），remaining 随用量变化
```

### 4.3 条件分支与故障排查

| 现象 | 处理 |
| --- | --- |
| 登录后 `gh repo view` 仍 404/403 | 多为组织 SSO 未授权：在 GitHub 的 Personal access tokens 页面为该 token 授权 `T-Auto` 组织（Configure SSO）；必要时 `gh auth refresh -h github.com -s read:org` 补 scope，SSO 授权本身需在网页完成 |
| `gh auth status` 显示 `(plain text)` 而不是 `(keyring)` | token 被写入 `hosts.yml` 明文；确认是否接受，或修复系统凭据存储后 `gh auth logout` 再登录。本任务不代为处理 |
| 登录流程打不开浏览器 | 用无 `--web` 的交互流程，选择设备码/粘贴 token；或使用 §4.1 的 `--with-token`（注意 token 不要进历史/日志） |
| 登录时网络报错 | 本报告的 DNS/HTTPS 探测均为 200；若仍失败，检查 `HTTPS_PROXY`/`HTTP_PROXY`、公司代理与 TLS 拦截设置。不要把代理凭据写入仓库 |
| 想临时跳过本地登录 | 仅限一次性自动化：在当前进程设置 `GH_TOKEN`（gh 优先读取环境变量），不要持久化到用户环境；不要 echo token |

## 5. 复验清单

| 命令 | 期望退出码 | 期望关键输出 | 说明 |
| --- | ---: | --- | --- |
| `gh --version` | 0 | `gh version 2.103.2 (2026-10-23)` | 程序仍可执行 |
| `gh auth status` | 0 | `Logged in to github.com account <account>` | 认证恢复；若仍 exit 1 则登录未生效 |
| `gh repo view T-Auto/dsh-ops --json nameWithOwner` | 0 | `{"nameWithOwner":"T-Auto/dsh-ops"}` | 认证后的真实 API 连通性 |
| `gh api rate_limit --jq '.resources.core.limit'` | 0 | `5000` | 账号额度可用 |
| `Test-Path "$env:APPDATA\GitHub CLI\hosts.yml"` | N/A | 可能为 `True`（keyring 场景也可能没有该文件） | 以 `gh auth status` 为准，不能只看文件 |
| `gh auth status --show-token` | **不要执行** | — | 会打印 token 明文，违反本任务约束 |

复验时如仍失败，请保留 `gh auth status` 的完整输出（**不要加 `--show-token`**）与 `gh repo view` 的退出码，再按 §4.3 排查。

## 6. 只读约束遵守情况

### 6.1 token 与凭据

- 未执行 `gh auth token`、未使用 `gh auth status --show-token`、未读取 `hosts.yml` 内容。
- 报告中的全部输出均无 token；掩码规则见 §1.3，本次没有命中项。
- 环境变量检查只记录 SET/UNSET 与长度，不记录值。
- `cmdkey /list` 只按 `gh|github` 过滤后判断是否存在条目，未转录任何凭据内容。

### 6.2 配置

- 检查前（09:41 左右）与最终复核（09:55:04）两次确认：`%APPDATA%\GitHub CLI`、`%APPDATA%\GitHub CLI\hosts.yml`、`%APPDATA%\GitHub CLI\config.yml`、`%USERPROFILE%\.config\gh`、`%USERPROFILE%\.config\gh\hosts.yml` 均不存在；`%LOCALAPPDATA%\GitHub CLI` 下也没有 `hosts.yml`/`config.yml`。
- 未执行任何会写配置的命令：没有 `gh auth login`、`gh auth logout`、`gh auth refresh`、`gh config set`、`gh config clear-cache`。
- `gh config list` 只读取默认值；`gh auth status` 在无主机时不会刷新 token（也没有可刷新的主机）。
- 结论：**没有修改任何 gh 配置，也没有创建配置文件。**

### 6.3 已观察到的用户目录写入：gh 自身的遥测状态

这是本次核查中已识别到的一次用户目录写入，且**由 gh 自身完成，不是检查脚本主动写入**：

| 项 | 观察值 |
| --- | --- |
| 路径 | `C:\Users\Nicholas023\AppData\Local\GitHub CLI` |
| 内容 | 仅 `device-id` 一个文件，36 字节（UUID 形式；未读取内容） |
| 首次观察到的 CreationTime | `2026-12-14 09:40:33`（本次第一次调用 gh 的时段） |
| 后续观察到的 CreationTime | `2026-12-14 09:44:04`（目录与文件在 09:44:04 被重建；该路径仅由 gh 使用，之后再执行 gh 未再变化） |
| 性质 | gh 遥测的本地设备标识；不是配置、不是凭据、不含 token |
| 依据 | `gh help telemetry` 说明 gh 收集遥测；`gh config list` 显示 `telemetry=enabled`；该目录位于 `%LOCALAPPDATA%` 而非配置目录 `%APPDATA%\GitHub CLI` |

本报告没有删除或修改这个文件（删除同样是一次写操作）。如果后续要求“零用户目录写入”，可在调用 gh 前设置 `GH_TELEMETRY=false`（`gh help environment` 明确该变量可禁用遥测）；本次未预设该变量，故 gh 按默认设置维护了自己的状态文件。该副作用不影响配置存在性结论：`%LOCALAPPDATA%\GitHub CLI` 不是 `hosts.yml`/`config.yml` 所在目录。

### 6.4 未执行的操作

- 未登录、未重认证、未运行 `gh auth login`。
- 未 push、未 merge、未 rebase、未修改 git remote。
- 未运行 CI、未运行 `npm`/`cargo`/`node test` 等构建或测试命令。
- 未删除任何文件；未向用户目录写入任务数据（报告只写入工作树 `docs/`）。

### 6.5 仓库状态

- 分支 `task/task-0137`，基于 `79dc9ab94f1a5220edf8e2e3513023ca2f734603`。
- 本任务只新增本报告文件；提交信息为 `docs(task): record the TASK-0137 gh health check`（本地提交，未 push、未合并）。

## 7. 可复核性与证据定位

- 本节所有命令均可在同一用户会话中重跑；退出码与输出可能随登录状态、时间窗口（额度重置）而变化。
- 关键差异点：未登录时 `gh auth status` 必须为 **1**、`gh repo view`/`gh api` 必须为 **4**；DNS/HTTPS 旁证必须为 **200**。若这些值不同，应先检查是否有代理、hosts 文件或环境变量变化。
- 与事故背景相关的证据见 [TASK-0111 事故来源审计报告](../TASK-0111-事故来源审计报告.md) §1、§3、§4、§5；被删数据的恢复线索见 [TASK-0111 被删数据下落与可恢复线索](../TASK-0111-被删数据下落与可恢复线索.md)。
- 本报告基线：`main @ 79dc9ab94f1a5220edf8e2e3513023ca2f734603`；工作树 `D:\dsh-workstation\data\workstation\worktrees\TASK-0137`。

---

**最终判定：** 本机 gh **未损坏**（可执行、签名有效、网络可达）；**认证与用户配置缺失**，当前为“未登录”状态。最可能的背景是用户目录清空事故带走了 `%APPDATA%\GitHub CLI`，但事故前是否登录过无法由现有证据证明。修复方式为执行一次交互式 `gh auth login`（§4.1），随后按 §5 复验；不需要重装 gh。
