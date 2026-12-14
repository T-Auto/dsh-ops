# TASK-0131 W-R5 载荷与环境裁定三件：结论与证据

TASK-0131 · W-R5 · 2026-12-14 · 基线 `main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385`。

本记录只覆盖 TASK-0126 §6 点名的 W-R5 三项：`niubash-consumer` 的 D-04（干净载荷受控复测 `awk` 路径）、`settings-wizard` 的 D-07（符号链接能力 + `failed`/`unavailable` 双方言断言）、`wsl-prepare-merge` 的 D-08（TEMP 盘符假设）。未改超时，未删除或弱化断言，未用 skip 掩盖失败，未重新下载载荷。

## 0. 结论摘要

| 项 | 结论 | 落点 | 实测 |
| --- | --- | --- | --- |
| **D-04** `niubash-consumer` 的 `awk` 127 | **豁免（不修）**：不是打包 / face / 载荷映射缺陷；受控干净载荷无法复现，0124 的 stderr 是“`gawk` 执行载荷不可用”的签名 | 不改代码；冻结载荷重新 stage 后复跑 | 两次干净复跑 `niubash-consumer` 均 exit 0，consumer 1/1、子套件 `niubash-security-host` 11/11；受控安装探针 `awk` 解析到 `prepared/winuxcmd/usr/bin/awk.exe` 并输出 `4`，exit 0 |
| **D-07a** 目录符号链接 `EPERM` | **书面豁免（待维护者批准）**：本机无授权通道；断言未动、未加 skip | 需维护者裁定（见决策清单） | `fs.symlinkSync(…, 'dir')` → `EPERM` / `-4048`；Developer Mode 值不存在；`HKLM` 写入 `Access is denied.`；中完整性、Administrators deny only、无 `SeCreateSymbolicLinkPrivilege` |
| **D-07b** `failed` / `unavailable` | **修**：恢复“读法缺失 = unavailable、读取抛错 = failed”的区分，并保留仅暴露 `getAll()` 宿主的可读性 | `src/adapter/dsh/tools-compat.ts`、`src/settings/wizard-actions.ts`、`test/settings-wizard.test.mjs` | 修复前 `settings-wizard` 2/17 失败；修复后 1/17（仅符号链接环境项），`settings-wizard-ui` 5/5；断言数与套件数未减 |
| **D-08** TEMP 盘符假设 | **修**：测试从临时根推导盘符顺序与 `/mnt/<drive>` 拼写，不再硬编码 `C:` 在前 | `test/wsl-prepare-merge.test.mjs` | 修复前 TEMP 在 D: 时 1/3 失败（期望 `['C:\\','D:\\']`，实际 `['D:\\','C:\\']`）；修复后 TEMP 在 D: 3/3、TEMP 在 C: 3/3 |

**需要维护者书面裁定的项**：D-04 的“免修结案”是否接受，D-07a 走授权还是豁免。清单见 [TASK-0131 W-R5 需维护者决策清单](TASK-0131-W-R5-需维护者决策清单.md)。

## 1. 环境与前提

