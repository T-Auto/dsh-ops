# TASK-0129 W-R3 真实回归与行为断言 7 套修复记录

> 任务：TASK-0129（W-R3，P0）｜ 基线：`main @ e55a4602`（含 TASK-0126 的 rc.1 依赖切换）｜
> 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0129` ｜ 事实底座：[TASK-0126 rc.1 全量归因报告](TASK-0126-rc.1全量归因报告.md) §4.3 / §5.1。
>
> 范围：F 组 2 套（`discovery-external-lazy`、`publication-reentry-rows`）与 G 组 5 套（`modes`、`tool-change-scopes`、`native-guidance`、`integration-diagnostics`、`mount`）。不改断言语义、不延长超时、不把失败写成通过。

## 0. 事故记录（必须先读）

**2026-12-14 07:11:52–07:12:22，本任务执行期间的临时脚本对 `C:\Users\Nicholas023` 执行了 7 次递归删除。** 必须如实记录：

| 项 | 内容 |
| --- | --- |
| 触发者 | 本任务写在工作树内的临时运行脚本 `.tmp-0129\run-suite.ps1`（不入库、仅执行用） |
| 根因 | 脚本用 `$home = Join-Path ...` 承接“套件临时 HOME”。PowerShell 中 `$HOME` 是**只读自动变量**，赋值静默失败，`$home` 仍是 `C:\Users\Nicholas023`；随后脚本执行的 `Remove-Item -Recurse -Force $home` 便落在真实用户目录上，每个套件一次，共 **7 次** |
| 时间窗 | 2026-12-14 07:11:52–07:12:22（目录 mtime 扫描窗口 07:11:00–07:12:30） |
| 直接后果 | 大量条目被占用文件挡住（`Access is denied` / `directory is not empty`），但仍有条目被**永久删除**：`Remove-Item` 不进回收站。受影响目录（仍有残留、mtime 落在事故窗口者）：`AppData\Local\{Adobe,Autodesk\CER,Autodesk\ODIS,D3DSCache,NVIDIA Corporation,OGH,Packages}`、`AppData\Local\Microsoft\{Edge\User Data\Default\*,Internet Explorer,OneDrive\logs,Windows\{Caches,Explorer}}`、`AppData\LocalLow\SogouPY`、`AppData\Roaming\{bitz_net,Tencent,Wmpvp,Microsoft}`、`.config\com.vortex.helper`、`Desktop\GreenPackage_16.3.0.3446\16.3.0.3446` 等；用户目录顶层 15 项仍在（`.cargo`/`.codex`/`.config`/`AppData`/`Desktop`/`ntuser.dat*`） |
| 证据 | `.tmp-0129\logs\profile-scan.txt`（事故窗口内 103 条命中，工作树内、gitignore）；`C:\Users\Nicholas023` 顶层 mtime = 07:11:58 |
| 可恢复性 | 当前进程 Medium 完整性（Administrators 为 deny-only），`Win32_ShadowCopy` 计数 0，回收站无 `$I*`/`$R*` 条目：**本会话无法回滚**，需要提权/外部恢复工具或系统还原点 |
| 处置 | 立即停止该脚本、上报主会话；用户裁决 **B：继续任务、事故如实记录** |
| 防护（已生效） | ① 任何临时脚本禁用 `$home`/`$HOME` 作可赋值变量，改用 `$env:OPS_TASK_TMP` 与自定义名（`$suiteHome`/`$homesRoot`/`$scratchRoot`）；② 脚本首行 `Set-StrictMode -Version Latest`，并在任何删除前强制校验目标 `GetFullPath` 必须位于 scratch 根之下、且不等于用户目录或其祖先，否则 `throw`；③ 用 `Remove-Item -LiteralPath` + 显式白名单路径；④ 每次运行前 `Test-Path` scratch 根真实存在 |
| 违规说明 | 任务书约束为“禁写 `C:\Users\Nicholas023`”，本事故是该约束的**实际违反**，不是任务实现的一部分；D 盘上的任务/workstation 文件与 git worktree 未被破坏 |

## 1. 环境与隔离（本任务复现用）

| 项 | 值 |
| --- | --- |
| OS / Node | Windows 10 19045；`node v24.22.3`（`D:\nodejs\node-v24.22.3-win-x64`） |
| 依赖 | `npm ci --ignore-scripts`（157 包，`@deepseek-ai/dsh-*@0.3.0-rc.1`、`@deepseek-ai/cordis@4.2.0`） |
| 构建 | `npm run build`、`npm run typecheck` 退出 0 |
| 原生 worker | `native\target\release\dsh-ops-worker.exe` = 同源码重建产物 4,183,552 B，SHA-256 `1096C5FE…CF06DA`；`node bin/native-runtime.mjs stage --platform win32-x64` 写入 `runtime/win32-x64/provenance.json`，`check --staged` 退出 0 |
| Bash 载荷 | `runtime\win32-x64\{bash-ipc,niubash}` 从既有工作树/主检出暂存（niubash 159 文件、112,859,468 B，与 TASK-0126 §3.1 一致）；`resolveShells()` 因此返回 bash 可用（否则 `mode-standard` 的 `keepOfficial()` 恒真，替换不生效——本任务首轮曾因此得到不同首错，见 §3.1） |
| 隔离变量 | `HOME`/`USERPROFILE`=`<worktree>\.tmp-0129\home`；`TEMP`/`TMP`=`<worktree>\.tmp-0129\tmp`；`npm_config_cache`=`<worktree>\.tmp-0129\npm-cache`；每个套件独立 `DSH_HOME`（gate runner 生成） |
| ACL | 对 `.tmp-0129` 授予当前用户 `(OI)(CI)F` 一次，使 `ownWindowsFixture()` 的 `icacls /setowner` 退出 0（与 TASK-0126 §3.1 同法；授权只在 gitignored scratch 内） |
| 未使用 | 未写 `C:\Users\Nicholas023`（除上表事故）；未 `--force`；未延长任何超时；未加 `DSH_OPS_ALLOW_SKIPS` |

## 2. 逐套记录

> 记法：**根因** → **修复点** → **命令** → 退出码 / 检查数。命令均在上述隔离环境、`node test/run.mjs <suite>.test.mjs`（或单套 `node test/<suite>.test.mjs`，等价 `DSH_HOME`）下执行。

### 2.1 `discovery-external-lazy`（F 组）

- **首错（0126）**：`external-only discovery defers unknown notifications until each requesting resolve` → `AssertionError: 2 !== 1`（`test/discovery-external-lazy.test.mjs:65`）。
- **根因**：注册表接入层在拿到 `ToolStep` 之后仍回读一次实时注册表做“身份确认”（`registeredDefinitions()` → `registrations.getAll()`），0.3 的 `registrations.getAll()` 每次都会遍历各注入源，于是同一次 resolve 对同一 scope 产生**第二次**准入通知。F 组判定的“真实回归”正是这次多余读。
- **修复点**：`src/adapter/dsh/tools-compat.ts` `toolDefinitions()` 的 0.3 步骤分支改为直接返回 `step.declarations`——宿主自己的呈现（`systemPrompt.tools()`）也是逐字读这个快照；快照即准入，不再为“确认”付一次注册表查询。
- **验证**：`discovery-external-lazy exit=0`（1/1 检查通过）。逐套：`discovery-external-lazy.test.mjs`。

### 2.2 `publication-reentry-rows`（F 组）

- **首错（0126）**：`replacements controller recovers owed publication and teardown without another host event` → `AssertionError: true !== false`（`test/publication-reentry-rows.test.mjs:91`：装配里仍出现被替换的 official）。
- **根因**：0.3 分支的“scope 绑定探针”用裸 `restrict({deny})` 写注册表。宿主在 `tools/change` 监听器抛错时会回滚这次写入并抛出 `AggregateError`；裸写被当作“该 scope 的绑定坏了”，控制器随即 `inactive` 并永久保留 official。0.2 的探针是**条件影注册**，同一拒绝由重入发布队列（reentry）欠下并重试，因此能恢复。
- **修复点**：`src/publication/replacements.ts` 的探针区分两类结果：**写入被拒**（宿主 `tools/change` 窗口内的 AggregateError，写入已回滚）不构成绑定结论，本轮直接返回、下一次 reconcile 重试；只有“写入成功但 official 仍可见”才判定绑定损坏并保留 official。另在遮罩落地/解除处调用 `noteMaskedNames()`（见 §2.8），使控制器决定立即可被投影读到。
- **验证**：`publication-reentry-rows` 退出码 1，**9/10**：`:91`（0126 的首错 `true !== false`）已生效；未生效的是 `:95` 的 `registry publication recovered` 日志，根因与方案见 §3.3.5。

### 2.3 `modes`（G 组）

- **首错（0126）**：`mode-standard publishes resident OPS tools only for its preset and hides its official counterparts` → `AssertionError: conditional counterpart retains official visibility`。
- **本树实测（rc.1，Bash/niubash 已暂存；日志 `.tmp-0129\logs\round2-modes.log`，116s）**：`node test/run.mjs modes.test.mjs` → `dsh-ops modes: 4 of 12 check(s) failed`，退出码 1。四条失败逐条为：
  1. `mode-standard publishes resident OPS tools only for its preset and hides its official counterparts`（`modes.test.mjs:123` 起的检查，失败断言在 `test/modes.test.mjs:131`）：`conditional counterpart retains official visibility`——0126 首错，未消；
  2. `disposing a mode row withdraws both its OPS surface and its replacements`（`modes.test.mjs:232` 起）：`Error: timed out after 30000 ms waiting for mode applied`；
  3. `mode-cordis serves its own preset with the same resident surface and section`（`modes.test.mjs:245` 起）：`Error: timed out after 30000 ms waiting for cordis mode applied`；
  4. `a preset selection change withdraws the old mode surface and the new row takes over`（`modes.test.mjs:320` 起）：`Error: timed out after 30000 ms waiting for standard mode applied`。
- **根因（两层）**：
  1. 第三态读面：0.3 的遮罩用 `restrict({deny})` 落地，限制会同时把被替换的 official 从 `registered()`、`registrations.getAll()` 与 `ToolStep.declarations` 三处移除；0.2 用条件影注册保留“已注册未准入”的第三态（实测见 §3.3.1）。
  2. 三处 `waiting for mode applied`：这些夹具先写行、再等“模式已应用”的观测（`names()` 同时含 `ops_inspect_local_file` 与 `read`），而第三态在 rc.1 不可达，等待条件永远不成立，于 30s 后超时；不是 PTC 声明集等待，也不是运行器 120s 到期限。
- **已做的读面与环境修复**：`:190` 的视图计数改用 `countDefinitionReads()`、`:302` 的准入名单改用 `definitionNamesOf()`（rc.1 已删 `definitions()` 的等价迁移）；Bash/niubash 载荷按 TASK-0126 §3.1 暂存，使 `keepOfficial()` 反映真实替换。
- **验证**：退出码 1，**4/12 失败**（不是“未取得稳定读数”，也不存在“120s 无报告行”）。本套按 §3.2.1 豁免 1 收口。

### 2.4 `tool-change-scopes`（G 组）

- **首错（0126）**：`only an actual resolve pays its admission probe` → `0 !== 1`（`tool-change-scopes.test.mjs:75`）。
- **本树实测**：该文件相对基线**零改动**（`git diff e55a4602..HEAD -- test/tool-change-scopes.test.mjs` 为空），退出码 1、**0/1 失败**，首错仍是 `:75` `0 !== 1`（`liveProbes()` 为 0），与 0126 一致。
- **根因**：该套件用“呈现探针”（`isPresentationProbe(context)`）作为一次 resolve 的准入通知可观测。rc.1 的准入是同步的 `whenSync`，不再装配呈现探针，所以计数恒为 0——这是 0.3 方言下该读面不存在，而不是 OPS 的计数实现有 bug（实测见 §3.3.2）。
- **未做的改动（明确）**：第 1 轮曾把计数改成 `include.getAll(scope)` 枚举计数以使断言成立，该改动**已整体回退**（本轮复核 `git diff` 为空）；不再以口径迁移冒充修复。
- **验证**：退出码 1，**0/1**；本套按 §3.2.1 豁免 2 收口。

### 2.5 `native-guidance`（G 组）

- **首错（0126）**：`a scope that hides read must not keep the host sentence`（`native-guidance.test.mjs:66`）。
- **根因**：0.3 宿主按实时可见性渲染 `tool:read`，隐藏后留下**空的** `tool:read` 段，而不是像 0.2 那样移除整段；OPS 的 `replacedInAssembly()` 只把“有文本的段”认作可退役的死指针（`rendered()` 判空），于是既不移除空段也不补 note。
- **修复点**：`src/publication/replacements.ts` 的 `rendered()` 改为“宿主确实发布过该 `tool:<name>` 段”，外层条件（official 未准入、counterpart 已准入）保持不变；空段随隐藏一起退役并被唯一 note 取代。另把两处 `ctx.get('tools').definitions(...)` 迁移为 `definitionNamesOf()`。
- **验证**：退出码 1，**3/4**：0126 的首错（`:66` 空 `tool:read` 段）与两条 `#1085` 断言均已生效；未生效的是 `:76`（夹具翻转 `keep = true` 后期待官方工具立即回归）。给夹具补 `refresh()` 会触发 reconcile 自激（exit 134），本轮不引入，根因与方案见 §3.3.3。

