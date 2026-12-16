# TASK-0141 修复记录：external-discovery 撤下 provider 后的步骤投影

> 基线：`main @ 58f5ce95`（含 TASK-0139 的 W-R2 移植）。
> 本记录随修复一起提交；生产代码只改 `src/adapter/dsh/tools-compat.ts`，
> `test/external-discovery.test.mjs` **零改动**（断言、期望、超时全部保持原样）。

## 1. 结论

| 项 | 修复前 | 修复后 |
| --- | --- | --- |
| `external-discovery` | 6/7，30.68s 超时（`test/external-discovery.test.mjs:67`） | **7/7，0.62s** |
| `discovery-external-lazy`（`external-lazy`） | 1/1 | **1/1** |
| `session-lifecycle` | 3/3（有 worker 时） | **3/3** |
| `ptc-sdk` | 12/12 | **12/12**（含“一次 resolve 一次通知/探针”断言） |
| 断言数量 / 超时 | — | **不变**（`test/` 无 diff） |
| 全量复跑 | — | 306 套：20 失败 / 7 skip；20 套失败**全部**在基线上以相同首错复现（19 套同命令逐套复跑，`ptc` 单独复跑并复现同一 ENOENT；详见 §5.3） |

唯一状态变化：`external-discovery` 由 FAIL（6/7）转为 PASS（7/7）。

## 2. 根因链（可复核）

1. 夹具读面：`test/external-discovery.test.mjs:22`
   `names(agent) = definitionNamesOf(ctx.get('tools'), agent, agent.prepared.toolSet)`；
   `agent.prepared.toolSet` 是上一次 `mint` / `commit` 捕获的 `ToolStep` 快照。
2. `:67` 在**不重新捕获 step** 的情况下先 `remove()`（撤下外部 provider），再
   `waitFor(() => !names(a).includes('acme_lookup'))`。
3. W-R3（`d791fe6e`）为满足 #1103「一次 resolve 一次准入通知」，把 0.3 步骤分支改为
   直接返回 `step.declarations`，删除了“回读实时注册表并按身份过滤”的旧逻辑。
4. `remove()` 只撤掉 provider 的 host `include`；冻结快照仍声明 `acme_lookup`，
   于是 `names(a)` 永远包含该名字，30s `waitFor` 永不成立。
5. 0135 基线仍用旧读面（`registeredDefinitions()` 身份过滤），撤下即消失，故当时 PASS。
   这是读面契约变化与既有断言之间的冲突，不是 W-R2 夹具问题。

## 3. 设计：产品侧“撤下/失效记录”（TASK-0138 §2.3 方案 A）

### 3.1 记录什么

`src/adapter/dsh/tools-compat.ts` 新增按 host tools service 键控的
`withdrawnByService: WeakMap<service, WeakMap<ToolDefinition, true>>`。

记录的是**被撤下的那个定义实例**，而不是名字。原因：

- 快照里声明的就是注册时交给 host 的同一个定义对象（`ToolStep.capture` →
  `tools.getAll(agent)` → include 原样返回 `def`），按实例过滤是精确失效，不会误伤；
- 跨 scope 语义因此自然成立：A scope 撤下自己那次注册，不会隐藏 B scope 的另一次注册；
  同名的新实例也不会被旧记录过滤；
- 两个 WeakMap 的键都是弱引用（service / definition），记录不阻止 GC，长会话不会泄漏。

### 3.2 何时写入

`registerConditional()` 在 0.2.3-alpha.3 条件 `include` 分支返回的 disposer 中：

```ts
undo()
forgetConditional(service, def)
noteWithdrawn(service, def)   // 新增：host 不再提供这个实例
```

这正是 controller（discovery 的 `syncExternal`）、registrar、native/PTC publication
撤下条件注册的共同出口；“同步调整撤下事件写入的接线”即此处，不改任何调用方。

### 3.3 何时清理（两处）

1. **同名/同实例重新注册**：`registerConditional()` 建立 include 前调用
   `clearWithdrawn(service, def)`。registrar 对一次 `tools/change` 会撤回后再发布同一个定义
   实例，此时 host 又提供该实例，投影必须重新显示它。
