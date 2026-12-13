# TASK-0091｜publication-registrar 两项语义失败分析

## 结论与边界

任务指定候选 `b879f4e4790f475ebe25f3cdaeab27c9998531c` 可在当前 worktree git object 中读取；当前 HEAD 为 `3353dba31a8b6021be3a884d1bbdbeb345ea9d38`，分支名 `task/task-0091`。本备忘录仅审阅提交、源代码、测试、仓库内依赖声明/类型适配层；没有执行安装、构建、测试或远端操作，未修改生产实现/断言。此前报告 [TASK-0089](TASK-0089-环境CI红灯诊断报告.md) 记载旧环境的 registrar 测试 FAIL 1，22 项中 18 失败，并将其概括为 definitions/executable 方言与 AggregateError；这只是历史记录，本次未重现，也不能代替 TASK-0084 原始失败日志。

候选变更本身集中在 DSH 0.2.3-alpha.3 registry 的兼容适配和 registrar 测试夹具：扩充 `isAlpha3Tools` 的识别范围、对缺 `registered()` 的 alpha.3 以 `get()` 兜底、让 include 适配允许全局查询；测试改用兼容层 helper 而不直接调用旧接口。未见候选修改 `src/publication/registrar.ts` 的 grant / identity gate 语义。历史上的两个重点语义差异应分别理解为：

1. ToolStep 身份/注册表 dialect：直接以 alpha.3 `toolStep` 调用已捕获 definition，而旧测试/执行包装器仍以 legacy `toolSet` 和 `.executable()` 为中心；兼容层若漏识别 alpha.3 `include`-only registry，旧方法访问可能导致 TypeError，捕获清理路径再聚合成 AggregateError。
2. 授权/Advisor：身份验证通过后，grant entitlement 和 deferred advisor 是下一层判定；对 agent 存在但 `entitled:false` 的 grant，不得将存在性当作授权。advisor 仅在无 entitled grant 时提供加载/选择指引，不产生调用权。任务资料没有给出 TASK-0084 两个失败的精确用例编号或原始 expected/actual，因此无法证明这两点恰好对应原始两条失败中的哪一条；下文将 API 事实与代码推断分开，保留此确认点。

## 证据和精确调用路径

### A. ToolStep 身份 gate 与兼容 API

- `src/adapter/dsh/tools-compat.ts:14-27` 声明兼容层的 `ToolStepLike`（`agent`、`declarations`、`declares(definition)`）和 carrier 同时容纳 alpha.3 `toolStep` / legacy `toolSet`。`executionToolStep` 在 91-93 行按 `toolStep ?? toolSet` 提取。
- `src/adapter/dsh/tools-compat.ts:137-181` 将查询区分为两代接口：legacy 用 `definitions/executable/get`；alpha.3 用 `registrations.getAll/getAll/registered`、选中 root 的 `bindings/binding/declaredBy`，没有 root binding 时以 `step.declares(def)` 验证步骤声明。
- `test/lib/executor.mjs:29-37` 的 fixture `prepareStep` 明确通过 legacy `tools.resolve()` 取得 `toolSet`；40-49 行执行器把它交给 tools.execute。故该夹具并不直接代表 DSH 0.3 的同步 `ToolStep.capture` 流程。
- DSH 0.3 本地契约证据是 `test/probe-isolation.v030.mjs:142-158`：在它的实际 host fixture 中断言 `resolve` 不存在、`ToolStep.capture` 同步返回、无 dispose/view、不会触发 prompt assembly；另有 `test/probe-isolation.v030.mjs:244-260` 以真实 `toolStep` 执行并检查卸载后的 `POLICY_DENIED`。这是此仓库的 host contract 测试，不是外部版本规范全文。
- 候选 `b879f4e4` 在 `src/adapter/dsh/tools-compat.ts` 中把 alpha.3 判定从只认 `registered()` 改为认 `registered() || include()`（候选差异约行 98），`toolLookup` 对无 `registered()` 情况回落 `get()`（候选差异约行 160），`registerConditional` 的 include 注册允许 `scope === undefined`（候选差异约行 198-201）。用意是适配公开注册查询与无 scope 的定义读取，而不是更改 grant。
- 当前 `src/publication/registrar.ts:216-220` 执行端先要求当前 definition 仍是 `next`、`exec.agent` 与 step 存在，并要求 `toolExecutable(tools, name, agent, step) === next`，否则在分派前返回 `PUBLICATION_IDENTITY_MISMATCH`。`test/publication-registrar.test.mjs:98-118` 明确断言缺 agent、缺 step、未入场 agent 都是该码、`effectState:none`、`retry:never` 且 dispatch 次数为 0；74-95 行证明撤销旧 grant 后新 token 不会复活旧 captured handle。`test/alpha3-publication-compat.test.mjs:210-243` 独立覆盖 alpha.3 toolStep 与错声明步骤拒绝。

