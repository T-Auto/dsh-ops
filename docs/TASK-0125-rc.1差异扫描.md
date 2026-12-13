# TASK-0125 rc.1 差异扫描报告：对比 0.3.0-alpha.1 的 API 与依赖面

> 任务：TASK-0125 ｜ 日期：2026-12-14 ｜ 基线：`main @ 3152ea4f`（本 worktree 起点 `14ac019` 相对该提交只多两份 TASK-0124 文档；`git diff --stat 3152ea4f HEAD -- src/` 为空，故下文的调用点行号对应当前工作树）
>
> 对照对象：DSH `0.3.0-rc.1` 源码发布包 vs `0.3.0-alpha.1` 源码发布包（同一发布形态的完整源码 zip）。
>
> **本任务纯静态**：没有运行任何 CI、构建或测试命令，也没有改动源码、测试、依赖清单或任务书；仓库内新增/修改的只有本文件。所有 rc.1 事实给出「包内路径:行号」；字节一致处给出 SHA-256 相同结论，不以版本字符串代替兼容结论。

## 0. 结论摘要

| # | 结论 | 依据（细节见对应章节） |
| --- | --- | --- |
| 1 | **核心 API 面逐字节不变**：`ToolsService`、tool registry 读法、`ToolStep`/admission、`system-prompt`/`assemble`、`sessionData`/`sessionProjections`、`dsh.client.inject` 的宿主侧实现与声明在 rc.1 与 alpha.1 完全相同 | §3、§6.1；§8.2 的 29 个 src 目录文件级 SHA-256 全同，469 个改动 `package.json` 中 468 个只有 `version` 行（§2.4） |
| 2 | **唯一删除的包是 `@deepseek-ai/dsh-client-ui-rewind`**（31 个文件），并新增 1 条升级指南；OPS 对它及 `ctx.rewind` 的引用为 0 | §2.2、§5.2；`src/` 全量检索无 `rewind` 命中 |
| 3 | **依赖面全部换版本号**：32 个 `@deepseek-ai/dsh-*` → `0.3.0-rc.1`；Cordis 生态从 `4.2.0-alpha.4` 等预发行升为稳定版（`4.2.0`、`1.2.0`、`1.10.0`、`3.20.0`）；`engines.node` 不变 | §4.1、§4.2 |
| 4 | **声明面是唯一硬阻塞**：rc.1 运行时版本为 `0.3.0-rc.1`，OPS 当前 `engines.dsh` 只接受到 `0.3.0-alpha.1`，宿主预检会判为不兼容；Cordis peer 也不接受稳定版 `4.2.0` | §4.3、§6.2 的 P0 项 |
| 5 | **76 条官方迁移指南零改动**（`v0.2.3-alpha.2/3/4` = 30+24+22 条、228 个文件逐字节相同）；rc.1 新增 1 条 `client-ui-rewind-removed`，指南条目总数 277→278 | §5 |
| 6 | **alpha.1 适配成果没有一个 API 需要改读法或签名**；需要动的是「声明 + 依赖基线 + 测试矩阵 + 事实底座」，外加 3 项 P2 观察 | §6.2 |

## 1. 输入件、解包与证据口径

### 1.1 输入件（均已核实）