| 项 | 值 |
| --- | --- |
| 工作树 | `D:\dsh-workstation\data\workstation\worktrees\TASK-0131` |
| 主机 | `desktop-ba60d6a`，Windows 10 家庭中文版 `10.0.19045`；账户 `desktop-ba60d6a\nicholas023` |
| Node / npm | `D:\nodejs\node-v24.22.3-win-x64\node.exe`（`v24.22.3`，满足 `engines.node`）/ npm `11.19.1` |
| 隔离变量 | `HOME`/`USERPROFILE` = `D:\dsh-workstation\data\workstation\temp\TASK-0131\home`；`TEMP`/`TMP` = 同目录 `tmp`（D:）；`npm_config_cache` = 同目录 `npm-cache`；`DSH_HOME` = 同目录 `dsh-home`；每个套件的独立 `DSH_HOME` 由 `test/run.mjs` 在 `TEMP` 下再建 |
| C: 对照 | 另用 `C:\Users\Nicholas023\AppData\Local\Temp\TASK-0131-c\{home,tmp,dsh-home}` 复跑 D-08，证明盘符无关 |
| 依赖 | `npm ci --ignore-scripts` exit 0（157 包）；`npm run typecheck` exit 0；`npm run build` exit 0 |
| 冻结归档 | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz`，32,931,587 字节，SHA-256 `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87`（与 `src/cli/niubash-payload-manifest.json` 的 `archiveSha256`/`archiveBytes` 相同） |
| 证据日志 | 任务 scratch（不在仓库内）：`D:\dsh-workstation\data\workstation\temp\TASK-0131\logs\` |

环境前提有两处不属于被测代码，但会影响首次运行，已在设置后复跑：

1. 任务 `TEMP` 目录默认只有 `Authenticated Users:(M)` 继承 ACE，`test/lib/harness.mjs` 的 `ownWindowsFixture()` 用 `icacls /setowner` 改 owner 时返回 `Access is denied.`（exit 5）。执行会话对任务 scratch 根 `D:\dsh-workstation\data\workstation\temp\TASK-0131` 显式授予当前用户 `(OI)(CI)F` 后恢复；未改仓库代码。
2. `niubash-consumer` 内部以 `npm install --offline` 安装打包产物，隔离 npm cache 需先有 `semver@7.8.6`。执行 `npm cache add semver@7.8.6`（exit 0）后复跑。首次失败是环境准备失败（`ENOTCACHED`），不是被测断言失败。

## 2. D-04：`niubash-consumer` 的 `awk` 127

### 2.1 0124 的首错

TASK-0124 的首错（`logs/bounded-niubash-consumer.log`）：

```text
FAIL external cat and awk resolve inside the reusable prepared payload
  AssertionError [ERR_ASSERTION]: {"exitCode":127,…,"stderr":{"text":"winuxcmd: command not found: awk\n",…}}
127 !== 0
  at test/niubash-security-host.test.mjs:188:18
```

同一检查在失败前已有 `resolved.awk` 命中 `/niubash-prepared.*winuxcmd.*awk/i` 的断言，说明 `winuxcmd/usr/bin/awk.exe` 当时**存在并可被 PATH 找到**；127 来自 `awk` 真正执行的那一步。TASK-0126 §5.2 在 rc.1 全量与单套复跑均转绿，但明确“不能据此解除 0124 的 D-04，需受控干净载荷环境重做对照”，本任务即做该对照。

### 2.2 受控干净载荷复测

步骤（全部退出码为 PowerShell 的 `$LASTEXITCODE`）：

```console
PS> npm run stage:niubash -- --archive <0108 冻结归档绝对路径> --offline
Niubash 1.5.0: …\runtime\win32-x64\niubash\niu.exe (verified …\dist\stage\niubash-win32-x64)
stage-exit=0

PS> node scripts/lib/build/niubash.mjs --check
Niubash complete payload verified
check-exit=0

PS> node test/run.mjs niubash-consumer        # 环境变量见 §1；DSH_OPS_NIUBASH_ARCHIVE 指向同一归档
=== niubash-consumer.test.mjs (258.74s)
  ok   external cat and awk resolve inside the reusable prepared payload
  …
dsh-ops niubash-security-host: all 11 checks passed
  ok   clean full-plugin pack consumer uses production prepare for repeated calls, scripts, Native/PTC and all three permission modes
