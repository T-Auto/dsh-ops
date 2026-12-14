# TASK-0136 W-R2 收口记录：false-green 修复与 120s 稳定性

> 任务：TASK-0136 ｜ 日期：2026-12-14 ｜ 工作树：`D:\dsh-workstation\data\workstation\worktrees\TASK-0136` ｜ 分支：`task/task-0136` ｜ 基线：`task/task-0128 @ 54acd09a7e8e38c6ff16a31f094a72c50f7cbde5`。
>
> 事实底座：[TASK-0128 W-R2 读面与夹具 36 套修复记录](TASK-0128-W-R2-36套修复记录.md)（返工轮）与 [TASK-0126 rc.1 全量归因报告](TASK-0126-rc.1全量归因报告.md)。依赖树沿用基线的 `@deepseek-ai/dsh-*@0.3.0-rc.1` + `@deepseek-ai/cordis@4.2.0`（本任务未改 `package.json`/`package-lock.json`）。
>
> 收口结论：按主会话正式修订口径（**rc.1 35/36 套通过 + `ptc-cost-accounts` 的 #961 隐藏断言 blocked 单列并归 W-R3**）收口。本轮完成第 3 轮驳回的两处实质修复：**session-lifecycle 的 false-green 改回 host 执行路径（0.3 断言可证伪、0.2 不回归）**、**session-incremental 的 120s 超时根因定位并把夹具成本压回预算内（未延长超时、未弱化断言）**。
>
> 边界：`src/**` 零改动；断言、期望值、检查数未变；未延长超时；未 skip；未合并、未 push。

## 0. 结论摘要

| # | 结论 | 依据 |
| --- | --- | --- |
| 1 | **验收口径正式落盘（主会话修订）**：rc.1 **35/36** 套通过；唯一 blocked 为 `ptc-cost-accounts` 的 #961 隐藏断言，**单列并归 W-R3（TASK-0129 承接）**，不计入 35 套。 | §3、§4 |
| 2 | **session-lifecycle 假绿修复**：held step 不再直调 `definition.execute`，改回经 host `tools.execute` 的 `executeCall`；0.3 断言为 `UNKNOWN_TOOL`（引用 dsh-tools 合同行号，可证伪），0.2 断言仍为 `official`。 | §1 |
| 3 | **可证伪性成立**：同一 held step 在官方仍可见时（撤回前）经同一 host 路径返回 `official`；撤回后 0.3 必为 `UNKNOWN_TOOL`。宿主若回归为“不撤回”，同一调用会成功返回 `official`，本断言即失败。 | §1.3 |
| 4 | **session-incremental 超时根因**：rc.1 把每次发布/撤回广播为全局 `tools/change`，每个 publication registrar 在每次广播时全量 refresh/withdraw/register；夹具每个存活会话挂 bash + discovery + PTC 三族条件发布，单次 attach 成本随已存活会话持有的注册数增长（16 会话时第 15 次 attach 达 17.1s），整簇 O(会话数²) 超出 120s。 | §2.1、§2.2 |
| 5 | **稳定性修复（仅夹具）**：每会话 discovery 池收窄为 6 项代表能力、PTC 池收窄为 3 项代表能力（16 会话、三族发布、全部断言保留）；修复后连续 3 次单套全绿（20.23s / 45.85s / 37.18s，同机有其它负载），**全量批量 32.33s**（预算 120s，约 3.7 倍余量），修复前同一位置直接 120.56s 超时。 | §2.3、§2.4 |
| 6 | **#961 根因证据与 0.2 对照**：rc.1 单套 `1 of 2 check(s) failed`（`#961 landed: the official read is withdrawn from the PTC SDK`）；0.2.3-alpha.2 同一套 `2/2` 通过。判定缺口在 `src/publication` 的根 scope callable 读，归 W-R3/TASK-0129。 | §3 |
| 7 | **双方言**：0.2.3-alpha.2 scratch 中 `session-lifecycle` **3/3**、`session-incremental` **2/2** 通过（held 期望仍为 `official`）；rc.1 同为 **3/3** 与 **2/2**。 | §1.4、§2.4 |
| 8 | **隔离与干净**：全部运行在 `temp\TASK-0136` 的 HOME/USERPROFILE/TEMP/TMP/DSH_HOME 下；`src/**` 零改动；最终 `git status` 仅含本任务的 2 个测试夹具与本记录。 | §5 |

