# 原生工具注册表与发布契约（DSH `>=0.3.0-rc.1 <0.3.1-0`）

本记录取代 0.3 之前的 Executor 构造说明。声明的宿主范围是
`>=0.3.0-rc.1 <0.3.1-0`（`engines.dsh`、
`peerDependencies["@deepseek-ai/dsh"]`）。0.2.x 宿主与更高版本的 0.3 宿主都不在支持面内。

## 根注册表与注册

| 项 | 现行契约 |
| --- | --- |
| Native 根 | `@deepseek-ai/dsh-tool-registry-native` 导出 `NativeToolRegistry`；`ctx.tools.setRoot(new NativeToolRegistry())` 选择它 |
| PTC 根 | `@deepseek-ai/dsh-tool-registry-ptc` 导出 `PtcToolRegistry`；`new PtcToolRegistry(ctx, { name, host: 'bound' }).mountRoot()` 选择它，并拥有 `tools:ptc-only` / `tools:sdk` 两个 section |
| Native 条目 | `NativeToolRegistry.get` / `getAll` 返回遮蔽与限制之后的当前作用域原生注册 |
| PTC 条目 | `PtcToolRegistry.getAll()` 只返回程序入口（`run_code`）；程序绑定按捕获的 `ToolStep` 经 `bindings()` / `declaredBy()` 解析 |
| 组合 | `ctx.tools.include(registry)` 组合实时注册表；`ctx.tools.restrict({ allow?, deny? })` 是唯一作用域遮罩；`ctx.tools.guard()` 是单调执行守卫 |
| 模型步骤 | `ToolStep.capture(tools, agent)` 同步捕获该步骤的声明；表达身份使用 `agent`、`toolStep` 与 `exec` 三个 0.3 名称 |
| 宿主读面 | 插件边界读取 `registered`、`registrations.getAll`、`names`、`selectRoot`、`get`、`getAll`、`register`、`include`、`restrict` 与 `guard`，不读取 `resolve`、`definitions`、`schemas` 或 `executable` |

旧的 executor 包（`@deepseek-ai/dsh-tool-executor-native` / `-ptc`）、
`setExecutor`、`ToolExecutor` 与 0.3 之前的条件注册形状不属于本契约。
`test/lib/executor-packages.mjs` 与 `test/lib/executor.mjs` 仍保留历史回退辅助分支；
支持面宿主与发布门禁套件都不使用它们。

## 发布

1. 发布先取得规范定义，并向精确的 agent 作用域授予权限（`src/publication/registrar.ts`）。
2. 注册器通过宿主的 `ctx.tools.include()` 视图发布定义，用 `whenSync` 按作用域控制准入。条件绑定未被选中时，其注册身份仍可读，但不会被所选根准入。
3. 原生 provider（`src/publication/providers.ts`）与替换控制器通过同一作用域注册和 `restrict({ deny })` 遮罩发布，不修改共享的 `ctx.tools` 对象。
4. 分发会重新核对捕获步骤的身份（定义过期或步骤未准入时返回 `PUBLICATION_IDENTITY_MISMATCH`）。PTC 接线使用真实的 `PtcToolRegistry` 根；呈现探针由精确的装配上下文身份标记。

## 发布门禁契约

`scripts/verify-gate.mjs` 在所有平台强制要求两套测试：

- `native-tools-registration`——注册、条件准入、捕获的 `ToolStep` 身份、呈现探针、完整的 0.3 服务面与作用域名称视图。
- `native-publication`——provider 发布、条件授权、替换的作用域限制、呈现撤除，以及对不完整 tools 服务的具名拒绝。

两套都使用已安装的 `>=0.3.0-rc.1 <0.3.1-0` 包与真实宿主启动，不按平台跳过。任一必测套件文件缺失、未执行、被跳过或失败，门禁都判红；这些分支由 `test/verify-gate.test.mjs` 以正反例验证。产物失败、`--keep-going`、`--json` 与平台跳过清单保持不变。

## 旧断言去向

| 旧套件 / 检查 | 去向 |
| --- | --- |
| `alpha3-tools-compat`：作用域选择与按作用域条件准入 | `native-tools-registration`——原生/PTC 根选择、条件注册、快照与过期步骤检查 |
| `alpha3-tools-compat`：已注册未准入身份 | `native-tools-registration`——注册身份、定义视图、无步骤准入与撤销 |
| `alpha3-tools-compat`：带 `toolStep` 的呈现探针 | `native-tools-registration`——两种根、探针身份与 PTC-only 判定 |
| `alpha3-tools-compat`：surface、providers、diagnostics、result-admission、job-wait | 既有真实宿主套件：`native-providers-view`、`integration-diagnostics`、`context-root`、`publication-root-guard`、`job-wait-guidance` |
| `alpha3-tools-compat`：无 `schemas()` 的 result storage 与 `rootOf` | 既有真实宿主套件：`result-storage-host`、`context-root` |
| `alpha3-tools-compat`：session-shell 可限制名称 | 既有 `shells-session` / `scoped-tools-delay` 套件；`native-tools-registration` 覆盖同一 `names(scope).restrictable` 视图 |
| `alpha3-tools-compat`：不完整 tools 服务 | `native-tools-registration`——完整 0.3 服务面、拒绝旧式服务、不抛 `AggregateError` |
| `alpha3-publication-compat`：条件授权与 `toolStep` 身份 | `native-publication`——`publishedDefinition`、身份、步骤执行与过期步骤拒绝 |
| `alpha3-publication-compat`：replacements 在 `ops_load_sdk` 前隐藏 PTC 官方工具 | `native-publication`——真实 PTC 根、条件租约、作用域限制、呈现撤除与解除 |
| `alpha3-publication-compat`：official-tool-hiding | 既有 `official-tool-hiding` 真实宿主套件 |
| `alpha3-publication-compat`：PTC/native/discovery 控制器发布 | 既有 `probe-isolation` v0.3、`discovery-composition`、`ptc-registry` 与 `native-providers-view` 套件；`native-publication` 覆盖 provider 发布与撤销 |
| `alpha3-publication-compat`：未知 tools 服务 | `native-publication`——单一具名错误，不抛 `AggregateError` |
| `alpha3-publication-compat`：Native 替换装配中的外来步骤 | 既有 `replacements-admission` 真实宿主套件 |

旧 alpha.3 夹具中合成的 `registered`/`getName` 环检测以及 0.2 的
`toolSet`/`legacy` 分支不迁入：它们断言的是夹具自身或已移除的宿主契约，
不是 `>=0.3.0-rc.1 <0.3.1-0` API。

## 历史

`alpha3-tools-compat` 与 `alpha3-publication-compat` 记录的是 0.2.3-alpha.3 方言；该宿主不在支持面，两个文件已删除。仍描述现行行为的断言迁入上述两套原生测试。已有专门真实宿主套件的子系统检查（呈现、结果授权、job-wait 提示、官方工具隐藏、控制器挂载与替换准入）继续留在原套件，不在此重复。
