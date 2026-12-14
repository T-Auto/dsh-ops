# TASK-0133 W-R7 alpha.3 支持面：决策请求内容与维护者裁定记录

> 任务：TASK-0133（W-R7 alpha.3 方言支持面取舍）｜日期：2026-12-14｜工作树 `D:\dsh-workstation\data\workstation\worktrees\TASK-0133`｜基线 `main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385`。
>
> 状态：**已裁定，按“不在支持面”路线落地。** 本文件保留任务书交付物要求的决策请求内容——两套失败首错、历史口径引用、两选项代价/影响/建议——并记录维护者裁定原文。裁定已下，不再发起新的决策请求；书面登记与复核证据见 [alpha.3 不支持面登记](TASK-0133-alpha.3不支持面登记与复核证据.md)。

## 0. 结论摘要

| # | 项 | 结果 |
| ---: | --- | --- |
| 1 | 支持面口径 | 维护者裁定：DSH `0.2.3-alpha.3` 及所有 `0.3.0` 以前的宿主不在支持面；支持面仅精确版本 `0.3.0-alpha.1` 与 `0.3.0-rc.1`，不承诺后续版本。 |
| 2 | 两套 rc.1 首错 | `alpha3-tools-compat` **1/6**、`alpha3-publication-compat` **2/6**；首错检查名与错误文本与 alpha.1 逐字符相同（归一化路径/时长后套件块 34/34、36/36 行完全一致）。 |
| 3 | 失败性质 | 两套不是“alpha.3 宿主不可用”的新证据，而是测试仍钉住 0.3 适配层之前的 registered/callable 契约；相关适配提交早于 alpha.1 基线，因此 alpha.1 与 rc.1 同红。 |
| 4 | 选项建议 | **B（不在支持面 + 书面登记）**：零产品风险、符合 0124 D-02 的 B 路径与 0126 W-R7 的登记口径；A（纳入修复）需要改写陈旧断言，且没有真实 alpha.3 宿主复验前提。 |
| 5 | 落地 | 发布说明逐套点名；两套测试保留原断言并加“不在支持面”头部登记；新增登记记录。未删除、未 skip、未弱化断言、未改 `src/**`。 |
| 6 | 边界 | 本任务未改 `engines.dsh`/peer/`validate-manifest` 矩阵；安装范围不变，支持面口径收窄。若要让声明面也只接受两个精确版本，需要单独立项并同步 W-R1 矩阵测试。 |

## 1. 基线与事实来源