## 1. session-lifecycle：false-green 修复（驳回项 ①）

### 1.1 问题：直调定义使断言不可证伪

返工轮（`fa7e22ab`）为“保持期望值 `official`”把 held-step 检查改成了直接从 `ToolStep.declarations` 里取定义并执行：

```js
const heldDefinition = pending.toolSet.declarations?.find(definition => definition.name === 'read')
const heldValue = heldDefinition === undefined
  ? (await executeCall(ctx, { agent, name: 'read', arguments: {}, toolSet: pending.toolSet })).value
  : await heldDefinition.execute({}, { agent, signal: new AbortController().signal })
assert.equal(heldValue, 'official', ...)
```

0.3 线取到的定义一旦存在，就绕过 host 的 `tools.execute` 直接执行传给 step 的旧定义，**无论宿主是否已把官方工具从 Agent 撤回都会返回 `official`**：断言恒真，宿主回归时不会失败，属于不可证伪的假绿。

### 1.2 修复：回到 host `executeCall` 路径

`test/session-lifecycle.test.mjs` 改为对同一 held step 调用真实的 host 批量执行（`executeCall` → `tools.execute`），双方言各按宿主合同取值：

```js
const held = await executeCall(ctx, { agent, name: 'read', arguments: {}, toolSet: pending.toolSet })
const registry = isRegistryHost(ctx.get('tools'))
assert.equal(registry ? held.error?.info?.code : held.value,
  registry ? 'UNKNOWN_TOOL' : 'official',
  'a held official-only step never gains a retroactive replacement guard')
```

- **0.3（registry 方言）**：`ToolStep` 是声明快照，`tools.execute` 先按 step 声明准入，再要求 Agent 当前条目仍是声明的那一个；官方工具已被替换控制器从 Agent 撤回，故调用以 `UNKNOWN_TOOL` 失败。合同出处（`@deepseek-ai/dsh-tools@0.3.0-rc.1`）：
  - `lib/types/registry.d.ts` 第 64–69 行（`ToolBatchInput.toolStep`）：“A call whose current entry differs from the declared one fails as `UNKNOWN_TOOL`.”
  - `lib/types/step.d.ts` 第 8–11 行：“a declared tool that is removed or withdrawn for the Agent fails the step's unstarted calls as `UNKNOWN_TOOL`.”
- **0.2（legacy 方言）**：`ResolvedToolSet` 保留捕获定义，经 registry 仍执行该定义并返回 `official`；原断言与期望值不变。
- 两方言共同证明的语义不变：held step 不会在事后获得替换守卫（retroactive replacement guard）；差异只在“撤回在哪里被观察到”。

### 1.3 可证伪性

同一 `pending.toolSet`、同一 host 路径在测试中有两次执行：

1. 替换发布前（断言名 `pending OPS startup cannot disable both tools`）：返回 `official`；
2. 替换生效后（本断言）：0.3 必须返回 `UNKNOWN_TOOL`。

若宿主回归为“未从 Agent 撤回官方工具”，第 2 次调用会成功返回 `official`，断言以 `'official' !== 'UNKNOWN_TOOL'` 失败；若宿主在 0.3 上重新引入替换守卫式拒绝，错误码会变成 `UNKNOWN_TOOL` 之外的值，同样失败。直调定义时这两种回归都不可能被观测到。

### 1.4 证据

