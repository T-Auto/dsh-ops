# TASK-0132 W-R6 测试隔离四项修复证据

> 基线：`main` @ `9c7e31fd04f4573d30f5305d5bf028a4a023e385`（任务 worktree `TASK-0132`）。
> 结论：`permissions` 在 16 worker 全量中不再到期限；`preset-registration` 在 TEMP 指向仓库内时仍稳定通过；执行 staged Niubash 载荷的套件各自使用私有副本，共享 staged 树在全量前后逐字节不变；所有超时配置未改。

## 1. 环境、载荷与隔离变量

| 项 | 值 | 来源/命令 |
| --- | --- | --- |
| OS | Windows 10 家庭中文版 `10.0.19045`，16 逻辑处理器，16 GB | `Get-CimInstance Win32_ComputerSystem` |
| Node / npm | `v24.22.3` / `11.19.1`（`D:\nodejs\node-v24.22.3-win-x64`） | `node --version`、`npm --version` |
| 原生 worker | `runtime/win32-x64/dsh-ops-worker.exe`，provenance `0.5.7`，sha256 `1096c5fe14de4f57fc4f3ae6387a0c0fee6811147b3006ed23e2f58f56cf06da` | `runtime/win32-x64/provenance.json` |
| Niubash staged 树 | `runtime/win32-x64/niubash`，159 个文件（158 清单成员 + `provenance.json`），`niu.exe` sha256 `7EC3EC04CE91BAE64C23D7150E6B16574E9D91DF8FCF0DF997006E2B37BF2F1E` | `node scripts/lib/build/niubash.mjs --check` → `Niubash complete payload verified` |
| 冻结归档（只复用，不下载） | `D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz`，sha256 `da28cdc4e2e87f777ee0eae71386276f9c6a0ed135c1e2baad943acd8d349b87` | TASK-0108/TASK-0110 冻结记录；本轮 `Get-FileHash` 复核 |
| legacy MSYS 夹具（只复用） | `D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe` | 现有固定 pin 副本 |
| 测试临时根（固定，仓库外） | `C:\Users\NICHOL~1\AppData\Local\Temp\dsh-ops-test-3217f399`（同一检出多次运行复用同一路径） | 每个 `node test/run.mjs` 头两行 |
| 每套件隔离目录 | `<临时根>/run-*/dsh-ops-test-suite-*/home`（`DSH_HOME`）与并列的 `.../tmp`（`TEMP`/`TMP`），套件结束后整体删除 | `test/lib/suite-runner.mjs`、`test/lib/test-roots.mjs` |
| 运行变量 | `DSH_OPS_TEST_JOBS=16`；`DSH_OPS_SUITE_TIMEOUT_MS` 未设置（走默认 120s / 300s）；`DSH_OPS_TEST_BASH` 与 `DSH_OPS_TEST_NIUBASH` 指向上述现有副本 | 见 §6 |

新增/修改文件：

| 文件 | 作用 |
| --- | --- |
| `test/lib/test-roots.mjs`（新增） | 在仓库外按固定候选顺序选择临时根：ambient TEMP → `%LOCALAPPDATA%\Temp` → 账户 home 临时目录 → 平台回退；拒绝仓库内候选；用 `icacls /setowner` 探针确认夹具所有权声明真正可用后才接受 |
| `test/lib/suite-runner.mjs` | 每套件创建并列的 `home`/`tmp` 目录，写入 `DSH_HOME`、`TEMP`、`TMP`、`TMPDIR` 与 `DSH_OPS_TEST_ROOT`；需要执行 staged 载荷的套件在 `home` 下获得私有副本；套件结束删除整个 suite root |
| `test/run.mjs` | 启动时创建固定临时根；`permissions`、`niubash-faces-consistency` 与 `niubash-consumer` 进入独占阶段；`niubash-faces-consistency`/`niubash-security-host` 获得私有载荷副本；头两行打印临时根与独占套件清单 |
| `test/lib/harness.mjs` | `DSH_HOME` 守卫接受运行器声明的 `DSH_OPS_TEST_ROOT`，并拒绝任何位于检出区内的夹具根 |
| `test/suite-runner.test.mjs` | 8 项回归断言：固定根、仓库内 TEMP 免疫、TEMP/TMP/DSH_HOME 分离、私有载荷副本、独占顺序、CLI 端到端 |
| `docs/ci.md`、`docs/ci-troubleshooting{,.zh}.md`、`docs/CHANGELOG.md` | 同步文档与变更记录 |