2. **新 step 铸造**：`buildToolStepSnapshot()` 从实时注册表捕获声明后，对快照里的每个定义
   `withdrawn.delete(definition)`。新快照声明的内容即 host 现在提供的实例，对应撤下记录已过期；
   这一清理只影响“重新上线”的实例，不会让更早的旧快照重新拿到已撤下的死实例。

### 3.4 投影读取（不增加第二次注册表查询）

`toolDefinitions()` 的步骤投影 `project()` 在既有 `maskedNames()`（#961）之外，
再按撤下记录过滤；原生 `step.declarations` 与 PTC `root.bindings(scope, step)` 两条分支
共用同一投影点，二者都被覆盖。

```ts
const hidden = maskedNames(candidate, scope)
const withdrawn = withdrawnDefinitions(candidate)
if (hidden.size === 0 && withdrawn === undefined) return definitions
return definitions.filter(definition => !hidden.has(definition.name) && withdrawn?.has(definition) !== true)
```

契约保持：

- **#1103 一次通知**：撤下状态是 controller 自己的事件，投影只查进程内 WeakMap，
  不 `registered()`、不 `getAll()`、不 `registrations.getAll()`，没有第二次准入读/通知；
- **#961 遮罩**：与 mask 共用投影点，互不覆盖；
- **0.2 方言**：非 alpha.3 分支原样返回 `definitions(scope, stepOrSet)`，行为不变。

## 4. 改动说明（逐处）

| 位置 | 改动 |
| --- | --- |
| `withdrawnByService` / `withdrawnDefinitions()` / `noteWithdrawn()` / `clearWithdrawn()` | 新增项目内撤下/失效记录与读写帮助函数 |
| `toolDefinitions()` → `project()` | mask 之外追加按定义实例的撤下过滤，并更新注释说明两类本地记录 |
| `registerConditional()` | 注册前清记录；disposer 中撤下后写记录 |
| `buildToolStepSnapshot()` | 新快照铸造时清理它声明的实例的撤下记录 |

无导出 API 变化；`test/`、`lib/`（构建产物）、`cordis.patch.yml`、文档清单均未改。

## 5. 验证证据

### 5.1 环境

- worktree：`D:\dsh-workstation\data\workstation\worktrees\TASK-0141`
- `npm ci --ignore-scripts`（157 包），`npm run build`，`npm run typecheck`（均通过）
- 隔离临时根：runner 自建的每套私有根
  （固定根 `dsh-ops-test-<checkout-id>` 下每次运行一个 `run-*`，随后每套再建私有
  `DSH_HOME`/`TEMP` 兄弟目录；本次在账户 Temp 下，D 盘候选根因 fixture ownership 探针未通过而回退）
- 原生 worker：本机无 Rust 工具链；`session-lifecycle` / `ptc-sdk` 需要 worker 才不 skip，
  故将 **同源构建**的 worker 放入 gitignored 的 `native/target/release/`
  （来源 worktree 的 `native/` 与本 worktree 204 个源文件 SHA256 逐一相同，无差异；
  `native/` 源码零改动，worker 不属于提交内容）。

### 5.2 命令与结果

```console
node test/run.mjs external-discovery
  dsh-ops external-discovery: all 7 checks passed   (0.62s)

node test/run.mjs external-discovery discovery-external-lazy session-lifecycle ptc-sdk
  external-discovery      all 7 checks passed
  external-lazy           all 1 checks passed
  session-lifecycle       all 3 checks passed
  ptc-sdk                 all 12 checks passed   （含 "registry and prompt notifications never spend an admission probe without a resolve"）

node test/run.mjs <22 套验收+邻接套件>
  21 passed / 1 failed（publication-reentry-rows，TASK-0129 已书面豁免，基线同错；
  其余：official-tool-hiding 36、replacements-admission 11、replacements-admission-legacy 3、
  replacements-lifecycle 7、publication-registrar 22、publication-reentry 9、
  discovery-attachment 7、discovery-catalog 12、discovery-incremental 5、session-incremental 2、
  native-result 13、integration-diagnostics 6、prompt-ownership 4、tools-contract-compat 4、
  canonical-projection-prototype 2、lazy-invalidation 1、ptc-sdk-declarations 2 全绿）

node test/run.mjs            （全量）
  20 of 306 suite(s) failed, 7 skipped in 160s
```