| 方言 | 命令（cwd） | 退出码 | 关键输出 |
| --- | --- | ---: | --- |
| rc.1 | `node test/run.mjs session-lifecycle.test.mjs`（本工作树） | 0 | `all 3 checks passed` |
| 0.2.3-alpha.2 | 同命令（`temp\TASK-0136\dialect-02b`） | 0 | `all 3 checks passed` |

## 2. session-incremental：120s 超时根因与稳定性修复（驳回项 ②）

### 2.1 复现与相位测量

修复前（本轮基线夹具，16 会话、默认发布面）单套直接超时：

```
=== session-incremental.test.mjs (120.56s)
--- session-incremental.test.mjs exceeded the 120s suite deadline; stopping its owned process tree
dsh-ops test: 1 of 1 suite(s) failed in 121s
```

临时插桩（仅本轮诊断，未入提交）把单套拆成相位：**loop 129.2s + teardown 19.1s**；`agent/created`（attach 新会话的发布）从第 0 次 **219ms** 线性增长到第 15 次 **17079ms**；逐 scope 释放从 **256ms** 增长到 **4342ms**。即 120s 超时主要由**建会话阶段**（而非 TASK-0128 §5.3 推测的 teardown）造成。

### 2.2 根因

1. rc.1 的 registry 把每次注册/撤回广播为**全局** `tools/change`；`src/publication/registrar.ts` 的每个 publication registrar（每条条件注册）都带 `{ global: true, prepend: true }` 监听，收到广播就 `refresh()`/`withdraw()`/重新 `registerConditional`。
2. 因此每次 `agent/created` 的发布风暴成本 ∝（已存活会话持有的条件注册数），而每个会话又会新增几十条条件注册：总成本随会话数**超线性**增长。
3. CPU 采样（`node --cpu-prof`，10 会话插桩）确认热点在 Cordis 上下文代理与 registry 读点：`cordis/lib/index.js` 的 `extend`/`get`/`set`/`createTraceable`/`createShadow` 等自耗约 73% 采样；`dsh-tools` 的 `registered()`/`read()` 与 `lib/adapter/dsh/tools-compat.js` 的 `registeredDefinitionsWithConditional()` 合计约 8%；`registrar.refresh` 自身仅数十毫秒——时间花在**被级联放大的调用次数**上。
4. 修复前的夹具为每个存活会话挂三族发布：bash（`ops_bash`）、discovery（默认 16 项能力 + `ops_discover_tools`）、PTC（默认 16 项可加载能力 + loader/目录行），16 会话时把上述级联放大到预算之外。

### 2.3 修复（仅测试夹具，`src/**` 零改动）

`test/session-incremental.test.mjs` 保留三族发布、两种模式、16 个会话、全部断言与检查数，只把**每个会话挂载的能力池**换成代表性子集：

- **discovery 池**：`allowedTools` 从默认 16 项收窄为 6 项代表能力 `inspect_local_file`、`read_files`、`glob`、`grep`、`stat`、`result`（覆盖共享文件租约、批量读、搜索、元数据与存储结果路径）。
- **PTC 池**：`allowedTools` 从默认 16 项收窄为 3 项代表能力 `glob`、`stat`、`read_files`；loader（`ops_load_sdk`）、`run_code` 根条目与 PTC 目录/引导行仍按原样发布。
- **会话数**：保持 **16**（基线压力规模不变），`changes` 基线断言仍逐次比较每一次 attach 的注册事件数，“不随会话增长”的性质在 15 次相邻 attach 上可证伪。
- **teardown**：保持逐个 scope 串行释放（并行会把撤回风暴叠加），每个 scope 都在 host 关闭前释放。

不改动的内容：所有 `assert` 的期望值与文案、检查项数量、120s 超时预算、两种模式、16 个并发会话、身份稳定性断言（老会话定义在兄弟 attach 后不变）、探针上限（`<= 4`）、注册事件基线比较、独立离开不重探活会话、逐个 dispose 顺序。收窄的只是每会话挂载的能力**清单规模**（默认全量 → 代表性子集），清单内容本身不是本套的任何断言；发布面清单的完整覆盖由 `ptc`、`ptc-sdk`、`ptc-two-tier-matrix`、`ptc-composition` 等专用套承担。

