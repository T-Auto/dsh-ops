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
- **验证**：`publication-reentry-rows` 第 91 行与 `ok    replacements …` 之前的行通过；最终 9/10，剩余为恢复日志断言，见 §3.2 / §3.3 第 5 条。

### 2.3 `modes`（G 组）

- **首错（0126）**：`mode-standard publishes resident OPS tools only for its preset and hides its official counterparts` → `AssertionError: conditional counterpart retains official visibility`；本任务首轮（bash 载荷未暂存）另见 `false !== true`（`modes.test.mjs:132`）与两处读面 `TypeError`（`modes.test.mjs:190`、`:302`）。
- **根因（三层）**：
  1. 读面：夹具用 `tools.definitions.bind`/`tools.definitions(...)`（0.2 API），rc.1 已删除。
  2. 环境：`mode-standard` 的 `keepOfficial()` 绑定 `bashUnavailable`；未暂存 Bash 载荷时恒为“保留官方工具”，断言语义无法成立（首轮观测）。
  3. 语义：0.3 的遮罩用 `restrict({deny})` 落地，限制会同时把被替换的 official 从**注册视图**移除；0.2 用条件影注册保留“已注册未准入”的第三态。这是 G 组点名的 0.3 特有行为差异。
- **修复点**：① 读面迁移到既有双方言读取器 `countDefinitionReads()`（`:190` 的视图计数）与 `definitionNamesOf()`（`:302` 的准入名单）；② 环境上按 TASK-0126 §3.1 暂存 Bash/niubash 载荷，使 `keepOfficial()` 反映真实替换；③ 第三态语义见 §3.3 的未决说明。
- **验证**：见 §3.2 / §3.3。

### 2.4 `tool-change-scopes`（G 组）

- **首错（0126）**：`only an actual resolve pays its admission probe` → `0 !== 1`（`tool-change-scopes.test.mjs:75`）。
- **根因**：该套件用“呈现探针”（`isPresentationProbe(context)`）作为准入通知的可观测；0.3 取消了这条异步探针，改为向条件 include 查询请求 scope 的条目，所以计数恒为 0。这与 `discovery-external-lazy` 在提交 `f2d31b7a` 中处理过的方言差异同源。
- **修复点**：把计数抽成 `countProbes(ctx)`：旧宿主继续数呈现探针；注册表宿主数“请求 scope 的条目查询”（`include.getAll(scope)`，逐名 `get()` 属于注册视图、不算准入），断言语义（一次真实 resolve 恰好一次准入通知；带 scope 的 `tools/change` 不惊动兄弟会话）不变。
- **验证 / 未决**：迁移后在带 scope 的 `tools/change` 上仍观测到兄弟 scope 的条目查询（现场：68 次）。这暴露的是 OPS 侧 reconcile 在“带 scope 的变更”上仍会逐会话枚举，属实现问题而非计数口径；详见 §3.3。

### 2.5 `native-guidance`（G 组）

- **首错（0126）**：`a scope that hides read must not keep the host sentence`（`native-guidance.test.mjs:66`）。
- **根因**：0.3 宿主按实时可见性渲染 `tool:read`，隐藏后留下**空的** `tool:read` 段，而不是像 0.2 那样移除整段；OPS 的 `replacedInAssembly()` 只把“有文本的段”认作可退役的死指针（`rendered()` 判空），于是既不移除空段也不补 note。
- **修复点**：`src/publication/replacements.ts` 的 `rendered()` 改为“宿主确实发布过该 `tool:<name>` 段”，外层条件（official 未准入、counterpart 已准入）保持不变；空段随隐藏一起退役并被唯一 note 取代。另把两处 `ctx.get('tools').definitions(...)` 迁移为 `definitionNamesOf()`。
- **验证**：见 §3.2。注意：夹具中直接翻转 `keep = true` 而不经行开关（`gate.watch`）时，0.3 的物化遮罩不会即时解除；给夹具补 `refresh()` 会触发 reconcile 死循环/内存耗尽（exit 134），因此本轮不回退该夹具行为，见 §3.3。

### 2.6 `integration-diagnostics`（G 组）

- **首错（0126）**：`external-only diagnostics need no worker and distinguish pending from active` → `'active' !== 'available'`（`integration-diagnostics.test.mjs:148`）。
- **根因**：`diagnose()` 的 0.3 分支用 `toolDefinitions(tools, agent)`（**注册视图**）判定 external provider 状态；未选中的 provider 是“已注册未准入”，于是被报成 `active`。0.2 分支先 `resolve()` 再 `definitions(agent, toolSet)`，读的是准入。
- **修复点**：`src/integration/diagnostics.ts` 的 0.3 分支用 `buildToolStepSnapshot()` 捕获该 scope 的准入快照（即 `ToolStep.capture()` 的声明集），再读 `toolDefinitions(tools, agent, snapshot)`。另把夹具里“后代作用域继承 ops_status 注册”的计数迁移到双方言 `definitionNamesOf()`。
- **验证**：见 §3.2。