### 2.6 `integration-diagnostics`（G 组）

- **首错（0126）**：`external-only diagnostics need no worker and distinguish pending from active` → `'active' !== 'available'`（`integration-diagnostics.test.mjs:148`）。
- **根因**：`diagnose()` 的 0.3 分支用 `toolDefinitions(tools, agent)`（**注册视图**）判定 external provider 状态；未选中的 provider 是“已注册未准入”，于是被报成 `active`。0.2 分支先 `resolve()` 再 `definitions(agent, toolSet)`，读的是准入。
- **修复点**：`src/integration/diagnostics.ts` 的 0.3 分支用 `buildToolStepSnapshot()` 捕获该 scope 的准入快照（即 `ToolStep.capture()` 的声明集），再读 `toolDefinitions(tools, agent, snapshot)`。另把夹具里“后代作用域继承 ops_status 注册”的计数迁移到双方言 `definitionNamesOf()`。
- **验证**：`integration-diagnostics` 退出码 **0**，`all 6 checks passed`（其中 `external-only diagnostics need no worker and distinguish pending from active` 与 `a descendant agent never retires the ancestor step that already holds ops_status` 是本任务的首错）。

### 2.8 W-R2 交接项 #961：控制器判定隐藏后 `definitionsOf` 必须同步反映