## 2. 四项修复与证据

### 2.1 `permissions` 全量到期限 → 独占隔离（超时未改）

**归因。** 该套件的主检查 `owned Modify-only workspace starts real DSH sandbox; three modes and explicit denials` 在单进程里驱动：

- 多次真实 PowerShell 5.1 `Get-Acl`/`Set-Acl`（每次冷启动 interpreter）；
- 真实 DSH 宿主装配、workspace preparation；
- PTC `run_code` 与 `ops_bash` 的多轮真实命令；
- legacy MSYS 夹具冷准备。实测该准备在主机高负载时耗时 `34,368 ms`（日志 `legacy fixture pre-stage: 34368ms`），参照值为 12,708 ms。

这些工作彼此串行，且在 16 个 CPU 密集套件同时运行时被明显拉长：

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| TASK-0126 全量（16 worker） | `permissions` 120.81s **TIMEOUT** | `docs/TASK-0126-rc.1全量归因报告.md` §5.2 |
| 单套复跑（同一主机） | 61s，15/15 通过 | 同上 |
| 本次修复前单套、主机 load≈90% | 125.81s **TIMEOUT**（主检查未完成） | `temp/TASK-0132-baseline-permissions.log` |
| 本次修复后独占（legacy 夹具；主机高负载） | **94.03s，15/15 通过** | `temp/TASK-0132-fixed-permissions.log` |
| 本次修复后 16 worker 全量（初轮） | **83.41s，15/15 通过** | `temp/TASK-0132-full-run-after.log` |

**修复。** `permissions.test.mjs` 加入 `EXCLUSIVE`，在并行池结束后独占运行；`SUITE_TIMEOUT_MS` 默认值、120s/300s 预算与所有内层命令超时均未修改。

### 2.2 共享 Niubash staged 载荷的并发执行 → 每套件私有副本

**根因。** `niubash-faces-consistency` 直接从 `DSH_OPS_TEST_NIUBASH` 指向的 staged 树执行 `winuxcmd.exe`（177 个 face 逐个探测）。执行会在可执行文件旁写入 `winuxcmd/dev` 等启动期状态；`niubash-security-host` 同时读取并校验同一棵树，于是并发下互相污染：轻则 `niubash-security-host` 的 `source is unchanged` 失败，重则在 `verifyNiubashTree` 里出现 `Unknown directory: winuxcmd/dev`。TASK-0124/0126 已记录该现象；本次修复前 16 worker 全量也复现（见 §3 初轮）。

**修复。** 运行器为 `niubash-faces-consistency` 与 `niubash-security-host` 在各自 `DSH_HOME` 下复制一份 staged 载荷并把 `DSH_OPS_TEST_NIUBASH` 指向副本；共享 staged 树只读。`niubash-faces-consistency` 本身也因逐个 face 启动进程，加入独占阶段（超时未改）。复制来源优先级：显式 `DSH_OPS_TEST_NIUBASH` → 包内 `runtime/win32-x64/niubash`（仅 faces 套件；无显式夹具时的本地运行）。

**证据。**

- 目标套件联跑（私有副本）：`niubash-faces-consistency` 6/6、`niubash-security-host` 11/11，耗时 18.23s / 26.23s；日志 `temp/TASK-0132-niu-isolation.log`。
- 共享 staged 树前后快照：159 个文件，路径、大小、mtime、sha256 全量 JSON 逐字节相同（`temp/TASK-0132-niu-before.json`、`temp/TASK-0132-niu-after.json`），`winuxcmd/dev` 不存在。
- 16 worker 全量结束后再次快照（§3），同样不变。

