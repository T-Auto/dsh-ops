# TASK-0110 Niubash 冻结载荷 stage 执行与归档校验记录

TASK-0110 · B0.3 · 2026-12-13 · 基线 `main @ 734c94011e3b34bf6d1f435e91c594ebd7abf15e`。

本记录只覆盖 B0.3 的供应链输入：按 [TASK-0108 provenance](TASK-0108-Niubash-v1.5.0-provenance.md) 记录的归档路径取用 Niubash v1.5.0 冻结归档，重算摘要，并以 `--offline` 执行 `stage:niubash`。4 套发布门禁的复跑结果与归因更新见 [TASK-0110-4套发布门禁复跑与归因更新.md](TASK-0110-4套发布门禁复跑与归因更新.md)。

## 0. 结论摘要

| 项 | 结果 |
| --- | --- |
| 归档路径 | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` |
| 归档字节数 / SHA-256 | `32931587` / `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` |
| 与 0108 provenance 对照 | 路径、字节数、SHA-256 **全部一致**（上游 `SHA256SUMS` 同值） |
| stage 命令 | `npm run stage:niubash -- --archive "<归档绝对路径>" --offline` |
| stage 退出码 | **0**，输出 `Niubash 1.5.0: …\niub.exe (verified …\dist\stage\niubash-win32-x64)` |
| 独立复核 | `node scripts/lib/build/niubash.mjs --check` 退出 **0**，输出 `Niubash complete payload verified` |
| 落盘产物 | `runtime/win32-x64/niubash`：158 个清单文件 + 1 份 `provenance.json` 收据，35 个目录；`niu.exe` 14545408 字节，SHA-256 与 pin 一致 |
| 网络 | 全程离线（`--offline`），**未重新下载**，未改用其他版本或空目录 |

## 1. 环境

| 项 | 值 |
| --- | --- |
| 任务 worktree | `D:\dsh-workstation\data\workstation\worktrees\TASK-0110` |
| 分支 | `task/task-0110`（基线 `734c94011e3b34bf6d1f435e91c594ebd7abf15e`，未合并、未 push） |
| 包版本 | `dsh-ops@0.5.7` |
| OS | Microsoft Windows NT 10.0.19045.0（Windows 10） |
| Node / npm | `v24.22.3`（`D:\nodejs\node-v24.22.3-win-x64`）/ `11.19.1` |
| 依赖安装 | `npm ci --ignore-scripts` → `added 157 packages`，退出码 **0** |
| 插件构建 | `npm run build` → `compiled src/ to lib/ and copied 60 assets`，退出码 **0** |

说明：worktree 默认 PATH 的 `node` 是 `v24.22.1`，低于 `engines.node = ^24.22.3 || >=26.13.1`。本轮 stage、复核与 4 套门禁复跑统一把 `v24.22.3` 放到 PATH 首位；最终一次 `npm run build`（stage 的前置，`stage:niubash` 从 `lib/` 导入校验器）也在 `v24.22.3` 下完成，退出码 0。运行期只消费 `lib/` 的编译产物，构建产物不入 git。

## 2. 供应链输入与摘要重算

归档来自 0108 记录，未重新在线获取：

```powershell
$archive = 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz'
Get-Item $archive | Select-Object FullName, Length
# FullName : D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz
# Length   : 32931587

Get-FileHash $archive -Algorithm SHA256
# Algorithm : SHA256
# Hash      : DA28CDC4E2E87F777EE0EAE71386276F9C6A0ED135C1E2BAAD943ACD8D349B87
# 与期望值（小写）比较：match=True

Select-String -Path 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0\SHA256SUMS' `
  -Pattern 'niubash-v1\.5\.0-win-x64\.tar\.gz'
