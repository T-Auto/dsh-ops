# 宿主 API 对照表：`依赖面地图.md` 第 2 节 × DSH v0.3.0-alpha.1

> 任务：TASK-0011。核对对象是 `依赖面地图.md` 第 2 节列出的宿主 API 使用面——24 个 `ctx.get` 服务名（A-01…A-24）、16 个 `ctx` 结构成员（A-25…A-40，任务口径 16 个成员）、17 条事件使用面（A-41…A-57）——逐个在 DSH **v0.3.0-alpha.1** 源码中定位定义点/注册点/触发点，给出「存在 / 改名 / 消失 / 签名变化」结论。只做核对，不含适配方案，未改动 dsh-ops 任何文件（本表除外）。

## 0. 输入与核对方法

| 项 | 值 |
| --- | --- |
| dsh-ops 侧 | 本仓库 `依赖面地图.md` 第 2 节（A-01…A-57）与 `package.json`（version `0.5.7`） |
| DSH v0.3.0-alpha.1 源码 | `D:\DSH-Files-v2\02-DSH开发\历代dsh源码\deepseek-harness-dsh-v0.3.0-alpha.1.zip`（只读打开） |
| 解压落点 | `$env:TEMP\dsh-v030-api`，基点 `$root = "$env:TEMP\dsh-v030-api\deepseek-harness-dsh-v0.3.0-alpha.1"`（26051 个文件，系统临时目录，未落在任何仓库内） |
| vendor Cordis 版本 | `vendor/cordis/package.json` → `"version": "4.2.0-alpha.4"` |
| 辅助基线 | `包级对照表.md`（已知包改名 `dsh-tool-executor-ptc`→`dsh-tool-registry-ptc`、`dsh-tool-executor-native`→`dsh-tool-registry-native`） |

**路径约定**：下文所有 `packages/...`、`vendor/...` 路径均**相对 `$root`**（解压根），行号为该文件在 v0.3.0-alpha.1 源码中的行号。

核对口径：

1. 服务名：先取全树 `declare module '@deepseek-ai/cordis' { interface Context { … } }` 增强块（251 个文件声明增强，导出为聚合文本后逐个匹配键名），得到**类型层声明点**；再取服务类的 `super(ctx, '<name>')` 得到**运行期注册点**（v0.3.0 的统一注册机制，见 §0.1）。两者都定位到的才算「存在」。
2. 事件名：同样取 `interface Events` 增强块（74 个文件），再以 `ctx.emit('<name>'` / `ctx.on('<name>'` 交叉验证触发方向。
3. `ctx` 成员：直接读 `vendor/cordis/src/{context,fiber,reflect,registry,events,logger,service}.ts` 的实现与类声明。
4. 方法面（签名）：读对应服务类的公开成员列表与相关 `interface`（用于判定「签名变化」）。
5. dsh-ops 的 `src/` 实现细节不在本次只读范围，A-xx 位置一律引用 `依赖面地图.md` 已给的行号。

### 0.1 v0.3.0 的服务注册机制（本表多处引用）

v0.3.0 已统一为「服务类继承 `Service`，构造函数 `super(ctx, '<服务名>')`，由基类调用 `ctx.reflect.provide(name, this, this[Service.check])` 完成注册」：

- 基类：`vendor/cordis/src/service.ts:45-62`
  ```
   * Calls `ctx.reflect.provide(name, this, this[Service.check])`, so the
   * service is unregistered automatically when the owning fiber unloads.
  ```
  `vendor/cordis/src/service.ts:60` → `self.ctx.reflect.provide(name, self, this[symbols.check])`
- 类型层声明：`declare module '@deepseek-ai/cordis' { interface Context { <name>: <Type> } }`（`vendor/cordis/src/context.ts:16` 是 `Context` 接口本体，`skills` 由各包增强）。

因此「服务名变化」有两种可能形态：`super(ctx, '…')` 的字符串变了（运行期改名），或增强块键名变了（类型层改名）。本表两种都查。

**总体结论（先给数字）**：

- 24 个服务名中 **23 个在 v0.3.0 存在**（其中 3 个 `remote.*` 是运行时命名空间子键，机制仍在；1 个 `tuiPanels` 消失）。
- 17 条事件使用面 **17 条全部仍在**：16 个事件名在 v0.3.0 都有定义点；唯一的 `dsh-ops/modes` 是自有事件，其依赖的 `Events` 接口合并机制仍被 74 个包使用。
- 16 个 `ctx` 成员中 **15 个存在**，**`ctx.root` 属性已移除**（只保留 `Symbol.for('cordis.root')` 符号键，dsh-ops 的兼容读法正好命中）。
- 另发现 3 处**方法级消失**（`ctx.get('tuiPanels')`、`sandbox.prepareResultStorage`、`tools.schemas/definitions/executable/resolve`）与 2 处**签名变化**，见 §4 风险项。

---

## 1. 服务名对照表（24 行，A-01…A-24）