dsh-ops niubash-consumer: all 1 checks passed
dsh-ops test: 1 suite(s) passed in 259s
runner-exit=0
```

复跑两次（重新 stage 前一次 52.05s、重新 stage 后一次 258.74s），两次都是 `all 11 checks passed` + `all 1 checks passed`、runner exit 0。日志：`logs/niubash-consumer-c-temp-run2.log`、`logs/niubash-consumer-clean-run2.log`。

干净载荷事实（`logs/payload-facts.log`）：

| 文件 | 字节 | SHA-256 | 与 pin 一致 |
| --- | ---: | --- | :---: |
| `niu.exe` | 14,545,408 | `7ec3ec04ce91bae64c23d7150e6b16574e9d91df8fcf0df997006e2b37bf2f1e` | 是 |
| `winuxcmd/usr/bin/awk.exe` | 4,647,424 | `c588a847bb94b06fc083315c92a6a3bd436e3b59915bc704a074b28ce6fcddb7` | 是 |
| `winuxcmd/opt/gawk/awk.exe` | 1,327,118 | `94bc65774abd383a97fa52ca32258bca076ec639aac0185b71e7ea05adbf9eb7` | 是 |
| `winuxcmd/usr/bin/winuxcmd.exe` | 4,647,424 | `c588a847bb94b06fc083315c92a6a3bd436e3b59915bc704a074b28ce6fcddb7` | 是 |

stage 后 `runtime/win32-x64/niubash`：159 个文件（158 个 pin 文件 + `provenance.json`）、35 个目录，`winuxcmd/dev` 不存在（干净重新 stage 会替换整个目标树）。

### 2.3 打包消费者里的 `awk` 路径

为记录“打包 → 安装 → 生产准备”后的确切 `awk` 路径，单独复现 consumer 的安装链（`logs/d04-consumer-awk-probe.log`、`logs/d04-installed-awk-probe.log`）：

```console
PS> npm pack --json --pack-destination <scratch>\consumer-probe
# tarball 1188 个 entry，含 runtime/win32-x64/niubash/winuxcmd/usr/bin/awk.exe
#                           与 runtime/win32-x64/niubash/winuxcmd/opt/gawk/{awk.exe,gawk.exe,5 个 DLL}
pack-exit=0
PS> npm install --ignore-scripts --offline --no-audit --no-fund --package-lock=false <tarball> --prefix <scratch>\consumer
added 2 packages in 10s
install-exit=0
```

用安装产物自己的 `lib/niubash/runtime.js` 走生产 `prepareNiubash()`（DSH_HOME 在任务 scratch 内）：

```text
installed=…\consumer\node_modules\dsh-ops
source_verify=…\runtime\win32-x64\niubash\niu.exe
source_awk=…\winuxcmd\usr\bin\awk.exe exists=true bytes=4647424
source_gawk=…\winuxcmd\opt\gawk\awk.exe exists=true bytes=1327118
prepared=…\host-home\dsh-ops\shells\niubash-prepared\e3765d439d5d873f50e910706e380ece9fa29d6349c02cf383cb54aeae4e4701\niu.exe
prepared_awk.exe=…\winuxcmd\usr\bin\awk.exe exists=true bytes=4647424
prepared_gawk_dir_files=7
run_stdout="awk is /d/…/niubash-prepared/e3765d43…/winuxcmd/usr/bin/awk.exe\n4\n"
run_exit=0
run_stderr=""
```

即：`awk` 解析到准备树里的 `winuxcmd/usr/bin/awk.exe`，同一脚本里的 `printf '3\n' | awk '{print $1+1}'` 输出 `4`，exit 0。

### 2.4 故障签名对照（用于解释 0124，不作为修复）

在任务 scratch 的载荷副本上做受控删除，运行同一 `awk` 脚本（`logs` 中的交互记录；不改仓库）：

| 载荷状态 | stderr / 退出码 |
| --- | --- |
| 完整 | 输出 `4`，exit 0 |
| 删除 `winuxcmd/usr/bin/awk.exe`（`opt/gawk` 保留） | `awk: command not found`，exit 127 |
| 保留 `usr/bin/awk.exe`，删除 `winuxcmd/opt/gawk` | **`winuxcmd: command not found: awk`，exit 127**（与 0124 stderr 逐字相同） |
| 保留全部 exe，删除 `opt/gawk/libgmp-10.dll` | exit `-1073741515`（`STATUS_DLL_NOT_FOUND`），无该文案 |

0124 的 stderr 与“`awk.exe` 存在、`gawk` 执行载荷不可用”的状态逐字一致；而 `stage:niubash`、`checkNiubashTarball`、`verifyNiubashTree` 与 `inspectPreparedNiubash` 都会校验完整 pin 清单（`opt/gawk` 7 个文件在清单内），干净载荷的打包/安装/准备探针也全部通过。

### 2.5 结论与残余风险

- **结论：D-04 免修（不成立为打包 / face / 载荷映射缺陷）。** 没有证据支持修改 `NIUBASH_FACES`、`stage:niubash`、打包清单或测试期望；受控干净载荷两轮复跑与安装后 `awk` 路径探针均通过。
- **残余风险**：0124 当时的 prepared 载荷目录未被保留，无法证明是“删除/隔离/运行期不可用”中的哪一种；若维护者要求绝对闭环，应要求下一次全量出现同文案时**先归档 prepared 树与杀软事件**再清理。该残余风险不改变“干净冻结载荷可发布”的结论。
- 本项未改任何测试断言、载荷清单、face 列表或超时。

## 3. D-07：符号链接能力与 `failed` / `unavailable`

### 3.1 符号链接能力检测（本机）

证据：`logs/symlink-capability-probe.log`。

| 探针 | 命令 | 结果 |
| --- | --- | --- |
| 账户 | `whoami` | `desktop-ba60d6a\nicholas023` |
| 令牌特权 | `whoami /priv` | 仅 `SeShutdownPrivilege`、`SeChangeNotifyPrivilege`、`SeUndockPrivilege`、`SeIncreaseWorkingSetPrivilege`、`SeTimeZonePrivilege`；**无 `SeCreateSymbolicLinkPrivilege`** |
| 组 / 完整性 | `whoami /groups` | `BUILTIN\Administrators` = `Group used for deny only`；`Mandatory Label\Medium Mandatory Level`（`S-1-16-8192`） |
| Developer Mode | `reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock" /v AllowDevelopmentWithoutDevLicense` | `ERROR: The system was unable to find the specified registry key or value.`，exit 1（值不存在） |
| 授权尝试 | `reg add "HKLM\…\AppModelUnlock" /v AllowDevelopmentWithoutDevLicense /t REG_DWORD /d 1 /f` | `ERROR: Access is denied.`，exit 1 |
| 授权尝试后状态 | 同上的 `reg query` | 仍 exit 1（值仍未写入；机器状态未改变） |
| 链接求值策略 | `fsutil behavior query SymlinkEvaluation` | `Local to local symbolic links are enabled.`，exit 0（策略不拦，拦的是进程特权） |
| Node 真实探针 | `fs.symlinkSync(target, link, 'dir')`（与 `settings-wizard.test.mjs:212` 同 API） | `SYMLINK_FAIL code=EPERM errno=-4048`，探针进程 exit 0 |