| 输入 | 事实 |
| --- | --- |
| rc.1 主输入（附件只读副本） | `D:\dsh-workstation\data\attachments\v1\files\56\5664cc3e43dc54cd240c619085bbaeaf89b13208d131359df49231a2c67ce542\deepseek-harness-dsh-v0.3.0-rc.1.zip`；72,602,516 字节；29,713 个条目 |
| rc.1 SHA-256 | `5664CC3E43DC54CD240C619085BBAEAF89B13208D131359DF49231A2C67CE542`（与历史源码目录同名 zip 相同，互为校验） |
| alpha.1 对照件 | `D:\DSH-Files-v2\02-DSH开发\历代dsh源码\deepseek-harness-dsh-v0.3.0-alpha.1.zip`；72,794,936 字节；29,739 个条目 |
| alpha.1 SHA-256 | `0F3F69A6DD068C607AD907C305980437E403F081F1CC30E231F1AC9C760D4758` |
| 解包位置 | `D:\dsh-workstation\data\workstation\temp\TASK-0125\src-rc1\deepseek-harness-dsh-v0.3.0-rc.1\`、`…\src-alpha1\deepseek-harness-dsh-v0.3.0-alpha.1\`（任务专属临时目录，在仓库之外） |
| 附件原件 | 只 `Copy-Item` 到任务目录后解包，未改动、未删除；历史源码目录只读 |

### 1.2 解包口径与一处已知限制

- 两棵树都用 `tar -xf` 解包，避免 `Expand-Archive` 在大条目量下的耗时。
- tar 在两棵树**各报 13 个条目无法创建**，两树是同一批符号链接（`CLAUDE.md` 4 个：仓库根、`.agents/notes/implemented/`、`packages/`、`vendor/`；`.claude/skills`；`apps/cli/tests/profiles/acp/cordis.yml`；`apps/desktop/.env.linux.example`；`snapshots/**` 下 6 个 `system-prompt.expected.md`/`tool-schemas.expected.json`/`AGENTS.md`）。zip 的 Unix 模式位为符号链接（`0xA1FF`），Windows 无创建权限，故两树同样缺失、比较对称；这批条目不在本任务的 API/依赖证据面上。磁盘落地文件数为 rc.1 26,015、alpha.1 26,038，差异部分即 §2 的 693 条变更。
- 结论口径：凡「字节相同」均指 `Get-FileHash -Algorithm SHA256` 相同，不是版本号相同。

### 1.3 比对方法

| 步骤 | 做法 | 产物 |
| --- | --- | --- |
| 1 | 两树并列，`git diff --no-index --name-status -- <alpha1> <rc1>` 得到全量文件级差异 | 693 行：`M` 654、`A` 8、`D` 31（§2.1） |
| 2 | 按目录/包/文件三级汇总，再对 API 相关文件下钻到行 | §2、§3 |
| 3 | 对每个 OPS 依赖的 API 文件做 SHA-256 对比，确认「同 / 异」 | §3、§8.2 |
| 4 | 对 49 个 devDependencies 逐个映射到 rc.1 的包版本（`packages/*/*/package.json`、`apps/*/package.json`、`vendor/*/package.json`） | §4.1 |
| 5 | 对 `docs/upgrade-guide/**` 逐版本目录比对条目与文件哈希 | §5 |

### 1.4 证据口径

- 路径一律写作「发布包内相对路径:行号」。`packages/core/tools/src/index.ts:373` 指 rc.1 发布包内的该文件；alpha.1 同位置文件的内容一致性用 §8.2 的 SHA-256 表证明，不重复贴两遍行号。
- 本报告区分三类结论：**保持**（文件字节相同）、**变化**（内容/行为变化，附宿主侧调用链证据）、**移除**（包/API 不存在）。无法静态判定的单列 §7「待实测」，不写成结论。

## 2. 包级差异

### 2.1 总览

| 状态 | 数量 | 说明 |
| --- | --- | --- |
| M（内容变化） | 654 | 见下表与 2.4；其中 469 个是 `package.json` |
| A（新增） | 8 | 见 2.3 |
| D（删除） | 31 | 全部与 `packages/experimental/client-ui-rewind/` 有关（2.2） |
| 合计 | 693 | 相对两树约 2.6 万个文件，97% 以上文件内容相同 |

**M 文件按类别**

| 类别 | 数量 | 备注 |
| --- | --- | --- |
| `package.json` | 469 | 468 个只有 `version` 行；1 个新增依赖（2.4） |
| 文档 / README / i18n yaml | 59 | 含 `.agents/notes` 12、`docs/**` 若干、各包 README |
| 测试（`tests/`、`*.spec.*`、`*.test.*`） | 57 | 均为行为/夹具更新，不是宿主 API 声明 |
| 源码 ts/tsx/js/mjs | 32 | 2.5 逐项列出 |
| 原生源码 cs/swift/cpp | 15 | 全在 `packages/experimental/cua-*` 与 `subprocess/win32-process/verify` |
| 快照 | 7 | CUA 提示文字与子代理会话快照（2.6） |
| locale json | 7 | 文案 |
| 其他 | 6 | 4 个 tsconfig + 2 个脚本基线 json |
| CSS | 2 | 会话面板活动区样式 |

**M 文件按顶层目录（主要项）**

| 目录 | 数量 | 目录 | 数量 |
| --- | --- | --- | --- |
| `packages/experimental` | 174 | `packages/llm` | 9 |
| `packages/client` | 101 | `packages/context` | 9 |
| `packages/util` | 27 | `packages/connector` | 9 |
| `packages/session` | 24 | `packages/extensions` | 8 |
| `apps/web` | 21 | `packages/test-support` | 8 |
| `packages/core` | 12 | `packages/bundle` | 7 |
| `packages/host` | 12 | `packages/boot` | 7 |
| `.agents/notes` | 12 | `vendor/**` | 18（12 个包 + `vendor/im/*` 6 个） |
| `packages/shell` | 10 | 仓库根文件 | 6（`package.json`、`pnpm-lock.yaml`、3 个 tsconfig、`vitest.config.ts`） |

### 2.2 唯一被删除的包：`@deepseek-ai/dsh-client-ui-rewind`

- 包集合比对（workspace 成员清单：`packages/*/*`、`apps/*`、`vendor/*`、`vendor/im/*` 的 `package.json`）：alpha.1 468 个包名、rc.1 467 个；**新增 0 个、删除 1 个**，即 `@deepseek-ai/dsh-client-ui-rewind@0.3.0-alpha.1`。（全树共 510 个 `package.json`，含快照夹具与嵌套 fixture；§2.4 的 469 是「内容变化的文件数」，与包名集合不是同一口径。）
- 删除的文件（31 个）：`packages/experimental/client-ui-rewind/{package.json,cordis.patch.yml,README*.md,README.i18n.yaml,locale/*.json,src/**,tests/**,tsconfig*.json,tsdown.config.ts}`，另含 `apps/web/tests/rewind.e2e.ts`。
- rc.1 对应新增升级指南 `docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/`（§5.2）。
- **对 OPS 的影响**：`src/` 对 `rewind`、`client-ui-rewind`、`ctx.rewind` 的检索命中为 0（`dsh-plugin.json` 与 `package.json` 也未引用该 bundle）。因此该项是宿主侧**移除**，对 alpha.1 适配成果**无影响**。

### 2.3 新增文件（8 个）

| 文件 | 性质 |
| --- | --- |
| `docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/{guide.md,guide.zh.md,guide.i18n.yaml}` | 新增升级指南条目（3 个） |
| `packages/client/ui-subagent/src/client/SubagentRowActions.tsx` 与 `packages/client/ui-subagent/tests/row-actions.client.spec.tsx` | 子代理面板行操作（新 slot 的宿主自用方） |
| `packages/experimental/cua-windows/native/entry/SharedJob.cs`、`.../tests/SharedJobChecks.cs` | CUA 原生共享 Job 辅助 |
| `apps/desktop/tests/windows-update-cua-helper.md` | 桌面测试说明 |

### 2.4 469 个 `package.json` 里只有一个不是「纯版本号」

- 468 个文件的 diff 只有一行 `"version": "0.3.0-alpha.1"` → `"version": "0.3.0-rc.1"`（或 vendor 包的 `-alpha.4` → 稳定号）。
- 唯一例外：`packages/experimental/cua-animations/package.json` 额外新增 `"@deepseek-ai/dsh-session": "workspace:*"` 依赖。属 CUA 包，OPS 不消费。
- 因此 **包级 exports / peerDependencies / engines 没有任何变化**；「包级地图」在 rc.1 上只需要把版本列整体改成 `0.3.0-rc.1`（依赖面见 §4）。

### 2.5 源码级变化的完整清单（32 个 ts/tsx）

| 分组 | 文件 | 是否在 OPS 读面上 |
| --- | --- | --- |
| 客户端原语 | `packages/client/ui-primitives/src/client/HoverCard.tsx`（disabled 重新启用后重启悬停延迟） | 否；OPS 只用 `Switch`（§3.7） |
| 会话面板 | `packages/client/ui-session-panel/src/client/{ActivitySection.tsx,activities.ts,index.ts,slots.ts}`（新增 `conversation.session.panel.activity.item.actions` slot） | 否；OPS 不注册会话面板 slot |
| 子代理 | `packages/client/ui-subagent/src/client/{SubagentCatalog.tsx,index.ts}` + 新增 `SubagentRowActions.tsx`（占用上面的新 slot） | 否 |
| CUA / app-cast | `packages/experimental/{app-cast/src/{client/mount.ts,client/runtime.ts,index.ts,types.ts},cua/src/{access.ts,client/*,guidance.ts,index.ts},cua-animations/src/{animator.ts,index.ts},cua-windows/src/native-runtime.ts,liveshare/src/endpoint-classification.ts}` | 否 |
| 宿主内 API 目录 | `packages/extensions/cordis-client-runner/src/client/slot-catalog.ts`、`cordis-host-runner/src/api-catalog.ts` | 目录数据：只去掉 `rewind` 相关项、加新 slot（§3.9） |
| 官方 bundle 名册 | `packages/util/official-bundles/src/plugin-manager.ts` | 否（OPS 不在官方 bundle 名单内） |
| Windows 子进程 | `packages/subprocess/win32-process/src/{abi.ts,process.ts}`（Job 上限增加 `JOB_OBJECT_LIMIT_BREAKAWAY_OK`） | 行为面，见 §3.9 / §7 |
| 脚本与测试辅助 | `scripts/{client-bundle-purity.spec.ts,experimental-package-policy.ts,gen-cordis-catalog.ts,gen-doc-graphs.ts,release/families.spec.ts,verify-package-readme-model-experience.ts}`、`vitest.config.ts` | 否 |

### 2.6 快照与原生变化

- 7 个快照变化：`snapshots/{session,sdk}/cua-*/system-prompt.expected.md`、`snapshots/session/ptc-script-retained/system-prompt.expected.md`（CUA 提示措辞）、`snapshots/web/subagent-conversation/*.expected.md`（新增行内按钮）。都不是 OPS 读面。
- 15 个原生源码变化全在 CUA 的 macOS/Windows animator 与 `cua-windows` 共享 Job 辅助，以及 `subprocess/win32-process/verify/abi-probe.cpp`；除 §3.9 的 Job 标志外不影响 OPS。

## 3. 宿主 API 差异（逐项，rc.1 证据）

> 本节所有 rc.1 文件与 alpha.1 同路径文件的 SHA-256 相同（§8.2），因此「rc.1 行号」同时就是 alpha.1 同语义位置。**结论 = 保持**，除非另行注明。

### 3.1 `ToolsService`（`ctx.tools`）公开成员面

文件：`packages/core/tools/src/index.ts`（14 个 src 文件全部与 alpha.1 相同）。

| 成员 | rc.1 位置 | TS 可见性 | 结论 |
| --- | --- | --- | --- |
| `class ToolsService extends Service implements ToolRegistry` | `:113` | 公开服务；`declare module '@deepseek-ai/cordis'` 把 `ctx.tools` 标成它（`:34-38`） | 保持 |
| `static inject = ['systemPrompt']`、`static Config`（`mode`/`maxParallelSubCalls` 为 `z.never()` 的已移除项） | `:114-118` | 公开 | 保持 |
| 注册可读视图 `registrations: ToolSource`（`get` → `registered`，`getAll` → `visible`） | `:138-141` | `private`（仅类型层；运行时存在于原型） | 保持 |
| `register(tool)` | `:168` | 公开 | 保持 |
| `include(registry: Pick<ToolRegistry,'get'\|'getAll'>)` | `:224` | 公开 | 保持 |
| `restrict(filter: ToolRestriction)` | `:273` | 公开 | 保持 |
| `get(name, scope?)` | `:373` | 公开 | 保持 |
| `getAll(scope?)` | `:387` | 公开 | 保持 |
| `setHosts(registry: ToolRegistry)` | `:512` | 公开 | 保持 |
| `execute(input: ToolBatchInput)` | `:556` | 公开 | 保持 |
| `guard(guard: ToolGuard)` | `:583` | 公开 | 保持 |
| `visible(scope)`（候选合并/遮蔽） | `:305` | `private` | 保持 |
| `names(scope)`（restrictable / known 两集） | `:329` | `private` | 保持 |
| `registered(name, scope)`（跨 Native/PTC 可见注册） | `:347` | `private` | 保持 |
| `selectRoot(scope)`（选中根 registry） | `:493` | `private` | 保持 |
| `ctx.systemPrompt.tools(({scope, toolStep}) => …)` 接线 | `:145-153` | 构造期内部 | 保持 |

要点：alpha.1 适配里读的 `registered` / `registrations` / `names` / `selectRoot` 本来就不是 TS 公开成员，而是**运行时存在、类型层私有**；rc.1 的可见性与 alpha.1 一致（文件字节相同），所以这一「私有但可用」的风险没有变化。`packages/core/tools/src/registry.ts:17-48` 的 `ToolRegistry`（`register`/`include`/`get`/`getAll`）同样未变；`:106` 的 `ToolRegistryUnavailableError` 保留。

### 3.2 tool registry 读法（任务点名的 include/get/getAll/restrict/guard/names/registered）

| 读法 | rc.1 证据 | 语义要点（与 alpha.1 相同） |
| --- | --- | --- |
| `include(registry)` | `packages/core/tools/src/index.ts:224-232` | 把外部 registry 的 `get`/`getAll` 作为一层加入；返回精确 disposer |
| `get(name, scope)` | `:373-374` | 只读**选中根** registry 的条目（PTC 根下只有 `run_code`）；同名多定义时抛 `ToolCompositionError` |
| `getAll(scope)` | `:387-389` | 只列选中根的条目；同名多定义时抛错 |
| `restrict(filter)` | `:273-296` | 仅接受 scoped 上下文；`deny`/`allow` 名字必须是已知可限制名；返回 disposer |
| `guard(guard)` | `:583-584` | 追加执行前守卫层 |
| `names(scope)` | `:329-336`（由 `:305` 的 `visible` 派生） | 返回 `{restrictable, known}`；`restrict` 用它校验名字 |
| `registered(name, scope)` | `:347-348`（`findToolCandidate`） | 跨 Native/PTC 解析「可见注册」，即 `registrations.getAll` 的单项读法 |
| `registrations.getAll(scope)` | `:138-141` | `listToolCandidates(this.visible(scope))`，跨两个 scope 的注册视图 |
| `selectRoot(scope)` | `:493-…`；只读不抛版在 `src/adapter/dsh/tools-compat.ts:216-221` 兜底 | 选中根 registry（Native 根或 PTC 根） |
| `setHosts(registry)` | `:512-533` | 执行宿主注册表；`include` 一次、按 scope 转调 |
| `view(scope)`（0.2 旧读法） | rc.1 **不存在**（`index.ts` 全文件无 `view(` 成员定义） | OPS 只在 `isAlpha3Tools()` 为假（0.2 宿主）时走 `view`；0.3 路径不使用（§6.1） |
| `definitions`/`executable`/`resolve`（0.2 旧读法） | rc.1 **不存在** | 同上：0.3 路径不使用，OPS 保留为 0.2 方言分支 |

### 3.3 `ToolStep` 与 admission 语义

| 契约 | rc.1 证据 | 结论 |
| --- | --- | --- |
| `class ToolStep`（`agent` + 该步声明集） | `packages/core/tools/src/step.ts:15` | 保持 |
| `static capture(tools: Pick<ToolRegistry,'getAll'>, agent)` | `:30` | 保持 |
| `get declarations`（按声明顺序快照） | `:35` | 保持 |
| `declares(definition)`（同一性判断） | `:44` | 保持 |
| 宿主每步捕获并在 `assemble`/`execute` 中携带 | `packages/core/agent-loop/src/agent.ts:295-296`（`ToolStep.capture` → `systemPrompt.assemble({..., modelSelection, toolStep})`）、`:311`、`:574`（`execute({... toolStep: decision.toolStep})`） | 保持 |
| `AssembleContext.toolStep` 的宿主声明 | `packages/core/tools/src/index.ts:20-25`（module augmentation） | 保持 |
| `AssembleContext.agent/modelSelection` 的宿主声明 | `packages/core/agent/src/runtime-types.ts:18-25` | 保持 |
| `ToolBatchInput.toolStep`（执行期以步声明为准） | `packages/core/tools/src/registry.ts:52`（`ToolBatchInput`）、`:71`（`toolStep`） | 保持 |
| 系统提示准入（admission） | `packages/core/system-prompt/src/admission.ts:23`（`SystemAdmission`）、`:87`（`assembleSystemAdmission`）；`packages/core/system-prompt/src/index.ts:493`（`inject=['sessionProjections']`）、`:513/:540`（admission 投影注册）、`:701/:839-847`（assembly 使用准入状态） | 保持 |
| `tools/pre-execute` 等准入管线 | `packages/core/tools/src/pipeline.ts`（42KB，文件 SHA 相同） | 保持 |

### 3.4 `system-prompt`：`section` / `getSectionOrder` / `tools` / `assemble`

| 契约 | rc.1 证据 | 签名/语义 | 结论 |
| --- | --- | --- | --- |
| `class SystemPrompt extends Service` | `packages/core/system-prompt/src/index.ts:492` | — | 保持 |
| `section(section: PromptSection): () => void` | `:550` | 近作用域优先、同名后者胜、dispose 后按 retirement 准入 | 保持 |
| `getSectionOrder(name: PromptSectionOrderName): number` | `:576` | 内建顺序表（`TOOL_BASH` 等） | 保持 |
| `tools(provider: (context: AssembleContext) => ToolProviderResult): () => void` | `:627` | provider 每轮 assembly 求值 | 保持 |
| `assemble(context: AssembleContext = {}): Promise<PromptAssembly>` | `:696` | 返回 presentation + `systemUpdates()` + `tools` | 保持 |
| `PromptSection`（含 `text: string \| ((context: AssembleContext) => string)`、`order`、`interpolate`、`complete`、`replacement`、`retirement`） | `:66-101` | OPS 用 `text` 闭包读 `context.scope`、`interpolate:false` | 保持 |
| `AssembleContext`（`session`/`scope`/`signal` + 两个 module augmentation） | `:53-63`；增补点 `packages/core/tools/src/index.ts:20-25`、`packages/core/agent/src/runtime-types.ts:18-25` | — | 保持 |
| `PromptPresentation` / `PromptAssembly` | `:168` / `:181`（`systemUpdates:188`、`tools:189`） | OPS 读 `assembly.tools` 与 `assembly.sections` | 保持 |

### 3.5 `sessionData` 读面

| 契约 | rc.1 证据 | 结论 |
| --- | --- | --- |
| `abstract class SessionDataService extends Service`（服务名 `sessionData`） | `packages/core/session-data/src/data.ts:385` | 保持 |
| `getState(data: ReadonlySessionData, key: string)`（服务形态） | `:482-483` | 保持 |
| `ReadonlySessionData` / `SessionData` | `:160` / `:233` | 保持 |
| `ReadonlySessionData.getState(key)`（视图形态） | `:204` | 保持 |
| `readonlyView(): ReadonlySessionData` | `:254` | 保持 |
| `SessionStateMeta`（`seq`、`stateVersion`、`registered`、`error`） | `:59-72` | 保持 |
| `SessionStateEntry<S>`（`value`、`meta`、可选 `error`） | `:78-84` | 保持 |

OPS 的用法是 `data.getState(session.readonlyView(), 'agentPreset')` 后读 `entry.meta.error` 与 `entry.value`（`src/consumer/identity.ts:50-52`），与上表逐项对应，**保持**。

### 3.6 `sessionProjections` 读面

| 契约 | rc.1 证据 | 结论 |
| --- | --- | --- |
| `class SessionProjectionRegistry extends Service`（服务名 `sessionProjections`） | `packages/session/session-projection/src/index.ts:315` | 保持 |
| `register(...)`（三个重载） | `:358`、`:370`、`:374` | 保持 |
| `stateOf(session, key): unknown` | `:494` | 保持 |
| `getProjections(subject, keys?)` / `ProjectionSnapshot` | `:561` / `:211` | 保持 |
| `snapshotData(...)` | `:599` | 保持 |
| `summaryKeys()` | `:615` | 保持 |
| `getProjectionsFromCache(...)` | `:649` | 保持 |
| `onChanged(...)` / `onEventChanged(...)` | `:516` / `:537` | 保持 |
| `ProjectionHandle.stateOf` | `:52`、`:64` | 保持 |
| `ProjectionDefinition` / `types.ts` 投影表 | `:87`；`src/types.ts`（3.3KB，SHA 相同） | 保持 |

OPS 只调用 `stateOf(session,'agentPreset')`（`src/consumer/identity.ts:55-58`），**保持**。

### 3.7 客户端注入面（`dsh.client.inject`、`ui-primitives`、slot、locale）

| 契约 | rc.1 证据 | 结论 |
| --- | --- | --- |
| 插件 `dsh.client` 清单类型：`DshManifest.dsh?`、`DshClientManifest{platform, inject?, immediately?}` | `packages/util/package-manifest/src/types.ts:28`、`:87-93`（`inject` 注释明确是「信息性包名依赖，不是 Cordis 服务注入」） | 保持 |
| `dsh.client.inject` 的消费路径 | `packages/client/modules/src/**`（16 文件 SHA 相同）、`packages/client/web/src/**`（14 文件 SHA 相同，`boot.ts:130` 按 `immediately` 选行） | 保持 |
| 客户端原语入口 / `Switch` | `packages/client/ui-primitives/src/client/index.ts:33`（`export { Switch } from './Switch.tsx'`）；`HoverCard.tsx` 变化但 OPS 不用 | 保持（`Switch` 未变） |
| OPS 使用的插件管理页 slot：`plugins.row.config`（keyed, root）、`plugins.detail.section`（list, root） | `packages/client/ui-plugin-manager/src/client/index.ts:153`、`:156`；`src/**` 25 个文件 SHA 全同 | 保持 |
| `LocaleNamespaceMap` / `TranslateNS` | `packages/client/ui-slots/src/client/index.ts:39`、`:79`；`ui-slots/src` 4 文件 SHA 相同 | 保持 |
| 宿主新增 slot `conversation.session.panel.activity.item.actions` | `packages/client/ui-session-panel/src/client/slots.ts:64-69` | 变化（**新增**，向后兼容；OPS 0 引用） |
| `dsh.client.inject` 的 OPS 侧声明 | `package.json:149-163`（bundle.patch、client.inject 五项、platform/immediately） | 提供方契约未变，声明无需改 |

### 3.8 OPS 依赖的其它宿主契约（文件字节相同）

| 契约 | rc.1 证据 | 结论 |
| --- | --- | --- |
| `@deepseek-ai/dsh-scope`：`ScopeKey`、`createScope`、`scopeOf`、`scopeChainOf`、`scopeTarget` | `packages/core/scope/src/index.ts:15`、`:137`、`:154`、`:98`、`:170`；`src` 2 文件 SHA 相同 | 保持 |
| `@deepseek-ai/dsh-app-boot`：`loadProfileDirectory`、`resolveBundleDir`、`composeEntries`、`readProfilePatches`、`readProfilePlugins`、`loadOverlayPatches` | `packages/boot/app-boot/src/profile.ts:780`、`:753`；`src/index.ts:23/40/64/72/78`；`profile-context.ts:75`；`profile-plugins.ts:65`；23 个 src 文件 SHA 相同 | 保持 |
| `pluginPackages` 服务与 `resolution.entries[*].{scope,name,packageDir}` | `packages/boot/app-boot/src/profile-resolution/service.ts:20`（augmentation）、`:60`（class）、`:80`（`get resolution`）；`profile.ts:133`（`RuntimeResolutionEntry`）、`:143`（`scope`）、`:169-177`（`RuntimeResolution.entries`） | 保持 |
| `getDshRuntimeVersion()`（运行时版本权威） | `packages/boot/app-boot/src/plugin-compatibility.ts:44-49` | 保持（返回值改为 `0.3.0-rc.1`，见 §4.3） |
| 插件兼容评估器 `evaluatePluginCompatibility`（`engines.dsh` 优先、`includePrerelease`） | `plugin-compatibility.ts:51-53`、`:55-74`、`:87-102`；调用点 `profile.ts:801`、`compatibility-preflight.ts:105` | 保持（语义不变，是 §4.3 阻塞的判定依据） |
| Cordis root：`Symbol.for('cordis.root')` | `vendor/cordis/src/utils.ts:62`；`vendor/cordis` 源码仅 `package.json` 版本行变化 | 保持 |
| `@deepseek-ai/cordis-plugin-loader` 的 `EntryOptions` | `vendor/loader`（源码 SHA 相同） | 保持 |
| `sandbox`/`sandboxPolicy`/`subprocess`/`fs`/`settings`/`typert-protocol`/`typert-registry`/`config-editor`/`atomic-write` 服务与类型 | 对应包 `src/**` 文件级 SHA 全同（§8.2） | 保持 |
| `ToolDefinition`/`ToolGuard`/`ToolRunContext`/`ToolExecutionResult`/`ToolExecutionToken` | `packages/core/tools/src/contracts.ts`（24KB，SHA 相同）；`registry.ts` | 保持 |

### 3.9 行为差异（不是签名差异）

| 变化 | rc.1 证据 | OPS 影响 |
| --- | --- | --- |
| Cordis 从 `4.2.0-alpha.4` 升为稳定 `4.2.0`（插件 `1.2.0`、cosmokit `1.10.0`、schemastery `3.20.0`） | `vendor/*/package.json:4`；`vendor` 源码除版本行外无变化（§8.2） | 依赖/peer 声明必须扩容（P0，§6.2）；发布构件字节未验证（§7） |
| Windows Job 增加 `JOB_OBJECT_LIMIT_BREAKAWAY_OK` | `packages/subprocess/win32-process/src/abi.ts:37-38`、`process.ts:345` | 行为面：`CREATE_BREAKAWAY_FROM_JOB` 子进程可脱离 kill-on-close Job；OPS 的 worker/Bash/PTC 退出清理需一次实测（§7） |
| 会话面板活动行新增 `activity.item.actions`，有该 slot 时 `goto` 箭头让位 | `ui-session-panel/src/client/ActivitySection.tsx`（diff）、`slots.ts:64-69`、`activities.ts` | OPS 不注册，无影响 |
| 子代理活动行新增行末按钮 | `ui-subagent/src/client/SubagentRowActions.tsx`（新增）、`index.ts` | 无影响 |
| `HoverCard` 在 `disabled` 变回 false 且指针仍在锚点内时重启悬停延迟 | `ui-primitives/src/client/HoverCard.tsx`（diff） | OPS 不用 `HoverCard`，无影响 |
| 官方 bundle 名册：`dsh-cua-bundle` 进 `EXTENSION_BUNDLES`，`dsh-experimental-auto-review` 移到 `MORE_BUNDLES` | `packages/util/official-bundles/src/plugin-manager.ts`（diff） | OPS 不是官方 bundle，无影响 |
| API/槽位目录数据：只删 `rewind` 相关、加新 slot | `cordis-host-runner/src/api-catalog.ts`（-22/+6 行，唯一删除项为 `key: 'rewind'`）、`cordis-client-runner/src/client/slot-catalog.ts` | 无影响 |

## 4. 依赖面差异

### 4.1 49 个 devDependencies 对照（alpha.1 声明 → rc.1 版本）

**A 组：32 个 `@deepseek-ai/dsh-*`，全部 `0.3.0-alpha.1` → `0.3.0-rc.1`。** 证据：各包 `packages/**/package.json:4` 的 `version`（唯一变化行），例如 `packages/core/tools/package.json:4`、`packages/boot/app-boot/package.json:4`。逐一映射结果：

| 包（32 个） | rc.1 |
| --- | --- |
| `dsh-agent-loop`、`dsh-api-gateway`、`dsh-api-remotes`、`dsh-app-boot` | 0.3.0-rc.1 |
| `dsh-client-locale`、`dsh-client-modules`、`dsh-client-store`、`dsh-client-ui-plugin-manager`、`dsh-client-ui-primitives`、`dsh-client-ui-renderer`、`dsh-client-ui-settings`、`dsh-client-ui-slots` | 0.3.0-rc.1 |
| `dsh-config-editor`、`dsh-fs-local`、`dsh-fs-observation-policy`、`dsh-jobs-local`、`dsh-ptc-runtime-node` | 0.3.0-rc.1 |
| `dsh-sandbox-local`、`dsh-scope`、`dsh-settings`、`dsh-subprocess`、`dsh-subprocess-local`、`dsh-system-prompt` | 0.3.0-rc.1 |
| `dsh-tool-call-timeout-policy`、`dsh-tool-fs`、`dsh-tool-fs-search`、`dsh-tool-registry-native`、`dsh-tool-registry-ptc`、`dsh-tools` | 0.3.0-rc.1 |
| `dsh-typert-protocol`、`dsh-typert-registry`、`dsh-working-directory` | 0.3.0-rc.1 |

**B 组：6 个 DSH 家族包（Cordis 生态），预发行 → 稳定版。** 证据：`vendor/*/package.json:4`。

| 包 | alpha.1 声明 | rc.1（vendor 版本） | 证据 |
| --- | --- | --- | --- |
| `@deepseek-ai/cordis` | `4.2.0-alpha.4` | **`4.2.0`** | `vendor/cordis/package.json:4` |
| `@deepseek-ai/cordis-plugin-group` | `1.2.0-alpha.4` | **`1.2.0`** | `vendor/group/package.json:4` |
| `@deepseek-ai/cordis-plugin-include` | `1.2.0-alpha.4` | **`1.2.0`** | `vendor/include/package.json:4` |
| `@deepseek-ai/cordis-plugin-loader` | `1.2.0-alpha.4` | **`1.2.0`** | `vendor/loader/package.json:4` |
| `@deepseek-ai/cosmokit` | `1.10.0-alpha.4` | **`1.10.0`** | `vendor/cosmokit/package.json:4` |
| `@deepseek-ai/schemastery` | `3.20.0-alpha.4` | **`3.20.0`** | `vendor/schemastery/package.json:4` |

**C 组：11 个非 DSH 包，rc.1 不改变其版本。** `@dsh-std/manifest`、`@types/node`、`@types/react`、`@types/react-dom`、`@types/semver`、`js-tiktoken`、`jsdom`、`react`、`react-dom`、`typescript`、`yaml`。这些包不在 rc.1 发布包内（`packages/`、`apps/`、`vendor/` 均无同名包），版本由本仓库自有声明决定；rc.1 客户端包的 `package.json` 只有 `version` 变化，所以它们对 React/TS 的 peer 期望不变。

### 4.2 依赖面的净变化

- 38 个 DSH 家族包全部换号（32 + 6），11 个非 DSH 包不动。
- 包集合 468 → 467（只删 `@deepseek-ai/dsh-client-ui-rewind`，无新增）。
- rc.1 根 `package.json:8-10` 的 `engines.node` 仍为 `^24.22.3 || >=26.13.1`；`apps/cli/package.json`（发布名 `@deepseek-ai/dsh`）同为该范围，`version` 为 `0.3.0-rc.1`。
- rc.1 根 `package.json` 的 `devDependencies` 与 alpha.1 完全相同（该文件只有 `version` 行变化），因此没有新增或删除 DSH 自身的第三方开发依赖。

### 4.3 `engines.dsh` / `engines.node` 与运行时版本

| 项 | alpha.1 | rc.1 | 证据 |
| --- | --- | --- | --- |
| 运行时版本（`getDshRuntimeVersion` 读 app-boot 自身版本） | `0.3.0-alpha.1` | **`0.3.0-rc.1`** | `packages/boot/app-boot/package.json:4`；读取实现 `plugin-compatibility.ts:44-49` |
| 宿主 Node 引擎 | `^24.22.3 \|\| >=26.13.1` | 不变 | `package.json:8-10`、`apps/cli/package.json` |
| 插件兼容判定 | `engines.dsh` 优先，`includePrerelease: true` | 不变 | `plugin-compatibility.ts:51-53`、`:55-61` |
| OPS 当前 `engines.dsh` / `peer['@deepseek-ai/dsh']` | `>=0.2.2-rc.1 <0.2.3-0 \|\| >0.2.3-0 <0.3.0-0 \|\| 0.3.0-alpha.1` | **不命中 `0.3.0-rc.1`**（第三段只按名接受 alpha.1；第二段上界 `<0.3.0-0` 排除它） | `package.json:221`、`package.json:284`；矩阵先例见 [TASK-0113](TASK-0113-边界版本判定矩阵.md) 的拒绝行 |
| OPS 当前 Cordis 声明 | dev `4.2.0-alpha.4`；peer `~4.1.0 \|\| 4.2.0-alpha.1 \|\| 4.2.0-alpha.2 \|\| 4.2.0-alpha.4` | **不覆盖稳定版 `4.2.0`** | `package.json:220`、`:232` |

由此得到 §6.2 的三个 P0：**不先改声明，rc.1 宿主会在预检阶段把 OPS 判为不兼容**（宿主 `profile.ts:801`、`compatibility-preflight.ts:105`），OPS 自己的 `assertHostFloor`（`src/adapter/dsh/host-floor.ts:33-40`）也会拒绝启动。

## 5. 官方升级迁移指南（76 条）

### 5.1 76 条逐字节无更新

- 口径：`docs/upgrade-guide/v0.2.3-alpha.{2,3,4}` 三条版本线，条目数 30 + 24 + 22 = **76 条**，文件数 228（每条 `guide.md`、`guide.zh.md`、`guide.i18n.yaml`）。
- 比对：228 个文件在两个 rc.1/alpha.1 发布包中逐文件 SHA-256 相同，**差异 0**。
- 结论：alpha.1 适配依据的这 76 条迁移指南在 rc.1 里没有任何改写、增补或删除；[TASK-0104 T-17/18/19 记录](TASK-0104-T17-18-19-实测复验记录.md) 的逐条结论不需要因指南文本变化而重做。

### 5.2 rc.1 新增 1 条

- 新增：`docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/{guide.md,guide.zh.md,guide.i18n.yaml}`；指南条目总数 277 → **278**。
- 内容要点（`guide.md:1-23`）：移除实验包 `@deepseek-ai/dsh-client-ui-rewind` 及其 `.`、`./client`、`./remote`、`./typert`、`./types`、`./cordis.patch.yml`、`./locale/*.json` 入口，移除 `ctx.rewind` 服务与 `rewind` Remote；已安装 `0.3.0-alpha.1` 副本的 profile 会因运行时 peer 版本检查失败而无法加载；`origin: 'rewind'` 的历史 Session 仍可读。
- **OPS 命中：0**。`src/`、`dsh-plugin.json`、`package.json` 均无 `rewind`/`client-ui-rewind`/`ctx.rewind`；因此该条对 alpha.1 适配成果无迁移动作。

### 5.3 其它指南目录

- `v0.3.0-alpha.1` 之外没有新的版本目录；`v0.2.3-alpha.2/3/4` 之外的旧目录（`v0.1.7-rc.2` … `v0.2.3-alpha.1`）条目数两版相同。

## 6. 对 alpha.1 适配成果的影响面清单

> 调用点列来自 `main @ 3152ea4f`（已验证 `git diff 3152ea4f HEAD -- src/` 为空，故与当前工作树一致）。「rc.1 结论」以 §3 的字节一致证据为准。

### 6.1 逐 API 结论表

| # | OPS 依赖的 API | OPS 调用点（`main@3152ea4f`） | rc.1 证据 | 结论 |
| --- | --- | --- | --- | --- |
| 1 | `ctx.get('tools')` / `ctx.tools` 取服务 | `src/adapter/dsh/tools-compat.ts:206-213`；`src/ptc/surface-lock.ts:134` | `packages/core/tools/src/index.ts:34-38`、`:113` | 保持 |
| 2 | `tools.register(def)` | `tools-compat.ts:400`、`:402` | `index.ts:168` | 保持 |
| 3 | `tools.include({get,getAll})`（条件注册的三态） | `tools-compat.ts:370-403`（`:385`） | `index.ts:224-232`；`registry.ts:30` | 保持 |
| 4 | `tools.get(name, scope)` | `tools-compat.ts:298`、`:337` | `index.ts:373` | 保持 |
| 5 | `tools.getAll(scope)` | `tools-compat.ts:124`、`:336`、`:413` | `index.ts:387` | 保持 |
| 6 | `tools.registered(name, scope)`（跨 Native/PTC 可见注册） | `tools-compat.ts:142`、`:164`、`:293`、`:322`、`:334` | `index.ts:347`（类型私有、运行时存在） | 保持 |
| 7 | `tools.registrations.getAll(scope)` | `tools-compat.ts:122` | `index.ts:138-141`（类型私有、运行时存在） | 保持 |
| 8 | `tools.selectRoot(scope)` + 根的 `bindings/binding/declaredBy/renderSdk` | `tools-compat.ts:216-235`、`:266-270`、`:316-319` | `index.ts:493`；PTC 根 `packages/core/tool-registry-ptc/src/index.ts:119/129/139/196` | 保持 |
| 9 | `tools.names(scope)` / `tools.view(scope)` 取 restrictable | `tools-compat.ts:433-455`；`src/ptc/surface-lock.ts:137`、`:139` | `index.ts:329`；`view` 在 0.3 不存在（OPS 只在 0.2 分支读） | 保持 |
| 10 | `tools.restrict({deny})` | `src/ptc/surface-lock.ts:151`；`src/session-shells.ts:339` | `index.ts:273-296` | 保持 |
| 11 | `tools.guard(fn)`（兼容面声明，无调用点） | `tools-compat.ts:63`（接口成员） | `index.ts:583` | 保持 |
| 12 | `tools.setHosts(registry)`（目录枚举分支） | `tools-compat.ts:360` | `index.ts:512` | 保持 |
| 13 | `ToolStep`（`agent`/`declarations`/`declares`） | `tools-compat.ts:15-20`、`:258-277`、`:409-421` | `step.ts:15/30/35/44` | 保持 |
| 14 | `toolStep` 作为 assembly 输入 + `assembly.tools/sections` 读面 | `src/publication/presentation.ts:20-30`、`:43-44`、`:49` | `system-prompt/src/index.ts:696`、`:181-190`；增补点 `tools/index.ts:20-25`、`agent/src/runtime-types.ts:18-25`；宿主捕获 `agent-loop/src/agent.ts:295-296` | 保持 |
| 15 | `systemPrompt.section(...)` | `src/legacy/host.ts:122`；`src/consumer/mount.ts:55`；`src/prompt-injection/index.ts:63-66` | `system-prompt/src/index.ts:550`、`:66-101` | 保持 |
| 16 | `systemPrompt.getSectionOrder(name)` | `src/consumer/mount.ts:55` | `system-prompt/src/index.ts:576` | 保持 |
| 17 | `systemPrompt.assemble(context)` | `src/publication/presentation.ts:30` | `system-prompt/src/index.ts:696` | 保持 |
| 18 | `sessionData.getState(view,'agentPreset')` + `meta.error`/`value` | `src/consumer/identity.ts:46-53` | `session-data/src/data.ts:482`、`:204`、`:59-84`、`:254` | 保持 |
| 19 | `sessionProjections.stateOf(session,'agentPreset')` | `src/consumer/identity.ts:55-58` | `session-projection/src/index.ts:494` | 保持 |
| 20 | `agentPresets.composedPreset(agent.ctx)`（可选服务） | `src/consumer/identity.ts:39-44` | `packages/preset/agent-preset-registry/src/index.ts:360`（src 未变） | 保持 |
| 21 | `workingDirectory` 服务 `ensure/get` | `src/adapter/dsh/working-directory.ts:7-8`（接口声明 ensure/get）、`:30`（`live.ensure`）、`:37`（`live.get`） | `packages/session/working-directory/src/index.ts:101`、`:163`、`:187`（src 未变） | 保持 |
| 22 | `@deepseek-ai/dsh-scope` 加载与 scope 读取 | `src/adapter/dsh/host.ts:24`、`:109-118`；`src/adapter/dsh/root.ts:10-22`（`Symbol.for('cordis.root')` 在 `:10`，`rootOf` 在 `:12-22`） | `packages/core/scope/src/index.ts:15/98/137/154/170` | 保持 |
| 23 | `@deepseek-ai/dsh-app-boot` 六个函数 + `pluginPackages` + `getDshRuntimeVersion` | `src/adapter/dsh/host.ts:124-130`；`src/adapter/dsh/types.ts:65-66`；`src/adapter/dsh/runtime-version.ts:16-31`；`src/presets/ops-ptc/register.ts:27` | `app-boot/src/profile.ts:753/780`、`src/index.ts:23/40/64/72/78`、`profile-resolution/service.ts:20/60/80`、`plugin-compatibility.ts:44` | 保持 |
| 24 | `dsh.client.inject` 清单 + `@deepseek-ai/dsh-client-ui-primitives/client` 的 `Switch` | `package.json:149-163`；`src/adapter/dsh/browser.ts:16`；`src/client/locales.ts:231-233` | `util/package-manifest/src/types.ts:87-93`；`client/modules/src`、`client/web/src` 全同；`ui-primitives/src/client/index.ts:33` | 保持 |
| 25 | 插件管理页 slot `plugins.row.config` / `plugins.detail.section` | `src/client/index.tsx:132-148` | `client/ui-plugin-manager/src/client/index.ts:153`、`:156`；`src/**` 25 文件全同 | 保持 |
| 26 | `ToolDefinition`/`ToolGuard`/`ToolRunContext`/`ToolExecution*` 类型 | `src/adapter/dsh/types.ts:20-22` | `tools/src/contracts.ts`、`registry.ts`（SHA 相同） | 保持 |
| 27 | 0.2 方言读法 `definitions/executable/resolve/view/toolSet` | `tools-compat.ts:47-49`、`:61`、`:254`、`:265`、`:309` | 0.3 服务上不存在；`isAlpha3Tools()` 为真时不进入这些分支（`tools-compat.ts:197-200`、`:253`、`:305`） | 不适用（0.3 路径不经过） |

### 6.2 影响分级清单

| 级别 | 项 | 具体动作（后续任务执行，本任务只记录） | 证据 |
| --- | --- | --- | --- |
| **P0 阻塞** | 声明面 `engines.dsh` + `peerDependencies['@deepseek-ai/dsh']` 不接 `0.3.0-rc.1` | 按计划 D-01 把 `0.3.0-rc.1` 加入范围（若保留 alpha.1 则并列），并同步 `package-lock.json` 根两处字符串（TASK-0113 已示范手工同步） | `package.json:221`、`:284`；宿主判定 `plugin-compatibility.ts:51-61`、`profile.ts:801`、`compatibility-preflight.ts:105`；OPS 侧 `host-floor.ts:33-40` |
| **P0 阻塞** | Cordis 依赖/peer 不覆盖稳定版 `4.2.0` | devDependencies `@deepseek-ai/cordis` 等 4 个 cordis 包与 cosmokit/schemastery 换成 rc.1 配套稳定版；peer cordis 范围加入 `~4.2.0`（或按维护者裁定） | `package.json:220`、`:232-236`；rc.1 版本 `vendor/*/package.json:4` |
| **P0 阻塞** | 版本矩阵测试固定了 alpha.1 与 Cordis 预发行 | `test/host-metadata.test.mjs:21-42`（第 24-25 行断言 cordis 字符串、第 41-42 行接受/拒绝矩阵）与 `test/integration-host-floor.test.mjs:43-46`（`0.3.0-rc.1` 目前被列为 unsupported）都要移入新声明 | 两个测试文件行号 |
| **P1 必改** | 依赖基线整体切换 | 32 个 `dsh-*` → `0.3.0-rc.1`，Cordis 生态 → 稳定版；按计划 §3.3 用 `npm ci --ignore-scripts`，出现 `ERESOLVE` 如实记录、不得用 `--force` | §4.1、§4.2 |
| **P1 必改** | 事实底座过时 | `docs/宿主集成.md`/`docs/host-integration.md`、`docs/EXECUTOR-COMPAT.md`、TASK-0104 系列里的 `0.3.0-alpha.1` 断言要标注历史或刷新（属计划第二步，不在本任务） | §3 各表 |
| **P2 观察** | Windows Job 允许 breakaway 子进程 | 在隔离 `0.3.0-rc.1` 依赖树上补一次 worker/Bash/PTC 退出清理实测；本任务未执行，不得写成已通过 | `subprocess/win32-process/src/abi.ts:37-38`、`process.ts:345` |
| **P2 观察** | 客户端面新增 slot / 子代理行操作 / HoverCard / rewind 移除 | OPS 0 调用点，预期无需改；浏览器实机仍未执行（沿用 TASK-0117/TASK-0124 的未执行记录） | §3.7、§3.9、§5.2；`src/` 检索 |
| **P2 观察** | Cordis 稳定版发布构件与 vendor 源码一致性 | 源码逐字节相同（§8.2），但 npm 发布 tarball 未验证（§7） | `vendor/*/package.json:4` |
| **P3 无需改** | 全部核心 API 读法（§6.1 第 1–27 项中的「保持」项） | 无 | §3、§6.1 |
| **P3 无需改** | alpha.1 阶段已有红套件/清单外红 | rc.1 的「消失/保留/新增」三张差集属计划第四步；本扫描不重跑套件，也不把 alpha.1 遗留红算进 rc.1 新增 | [TASK-0124 最终验收](TASK-0124-最终全量验收报告.md) §4.3 |

### 6.3 与 TASK-0124 交接要点的对应

- TASK-0124「rc.1 首轮若仍红不能算 rc.1 新增」、G-02 `ToolExecutorUnavailableError`、alpha.3 方言取舍：本扫描未重跑套件，不改变这些结论；rc.1 的 `dsh-tools` 源码与 alpha.1 逐字节相同，因此 alpha.1 已确认的读面迁移（B1.1）在 rc.1 上**不存在因源码变化导致的回退**。
- TASK-0124 建议「在 alpha.1 DoD 满足后再启动 rc.1 差异扫描」：本任务是维护者并行启动的只读扫描（D-09 的 B 选项），未改任何依赖/声明，符合「只能做只读扫描」的边界。

## 7. 未覆盖与待实测（不写成结论）

| 项 | 原因 | 解除条件 |
| --- | --- | --- |
| npm 发布面：`@deepseek-ai/*@0.3.0-rc.1` tarball 内容、`workspace:~` 在发布包中的展开形式（如 Cordis peer 是否写成 `~4.2.0`） | 纯静态扫描 + 未联网安装；源码 zip 只能证明 workspace 版本，不能证明发布元数据 | 依赖基线切换任务里 `npm ci` 后 `npm ls` 与 tarball 核对 |
| 真实 rc.1 宿主加载 OPS | 需要隔离安装与运行，超出「纯静态」边界 | rc.1 适配波次 W-R1/R2 的真实宿主冒烟 |
| Windows Job breakaway 对 OPS 退出清理的实际影响 | 需运行 worker/Bash/PTC 并用进程观察 | 隔离 0.3.0-rc.1 树上的一次定向实测 |
| 浏览器实机（插件页、设置页、活动图标、槽位加载） | 无浏览器自动化、无 0.3.0-rc.1 Web profile | 沿用 TASK-0117 N-01 的清单，在 rc.1 环境补做 |
| Cordis 4.2.0 与 4.2.0-alpha.4 的**发布构件**差异 | vendor 源码相同，但构建产物未比对 | 依赖切换后 `npm ls` + 宿主组合冒烟 |
| alpha.1 阶段 55 个红套件在 rc.1 的「消失/保留/新增」差集 | 本任务不运行测试 | 计划第四步全量归因任务 |
| 13 个符号链接条目（`CLAUDE.md`、`AGENTS.md`、`cordis.yml` 等）未落地比较 | Windows 无法创建符号链接，两树同批缺失、比较对称 | 不影响 API/依赖面；如需逐字节比较可在 Linux/WSL 解包复核 |

## 8. 证据附录

### 8.1 只读复核命令（本次实际使用，均非 CI/构建/测试）

```powershell
# 1. 复制到任务专属目录并解包（附件与历史源码目录只读）
$zip = 'D:\dsh-workstation\data\attachments\v1\files\56\5664cc3e43dc54cd240c619085bbaeaf89b13208d131359df49231a2c67ce542\deepseek-harness-dsh-v0.3.0-rc.1.zip'
$dst = 'D:\dsh-workstation\data\workstation\temp\TASK-0125'
Copy-Item $zip "$dst\deepseek-harness-dsh-v0.3.0-rc.1.zip"
Get-FileHash "$dst\deepseek-harness-dsh-v0.3.0-rc.1.zip" -Algorithm SHA256
tar -xf "$dst\deepseek-harness-dsh-v0.3.0-rc.1.zip" -C "$dst\src-rc1"
tar -xf "$dst\deepseek-harness-dsh-v0.3.0-alpha.1.zip" -C "$dst\src-alpha1"

# 2. 两树文件级差异（只读比较，不进入任何 git 仓库）
git diff --no-index --name-status -- "$dst\src-alpha1\deepseek-harness-dsh-v0.3.0-alpha.1" "$dst\src-rc1\deepseek-harness-dsh-v0.3.0-rc.1" > "$dst\diff-name-status.txt"
git diff --no-index --numstat -- <alpha1-file> <rc1-file>

# 3. 字节一致性
Get-FileHash <file> -Algorithm SHA256

# 4. 行号定位
Select-String -Path <file> -Pattern '<member>'
```

### 8.2 关键文件的 SHA-256 一致清单（rc.1 与 alpha.1 相同）

| 目录 | 文件数 | 相同 | 差异 |
| --- | --- | --- | --- |
| `packages/core/tools/src` | 14 | 14 | 0 |
| `packages/core/tool-registry-native/src` | 1 | 1 | 0 |
| `packages/core/tool-registry-ptc/src` | 10 | 10 | 0 |
| `packages/core/system-prompt/src` | 3 | 3 | 0 |
| `packages/core/session-data/src` | 6 | 6 | 0 |
| `packages/core/scope/src` | 2 | 2 | 0 |
| `packages/core/agent-loop/src` | 6 | 6 | 0 |
| `packages/core/agent/src` | 8 | 8 | 0 |
| `packages/core/session/src` | 11 | 11 | 0 |
| `packages/session/session-projection/src` | 2 | 2 | 0 |
| `packages/client/ui-slots/src` | 4 | 4 | 0 |
| `packages/client/ui-plugin-manager/src` | 25 | 25 | 0 |
| `packages/client/ui-primitives/src` | 168 | 167 | 1（`HoverCard.tsx`） |
| `packages/boot/app-boot/src` | 23 | 23 | 0 |
| `packages/util/package-manifest/src` | 3 | 3 | 0 |
| `packages/util/official-bundles/src` | 4 | 3 | 1（`plugin-manager.ts`） |
| `packages/client/modules/src` | 16 | 16 | 0 |
| `packages/client/web/src` | 14 | 14 | 0 |
| `packages/client/ui-react/src` | 7 | 7 | 0 |
| `packages/subprocess/subprocess/src` | 4 | 4 | 0 |
| `packages/sandbox/sandbox/src` | 6 | 6 | 0 |
| `packages/sandbox/sandbox-policy/src` | 2 | 2 | 0 |
| `packages/fs/fs/src` | 3 | 3 | 0 |
| `packages/settings/settings/src` | 4 | 4 | 0 |
| `packages/llm/llm/src` | 13 | 13 | 0 |
| `packages/typert/protocol/src` | 8 | 8 | 0 |
| `packages/typert/registry/src` | 4 | 4 | 0 |
| `packages/boot/config-editor/src` | 1 | 1 | 0 |
| `packages/util/atomic-write/src` | 1 | 1 | 0 |
| `vendor/cordis`（全包，除 `package.json` 版本行） | — | 源码全同 | 0 |
| `vendor/cosmokit`、`vendor/schemastery`、`vendor/{group,include,loader,hmr,element,fetch-file,http,logger-console,timer}` | — | 仅 `package.json` 版本行变化 | 0（源码） |

### 8.3 关键结论的复核入口

| 结论 | 复核入口 |
| --- | --- |
| 693 条变更、654/8/31 分布 | `diff-name-status.txt`（临时目录，可重跑 8.1 第 2 步） |
| 468/469 个 `package.json` 只改版本 | 对每个文件 `git diff --no-index -U0`，非 `"version":` 行只有 `cua-animations/package.json` |
| 76 条指南零改动 | 对 `v0.2.3-alpha.{2,3,4}` 的 228 个文件逐个 `Get-FileHash` 对比 |
| 唯一删包 | 三处 `package.json` 名字集合差为 `@deepseek-ai/dsh-client-ui-rewind` |
| 核心 API 字节相同 | 8.2 表 |
| 声明面阻塞 | `package.json:220-221`、`:232-236`、`:282-284`；`plugin-compatibility.ts:51-61`、`profile.ts:801`、`host-floor.ts:33-40` |

## 9. 交付与边界声明

- 本任务仓库内唯一改动：本文件（`docs/TASK-0125-rc.1差异扫描.md`）。
- 未修改：`src/`、`test/`、`package.json`、`package-lock.json`、任务书、附件原件、历史源码目录。
- 未执行：任何 CI、构建、测试、`npm ci`/`npm install`、`git push`/合并。
- 解包产物只在 `D:\dsh-workstation\data\workstation\temp\TASK-0125\`（仓库之外，不受本仓库 git 管理）。
