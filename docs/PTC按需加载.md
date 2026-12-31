# PTC SDK 按需加载

PTC 组件独立于 Native 文件组件提供文件 API。PTC-only 代理通常初始只包含 ops_inspect_local_file 和 ops_load_sdk。对返回引用分页或释放前，先通过 `tools.ops_load_sdk({ tools: ['result'] })` 按需加载 result；即使 `allowedTools: []`，它仍可选择。宿主根据已注册的参数与 Outcome 输出 schema 生成类型化 SDK；Native 模式不显示 SDK 加载器。

在 run_code 内调用 tools.ops_load_sdk({ tools: ['grep', 'read_files'] })。成功 Outcome 的 data.tools 列出请求名称，data.nextTurn 为 true。当前工具轮次结束、所属会话提交 step/end 后，请求的 API 会在紧接着的供应商请求中发布；当前冻结的 SDK 快照无法调用新 API。该边界前的系统提示组装、诊断组装以及工具注册通知不会提前激活排队请求。组装会等待本插件发布并按需通过公开服务获取新快照；内部呈现探测跳过此屏障，防止递归等待。

PTC 与 discovery 对独立根会话分别探测。祖先与后代的工具叠加层相互依赖，仍作为同一继承族发布。如果宿主提示词 hook 永不返回，该族无法获得新验证的工具，但其他根会话仍可创建、组装、变更权限及销毁。被取代的探测收到取消信号；即使 hook 忽略信号，销毁与卸载也会结束 OPS 自身的等待，迟到结果不得发布。本改动隔离共享队列故障类型，不据此断定 [#359](https://github.com/T-Auto/dsh-ops/issues/359) 所述多插件 Desktop 冻结的原因或恢复结果。

PTC 行配置由统一配置入口验证：

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| allowedTools | 所有已实现的高级文件 API 和 batch | 加载器可请求的原始名称；空数组禁止配置的高级选择；无论是否开启常驻，均保留 result 隐式选择例外。 |
| alwaysLoaded | [] | 立即在本行覆盖的 PTC 代理中发布的高级 API，独立于允许池。 |
| binaryPath | 打包的 worker | 可选的绝对 worker 可执行文件路径。 |
| required | false | worker 不可用时令组件启动失败。 |

高级名称为 grep、glob、replace、write_file、edit_file、diff、stat、copy、move、remove、read_files、read_table、read_docx、read_pdf、batch、result。每次原子验证 1–5 个名称；未知键、带公开前缀的名称、常驻 API 与未实现功能均拒绝。内置 PTC 行表单可编辑这些经过验证的数组及 required、binaryPath，并通过宿主持久化。可选自定义浏览器页面目前覆盖发现、替换和 shell，不含 PTC。新 profile 默认派生全部已实现高级 API；已保存的显式 allowedTools 数组继续优先。包括两个初始入口与按需加载的 result 在内，完整 SDK 有 18 个 API。详见[配置参考](配置参考.md)与[文档边界](原生内核.md)。

选择绑定准确的活动代理；同级与子代理不继承其他代理加载的 SDK。同一代理内，已加载选择可保留至组件或代理卸载。沙箱模式变化会清空排队请求并取消活动调用；每次 worker 调用仍重新检查当前权限。卸载会撤回自身注册并拒绝保留的回调。切换至 Native 会移除 PTC API，并仅恢复文件组件此前可见的 Native 定义；重叠 PTC 配置行由最近作用域的行负责，同一作用域内后挂载行优先，卸载后恢复此前的行；不修改共享注册表。

先检查 Outcome.status 再使用 data。部分结果保留覆盖信息及 continuation；失败保留错误代码、影响状态和重试策略。加载器不执行文件操作，也不授予文件系统权限。本页不声称 token 基准或 IO 提速。

## OPS PTC JSON 工具目录

未设置 `toolIndexFile` 时，`ops-ptc` 直接继承宿主提供的工具，包括会话中途注册的插件工具。显式设置 `toolIndexFile` 后，才对继承工具启用目录锁。OPS 自身的首轮发现接口向 `run_code` 暴露 `ops_discover_tool` 与 `ops_tool_info` 这两个目录 API。默认常驻七项 OPS 文件工具，并在 Bash 开启且解析到运行时的情况下把 `ops_bash` 纳入默认工具面；继承的官方文件工具隐藏，`ops_load_sdk` 由普通 `ptc` 提供；普通 `ptc` 保持类型化 SDK 不变。插件级 `ops_status` 诊断与其他内置模式一致照常挂载；它不属于目录条目，选中任何条目也不会挂载它。

对版本 2 目录，可在详情页「整理工具」旁点击「固定常用工具」，勾选当前目录里的宿主工具并保存白名单；也可在 `ops-ptc` 行直接设置 `pinnedHostTools: [compress, decompress]`。固定按 `target` 原名匹配，卡片只允许勾选目录里已有的宿主条目，不会调用模型。`residentTools` 与 `dynamicTools` 都需开启。每个智能体及每次合法目录刷新均重新计算，不复制其他会话的选择。移除目标即撤回固定，不会启用已禁用或未注册的工具。其他动态选择在会话内持续有效，可见工具集合变化时宿主仍可能重发 SDK。宿主提供的官方 `ask_user_question` 会保留。

- `tools.ops_discover_tool({ query: "workspace search" })` 搜索目录，返回条目 ID、名称、极短说明及其挂载点：executor 条目是 Rust 执行器，v2 host 条目是宿主自己的工具名。
- 用 `{ query: "my-search" }` 或 `{ query: "id:my-search" }` 精确选择；step 提交后，下一模型步骤才出现映射的原生 OPS 工具，或点名的宿主工具。
- `tools.ops_tool_info({ id: "my-search" })` 返回该作用域实际发布的描述：executor 条目与仍然暴露的宿主工具取活注册表，工具当前未注册时回退到目录行。只读，不挂载、不执行。

内置目录在包根 `catalogs/ops-tools.json`，随包发布、可直接评审和修改。用户可在 DSH home 下另建 JSON，并在 `ops-ptc` 分区配置 `toolIndexFile: catalogs/tools.json`。用户条目只追加，不能覆盖内置 ID。格式：

```json
{
  "version": 1,
  "tools": [
    { "id": "my-search", "name": "Search project", "description": "Search workspace files", "executor": "grep" }
  ]
}
```

JSON 条目要么是 executor 条目——引用已实现、配置允许且 sandbox 授权的 OPS executor——要么是 version 2 目录里的 host 条目（`kind: "host"` 加 `target`）：后者指向作用域里已经发布的工具，选中它只是放开作用域锁，让该工具按宿主自己的定义原样出现。version 1 目录只承载 executor 条目。两种形式都不能增加参数、修改 schema、提供 shell 命令或执行代码；host 条目沿用原工具名、schema、权限和 runtime。文件最大 256 KiB、最多 256 条；`name` 限 80 字符，`description` 限 96 字符。用户目录无法读取、解析或校验失败时会在日志中点名并被忽略，`ops-ptc` 继续使用内置目录而不是整体消失；内置目录损坏则仍然初始化失败。路径不能逃逸 DSH home。

目录条目——内置与用户文件条目一视同仁——只要 admission 允许当前作用域触达，就会进入系统提示词目录；此前按 `source` 过滤用户条目的规则已取消。用户条目经过三道闸才能进入：解析器只接受单行可打印的 `name` 与 `description`，控制字符、格式字符（零宽与 bidi）以及行/段分隔符一律拒绝；权威描述来自活定义，`ops_tool_info` 返回的是实际定义而不是文件里的原文；每条获准条目渲染成固定的一行 `- id: name — description`，所以这段文本始终是数据，不会变成结构或指令。条目从目录里消失只有一个原因：admission 拒绝了它——当前 sandbox 权限或作用域的 pool——而不是因为它来自用户文件。

English: [Progressive PTC SDK loading](./ptc-sdk-loading.md).

## 返回形状与宿主边界

Glob 的 `paths` 返回字符串；`details` 返回 `{path, bytes, modified, kind?}`。Grep 的
`files_with_matches` 返回 `{path}`，`count` 返回 `{path, count}`，`content` 返回
`{path, line, text}`，`definitions` 再增加 `kind`；`summary` 没有行，汇总数位于
`files` 和 `matches`。文本行还可能带有行内截断事实。`read_files` 返回各文件独立的
receipt，包含各自的 `items`、`complete`、`nextOffset` 或 `error`。PTC 输出 schema
描述这些不同的行形状，并移除搜索顶层不适用的元数据；不修改 canonical 值或 Native 呈现。

当前固定版本的 DSH `renderToolsSdk` 对每个注册 JSON schema 分别生成 `ToolArgsMap`
和 `ToolOutputMap`。支持的 schema 子集没有 `$ref`/`$defs`，`ToolDefinition` 也没有
自定义 SDK 声明 hook。因此，在**模型可见** SDK 中跨工具共享 `Outcome<T>`、分页与引用
声明，或让返回类型随 `outputMode` 参数变化，需要宿主扩展。仅修改包内 `.d.ts` 无法
修复该提示文本。这仍是 #865 的宿主依赖；OPS 不替换宿主渲染器，也不另加一套声明块。

ops-ptc 批量教程与提醒和共享 SDK 分开。示例使用真实行形状、检查返回的失败，不假定
普通局部变量跨程序保留。绕过提醒区分字面 shell 文件操作与命令输出过滤（如
`git diff | head`）；不能确定的 shell 语法不触发确定性的指控。以当前 SDK 为准，
只加载缺失的 API。关闭 `batchingGuidance` 不注入教程或提醒；原版 PTC 和 Native
不会因此默认带上 ops-ptc 教程。

## 精简加载器指导

OPS 作用域提示段只保留一行指向当前真实可见的 `ops_load_sdk`，不再常驻完整任务目录。加载器描述列出配置的原始名称及隐式 `result` 例外。这是配置池，不证明当前执行权限：选择与提交时重新检查当前权限，真实调用还会再次执行权限检查。优先使用已可调用的 SDK；否则选择 1–5 个准确原始名称，等待下一个模型步骤。不存在关键字搜索 SDK API。

关闭常驻发布时，加载器仍只使用配置的 `allowedTools` 加 `result`，不隐式恢复 `inspect_local_file`，也不恢复允许池中缺失的 `read_files`。加载器已启用且可用时，即使 `allowedTools: []`，仍可加载 `result`，包括只读 page/release。关闭动态加载会移除加载器；资格例外不会创建不可用的加载器。

worker/服务不可用、非所有者配置行以及 Native/both 展示均不广告 PTC 加载器指导。只读权限下，选择拒绝修改类 API 与 batch；不会推断具体路径/动作权限，不探测 worker，也不调用 Native provider。沙箱事件清空排队选择；已加载 schema 可以保留可见，但执行不能绕过当前权限。配置重载、作用域所有权变化、展示撤回、卸载和代理销毁均通过现有 PTC 生命周期刷新或移除指引与加载器。

English: [Progressive PTC SDK loading](./ptc-sdk-loading.md).
