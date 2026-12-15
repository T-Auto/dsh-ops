# TASK-0108 Niubash v1.5.0 归档取回与摘要记录（provenance）

> 本文件是 [TASK-0108-Niubash冻结载荷供给现状与取回记录.md](TASK-0108-Niubash冻结载荷供给现状与取回记录.md) 的证据附录：记录 2026-12-13 取回官方 v1.5.0 归档的事实、校验命令与结果。
>
> 机器可读版本：`D:\dsh-workstation\data\artifacts\niubash\v1.5.0\PROVENANCE.json`（与本文件内容对应）。本文件不含归档字节，归档不入 git。

## 1. 归档事实

| 项 | 值 |
| --- | --- |
| 文件名 | `niubash-v1.5.0-win-x64.tar.gz` |
| 绝对路径 | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` |
| 字节数 | `32931587` |
| SHA-256 | `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` |
| 取回方式 | `curl -L --fail --retry 3`，直连 HTTPS（无代理） |
| 取回时间 | `2026-12-13T23:17:35+08:00` |
| 来源 URL | `https://github.com/unixwin/niubash/releases/download/v1.5.0/niubash-v1.5.0-win-x64.tar.gz` |
| 同目录附带 | `SHA256SUMS`（上游原件）、`PROVENANCE.json`、`README.md` |

## 2. 上游事实

| 项 | 值 |
| --- | --- |
| 仓库 | `https://github.com/unixwin/niubash`（组织 `unixwin`，MIT，未归档） |
| tag / commit | `v1.5.0` / `c99cfed469abbe0e2cb66bce839867fd4e9dd6fe` |
| release 页 | `https://github.com/unixwin/niubash/releases/tag/v1.5.0` |
| 发布时间 | `2026-11-03T08:21:09Z` |
| 资产官方摘要（GitHub REST） | `sha256:da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` |
| 同版本 `SHA256SUMS` | 2177 字节，文件自身 SHA-256 `5b4c6d1dec4fb3ef697488e4c0cfc7e7eb1f9cd605b82842a08c6e32fe00385e`；其中本归档一行与 pin 同值 |
| 上游后续版本（只记录） | v1.5.1、v1.5.2、v1.5.3、v1.5.4（2026-12-08）、v1.5.5（2026-12-09）、v1.5.6（2026-12-11）、v1.5.7（2026-12-12，当前最新） |

## 3. 仓库 pin 对照

来源：`src/cli/niubash-payload-manifest.json`（编译为 `NIUBASH_PIN`）。

| pin 字段 | pin 值 | 本次实测 | 结果 |
| --- | --- | --- | --- |
| `upstreamVersion` | `1.5.0` | 归档根前缀 `niubash-v1.5.0-win-x64/` | 一致 |
| `archiveBytes` | `32931587` | `32931587` | 一致 |
| `archiveSha256` | `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` | 本地计算同值 | 一致 |
| `executableSha256`（`niu.exe`） | `7ec3ec04ce91bae64c23d7150e6b16574e9d91df8fcf0df997006e2b37bf2f1e` | 解包后同值，14545408 字节 | 一致 |
| `files` / `directories` | 158 / 35 | 解包后 158 文件 / 35 目录 | 一致 |
| `NIUBASH_MANIFEST_SHA256` | `e3765d439d5d873f50e910706e380ece9fa29d6349c02cf383cb54aeae4e4701` | 按 `{directories, files, sizes}` 规范 JSON 独立重算同值 | 一致 |

## 4. 交叉核对

| 来源 | 摘要 | 与 pin |
| --- | --- | --- |
| 仓库 pin（`niubash-payload-manifest.json`） | `da28cdc4…349b87` | 基准 |
| 本次从 pin URL 取回的归档 | `da28cdc4…349b87`（32931587 字节） | 一致 |
| GitHub REST 资产摘要 | `sha256:da28cdc4…349b87` | 一致 |
| 上游 `SHA256SUMS` 对应行 | `da28cdc4…349b87  niubash-v1.5.0-win-x64.tar.gz` | 一致 |
| 维护者主仓库既有副本 `…\dsh-ops-main\dist\downloads\niubash-v1.5.0-win-x64.tar.gz` | 32931587 字节，同 SHA-256 | 一致 |
| 既有工作树副本 `…\wt\w5-opsstatus\dist\downloads\niubash-v1.5.0-win-x64.tar.gz` | 32931587 字节，同 SHA-256 | 一致 |

## 5. 命令与结果

环境：Windows 10（10.0.19041），PowerShell 5.1，`curl 8.13.0`，Node `v24.22.1`；任务基线 `task/task-0108 @ 0d668cec`。

### 5.1 pin URL 可达性

```powershell
Invoke-WebRequest -Uri 'https://github.com/unixwin/niubash/releases/download/v1.5.0/niubash-v1.5.0-win-x64.tar.gz' -Method Head
# 200; Content-Length=32931587; Content-Type=application/octet-stream
# Last-Modified=Tue, 03 Nov 2026 09:13:30 GMT; ETag="0x8DF398ABA57DF3D"
```

### 5.2 取回与整体摘要

