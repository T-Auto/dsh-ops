# TASK-0092：`replacements-admission` 与 DSH 0.3 共存阻塞分析

> 范围：静态只读分析。基线为 `main @ 3353dba31a8b6021be3a884d1bbdbeb345ea9d38`；指定候选为 `b879f4e4790f475ebe25f3cdaeab27c9998531c5`（`fix: complete DSH 0.3 publication compatibility`）。本次没有安装、构建、测试、远端连接或生产代码修改。

## 结论摘要

1. `120s` 是 runner 的超时分类，不是工具集合断言失败的证据。测试本身的断言失败应通过 harness 报为失败；超时只说明某个异步步骤未在预算内返回。现有仓库材料只证明历史观测为 `TIMEOUT（runner FAIL 1）`，不能从静态代码推断具体卡住的 promise 或宿主实现。
2. 测试明确把“官方集合”和“replacement 集合”分成不同 step：初始/回退期待官方 `read/glob/grep`，replacement 可用时期待 `ops_*` counterpart；它不是“二者同时必须出现在同一 admitted set”的合同。见 [`test/replacements-admission.test.mjs:55-94`](../test/replacements-admission.test.mjs#L55-L94)。
3. DSH 0.3 路径不是旧版 `definitions/executable/resolve` 的简单改名：适配器区分注册诊断面（`registered`/`registrations`）与当前 step admission 面（`selectRoot().bindings/binding` 或 `ToolStep.declarations`）。见 [`src/adapter/dsh/tools-compat.ts:7-10`](../src/adapter/dsh/tools-compat.ts#L7-L10)、[`src/adapter/dsh/tools-compat.ts:136-180`](../src/adapter/dsh/tools-compat.ts#L136-L180)。
4. `restrict({deny})` 只应被解释为 inherited registration 的 scope 过滤；agent 自有层注册不因自身 restriction 消失。仓库文档把这一点列为 DSH 契约，而 replacement 的 alpha.3 分支用 `agent.ctx` 的 `restrict` 隐藏官方 source。见 [`docs/host-integration.md:55-85`](../docs/host-integration.md#L55-L85) 与 [`src/publication/replacements.ts:156-199`](../src/publication/replacements.ts#L156-L199)。宿主在本仓库之外的其他实现细节没有被本次静态证据证明。

## 证据与调用链

### 1. 测试夹具如何制造“官方 + replacement”

`fixture()` 先用 `tools.register` 注册所有官方定义，再挂载 `mountReplacements`，随后通过 `publication.registrar.acquire()` 为每个 counterpart 建立 lease/grant。`present` 参数控制 grant 是否在本次模型 step 可见，测试没有直接操作 DSH 0.3 的私有 registry。证据在 [`test/replacements-admission.test.mjs:12-49`](../test/replacements-admission.test.mjs#L12-L49)。

`prepareStep()` 调用宿主的 `tools.resolve({ agent, modelSelection, signal })`，再把返回的 `toolSet` 传给 `systemPrompt.assemble`；因此它代表一次准备好的模型 step，而不是全局 registry 快照。证据在 [`test/lib/executor.mjs:29-37`](../test/lib/executor.mjs#L29-L37)。

测试的第一组断言是：

- replacement 未启用时，step names 是官方 `targets.keys()`；
- 开启后，已经持有的旧 step 仍按旧 admission 执行，prompt 组装不改变它；
- 下一 step names 是 `targets.values()`，官方 executable 为空；
- counterpart 不可用时，下一 step 恢复官方。

这些是明确的“captured step admission”与下一 step 重算合同，不是同时发布两个可执行同名工具。见 [`test/replacements-admission.test.mjs:55-94`](../test/replacements-admission.test.mjs#L55-L94)。

### 2. replacement 控制器的两个宿主分支

`mountReplacements` 在工具服务注入后检测 alpha.3：没有 `definitions` 且有 `registered` 即判定为 alpha.3，见 [`src/adapter/dsh/tools-compat.ts:95-99`](../src/adapter/dsh/tools-compat.ts#L95-L99)。

**alpha.3：** 控制器先从 scope chain 找实际 inherited official source；若 counterpart executable 已存在，就收集官方名并通过一次 scoped `restrict({ deny: hiddenNames })` 隐藏官方。该 restriction 的 lease 也有 pending/cancelled/failed 状态检查，不会把未被宿主接纳的 registration 缓存为 live shadow。见 [`src/publication/replacements.ts:145-199`](../src/publication/replacements.ts#L145-L199)。

**legacy：** 控制器注册一个同定义 shadow，并在 shadow 的 `when` 中根据 counterpart 的 `publicationAdmission` 或 `toolExecutable` 决定是否让官方 fallback 不可执行；失败或缺失 counterpart 时返回官方 fallback。见 [`src/publication/replacements.ts:202-268`](../src/publication/replacements.ts#L202-L268)。这不是本次 DSH 0.3 `restrict` 语义的直接证据，只是兼容分支对照。

### 3. prompt assembly 不等于 registry admission

replacement assembly 只在它拿到匹配的 step carrier 时撤掉 `tool:<official>` 指导段。alpha.3 通过 `visibleNames(tools, agent, step)` 读取该 step；没有 step、owner 不匹配或 foreign step 时不撤段。见 [`src/publication/replacements.ts:315-358`](../src/publication/replacements.ts#L315-L358)。

测试最后专门验证：同一 agent 的 registry inspection、foreign `toolSet` 和 matching `toolSet` 产生不同 assembly 结果；只有 matching step 才撤掉官方指导段。见 [`test/replacements-admission.test.mjs:222-259`](../test/replacements-admission.test.mjs#L222-L259)。因此“全局看到 replacement 已注册”不能推出“当前 step 已接纳 replacement”。

## 120 秒超时与集合断言：必须分开

### 已知事实

- 历史报告只记录 `replacements-admission|TIMEOUT（runner FAIL 1）|120s，官方工具与 replacements 并存，替换行为回归`，见 [`TASK-0089-环境CI红灯诊断报告.md:9-20`](../TASK-0089-环境CI红灯诊断报告.md#L9-L20)。
- 测试 runner 最后调用 `report('replacements-admission')`，见 [`test/replacements-admission.test.mjs:260`](../test/replacements-admission.test.mjs#L260)；测试文件本身没有 120 秒常量。
- `waitFor` 用于 scope/linkage 和 unload 等异步条件；静态代码无法确定其实际等待的是哪个宿主事件，也无法证明某次 timeout 是断言错误、注册 lease 未结算还是 scope 事件未到达。

### 判定

“官方工具与 replacements 并存”是历史摘要对症状/断言的概括，不足以作为 120 秒超时的根因。集合断言失败应有具体 `assert` 文本；超时没有这样的断言信息。应把以下两类结果分别记录：

- **集合/语义失败：** step 的 `names()` 与预期集合不等、`UNKNOWN_TOOL`/执行结果不符、或 assembly 错撤段。这类问题可由测试夹具、适配器或生产 admission 逻辑解释。
- **超时/基础设施或宿主时序：** `waitFor`、`tools.resolve`、`systemPrompt.assemble`、lease readiness 或 `shutdown` 未返回。没有动态 trace 前，具体阻塞边界是未知。

不应因为摘要提到“并存”就删除官方工具、放宽 restriction 或把超时改成更长。

## DSH 0.3 的注册、scope 与 restrict 契约

### 源码/类型可确认的事实

- 0.3 adapter 将 `registered(name, scope)` / `registrations.getAll(scope)` 作为跨 Native/PTC roots 的**注册/诊断查询**，见 [`src/adapter/dsh/tools-compat.ts:155-161`](../src/adapter/dsh/tools-compat.ts#L155-L161)。
- 若给定 step，alpha.3 的 `toolDefinitions` 优先调用 selected root 的 `bindings(scope, step)`，并在 `declaredBy(step)` 为 false 时返回空；fallback 才使用 step declarations，见 [`src/adapter/dsh/tools-compat.ts:136-153`](../src/adapter/dsh/tools-compat.ts#L136-L153)。`toolExecutable` 同样使用 `binding`/`declares`，见 [`src/adapter/dsh/tools-compat.ts:163-180`](../src/adapter/dsh/tools-compat.ts#L163-L180)。
- alpha.3 replacement 的 counterpart readiness 由 `toolExecutable(tools, counterpart, agent)` 判断；它不是 `registered` 判断，见 [`src/publication/replacements.ts:168-175`](../src/publication/replacements.ts#L168-L175)。
- `restrict` 的调用发生在 agent 的 scoped context 上，而不是 root shared service 的替换；控制器的 disposer 与 publication lease 一起管理，见 [`src/publication/replacements.ts:188-199`](../src/publication/replacements.ts#L188-L199)。
- 当前仓库声明的 DSH peer 范围包括 `0.3.0-alpha.1`，但 dev/test 依赖和测试注释针对的是 `0.2.3-alpha.2`。见 [`package.json:219-222`](../package.json#L219-L222) 与 [`test/lib/executor.mjs:8-13`](../test/lib/executor.mjs#L8-L13)。这表明“DSH 0.3”在本任务语境中应以候选适配器/alpha.3 registry contract 讨论，不能把未提供的宿主版本行为当已验证事实。

### 不可从本地证据确认的部分

- DSH 0.3 宿主实际 `restrict` 是否在某个特定 registry root、agent own layer 或 PTC projection 上按预期 intersect；本 worktree 没有宿主 0.3 源码 checkout，且任务禁止动态实测。
- `tools.resolve`/step admission 在报告的具体宿主版本中是否因某个 pending publication 永不结算；需要宿主 trace 或最小动态复现。
- 官方工具和 counterpart 在同一名称冲突、不同 root、foreign same-scope registration 下的全部优先级；控制器只明确保护 foreign same-scope source 不被 shadow，见 [`src/publication/replacements.ts:163-167`](../src/publication/replacements.ts#L163-L167)。

## 最小下一步与维护者决策

### 建议的独立实现/验证任务边界

1. **先做诊断 fixture（不改生产语义）：** 给 `prepareStep`、`assemble`、每个 `waitFor`、lease settle、`shutdown` 增加带 agent/name/phase 的有界 trace；在超时错误中保留最后 phase。不得把 timeout 改长来掩盖阻塞。
2. **再做集合断言切片：** 单独验证每个 resolve 的 registration view、step view、executable view，明确打印 `expected/actual`；不要用 `registered/getAll` 代替 step view。
3. **最后才做宿主合同任务：** 若 trace 指向 0.3 host registry/restrict 行为，维护者提供确切 DSH 版本与 host API 源码/实测日志，再单独决定 adapter 修复；不得在没有证据时移除官方工具或放宽权限。

### 需要维护者确认的最小问题

- 受验环境的确切 DSH/DSH tools 版本和 commit 是什么？报告中的“DSH 0.3”是否指 `0.3.0-alpha.1`，还是候选测试所使用的 `0.2.3-alpha.2` alpha.3 registry API？
- 120 秒时最后一个可观测 phase 是 `tools.resolve`、prompt assembly、publication lease，还是 `shutdown`？是否有完整 runner timeout stack/日志？
- 维护者要维护的合同是否为“当前 step 只能二选一（官方或 counterpart），缺 counterpart 必须官方 fallback”，而不是“全局 registry 中只能存在一套”？测试现有断言支持前者。

在这些问题得到答案前，结论应保持：**replacement admission 的集合语义已有明确静态证据；120 秒阻塞点和宿主实际 restrict 执行边界未知，不能把两者合并成一个生产修复。**