| 项 | 值 |
| --- | --- |
| 工作树 | `D:\dsh-workstation\data\workstation\worktrees\TASK-0133`（分支 `task/task-0133`） |
| 基线 | `9c7e31fd04f4573d30f5305d5bf028a4a023e385`（`main`，含 TASK-0126 的 rc.1 依赖切换与 TASK-0127 的 W-R1 声明矩阵同步） |
| 依赖树 | `@deepseek-ai/dsh-*@0.3.0-rc.1`、Cordis `4.2.0`、`cosmokit 1.10.0`、`schemastery 3.20.0`（`npm ci --ignore-scripts`，157 包） |
| 本轮复跑 | Node `v24.22.3` / npm `11.19.1`；`TEMP`/`TMP`/`USERPROFILE`/npm cache 均指向 `D:\dsh-workstation\data\workstation\temp\TASK-0133\`；每个套件由 `test/run.mjs` 在 `TEMP` 下建立一次性 `DSH_HOME` |
| alpha.1 对照 | `D:\dsh-workstation\data\workstation\temp\TASK-0124\logs\per-suite-0.3-run2.json`（SHA-256 `160F9A53AE2E78CC65705BE83E705975C984BDA21B17572350B2F80EF50E7C7A`）与同目录 `full-0.3-run2.log`；即 TASK-0124 在 `main @ 3152ea4f` 的权威全量轮 |
| alpha.1 报告 | [TASK-0124 最终全量验收报告](TASK-0124-最终全量验收报告.md) §4.2、[TASK-0124 发布判定与 rc.1 交接](TASK-0124-发布判定与rc1交接.md) §3.1/§4 |
| rc.1 归因 | [TASK-0126 rc.1 全量归因报告](TASK-0126-rc.1全量归因报告.md) §4.3 D 组、§5.1 第 1–2 行、§6 W-R7 |

## 2. 两套失败首错（rc.1 实测，与 alpha.1 对照）

### 2.1 逐套对照

| 套件 | rc.1 结果 | rc.1 首个失败检查 | rc.1 首错 | rc.1 锚点（登记后行号） | alpha.1 结果 | alpha.1 首错 |
| --- | --- | --- | --- | --- | --- | --- |
| `alpha3-tools-compat` | FAIL，1/6 check(s) failed，0.31s | `tools-compat distinguishes alpha.3 vs legacy APIs and checks PTC root cycle-safely` | `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`（actual 为 `ops_read_files` 定义，expected 为 `undefined`） | `test/alpha3-tools-compat.test.mjs:185:10`（HEAD 为 `177:10`） | FAIL，1/6，0.38s | 完全相同的检查名与错误文本（`full-0.3-run2.log` 同位置 `177:10`） |
| `alpha3-publication-compat` | FAIL，2/6 check(s) failed，3.37s | `registrar publishedDefinition tracks un-entitled alpha.3 conditional grants and enforces toolStep` | `AssertionError [ERR_ASSERTION]: unselected binding is hidden from tools.registered`（actual 为 `ops_glob` 定义，expected 为 `undefined`） | `test/alpha3-publication-compat.test.mjs:237:12`（HEAD 为 `229:12`） | FAIL，2/6，3.39s | 完全相同的检查名与错误文本（`full-0.3-run2.log` 同位置 `229:12`） |

登记后行号比 HEAD 行号多 8 行，来自两套文件头部新增的 8 行“不在支持面”注释；断言本身未改（见登记记录 §3、§4.3）。

### 2.2 `alpha3-tools-compat` 首错细节

命令与结果：`node test/run.mjs alpha3-tools-compat` → exit 1，`dsh-ops alpha3-tools-compat: 1 of 6 check(s) failed`。

首个失败断言（登记后 `test/alpha3-tools-compat.test.mjs:185`）：

```js
active = false
assert.equal(toolLookup(ptcTools, opsName, scope), undefined)
```

实际值是 alpha.3 fixture 中仍由 `include().get()` 返回的 `ops_read_files` 定义，期望值是 `undefined`。也就是说，该套件要求“条件不再成立时 `tools.registered()`/`toolLookup()` 立即看不到已注册项”；当前 0.3 适配层的契约是**注册视图保留该条件注册，可调用性由 `getAll(scope)`/`whenSync` 决定**（见 §3）。

alpha.1 侧同一首错：`TASK-0124` 的 `full-0.3-run2.log` 在 `=== alpha3-tools-compat.test.mjs (0.38s)` 块内给出同一断言、同一 actual/expected、同一 `:177:10` 行号；`per-suite-0.3-run2.json` 的 `firstFail`/`firstError` 与本轮逐字符相同。

### 2.3 `alpha3-publication-compat` 首错与第二个失败

命令与结果：`node test/run.mjs alpha3-publication-compat` → exit 1，`dsh-ops alpha3-publication-compat: 2 of 6 check(s) failed`。

- **首个失败**（登记后 `test/alpha3-publication-compat.test.mjs:237`）：`assert.equal(host.tools.registered(globName, agent), undefined, 'unselected binding is hidden from tools.registered')`。实际返回 `ops_glob` 定义，期望 `undefined`。租约已登记但未授予 `entitled`，套件要求 `registered()` 在未准入时不可见；当前契约正好相反：`registered()` 报告“已注册”状态，`publishedDefinition()` 仍能定位活定义，准入由 `getAll(scope)`/`whenSync` 决定。
- **第二个失败**（登记后 `:307:5`，其 `timeoutMs: 3000` 在 `:308`）：`Error: timed out after 3000 ms waiting for alpha.3 PTC replacements restrict read, glob, and grep even when glob/grep are unselected`。该 `waitFor` 等待 `host.tools.registered('glob', agent) === undefined && host.tools.registered('read', agent) === undefined`，与首错同一根因：`registered()` 不再因限制/未准入而隐藏条件注册。3 秒超时为套件自身既有值，未延长。

alpha.1 侧两条失败与 rc.1 相同：`full-0.3-run2.log` 的 publication 块给出同一首错与同一 3 秒超时，行号同为 `:229:12` 与 `:299:5`；JSON 记录同为 `2 of 6 check(s) failed`。

### 2.4 归一化逐行对照

把两轮日志的套件块做归一化（将工作树路径 `TASK-0124`/`TASK-0133` 归一、去除套件时长、剔除 runner 尾部与 worker 提示）后：

| 套件 | alpha.1 块行数 | rc.1 块行数 | 差异行 |
| --- | ---: | ---: | ---: |
| `alpha3-tools-compat` | 34 | 34 | **0** |
| `alpha3-publication-compat` | 36 | 36 | **0** |

结论：rc.1 的两套失败首错与 alpha.1 **一致**，不是 rc.1 新增，也不是 rc.1 宿主 API 差异造成的。TASK-0126 §5.1 的 `retained-failure` 判定在本轮得到同一结果复现。

## 3. 失败归因：两套钉住的是旧契约，不是“alpha.3 宿主坏了”

这一点决定了两个选项的代价，必须先说清：

1. **当前契约把“注册态”和“可调用态”分开**：0.3 适配层的 `registerConditional()` 通过 `include({ get, getAll })` 注册；`get()`（`registered()`/`toolLookup()` 读取）**不做准入门控**，保留“已注册未准入”的第三态，`getAll(scope)` 才按 `whenSync` 决定本步是否准入。`docs/CHANGELOG.md` 的 Unreleased 条目“Keep registration and callability distinct on 0.3 …”记录了同一决定。
2. **该决定早于 alpha.1 基线**：
   - `4eaa6eff feat(adapter): read the DSH 0.3 tool registry through one dual-dialect surface`（2026-12-14 02:05）把 `include().get()` 改为无条件返回注册项，并让 `toolLookup`/无 step 的 `toolDefinitions` 读取注册视图；
   - `330e933a fix(adapter): keep registration and callability distinct on the 0.3 registry`（2026-12-14 04:02）继续把无 step 的 `toolExecutable` 改为读 `getAll(scope)`；
   - 两者都是 alpha.1 基线 `3152ea4f`（2026-12-14 05:02）的祖先（`git merge-base --is-ancestor` 均为 0）。
3. **两套测试最后一次实质修改早于该决定**：`alpha3-tools-compat` 最后修改为 `82605707`（2026-12-12 18:12），`alpha3-publication-compat` 最后修改为 `7bef9b1b`（2026-12-12 20:28）；它们仍断言“未准入时 `registered()`/`toolLookup()` 返回 `undefined`”，与该决定直接冲突。
4. 因此修复这两套不是“让 alpha.3 宿主重新可用”的产品修复，而是**改写测试期望到新契约**；且仓库没有真实 `0.2.3-alpha.3` 宿主复验环境：TASK-0124/0126 从未安装真实 alpha.3 宿主，`alpha3-*` 两套本身用 alpha.3 形状的 fixture，0.3 轮用的是 alpha.1/rc.1 依赖树。修完只能得到 mock 绿，不能得到 alpha.3 宿主证据。

这不改变支持面裁定，但说明：选项 A 的成本主要落在“改断言 + 失去旧契约证据”，不是“修宿主兼容”。

## 4. 历史口径引用

| 来源 | 原文口径 | 与本任务的关系 |
| --- | --- | --- |
| TASK-0124 §3.1 D 组（[发布判定](TASK-0124-发布判定与rc1交接.md)） | “alpha.3 方言兼容套件 … 单独立项或明确 alpha.3 不在本发布范围” | 本任务正是把 D 组从“待定”推进为“明确不在支持面”。 |
| TASK-0124 §4 **D-02** | B 选项：“明确列为 alpha.1 已知限制并书面豁免；若选 B，必须在 release notes 里逐套点名” | 本次落地的直接口径：发布说明逐套点名 + 书面登记，不静默处理。D-02 原本针对 A/B/C 组，本文借用其 B 路径的书面豁免形式。 |
| TASK-0124 §4 **D-09** | 若因时间压力选 B（并行启动 rc.1），“必须先书面记录「alpha.1 延后发布」” | 本任务借用其“先书面记录再执行”的纪律：维护者裁定原文已完整留存，执行会话不代写决定。 |
| TASK-0126 §6 **W-R7**（[报告](TASK-0126-rc.1全量归因报告.md)） | “要么纳入修复，要么在发布说明中列为不在支持面” | 维护者选择后者；本任务按此收口。 |
| TASK-0126 §4.3/§5.1 | D 组 2 套在 rc.1 `retained-failure`；首错检查名与报告行与 alpha.1 完全相同 | 本轮复跑再次确认；见 §2。 |
| `docs/CHANGELOG.md` Unreleased（0.2.3-0 条目） | 不再把 `0.2.3-0` 声明为受支持，同时保留同线其余版本；清单矩阵随声明同步 | 先例：支持面变化进入 release notes 与矩阵，不以删除测试或放宽断言表达。本次的差别是安装范围不变、只收窄支持声明。 |

## 5. 两个选项的代价、影响与建议

### 5.1 选项 A：纳入修复，让两套全绿

| 维度 | 内容 |
| --- | --- |
| 改动面 | `test/alpha3-tools-compat.test.mjs` 至少改 `active = false` 后的 `toolLookup` 断言（改为“注册仍可见、无 step 的 `toolExecutable` 不可调用”，并补相应断言）；`test/alpha3-publication-compat.test.mjs` 至少改 `:237` 的 `registered` 断言与 `:307` 的 `waitFor` 条件，并复核随后“保持官方工具”“official-tool-hiding”“Native replacement”三处同类 `registered()` 读取；预计 2 个文件、5–8 处断言语义。 |
| 验证前提 | 需要真实 `0.2.3-alpha.3` 宿主才有“修复 alpha.3 兼容”的证据；当前仓库/环境没有该宿主，只有 mock fixture。若只跑 mock，绿只能证明测试与新契约一致，不能证明 alpha.3 宿主可用。 |
| 收益 | 两套 exit 0；306 套全量少 2 个已知红；保留两套对 alpha.3 形状的覆盖（其中相当一部分检查已通过，只有首错检查失败）。 |
| 代价 | 改写断言属于测试契约变更，必须单独立项并说明为什么在 alpha.3 已不在支持面时仍投入；需额外维护一个不再承诺的宿主版本；需要新的维护者范围决定（因为“不弱化断言”是硬约束，改写必须证明不降低强度）。 |
| 风险 | 把“registered 可见”的旧断言改成新契约，会删除“未准入即隐藏”的历史证据；如果未来重新评估 alpha.3，旧契约已没有测试可对照；mock 绿可能被误读为真实宿主绿。 |
| 建议 | **不推荐**，除非 alpha.3 重新进入支持面，或维护者明确要求保留旧契约的证据。 |

### 5.2 选项 B：不在支持面，发布说明列出 + 书面登记（已选）

| 维度 | 内容 |
| --- | --- |
| 改动面 | `docs/CHANGELOG.md` Unreleased 双语条目逐套点名；两套测试文件头部各加 8 行“不在支持面”注释（不改断言）；新增本决策记录与 [登记记录](TASK-0133-alpha.3不支持面登记与复核证据.md)。 |
| 验证前提 | 复跑两套确认“预期失败签名”稳定（1/6、2/6，首错与 alpha.1 一致）；静态门禁 `check:size`、`validate-manifest` 保持通过；断言行数、检查数不变。 |
| 收益 | 零产品代码风险；不改适配层语义；不删除、不跳过、不放宽任何断言；测试源文件保留，未来可随时重新评估；与维护者支持面裁定完全一致。 |
| 代价 | 全量门禁仍有 2 套已知红，不能声称 306 套全绿；每次全量运行都要把这两套的首错当作已知项核对，避免掩盖该套件内的新失败；发布说明必须解释“安装范围仍有 0.2.x、但支持面只有两个 0.3 预发行”。 |
| 风险 | 如果只写 CHANGELOG 而不做测试内登记，后来者可能把红当成回归并误修；本任务用文件头注释 + 登记表 + 首错签名降低该风险。若未来发布门禁要求 0 失败，仍需一次新的范围决定（改写断言或从收集面移除并留记录）。 |
| 建议 | **推荐并按维护者裁定执行**；与 0124 D-02 B 路径、0126 W-R7 的“发布说明列为不在支持面”一致。 |

### 5.3 建议结论

在当前支持面（仅 `0.3.0-alpha.1`、`0.3.0-rc.1`）下，B 的收益/代价明显优于 A：A 修的是测试期望，不是产品能力；且没有真实 alpha.3 宿主可验收。维护者已选择 B，本任务按 B 落地，不把“预期失败”伪装成通过。

## 6. 维护者裁定（原文）

> 维护者决策已下（立即执行）：alpha.3（0.2.3-alpha.3）及 0.3.0 以前所有版本不再支持；支持面仅 0.3.0-alpha.1 与 0.3.0-rc.1 两个精确版本，不承诺未来版本。按“不在支持面”路线落地：两套（alpha3-tools-compat、alpha3-publication-compat）发布说明明确列出不支持，测试书面登记（不静默删除、断言未动），给出登记记录与复核证据。不需要再报决策请求。

## 7. 裁定到落地的映射

| 裁定要求 | 落地点 | 证据 |
| --- | --- | --- |
| 发布说明明确列出不支持 | `docs/CHANGELOG.md` `## [Unreleased]` 中英双语条目，逐套点名 `alpha3-tools-compat`、`alpha3-publication-compat` | 登记记录 §2 |
| 测试书面登记 | 两个测试文件头部的 8 行注释；[登记记录](TASK-0133-alpha.3不支持面登记与复核证据.md) 的逐套登记表 | 登记记录 §3 |
| 不静默删除 | 两套文件仍在 `test/`，仍被 `test/run.mjs` 收集，检查数仍为 6/6 | 登记记录 §3、§4.3 |
| 断言未动 | `git diff` 只有注释新增；`assert.` 行数 `alpha3-tools-compat` 45、`alpha3-publication-compat` 35，与 HEAD 相同；检查数 6/6 不变 | 登记记录 §4.3 |
| 登记记录与复核证据 | 本文件 + 登记记录；rc.1 复跑、alpha.1 对照、静态门禁全部留痕 | 登记记录 §4 |