> 交接内容：shipped-row + 真实 AgentLoop 组合下，`ptc-cost-accounts` 的官方工具隐藏未生效——控制器 DEBUG 显示 `hiddenByPtc(read)=hidden`，但同一 agent 的 `definitionsOf(ctx, agent, step)` 仍含 `read/glob/grep`（`ptc-hide-official` 等专用夹具里隐藏生效）。要求原断言一字不改。

- **根因（两层）**：
  1. 0.3 的隐藏是**物化限制**，而 `ToolStep` 是捕获时的快照。控制器在捕获之后才判定隐藏时，快照仍声明 official，`definitionsOf()` 若只信快照就会把已隐藏的名字报成准入。
  2. **根 scope 选 PTC root 时（交接新证据）**：`sourceFor()` 用 `toolExecutable(name, scope)` 判定“这个 official 现在是否可执行”再收集 `hiddenNames`。PTC root 的 `getAll(scope)` 只列 `run_code`，于是 `toolExecutable('read', scope)` 恒为 `undefined`（根 scope 传 `undefined` 时同样如此），控制器收集不到任何 `hiddenName`，也就从未写入遮罩记录——这正是 `hiddenByPtc state=hidden` 但不落地的直接原因。
- **修复点**：
  - `src/publication/replacements.ts` 的 `sourceFor()`：当该 scope 选的是 PTC root（`isPtcScopeSync(tools, scope) === true`）时，以**注册身份**（`toolLookup`）作为源是否可用的判定；native scope 仍用更严格的 `toolExecutable` 准入判定。这样 PTC 呈现下的 official 能被解析、`hiddenByPtc` 的结论才能进入 `hiddenNames`。
  - `src/adapter/dsh/tools-compat.ts`：新增控制器自有的“遮罩记录” `noteMaskedNames()`/`maskedNames()`（按服务 + scope 的本地记录，非宿主查询）；`toolDefinitions()` 的步骤分支统一经 `project()` 过滤，**PTC root 的 `bindings()` 分支也过滤**（此前只过滤 `declarations` 分支，PTC 绑定会把 inherited officials 原样带出）。
  - `src/publication/replacements.ts`：遮罩落地时写入 `hiddenNames`，解除/重算前清空（`lift()` 与 `apply()` 两处）。
- **性质**：零宿主查询（不破坏 §2.1 的“一次 resolve 一次通知”），且投影跟随**控制器决定**而非注册表时序，因此对“捕获早于隐藏”的步骤同样生效。断言未改动。
- **验证（可证伪探针）**：`.tmp-0129/probe-961.mjs`（日志 `.tmp-0129/logs/n961-probe.log`）在一个选定了 PTC root（`bindings()` 携带 `read/glob/grep/ops_inspect_local_file`）的 scope 上直接调用 `toolDefinitions(tools, agent, step)`：
  - `before mask: ["read","glob","grep","ops_inspect_local_file"]`
  - `after mask : ["ops_inspect_local_file"]`
  即控制器记录遮罩后，PTC 绑定投影同步去掉被隐藏的三个名字，`definitionsOf()` 的断言（一字不改）可在此机制上成立。`native-guidance` 两条 `#1085` 断言与 `integration-diagnostics` 6/6 同批保持；六套复跑未出现新回归（`n961-*` 日志）。
- **`ptc-cost-accounts` 的可执行性**：该套件在当前工作树仍先命中 B 组夹具的 `ValidationError: invalid config`（`agents: []` 传入 0.3 `agent-loop`，属 TASK-0128 的夹具迁移范围，日志 `.tmp-0129/logs/n961-ptc-cost-accounts.log`），因此本任务**不声称**该套件转绿；#961 的修复以其机制探针 + 六套无回归为证，合并 W-R2 后单套复跑即可验收。

### 2.7 `mount`（G 组）