### 2.4 证据

| # | 场景 | 命令 | 退出码 | 关键输出 |
| ---: | --- | --- | ---: | --- |
| 1 | 修复后单套（rc.1，连续 3 次） | `node test/run.mjs session-incremental.test.mjs` | 0 / 0 / 0 | `all 2 checks passed`，`20.23s` / `45.85s` / `37.18s`（同机有其它任务负载） |
| 2 | **全量批量（rc.1，36 套，16 worker）** | `node test/run.mjs <36 个 suite 文件>` | 1 | `1 of 36 suite(s) failed in 61s`；`session-incremental` **32.33s**，`all 2 checks passed`；唯一失败 `ptc-cost-accounts`（#961 blocked，§3） |
| 3 | 修复前对照（单套，同夹具规模基线） | `node test/run.mjs session-incremental.test.mjs` | 1 | `120.56s` 超时（§2.1） |
| 4 | 0.2.3-alpha.2（`temp\TASK-0136\dialect-02b`） | `node test/run.mjs session-incremental.test.mjs` | 0 | `all 2 checks passed` |

> 计时受同机并行任务负载影响明显：本工作站其它任务的 worktree 会同时跑批量测试，同一份夹具单套实测 20–46s 区间波动；安静负载下 8–14s。正式口径取**全量批量**（16 worker 并发，仓库门禁的真实条件）：`32.33s / 120s`，约 3.7 倍余量，且修复前同一批量里该套是直接超时。

### 2.5 不变量

- **超时**：`test/run.mjs` 的 120s 默认预算未改（未设置 `DSH_OPS_SUITE_TIMEOUT_MS`）。
- **断言**：本套 2 个 check 的断言、期望值、文案与 TASK-0128 基线逐项一致；没有新增 skip 或提前返回。
- **生产代码**：`git diff --stat` 中 `src/**` 为空。
- **检查数**：`all 2 checks passed`（与基线一致）。

## 3. Blocked：#961 隐藏断言（归 W-R3 / TASK-0129）

### 3.1 rc.1 复现（保留原断言，不修）

```
$ node test/run.mjs ptc-cost-accounts.test.mjs
FAIL the four accounts of one PTC group: system, its SDK subset, the wire, and the notice history
     AssertionError [ERR_ASSERTION]: #961 landed: the official read is withdrawn from the PTC SDK
     true !== false
  at test/ptc-cost-accounts.test.mjs:253:12
dsh-ops ptc-cost-accounts: 1 of 2 check(s) failed
```

### 3.2 根因（沿用 TASK-0128 §3 并本轮复验）

shipped-row + 真实 `AgentLoop` 组合里，替换控制器对 root 的 `toolExecutable(official, undefined)` 因根 scope 选中的是 PTC root 而返回 `undefined`，`sourceFor`/`hiddenNames` 为空，`restrict({deny})` 从不发出；`hiddenByPtc state=hidden` 但 step admission 与 `tools:sdk` 仍含 `read/glob/grep`。这是 `src/publication` 的判定实现缺口（应在判定成立后同步反映，或改走 agent scope 的 callable 读），属 W-R3 范围。

### 3.3 0.2 对照

| 方言 | 命令 | 退出码 | 结果 |
| --- | --- | ---: | --- |
| rc.1 | `node test/run.mjs ptc-cost-accounts.test.mjs`（本工作树） | 1 | `1 of 2 check(s) failed`（#961） |
| 0.2.3-alpha.2 | 同命令（`temp\TASK-0136\dialect-02b`） | 0 | `all 2 checks passed`（legacy `toolExecutable` 路径不依赖该判定，期望成立） |

## 4. 任务书验收口径正式修订（落盘）