## 8. 边界、未做与残余风险

1. **未改产品代码**：`src/**`、`native/**`、`lib/**`（构建产物）与依赖声明均未改；只改 `docs/CHANGELOG.md`、两个测试文件的注释与两份文档。
2. **未改断言、未删除、未 skip**：两套仍原样执行；失败按失败计。没有使用 `DSH_OPS_ALLOW_SKIPS`、`skipSuite`、`--test-name-pattern` 或任何过滤来掩盖。
3. **未改声明面**：`package.json` 的 `engines.dsh`/DSH peer、Cordis peer 与 `scripts/validate-manifest.mjs` 矩阵保持不变；`validate-manifest` 仍接受 `0.2.3-alpha.3`（安装/准入范围），这与“运行时支持面只有两个精确版本”是两层口径。若维护者要求声明面也只接受两个版本，需单独立项：会同时改动 W-R1 的矩阵测试、0.2 不回归口径与发布说明。
4. **未跑真实 alpha.3 宿主**：现有环境只有 rc.1 依赖树与 fixture；本任务不声称 alpha.3 宿主可用或不可用，只按维护者裁定登记不在支持面。
5. **未跑全量 306 套与发布门禁**：本任务只复跑两套与静态门禁；全量门禁仍会把这 2 套按失败计入，且 main 上还有其它波次遗留失败。不得把本记录当作“全量绿”。
6. **未合并、未 push**：全部改动提交在 `task/task-0133` 分支的 worktree 内。
7. **残余风险**：两套红面长期存在，若后来者只看退出码而忽略登记，可能重复调查；文件头注释、CHANGELOG 链接与登记表的“预期失败签名”是为降低该风险。若未来要恢复 alpha.3 支持，必须先做真实宿主复验与选项 A 的断言重写，而不是简单把注释去掉。