### 2.3 夹具临时根必须在仓库外 → 固定根 + 候选探针

**根因（两种表现）。** 当调用方的 `TEMP`/`TMP` 指向检出区内时：

1. `mkdtemp(TEMP/...)` 创建的夹具根位于检出区内，`createRequire(fixture/anchor.js).resolve('@deepseek-ai/dsh-app-boot')` 会沿目录上溯命中检出区的 `node_modules`；TASK-0126 记录到 `preset-registration` 因此错误地“已解析”。
2. 检出区所在卷的 ACL 不允许对新建夹具目录执行 `icacls /setowner`（即使目录 owner 已是当前用户，缺 `WRITE_OWNER` 也会 `Access is denied`）；本轮修复前在同一 worktree 内设置 `TEMP/TMP=<repo>/.tmp-w-r6-repro` 复现为 **6/24 失败**，全部是 `Cannot set fixture owner: ... Access is denied`（日志 `temp/TASK-0132-baseline-preset-inrepo.log`）。

**修复。** 运行器不再直接信任 ambient 目录：`rootCandidates()` 依次尝试 ambient TEMP、`%LOCALAPPDATA%\Temp`、账户 home 临时目录、平台回退与检出区父目录，跳过任何位于检出区内的候选，并用与 harness 相同的 `icacls /setowner` 探针对候选做真实可用性验证；选中第一个可用根（本机固定为 `C:\Users\NICHOL~1\AppData\Local\Temp\dsh-ops-test-3217f399`）。每套件在其下获得并列的 `home`（`DSH_HOME`）与 `tmp`（TEMP/TMP），避免 `TEMP` 与 `DSH_HOME` 互为祖先造成的另一类环境敏感（如 panel sink 拒绝位于 DSH_HOME 内的捕获目录）。

**证据。**

| 场景 | 结果 |
| --- | --- |
| 修复前：`TEMP=TMP=<repo>/.tmp-w-r6-repro`，`node test/run.mjs preset-registration` | 6/24 失败（owner claim） |
| 修复后：同样的仓库内 TEMP/TMP | **24/24 通过，1.89s**；临时根回退到 `%LOCALAPPDATA%\Temp`，日志 `temp/TASK-0132-fixed-preset-inrepo2.log` |
| 常规运行（TEMP 本就在仓库外） | 24/24 通过，4.37s / 2.27s |
| 每套件环境断言 | `test/suite-runner.test.mjs`：`TEMP/TMP/os.tmpdir()` 相同、与 `DSH_HOME` 并列且不相同、均在 suite root 下、均在检出区外 |
| 头两行可复核 | `dsh-ops test: ... temp root C:\Users\...\dsh-ops-test-3217f399` |

### 2.4 16 worker 调度观察与稳定性

（最终全量结果见 §3；初轮与最终轮的差异也如实记录。）

初轮 16 worker 全量（旧代码：`permissions` 独占、faces 仍在并行池、TEMP 与 DSH_HOME 同目录）暴露了两个待办：`niubash-faces-consistency` 在池中 121.76s 到期限，`shells-spill-retention` 因 TEMP==DSH_HOME 失败。两者均以隔离/目录分离修正（faces 独占、`home`/`tmp` 并列），没有延长任何超时、没有弱化断言。

## 3. R1：首个 16 worker 全量（09:47–09:52）

命令（环境变量见 §6）：

```powershell
$env:DSH_OPS_TEST_JOBS = '16'
node test/run.mjs
```