结论：**本执行会话无法授权符号链接能力**。`Developer Mode` 是机器级 `HKLM` 值，`SeCreateSymbolicLinkPrivilege` 需要管理员在本地安全策略/提升会话中授予（方法与可逆性见 [TASK-0109](TASK-0109-符号链接能力检测与授权记录.md) §5）；本会话没有可用的 UAC 桌面同意通道，审批提示在本会话也被禁用。没有用 junction、`note:` skip 或改测试来替代该检查。

### 3.2 `failed` / `unavailable` 双方言断言

**修复前（基线）实测**：`node test/run.mjs settings-wizard` → `settings-wizard.test.mjs` **2 of 17 failed**，首错：

```text
FAIL registry failures stop the wizard before a model call
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  + actual - expected
  + 'unavailable'
  - 'failed'
  at test/settings-wizard.test.mjs:43:12
```

同日 `settings-wizard-ui.test.mjs` 5/5 通过。

**根因**（`git log` 对照）：

1. 官方 #1152 移植（`aa5a70f3`）的 `wizardDefinitions()` 直接调用读法，异常由调用方捕获并返回 `failed`；`{ getAll() { throw } }` 这种只暴露 `getAll()` 的宿主会被当作可读并抛错。
2. 双方言迁移 `4eaa6eff` 把它改成 `try { toolCatalog(registry) } catch { return undefined }`，并把 `undefined` 一律报 `unavailable`；同时 `toolCatalog()` 在 legacy 分支只认 `definitions()`，不再接受只暴露 `getAll()` 的宿主。结果：**读取抛错被吞成“没有读法”**，`failed` 永远不会出现，官方测试的断言随之回归。
3. `test/settings-wizard.test.mjs` 只覆盖一个 `failed` 形状（只含 `getAll()` 的注册表），双方言分支（legacy `definitions()`、alpha.3 `registrations.getAll()`、0.3 `setHosts()+getAll()`）没有等价的失败断言。

**修复**：