## 9. 可复核性

| 项 | 位置/命令 |
| --- | --- |
| 基线 | `git rev-parse HEAD` = `9c7e31fd04f4573d30f5305d5bf028a4a023e385`；开工 `git status --short` 为空 |
| rc.1 复跑 | `node test/run.mjs alpha3-tools-compat` → exit 1，1/6；`node test/run.mjs alpha3-publication-compat` → exit 1，2/6（日志在 `temp\TASK-0133\logs\*-after.log`，不入库） |
| alpha.1 对照 | `temp\TASK-0124\logs\per-suite-0.3-run2.json`（SHA-256 见 §1）与 `full-0.3-run2.log` 的同一 suite 块；归一化后 34/34、36/36 行一致 |
| 归因提交 | `git merge-base --is-ancestor 4eaa6eff 3152ea4f` 与 `330e933a 3152ea4f` 均退出 0；两套测试最后修改 `82605707`（2026-12-12 18:12）与 `7bef9b1b`（2026-12-12 20:28），早于适配变更 |
| 静态门禁 | `node scripts/check-file-size.mjs` → exit 0（913 文件，最长 996 行）；`node scripts/validate-manifest.mjs` → exit 0（105 项） |
| 落地提交 | `667a14f7 docs(release): register the alpha.3 dialect suites outside the support surface`（3 文件，+18/−0）；本记录随后单独提交 |
| 登记记录 | [TASK-0133-alpha.3不支持面登记与复核证据.md](TASK-0133-alpha.3不支持面登记与复核证据.md) |