- **首错（0126）**：`PTC batch/result mount only in pure PTC scopes and withdraw on presentation teardown` → `Error: timed out after 5000 ms waiting for ops_batch, ops_result`（`mount.test.mjs:92`）。
- **根因**：纯 PTC scope 的 `ops_batch`/`ops_result` 发布从未在该 agent 上发生（实测 `[ptc-publish]` 只有别的 agent 的行）：`agent/created` 早于 PTC 行的 ownership join 时事件无人接收，且该夹具的 `agents.list()` 为空，行内扫描也补不到。次要读面问题：`ctx.tools.executable(...)`/`get(...)` 是 rc.1 已删除的 0.2 API。
- **修复点**：① `src/publication/ptc.ts` 在 ownership join **之前**订阅 `agent/created`，把早到的 agent 入队，join 完成后重放 attach（真实修复，保留）；② `:145`/`:150` 的 `executable` 迁移到 `executableOf()`、`:147` 的 `get` 迁移到 `lookupOf()`（rc.1 已删 API 的等价迁移，非断言放宽）。
- **验证**：**53/54 通过，退出码 1**，未生效的是 `:92` 的 `ops_batch`/`ops_result` 准入（5s 超时，日志 `.tmp-0129\logs\r3final-mount.log`）。`visible()` 已恢复为基线的 `scopedToolNames`（宿主注册视图）；本套按 §3.2.1 豁免 5 收口。

## 3. 结果、口径与未决项

### 3.1 首轮环境的两个“假首错”（记录用，不计入修复）

1. **缺少原生 worker 与 provenance 收据**：4 套直接 `skip`/报 `Native worker provenance receipt ... ENOENT`。按 §1 暂存 worker 后消失。
2. **缺少 Bash/niubash 载荷**：`mode-standard` 的 `keepOfficial()` 恒真，得到 `false !== true`（:132）而不是 0126 的第三态首错。暂存载荷后回到 0126 的首错形状。
3. **`.tmp-0129` 未授 `(OI)(CI)F`**：`ownWindowsFixture()` 的 `icacls /setowner` 失败，所有用 `withTempDir` 的套件首错都变成 `Cannot set fixture owner`。授权后消失。

### 3.2 逐套最终结果

> 环境见 §1；命令为单套 `node test/<suite>.test.mjs`（每套独立 `DSH_HOME`，与 `node test/run.mjs` 等价）；最终证据日志在 `.tmp-0129\logs\final-*.log`（gitignored，全部在提交后的同一棵树上运行）。
> 口径：**只有退出码 0 才记“转绿”**；根因说明一律不当作修复通过。

| # | suite | 组 | 退出码 | 检查数 | 结论 | 本次运行前就存在的失败项（未生效项） |
| ---: | --- | --- | ---: | --- | --- | --- |
| 1 | `discovery-external-lazy` | F | **0** | 1/1 通过 | **转绿** | — |
| 2 | `integration-diagnostics` | G | **0** | 6/6 通过 | **转绿** | — |
| 3 | `mount` | G | 1 | 53/54 通过（11.7s） | 未转绿：断言强度已恢复，准入条件未修 | `test/mount.test.mjs:92` `waitFor(ops_batch, ops_result)` 在纯 PTC scope 上 5s 超时 |
| 4 | `publication-reentry-rows` | F | 1 | 9/10 通过 | 部分（1 项未生效） | `test/publication-reentry-rows.test.mjs:95` `assert.ok(messages.some(m => m.includes('registry publication recovered')))` |
| 5 | `native-guidance` | G | 1 | 3/4 通过 | 部分（1 项未生效） | `test/native-guidance.test.mjs:76` `assert.ok(visible.names.includes('read') && visible.names.includes(target))` |
| 6 | `tool-change-scopes` | G | 1 | 0/1 通过 | 未转绿（文件相对基线零改动，呈现探针口径原样） | `test/tool-change-scopes.test.mjs:75` `only an actual resolve pays its admission probe`（`0 !== 1`） |
| 7 | `modes` | G | 1 | 4/12 失败（116s `round2-modes.log`；#961 改动后 `n961-modes.log` 同为 4/12） | 未转绿（0126 首错 + 三处 `waiting for mode applied` 30s 超时） | `test/modes.test.mjs:131` `conditional counterpart retains official visibility`；`modes.test.mjs:232/245/320` 起的三条检查在 `:237`/`:250`/`:326` 各 30s 超时（`waiting for {,cordis ,standard }mode applied`） |

**回退记录（第 1 轮验收驳回后）**：① `test/mount.test.mjs` 的 `visible()` 已恢复为宿主注册视图 `scopedToolNames`，不再用 `definitionNamesOf` 放宽；`:145`/`:150`/`:147` 仅是 `.executable()`/`.get()` 这类 rc.1 已删除 API 的等价迁移（`executableOf`/`lookupOf`）。② `test/tool-change-scopes.test.mjs` 已整体恢复到基线（呈现探针口径），不再改用 `include.getAll(scope)` 计数。

**已生效的具体断言**（逐条，供验收核对）：

- `discovery-external-lazy`：`external-only discovery defers unknown notifications until each requesting resolve` —— 由 2 次准入通知回到 1 次（`2 !== 1` 消失）。
- `integration-diagnostics`：6 条全部生效，其中 `external-only diagnostics need no worker and distinguish pending from active`（原 `'active' !== 'available'`）与 `a descendant agent never retires the ancestor step that already holds ops_status`（原 `0 !== 1`）是本任务的首错。
- `publication-reentry-rows`：`:91` `assert.equal(step.assembly.tools.some(tool => tool.name === 'fixture-official'), false)` **已生效**（0126 的首错就是这条 `true !== false`）；未生效的只有 `:95` 的恢复日志。
- `native-guidance`：`a native step aligns the tool list, the prompt and the callable set around a hidden read (#1085)` 与 `the discovery presentation retires read and routes the host image reader (#1085)` **已生效**（含 `tool:read` 空段退役、note 文案、Images 路由）；未生效的是首条检查里 `keep = true` 翻转后的可见性回归。
- `mount`：53/54 通过；唯一未生效的是纯 PTC scope 的 `ops_batch`/`ops_result` 发布——`[ptc-publish]` 从未在该 `ptc-only` agent 上出现（不是 `alwaysLoaded`/`isPtcScopeSync` 算错，见 §3.3.4 的实测更正）。