| 文件 | 改动 |
| --- | --- |
| `src/adapter/dsh/tools-compat.ts` | `missingRead()` 打上内部 `unique symbol` 标记；新增 `isMissingToolReader()`；`toolCatalog()` 在 legacy 分支保留 `getAll()` 回退（恢复 #1152 接受的目录读法），无读法仍抛 `missingRead('definitions() or getAll()')` |
| `src/settings/wizard-actions.ts` | 删除 `wizardDefinitions()` 的吞错；`executeRun()` 只在 `isMissingToolReader(error)` 时返回 `unavailable`，其余异常返回 `failed`；不再把 `undefined` 当“无读法” |
| `test/settings-wizard.test.mjs` | 同一检查扩展为 5 个注册表形状：`{}` → `unavailable`；`getAll()` 抛错、`definitions()` 抛错、alpha.3 `registrations.getAll()` 抛错、0.3 `setHosts()+getAll()` 抛错 → 全部 `failed`；仍断言 `/registry/` 文案与 `llm.calls.length === 0` |

**修复后实测**：

```text
settings-wizard.test.mjs  1 of 17 check(s) failed   （仅剩符号链接 EPERM，见 §3.1）
settings-wizard-ui.test.mjs  all 5 checks passed
```

- 套件数、检查数不变（17 + 5）；新增的是同一检查内的双方言断言，没有删除或放宽任何期望。
- 反向验证：上述 4 个 `failed` 形状在基线实现里都会走 `catch → undefined → unavailable`，因此修复被回退时该检查会重新失败。
- 相关回归：`wizard-parse` 7/7、`settings-client` 3/3、`settings-runtime` 14/14 均 exit 0。

### 3.3 D-07 的裁定

- **D-07b：修（已落盘）**，不依赖口头的“双方言共同”豁免。
- **D-07a：书面豁免（待维护者批准）**。本机无法完成授权；断言 `a symlinked directory cannot carry the write outside the DSH home` 原样保留，套件在该环境仍为 16/17（符号链接项失败），没有按通过计。授权后应得到 `SYMLINK_OK` 与 `settings-wizard` 17/17（TASK-0109 §5 的验收判据）。

## 4. D-08：`wsl-prepare-merge` 的 TEMP 盘符假设

### 4.1 基线首错

TEMP 在 D:、任务临时根也在 D: 时：

```text
FAIL WSL read preparation is one fixed positional-parameter shell call plus the worker (#576)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  [
+   'D:\\',
    'C:\\',
-   'D:\\',
    'D:\\…\wsl-prepare-merge-…\runtime\linux-x64\dsh-ops-worker'
  ]
  at test/wsl-prepare-merge.test.mjs:97:12
```

`wsl-prepare-merge.test.mjs` **1 of 3 failed**。

### 4.2 根因

`src/execution/wsl-worker.ts` 的 `tryWslRead()` 按 `paths = [payload, ...deny_roots, ...write_roots]` 的引入顺序生成 `driveRoots`；payload 在 D: 时顺序就是 `D:`、`C:`（去重）。旧测试把期望写死为 `['C:\\','D:\\', payload]`、把 `payloadLinux` 写死为 `/mnt/c/...`，只在临时根恰好位于 C: 时成立。产品顺序是确定且合理的（payload 优先、deny roots 随后），不是产品缺陷。

### 4.3 修复

只改测试夹具，不改产品：

| 夹具 | 修复 |
| --- | --- |
| `denyRoots` | 提为常量，`attemptWith()` 与期望推导共用同一组 deny roots |
| `mountedPath(file)` | 从真实路径解析盘符与相对路径，拼出该路径的 `/mnt/<drive>/...` 拼写；不是驱动器盘符时明确报错 |
| `expectedDriveRoots(...files)` | 按“payload 在前、deny roots 随后、去重、盘符大写”的**产品规则**推导期望顺序，不再写死 `C:` 在前 |
| `preparedOutput(...)` | 按同一顺序生成准备脚本的映射行与 digest 行 |
| 断言 | `assert.deepEqual(prepare.argv.slice(8), [...roots, payload])` 仍是**精确** deepEqual；脚本“不含盘符”的断言由只查 `C:` 扩展为逐个检查实际出现的每个盘符；`prepare.argv[7] === 'dsh-ops'`、worker 路径、映射后的 deny roots、`/project` 全部保留 |

### 4.4 修复后实测

| TEMP 位置 | 结果 |
| --- | --- |
| D:（任务 scratch `temp\TASK-0131\tmp`） | `wsl-prepare-merge: all 3 checks passed`，runner exit 0 |
| C:（`…\AppData\Local\Temp\TASK-0131-c\tmp`） | `wsl-prepare-merge: all 3 checks passed`，runner exit 0 |