### 2.8 W-R2 交接项 #961：控制器判定隐藏后 `definitionsOf` 必须同步反映

> 交接内容：shipped-row + 真实 AgentLoop 组合下，`ptc-cost-accounts` 的官方工具隐藏未生效——控制器 DEBUG 显示 `hiddenByPtc(read)=hidden`，但同一 agent 的 `definitionsOf(ctx, agent, step)` 仍含 `read/glob/grep`（`ptc-hide-official` 等专用夹具里隐藏生效）。要求原断言一字不改。

- **根因**：0.3 的隐藏是**物化限制**，而 `ToolStep` 是捕获时的快照。控制器在捕获之后才判定隐藏时，快照仍声明 official；`definitionsOf()` 走 `toolDefinitions(step)` 若只信快照（本任务 §2.1 为避免二次通知所做的改动），就会把已被控制器隐藏的名字报成准入。
- **修复点**：新增控制器自有的“遮罩记录”而不是再查一次宿主注册表：
  - `src/adapter/dsh/tools-compat.ts`：`noteMaskedNames(tools, scope, names)` / `maskedNames(tools, scope)`（按服务 + scope 的本地记录，非宿主查询）；
  - `src/publication/replacements.ts`：0.3 分支在遮罩落地时写入 `hiddenNames`，在解除/重算前清空（`lift()` 与 `apply()` 两处）；
  - `toolDefinitions()` 的步骤分支在返回 `step.declarations` 前按该记录过滤。
- **性质**：零宿主查询（不破坏 §2.1 的“一次 resolve 一次通知”），且投影跟随**控制器决定**而非注册表时序，因此对“捕获早于隐藏”的步骤同样生效。断言未改动。
- **验证**：`native-guidance` 的两条 `#1085` 断言（含 `hidden.admitted` 名单与 `tool:read` 段退役）已通过；`integration-diagnostics` 6/6 通过。`ptc-cost-accounts` 的最终读数依赖 W-R2 的 B 组夹具（`agents: []`）迁移，本工作树未含该迁移，无法在此单独复现，见 §3.3 第 6 条。

### 2.7 `mount`（G 组）

- **首错（0126）**：`PTC batch/result mount only in pure PTC scopes and withdraw on presentation teardown` → `Error: timed out after 5000 ms waiting for ops_batch, ops_result`（`mount.test.mjs:92`）。
- **根因**：`visible()` 用注册视图（`scopedToolNames` → `registrations.getAll`）等待 PTC 条件发布。0.3 的枚举会应用条件，未选中的 `ops_batch`/`ops_result` 不再出现；0.2 的 `definitions()` 不计条件、列的是“已注册”。同一套件里 `ctx.tools.executable(...)` 也是已删除的 0.2 API。
- **修复点**：`visible()` 改用双方言注册视图 `definitionNamesOf()`（0.3 = 注册表枚举 + 由 `registered()` 判定的条件注册可达性）；`:145`/`:150` 的 `executable` 迁移到 `executableOf()`。
- **验证**：见 §3.2。

## 3. 结果、口径与未决项

### 3.1 首轮环境的两个“假首错”（记录用，不计入修复）

1. **缺少原生 worker 与 provenance 收据**：4 套直接 `skip`/报 `Native worker provenance receipt ... ENOENT`。按 §1 暂存 worker 后消失。
2. **缺少 Bash/niubash 载荷**：`mode-standard` 的 `keepOfficial()` 恒真，得到 `false !== true`（:132）而不是 0126 的第三态首错。暂存载荷后回到 0126 的首错形状。
3. **`.tmp-0129` 未授 `(OI)(CI)F`**：`ownWindowsFixture()` 的 `icacls /setowner` 失败，所有用 `withTempDir` 的套件首错都变成 `Cannot set fixture owner`。授权后消失。

### 3.2 逐套最终结果

> 环境见 §1；命令为单套 `node test/<suite>.test.mjs`（每套独立 `DSH_HOME`，与 `node test/run.mjs` 等价）；日志在 `.tmp-0129\logs\v1-*.log`（gitignored）。