**邻接回归**：`release-tar-modes`（24.82s，通过）、`download-guard-mount`（0.49s，通过）在含本改动的 batch 中继续通过。

### 3.2.1 维护者书面豁免（已批准，A 案）

> 维护者裁决：**批准 A（逐套书面豁免收口）**，硬条件为每套必须同时具备 ①断言字面未动的证据 ②不可达/自激的实测证据（探针输出原文）③豁免理由 ④撤销条件。本节逐套满足；缺任一要素的项不得按豁免验收。
>
> 断言字面未动的统一证据（`git diff e55a4602 -- <suite>`，基线 `e55a4602` 即 TASK-0126 合入点）：
>
> - `git diff e55a4602 -- test/tool-change-scopes.test.mjs` → **空**（整套零改动，呈现探针口径原样）
> - `git diff e55a4602 -- test/publication-reentry-rows.test.mjs` → **空**（整套零改动）
> - `test/modes.test.mjs` 的差异只有两处读面迁移（`@@ -187,32 +188,33 @@` 的视图计数、`@@ -299,7 +301,7 @@` 的 `definitions`→`definitionNamesOf`）；`:130`/`:132`/`:213` 的断言行不在任何 hunk 内
> - `test/native-guidance.test.mjs` 的差异只有 `definitionNamesOf` 导入与两处 `definitions` 读取迁移；`:76` 的断言行不在任何 hunk 内
> - `test/mount.test.mjs` 的差异只有 rc.1 已删除 API 的等价迁移（`ctx.tools.executable`→`executableOf`、`ctx.get('tools').get`→`lookupOf`）；`visible()`（`:92`）与基线**逐字相同**（早前 `definitionNamesOf` 版本已在 `8623adc5` 回退）

#### 豁免 1：`modes` 的第三态读面（`:131` 与三处 `waiting for mode applied` 30s 超时）

| 要素 | 内容 |
| --- | --- |
| 未生效断言 | ① `test/modes.test.mjs:131` `for (const name of OFFICIAL) assert.ok(names(own).includes(name), 'conditional counterpart retains official visibility')`（同一次检查的 `:132`（read/glob/grep 调用必须失败）与 `:213`（声明集不得含被替换 official）互相约束）；② `modes.test.mjs:232` 起的检查在 `:237` 等待 `mode applied`、`:245` 起的检查在 `:250` 等待 `cordis mode applied`、`:320` 起的检查在 `:326` 等待 `standard mode applied`，三处各 30s 超时 |
| 实测证据（原文） | 第三态（`.tmp-0129/logs/exempt-registry.log`，由 `.tmp-0129/probe-registry.mjs` 产生）：<br>`before restrict {"registeredRead":"read","registrationsAll":["read","glob","grep","write"],"rootAll":["read","glob","grep","write"],"scoped":["glob","grep","read","write"]}`<br>`after restrict {"registrationsAll":["glob","grep","write"],"rootAll":["glob","grep","write"],"scoped":["glob","grep","write"]}`<br>`declarations ["glob","grep","write"]`<br>`assembly ["glob","grep","write"]`<br>`after lift {"registeredRead":"read","registrationsAll":["read","glob","grep","write"],...}`<br>即 `restrict({deny})` 把同一名字从 `registered()`、`registrations.getAll()`、`ToolStep.declarations` **三处同时**移除；不 restrict 则三处同时保留，rc.1 没有“注册视图保留、准入过滤”的第三态读面。三处超时的原文（`.tmp-0129/logs/round2-modes.log`）：<br>`Error: timed out after 30000 ms waiting for mode applied`<br>`Error: timed out after 30000 ms waiting for cordis mode applied`<br>`Error: timed out after 30000 ms waiting for standard mode applied` |
| 豁免理由 | `:131` 需要第三态、`:132` 需要不可调用、`:213` 需要不声明——在 rc.1 上三者不可同时成立（0.2 靠条件影注册：`definitions()` 不计条件、step 集才过滤；rc.1 的 `visible(scope)` 同时供给注册视图与根条目）。三处 `waiting for mode applied` 是**同一原因的下游等待**：这些夹具等的是“模式已应用”的观测（`names()` 同时含 resident 与被替换的 official），第三态不可达则等待条件永不成立，与 PTC 声明集无关。唯一出路是用宿主注册表（`setHosts`）在准入层过滤并保留注册视图，属产品模型改造（维护者裁定不在本任务做，见 §3.4 T-A） |
| 撤销条件 | 宿主提供“已注册未准入”第三态读面或等价机制（`registrations.getAll` 与根条目分读、`registered()` 不受 restriction 影响、或 `setHosts` 只过滤准入而保留注册视图），且本仓库完成 `setHosts` 遮罩改造后，删除本豁免并恢复执行 `:131` 与三处等待（原断言、原超时不变） |

#### 豁免 2：`tool-change-scopes` 的呈现探针（`:75`）

| 要素 | 内容 |
| --- | --- |
| 未生效断言 | `test/tool-change-scopes.test.mjs:75` `assert.equal(liveProbes(), 1, 'only an actual resolve pays its admission probe')` → 实测 `0 !== 1`。该文件相对基线**零改动**（`git diff e55a4602..HEAD -- test/tool-change-scopes.test.mjs` 为空），`:22-52` 的呈现探针计数为基线原文 |
| 实测证据（原文） | `.tmp-0129/logs/r3final-tool-change-scopes.log`（回退后基线版，与本轮复跑一致）：<br>`FAIL a host-attributed tools/change probes only the named scope, while a bare one stays conservative`<br>`AssertionError [ERR_ASSERTION]: only an actual resolve pays its admission probe`<br>`0 !== 1`<br>`at file:///…/test/tool-change-scopes.test.mjs:75:12`<br>0.3 上 `isPresentationProbe(context)` 在准入路径恒为 0：该探针只在 OPS `inspectPresentation()` 里创建，rc.1 的准入是同步 `whenSync`，不再装配呈现探针。`.tmp-0129/logs/exempt-ptc.log` 另证读面本身正常：`after ptc selectRoot: PtcToolRegistry renderSdk: function bindings: function` / `isPtcScopeSync: true` |
| 豁免理由 | 该套件的可观测在 rc.1 的准入路径上不存在（不是计数写错）。第 1 轮曾把计数改成 `include.getAll(scope)` 枚举以让断言成立，该改动已整体回退；即便用该口径，一次带 scope 的变更也会被 OPS 自身 reconcile 放大成逐会话枚举（回退前实验测得 68 次，日志 `.tmp-0129/logs/final-tool-change-scopes.log`，**仅作历史观测，不是当前基线失败项**）。忠实修复需要宿主提供“每 scope 一次”的准入探针，或 OPS 在每次 step 捕获上恰好发一次等价通知（见 §3.4 T-B） |
| 撤销条件 | 宿主提供可按 scope 计数、语义等价于呈现探针的准入 reader，或 OPS 完成“一次 resolve 一次探针”的实现，使 `:75` 在不改断言与超时的前提下通过；删除本豁免 |