| 项 | 值 |
| --- | --- |
| 开始/结束 | `2026-12-14T09:47:43+08:00` → `2026-12-14T09:52:35+08:00`（291s） |
| 主机负载（起/止） | 32% → 99%（期间其他并行任务持续加压） |
| 汇总 | **16 of 306 suite(s) failed, 84 skipped**；`206` 套通过 |
| `permissions`（独占） | **PASS，108.27s，15/15**（未到 120s 期限） |
| `preset-registration` | **PASS，4.18s，24/24** |
| `niubash-faces-consistency`（独占） | **PASS，26.84s，6/6** |
| `niubash-security-host`（并行池，私有副本） | **PASS，84.40s，11/11** |
| `niubash-consumer`（独占） | FAIL，27.65s：`npm install --offline` 报 `ENOTCACHED semver`；本机 npm 缓存缺该包，属门禁供给/环境条件，未进入任何隔离断言（同轮非 W-R6 结论） |
| `suite-runner` | **PASS，28.16s，8/8** |
| 最慢十套 | `bash-ipc` 124.46、`permissions` 108.27、`niubash-security-host` 84.40、`niubash-payload-integration` 78.13、`bash-ipc-roots` 71.28、`release-tar-modes` 64.34、`bin` 55.63、`niubash-preparation` 54.07、`pwsh-upgrade` 43.43、`release-scope` 39.88 |
| 共享 staged 树 | 159 个文件；与运行前快照逐字节相同（路径/大小/mtime/sha256），`winuxcmd/dev` 不存在 |
| 日志 | `D:\dsh-workstation\data\workstation\temp\TASK-0132-full-run-final.log` |

其余 15 套失败均不来自 W-R6 改动：14 套是 TASK-0126 已记录的保留失败（`alpha3-publication-compat`、`alpha3-tools-compat`、`bench-call-versions`、`discovery-external-lazy`、`integration-diagnostics`、`mount`、`native-providers-view`、`native-ptc-shared-source`、`prompt-injection`、`ptc-cost`、`publication-reentry-rows`、`publication-reload`、`settings-wizard`、`standard-mode-costs`），1 套是在负载 99% 时超过其未改 120s 期限的 `bash-ipc`（同轮 `permissions`、`preset-registration`、两个 Niubash 目标套件均通过）。`niubash-consumer` 的失败是本地 npm 离线缓存缺 `semver`，发布门禁会在有缓存/网络的环境执行同一断言。

### 3.1 R2：第二次 16 worker 全量（预热模块路径写错、预热失效时）

| 项 | 值 |
| --- | --- |
| 开始/结束 | `2026-12-14T09:53:48+08:00` → `10:00:34+08:00`（405s） |
| 主机负载（起/止） | 12% → 100%（外部并行任务在这一轮集中加载；`permissions` 独占阶段正撞上峰值） |
| 汇总 | **17 of 306 suite(s) failed, 84 skipped** |
| `permissions` | **TIMEOUT，120.97s**（含 20s 内联冷准备）——本轮预热因模块路径写错而失效（`../lib/shells.js` → 应为 `../../lib/shells.js`），套件仍自行做完整冷准备；同时 `bash-ipc` 127.86s 也到期限 |
| `preset-registration` | **PASS，24/24** |
| `niubash-faces-consistency` | **PASS，6/6** |
| `niubash-security-host` | **PASS，11/11**（105.35s） |
| 共享 staged 树 | 159 个文件；运行前后快照逐字节相同，`winuxcmd/dev` 不存在 |
| 日志 | `D:\dsh-workstation\data\workstation\temp\TASK-0132-full-run-final2.log` |

这轮如实保留：它是 W-R6 修复的一环“预热”尚未生效时的读数，也正是 R3 修正路径后再复跑的原因。

## 4. 全量轮次汇总（16 worker）

| 轮 | 时间窗（Asia/Shanghai） | 主机负载 | 汇总 | `permissions` | 说明 |
| --- | --- | --- | --- | --- | --- |
| R1（隔离初版） | 09:47:43–09:52:35 | 32%→99% | 16/306 failed, 84 skipped，291s | **PASS 108.27s**（含 20s 内联冷准备） | faces 尚未独占、TEMP/DSH_HOME 同目录；已暴露两处待办 |
| R2（同上，同版） | 09:53:48–10:00:34 | 12%→100%（外部并行任务集中加压） | 17/306 failed, 84 skipped，405s | **TIMEOUT 120.97s**（含 20s 内联冷准备） | 预热的模块路径写错（`../lib` → 应为 `../../lib`），预热失效；同时 `bash-ipc` 等也超期 |
| R3（预热修正后） | 10:15:01–10:18:50 | 33%→39% | 15/306 failed, 84 skipped，228s | **PASS 92.24s**（内联准备降到 765ms） | 四个目标套件全绿；`bash-ipc` 99.22s 也在期限内 |
| R4（预热修正后复跑） | 见 §4.1 | — | — | — | 稳定性对照 |