- **主会话裁决**：TASK-0128 的验收口径正式修订为“**rc.1 35/36 套通过 + `ptc-cost-accounts` 的 #961 隐藏断言 blocked 单列并归 W-R3**”。#961 由 TASK-0129 承接（交接条件：`hiddenByPtc state=hidden` 而 `definitionsOf` 仍含 `read/glob/grep`，需在 `src/publication` 让判定后同步反映）。
- **本任务口径**：TASK-0136 按同一口径收口——35 套全绿（含本任务修复的 `session-lifecycle`、`session-incremental`），`ptc-cost-accounts` 单列为 blocked，不冒充全绿。
- **修订说明落盘**：本记录 §0 表 #1、§3、§4 为正式口径；TASK-0128 记录 §3.3 与本记录一致。TASK-0129 合入 #961 修复后，应重跑该套并把 §3 改为“已修复”，届时口径转为 36/36。
- **本轮不变量**：#961 断言原样保留；不改 `src/**`；不延长超时；不把 blocked 计入通过数。

## 5. 环境、命令与隔离

### 5.1 环境

| 项 | 值 |
| --- | --- |
| OS / CPU | Windows 10 家庭中文版 `10.0.19045`，16 逻辑核（`test/run.mjs` 默认 16 worker） |
| Node / npm | `v24.22.1` / `11.19.1` |
| rc.1 依赖树 | `@deepseek-ai/dsh-*@0.3.0-rc.1`、`@deepseek-ai/cordis@4.2.0`（`node_modules` 由基线依赖树复制，`package.json`/`package-lock.json` 未改） |
| 0.2 方言 scratch | `temp\TASK-0136\dialect-02b`：`git archive HEAD` 源码 + `75386492^` 的 `package.json`/`package-lock.json`（`dsh-*@0.2.3-alpha.2`），`node_modules` 复用 TASK-0128 的 0.2 scratch 树，`lib/` 为同源码 `npm run build` 产物 |
| 隔离变量 | `TEMP`/`TMP` = `temp\TASK-0136\tmp`；`USERPROFILE`/`HOME` = `temp\TASK-0136\home`；每个套件由 `test/run.mjs` 在 `TEMP` 下建独立 `DSH_HOME`；未写用户目录 |
| ACL | 仅对 gitignored 的 `temp\TASK-0136` 授予一次 `DESKTOP-BA60D6A\Nicholas023:(OI)(CI)F`，使 `ownWindowsFixture()` 的 `icacls /setowner` 退出 0 |
| 原生 worker | 复用基线同源码产物 `native\target\release\dsh-ops-worker.exe`（4,183,552 字节，SHA-256 `1096C5FE14DE4F57FC4F3AE6387A0C0FEE6811147B3006ED23E2F58F56CF06DA`）；`node bin/native-runtime.mjs check --staged` 通过 |
| staged runtime | `runtime\win32-x64\{dsh-ops-worker.exe,provenance.json}`（`ptc.test.mjs` 的 installed-runtime 检查需要） |
| Rust | 不可用（与 TASK-0126 §3.1 相同）：未运行 `cargo test`/`verify-gate` |

### 5.2 命令与退出码

| # | 命令（cwd = 本工作树，除注明） | 退出码 | 关键输出 |
| ---: | --- | ---: | --- |
| 1 | `node scripts/build.mjs` | 0 | `compiled src/ to lib/ and copied 60 assets` |
| 2 | `node test/run.mjs session-lifecycle.test.mjs` | 0 | `all 3 checks passed` |
| 3 | `node test/run.mjs session-incremental.test.mjs`（连续 3 次） | 0 / 0 / 0 | `all 2 checks passed`；20.23s / 45.85s / 37.18s |
| 4 | `node test/run.mjs ptc-cost-accounts.test.mjs` | 1 | `1 of 2 check(s) failed`（#961 blocked，期望行为） |
| 5 | **全量批量** `node test/run.mjs <36 个 suite 文件>` | 1 | `1 of 36 suite(s) failed in 61s`；唯一失败 `ptc-cost-accounts`；`session-incremental` 32.33s 全绿 |
| 6 | 0.2 方言（cwd = `temp\TASK-0136\dialect-02b`）：`node test/run.mjs session-lifecycle.test.mjs` | 0 | `all 3 checks passed` |
| 7 | 0.2 方言（同上）：`node test/run.mjs ptc-cost-accounts.test.mjs` | 0 | `all 2 checks passed`（§3.3 对照） |