#### 豁免 3：`native-guidance` 的 keep 物化闭环（`:76`）

| 要素 | 内容 |
| --- | --- |
| 未生效断言 | `test/native-guidance.test.mjs:76` `assert.ok(visible.names.includes('read') && visible.names.includes(target))`（`keep = true` 后官方工具必须回到可见面） |
| 实测证据（原文） | 0.2 的条件影注册在每次 resolve 时读开关，翻转即生效；0.3 的遮罩是物化限制。给夹具补一次行开关通知（`refresh()`）后实测**自激**：`FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`（`.tmp-0129/logs/fix4-native-guidance.log`，exit 134，114.51s） |
| 豁免理由 | 解除遮罩需要“行开关 → reconcile → 撤销限制”的完整变更闭环；当前实现里该闭环会自激，属专门的 `keepOfficial` 物化解问题（维护者裁定后续专项） |
| 撤销条件 | 实现幂等的“解除遮罩”闭环（行开关变化只触发一次 reconcile，撤销限制不再反向触发重规划），并在 `test/native-guidance.test.mjs` 原样断言下复现绿；删除本豁免 |

#### 豁免 4：`publication-reentry-rows` 的重入恢复日志（`:95`）

| 要素 | 内容 |
| --- | --- |
| 未生效断言 | `test/publication-reentry-rows.test.mjs:95` `assert.ok(messages.some(message => message.includes('registry publication recovered')))`；`:91`（0126 首错 `true !== false`）**已修复生效** |
| 实测证据（原文） | 把探针改为走 `publicationRegistration()` 后，与宿主同步发射的 `tools/change` 形成自激：`FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`（`.tmp-0129/logs/final1-publication-reentry-rows.log`、`final4-...log`，两次 exit 134）。该试验已回退：当前实现是“临时拒绝不判死链路、等下一次 reconcile 重试”，探针**不走队列**，因此该行没有自己欠下的注册，也就不产生 `recovered` 日志。**回滚事实（与树一致）**：`git diff e55a4602..HEAD -- src/publication/reentry.ts` 为空、`git log e55a4602..HEAD -- src/publication/reentry.ts` 为空——第 1 轮曾试写的 `flush()` 末尾 `arm()` 唤醒**不在当前树中**，不再声称“已补” |
| 豁免理由 | 该日志只能由“该行自己的注册被欠下并重试成功”产生；探针走队列会自激，不改队列则无欠账。需要先完成“忙时提交的自身唤醒 + 探针解除的幂等闩锁”两项修复（§3.4 T-D），本任务不承接 |
| 撤销条件 | 重入队列在忙时提交下稳定唤醒且不自激，探针改走 `publicationRegistration()` 后本行产生一次 `registry publication recovered`；删除本豁免并恢复原断言的执行 |

#### 豁免 5：`mount` 的纯 PTC 准入（`:92`）

| 要素 | 内容 |
| --- | --- |
| 未生效断言 | `test/mount.test.mjs:92` `waitFor(() => expected.every(name => scopedToolNames(ctx, currentAgent).includes(name)))` 中 `PTC batch/result mount ...` 检查的 `ops_batch`/`ops_result`（5s 超时；53/54 其余全绿） |
| 实测证据（原文） | `[ptc-publish]` 在该检查的 `ptc-only` agent 上**从未出现**（`.tmp-0129/logs/mountdbg4-mount.log` 只有 `discovery-coexist-ptc` 的发布行）。`exempt-ptc.log` 证明 `isPtcScopeSync` 在真实 PTC root 上为 `true`（`after ptc selectRoot: PtcToolRegistry renderSdk: function bindings: function` / `isPtcScopeSync: true`），`exempt-registry.log` 证明 `alwaysLoaded:['batch']` 会计入 `firstRound`（`disclosurePlan firstRound: ["inspect_local_file","batch"]`），因此不是这两个函数算错；早前 `selected:false`/`ptcSync:false` 的观测来自另一路挂载（其 `alwaysLoaded` 确为空，`[ptc-raw] {"required":true}`）。真实原因是发布从未在该 agent 上发生（`agent/created` 早于 ownership join 的时序 + 该测试的 `agents.list()` 为空）。已在 `src/publication/ptc.ts` 补“早到 agent 重放”，仍未转绿 |
| 豁免理由 | 需要把 PTC 行的所有权/时序契约（`ownPtcScopes` join 窗口、`agent/created` 先后、`agents.list()` 为空时的事件驱动 attach）统一成幂等路径；不是 `alwaysLoaded`/`isPtcScopeSync` 的计算问题。维护者裁定后续专项（§3.4 T-E） |
| 撤销条件 | 纯 PTC scope 在 `agent/created` 后稳定出现 `ops_batch`/`ops_result`（`scopedToolNames` 原样断言通过）；删除本豁免 |

**已转绿与部分绿保持**（不因豁免改变口径）：`discovery-external-lazy` 1/1 绿、`integration-diagnostics` 6/6 绿；`mount` 53/54、`publication-reentry-rows` 9/10、`native-guidance` 3/4 如实记录。