| suite | 组 | 退出码 | 检查数 | 结论 |
| --- | --- | ---: | --- | --- |
| `discovery-external-lazy` | F | 0 | 1/1 通过 | **转绿**（`tools-compat` 步骤读面不再二次查询） |
| `integration-diagnostics` | G | 0 | 6/6 通过 | **转绿**（准入快照 + 后代注册计数迁移） |
| `publication-reentry-rows` | F | 1 | 9/10 通过 | 部分：第 91 行（official 必须离开装配）已通过；剩余为“重入队列恢复日志”断言（`messages.some('registry publication recovered')`）。探针路径本身不再把临时拒绝判成绑定损坏，但该行在 rc.1 上没有一条**被欠下**的自身注册可恢复；把探针改为走 `publicationRegistration()` 会与宿主 `tools/change` 的同步发射形成自激（实测 exit 134，堆耗尽），故本轮采用“拒绝即返回、下一次 reconcile 重试”的安全形态 |
| `native-guidance` | G | 1 | 3/4 通过 | 部分：两条 `#1085` 断言（`a native step aligns…`、`the discovery presentation retires read…`）**已转绿**；剩余 1 条是夹具直接翻转 `keep = true` 期望官方工具立即回归（0.2 条件影注册的实时语义）。0.3 的物化遮罩需要一次行开关通知；给夹具补 `refresh()` 会触发 reconcile 自激（exit 134），本轮不引入 |
| `tool-change-scopes` | G | 1 | 0/1 通过 | 部分：计数方言已迁移（`countProbes`：旧宿主数呈现探针、注册表宿主数请求 scope 的条目查询）。剩余断言“带 scope 的变更不惊动兄弟会话”在 rc.1 上实测被兄弟 scope 的条目查询打破（68 次）：这是 OPS 侧 reconcile 未利用变更归属的实现问题，需要把 `src/tool-changes.ts` 的归属接入 discovery/replacements 的 reconcile |
| `modes` | G | 未完成 | — | 部分：读面（`countDefinitionReads`/`definitionNamesOf`）与环境（Bash 载荷）已修；剩余两项为 0.3 语义（见 §3.3 第 1 条）与套件在暂存 Bash 载荷下的自激（见 §3.3 第 3 条），本轮未取得最终读数 |
| `mount` | G | 未完成 | — | 部分：`visible()`/`executable` 读面已迁移；`ops_batch`/`ops_result` 的 `whenSync` 在纯 PTC scope 上仍为假（`selected=false`、`ptcSync=false`），见 §3.3 第 4 条 |

**邻接回归**：`release-tar-modes`（24.82s，通过）、`download-guard-mount`（0.49s，通过）在含本改动的 batch 中继续通过；`integration-diagnostics` 的 6 项检查全部来自同一次运行。

### 3.3 未决项（需要下一轮或维护者裁定）

1. **0.3 的“已注册未准入”第三态**：`restrict({deny})` 会把被替换的 official 从注册视图一并移除，`modes` 的 `conditional counterpart retains official visibility` 因此在 0.3 上不可达。要保留断言语义，需要把 0.3 的遮罩改为“限制（准入）+ 同名条件影注册（注册视图）”的组合；这是对 `replacements` 发布模型的实质改动，超出本轮可安全验证的范围。
2. **带 scope 的 `tools/change` 仍会逐会话枚举**：`tool-change-scopes` 在 0.3 上观测到兄弟 scope 的条目查询（68 次），说明 reconcile 没有利用变更归属；需要把 `src/tool-changes.ts` 的归属信息接入 discovery/replacements 的 reconcile。
3. **`keepOfficial()` 开关的物化语义**：0.2 的条件影注册在每次 resolve 时读开关；0.3 的物化限制需要一次显式的行开关通知。夹具直接翻转 `keep` 时若补 `refresh()`，当前实现会进入 reconcile 自激（内存耗尽，exit 134），说明“解除遮罩”的变更闭环需要专门修。
4. **PTC 条件发布的准入条件**：`mount` 的 `ops_batch`/`ops_result` 在纯 PTC scope 上 `whenSync` 仍为假（现场：`selected=false`、`ptcSync=false`），需要单独裁定 `plan.firstRound`/`alwaysSelected` 与 `isPtcScopeSync()` 的语义。
5. **`publication-reentry-rows` 的恢复日志**：该行的“scope 绑定探针”若改走 `publicationRegistration()`，会与宿主 `tools/change` 的同步发射形成自激（实测 exit 134、堆耗尽，两次）；本轮采用“拒绝即返回”的安全形态。要拿到 `registry publication recovered` 日志，需要先修重入队列在“队列正忙时提交”的唤醒语义（`flush()` 结束时若仍有 `pending` 应自行 `arm()`），并让探针的解除不触发自激——两项都需要单独任务验证，不能与本轮混在一起。
6. **`ptc-cost-accounts`（W-R2 交接 #961）**：遮罩记录已按 §2.8 实现，但该套件在当前工作树仍会先命中 B 组夹具的 `ValidationError`（`agents: []` 传入 0.3 `agent-loop`），需与 W-R2 的夹具迁移一起验收。

## 4. 边界

- 只改上述 8 个文件（3 个 `src/`、5 个 `test/`），未动 `native/`、`bin/`、`package.json`、`scripts/`、断言强度与超时。
- 未 push、未合并；`git status` 的改动仅为本任务提交内容（scratch 全部由 `.gitignore` 覆盖）。
- 事故记录（§0）为本文档的强制部分，用户醒来可据此核查受影响目录与恢复选项。