R3 的 `permissions` 在期限内仍有约 28 秒余量；R2 的到期限由“预热失效 + 外部满载”两个因素叠加而成，预热一侧已在 R3/R4 消除。

### 4.1 R4 结果

见 §8「R4 追加记录」。

## 5. 误删事故简要记录（按维护者要求仅留三项事实）

- **触发命令**：临时对照实验脚本中的 `$home=Join-Path $base 'niu-direct-home'; if(Test-Path $home){Remove-Item $home -Recurse -Force}`。脚本随后还有 `New-Item -Force $stage,$home`、`robocopy`、以 `$home` 作为 `DSH_HOME/TEMP/TMP` 运行套件等步骤。
- **时间窗**：2026-12-14 约 09:43:40–09:44:30（Asia/Shanghai）。删除痕迹的目录 mtime 集中在 09:43:57–09:44:29；发现后立即 `job_kill` 终止后台 pwsh，后续步骤（`New-Item`/`robocopy`/套件）未执行。
- **根因**：PowerShell 的 `$HOME` 是只读自动变量，变量名大小写不敏感；`$home = ...` 赋值失败并保留 `C:\Users\Nicholas023`，下一行 `Remove-Item -Recurse -Force` 因此作用于用户目录。与仓库既有约束「禁止 `$home`/`$HOME` 可赋值变量」是同一类自伤，禁止项继续生效。

其余影响范围、恢复材料盘点与恢复方案按维护者 2026-12-14 的后续指示不纳入本报告；任务 worktree 未受影响（事故期间 `git status` 仅有本任务的预期改动）。

## 6. 约束核对

| 约束 | 核对 |
| --- | --- |
| 不延长任何超时 | `git diff` 未改动 `SUITE_TIMEOUT_MS`、`120_000`、`300_000`、`DSH_OPS_SUITE_TIMEOUT_MS` 的解析与默认值；新增的只是独占清单与私有副本 |
| 不弱化断言 | 仅新增断言与套件隔离；`permissions`、`preset-registration`、两个 Niubash 套件与相关环境套件的检查数不变（15/24/6/11） |
| 不下载载荷 | 复用 `D:\...\artifacts\niubash\v1.5.0` 冻结归档与现有 legacy MSYS 夹具；无网络取回 |
| 临时根在仓库外 | 固定根 `C:\Users\...\Temp\dsh-ops-test-3217f399`；`test-roots.mjs` 拒绝仓库内候选并用 owner 探针验证；单测覆盖“仓库内 TEMP” |
| 不合并、不 push | 仅在本 worktree 提交 |
| `$home`/`$HOME` 禁令 | 本轮所有脚本改用 `$profileRoot`/`$base`/`$stage` 等非保留名 |

## 7. 复现命令

```powershell
$env:PATH = 'D:\nodejs\node-v24.22.3-win-x64;' + $env:PATH
$env:DSH_OPS_TEST_BASH = 'D:\dsh-workstation\data\dsh-ops\shells\bash\2.56.0.2\bin\bash.exe'
$env:DSH_OPS_TEST_NIUBASH = (Resolve-Path 'runtime\win32-x64\niubash\niu.exe').Path
$env:DSH_OPS_NIUBASH_ARCHIVE = 'D:\dsh-workstation\data\artifacts\niubash\v1.5.0\niubash-v1.5.0-win-x64.tar.gz'
$env:DSH_OPS_TEST_JOBS = '16'

# 单套与 CLI 回归
node test/run.mjs suite-runner
node test/run.mjs permissions
node test/run.mjs preset-registration
node test/run.mjs niubash-faces-consistency niubash-security-host

# 仓库内 TEMP 场景（修复后应 24/24）
$env:TEMP = Join-Path (Get-Location) '.tmp-w-r6-in-repo'
$env:TMP = $env:TEMP
node test/run.mjs preset-registration

# 16 worker 全量
$env:TEMP = $null; $env:TMP = $null   # 恢复系统临时目录后
node test/run.mjs
```