三个检查的数量不变（3），另外两个检查（digest 不匹配回退、准备脚本失败回退）未改断言。

## 5. 改动与验证清单

### 5.1 代码 / 测试改动

```text
src/adapter/dsh/tools-compat.ts   | 24 +++++++++++++--
src/settings/wizard-actions.ts    | 18 +++++------
test/settings-wizard.test.mjs     | 12 +++++++-
test/wsl-prepare-merge.test.mjs   | 66 ++++++++++++++++++++++++++++-------------
```

`docs/CHANGELOG.md` 增加一对中英文条目（向导错误分类）。`lib/`、`runtime/`、`node_modules/` 均由 `.gitignore` 覆盖，不入库。

### 5.2 验证命令

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm ci --ignore-scripts` | 0 | 157 包 |
| `npm run typecheck` | 0 | 无输出 |
| `npm run build` | 0 | 12 browser modules / 18 capabilities / 60 assets |
| `node scripts/check-file-size.mjs` | 0 | 913 个代码文件，最长 996 行 |
| `node scripts/lib/build/niubash.mjs --check` | 0 | `Niubash complete payload verified` |
| `node test/run.mjs settings-wizard`（修复后，D: TEMP） | 1 | `settings-wizard` 16/17（仅符号链接 EPERM）、`settings-wizard-ui` 5/5 |
| `node test/run.mjs wsl-prepare-merge`（修复后，D: TEMP） | 0 | `all 3 checks passed` |
| `node test/run.mjs wsl-prepare-merge`（修复后，C: TEMP） | 0 | `all 3 checks passed` |
| `node test/run.mjs niubash-consumer`（干净载荷，D: TEMP） | 0 | consumer 1/1、`niubash-security-host` 11/11（两次） |
| `node test/run.mjs wizard-parse` | 0 | `all 7 checks passed` |
| `node test/run.mjs settings-client` | 0 | `all 3 checks passed` |
| `node test/run.mjs settings-runtime` | 0 | `all 14 checks passed` |
| `node test/run.mjs tools-contract-compat` | 0 | `all 4 checks passed` |
| `node scripts/validate-manifest.mjs` | 0 | `all 105 checks passed` |

### 5.3 边界

- 未改任何超时；未设置 `DSH_OPS_ALLOW_SKIPS`；未用 skip 代替失败。
- 未改 `test/settings-wizard.test.mjs` 的符号链接用例；未用 junction 替代。
- 未改 `NIUBASH_FACES`、`niubash-payload-manifest.json`、`scripts/lib/build/niubash.mjs` 或 `stage` 校验；未重新下载载荷（只使用 0108 冻结归档）。
- 未重跑 0.2.3-alpha.2 全量树；D-08 的修复对象是测试夹具，`tryWslRead()` 的产品代码未改，测试不依赖宿主方言；D-07b 的双方言分支已在当前 rc.1 树上用 5 种注册表形状覆盖。
- 未合并、未 push、未改动任务书；`git status` 只应有本任务的文件。

## 6. 证据索引

| 证据 | 路径（任务 scratch，不在仓库内） |
| --- | --- |
| 干净 stage / 校验 | `logs/stage-niubash-clean.log`、`logs/stage-niubash-clean-check.log` |
| 载荷事实 | `logs/payload-facts.log` |
| consumer 干净复跑（两次） | `logs/niubash-consumer-c-temp-run2.log`、`logs/niubash-consumer-clean-run2.log` |
| 打包 / 安装 / 生产准备 awk 探针 | `logs/d04-consumer-awk-probe.log`、`logs/d04-installed-awk-probe.log` |
| 符号链接能力 | `logs/symlink-capability-probe.log` |
| settings-wizard 基线 / 修复后 | `logs/settings-wizard-baseline-d-temp.log`、`logs/settings-wizard-after-d-temp.log`、`logs/settings-wizard-after-c-temp.log` |
| wsl-prepare-merge 基线 / 修复后 | `logs/wsl-prepare-merge-baseline-d-temp.log`、`logs/wsl-prepare-merge-after-d-temp.log`、`logs/wsl-prepare-merge-after-c-temp.log` |
| 静态门禁 | `logs/typecheck-fix.log`、`logs/build-fix.log` |