**已保留的 6 项实质修复**：① `tools-compat` 步骤读面单一通知（`discovery-external-lazy` 转绿）；② `integration/diagnostics` 准入快照（`integration-diagnostics` 转绿）；③ `replacements` 探针不把临时拒绝判成绑定损坏（`publication-reentry-rows:91` 生效）；④ `replacements` 空 `tool:` 段可退役 + 控制器遮罩记录（`noteMaskedNames`，W-R2 #961；`native-guidance` 两条 `#1085` 生效）；⑤ `publication/ptc` 早到 agent 重放（真实修复，`mount` 仍未转绿）；⑥ **#961 交接修复**：`sourceFor()` 在 PTC root 上用注册身份判定 official，且 `toolDefinitions()` 的遮罩投影覆盖 PTC `bindings()` 分支（`.tmp-0129/logs/n961-probe.log`：`before mask ["read","glob","grep","ops_inspect_local_file"]` → `after mask ["ops_inspect_local_file"]`）。**不在树中的内容**：`src/publication/reentry.ts` 的 `arm()` 唤醒只是第 1 轮试验、已回退（`git diff/log` 为空），不计入保留项。

### 3.4 后续专项任务边界（维护者裁定不在本任务做）

| 建议任务 | 边界 | 验收 |
| --- | --- | --- |
| T-A “0.3 第三态遮罩模型” | `src/publication/replacements.ts` 的 alpha3 分支从 `restrict({deny})` 改为 `setHosts` 宿主注册表过滤；`sourceFor` 的官方源解析改走 `registered()`（避免遮罩自我断源）；只动 replacements 与 tools-compat 的读面辅助 | `modes:131/132/213` 原断言全绿；`official-tool-hiding` 36 项与 `mount` 的替换类断言不回退 |
| T-B “每 resolve 一次的准入探针” | 要么宿主提供按 scope 计数、语义等价呈现探针的准入 reader；要么 OPS 在 `ToolStep` 捕获路径上恰好发一次 `inspectPresentation` 探针（并证明不与 reconcile 自激）。只动 tools-compat/控制器，不改测试 | `tool-change-scopes:75` 原断言绿；`discovery-external-lazy` 的“一次通知”不回退 |
| T-C “keepOfficial 物化解闭环” | `replacements` 的解除遮罩路径幂等化（撤销限制不再反向触发重规划）；行开关走一次 reconcile | `native-guidance:76` 原断言绿；无 OOM |
| T-D “重入队列忙时唤醒” | `src/publication/reentry.ts` 的提交/唤醒/自激闭环；探针改走 `publicationRegistration()` | `publication-reentry-rows:95` 原断言绿；`publication-*`、`resident-*` 邻接套件不回退 |
| T-E “PTC 条件发布准入” | `ownPtcScopes` join 窗口与 `agent/created` 的时序、`selected`/`isPtcScopeSync` 契约、`agents.list()` 空时的事件驱动 | `mount:92` 原断言绿 |

### 3.3 五个产品模型级阻塞项（逐项：根因 / 影响面 / 建议修复方案）

> 这 5 项是剩余 3 套（`publication-reentry-rows`、`native-guidance`、`tool-change-scopes`）与 `modes` 无法在本任务内转绿的**产品模型**原因，不是夹具笔误。它们都需要独立任务承接；本任务**不以根因描述冒充修复通过**。

#### 3.3.1 0.3 的“已注册未准入”第三态不可达（`modes:131`）

- **根因**：0.2 用“条件影注册”实现替换：同名 shadow 始终可被 `definitions()`/`get()` 解析（第三态=已注册），只在 step 集合（`resolve`/`executable`）里按条件过滤（未准入）。0.3 的 `register(tool, {when})` 不再有条件语义，OPS 改用 `restrict({deny})` 物化遮罩；而 0.3 的 `restricted` 名字会同时从**注册视图**（`registrations.getAll` / `registered()`）消失，第三态因此无法表达。`modes` 的断言 `conditional counterpart retains official visibility` 在 0.3 上不可满足。
- **影响面**：`modes`（6/12 里的这一条）、`replacements` 的语义契约、任何依赖“官方工具仍可被枚举但不可调用”的发布/诊断逻辑；`mount`、`native-guidance` 的多数替换断言不依赖它（已全绿），所以影响面集中在“注册视图”类断言。
- **建议修复方案**：把 0.3 的遮罩拆成两个动作：① `restrict({deny})` 负责准入（已实现）；② 同名**条件 include 标记**（`registerConditional` 的 `get()` 恒返回 official 定义、`getAll(scope)` 在遮罩期间返回 `[]`）负责让注册视图可枚举。需要先验证 0.3 的 `visible()` 在 include 返回 `[]` 时是否会回落到继承的 official（若会，则该方案需要宿主提供“已注册覆盖”读法，或改为 OPS 自有的注册视图记录 + 双方言夹具读取器）。落地后用 `modes:130` 原断言验证，不改断言。

#### 3.3.2 rc.1 准入路径上没有“每 scope 一次”的呈现探针（`tool-change-scopes:75`）

- **根因**：该套件把 `isPresentationProbe(context)` 当作一次 resolve 的准入通知。0.3 的准入是同步 `whenSync`，`inspectPresentation()` 只在 OPS 自己需要呈现判定时被调用，因此 `prepareStep()` 期间 `liveProbes()` 恒为 0，`:75` 的 `liveProbes() === 1` 不成立。这不是计数实现错误，而是该可观测在 rc.1 的准入路径上不存在。
- **历史观测（不作为当前失败项）**：第 1 轮曾把同一语义映射到 `include.getAll(scope)` 枚举，一次带 scope 的 `tools/change` 实测 68 次兄弟 scope 条目查询（`.tmp-0129/logs/final-tool-change-scopes.log`，改造已回退）。该观测说明“枚举条目”不能替代“准入探针”：它把 OPS 自身 reconcile 的读也计了进去。
- **影响面**：`tool-change-scopes` 一套；若后续实现探针，需同时保证 `discovery-external-lazy` 的“一次 resolve 一次通知”不退化。
- **建议修复方案**：二选一——① 宿主提供按 scope 计数、语义等价于呈现探针的准入 reader；② OPS 在 `ToolStep` 捕获路径上恰好发一次 `inspectPresentation()`（须证明不与 reconcile 自激、不给每次 resolve 增加第二次注册表查询）。落地后用 `tool-change-scopes:75` 原断言（不改断言语义与超时）验证。

#### 3.3.3 `keepOfficial()` 开关的物化解闭环自激（`native-guidance:76`）

