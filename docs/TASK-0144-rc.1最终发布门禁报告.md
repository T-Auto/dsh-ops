# TASK-0144 rc.1 最终发布门禁全量复跑与发布结论

> 任务：TASK-0144 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0144`（分支 `task/task-0144`）｜ 基线：`main @ a92f3dc89046d94ae2eff26ebf6b2fe04b423b89`（`Merge TASK-0143: 落地 rc.1 门禁口径…`，与任务书基线逐字一致）。
>
> 本报告只记录**实际执行**的命令、退出码、逐套状态与对照；本任务**未改源码、测试、断言、超时**，不合并、不 push。全部运行在 D 盘短根任务专属隔离环境内（§2），排除项按 TASK-0143 口径经 `DSH_OPS_EXCLUDE_SUITES` 登记并在日志留痕（§3.2、§7）。
>
> **判定口径**：skip 不计通过；到期限按失败登记；门禁结论以脚本自身退出码为准，不以补跑尾步骤替代整体结论；已登记红面（TASK-0143）单独逐项对照，登记之外一律按失败处理。
>
> **返工修订（第 2 版）**：第 1 轮验收指出提交的逐套 JSON/CSV 与门禁日志不一致——`niubash-consumer` 的 `checks` 记为 `11/11`（实为它以内嵌子进程运行的 `niubash-security-host` 的读数，本套自身是 `1/1`），`download-guard-detect` / `download-guard-policy` 的 `checks` 却因汇总行格式不同留空。本版按日志重新导出逐套证据：取数改为「块内**最后一条**套件汇总行」，三种汇总行格式都识别，无汇总行的套件留空并注明（不臆造），并新增 JSON↔CSV↔日志的可复核对账（§3.4）。**门禁运行、红集与发布结论未变，未重跑门禁**；本次只改逐套证据的导出与说明。

## 0. 结论摘要

| # | 结论 | 依据 |
| ---: | --- | --- |
| 1 | **门禁为红**：`node scripts/verify-gate.mjs --skip-install` 退出 **1**，总耗时 **367.7s**；第 9 步 `full suite verification` 红：**`7 of 306 suite(s) failed, 6 skipped in 298s`**，脚本按设计短路，尾 4 步未执行（已按同一命令行补跑，全部退出 **0**）。 | §3.2、§3.3 |
| 2 | 逐套计数：**293 PASS + 7 FAIL + 6 SKIP = 306**；**0 TIMEOUT**。6 个 skip = 4 个平台/外部检出允许 skip（`linux-attributes`、`linux-shell`、`tui-host`、`tui-native`）+ 2 个已登记排除（`alpha3-tools-compat`、`alpha3-publication-compat`，不执行、不计通过）。 | §4、[per-suite JSON](TASK-0144-per-suite.json) |
| 3 | 7 套失败中 **6 套与预期红集逐项一致**（TASK-0129 五套 W-R3 书面豁免 + TASK-0143 登记的 `settings-wizard` 环境限制）：检查数与首错锚点全部对得上，含 `modes` 8/12、`mount` 53/54、`native-guidance` 3/4、`publication-reentry-rows` 9/10、`tool-change-scopes` 0/1、`settings-wizard` 16/17。 | §5 |
| 4 | **1 套预期外失败**：`ptc-cost-accounts`（1/2，`test/ptc-cost-accounts.test.mjs:219`）。确定性失败（门禁 1/2；单套复跑 2 次均 1/2），非环境、非并发抖动；根因是 TASK-0139 已记录的交接点——W-R3 #961 遮罩从 `registered()` 移除被替换 official，而该夹具用 `lookupOf`（→ `registered()`）断言「official provider mounted」。见 §6。 | §6 |
| 5 | 与 TASK-0138 同门禁口径对照：**39 套转绿、0 套新红、7 套仍红**，skip 集合 4 套不变；两套 alpha.3 从「执行并按失败计」变为「登记排除、不执行」。| §8 |
| 6 | 环境配方有效性复核：3 套历史路径长度/npm 冷缓存失败（`niubash-preparation` 18/18、`niubash-workspace-mode` 1/1、`niubash-consumer` 1/1 含 `niubash-security-host` 11/11）全部通过；`external-discovery`（TASK-0141 修复项）7/7 通过；`release-tar-modes` 55.09s、`permissions` 64.13s、`niubash-payload-integration` 59.77s 均在 300s 预算内，无到期限。 | §4、§8 |
| 7 | **发布结论**：rc.1 **不能按「门禁全绿」发布**；唯一未登记阻断项是 **B1 = `ptc-cost-accounts` 夹具前置读法重做（§6.4）**。其余 6 项按 TASK-0143 已登记口径读取（**不记为通过**）。处置路径见 §9。 | §9 |
| 8 | 零改动：`git status` 干净（本报告提交前 `git diff --stat` 为空），306 个套件文件、断言与超时均未动；无 push、无合并。 | §10.3 |

## 1. 基线与源码身份

| 项 | 值 | 复核命令 |
| --- | --- | --- |
| HEAD | `a92f3dc89046d94ae2eff26ebf6b2fe04b423b89`（`task/task-0144`） | `git rev-parse HEAD`、`git rev-parse --abbrev-ref HEAD` |
| 基线一致性 | 与任务书基线 `a92f3dc89046d94ae2eff26ebf6b2fe04b423b89` **完全相同**（非其后代） | 同上 |
| `native` 树对象 | `6e88a2fca624780a49af20e42f501af56aeef3a8`（与 TASK-0138 相同） | `git rev-parse 'HEAD:native'` |
| `native/Cargo.lock` | SHA-256 `C4CBCB66014BFD473D4FE8527518F78A65EDE0F661DD2AD3EEB26C2E2D2BE0F3` | `Get-FileHash … -Algorithm SHA256` |
| `package-lock.json` | SHA-256 `719CCCC18A49A631C3A3372FA1739C7E3E380E60CC82407D2AFB0F618499F417` | 同上 |
| 包 / crate 版本 | `dsh-ops@0.5.7`；`dsh-ops-core 0.5.4` | `package.json`、`native/Cargo.toml` |
| 宿主依赖 | `@deepseek-ai/dsh-*@0.3.0-rc.1`（`engines.dsh`：`0.3.0-alpha.1 || 0.3.0-rc.1`） | `package.json` |
| 套件清单 | **306** 个 `test/*.test.mjs`；`scripts/verify-gate.mjs` 的 `EXPECTED_SUITES` 同源 | `(Get-ChildItem test -Filter *.test.mjs).Count` |
| 门禁口径常量 | `EXCLUDED_SUITES = ['alpha3-tools-compat', 'alpha3-publication-compat']`（`scripts/verify-gate.mjs:115`，经 `DSH_OPS_EXCLUDE_SUITES` 交 runner，`:275`） | `Select-String` |

## 2. 隔离环境配方与红线

任务根：`D:\dsh-t-0144`（**13 字符**）。所有可写目标都在任务根内；`src/`、`test/`、`scripts/` 与依赖版本零改动。**只给环境变量 `HOME` 赋值，从未给 PowerShell 自动变量 `$HOME`/`$home` 赋值**（本配方的 `$env:HOME = …\home` 与 TASK-0138 一致）。

建根后按 TASK-0142 记录授予当前账号完全控制一次（测试夹具会用 `icacls /setowner` 认领临时根）：

```powershell
icacls D:\dsh-t-0144 /grant "$($env:USERNAME):(OI)(CI)F" /T /C /Q   # exit 0（Successfully processed 12 files）
```

| 变量 | 实测值（运行前由 `scripts\env.ps1` 打印并校验） | 说明 |
| --- | --- | --- |
| `HOME` | `D:\dsh-t-0144\home` | 仅环境变量；未赋值 `$HOME` |
| `USERPROFILE` | `D:\dsh-t-0144\home` | 不写真实用户目录 |
| `TEMP` / `TMP` / `TMPDIR` | `D:\dsh-t-0144\tmp`（17 字符） | runner 自选 `…\tmp\dsh-ops-test-a51abb33`（39 字符） |
| `DSH_HOME` | `D:\dsh-t-0144\dsh-home` | 直接命令使用；套件由 runner 每套另建 |
| `CARGO_HOME` | `D:\dsh-t-0144\cargo` | 从 TASK-0138 任务根复制（同一 1.97.1 manifest 安装，未下载、未污染全局） |
| `RUSTUP_HOME` | `D:\dsh-t-0144\rustup` | 同上 |
| `npm_config_cache` | `D:\dsh-t-0144\npm-cache` | 隔离缓存；预热后 863 项 / 40.4 MB |
| `DSH_OPS_TEST_BASH` | `D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe` | SHA-256 `6CC575E9112EFE6253B6A6999C12AA0240CB3F511AEDA3480AE026EDC0DC5280`（与 `src/shells/pins.ts` 一致） |
| `DSH_OPS_NIUBASH_ARCHIVE` | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz` | 32,931,587 B，SHA-256 `DA28CDC4E2E87F777EE0EAE71386276F9C6A0ED135C1E2BAAD943ACD8D349B87`（只读复用，不下载） |
| `DSH_OPS_VCVARS64` | `D:\VS2022BT\VC\Auxiliary\Build\vcvars64.bat` | Bash IPC 构建 |
| `DSH_OPS_TEST_JOBS` | `16` | runner 16 worker |
| `DSH_OPS_SUITE_TIMEOUT_MS` | **未设置** | 门禁对套件步骤用自身默认 `300000`，未延长 |
| `DSH_OPS_TEST_NIUBASH` | **未设置** | 门禁自己从 staged 树推导 |
| `DSH_OPS_EXCLUDE_SUITES` | **未设置**（环境侧） | 门禁按 `EXCLUDED_SUITES` 常量自己交给 runner，单一来源 |
| PATH 前置 | `D:\dsh-t-0144\cargo\bin`、`D:\nodejs\node-v24.22.3-win-x64` | Node `v24.22.3` 满足 `engines.node ^24.22.3` |

工具链 provenance：`cargo 1.97.1 (c980f4866 2026-06-30)`、`rustc 1.97.1 (8bab26f4f 2026-07-14)`，与 `native/rust-toolchain.toml` 的 `channel = "1.97.1"` 一致。

| 守卫项 | 结果 |
| --- | --- |
| 环境变量校验 | `scripts\env.ps1` 对 `HOME`、`USERPROFILE`、`TEMP`、`TMP`、`TMPDIR`、`DSH_HOME`、`CARGO_HOME`、`RUSTUP_HOME`、`npm_config_cache` 逐个断言：**必须**位于 `D:\dsh-t-0144` 之下且不得位于 `C:\Users\Nicholas023`，否则抛错；实测值全部通过（`logs\env-check.log`） |
| 递归删除 | 本任务**未执行任何递归删除**（临时根、缓存、工具链、pack 目录均保留供验收） |
| 仓库内产物 | `node_modules/`、`lib/`、`runtime/`、`native/target/`、`dist/` 均为 `.gitignore` 覆盖的构建产物；`git status` 不含它们 |

## 3. 命令与退出码

### 3.1 准备（`--skip-install` 的前置条件）

| # | 命令（cwd = 工作树，隔离环境已加载） | 退出码 | 关键结果 / 日志 |
| ---: | --- | :---: | --- |
| 1 | `npm ci --ignore-scripts --registry=https://registry.npmjs.org` | **0** | `added 157 packages in 22s`（22.3s）；`logs\npm-ci.log` |
| 2 | `npm cache add semver@7.8.6 --registry=https://registry.npmjs.org` | **0** | 2.5s；缓存 863 项 / 40.4 MB（`niubash-consumer` 离线安装所需的 packument 元数据）；`logs\npm-cache-add-semver.log` |

### 3.2 完整发布门禁（任务书指定的唯一权威命令）

```text
node scripts/verify-gate.mjs --skip-install
```

退出 **1**，总耗时 **367.7s**（`2026-12-14T13:59:33.30+08:00` → `14:05:41.04+08:00`）；套件步骤自身 298s。脚本在第一个失败步骤短路，已执行步骤：

| 步骤（脚本标题） | 退出码 | 关键输出 |
| --- | :---: | --- |
| `versions` | 0 | `v24.22.3` |
| `cargo version` | 0 | `cargo 1.97.1 (c980f4866 2026-06-30)` |
| `install locked dependencies` | — | `(skipped: node_modules is present; pass --skip-install to make this explicit)`（不计步骤） |
| `build the plugin` | 0 | `bundled 12 browser modules (115607 bytes)`、`generated PTC declarations for 18 capabilities (124326 bytes)`、`compiled src/ to lib/ and copied 60 assets` |
| `native worker unit tests` | 0 | 27 个 `test result:` 段，**698 passed / 0 failed / 1 ignored** |
| `build and stage the native worker` | 0 | `toolchain: cargo 1.97.1`；`win32-x64: 4171776 bytes, sha256 7f3e18ac8976e79e70b96accf6955373e1d92ab5941d75129f376285e3997e30`；`Validated 1 native runtime(s)` |
| `stage complete frozen Niubash payload` | 0 | `Niubash 1.5.0: …\runtime\win32-x64\niubash\niu.exe (verified …\dist\stage\niubash-win32-x64)` |
| `Legacy Windows IPC payloads` | 0 | `npm run build:bash-ipc`（vcvars64 + 固定 Bash）：`Built and staged Windows Bash IPC compatibility proxies.` |
| `manifest contract` | 0 | `validate-manifest: all 108 checks passed`（门禁下限 59） |
| **`full suite verification`** | **1** | `dsh-ops test: 7 of 306 suite(s) failed, 6 skipped in 298s` |
| `staged runtime closure` | 未执行（短路） | 见 §3.3 |
| `pack the release artifact` | 未执行（短路） | 见 §3.3 |
| `unpack the release artifact` | 未执行（短路） | 见 §3.3 |
| `packed runtime closure` | 未执行（短路） | 见 §3.3 |

runner 头两行（可复核临时根与独占套件、登记排除计数）：

```text
dsh-ops test: 304 suites, 2 registered exclusion(s), 16 worker(s); temp root D:\dsh-t-0144\tmp\dsh-ops-test-a51abb33
dsh-ops test: exclusive suites run afterwards: permissions, niubash-consumer, niubash-faces-consistency
```

**排除留痕**（TASK-0143 口径，`scripts/verify-gate.mjs:115/:275`，日志原文）：

```text
--- alpha3-publication-compat.test.mjs skipped (registered exclusion: outside the supported host surface, TASK-0143)
--- alpha3-tools-compat.test.mjs skipped (registered exclusion: outside the supported host surface, TASK-0143)
```

两套**没有**任何 `=== <suite> (…)` 执行块（`Select-String '^=== alpha3'` 命中 0 行），文件仍在盘（306 个套件文件含这两套）。完整日志：`D:\dsh-t-0144\logs\verify-gate.log`（924,678 B）。

说明：`--json` 未加，且即便加也不会打印——套件步骤红时脚本在 `run()` 内按设计短路（`--keep-going` 不是本任务命令）；因此机器可读一致性以 runner 汇总行与逐套 JSON/CSV 交叉校验（§4、§10）。

### 3.3 因短路而补跑的门禁尾步骤（同一命令行，不延长超时）

| 步骤 | 命令 | 退出码 | 输出 |
| --- | --- | :---: | --- |
| staged runtime closure | `node bin/native-runtime.mjs check --platform win32-x64` | **0** | `win32-x64: 4171776 bytes, sha256 7f3e18ac…`；`Validated 1 native runtime(s)` |
| pack the release artifact | `npm pack --pack-destination D:\dsh-t-0144\pack` | **0** | `dsh-ops-0.5.7.tgz`，65,949,565 B，SHA-256 `3AB57B098F98290AF3FBCB15658A05F3355C653D323D0661213734FAB7795289`；`package size: 65.9 MB` / `unpacked size: 127.1 MB` / `total files: 1214` |
| unpack the release artifact | `tar -xzf dsh-ops-0.5.7.tgz`（cwd = pack 目录） | **0** | 解包成功 |
| packed runtime closure | `node bin/native-runtime.mjs check --root D:\dsh-t-0144\pack\package --platform win32-x64` | **0** | 同哈希 `7f3e18ac…`；`Validated 1 native runtime(s)` |

日志：`D:\dsh-t-0144\logs\verify-gate-tail.log`（`all_exit_codes=0,0,0,0`）。**说明**：尾 4 步转绿不改变 `verify-gate` 的整体退出码 **1**。

### 3.4 逐套证据文件与取数口径（第 2 版，修正第 1 轮验收缺陷）

| 文件（已随本任务提交） | 内容 |
| --- | --- |
| [TASK-0144-per-suite.json](TASK-0144-per-suite.json) | 304 行逐套数据：`suite`、`status`、`checks`、`checks_source`（该计数取自日志的哪一行原文）、`checks_note`（仅无汇总行时出现）、`duration_s`、`exit_code`、`marker`、`failures`（首错原文）；另有 `gate` 元数据（命令、退出码、耗时、runner 汇总行/头行、登记排除、取数规则、计数对账）与 `verification` 对账块（worker 日志自检输出、独立复跑对照） |
| [TASK-0144-per-suite.csv](TASK-0144-per-suite.csv) | 同数据的 CSV 视图：`suite,status,checks,duration_s,exit_code,failures,checks_note`（第 7 列承载取数说明，其余列与 JSON 逐格相同） |

**取数规则（v2，已写入 JSON `gate.checksRule`）**

1. 套件块的边界是 `=== <file>.test.mjs (<秒>s)` 表头到下一条表头。
2. `status`：runner 标记含 timeout/deadline → `TIMEOUT`；标记 `skipped` → `SKIP`；标记 `exited N≠0` 或块内汇总为失败行 → `FAIL`；否则 `PASS`（marker 为 null 且无失败汇总）。
3. `checks` 取块内**最后一条**套件汇总行，绝不取第一条；识别三种形状：`dsh-ops <label>: all N checks passed` → `N/N`；`dsh-ops <label>: X of Y check(s) failed` → `(Y−X)/Y`；`PASS <label>: N checks` → `N/N`。取「最后一条」是因为套件可以把另一个套件当子进程内嵌运行：`niubash-consumer` 的块里先出现子套件 `niubash-security-host: all 11 checks passed`（`verify-gate.log:5466`），本套自己的汇总在最后（`:5470` `all 1 checks passed`）。
4. 块内没有可识别汇总行时，`checks` 留空并写 `checks_note`，**不臆造**。本轮共 6 行留空：4 个 skip 套件（`linux-attributes`、`linux-shell`、`tui-host`、`tui-native`，注明「skipped suite: no checks ran」）+ 2 个通过但无标准汇总行的套件（`ptc` 的块只打印 `ok: …` 自由行，`consumer-identity` 的块为空；两者均以 exit 0 判 PASS，`checks` 留空并注明）。

**第 1 轮缺陷与修正（同一日志重导，未重跑门禁）**

| 套件 | 第 1 版 `checks` | 第 2 版 `checks` | 日志依据 |
| --- | --- | --- | --- |
| `niubash-consumer` | `11/11`（错：取了块内第一条汇总，实为内嵌 `niubash-security-host` 的读数） | **`1/1`** | `verify-gate.log:5466` 子套件 `all 11 checks passed`；`:5470` 本套 `dsh-ops niubash-consumer: all 1 checks passed` |
| `download-guard-detect` | 空 | **`56/56`** | `:2213` `PASS download-guard detection: 56 checks` |
| `download-guard-policy` | 空 | **`15/15`** | `:2247` `PASS download-guard policy: 15 checks` |
| 其余 301 行 | — | 不变 | 首条与末条汇总相同（无嵌套子套件） |

**可复核对账（本次实际执行，退出码 0）**

```powershell
node D:\dsh-t-0144\scripts\parse-gate-log.mjs logs\verify-gate.log state\per-suite.json state\per-suite.csv
node D:\dsh-t-0144\scripts\verify-per-suite.mjs logs\verify-gate.log docs\TASK-0144-per-suite.json docs\TASK-0144-per-suite.csv
```

`verify-per-suite.mjs` 对每一行做四件事：① 用与导出器**独立实现**的同一规则从日志重新求 `checks` 并与 JSON 比对；② 校验 `checks_source` 正是该块最后一条汇总行、且汇总行形状与 `status` 自洽（失败行 ↔ FAIL）；③ CSV 与 JSON 逐格相等（含 `checks`/`status`/`duration_s`/`failures`）；④ 与 runner 汇总行对账：`306 = 304 行 + 2 登记排除`、`6 skipped = 4 允许 skip + 2 登记排除`、`293 passed = 306 − 7 failed − 6 skipped`，并确认两套登记排除只以 `--- … skipped (registered exclusion …)` 出现、无执行块。

结果（`logs\verify-per-suite.log`）：

```text
runner summary: 7 of 306 failed, 6 skipped in 298s; registered exclusions: alpha3-publication-compat, alpha3-tools-compat
rows: 304 (PASS 293, FAIL 7, SKIP 4, TIMEOUT 0); checks filled 298, blank 6
JSON/CSV row problems: 0
JSON/log row problems: 0
summary-line problems: 0
per-suite JSON/CSV/log agree
```

**独立复跑交叉校验**：用同一导出/校验器解析验收方独立复跑日志 `D:\dsh-t-0144\logs\review-verify-gate.log`（`exit=1`、`312.7s`、`7 of 306 suite(s) failed, 6 skipped in 278s`），得到 **304 行、同一 counts（293/7/4/0）、status 与 checks 差异 0 行**（`logs\verify-per-suite-review.log`；对照同时写入 JSON `verification.independentRerun`）。两次独立运行的逐套状态与检查数完全一致，说明本表不是一次偶然读数。

生成器自检：同一套 v2 规则在 TASK-0138 日志上仍得到与其报告一致的 `254 PASS / 48 FAIL / 4 SKIP / 0 TIMEOUT`。解析器/校验器位于任务根 `D:\dsh-t-0144\scripts\`（不入库，规则已在本节与 JSON `gate.checksRule` 中固化，可据日志重放）。

## 4. 全量结果

- 套件总数 **306**；执行 **304**（2 套登记排除不执行）；16 worker；套件步骤 **298s**（TASK-0138 为 451s）。
- **293 通过 / 7 失败 / 6 跳过 / 0 到期限**（skip 不计通过）。
- skip 构成：`linux-attributes`（POSIX 概念）、`linux-shell`（POSIX bash 阶梯主体）为平台合法项；`tui-host`、`tui-native` 因未设置 `DSH_OPS_TUI_ROOT`（外部检出缺失，`EXTERNAL_SUITE_DEPS`）；`alpha3-tools-compat`、`alpha3-publication-compat` 为**登记排除**（TASK-0143）。全部可解释，无未知 skip。
- 最慢 10 套（runner 原文）：`file-operations` 148.75s、`bash-ipc` 145.88s、`modes` 98.78s（豁免项）、`native-result` 85.24s、`file-metadata` 79.27s、`niubash-security-host` 72.76s、`permissions` 64.13s、`bash-ipc-roots` 60.09s、`niubash-payload-integration` 59.77s、`release-tar-modes` 55.09s。
- **无 TIMEOUT**：TASK-0138 中贴线的 `ptc-sdk` 本轮 26.07s 通过；`release-tar-modes`、`permissions`、`niubash-payload-integration` 均在预算内。

## 5. 红集与预期红集逐套对照

预期红集（任务书）：TASK-0129 五套 W-R3 书面豁免 + TASK-0143 登记的 `settings-wizard` 环境限制。逐套对照：

| 套件 | 本轮读数 | 首错锚点（日志原文截断） | 预期登记 | 一致 |
| --- | --- | --- | --- | :---: |
| `modes` | **8/12**，98.78s | `test/modes.test.mjs:131` `conditional counterpart retains official visibility`；另三处 30s `timed out … waiting for {,cordis ,standard }mode applied` | W-R3 豁免 1（TASK-0129 §3.2.1），登记值 8/12 | ✅ |
| `mount` | **53/54**，21.10s | `test/mount.test.mjs:92` `timed out after 5000 ms waiting for ops_batch, ops_result` | W-R3 豁免 5，登记值 53/54 | ✅ |
| `native-guidance` | **3/4**，2.12s | `test/native-guidance.test.mjs:76` `assert.ok(visible.names.includes('read') && visible.names.includes(target))` | W-R3 豁免 3，登记值 3/4 | ✅ |
| `publication-reentry-rows` | **9/10**，9.00s | `test/publication-reentry-rows.test.mjs:95` 缺 `registry publication recovered` | W-R3 豁免 4，登记值 9/10 | ✅ |
| `tool-change-scopes` | **0/1**，5.06s | `test/tool-change-scopes.test.mjs:75` `only an actual resolve pays its admission probe`（`0 !== 1`） | W-R3 豁免 2，登记值 0/1 | ✅ |
| `settings-wizard` | **16/17**，1.40s | `a symlinked directory cannot carry the write outside the DSH home`；`EPERM: operation not permitted, symlink …` | 环境限制（TASK-0143 §2.1），登记值 16/17 | ✅ |
| `ptc-cost-accounts` | **1/2**，21.99s | `test/ptc-cost-accounts.test.mjs:219` `official read/glob/grep must be present: {"status":"unmeasurable",…"present":false…}` | **不在预期红集** | ❌ 见 §6 |

结论：6/7 与已登记红面**逐套、逐检查数、逐锚点一致**（登记值来自 [TASK-0143 §2.1/§3.2](TASK-0143-rc.1发布门禁口径.md) 与 [TASK-0129 §3.2.1](TASK-0129-W-R3-修复记录.md)）；断言、超时、检查数均未被本任务改动（§10.3）。唯一预期外项为 `ptc-cost-accounts`。

## 6. 预期外失败：`ptc-cost-accounts`（首错、根因、修复任务建议）

### 6.1 首错

```text
FAIL the four accounts of one PTC group: system, its SDK subset, the wire, and the notice history
     AssertionError [ERR_ASSERTION]: official read/glob/grep must be present:
       {"status":"unmeasurable",
        "reason":"official provider absent: read, glob, grep; the SDK-name comparison cannot run",
        "items":[{"name":"read","present":false},{"name":"glob","present":false},{"name":"grep","present":false}]}
       + actual - expected
       + 'unmeasurable'
       - 'mounted'
           at file:///…/test/ptc-cost-accounts.test.mjs:219:10
```

### 6.2 复现（确定性，不是抖动/环境）

| 轮次 | 命令 | 结果 |
| --- | --- | --- |
| 全量门禁（16 worker 并发） | `node scripts/verify-gate.mjs --skip-install` | **1 of 2 check(s) failed**，21.99s |
| 单套复跑 #1 | `node test/run.mjs ptc-cost-accounts.test.mjs` | **1 of 2**，11.13s（`logs\rerun-ptc-cost-accounts-1.log`） |
| 单套复跑 #2 | 同上 | **1 of 2**，6.94s（`logs\rerun-ptc-cost-accounts-2.log`） |

短根配方下同样失败，与路径长度、并发、缓存均无关；同一套件内第二个检查（「absent provider → unmeasurable，不静默通过」）**通过**，说明失败点正好是「真实 official provider 应可见」这一前置。

### 6.3 根因（可复核代码路径 + 已有书面记录）

1. 夹具的前置读法：`officialFacts()`（`test/ptc-cost-accounts.test.mjs:70-84`）对 `read`/`glob`/`grep` 调用 `lookupOf(tools, name, agent)`；`test/lib/tools-service.mjs` 的 `lookupOf` 直连 `toolLookup`，在 registry 方言下即 `candidate.registered(name, scope)`（`src/adapter/dsh/tools-compat.ts`）。
2. main 已含 W-R3/TASK-0129 的 **#961 遮罩修复**（`restrict({ deny })`）：按 `docs/TASK-0129-W-R3-修复记录.md` §3.3.2，限制会**同时**把被替换的 official 从 `registered()`、`registrations.getAll()` 与 `ToolStep.declarations` 三处移除。
3. 因此在 PTC 呈现下，`registered('read')` 必然为空 → `status: 'unmeasurable'`；该夹具却把「official provider mounted」当作硬前置（`:219`）。
4. 这不是新回归，也不是移植缺陷：`docs/TASK-0139-W-R2移植记录.md` §6 已把该点记录为交接点（原文：失败「前移为 D 前置『官方 provider 可见』（`:219`）」，「夹具重做交 W-R2/W-R3 后续」）。本轮 `ptc-hide-official` **13/13**、`ptc-two-tier-matrix` **16/16** 全绿，证明 #961 行为本身正常。
5. 该断言字面自 `440c4dba`（W-R2 移植提交）起未变，本任务未触碰其文件。

### 6.4 修复任务建议（单列，不属本任务范围）

建议新立任务 **「ptc-cost-accounts 四账本夹具前置读法重做与门禁复跑」**：

- **目标**：让「official provider mounted」与「PTC 呈现遮罩 official」两件事可同时成立，且**不弱化断言**、不改超时。可选实现方向（需评审选一）：
  - A（夹具侧，推荐）：在进入 PTC 呈现**之前**（或独立 scope 中）读取并记录 official 注册事实，作为四账本场景的输入快照；仍保留现有「absent provider → unmeasurable」对照用例。
  - B（产品侧）：为「被遮罩的 official」提供 registered-but-hidden 读面（与 `noteMaskedNames` 等价的记录），使前置可读到「已注册、已替换」。
- **禁止**：把 `:219` 删掉/放宽、把 absent 当 mounted、改超时或加 skip；若确实需要改断言字面，须由维护者批准并走 TASK-0129 的豁免/撤销流程。
- **验收**：单套 `all 2 checks passed`；随后以本报告 §3.2 的命令复跑全量门禁，该套转绿，红面回到 6 项已登记集合。

## 7. skip 逐项解释

| 套件 | 输出原文 | 类别 | 解释 |
| --- | --- | --- | --- |
| `alpha3-tools-compat` | `--- … skipped (registered exclusion: outside the supported host surface, TASK-0143)` | 登记排除 | 维护者 2026-12-14 裁决：`0.2.3-alpha.3` 及 0.3.0 以前不在支持面；文件保留、断言未动，**不计通过** |
| `alpha3-publication-compat` | 同上 | 登记排除 | 同上 |
| `linux-attributes` | `--- linux-attributes.test.mjs skipped`（suite 自述：`inode identity, POSIX mode bits and sparse allocation are POSIX-only concepts`） | 平台合法 | 在 `ALLOWED_SKIPS`（win32-x64） |
| `linux-shell` | `--- linux-shell.test.mjs skipped`（suite 自述：`subject is the POSIX bash rung … runs on a POSIX host`） | 平台合法 | 同上 |
| `tui-host` | `--- tui-host.test.mjs skipped`（`set DSH_OPS_TUI_ROOT …`） | 外部检出 | `EXTERNAL_SUITE_DEPS`：本机无该检出，允许 skip |
| `tui-native` | `--- tui-native.test.mjs skipped`（`set DSH_OPS_TUI_ROOT and DSH_OPS_TUI_WORKER …`） | 外部检出 | 同上 |

无其它 skip：门禁 `--json` 的 `unexpected skips` 断言在本轮虽因短路未打印，但 runner 汇总 `6 skipped` 与上述逐项完全对应，且无第 7 项。

## 8. 与 TASK-0138（`main @ 88ac7eaa`）逐套对照

> 口径相同、环境配方不同：TASK-0138 使用 53 字符任务根且未预热 semver（因此它那轮多出 3 套环境失败），本轮按 TASK-0142 短根 + 预热配方。下表在**代码/套件状态**层面逐套对照，环境项转绿归因于 TASK-0142 的配方，不归因于代码变化。

| 差集 | 套数 | 说明 |
| --- | ---: | --- |
| 转绿（0138 FAIL/TIMEOUT → 本轮 PASS） | **39** | 35 套 W-R2（TASK-0139 移植，`ptc-cost-accounts` 除外）+ `external-discovery`（TASK-0141）+ 3 套环境项（TASK-0142：`niubash-preparation`、`niubash-workspace-mode`、`niubash-consumer`） |
| 新红（0138 PASS → 本轮非 PASS） | **0** | — |
| 仍红 | **7** | 6 项已登记（§5）+ `ptc-cost-accounts`（§6） |
| skip 不变 | **4** | `linux-attributes`、`linux-shell`、`tui-host`、`tui-native` |
| 不再执行 | **2** | `alpha3-tools-compat`、`alpha3-publication-compat`（0138 为执行后 FAIL；本轮为登记排除） |

计数变化：0138 = 254 PASS + 48 FAIL + 4 SKIP（306 行）；本轮 = 293 PASS + 7 FAIL + 4 SKIP + 2 登记排除（306 = 293+7+4+2）。净变化 −41 套非通过（48 → 7）。对照数据由本轮 [per-suite JSON](TASK-0144-per-suite.json) 与 [TASK-0138-per-suite.json](TASK-0138-per-suite.json) 逐套比较得出。

## 9. 发布结论

**结论：rc.1 不能按「门禁全绿」发布；存在 1 个未登记阻断项。** 具体：

| 编号 | 项 | 性质 | 处置 |
| --- | --- | --- | --- |
| — | 门禁退出码 **1**（`7 of 306 failed, 6 skipped`） | 事实 | 按门禁口径如实登记，不以补跑尾步骤或 skip 洗绿 |
| — | 6 套已登记红面（5 W-R3 豁免 + `settings-wizard` 环境限制） | 已接受（TASK-0143 / TASK-0129） | 仍按失败计；发布签收按 [TASK-0143](TASK-0143-rc.1发布门禁口径.md) 读取，**不记为通过** |
| **B1** | `ptc-cost-accounts` 1/2 | **预期红集之外**的确定性失败；非源码回归（夹具前置读法与 #961 遮罩的交接，TASK-0139 §6 已记录） | **阻断**：按 §6.4 立任务重做夹具，再以本报告 §3.2 命令复跑；复跑后若红面 = 6 项已登记集合，则可按 TASK-0143 口径签收 rc.1 |

补充说明：

- 即便 B1 修复，`verify-gate` 仍会因已登记的 6 项而退出 1（登记项按失败计）。因此 rc.1 的签收条件不是「门禁绿」，而是「**红面 = 已登记集合，且无预期外失败**」；当前差一项（B1）。
- 若维护者决定**不修** B1，则必须把 `ptc-cost-accounts` 以 TASK-0139 §6 为依据追加进发布口径登记，否则不能签收。
- 本轮同时验证了 rc.1 关键修复的有效性：`external-discovery` 7/7（TASK-0141）、三套 Niubash 环境失败全部转绿（TASK-0142）、两套 alpha.3 已按 TASK-0143 移出门禁执行清单且文件/断言保留（306 套件文件不变）。

## 10. 可复核性

### 10.1 复跑命令（隔离环境脚本 `D:\dsh-t-0144\scripts\env.ps1` 已载入）

```powershell
node scripts/verify-gate.mjs --skip-install          # 权威门禁；本轮 exit 1，367.7s
node bin/native-runtime.mjs check --platform win32-x64
npm pack --pack-destination D:\dsh-t-0144\pack
tar -xzf dsh-ops-0.5.7.tgz                            # cwd = D:\dsh-t-0144\pack
node bin/native-runtime.mjs check --root D:\dsh-t-0144\pack\package --platform win32-x64
node test/run.mjs ptc-cost-accounts.test.mjs          # 预期外失败单套复现（1/2）

# 逐套证据重导与对账（第 2 版；只读日志，不改测试）
node D:\dsh-t-0144\scripts\parse-gate-log.mjs logs\verify-gate.log <json> <csv>
node D:\dsh-t-0144\scripts\verify-per-suite.mjs logs\verify-gate.log docs\TASK-0144-per-suite.json docs\TASK-0144-per-suite.csv
```

### 10.2 证据位置

| 项 | 位置 |
| --- | --- |
| 门禁完整日志（924,678 B，含逐套输出与 runner 汇总） | `D:\dsh-t-0144\logs\verify-gate.log` |
| 门禁计时/退出码 | `…\logs\verify-gate.meta.txt`（`duration_s=367.7 exit=1 …`） |
| 门禁命令与环境前言（含排除变量来源说明） | `…\logs\verify-gate.preamble.txt` |
| 环境变量实测值与工具链版本 | `…\logs\env-check.log` |
| 基线身份（HEAD/lock 哈希/套件数） | `…\logs\baseline.txt` |
| 尾 4 步（短路后补跑） | `…\logs\verify-gate-tail.log` |
| 准备步骤 | `…\logs\npm-ci.log`、`…\logs\npm-cache-add-semver.log`、`…\logs\steps.txt` |
| 预期外失败复现 | `…\logs\rerun-ptc-cost-accounts-1.log`、`…\logs\rerun-ptc-cost-accounts-2.log` |
| 逐套 JSON/CSV | 仓库 [TASK-0144-per-suite.json](TASK-0144-per-suite.json)、[TASK-0144-per-suite.csv](TASK-0144-per-suite.csv) |
| 逐套对账输出（JSON↔CSV↔日志，均 0 problem） | `…\logs\verify-per-suite.log` |
| 独立复跑交叉校验输出（status/checks 差异 0） | `…\logs\verify-per-suite-review.log`；对照日志 `…\logs\review-verify-gate.log`（验收方独立复跑，`exit=1`/`312.7s`） |
| 环境脚本与证据工具（不入库） | `D:\dsh-t-0144\scripts\env.ps1`、`run-gate.ps1`、`run-gate-tail.ps1`、`parse-gate-log.mjs`（v2 取数）、`verify-per-suite.mjs`（对账）、`assemble-per-suite.mjs`（JSON 元数据块） |

### 10.3 工作树状态

- 本任务仓库内仅新增 `docs/TASK-0144-rc.1最终发布门禁报告.md`、`docs/TASK-0144-per-suite.json`、`docs/TASK-0144-per-suite.csv`；`src/`、`test/`、`scripts/`、`native/`、依赖、断言与超时**零改动**（`git diff --stat` 为空、`git status --short` 干净，306 个套件文件与基线同哈希）。
- 未合并、未 push；任务根（日志、缓存、工具链、pack）与构建产物保留供验收复核。

## 11. 未执行项与边界

| 项 | 状态 | 理由 |
| --- | --- | --- |
| 返工重跑门禁 | 未重跑 | 第 1 轮验收指出的是**逐套证据导出**错误（`niubash-consumer` 取了内嵌子套件读数、两条 `download-guard-*` 计数留空），不是运行/日志错误；worker 日志与验收方独立复跑日志（`review-verify-gate.log`）已互为佐证（§3.4）。门禁再次运行属重复验证，无新信息 |
| 修复 `ptc-cost-accounts` 夹具 | 未执行 | 任务书范围：不改测试/断言；只给出阻断项与修复建议（§6.4） |
| 修改 6 项已登记红面的断言/超时 | 未执行 | 任务书与 TASK-0143 明确禁止；仍按失败计 |
| 以 `--keep-going` 或 `--json` 复跑门禁 | 未执行 | 任务书命令为 `--skip-install`；短路尾步骤已按同命令行补跑（§3.3） |
| `npm run verify` / `typecheck` / `check:size` / `verify:release` | 未执行 | 不在 `verify-gate` 步骤内，且本任务不改源码/文档外内容 |
| 提权/Developer Mode 下复跑 `settings-wizard` | 未执行 | 环境能力决策；本轮按 TASK-0143 登记为环境限制（16/17） |
| 递归删除任务根或临时根 | 未执行 | 保留证据；本任务也未对任务根外路径做任何删除 |