| 编号 | 服务名 | dsh-ops 侧用途（引用 `依赖面地图.md`） | v0.3.0 类型层声明点 | v0.3.0 运行期注册点 | v0.3.0 方法/签面对照 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| A-01 | `tools` | 工具注册表：`register`/`get`/`schemas`/`definitions`/`executable`/`resolve`/`guard`/`restrict` | `packages/core/tools/src/index.ts:36`（`tools: ToolsService`） | `packages/core/tools/src/index.ts:144`（`super(ctx, 'tools')`） | 公开成员：`register`(:168)、`include`(:224)、`restrict`(:273)、`get`(:373)、`getAll`(:387)、`setRoot`(:435)、`setHosts`(:512)、`execute`(:556)、`guard`(:583)、`checkGuards`(:592)；**`schemas`/`definitions`/`executable`/`resolve` 无对应成员** | 存在（**方法面缩减**，见 R-03） |
| A-02 | `systemPrompt` | 系统提示区段注册与装配视图：`section(...)`、`assembly.tools` | `packages/core/system-prompt/src/index.ts:23` | `packages/core/system-prompt/src/index.ts:516`（`super(ctx, 'systemPrompt')`） | `section`(:550)、`context`(:595)、`tools`(:627)、`variable`(:643)、`refreshContext`(:664)、`assemble`(:696)；`PromptSection = { name, order, text, … }`(:66-81) 与旧用法一致；**无 `assembly` 属性**（装配结果类型为 `PromptPresentation`:168 / `PromptAssembly`:181，改由 `assemble()`/`system-prompt/assemble` 事件取得） | 存在（**装配视图入口变化**，见 R-04） |
| A-03 | `sandboxPolicy` | 权威沙箱策略：`resolve({ session })` → `mode`/`workspaceRoot`/`additionalWritableRoots` | `packages/sandbox/sandbox-policy/src/index.ts:86` | `packages/sandbox/sandbox-policy/src/index.ts:161` | `resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy`(:224) | 存在，签名兼容 |
| A-04 | `subprocess` | 子进程运行时：`spawn({ argv, cwd, env, stdio, graceMs, signal })` | `packages/subprocess/subprocess/src/index.ts:91` | `packages/subprocess/subprocess/src/index.ts:126` | `spawn(spec: SubprocessSpawnSpec): SubprocessHandle`(:160)；`SubprocessSpawnSpec = { argv, cwd, stdio, graceMs, signal?, env? }`（`packages/subprocess/subprocess/src/types.ts:77-107`）——与 dsh-ops 调用字段一一对应 | 存在，签名兼容 |
| A-05 | `sandbox` | 进程约束提供者：`confine(argv, policy, signal)`、`prepareResultStorage(...)` | `packages/sandbox/sandbox/src/index.ts:213` | `packages/sandbox/sandbox/src/index.ts:226` | `confine(argv, policy, signal?)`(:241) **在**；**`prepareResultStorage` 全树零命中**（`rg -i resultstorage` 无结果）；最近的继任面是 `spillStore` 服务（`packages/spill/spill/src/index.ts:45` `abstract class SpillStore extends Service`） | 存在（**`prepareResultStorage` 消失**，见 R-02） |
| A-06 | `agents` | 活动代理清单：`list()` | `packages/core/agent/src/index.ts:33` | `packages/core/agent/src/index.ts:304` | `get(id)`(:648)、`list()`(:656) | 存在 |
| A-07 | `jobs` | 宿主作业注册表：`start`/`wait`/`read`/`kill`/`remove` | `packages/jobs/jobs/src/index.ts:47` | `packages/jobs/jobs/src/index.ts:97` | `start`(:114)、`list`(:121)、`read`(:140)、`kill`(:164)、`wait(id, timeoutMs, caller?, signal?)`(:177)、`remove`(:187) | 存在（**`wait` 现需 `timeoutMs`**，见 R-05） |
| A-08 | `approval` | 逐调用升权审批：`request({ agent, callId, toolName, reason, signal })` | `packages/interaction/user-approval/src/index.ts:27` | `packages/interaction/user-approval/src/index.ts:178` | `request(req: ApprovalRequest)`(:243)；`ApprovalRequest`(:129-150) 必填 `agent`/`toolName`，可选 `callId`/`reason`/`signal` | 存在，签名兼容 |
| A-09 | `shellEnv` | 宿主 shell 环境变量：`collect(exec)` | `packages/shell/shell-env/src/index.ts:26` | `packages/shell/shell-env/src/index.ts:112` | `collect(execution)`(:164)、`resolve(execution)`(:65) | 存在 |
| A-10 | `fs` | 宿主文件系统观察服务：`resolve`/`stat` | `packages/fs/fs/src/index.ts:58` | `packages/fs/fs/src/index.ts:117` | `resolve(path, opts?)`(:160)、`stat(target, signal?)`(:209)、`readBytes`(:256)、`processPathFromHostPath`(:180) | 存在 |
| A-11 | `workingDirectory` | 权威会话工作目录：`ensure(agent, signal)`、`get(session)` | `packages/session/working-directory/src/index.ts:38` | `packages/session/working-directory/src/index.ts:118` | `get(session)`(:163)、`ensure(agent, signal?)`(:187) | 存在 |
| A-12 | `ptcRuntime` | PTC 运行时存在性与 `executionInstructions` 文本 | `packages/ptc-runtime/ptc-runtime/src/index.ts:46` | `packages/ptc-runtime/ptc-runtime/src/index.ts:165` | `get executionInstructions()`(:156)、`programFormat`(:115)、`retainsState`(:118)、`sandboxMode`(:159)、`timeout`(:162) | 存在 |
| A-13 | `typert` | 远端过程注册：`register({ package, face, schemas, model, invocations })` | `packages/typert/protocol/src/types.ts:949` | `packages/typert/registry/src/service.ts:518`（`super(ctx, 'typert')`） | `register(contribution: TypertContribution): TypertDisposer`(:568)、`list(filter?)`(:628)；`TypertContribution = { package, face, schemas, model, invocations }`（`packages/typert/registry/src/types.ts:82-89`） | 存在，签名兼容 |
| A-14 | `agentPresets` | 预设注册表：`register(definition)`、`composedPreset(ctx)`、`config.default`、`defaultId` | `packages/preset/agent-preset-registry/src/index.ts:28` | `packages/preset/agent-preset-registry/src/index.ts:68` | `register(definition)`(:123)、`composedPreset(ctx)`(:360)、`get defaultId()`(:97，`config.selectedDefault ?? config.default`) | 存在（`defaultId` 现优先读 `selectedDefault`，`config.default` 仍是兜底） |
| A-15 | `sessionProjections` | 会话投影：`stateOf(session, 'agentPreset')` | `packages/session/session-projection/src/index.ts:33` | `packages/session/session-projection/src/index.ts:331` | `register(...)`(:358-374)、`stateOf(session, key)`(:494)；`'agentPreset'` 投影仍注册（`packages/preset/agent-preset-registry/src/session.ts:44` `key: 'agentPreset'`） | 存在 |
| A-16 | `settings` | 宿主设置服务：`update(namespace, patch)` | `packages/settings/settings/src/index.ts:41` | `packages/settings/settings/src/index.ts:231`（`super(ownerContext, 'settings')`） | `describe(options?)`(:304)、`update(ns, patch, expectedRevision?)`(:350)、`replace`(:360)、`mutate`(:370) | 存在，签名兼容（新增可选 `expectedRevision`） |
| A-17 | `pluginPackages` | 宿主包解析清单：`resolution.entries[]` | `packages/boot/app-boot/src/profile-resolution/service.ts:20` | `packages/boot/app-boot/src/profile-resolution/service.ts:67` | `get resolution(): RuntimeResolution \| undefined`(:80) | 存在 |
| A-18 | `tuiPanels` | TUI 面板 API v1：`register`/`list`/`badge` | **无** | **无** | 全树（含 `*.ts`/`*.tsx`/文档）`rg -i tuiPanels` **零命中**；`packages/` 下无 `tui`/`panel` 命名的 TUI 面板服务包（`packages/client/ui-session-panel` 是浏览器面板，非 TUI） | **消失**（见 R-01） |
| A-19 | `locale` | 客户端语言包：`register('dshOps', { en, zh })` | `packages/client/locale/src/client/index.ts:86` | `packages/client/locale/src/client/index.ts:588`（`ctx.provide('locale', locale)`，**注意：该服务走 `ctx.provide` 而非 `super()`**） | `register(ns, locale, dict)`(:403)、`register(ns, localeOrDicts)`(:404)、`bind(ns)`(:459)、`getSnapshot()`(:228)；`('dshOps', { en, zh })` 命中第 404 行重载 | 存在，签名兼容 |
| A-20 | `slots` | 客户端 UI 插槽：`inject(name, gen)`、`register(descriptor, component)` | `packages/client/ui-renderer/src/client/index.ts:54` | `packages/client/ui-renderer/src/client/registry.ts:179`（`super(ctx, 'slots')`） | `inject(key, callback)`(:228)、`entries(key)`(:422)、`subscribe(key, fn)`(:481)、`register(options, component)`(:762) | 存在 |
| A-21 | `remote` | 客户端远端网关：`$mount(namespace)` | `packages/api/remotes/src/client/index.ts:194`；`packages/api/gateway/src/client/index.ts:131` | `packages/api/gateway/src/client/index.ts:156`（`super(ctx, 'remote')`） | `$mount(contribution): Promise<TypertDisposer>`（`packages/typert/protocol/src/types.ts:626`） | 存在 |
| A-22 | `remote.opsSettings` | 本包远端命名空间（首选键） | 机制层：`remote.${namespace}` 由 `remoteServiceKey()` 统一构造（`packages/api/gateway/src/client/index.ts:767-769`：`return \`remote.${namespace}\``），`$mount` 时作为独立服务 provide（注释见 `packages/client/hmr/src/client/index.ts:61`：`$mount registered the namespace as its own service`） | 同上（动态 provide，无静态 `super()` 行） | 命名空间取自 `InvocationDescriptor.namespace`（`packages/typert/protocol/src/types.ts:395`，`Wire namespace, defaulting to the service key`） | 机制存在（子键由 dsh-ops 自己的 typert 贡献决定） |
| A-23 | `remote.dsh-ops` | 同一命名空间的包名别名（回退键） | 同上 | 同上 | 命名空间是任意字符串，连字符命名空间在 v0.3.0 测试里已有先例（`packages/api/gateway/tests/gateway.host.spec.ts:328` `namespace: 'colliding-wire'`） | 机制存在 |
| A-24 | `remote.pluginManager` | 插件管理器远端 | 无独立声明（同 A-22 机制） | 使用侧证据：`packages/client/ui-plugin-manager/src/client/index.ts:89` 的 `inject` 列表含 `'remote.pluginManager'`，`plugin-reference.ts:110`、`manager-store.ts:855,871` 用 `ctx.remote.pluginManager.*` | `packages/boot/plugin-manager/src/index.ts:381`（`super(ctx, 'pluginManager')`）+ `:323`（`pluginManager: PluginManager`） | 存在 |