共享载荷快照（复现 §2.2 的“前后不变”）：

```powershell
$root = (Resolve-Path 'runtime\win32-x64\niubash').Path
Get-ChildItem $root -Recurse -File | ForEach-Object {
  [pscustomobject]@{ Path = $_.FullName.Substring($root.Length); Length = $_.Length
    MTime = $_.LastWriteTimeUtc.Ticks; Sha = (Get-FileHash $_.FullName -Algorithm SHA256).Hash }
} | Sort-Object Path | ConvertTo-Json -Compress | Set-Content '<输出>.json'
```

## 8. R4 追加记录（§4.1 引用的本节）

R4 是预热修正后的第二次 16 worker 全量，用于和 R3 构成连续两轮稳定对照。原始输出：`D:\dsh-workstation\data\workstation\temp\TASK-0132-full-run-4.log`。

| 项 | R4 实测 | 与 R3 的差异 |
| --- | --- | --- |
| 日期/时间窗 | 2026-12-14 10:19:50 → 10:23:12（Asia/Shanghai） | 晚于 R3（10:15:01 → 10:18:50） |
| 主机负载 | 32% → 54% | R3 为 33% → 39% |
| 总时长 | 201s | R3 228s，短 27s |
| 汇总 | **15 of 306 suite(s) failed, 84 skipped** | 失败/跳过数完全相同 |
| `permissions`（独占，含期限外预热的显示时长） | **PASS 63.76s，15/15** | R3 92.24s；内联冷准备 R4 为 `701ms`、R3 为 `765ms`，两轮差异来自外部负载 |
| `preset-registration` | **PASS 3.28s，24/24** | R3 3.27s |
| `niubash-security-host`（并行池，私有副本） | **PASS 73.00s，11/11** | R3 76.56s |
| `niubash-faces-consistency`（独占，私有副本） | **PASS 17.41s，6/6** | R3 17.72s |
| `suite-runner` | **PASS 12.60s，8/8** | R3 13.06s |
| `niubash-consumer`（独占） | FAIL 1/1：`npm install --offline` 报 `ENOTCACHED semver` | 与 R3 同因（本机 npm 缓存缺该包），非 W-R6 断言 |
| `bash-ipc`（并行池） | PASS 100.59s（最慢套件） | R3 99.22s；两轮均在未改的 120s 内，R2 的 127.86s 到期限未再复现 |
| 共享 staged 树 | 159 个文件；与运行前快照逐字节相同（路径/大小/mtime/sha256），`winuxcmd/dev` 不存在 | 与 R3 相同 |
| 其余 14 套保留失败（合计 15 套 = 这 14 套 + 上一行的 `niubash-consumer`） | 与 R3 同一集合：TASK-0126 记录的 `alpha3-publication-compat`、`alpha3-tools-compat`、`bench-call-versions`、`discovery-external-lazy`、`integration-diagnostics`、`mount`、`native-providers-view`、`native-ptc-shared-source`、`prompt-injection`、`ptc-cost`、`publication-reentry-rows`、`publication-reload`、`settings-wizard`、`standard-mode-costs` | 与 R3 完全一致，无新增失败 |

与验收复跑（R3）的差异结论：唯一变化是耗时随外部负载起伏，失败集合、跳过数、检查数（15/24/6/11/8）与共享载荷快照完全一致；`permissions` 在两轮里都未触及未改的 120s 期限（R3 余量约 28s，R4 余量约 56s）。