**调用链（代码推断）：** host capture 的步骤/声明 -> host tool execution context 携带 `toolStep` -> `executionToolStep` -> `toolExecutable` -> root binding/step declaration identity check -> registrar identity failure或继续 entitlement 判定 -> 仅成功后调用 captured dispatch。legacy 路径则由 `toolSet`/`executable` 适配。若 registry 被误分到 legacy 分支，`.executable()` 缺失会得到 undefined，造成 registrar 将合法 definition 误报 `PUBLICATION_IDENTITY_MISMATCH`；若问题发生在 `sourceExists` 的定义枚举，则 TypeError 可经生命周期 cleanup 表现为 AggregateError。这些是从实现推导的机制，需原失败堆栈确认具体发生点。

### B. grant entitlement 与 deferred advisor

- `src/publication/registrar.ts:10-23` 将 grant 的 `agent`、`token`、`entitled` 与 `dispatch` 放在一起；注释说明 entitlement/token 创建时捕获，改变需 revoke + grant；advisor `deferred()` 的类型是可选 Outcome 指针，不是 dispatch。
- 115-117 行约束授权快照与显式撤权；170-188 行仅把同一 agent 且快照 `entitled` 为真的 grant 放入 `eligible`，并记录 agent 曾有 entitled grant 的状态。
- 221-236 行在 identity gate 已过之后先计算 eligible：为空时顺序调用同 agent advisor，遇到带 error 的 Outcome 返回指引；undefined/throw 继续；无人指导时返回 `PUBLICATION_GRANT_REVOKED` 或 `PUBLICATION_GRANT_UNAVAILABLE`。若 eligible 多个而 dispatch 函数不一致，返回 `PUBLICATION_GRANT_UNAVAILABLE`。**advisor 输出不改变 eligible，不会到达 dispatch。**
- 149-190 行的当前 registrar 在创建 entry 时先 `assertToolDialect`，缓存 scope definitions；202-207 行沿各祖先查找非本登记项的来源；216 行以后只注册条件可见的定义。
- `test/publication-registrar.test.mjs:121-147` 测未授权 agent、not-entitled grant、冲突 dispatch 都返回 `PUBLICATION_GRANT_UNAVAILABLE` 且无副作用；149-192 行覆盖多个 advisor 的 grant 顺序、throw/undefined 不遮挡后续指引、首个回答胜出，以及所有 advisor 无助时保持拒绝。
- 候选本身对该测试的改动是以 `toolLookup` / `definitionsOf` 替换直接 `tools.get/definitions`，测试语义断言保持不变。以上测试说明仓库意图，但不能证明外部 DSH API 的所有情况下会如何生成 context。

## 两代语义对照

|层次|DSH 0.2 / legacy|DSH 0.3-alpha.3 / 本地证据|安全不变量|
|---|---|---|---|
|步骤载体|`ResolvedToolSet`，兼容层字段 `toolSet`；真实 fixture `resolve()`|同步 `ToolStep`，载体字段 `toolStep`；有 declarations/declares|必须有调用 agent 与当前 step admission，不能用名字或 schema 替代 definition 身份|
|查询/执行面|`definitions/executable/resolve/schemas/view`|`registered/registrations/include/selectRoot/names/toolStep`；PTC root 的 `get/getAll` 只暴露 root entry，pool 需走 registrations|正确选择 dialect 决定同一工具是否被识别，不得因此放宽 step 或 scope gate|
|授权|registrar captured grant、entitled、dispatch|registrar 仍在 plugin 层捕获同一 grant 契约|仅 agent 精确匹配且 entitled 才可 dispatch；撤权后不沿用旧步骤授权|
|Advisor|在无 eligible grant 时返回 deferred selection 指针|本地实现同样如此|指引不是授权，不允许 advisor 结果自动选择或 replay|