---

## 2. 事件对照表（17 行，A-41…A-57）

> 编号与 `依赖面地图.md` 2.3 节完全对齐：16 个事件名，其中 `tools/change` 在清单里出现两次（监听 A-44 / 触发 A-55），因此是 17 行。

| 编号 | 事件名 | 方向 | v0.3.0 定义点（`interface Events` 增强） | 触发点/模式 | 签名（v0.3.0 原文） | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| A-41 | `tools/pre-execute` | 监听 | `packages/core/tools/src/events.ts:18` | `@mode waterfall` | `(this: Scoped<ToolsService>, exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>` | 存在 |
| A-42 | `tools/post-execute` | 监听 | `packages/core/tools/src/events.ts:41` | waterfall | `(this, exec: ToolExecution, result: Readonly<ToolExecutionResult>, next): Promise<PostToolDecision>` | 存在 |
| A-43 | `tools/execute` | 监听 | `packages/core/tools/src/events.ts:29` | waterfall | `(this, exec: ToolDispatchExecution, next): Promise<ToolExecutionResult>` | 存在 |
| A-44 | `tools/change` | 监听 | `packages/core/tools/src/events.ts:64` | `@mode emit`（`)`: void`） | `'tools/change'(): void` | 存在 |
| A-45 | `tools/result` | 监听 | `packages/core/tools/src/events.ts:49` | emit | `(this, exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): undefined` | 存在 |
| A-46 | `session/event` | 监听 | `packages/core/session/src/index.ts:75` | emit（fire-and-forget append feed） | `(this: Scoped<Session>, session: Session, event: SessionEvent): void` | 存在 |
| A-47 | `session/disposed` | 监听 | `packages/core/session/src/index.ts:61` | emit | `(this: Scoped<Session>, session: Session): void` | 存在 |
| A-48 | `agent/created` | 监听 | `packages/core/agent/src/runtime-types.ts:291` | `@mode serial` | `(this: Scoped<Agent>, payload: { agent; source: SessionStartSource; signal? }): undefined \| Promise<undefined>` | 存在 |
| A-49 | `agent/disposed` | 监听 | `packages/core/agent/src/runtime-types.ts:300` | emit | `(this: Scoped<Agent>, payload: { agent }): void` | 存在 |
| A-50 | `agent/pre-step` | 监听 | `packages/core/agent/src/runtime-types.ts:351` | waterfall | `(this, payload: { agent; messages; turn; step; signal; modelSelection }, next): Promise<PreStepDecision>` | 存在 |
| A-51 | `system-prompt/assemble` | 监听 | `packages/core/system-prompt/src/index.ts:42` | waterfall | `(this: Scoped<SystemPrompt>, assembly: PromptPresentation, context: AssembleContext, next): Promise<PromptPresentation>` | 存在，**参数表含第三个 `context: AssembleContext`**（见 R-04） |
| A-52 | `system-prompt/change` | 监听 | `packages/core/system-prompt/src/index.ts:48` | emit | `'system-prompt/change'(): void` | 存在 |
| A-53 | `llm/stream` | 监听 | `packages/llm/llm/src/index.ts:78` | waterfall | `(this: LlmRuntime, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>` | 存在 |
| A-54 | `internal/dispatch` | 监听 | 定义：`vendor/cordis/src/events.ts:427`（`'internal/dispatch'(mode: DispatchMode, name: string \| symbol, args: any[], thisArg: any): void`） | 触发：`vendor/cordis/src/events.ts:188`（`this.emit('internal/dispatch', type, name, args, thisArg)`，仅当存在该事件监听器且事件名不以 `internal/` 开头） | `(mode, name, args, thisArg)` | 存在（Cordis 内置，非 DSH 包） |
| A-55 | `tools/change` | 触发 | 同 A-44（`packages/core/tools/src/events.ts:64`） | 生产点：`packages/core/tools/src/index.ts:121`（`this.ctx.emit('tools/change')`，从服务自身 context 发出） | 无参数 | 存在 |
| A-56 | `fs/observed` | 触发 | `packages/fs/fs/src/index.ts:104`（`'fs/observed'(target: FsTarget, observation: FsObservation, actor: object \| undefined): void`） | emit（同步记录器）：v0.3.0 内已有生产点 `packages/fs/tool-str-replace-editor/src/index.ts:110,237,277,331,373`，消费点 `packages/api/workspace-files/src/changes.ts:23` | `(target, observation, actor)` | 存在 |
| A-57 | `dsh-ops/modes`（自有事件） | 触发+监听 | 扩展机制仍在：`declare module '@deepseek-ai/cordis' { interface Events { … } }` 被 **74 个**包用于声明事件（如 `packages/core/tools/src/events.ts:6-7`、`packages/core/agent/src/runtime-types.ts:276`） | 自有事件由 dsh-ops 自己 `emit`/`on`；宿主侧无需注册 | 无（事件名任取，非保留前缀即可；`internal/` 前缀属 Cordis 保留） | 机制存在（**`Events` 接口合并仍可做**） |

---

## 3. `ctx` 结构成员对照表（16 行）

> 清单取任务书的 16 个成员（对应 `依赖面地图.md` A-25…A-39 + `ctx.get`）。Cordis 版本为 `4.2.0-alpha.4`。

| 编号 | 成员 | dsh-ops 侧用途（A-xx） | v0.3.0 定义位置 | 状态 |
| --- | --- | --- | --- | --- |
| M-01 | `ctx.get(name)` | A-01…A-24 获取一切宿主服务的主通道；A-40 的非字面量 `service()` 包装 | `vendor/cordis/src/reflect.ts:280`（`get(name, strict = true)`），经 `reflect.ts:266` 的 `this.mixin('reflect', ['get', …])` 混入 `ctx` | 存在。语义不变：**绕开 inject 要求**（doc 原文 `Read a service from the store without the inject requirement`），未提供时返回 `undefined` |
| M-02 | `ctx.inject([...], cb)` | A-25：等一组服务就绪后在子作用域安装 | `vendor/cordis/src/registry.ts:300`（`inject(inject: Inject, callback: Plugin.Function<void>)`），经 `reflect.ts:268` 的 `this.mixin('registry', ['inject', 'plugin'])` 混入 | 存在。返回 `Fiber & PromiseLike<Fiber>`，`{ name: config }` 形式仍是合法 `Inject` |
| M-03 | `ctx.effect(fn, label)` | A-26：把清理函数绑定到 fiber 生命周期；标签以 `dsh-ops:` 前缀出现在宿主诊断 | `vendor/cordis/src/fiber.ts:443-446`（`effect(execute, label = 'anonymous')`），经 `reflect.ts:267` 的 `this.mixin('fiber', ['runtime', 'effect'])` 混入 | 存在。`label?: string` 与 dsh-ops 的 `publish(text, label)` 形态一致 |
| M-04 | `ctx.on(event, fn[, opts])` | A-27：订阅宿主事件；`{ global: true }` 跨作用域 | `vendor/cordis/src/events.ts:351`（`on(name, listener, options?: boolean \| EventOptions)`），经 `reflect.ts:269` 混入 | 存在。`EventOptions = { prepend?, global? }`（`events.ts:122-127`，`global?: boolean` 原文 `Receive the event regardless of context filter checks.`） |
| M-05 | `ctx.emit(event)` | A-28：触发事件 | `vendor/cordis/src/events.ts:242`，经 `reflect.ts:269` 混入 | 存在。同一 mixin 还提供 `once`/`parallel`/`serial`/`bail`/`waterfall` |
| M-06 | `ctx.plugin(module[, config])` | A-29：把每个功能作为子插件挂到当前 fiber | `vendor/cordis/src/registry.ts:316`（`plugin(plugin, config?, getOuterStack)`），经 `reflect.ts:268` 混入 | 存在。接受函数/类/`{ apply }` 三种形状，返回 `Fiber & PromiseLike<Fiber>` |
| M-07 | `ctx.provide(name, service)` | A-30：向宿主 context 暴露 `opsSettings` 服务 | `vendor/cordis/src/reflect.ts:324`（`provide(name, value?, check?)`），经 `reflect.ts:266` 的 `this.mixin('reflect', ['get','set','provide','accessor','mixin'])` 混入 | 存在。仍在必有：实现内部走 `ctx.fiber.effect(...)` 并返回 disposer；v0.3.0 自身代码仍用 `ctx.provide('locale', locale)`（`packages/client/locale/src/client/index.ts:588`）。等价的显式写法是 `ctx.reflect.provide`（`vendor/cordis/src/service.ts:60`） |
| M-08 | `ctx.fiber` | A-31：`uid`、`state`、`assertActive()`、`entry` | 声明：`vendor/cordis/src/fiber.ts:9-14`（`declare module './context.ts' { export interface Context extends Pick<Fiber,'effect'> { fiber: Fiber } }`）；赋值：`vendor/cordis/src/context.ts:79` | 存在。`uid: number \| null`(:216)、`state = FiberState.PENDING`(:222)、`assertActive()`(:379)、`FiberState` 枚举(:177-184) 全在；`entry` 由 loader 挂载（`vendor/loader/src/index.ts:150-154`，`Symbol.for('cordis.entry')` 见 `vendor/loader/src/config/entry.ts:44`） |
| M-09 | `ctx.logger` | A-32：`info`/`warn`/`error`（多处 `?.warn?.(...)`） | `vendor/cordis/src/context.ts:28`（`logger: LoggerService`），实现 `vendor/cordis/src/logger.ts:191`，可调用形状 `logger.ts:181-183`（`(name?: string): Logger` 且含 `Record<LoggerType, LoggerMethod>`） | 存在。`info`/`warn`/`error`/`debug` 四方法由 `logger.ts:256-261` 静态注入到原型，`ctx.logger.warn(...)` 仍可直接用 |
| M-10 | `ctx.tools`（属性直取） | A-33：直接以属性形态用 `register`/`restrict`/`guard` | 声明：`packages/core/tools/src/index.ts:36`；解析：`vendor/cordis/src/reflect.ts:188-217`（代理 `get` 拦截） | **存在但受 inject 约束**：未经 `inject` 声明的 fiber 上直取服务属性会抛 `cannot get property "<name>" without inject`（`reflect.ts:196`）；只有 fiber-less def site 退回 unchecked 读取（`reflect.ts:204-206`：`a fiber-less def site cannot declare inject at all, so it keeps the unchecked root access`）。详见 §3.1 |
| M-11 | `ctx.slots`（属性直取） | A-34：客户端插槽 `inject`/`register` | 声明 `packages/client/ui-renderer/src/client/index.ts:54`；注册 `packages/client/ui-renderer/src/client/registry.ts:179` | 存在（同样受 M-10 的 inject 规则约束；dsh-ops 在 `src/client/index.tsx:21` 已声明 `inject`） |
| M-12 | `ctx.subprocess`（属性直取） | A-35：`ctx.subprocess.spawn` 跑 CLI | 声明 `packages/subprocess/subprocess/src/index.ts:91`；注册 `:126` | 存在（受 inject 规则约束） |
| M-13 | `ctx.typert`（属性直取） | A-36：`ctx.typert.register` | 声明 `packages/typert/protocol/src/types.ts:949`；注册 `packages/typert/registry/src/service.ts:518` | 存在（受 inject 规则约束） |
| M-14 | `ctx.systemPrompt`（属性直取） | A-37：旧 component 路径 `ctx.systemPrompt.section({...})` | 声明 `packages/core/system-prompt/src/index.ts:23`；注册 `:516` | 存在（受 inject 规则约束） |
| M-15 | `ctx.locale`（属性直取） | A-38：`ctx.locale.register('dshOps', ...)` | 声明 `packages/client/locale/src/client/index.ts:86`；注册 `:588` | 存在（受 inject 规则约束） |
| M-16 | `ctx.root`（属性直取，兼容读法） | A-39 / D-09：先读 `Symbol.for('cordis.root')`，退回旧属性 | 符号键：`vendor/cordis/src/utils.ts:62`（`root: Symbol.for('cordis.root') as typeof Context.root`）、`vendor/cordis/src/context.ts:44`（`static readonly root: unique symbol = symbols.root`）、接口 `context.ts:18`（`[symbols.root]: this`） | **属性已移除**：`Context` 上只有符号键 `ctx[Context.root]` / `ctx[Symbol.for('cordis.root')]`，源码中已无 `ctx.root` 字符串属性（`rg 'cordis\.root\|Symbol\.for' vendor/cordis/src` 只命中符号形式）。dsh-ops 的「先 symbol 后属性」兼容读法在 4.2.0-alpha.4 命中 symbol 分支，**无需改动** |

### 3.1 Cordis 4.2.0-alpha.4 专项（任务书点名的五项）

| 项 | 结论 | 证据 |
| --- | --- | --- |
| `ctx.root` | **属性消失，符号键仍在**。宿主只提供 `ctx[Context.root]`（`unique symbol`，值即 `Symbol.for('cordis.root')`）。dsh-ops 的兼容读法（D-09，`src/adapter/dsh/root.ts:10-19`）有效；若走旧属性分支会得到 `undefined`/抛错 | `vendor/cordis/src/context.ts:18,44,77`；`vendor/cordis/src/utils.ts:62` |
| `ctx.fiber` | **存在**，且 `uid`/`state`/`assertActive()`/`effect()` 齐全；`entry` 由 loader 在 `fiber.parent[Entry.key]` 存在时挂上 | `vendor/cordis/src/fiber.ts:9-14,216,222,379,443-446`；`vendor/loader/src/index.ts:150-154`；`vendor/loader/src/config/entry.ts:44` |
| `ctx.effect` | **存在**，签名 `effect(execute: () => SyncEffect, label?: string)` / 异步重载；经 fiber mixin 暴露在 `ctx` 上，不再只挂在 `ctx.fiber` 上 | `vendor/cordis/src/fiber.ts:443-446`；`vendor/cordis/src/reflect.ts:267` |
| `ctx.provide` | **存在**（`ctx` 上直接可调，返回 disposer）。4.2 同时提供更显式的 `ctx.reflect.provide`，但 `ctx.provide` 未被移除，v0.3.0 自己的客户端代码仍在使用 | `vendor/cordis/src/reflect.ts:266,324-339`；`vendor/cordis/src/service.ts:60`；`packages/client/locale/src/client/index.ts:588` |
| `ctx.tools` 属性直取 | **仍支持，但前提是当前 fiber 在 `inject` 里声明了 `tools`（或该 def site 无 fiber）**。否则代理 `get` 抛 `cannot get property "tools" without inject`。若不想声明 inject，必须改走 `ctx.get('tools')`（其语义就是「不带 inject 要求的读取」） | `vendor/cordis/src/reflect.ts:188-217`（`:196` 错误文案、`:204-206` fiber-less 退回）、`:272-282`（`get` 的 doc） |

---

## 4. 重点风险项清单（改名 / 消失 / 签名变化）

### 4.1 消失 / 改名（需要改代码才能恢复）

| 编号 | 项 | dsh-ops 依赖点 | v0.3.0 事实 | 证据 |
| --- | --- | --- | --- | --- |
| R-01 | **服务 `tuiPanels` 消失** | A-18 `src/components/tui/index.ts:24`（并 `:12` 声明 `inject`） | v0.3.0 全树 `tuiPanels` 零命中（不限文件类型）；`packages/` 下没有 TUI 面板服务包。v0.3.0 的对应 UI 面是浏览器侧 `slots`（`packages/client/ui-renderer/src/client/registry.ts:179`）与 `packages/client/ui-session-panel`，不是同一契约 | `rg -i tuiPanels $root` → 无结果；`vendor/cordis` 亦无 `panels` 服务 |
| R-02 | **`sandbox.prepareResultStorage(...)` 消失** | A-05 `src/kernel/result-storage.ts:92,130` | `rg -i 'resultstorage' $root` **零命中**；`sandbox` 服务只剩 `confine`(:241) 等进程约束面。v0.3.0 结果旁路的现役服务是 `spillStore`（`packages/spill/spill/src/index.ts:45`，`SpillStore` 抽象服务，README 说明「subclass `SpillStore` and register as the `spillStore` service」） | `packages/sandbox/sandbox/src/index.ts:213-241`；`packages/spill/spill/src/index.ts:5,31,45` |
| R-03 | **`tools.schemas` / `tools.definitions` / `tools.executable` / `tools.resolve` 四个成员消失** | A-01（`src/publication/*`、`src/kernel/result-storage.ts` 等 14 处 `ctx.get('tools')`） | `ToolsService` 公开成员只剩 `register`/`include`/`get`/`getAll`/`restrict`/`guard`/`checkGuards`/`setRoot`/`setHosts`/`execute`/`names`。schema 投影改由包级纯函数 `projectToolSchema(definition, detachParameters)` 提供（`packages/core/tools/src/schema.ts:647`，并从 `@deepseek-ai/dsh-tools/schema` 导出）；`ToolRegistry` 契约也只有 `register`/`include`/`get`/`getAll`（`packages/core/tools/src/registry.ts:17-49`） | `packages/core/tools/src/index.ts:168-592`；`packages/core/tools/src/registry.ts:23,30,38,48`；`packages/core/tools/src/schema.ts:647` |
| R-04 | **包改名（继承 TASK-0009 结论）**：`dsh-tool-executor-ptc` → `dsh-tool-registry-ptc`、`dsh-tool-executor-native` → `dsh-tool-registry-native` | A-01/A-12 相关供方实现（PTC/native registry） | 继任包在 `packages/core/tool-registry-ptc/`、`packages/core/tool-registry-native/`；PTC 侧执行链事件新增 `tools/ptc-dispatch-log`（`packages/core/tool-registry-ptc/src/runtime-types.ts:46`） | 见 `包级对照表.md` §5.1、§5.2；本表复核路径同上 |

### 4.2 签名变化（调用形状需要对齐）

| 编号 | 项 | dsh-ops 依赖点 | v0.3.0 签名 | 差异与证据 |
| --- | --- | --- | --- | --- |
| R-05 | **`system-prompt/assemble` waterfall 增加第三个参数 `context: AssembleContext`**；装配结果类型为 `PromptPresentation`（`PromptAssembly extends PromptPresentation`） | A-51（5 处监听，如 `src/publication/native.ts:144`、`src/discovery/controller.ts:264`） | `(this: Scoped<SystemPrompt>, assembly: PromptPresentation, context: AssembleContext, next: () => Promise<PromptPresentation>) => Promise<PromptPresentation>` | `packages/core/system-prompt/src/index.ts:42`、`AssembleContext`(:53)、`PromptPresentation`(:168)、`PromptAssembly`(:181)。按「`(assembly, next)`」两参写法注册的监听器会把 `context` 当作 `next` 调用 → 必须在适配时按新参数表对齐 |
| R-06 | **`jobs.wait` 现要求显式 `timeoutMs`** | A-07 `src/execution/monitored.ts:23`、`src/session-shells.ts:421` | `wait(id: JobId, timeoutMs: number, caller?: SessionId, signal?: AbortSignal): Promise<JobView>` | `packages/jobs/jobs/src/index.ts:177` |
| R-07 | **服务属性直取必须与 `inject` 声明配套**（`ctx.tools`/`ctx.slots`/`ctx.subprocess`/`ctx.typert`/`ctx.systemPrompt`/`ctx.locale`，即 A-33…A-38） | A-33…A-38 | 未 inject 直取会抛 `cannot get property "<name>" without inject`；`ctx.get(name)` 不受此限 | `vendor/cordis/src/reflect.ts:196-213`（对比 `:272-282`） |

### 4.3 已核对为「兼容」但值得记录的项

| 编号 | 项 | 结论 |
| --- | --- | --- |
| C-01 | `ctx.root` | 属性消失但符号键等价，dsh-ops 现有 D-09 兼容读法命中，**无需改动**（见 §3.1） |
| C-02 | `approval.request({ agent, callId, toolName, reason, signal })` | 兼容：`ApprovalRequest` 必填仅 `agent`/`toolName`，其余可选（`packages/interaction/user-approval/src/index.ts:129-150`） |
| C-03 | `sessionProjections.stateOf(session, 'agentPreset')` | 兼容：`stateOf(session, key)`(:494) 与 `'agentPreset'` 投影键（`packages/preset/agent-preset-registry/src/session.ts:44`）都在 |
| C-04 | `settings.update(namespace, patch)` | 兼容：新增可选第三参 `expectedRevision`（`packages/settings/settings/src/index.ts:350`） |
| C-05 | `locale.register('dshOps', { en, zh })` | 兼容：命中 `register(ns, localeOrDicts, dict?)` 重载（`packages/client/locale/src/client/index.ts:404`） |
| C-06 | `typert.register({ package, face, schemas, model, invocations })` | 兼容：`TypertContribution` 五个字段与 dsh-ops 调用完全一致（`packages/typert/registry/src/types.ts:82-89`） |
| C-07 | `subprocess.spawn({ argv, cwd, env, stdio, graceMs, signal })` | 兼容：`SubprocessSpawnSpec` 字段一一对应（`packages/subprocess/subprocess/src/types.ts:77-107`） |
| C-08 | `remote.$mount(namespace)` + `remote.<ns>` 子键 | 机制存在：命名空间 → `remote.${namespace}` 服务键（`packages/api/gateway/src/client/index.ts:767-769`），`$mount` 动态 provide；注意 gateway 会拒绝与既有 `remote` 服务或已装命名空间冲突的 namespace（`packages/api/gateway/src/client/index.ts:312-318`） |
| C-09 | 自有事件 `dsh-ops/modes` | 机制存在：`interface Events` 模块合并在 v0.3.0 仍是标准做法（74 个包在用） |

---

## 5. 复核用命令（全部只读，可复现）

```powershell
# 0) 解压到系统临时目录（不在任何仓库内；Expand-Archive 对本包很慢，用 tar 约 17s）
$root = "$env:TEMP\dsh-v030-api"
New-Item -ItemType Directory -Path $root -Force | Out-Null
tar.exe -xf 'D:\DSH-Files-v2\02-DSH开发\历代dsh源码\deepseek-harness-dsh-v0.3.0-alpha.1.zip' -C $root
$root = "$root\deepseek-harness-dsh-v0.3.0-alpha.1"
(Get-ChildItem $root -Recurse -File | Measure-Object).Count   # 26051

# 1) Cordis 版本
rg -n '"(name|version)"' "$root\vendor\cordis\package.json"

# 2) 服务注册点：服务类的 super(ctx, '<name>')
rg -n --no-heading -g '!**/tests/**' -g '*.ts' "super\(ctx,\s*'[A-Za-z]" $root

# 3) 服务类型声明点：Context 接口增强（配合 rg -A 20 打印各块）
rg -l --no-heading -g '!**/tests/**' -g '*.ts' "declare module '@deepseek-ai/cordis'" $root

# 4) 事件定义点
rg -n --no-heading -g '!**/tests/**' -g '*.ts' -e "^\s*'[a-z-]+/[a-z-]+'\(" $root

# 5) 消失项取证（各应为 0 命中）
rg -n -i 'tuiPanels' $root
rg -n -i 'resultstorage' $root
rg -n --no-heading -g '!**/tests/**' -g '*.ts' 'tools\.(schemas|definitions|executable|resolve)\(' $root

# 6) Cordis 成员面
rg -n 'cordis\.root|Symbol\.for' "$root\vendor\cordis\src"
rg -n 'this\.mixin\(' "$root\vendor\cordis\src\reflect.ts"
rg -n -e '^\s{2}(get|provide|effect|inject|plugin|on|emit)\b' "$root\vendor\cordis\src\reflect.ts" "$root\vendor\cordis\src\registry.ts" "$root\vendor\cordis\src\events.ts" "$root\vendor\cordis\src\fiber.ts"

# 7) remote.<namespace> 机制
rg -n -A3 'function remoteServiceKey' "$root\packages\api\gateway\src\client\index.ts"
```

---

## 6. 只读性自查

- 核对全程只读：`Select-String`/`rg` 搜索 + `read` 逐文件查看；**未执行构建**（`npm run build` / `npm run build:ptc`）、**未执行测试**、未推送、未合并。
- 未修改 dsh-ops 仓库任何文件；本任务唯一新增/变更的文件就是本表 `宿主API对照表.md`（`git status` 可验证）。
- zip 原文件只读打开；解压产物只落在 `$env:TEMP\dsh-v030-api`（系统临时目录），不在 worktree 内。
- 未读取 dsh-ops 的 `src/` 实现细节，A-xx 位置与用途一律引用 `依赖面地图.md` 已给行号。