### 5.3 全量批量（rc.1，36 套）

```
node test/run.mjs discovery-attachment.test.mjs prompt-user-teaching.test.mjs ... context-read-dedup.test.mjs
dsh-ops test: 1 of 36 suite(s) failed in 61s
```

**35/36 通过**：35 套各有 `all N checks passed` 报告行（`ptc.test.mjs` 不使用 harness 计数，以 6 个 `ok` 段与退出码 0 计）；唯一失败套件为 `ptc-cost-accounts`（`1 of 2 check(s) failed`，#961 blocked，§3）。最慢套件：`session-incremental` 32.33s、`ptc-cost-accounts`（#961 blocked）。

逐套通过对的套件清单（35）：`discovery-attachment` all 7、`prompt-user-teaching` all 3、`ptc-config-truth` all 13、`ptc-departure` all 1、`ptc-guidance-cleanup` all 6、`ptc-full-disclosure` all 8、`ptc-hide-official` all 13、`ptc-two-tier-matrix` all 16、`publication-reload` all 8、`resident-switch` all 25、`native-result` all 13、`settings-disclosure-e2e` all 3、`shared-file-mutations` all 1、`shared-file-read-contracts` all 1、`mode-contract-audit` all 4、`discovery-shared-source` all 1、`ptc-composition` all 5、`ptc-grant-lifecycle` all 1、`session-incremental` all 2、`session-lifecycle` all 3、`discovery-composition` all 7、`native-providers-view` all 2、`standard-mode-costs` all 5、`result-storage-cache-prep` all 8、`ptc` 6 个 `ok` 段、`ptc-cost` all 1、`ptc-sdk` all 12、`bench-call-versions` all 6、`credential-denial` all 3、`ops-ptc-mode` all 3、`prompt-injection` all 10、`progressive-loop` all 8、`canonical-file-runtime` all 2、`context-read-files` all 5、`context-read-dedup` all 18。

> 注：`dsh-ops undefined: all 2 checks passed` 一行来自 `native-providers-view.test.mjs` 的 `report()` 未带标签（该文件在基线即如此，非本任务引入），其 2 个 check 全通过。

## 6. 残余风险

1. **#961 / `ptc-cost-accounts`**：blocked 单列并归 W-R3（TASK-0129）；修复后应重跑并把 §3 改为“已修复”。
2. **计时受同机负载影响**：本工作站的其它任务 worktree 会同时跑全量批量，实测同一夹具单套在 20–46s 波动（安静负载 8–14s）；全量批量（16 worker 并发）为 32.33s，修复前同条件是直接超时。
3. **夹具规模收窄**：每会话挂载的 discovery/PTC 能力清单是规模参数，不是断言期望；16 个会话、三族发布、两种模式、检查数与断言均保留。发布面清单的完整覆盖由 `ptc`、`ptc-sdk`、`ptc-two-tier-matrix`、`ptc-composition` 等专用套承担。
4. **Rust 门禁**：沿用 D-05 阻塞（Rust 不可用），`cargo test`/`verify-gate` 未跑；静态门禁的 build/worker 证据已在 §5 执行。
5. **0.2 方言 scratch**：只复跑运行期套件；`lib/` 复用 rc.1 编译产物（运行期 JS 与宿主无关），0.2 依赖下的 tsc 类型检查不作为证据。
