# TASK-0146 rc.1 签收门禁复跑：红面回到已登记集合

> 任务：TASK-0146 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0146`（分支 `task/task-0146`）｜ 基线：`main @ f2625346f3aba44df0fe020bb7889bd818242157`（`Merge TASK-0145: 重做 ptc-cost-accounts 四账本夹具前置读法解除 B1`，与任务书基线逐字一致）。
>
> 本报告只记录**实际执行**的命令、退出码、逐套状态与对照。本任务**未改源码、测试、断言与超时**，不合并、不 push。全部运行在 D 盘短根任务专属隔离环境内（§2）；alpha.3 两套按 TASK-0143 口径经 `DSH_OPS_EXCLUDE_SUITES` 登记排除并在日志留痕（§3.3）。
>
> **判定口径**：skip 不计通过；到期限按失败登记；门禁结论以脚本自身退出码为准；已登记红面（TASK-0129 五套 W-R3 书面豁免 + TASK-0143 `settings-wizard` 环境限制）逐套逐检查数对照，**登记之外出现即按预期外失败处理**。

## 0. 结论摘要

| # | 结论 | 依据 |
| ---: | --- | --- |
| 1 | 门禁为红：`node scripts/verify-gate.mjs --skip-install` 退出 **1**，总耗时 **354.5s**（15:24:02 → 15:29:56）；第 9 步 `full suite verification` 红：**`6 of 306 suite(s) failed, 6 skipped in 286s`**，脚本按设计短路，尾 4 步未执行（§3.4）。 | §3.2、§3.4 |
| 2 | 逐套计数：**294 PASS + 6 FAIL + 4 SKIP = 304** 行；**306 = 304 + 2 登记排除**；**0 TIMEOUT**。 | §4、[per-suite JSON](TASK-0146-per-suite.json) |
| 3 | **实际红面恰好是 6 项已登记集合，逐套检查数、首错锚点全部对得上**：`modes` 8/12、`mount` 53/54、`native-guidance` 3/4、`publication-reentry-rows` 9/10、`tool-change-scopes` 0/1、`settings-wizard` 16/17。**0 个预期外失败**。 | §5 |
| 4 | skip 集合与登记/平台限制完全一致：4 个平台/外部检出允许 skip（`linux-attributes`、`linux-shell`、`tui-host`、`tui-native`）+ 2 个登记排除（`alpha3-tools-compat`、`alpha3-publication-compat`，不执行、不计通过）。无未知 skip。 | §6 |
| 5 | **B1 已解除**：`ptc-cost-accounts` **2/2 通过**（36.51s，日志 `dsh-ops ptc-cost-accounts: all 2 checks passed`）。TASK-0144 §6 的唯一阻断项（夹具前置读法与 #961 遮罩的交接）随 TASK-0145 的夹具重做关闭。 | §7 |
| 6 | 环境配方有效性复核：TASK-0142 的三套历史环境失败全部通过（`niubash-preparation` 18/18、`niubash-workspace-mode` 1/1、`niubash-consumer` 1/1），`external-discovery`（TASK-0141）7/7；`permissions` 64.55s、`niubash-consumer` 41.33s、`niubash-payload-integration` 54.35s 均在 300s 预算内，无到期限。 | §4 |
| 7 | **签收结论：rc.1 门禁红面 = 6 项已登记集合，无预期外失败，按 TASK-0143 口径满足签收条件（签收通过）。** 门禁脚本本身仍退出 1，因为登记项按失败计、从不计通过；「门禁全绿」不是 rc.1 的签收条件。 | §8 |
| 8 | 零改动：`git diff --stat` 为空；306 个套件文件、断言与超时均未动；本任务仓库内只新增本报告与逐套 JSON/CSV。 | §10 |

## 1. 基线与源码身份

| 项 | 值 | 复核命令 |
| --- | --- | --- |
| HEAD | `f2625346f3aba44df0fe020bb7889bd818242157`（`task/task-0146`） | `git rev-parse HEAD`、`git rev-parse --abbrev-ref HEAD` |
| 基线一致性 | 与任务书基线 `f2625346…` **完全相同**（非其后代） | 同上 |
| `native` 树对象 | `6e88a2fca624780a49af20e42f501af56aeef3a8`（与 TASK-0138/0144 相同） | `git rev-parse 'HEAD:native'` |
| `native/Cargo.lock` | SHA-256 `C4CBCB66014BFD473D4FE8527518F78A65EDE0F661DD2AD3EEB26C2E2D2BE0F3` | `Get-FileHash … -Algorithm SHA256` |
| `package-lock.json` | SHA-256 `719CCCC18A49A631C3A3372FA1739C7E3E380E60CC82407D2AFB0F618499F417` | 同上 |
| 包 / crate 版本 | `dsh-ops@0.5.7`；`dsh-ops-core 0.5.4` | `package.json`、`native/Cargo.toml` |
| 宿主依赖 | `@deepseek-ai/dsh-*@0.3.0-rc.1`（`engines.dsh`：`0.3.0-alpha.1 \|\| 0.3.0-rc.1`） | `package.json` |
| 套件清单 | **306** 个 `test/*.test.mjs`；`scripts/verify-gate.mjs` 的 `EXPECTED_SUITES` 同源 | `(Get-ChildItem test -Filter *.test.mjs).Count` |
| 门禁口径常量 | `EXCLUDED_SUITES = ['alpha3-tools-compat', 'alpha3-publication-compat']`（`scripts/verify-gate.mjs:115`，交给 runner 处 `:275`） | `Select-String` |
| 工具链 | Node `v24.22.3`、npm `11.19.1`、`cargo 1.97.1 (c980f4866 2026-06-30)`、`rustc 1.97.1 (8bab26f4f 2026-07-14)` | `logs\baseline.txt` |

基线身份证据：`D:\dsh-t-0146\logs\baseline.txt`（含 `git_status_porcelain=0`）。

## 2. 隔离环境配方与红线

任务根：`D:\dsh-t-0146`（**13 字符**）。所有可写目标都在任务根内。**只给环境变量 `HOME` 赋值，从未给 PowerShell 自动变量 `$HOME`/`$home` 赋值**（配方与 TASK-0138/0142/0144 一致）。建根后按 TASK-0142 记录授予当前账号完全控制一次（测试夹具会用 `icacls /setowner` 认领临时根）：

```powershell
icacls D:\dsh-t-0146 /grant "$($env:USERNAME):(OI)(CI)F" /T /C /Q   # exit 0（Successfully processed 7302 files）
```

| 变量 | 实测值（运行前由 `scripts\env.ps1` 打印并校验） | 说明 |
| --- | --- | --- |
| `HOME` | `D:\dsh-t-0146\home` | 仅环境变量；未赋值 `$HOME` |
| `USERPROFILE` | `D:\dsh-t-0146\home` | 不写真实用户目录 |
| `TEMP` / `TMP` / `TMPDIR` | `D:\dsh-t-0146\tmp`（17 字符） | runner 自选 `…\tmp\dsh-ops-test-b4e26379`（39 字符） |
| `DSH_HOME` | `D:\dsh-t-0146\dsh-home` | 直接命令使用；套件由 runner 每套另建 |
| `CARGO_HOME` | `D:\dsh-t-0146\cargo` | 从 TASK-0144 任务根复制（同一 1.97.1 manifest 安装，未下载、未污染全局） |
| `RUSTUP_HOME` | `D:\dsh-t-0146\rustup` | 同上 |
| `npm_config_cache` | `D:\dsh-t-0146\npm-cache` | 隔离缓存；准备后 340 项 / 227,279,710 B |
| `DSH_OPS_TEST_BASH` | `D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe` | 与 `src/shells/pins.ts` 一致（Bash IPC 步骤使用） |
| `DSH_OPS_NIUBASH_ARCHIVE` | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` | 只读复用，不下载 |
| `DSH_OPS_VCVARS64` | `D:\VS2022BT\VC\Auxiliary\Build\vcvars64.bat` | Legacy Windows IPC 构建 |
| `DSH_OPS_TEST_JOBS` | `16` | runner 16 worker |
| `DSH_OPS_SUITE_TIMEOUT_MS` | **未设置** | 门禁对套件步骤用自身默认 `300000`，未延长 |
| `DSH_OPS_EXCLUDE_SUITES` | **未设置**（环境侧） | 门禁按 `EXCLUDED_SUITES` 常量自己交给 runner，单一来源 |
| PATH 前置 | `D:\dsh-t-0146\cargo\bin`、`D:\nodejs\node-v24.22.3-win-x64` | Node `v24.22.3` 满足 `engines.node ^24.22.3` |

| 守卫项 | 结果 |
| --- | --- |
| 环境变量校验 | `scripts\env.ps1` 对 `HOME`、`USERPROFILE`、`TEMP`、`TMP`、`TMPDIR`、`DSH_HOME`、`CARGO_HOME`、`RUSTUP_HOME`、`npm_config_cache` 逐个断言：**必须**位于 `D:\dsh-t-0146` 之下且不得位于用户目录，否则抛错；实测值全部通过（本会话命令输出） |
| 递归删除 | 本任务**未执行任何递归删除**；临时根、缓存、工具链、日志均保留供验收 |
| 仓库内产物 | `node_modules/`、`lib/`、`runtime/`、`native/target/`、`dist/` 均为 `.gitignore` 覆盖的构建产物；`git status` 不含它们 |

## 3. 命令与退出码

### 3.1 准备（`--skip-install` 的前置条件）

| # | 命令（cwd = 工作树，隔离环境已加载） | 退出码 | 关键结果 / 日志 |
| ---: | --- | :---: | --- |
| 1 | `npm ci --ignore-scripts --registry=https://registry.npmjs.org` | **0** | `added 157 packages`（22s）；`logs\npm-ci.log` |
| 2 | `npm cache add semver@7.8.6 --registry=https://registry.npmjs.org` | **0** | `niubash-consumer` 离线安装所需的 packument 元数据；缓存 340 项 / 227,279,710 B |

### 3.2 完整发布门禁（任务书指定的唯一权威命令）

```text
node scripts/verify-gate.mjs --skip-install
```

退出 **1**，总耗时 **354.5s**（`2026-12-14T15:24:02.41+08:00` → `15:29:56.90+08:00`）；套件步骤自身 286s。脚本在第一个失败步骤短路，已执行步骤：

| 步骤（脚本标题） | 退出码 | 关键输出 |
| --- | :---: | --- |
| `versions` | 0 | `v24.22.3` |
| `cargo version` | 0 | `cargo 1.97.1 (c980f4866 2026-06-30)` |
| `install locked dependencies` | — | `(skipped: node_modules is present; pass --skip-install to make this explicit)`（不计步骤） |
| `build the plugin` | 0 | `bundled 12 browser modules (115607 bytes)`、`generated PTC declarations for 18 capabilities (124326 bytes)`、`compiled src/ to lib/ and copied 60 assets` |
| `native worker unit tests` | 0 | 27 个 `test result:` 段，**698 passed / 0 failed / 1 ignored** |
| `build and stage the native worker` | 0 | `toolchain: cargo 1.97.1`；`win32-x64: 4171776 bytes, sha256 e0eaf480a32e85c3616bdc395eb7c919f2be18f061c66d3aa42bcbc2e5a1e597`；`Validated 1 native runtime(s)` |
| `stage complete frozen Niubash payload` | 0 | `Niubash 1.5.0: …\runtime\win32-x64\niubash\niu.exe (verified …\dist\stage\niubash-win32-x64)` |
| `Legacy Windows IPC payloads` | 0 | `npm run build:bash-ipc`：`Built and staged Windows Bash IPC compatibility proxies.` |
| `manifest contract` | 0 | `validate-manifest: all 108 checks passed` |
| **`full suite verification`** | **1** | `dsh-ops test: 6 of 306 suite(s) failed, 6 skipped in 286s` |
| `staged runtime closure` / `pack` / `unpack` / `packed runtime closure` | 未执行（短路） | 见 §3.4 |

runner 头两行（可复核临时根与独占套件、登记排除计数）：

```text
dsh-ops test: 304 suites, 2 registered exclusion(s), 16 worker(s); temp root D:\dsh-t-0146\tmp\dsh-ops-test-b4e26379
dsh-ops test: exclusive suites run afterwards: permissions, niubash-consumer, niubash-faces-consistency
```

### 3.3 排除留痕（TASK-0143 口径）

日志原文（`verify-gate.log:1233-1234`）：

```text
--- alpha3-publication-compat.test.mjs skipped (registered exclusion: outside the supported host surface, TASK-0143)
--- alpha3-tools-compat.test.mjs skipped (registered exclusion: outside the supported host surface, TASK-0143)
```

两套**没有**任何 `=== <suite> (` 执行块（`^=== alpha3` 命中 0 行），文件仍在盘（306 个套件文件含这两套），不计通过。完整日志：`D:\dsh-t-0146\logs\verify-gate.log`（928,246 B）。

### 3.4 因短路而跳过的门禁尾步骤

`verify-gate.mjs` 在第一个失败步骤短路，因此 `staged runtime closure`、`pack the release artifact`、`unpack the release artifact`、`packed runtime closure` 本轮**未执行**。任务书指定的命令与范围不包含补跑这 4 步（TASK-0144 曾以同一命令行补跑并全部 exit 0）；本轮按实际执行如实登记，**不声称它们通过**，也不以补跑替代整体结论。

### 3.5 逐套证据文件、取数规则与对账

| 文件（随本任务提交） | 内容 |
| --- | --- |
| [TASK-0146-per-suite.json](TASK-0146-per-suite.json) | 304 行逐套数据：`suite`、`status`、`checks`、`checks_source`、`checks_note`（仅无汇总行时出现）、`duration_s`、`exit_code`、`marker`、`failures`（首错原文）；顶层另有 `gate` 块（命令、退出码、起止时间、runner 头/汇总行、登记排除原文、环境变量实测值、基线身份、预期/实际红集、`zeroChange`、尾步骤未执行原因）与 `counts` 计数块 |
| [TASK-0146-per-suite.csv](TASK-0146-per-suite.csv) | 同数据的 CSV 视图：`suite,status,checks,duration_s,exit_code,failures,checks_note`（其余列与 JSON 逐格相同） |

**取数规则**（与 TASK-0144 v2 相同，已固化在 JSON `rule` 中）：块边界为 `=== <file>.test.mjs (<秒>s)` 表头到下一条表头；`status` 由 runner 标记与块内汇总行判定（timeout→TIMEOUT、skipped→SKIP、`exited N≠0` 或失败汇总→FAIL）；`checks` 取块内**最后一条**套件汇总行（识别 `all N checks passed`、`X of Y check(s) failed`、`PASS <label>: N checks` 三种形状），避免把内嵌子套件读数当成本套读数；无汇总行时留空并注明，不臆造。本轮共 6 行留空：4 个 skip 套件（`linux-attributes`、`linux-shell`、`tui-host`、`tui-native`）+ 2 个通过但无标准汇总行的套件（`ptc`、`consumer-identity`，均以 exit 0 判 PASS）。

**可复核对账（本次实际执行，均 exit 0）**

```powershell
node D:\dsh-t-0146\scripts\parse-gate-log.mjs logs\verify-gate.log <json> <csv>
node D:\dsh-t-0146\scripts\verify-per-suite.mjs logs\verify-gate.log docs\TASK-0146-per-suite.json docs\TASK-0146-per-suite.csv
node D:\dsh-t-0146\scripts\check-redset.mjs docs\TASK-0146-per-suite.json logs\verify-gate.log
```

`verify-per-suite.mjs` 独立重算 `checks` 并与 JSON 比对、校验 `checks_source` 与 `status` 自洽、比对 CSV 与 JSON 逐格相等、并与 runner 汇总行对账（`306 = 304 行 + 2 登记排除`、`6 skipped = 4 允许 skip + 2 登记排除`、`294 passed = 306 − 6 failed − 6 skipped`、两套登记排除只以 `--- … skipped (registered exclusion …)` 出现且无执行块）。结果（`logs\verify-per-suite.log`）：

```text
runner summary: 6 of 306 failed, 6 skipped in 286s; registered exclusions: alpha3-publication-compat, alpha3-tools-compat
rows: 304 (PASS 294, FAIL 6, SKIP 4, TIMEOUT 0); checks filled 298, blank 6
JSON/CSV row problems: 0
JSON/log row problems: 0
summary-line problems: 0
per-suite JSON/CSV/log agree
```

`check-redset.mjs` 把红/skip 集合与 6 项已登记集合逐套比对（`logs\check-redset.log`）：

```text
rows=304 PASS=294 FAIL=6 SKIP=4
red set: modes 8/12, mount 53/54, native-guidance 3/4, publication-reentry-rows 9/10, settings-wizard 16/17, tool-change-scopes 0/1
skip set: linux-attributes, linux-shell, tui-host, tui-native
registered exclusions (not executed): alpha3-tools-compat, alpha3-publication-compat
problems: 0
actual red/skip set matches the registered set
```

解析器/校验器位于任务根 `D:\dsh-t-0146\scripts\`（不入库；规则已固化在 JSON `rule` 与本节，可据日志重放）。

## 4. 全量结果

- 套件总数 **306**；执行 **304**（2 套登记排除不执行）；16 worker；套件步骤 **286s**。
- **294 通过 / 6 失败 / 6 跳过 / 0 到期限**（skip 不计通过）。
- 最慢 10 套（runner 原文）：`file-operations` 144.66s、`bash-ipc` 118.60s、`modes` 100.23s（登记红）、`native-result` 85.36s、`file-metadata` 82.58s、`niubash-security-host` 68.26s、`permissions` 64.55s、`context-read-dedup` 58.89s、`bash-ipc-roots` 56.96s、`niubash-payload-integration` 54.35s。
- **无 TIMEOUT**：所有套件在 300s 预算内完成；`check-redset.mjs` 对 ≥300s 的行单独断言，命中 0。
- 环境配方复核：`niubash-preparation` 18/18、`niubash-workspace-mode` 1/1、`niubash-consumer` 1/1（内嵌 `niubash-security-host` 11/11 另计）全部通过；`external-discovery` 7/7。

## 5. 红面与预期红集逐套对照

预期红集（任务书）：`modes`、`tool-change-scopes`、`native-guidance`、`publication-reentry-rows`、`mount`（TASK-0129 五套 W-R3 书面豁免）+ `settings-wizard`（TASK-0143 环境限制）。逐套对照：

| 套件 | 本轮读数 | 首错锚点（日志原文截断） | 预期登记 | 一致 |
| --- | --- | --- | --- | :---: |
| `modes` | **8/12**，100.23s | `FAIL mode-standard publishes resident OPS tools only for its preset and hides its official counterparts` → `AssertionError: conditional counterpart retains official visibility`（TASK-0129 `:131`）；另三处 30s `waiting for {,cordis ,standard }mode applied` | W-R3 豁免 1，登记值 8/12 | ✅ |
| `mount` | **53/54**，22.44s | `FAIL PTC batch/result mount only in pure PTC scopes and withdraw on presentation teardown` → `Error: timed out after 5000 ms waiting for ops_batch, ops_result`（TASK-0129 `:92`） | W-R3 豁免 5，登记值 53/54 | ✅ |
| `native-guidance` | **3/4**，3.03s | `FAIL Native guidance follows readiness, dynamic publication, hiding and mode changes` → `AssertionError: The expression evaluated to a falsy value`（TASK-0129 `:76`） | W-R3 豁免 3，登记值 3/4 | ✅ |
| `publication-reentry-rows` | **9/10**，9.25s | `FAIL replacements controller recovers owed publication and teardown without another host event` → 缺 `registry publication recovered` 的 falsy 断言（TASK-0129 `:95`） | W-R3 豁免 4，登记值 9/10 | ✅ |
| `tool-change-scopes` | **0/1**，5.05s | `FAIL a host-attributed tools/change probes only the named scope…` → `AssertionError: only an actual resolve pays its admission probe`（`0 !== 1`，TASK-0129 `:75`） | W-R3 豁免 2，登记值 0/1 | ✅ |
| `settings-wizard` | **16/17**，1.14s | `FAIL a symlinked directory cannot carry the write outside the DSH home` → `Error: EPERM: operation not permitted, symlink …` | 环境限制（TASK-0143 §2），登记值 16/17 | ✅ |
| — | **其它 298 行** | 无 FAIL/TIMEOUT；`ptc-cost-accounts` 2/2 通过（§7） | 不在预期红集 | ✅ 无预期外失败 |

登记值来源：[TASK-0143 §2.1/§3.2](TASK-0143-rc.1发布门禁口径.md)、[TASK-0129 §3.2.1](TASK-0129-W-R3-修复记录.md)。断言、超时、检查数均未被本任务改动（§10）。

## 6. skip 逐项解释

| 套件 | 输出原文 | 类别 | 解释 |
| --- | --- | --- | --- |
| `alpha3-tools-compat` | `--- … skipped (registered exclusion: outside the supported host surface, TASK-0143)` | 登记排除 | 维护者 2026-12-14 裁决：`0.2.3-alpha.3` 及 0.3.0 以前不在支持面；文件保留、断言未动，**不计通过** |
| `alpha3-publication-compat` | 同上 | 登记排除 | 同上 |
| `linux-attributes` | `--- linux-attributes.test.mjs skipped`（POSIX-only 概念） | 平台合法 | 在 `ALLOWED_SKIPS`（win32-x64） |
| `linux-shell` | `--- linux-shell.test.mjs skipped`（POSIX bash 阶梯主体） | 平台合法 | 同上 |
| `tui-host` | `--- tui-host.test.mjs skipped`（`set DSH_OPS_TUI_ROOT …`） | 外部检出 | `EXTERNAL_SUITE_DEPS`：本机无该检出，允许 skip |
| `tui-native` | `--- tui-native.test.mjs skipped`（`set DSH_OPS_TUI_ROOT and DSH_OPS_TUI_WORKER …`） | 外部检出 | 同上 |

runner 汇总 `6 skipped` 与上述逐项完全对应，无第 7 项；`check-redset.mjs` 对 skip 集合做了逐项断言（仅允许上述 4 套）。

## 7. B1 修复验证：`ptc-cost-accounts`

TASK-0144 §6 的唯一阻断项 B1（`ptc-cost-accounts` 前置读法在 #961 遮罩下读不到 official）由 TASK-0145 重做夹具解除。本轮门禁读数：

```text
=== ptc-cost-accounts.test.mjs (36.51s)
dsh-ops ptc-cost-accounts: all 2 checks passed
```

- 逐套证据：`ptc-cost-accounts` → `PASS`、`2/2`、`exit_code` 空、`failures` 空（[per-suite JSON](TASK-0146-per-suite.json)）。
- 与 TASK-0144 对照：该套从「1/2 红、预期外失败」变为「2/2 绿」；其两个检查（四账本口径与「absent provider → unmeasurable，不静默通过」）均保留，断言、超时未动。
- 结论：**B1 关闭，门禁红面回到 6 项已登记集合**。

## 8. 签收结论

**结论：rc.1 按 TASK-0143 口径签收通过。**

| 判定项 | 本轮事实 | 判定 |
| --- | --- | :---: |
| 红面 = 6 项已登记集合 | 实际 6 套，逐套检查数与首错锚点完全一致（§5） | ✅ |
| 预期外失败 | 0 套（`check-redset.mjs` `problems: 0`） | ✅ |
| 红面外是否无 TIMEOUT | 0 TIMEOUT（runner 286s 完成；≥300s 行 0） | ✅ |
| skip 是否全部可解释 | 4 平台/外部检出允许 skip + 2 登记排除，无未知 skip（§6） | ✅ |
| B1 阻断项 | 已解除，`ptc-cost-accounts` 2/2（§7） | ✅ |
| 源码/测试/断言/超时零改动 | `git diff --stat` 为空，306 套件文件与基线同（§10） | ✅ |
| 环境隔离 | 全部可写路径在 `D:\dsh-t-0146` 内，未指向用户目录（§2） | ✅ |
| 门禁脚本退出码 | **1**（登记项按失败计；这是登记口径的预期结果，不是签收阻断） | ⚠️ 登记事实 |

签收条件不是「门禁全绿」，而是「**红面 = 已登记集合，且无预期外失败**」；本轮两项均成立，故 rc.1 可按 TASK-0143 口径签收。

**发布说明必须同时列出（不记为通过）**：

1. 6 项已登记红面：`modes` 8/12、`tool-change-scopes` 0/1、`native-guidance` 3/4、`publication-reentry-rows` 9/10、`mount` 53/54（TASK-0129 五套 W-R3 书面豁免）+ `settings-wizard` 16/17（TASK-0143 环境限制：需要 `SeCreateSymbolicLinkPrivilege` 或 Developer Mode，启用后重跑达 17/17 即解除）。
2. 2 套 alpha.3 派生的执行清单排除（TASK-0143）：rc.1 门禁对 alpha.3 方言行为**没有任何执行证据**；文件与断言保留，撤销条件见 TASK-0143 §1.5。
3. 说明门禁退出码为 1 的原因（上述登记项），避免把「绿」误读为「发布就绪」。

## 9. 可复核性

### 9.1 复跑命令（隔离环境脚本 `D:\dsh-t-0146\scripts\env.ps1` 已载入）

```powershell
node scripts/verify-gate.mjs --skip-install          # 权威门禁；本轮 exit 1，354.5s

# 逐套证据重导与对账（只读日志，不改测试）
node D:\dsh-t-0146\scripts\parse-gate-log.mjs logs\verify-gate.log <json> <csv>
node D:\dsh-t-0146\scripts\verify-per-suite.mjs logs\verify-gate.log docs\TASK-0146-per-suite.json docs\TASK-0146-per-suite.csv
node D:\dsh-t-0146\scripts\check-redset.mjs docs\TASK-0146-per-suite.json logs\verify-gate.log
```

### 9.2 证据位置

| 项 | 位置 |
| --- | --- |
| 门禁完整日志（928,246 B，含逐套输出与 runner 汇总） | `D:\dsh-t-0146\logs\verify-gate.log` |
| 门禁计时/退出码 | `…\logs\verify-gate.meta.txt`（`duration_s=354.5 exit=1 …`） |
| 门禁命令与环境前言 | `…\logs\verify-gate.preamble.txt` |
| 基线身份（HEAD/lock 哈希/套件数/工具链） | `…\logs\baseline.txt` |
| 准备步骤 | `…\logs\npm-ci.log` |
| 逐套导出与对账输出 | `…\logs\parse-gate-log.log`、`…\logs\verify-per-suite.log`、`…\logs\check-redset.log` |
| 逐套 JSON/CSV | 仓库 [TASK-0146-per-suite.json](TASK-0146-per-suite.json)、[TASK-0146-per-suite.csv](TASK-0146-per-suite.csv) |
| 环境脚本与证据工具（不入库） | `D:\dsh-t-0146\scripts\env.ps1`、`run-gate.ps1`、`baseline.ps1`、`parse-gate-log.mjs`、`verify-per-suite.mjs`、`check-redset.mjs`、`assemble-per-suite.mjs`；meta 块 `D:\dsh-t-0146\state\gate-meta.json` |

## 10. 零改动与边界

- 仓库内仅新增本报告与逐套 JSON/CSV；`src/`、`test/`、`scripts/`、`native/`、依赖、断言与超时**零改动**：`git diff --stat` 为空（`docs` 新文件为 untracked 后提交）。
- **306** 个 `test/*.test.mjs` 与基线同；`git rev-parse 'HEAD:native'` = `6e88a2fc…`（同基线）；两个锁文件 SHA-256 同基线。
- 未合并、未 push；任务根（日志、缓存、工具链、临时根）与构建产物保留供验收复核。
- 本任务未对任务根外路径做任何删除或写入。

## 11. 未执行项与边界

| 项 | 状态 | 理由 |
| --- | --- | --- |
| 补跑门禁尾 4 步（staged runtime closure / pack / unpack / packed runtime closure） | 未执行 | 门禁短路；任务书命令与范围只要求 `node scripts/verify-gate.mjs --skip-install`，补跑属 TASK-0144 的附加证据，本任务不将其计为通过 |
| 修复 6 项已登记红面 | 未执行 | 任务书与 TASK-0143/TASK-0129 明确禁止改断言/超时；仍按失败计 |
| 以 `--keep-going` 或 `--json` 复跑门禁 | 未执行 | 任务书命令为 `--skip-install` |
| `npm run verify` / `typecheck` / `check:size` / `verify:release` | 未执行 | 不在 `verify-gate` 步骤内，且本任务不改源码 |
| 提权/Developer Mode 下复跑 `settings-wizard` | 未执行 | 环境能力决策；本轮按 TASK-0143 登记为环境限制（16/17） |
| 递归删除任务根或临时根 | 未执行 | 保留证据 |