# da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87  niubash-v1.5.0-win-x64.tar.gz
```

同目录机器可读记录 `PROVENANCE.json` 的 `asset.sha256` 同为 `da28cdc4…349b87`，`asset.bytes` 为 `32931587`。

### 2.1 与 0108 记录逐字段对照

| 字段 | 0108 provenance | 本次实测 | 结果 |
| --- | --- | --- | --- |
| 绝对路径 | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` | 同路径 | 一致 |
| 字节数 | `32931587` | `32931587` | 一致 |
| SHA-256 | `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` | 同值 | 一致 |
| 上游 `SHA256SUMS` 对应行 | 同值 | 同值 | 一致 |
| `PROVENANCE.json` 的 `asset` 段 | 同值 / 同字节数 | 同值 / 同字节数 | 一致 |

## 3. stage 执行与退出码

命令形式与仓库脚本一致（`stage:niubash` → `node scripts/lib/build/niubash.mjs`，参数 `--archive`、`--offline`）：

```powershell
$nodeDir = 'D:\nodejs\node-v24.22.3-win-x64'
$env:PATH = "$nodeDir;$env:PATH"
$archive = 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz'
npm run stage:niubash -- --archive "$archive" --offline
```

实际输出（退出码 **0**）：

```text
> dsh-ops@0.5.7 stage:niubash
> node scripts/lib/build/niubash.mjs --archive D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz --offline

Niubash 1.5.0: D:\dsh-workstation\data\workstation\worktrees\TASK-0110\runtime\win32-x64\niubash\niu.exe (verified D:\dsh-workstation\data\workstation\worktrees\TASK-0110\dist\stage\niubash-win32-x64)
```

判定依据：`stageNiubashArchive()` 先把归档整体字节与编译期 pin 比对（字节数 + SHA-256），再用仓库自带的严格 tar 读取器逐成员比对清单（文件摘要、大小、目录集合），写入收据 `provenance.json`，先在同级暂存目录内整树复核，复核通过后才重命名到目标位置；`--offline` 下归档缺失会直接报错，不会走下载分支。因此退出码 0 同时说明**归档摘要、成员清单、目录集合与落盘树**四层都通过。

## 4. 独立复核

stage 之后再跑一次只读复核（不写入）：

```powershell
node scripts/lib/build/niubash.mjs --check
# Niubash complete payload verified
# 退出码：0
```

落盘树实测：

| 项 | 实测 | 期望（pin / 0108） | 结果 |
| --- | --- | --- | --- |
| 清单文件数 | 158 | 158 | 一致 |
| 目录数 | 35 | 35 | 一致 |
| 另加收据 | `provenance.json`（stage 写入的本机收据，非清单成员） | 允许（`verifyNiubashTree` 显式跳过） | 符合 |
| `niu.exe` 大小 | 14545408 | 14545408 | 一致 |
| `niu.exe` SHA-256 | `7ec3ec04ce91bae64c23d7150e6b16574e9d91df8fcf0df997006e2b37bf2f1e` | 同值 | 一致 |
| `NIUBASH_MANIFEST_SHA256`（编译期重算） | `e3765d439d5d873f50e910706e380ece9fa29d6349c02cf383cb54aeae4e4701` | 同值 | 一致 |
| pin 字段 | `upstreamVersion 1.5.0`、`archiveBytes 32931587`、`archiveSha256 da28cdc4…349b87`、`executableSha256 7ec3ec04…bf2f1e` | 与 0108 §3 同值 | 一致 |

## 5. 判定

1. B0.3 的供应链输入已用 0108 冻结归档在**离线**下复现，`stage:niubash` 退出码 0，未触网。
2. 归档摘要与 0108 provenance 记录一致，落盘树通过仓库自身的完整复核，可作为 4 套发布门禁的真实输入。
3. 本步骤未改任何源码、测试、门禁断言或超时；`runtime/`、`dist/` 均为 gitignore 的本地产物，归档本体不入 git。

## 6. 复现命令

```powershell
$nodeDir = 'D:\nodejs\node-v24.22.3-win-x64'
$env:PATH = "$nodeDir;$env:PATH"
npm ci --ignore-scripts
npm run build
$archive = 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz'
Get-FileHash $archive -Algorithm SHA256   # 期望 da28cdc4…349b87
npm run stage:niubash -- --archive "$archive" --offline   # 期望退出码 0
node scripts/lib/build/niubash.mjs --check                # 期望退出码 0
```