外部 API 事实目前只可依赖仓库 pin 的依赖与声明：`package.json:221-265` 锁定 DSH 与一组 0.2.3-alpha.2 包，并把宿主兼容范围限制在 `>=0.2.2-rc.1 <0.3.0-0 || 0.3.0-alpha.1`；代码注释描述 alpha.3，但未发现本地安装的 DSH alpha.3 package 类型目录。`test/probe-isolation.v030.mjs` 与 alpha.3 mock/集成 suite 是仓库编写的契约断言，不是独立 API 文档；对于某个未观察的宿主 registry 具体实现仍须标为未知。

## 预期/实际与尚缺证据

本次任务只读，未执行测试，也未取得 TASK-0084 的原始失败逐项名称、调用输入、实际错误对象或断言 diff。故不能诚实地写出两项失败的具体 expected code / actual code，更不能将“18/22 失败”分解成未经证明的两条。已知可核验的错误码及断言意图：身份层为 `PUBLICATION_IDENTITY_MISMATCH`；身份通过但授权缺失/冲突为 `PUBLICATION_GRANT_UNAVAILABLE`；曾有合格 grant 后被撤销为 `PUBLICATION_GRANT_REVOKED`；三者均是无副作用、不可重试的拒绝。Advisor 有效时则返回其原 Outcome。AggregateError 是未知/不兼容 host surface 触发 cleanup 包装后的错误表现，不应被当作授权 verdict。

维护者需补齐 TASK-0084 两条失败的完整原始测试名、输入 fixture、expected/actual（包括错误码/堆栈），确认候选 b879f4e 是否就是相应运行代码与依赖环境。否则“两个失败”映射到具体路径只能算候选机制，不是已证根因。

## 处理选项、兼容与风险

1. **保持失败，等待维护者决定（建议当前状态）**：不动代码/测试，避免根据二手摘要误判。兼容性风险是 0.3 目标宿主上的发布可能失败；安全风险最低，不改变任何授权断言。下一步负责人应提供 TASK-0084 原始证据并确认支持范围。
2. **测试层明确建模版本语义**：只有在原断言确实假定旧 API 才能调用、且业务行为断言未变化时，允许把夹具查询方式改成版本适配调用（类似候选使用 `toolLookup/toolExecutable`）。不得删改预期的 identity/grant rejection、dispatch 次数、effectState、retry 断言。风险：helper 自身若抽象错，会让测试和实现共享同一错误；必须另有 alpha.3 实际契约测试验证 host `toolStep` 路径。兼容收益限于测试表达，不应借机让“没有可验证 step”的调用变成功。
3. **上游 API / 产品语义决策**：若真实 DSH 0.3 host 无法向调用侧传递 ToolStep，或没有可安全等价的 binding identity 查询，须由 DSH API owner 与产品/安全负责人决定如何暴露 admission identity（或声明不支持该路径），然后形成独立实现任务。不能在本插件猜测 agent/name/schema 代表授权。兼容风险是支持面需明确；安全面可通过拒绝失败关闭保持。

## 建议决策与下一任务边界

暂不更改 registrar、grant/advisor 语义和原断言。由 TASK-0084 维护者提供两失败的完整 evidence，并由 DSH API owner 确认 alpha.3 的 registry/toolStep 契约是否以仓库 mock 测试为准。决策后才开下一任务：若仅为测试夹具错用旧接口，限定在对应测试 fixture 适配并保留安全断言；若是实现 dialect 识别错误，单独改 adapter 并增加外部契约证据；若缺少 host admission 身份，则先走上游 API/产品决策。明确禁止通过忽略 step、按名字放行、把存在 grant 视为 entitled、或让 advisor 自动授予授权来消除失败。