```powershell
$dir = 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0'
curl.exe -L --fail --retry 3 --retry-delay 2 -o "$dir\niubash-v1.5.0-win-x64.tar.gz.part" `
  'https://github.com/unixwin/niubash/releases/download/v1.5.0/niubash-v1.5.0-win-x64.tar.gz'
Move-Item "$dir\niubash-v1.5.0-win-x64.tar.gz.part" "$dir\niubash-v1.5.0-win-x64.tar.gz"
Get-FileHash "$dir\niubash-v1.5.0-win-x64.tar.gz" -Algorithm SHA256
# curl exit=0
# Bytes=32931587
# SHA256=da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87
```

### 5.3 上游 `SHA256SUMS` 对照

```powershell
Invoke-WebRequest 'https://github.com/unixwin/niubash/releases/download/v1.5.0/SHA256SUMS' -OutFile "$dir\SHA256SUMS"
Select-String -Path "$dir\SHA256SUMS" -Pattern 'niubash-v1\.5\.0-win-x64\.tar\.gz'
# da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87  niubash-v1.5.0-win-x64.tar.gz
```

### 5.4 成员级校验（158 文件 / 35 目录）

用系统 `tar` 解包到临时目录，再以仓库清单为唯一期望值，逐文件比对大小与 SHA-256、逐目录核对目录集合：

```powershell
$tmp = Join-Path $env:TEMP ('niubash-verify-' + [guid]::NewGuid().ToString('N').Substring(0,8))
tar.exe -xzf "$dir\niubash-v1.5.0-win-x64.tar.gz" -C $tmp       # exit 0
```

比对脚本（临时目录，不入库）读取 `src/cli/niubash-payload-manifest.json`，遍历解包树：

- 目录：每个实际目录必须在 `manifest.directories` 中；
- 文件：每个实际文件必须在 `manifest.files` 中，且 `lstat().size === manifest.sizes[name]`、SHA-256 `=== manifest.files[name]`；
- 完整性：`manifest.files` / `manifest.directories` 中的每一项都必须出现在解包树中；
- `niu.exe`：SHA-256 必须等于 `manifest.executableSha256`。

输出：

```json
{
  "filesChecked": 158,
  "dirsChecked": 35,
  "expectedFiles": 158,
  "expectedDirs": 35,
  "executableSha256": "7ec3ec04ce91bae64c23d7150e6b16574e9d91df8fcf0df997006e2b37bf2f1e",
  "mismatches": 0,
  "firstMismatches": []
}
```

抽检单文件解包同样通过：

```powershell
tar.exe -xzf "$dir\niubash-v1.5.0-win-x64.tar.gz" -C $tmp `
  'niubash-v1.5.0-win-x64/niu.exe' 'niubash-v1.5.0-win-x64/licenses/niubash/PROVENANCE.md'
# niu.exe                       14545408 字节  7ec3ec04ce91bae64c23d7150e6b16574e9d91df8fcf0df997006e2b37bf2f1e
# licenses/niubash/PROVENANCE.md      772 字节  6d6fd1cf3b52cab441ba54e07823c29f97d937bf625b3d6260a1e03b4546ec16
```

说明：抽检时若同时指定 `licenses/niubash/LICENSE`，`tar` 会报 `Hard-link target … does not exist`——该成员是指向包根 `LICENSE` 的硬链接，未一并解包时属预期行为；全量解包（§5.4 第一步）无此错误，`licenses/niubash/LICENSE` 的摘要也与清单一致（`c2adc50…71756`，1090 字节）。

### 5.5 既有本地副本核对

```powershell
Get-FileHash 'D:\DSH-Files-v2\03-应用项目\dsh-ops\dsh-ops-main\dist\downloads\niubash-v1.5.0-win-x64.tar.gz' -Algorithm SHA256
Get-FileHash 'D:\DSH-Files-v2\03-应用项目\dsh-ops\wt\w5-opsstatus\dist\downloads\niubash-v1.5.0-win-x64.tar.gz' -Algorithm SHA256
# 两份均为 32931587 字节、da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87
```

## 6. 证据文件清单（仓库外）

| 文件 | 用途 |
| --- | --- |
| `niubash-v1.5.0-win-x64.tar.gz` | 冻结归档本体（32931587 字节） |
| `SHA256SUMS` | 上游发布时的完整性清单原件，未修改 |
| `PROVENANCE.json` | 机器可读的 pin/上游/取回/核对/校验记录 |
| `README.md` | 目录用途与既有 `stage:niubash --offline` 用法 |

## 7. 局限与本轮未运行的检查

- **未运行** `npm run build`、`npm run stage:niubash`、`node scripts/verify-gate.mjs`：本 worktree 不含 `lib/` 与 `node_modules/`，构建/门禁复跑按任务书另立执行任务。本轮用“整体摘要 + 逐成员摘要 + 上游摘要三方一致”替代，未降低任何门禁要求。
- 成员级比对脚本是本轮临时编写的独立实现（未入库），只读清单与解包树；仓库自身的 `verifiedNiubashArchive()`/`verifyNiubashTree()` 会在真正 stage 时再校验一次，二者判据同源（同一份清单）。
- GitHub REST 在本机会话期间触发过匿名限流（60 次/小时）；`releases/latest`、`releases/tags/v1.5.0`、`tags`、`repos/unixwin/niubash` 均取到了 200 响应，未使用任何需要凭据的接口。