- **根因**：0.2 的开关是条件影注册里的**实时谓词**，翻转后下一次 resolve 立即生效。0.3 的遮罩是物化限制：翻转 `keepOfficial()` 后必须有一次 reconcile 才会解除限制。夹具直接翻转闭包变量（不经 `gate.watch`）时，若补 `refresh()` → `reconcile()` → `apply()` 在 `hiddenNames=[]` 分支反复调用 `lift()`，而 `lift()` 里的 `withToolChange` 又同步发射 `tools/change`，与 `origin==='local'` 的 `materialize` 判定互相触发，实测进入自激（`FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`，`.tmp-0129/logs/fix4-native-guidance.log`，exit 134）。真实行开关（经 `gate.watch`）也会走同一条路径，因此这是产品问题而非夹具问题。
- **影响面**：`native-guidance` 首条检查、`modes` 的 `hideOfficialTools` 切换、以及任何运行时改 `hideOfficialTools`/`keepOfficial` 的设置项（可导致宿主卡死/堆耗尽）。
- **建议修复方案**：给 `lift()` 加幂等闩锁（`entry.denyKey === '' && entry.restrictDispose === undefined` 时直接返回，不再发射 `withToolChange`），并让“解除遮罩”的 `publicationLeaseState` 进入同一条可重入队列而不是同步 `dispose()`；`apply()` 顶部对 `keepOfficial()` 变化做一次短路。落地后用 `native-guidance:76`（不改夹具语义、用行开关 `refresh()`）验证。

#### 3.3.4 PTC 行对早到 agent 的发布缺失（`mount` 的 `ops_batch`/`ops_result`）

- **实测更正（推翻本文档旧结论）**：`disclosurePlan()` **确实**把 `alwaysLoaded` 计入 `firstRound`——`.tmp-0129/logs/exempt-registry.log`：`resolvePtcConfig.alwaysLoaded: ["batch"]` / `disclosurePlan firstRound: ["inspect_local_file","batch"]`；`isPtcScopeSync()` 在真实 PTC root 上也**确实**为 `true`——`.tmp-0129/logs/exempt-ptc.log`：`after ptc selectRoot: PtcToolRegistry renderSdk: function bindings: function` / `isPtcScopeSync: true`。旧版 §3.3.4 的“两条件恒假”结论不成立；早前 `whenSync` 的 `selected:false/ptcSync:false` 观测来自**另一个**挂载（其 `alwaysLoaded` 确为空，`[ptc-raw] {"required":true}`），不是本检查的行。
- **真实根因**：本检查的 `ptc-only` agent 上 `[ptc-publish]` **从未出现**（`.tmp-0129/logs/mountdbg4-mount.log` 只有 `discovery-coexist-ptc` 的发布行）：`agent/created` 早于 PTC 行的 `ownPtcScopes()` join 时事件无人接收，而该夹具的 `agents.list()` 为空，行内扫描也补不到。已在 `src/publication/ptc.ts` 补“join 前订阅 + 早到 agent 重放”（真实修复），但未转绿，说明还有第二条丢失路径（join 之后的 attach 仍需按 rc.1 的 `owns()`/ownership 契约核对）。
- **影响面**：所有以 `alwaysLoaded`/首轮声明的 PTC API、`ops-ptc` 行首轮目录、shipped-row 组合（`ptc-cost-accounts` 一类）。
- **建议修复方案**：在 join 完成后对“早到队列 + `agents.list()` + 后续 `agent/created`”三条来源做幂等 attach，并在 `owns()` 为假时记录可诊断原因（当前静默跳过）；用 `mount:92` 原断言（`scopedToolNames`）验证。

#### 3.3.5 重入队列“忙时提交”丢唤醒（`publication-reentry-rows:95`）

- **根因**：`publicationRegistration()` 在队列 `flush()` 执行期间被调用时（`busy === true`），`submit(work, true)` 只把 work 放进 `pending` 后返回；`flush()` 结束时既不检查“这次提交遗留的 pending”，也不 `arm()`，该 owed 写会一直等到下一个拒绝/宿主事件。把 scope 绑定探针改为走队列后恰好命中该窗口：探针不落地也不报错，`registry publication recovered` 从未出现；探针解除又同步发射 `tools/change`，与 reconcile 叠加成自激（实测两次 exit 134）。
- **回退事实**：第 1 轮试写的 `flush()` 末尾 `arm()` **不在当前树中**（`git diff e55a4602..HEAD -- src/publication/reentry.ts` 为空、`git log` 为空），本任务不声称已修。
- **影响面**：任何“在发布/装配回调里提交注册”的路径（replacement 探针、诊断/发现行在 reconcile 中注册、shell 行在 presentation 中注册）。
- **建议修复方案**：`flush()` 的 `finally` 中补“遗留 pending 即 `arm()`”，并给探针解除加 `materialize()` 幂等闩锁；两条各有独立断言：① 忙时提交后 25ms 内自行重试；② 探针解除不再触发 reconcile。修好后 `publication-reentry-rows:95` 应在不改断言的前提下通过。

#### 3.3.6 W-R2 交接项 #961 的验收前提（`ptc-cost-accounts`）

- **状态**：遮罩记录机制已实现（§2.8），`native-guidance` 两条 `#1085` 断言可作旁证（该套件 3/4，唯一未生效的是无关的 `:76`）；`mount` 为 53/54，**不能**作为该机制的全绿旁证。`ptc-cost-accounts` 在当前工作树仍先命中 B 组夹具的 `ValidationError`（`agents: []` 传入 0.3 `agent-loop`），因此本任务**不能**声称该套件转绿，需与 TASK-0128 的夹具迁移合并后验收。

## 4. 边界

- 只改 9 个文件：4 个 `src/`（`adapter/dsh/tools-compat.ts`、`integration/diagnostics.ts`、`publication/replacements.ts`、`publication/ptc.ts`）、4 个 `test/`（`integration-diagnostics`、`modes`、`mount`、`native-guidance`）与本记录；`test/tool-change-scopes.test.mjs`、`test/publication-reentry-rows.test.mjs`、`src/publication/reentry.ts` 相对基线零改动。未动 `native/`、`bin/`、`package.json`、`scripts/`、超时与断言语义。
- 未 push、未合并；`git status` 的改动仅为本任务提交内容（scratch 全部由 `.gitignore` 覆盖）。
- 事故记录（§0）为本文档的强制部分，用户醒来可据此核查受影响目录与恢复选项。