### 5.3 全量失败与基线对照（证明零新回归）

`full-after.log` 中 after=FAIL 的 20 套（`--- *.test.mjs exited 1` 共 20 处，含 `:1058 ptc.test.mjs`）
分两组复现：

- **19 套**：在**同一 worktree、同一构建方式、同一隔离 TEMP** 下 stash 生产改动、重编译后
  同命令逐套复跑（`baseline-fail-subset.log`，`:1044` 为 `19 of 20 suite(s) failed`——那次
  选择的 20 个套件名里另含对照项 `download-guard-mount`，它 after 未失败、基线 5/5 通过
  `:169`，不属于 20 套）；19 套的每一条 `FAIL` 行与 after 日志逐字符相同。
- **1 套 `ptc`**：单独做基线复跑（`git switch --detach 58f5ce95` 后重编译再
  `node test/run.mjs ptc.test.mjs`，见 `baseline-ptc-prep.log`、`baseline-ptc.log:4-31`）：
  与 after 同一位置同一错误 `ENOENT ... runtime\win32-x64`（`baseline-ptc.log:14,17`、
  `test/ptc.test.mjs:429`），`1 of 1 suite(s) failed`（`:31`）。该目录是本 worktree 未 stage 的
  gitignored 目录（`.gitignore:15`；`Test-Path runtime\win32-x64` 为 False），基线同样缺失，
  和本单 diff 无关。

| 结果 | 数量 |
| --- | --- |
| after=FAIL 且 baseline 同命令复跑=FAIL，`FAIL` 行逐字符相同 | 19 / 20（`baseline-fail-subset.log`） |
| after=FAIL 且 baseline 同样因缺失 gitignored `runtime/win32-x64` 而 ENOENT | 1 / 20：`ptc`（`baseline-ptc.log`） |
| after 通过、baseline 失败（本单修复） | `external-discovery`（不在 20 套内，单独复跑：baseline 6/7 超时） |

20 套为：`alpha3-publication-compat`、`alpha3-tools-compat`（TASK-0133 支持面外）、`modes`、
`mount`、`native-guidance`、`publication-reentry-rows`、`tool-change-scopes`（TASK-0129 已书面豁免）、
`settings-wizard`（TASK-0131 环境限制，符号链接权限）、`bash-ipc`、`bash-ipc-roots`、
`bundle-startup`、`consumer-assembly`、`permissions`、`ptc-cost-accounts`、`pwsh-upgrade`、
`release-scope`、`release-tar-modes`、`shell-slot`、`verify-gate`（本机未执行
`build:bash-ipc`/门禁打包前置的既有环境状态，与本次改动无关）、`ptc`（缺失 gitignored
`runtime/win32-x64` 前置目录，见上）。
原始日志：`temp\TASK-0141\logs\{full-after,baseline-fail-subset,baseline-ptc,final-acceptance}.log`。

### 5.4 交付边界自检

- `git diff --stat`：仅 `src/adapter/dsh/tools-compat.ts` 与本记录；
  `git diff HEAD -- test/` 为空（断言、期望、超时零改动）。
- 未新增/删除任何断言，未延长任何超时，未改成“重新 `prepareStep` 再断言”的夹具语义。
- 未合并、未 push；提交后 `git status` 干净。
- 本任务范围外的问题（上述 20 套非本单根因、门禁环境配方、alpha.3 支持面裁定）不在本轮处理。

## 6. 复现

```powershell
cd D:\dsh-workstation\data\workstation\worktrees\TASK-0141
npm ci --ignore-scripts
npm run build
npm run typecheck
node test/run.mjs external-discovery            # 期望 all 7 checks passed
node test/run.mjs discovery-external-lazy       # 期望 all 1 checks passed
```

反证：退回 `src/adapter/dsh/tools-compat.ts` 的 `d791fe6e` 读面（直接返回
`step.declarations`），上述第一条即回到 6/7 + 30s 超时。