## 两项失败的逐项证据边界（负责人已确认的静态分析口径）

下表只记录当前可核对的权威摘要事实；不把不可读日志内容补写成推断：

|失败项|可核对输入状态|权威摘要中的实际结果|可核对的预期/断言意图|分歧层次|仍未知|
|---|---|---|---|---|---|
|失败 1：身份路径|调用使用了已捕获 definition，但验收摘要未提供原始测试名、fixture 名或完整参数；`.tmp-r3/first-publication-registrar.log` 为 `binary_file`，无法读取|`PUBLICATION_IDENTITY_MISMATCH`|要求当前 definition、调用 agent 与当步 `ToolStep` admission 身份一致；静态测试断言还要求 `effectState:none`、`retry:never`、dispatch 次数为 0|ToolStep/registry dialect 或 captured definition 身份核验层；这是基于错误码与代码路径的层次定位，不是对原始用例根因的完全证明|原始测试名、fixture、完整输入、堆栈、expected/actual 对照；无法确认是否为该日志中的唯一失败|
|失败 2：授权路径|存在同 agent 但未形成 entitled grant，或存在 grant 冲突的状态可由静态夹具建模；原始 `.tmp-r3/second-publication-registrar.log` 为 `binary_file`，无法读取；验收摘要指出未得到 `ADVISOR_GUIDANCE`|`PUBLICATION_GRANT_UNAVAILABLE`，且未得到 `ADVISOR_GUIDANCE`|缺少 eligible grant 或 dispatch 冲突应拒绝且无副作用；若 advisor 能给出合法指引，才应返回该指引，advisor 本身不得授予 dispatch 权|grant entitlement/dispatch 冲突与 deferred advisor 决策层；不能据此断言具体 advisor 是 undefined、throw、顺序遮蔽还是宿主未传 `when`|原始测试名、fixture、完整输入、堆栈、精确 expected/actual；`ADVISOR_GUIDANCE` 的具体字段/代码契约在本地可读材料中未证实|

因此，本备忘录现在明确完成的是**基于权威摘要错误码和静态调用链的分层分析**，而不是声称已逐项重现或完全证明两条原始失败。日志被工具判定为 binary_file，且任务约束禁止通过构建/测试重现；任何更细的用例映射都必须由负责人提供可读日志后确认。

## 证据来源表

|来源|本备忘录采用的事实|证据性质|
|---|---|---|
|task_board/验收摘要（负责人提供）|两项摘要结果分别为 `PUBLICATION_IDENTITY_MISMATCH` 与 `PUBLICATION_GRANT_UNAVAILABLE`；第二项未得到 `ADVISOR_GUIDANCE`；两个原始日志不可读|权威外部运行摘要；未提供原始测试名、fixture 或 stack|
|`src/publication/registrar.ts` 与 `src/adapter/dsh/tools-compat.ts`（候选基线静态审阅）|identity gate、agent/step/definition 检查、entitled grant 过滤、advisor 顺序与冲突拒绝路径|代码事实；调用链与“产生分歧层次”是基于代码的推断|
|`test/publication-registrar.test.mjs`、`test/alpha3-publication-compat.test.mjs`（候选静态审阅）|错误码、无副作用、dispatch 次数及 advisor 行为的断言意图|测试断言事实；不是原始失败运行证据|
|TASK-0084 `.tmp-r3/first-publication-registrar.log`、`second-publication-registrar.log`|文件存在但读取工具报告 `binary_file`|不可核实；原始测试名、fixture、输入、expected/actual、stack 均未知|
|本任务约束|不运行安装、构建、测试，不修改生产实现或原断言|任务边界；不构成通过/失败结论|

## 验证声明

未运行安装、构建、测试或远端命令。文档依据负责人提供的权威验收摘要、git 候选提交、当前基线源码、仓库测试/类型适配与 package 声明；本备忘录不宣称验证通过、不宣称复现两项失败，也不宣称逐项根因已完全证明。
