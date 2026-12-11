# 客户端 UI 注入面对照表：`依赖面地图.md` 第 4 节（U-01…U-21）× DSH v0.3.0-alpha.1

> 任务：TASK-0013。核对对象是 `依赖面地图.md` 第 4 节「客户端 UI 注入面」列出的 21 个依赖点（U-01…U-21）——客户端模块契约、slots 插槽、locale 语言包、remote/typert 远端挂载、宿主原生控件 `Switch`、插件页 props 契约——逐个在 DSH **v0.3.0-alpha.1** 源码中定位定义点/导出点/消费点，给出「存在 / 改名 / 消失 / 契约变化」结论。只做核对，**未修改 dsh-ops 任何代码**（本表除外），未跑构建，未跑测试，未推送。

## 0. 输入、落点与核对口径

| 项 | 值 |
| --- | --- |
| dsh-ops 侧（只读） | 本仓库 `依赖面地图.md` 第 4 节（U-01…U-21）、`package.json`（version `0.5.7`）、`src/client/**`、`src/adapter/dsh/**` |
| DSH v0.3.0-alpha.1 源码 | `D:\DSH-Files-v2\02-DSH开发\历代dsh源码\deepseek-harness-dsh-v0.3.0-alpha.1.zip`（只读打开） |
| 解压落点 | `$env:TEMP\dsh-v030-ui`，基点 `$root = "$env:TEMP\dsh-v030-ui\deepseek-harness-dsh-v0.3.0-alpha.1"`（26051 个文件；系统临时目录，不在任何仓库内） |
| 复用基线 | `宿主API对照表.md`（TASK-0011）的 A-19/A-20/A-21/A-22/A-23/A-24/C-05/C-08；本表对这些点**重新独立取证**并以本表行号为准 |
| 辅助基线 | `包级对照表.md`（TASK-0009）包存在性与改名结论 |

**路径约定**：下文 `packages/...`、`vendor/...`、`docs/...` 路径均**相对 `$root`**；行号为该文件在 v0.3.0-alpha.1 源码中的行号。dsh-ops 侧路径相对本仓库根，行号为当前 HEAD（`ada3fb06`）行号——注意 `依赖面地图.md` 记录的是旧行号（`src/client/index.tsx` 当时 96 行，现 110 行），下文一律以现行为准。

核对口径：

1. **导出面**：类型/值是否仍从 dsh-ops 实际使用的那个模块说明符导出（含 `package.json` 的 `exports` 映射与 d.ts 指向）。
2. **契约面**：dsh-ops 实际读写的字段、调用形状（参数个数、可选性）在 v0.3.0 是否仍成立。
3. **消费面**：宿主侧是否仍声明/渲染该插槽、该服务键、该 props。只「导出存在」不算通过，两端都要命中。
4. 判定用词：**存在（兼容）** / **存在（签名放宽）** / **存在（需对齐）** / **消失** / **改名**。

**总体结论（先给数字）**：21 个依赖点中 **19 个存在且 dsh-ops 当前用法兼容**，**2 个需要对齐**（U-01 的 React 版本面、U-09 的远端调用形状面）。六大类里没有「改名」或「消失」。§7 风险项清单共 **11 条**（R-01…R-11，其中 R-01/R-03 对应上面 2 个需对齐项，其余为二次发现），逐项附证据路径。

| 类别 | 依赖点 | 结论 |
| --- | --- | --- |
| 客户端模块契约 | U-01、U-19、U-20（+U-10） | 契约仍是 `name`/`inject`/`apply`；`apply(ctx)` 兼容，新增可选第二参 `config`；`dsh.client` 三字段仍在。**React 18 → 19 是硬门槛**（§7 R-01） |
| slots 插槽 | U-03、U-04、U-05、U-06 | 两个插槽名仍在且仍被 ui-plugin-manager 声明/渲染；`inject`/`register` 签名兼容；描述符字段未删 |
| locale | U-02、U-11、U-12 | `LocaleNamespaceMap`、`TranslateNS` 仍在（现属 `ui-slots`）；`register('dshOps', { en, zh })` 仍兼容 |
| remote/typert | U-07、U-08、U-09、U-21 | `$mount`、`remote.<namespace>` 服务键、`remote.pluginManager` 全在；`PluginInstaller` 是 dsh-ops 自有接口，上游无同名导出（三个方法仍在） |
| Switch | U-17、U-18 | `Switch` 仍从 `@deepseek-ai/dsh-client-ui-primitives` 导出；props 是 dsh-ops 本地声明的超集 |
| 插件页 props | U-13、U-14、U-15、U-16 | `PluginConfigViewProps`/`PluginDetailProps`/`ConfigPageForm`/`PluginRowRef` 四个类型全部仍导出，dsh-ops 用到的字段全在 |

---

## 1. 客户端模块契约（U-01、U-19、U-20，附 U-10）

| 编号 | dsh-ops 依赖点（现行位置） | v0.3.0 事实与证据 | 结论 |
| --- | --- | --- | --- |
| U-01 | `export const name` / `export const inject = ['slots','locale','remote']` / `export async function apply(ctx: Context): Promise<void>`（`src/client/index.tsx:21,22,23`；`Context` 取自 `@deepseek-ai/cordis`，见 `src/adapter/dsh/types.ts:8`） | 契约主体未变：插件包的浏览器半边仍按 Cordis 插件模块导出被 Loader 当作一个 entry 应用——「a boot entry whose creation rejects, such as **a module that exports no plugin**, is logged and stays inactive」（`packages/client/modules/README.md:133`）；官方浏览器半边仍是同一形状：`export const name`（`packages/client/script-realm-iframe/src/client/index.ts:6`）、`export const inject = [...]`（同文件 `:8`；`packages/client/ui-plugin-manager/src/client/index.ts:89`）、`export function apply(ctx)`（同文件 `:97`；`apply` 的 `Context` 在官方代码里就是 `import type { Context as ClientContext } from '@deepseek-ai/cordis'`，`:13`）。`apply` 允许同步或异步：`export async function apply(ctx: Context): Promise<void>`（`packages/client/remote-connection/src/client/index.ts:46`）。**新增可选第二参**：`apply(ctx, config: SyncedConfig<Config>)`（`packages/client/ui-account-notifications/src/client/index.ts:24`；契约原文「The browser face exports no `Config`; its `apply(ctx, config: SyncedConfig<Config>)` receives one `SyncedConfigRef` per field」`packages/client/modules/README.md:54`） | **存在（签名放宽）**：三个导出仍是对的形状，`apply(ctx)` 单参调用合法；`name` 仍是可选诊断名（官方多数浏览器半边不导出 `name`，不影响加载）。dsh-ops 不导出 `Config`，因此不走 `apply(ctx, config)` 那条路，无需改动 |
| U-19 | `dsh.client.inject` 的 5 个客户端包（`package.json:154-160`）：`dsh-api-gateway`、`dsh-client-ui-renderer`、`dsh-client-locale`、`dsh-client-ui-plugin-manager`、`dsh-client-ui-primitives` | 五个包名在 v0.3.0 全部仍在（`packages/api/gateway`、`packages/client/ui-renderer`、`packages/client/locale`、`packages/client/ui-plugin-manager`、`packages/client/ui-primitives`，各 `package.json` 的 `name` 与 dsh-ops 声明逐字相同）；`dsh.client` 的 `inject` 语义未变——它是**包行依赖边**（工厂到达顺序 + Cordis 组装），不是服务 inject：`inject?: string[]`「Package-name dependency edges used for factory arrival and plugin composition」（`packages/client/modules/src/client/manifest.ts:101-104,116-117`） | **存在（兼容）**：5 个名字全部有效，语义一致。注意别把它和模块内 `export const inject`（服务名列表）混为一谈——两者在 v0.3.0 仍是两套东西 |
| U-20 | `dsh.client.platform: "web"` / `dsh.client.immediately: true`（`package.json:161-162`） | 字段仍在且仍被消费：`WebBootEntry.immediately`「Stage-one prefetch mark: load the script for factory registration during module-face boot」（`packages/client/modules/src/client/manifest.ts:118-119`）；`platform !== 'web'` 的行被合成阶段直接丢弃（`packages/client/modules/src/index.ts:945`）；`immediately: decl.immediately === true`（同文件 `:955`）。平台/立即阶段仍要求成对：stage-one 行不能隔离脚本（`:1127-1128`） | **存在（兼容）** |
| U-10 | `document.head.append(<style data-dsh-ops-settings>)`（`src/client/index.tsx:85-89`） | 手工插入 `<style>` 仍能生效，但宿主不再代为清理：「Earlier-preset bundles still inject their own `<style data-plugin>` elements, which **Modules no longer removes**: disabling or live-replacing such a plugin leaves its styles until reload」（`docs/upgrade-guide/v0.2.2-rc.2/client-module-metadata/guide.md`）。官方路径是把编译后的样式经构建产物的 `meta.stylesheets` 交给渲染器安装（同上；`packages/client/modules/src/client/manifest.ts:9-15`） | **存在（仍可用，但非官方路径）**：功能不坏；风险是禁用/热替换后样式残留（§7 R-07） |

**补充事实（不在 U 清单内但同属该契约）**：v0.3.0 起浏览器半边的 React 要求是 `react`/`react-dom` `^19.3.1`、`@types/react`/`@types/react-dom` `~19.3`（`docs/upgrade-guide/v0.2.3-alpha.2/react-19-client-runtime/guide.md`，Migration 第 1 条），而 dsh-ops 仍钉 `react@18.3.1` / `@types/react@18.3.1` / `react-dom@18.3.1`（`package.json:268,272,273`）。这是本类别唯一确定的**必改项**，见 §7 R-01。

---

## 2. slots 插槽（U-03、U-04、U-05、U-06）

### 2.1 插槽名对照

| 编号 | dsh-ops 依赖点（现行位置） | v0.3.0 事实与证据 | 结论 |
| --- | --- | --- | --- |
| U-03 | `ctx.slots.inject('plugins.row.config', function* () {...})`（`src/client/index.tsx:92`） | 插槽仍被 Plugins 页声明并渲染。声明点：`'plugins.row.config': { kind: 'keyed'; scope: 'root'; owner: PluginConfigViewProps }`（`packages/client/ui-plugin-manager/src/client/slot-contract.ts:180`，文档注："The configuration of one row a bundle declares, keyed by `<package name>#<row id>`…"，`:173-179`）；页面把它作为 `main` 注册的 child 声明（`packages/client/ui-plugin-manager/src/client/index.ts:153`）。`slots.inject` 的「等声明」语义仍在：`inject(key, callback: () => SlotInjectionEffect)`「creates one disposer or an iterable of disposers」（`packages/client/ui-renderer/src/client/registry.ts:222-228`） | **存在（兼容）**。dsh-ops 用 `function*` 产出 disposer 的写法仍在支持面上：`type SlotInjectionEffect = (() => void) \| Iterable<() => void, void, void>`（同文件 `:110`）；官方同款写法见 `packages/client/ui-plugin-manager/src/client/index.ts:133`（`ctx.slots.inject('main', function* () {... yield ctx.slots.register(...)})`） |
| U-04 | `ctx.slots.register({ name: 'plugins.row.config', key: \`${ROW_ID}#${ROW_ID}\`, locale: 'dshOps' }, component)`（`src/client/index.tsx:93-96`；`ROW_ID = 'dsh-ops'`，`src/client/row-schema.ts:40`） | `register(options, component)` 仍是两参；描述符仍是「`name` + kind 形状字段 + 可选 `locale`/`children`/`store`/`registrant`」：`BaseOptions` = `{ name, children?, store?, locale?, registrant? } & KindOptions`（`packages/client/ui-slots/src/client/index.ts:870-893`）；keyed 形状要求 `key`（`:1195`「keyed — missing `key` throws」）；`locale` 声明会自动合成 `t` 座位（`:884-890`）。key 约定仍是 `<包名>#<行 id>`（`slot-contract.ts:173-179`），dsh-ops 的 `dsh-ops#dsh-ops` 命中约定 | **存在（兼容）** |
| U-05 | `ctx.slots.inject('plugins.detail.section', ...)`（`src/client/index.tsx:102`） | 插槽仍在：`'plugins.detail.section': { kind: 'list'; scope: 'root'; owner: PluginDetailProps }`（`slot-contract.ts:198`），文档注 "Sections under a detail page's own content…An entry draws its own section chrome and renders null for a subject it has nothing for."（`:192-197`）；页面声明于 `packages/client/ui-plugin-manager/src/client/index.ts:156` | **存在（兼容）** |
| U-06 | `ctx.slots.register({ name: 'plugins.detail.section', id: 'dsh-ops.diagnostics', order: 50, locale: 'dshOps' }, ...)` 与 `id: 'dsh-ops.wizard', order: 60`（`src/client/index.tsx:103-108`） | list 形状的字段仍是 `id`/`order`/`label`（`packages/client/ui-slots/src/client/index.ts:1211-1213,902`）；list 缺 `id` 抛错（`:1196`）。同一单元格同一优先级重复注册会抛（`:1199-1205`），dsh-ops 两个条目 id 不同、互不冲突 | **存在（兼容）** |

### 2.2 描述符字段与签名逐项

| 字段/签名 | dsh-ops 用法 | v0.3.0 | 结论 |
| --- | --- | --- | --- |
| `name` | 插槽名 | 必填，`name: K`（`ui-slots/src/client/index.ts:879`） | 未变 |
| `key` | keyed 插槽的行键 | keyed 形状必填（`:1195`） | 未变 |
| `id` | list 插槽条目 id | list/hoc 形状必填（`:1196`） | 未变 |
| `order` | `50` / `60` | list 形状可选 `order`（`:902,1211-1213`）；同单元格按优先级升序、并列保持注册顺序（`:1199-1205`） | 未变 |
| `locale` | `'dshOps'` | 可选，取值域 `keyof LocaleNamespaceMap`；声明后框架合成 `t`（`:890`；`StoredEntry.locale` `:912`） | 未变 |
| `label` | 未使用 | list 形状可选（`:902,1213`） | 新增可选，不影响 |
| `children` / `store` / `inject` / `registrant` / `priority` | 未使用 | 可选（`:881-892`，`inject` 为第二重载 `:1249-1259`） | 新增可选，不影响 |
| `slots.inject(name, generator)` | 见 U-03/U-05 | `inject(key, callback): () => void`（`ui-renderer/src/client/registry.ts:228`） | 未变（`SlotInjectionEffect` 显式允许 Iterable，`:110`） |
| `slots.register(descriptor, component)` | 两参 | 两参，两重重载（有无 `inject` 业务面）（`ui-slots/src/client/index.ts:1222,1249`） | 未变 |

**补充事实**：`slots` 服务的注册点仍是 `super(ctx, 'slots')`（`packages/client/ui-renderer/src/client/registry.ts:179`），与 `宿主API对照表.md` A-20 一致；本表复核了方法面（`inject`/`entries`/`subscribe`/`register`）仍在。

---

## 3. locale 语言包（U-02、U-11、U-12）

| 编号 | dsh-ops 依赖点（现行位置） | v0.3.0 事实与证据 | 结论 |
| --- | --- | --- | --- |
| U-02 | `ctx.locale.register('dshOps', { en, zh })`（`src/client/index.tsx:24`，词表 `src/client/locales.ts`） | 双重重载仍在：类型化全语种形态 `register<N extends Extract<keyof LocaleNamespaceMap, string>>(ns: N, dicts: Record<BuiltInLocaleId, LocaleDictOf<N>> & Record<LocaleId, LocaleDictOf<N>>)`（`packages/client/locale/src/client/index.ts:390-393`）+ 单语种形态 `register(ns: string, locale: string, dict: LocaleDict)`（`:403`）；实现体 `register(ns, localeOrDicts, dict?)`（`:404-413`）。`BuiltInLocaleId` 仍是 `'zh' \| 'en'`（`packages/client/locale/src/locale-settings.ts:13-18`），因此 `{ en, zh }` 恰好满足「bilingual balance enforced at registration」（`:382-383`） | **存在（兼容）**。注意这是**类型化**重载命中（不是 `宿主API对照表.md` C-05 说的「命中第 404 行重载」的实现体）——`'dshOps'` 只有在 `LocaleNamespaceMap` 里登记过才能命中类型化形态，见 U-11 |
| U-11 | `declare module '@deepseek-ai/dsh-client-ui-slots' { interface LocaleNamespaceMap { dshOps: keyof typeof en } }`（`src/client/locales.ts:228`；经 `src/adapter/dsh/types.ts:29` 引入） | `LocaleNamespaceMap` 接口仍存在，但**宿主归属换了**：它现在定义在 `packages/client/ui-slots/src/client/index.ts`（`plugins` 侧从 `@deepseek-ai/dsh-client-ui-slots/client` 导出，见 `packages/client/ui-action-cards/src/client/registry.ts:4`、`packages/client/ui-agent-preset/src/client/PresetGuideDialog.tsx:4`），`dsh-client-locale` 只是转出：`export type { Translate, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'`（`packages/client/locale/src/client/index.ts:40`）。`ui-slots` 的 `exports` 里 `"."` 与 `"./client"` 指向**同一个** d.ts（`packages/client/ui-slots/package.json`：`exports["."].types = "./lib/types/client/index.d.ts"`，`exports["./client"].types` 同值），所以 dsh-ops 对**根说明符**做接口增强与官方对 `.../client` 做增强解析到同一模块文件、能合并 | **存在（需注意子路径）**：功能等价。但官方一致写法是 `declare module '@deepseek-ai/dsh-client-ui-slots/client'`（如 `packages/client/ui-plugin-manager/src/client/index.ts:75-80`：`declare module '@deepseek-ai/dsh-client-ui-slots/client' { interface LocaleNamespaceMap { 'pluginManager': PluginManagerLocaleKey } }`）。风险点见 §7 R-08 |
| U-12 | `import type { TranslateNS } from '../adapter/dsh/types.js'` + `export type Translator = TranslateNS<'dshOps'>`（`src/client/locales.ts:1,229`） | `TranslateNS` 仍导出（`packages/client/ui-slots/src/client/index.ts`，`packages/client/locale/src/client/index.ts:35-40` 转出；官方用法 `t: TranslateNS<'settings.agentPreset'>`，`packages/client/ui-agent-preset/src/client/PresetGuideDialog.tsx:59`） | **存在（兼容）** |

**补充事实**：`locale` 服务仍由 `ctx.provide('locale', …)` 提供（`packages/client/locale/src/client/index.ts:588`），`ui-plugin-manager` 官方写法 `ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, … }), ...)`（`packages/client/ui-plugin-manager/src/client/index.ts:98`）与 dsh-ops 的 `ctx.effect(() => ctx.locale.register(...), '...')` 同构。

---

## 4. remote / typert 远端（U-07、U-08、U-09、U-21）

| 编号 | dsh-ops 依赖点（现行位置） | v0.3.0 事实与证据 | 结论 |
| --- | --- | --- | --- |
| U-07 | `const remote = ctx.get('remote'); await remote.$mount(RUNTIME_REMOTE)`（`src/client/index.tsx:28,32`；本地最小接口 `RemoteHost.$mount(remote): Promise<unknown>`，`:10-13`） | `remote` 网关仍提供 `$mount`：`async $mount(contribution: TypertRemoteContribution): ReturnType<TypertClientRemote['$mount']>`（`packages/api/gateway/src/client/index.ts:216`，返回 `async () => {...}`，即 `Promise<TypertDisposer>`）；实现按 `descriptor.namespace` 分组安装（`:256-282`）。协议层签名 `$mount(contribution): Promise<TypertDisposer>`（`packages/typert/protocol/src/types.ts:626`，同 `宿主API对照表.md` A-21） | **存在（兼容）**：`Promise<TypertDisposer>` 可赋给 `Promise<unknown>` |
| U-08 | `ctx.get('remote.opsSettings') ?? ctx.get('remote.dsh-ops')`（`src/client/index.tsx:39-40`） | `remote.<namespace>` 子键机制未变：`function remoteServiceKey(namespace) { return \`remote.${namespace}\` }`（`packages/api/gateway/src/client/index.ts:767-769`）；新命名空间以一个名为 `remote.<namespace>` 的 plugin 提供（`createNamespace`：`this.ownerCtx.plugin({ name: remoteServiceKey(name), apply: ... })`，`:369-381`），因此 `ctx.get('remote.opsSettings')` 能取到 | **存在（兼容）**：首选键 `opsSettings` 成立。回退键 `remote.dsh-ops` 只有在该命名空间确实被挂载时才存在；dsh-ops 贡献的命名空间是 `opsSettings`，故回退键恒 `undefined`（§7 R-06） |
| U-09 | `ctx.inject(['remote.pluginManager'], inner => { const installer = inner.get('remote.pluginManager') as PluginInstaller })`（`src/client/index.tsx:64-70`）+ 本地接口 `PluginInstaller`（`src/client/detail.tsx:24-30`：`listPlugins()` / `installBundle(spec, options?)` / `inspect?(spec)`） | ① 服务键 `remote.pluginManager` 仍在，官方浏览器半边把它写进 `inject`：`export const inject = ['slots', 'locale', 'remote', 'remote.pluginManager', ...]`（`packages/client/ui-plugin-manager/src/client/index.ts:89`），并直接调用 `ctx.remote.pluginManager.*`（`packages/client/ui-plugin-manager/src/client/manager-store.ts:855,871,884,892,975,1065,1168-1169,1313,1347`）。② **`PluginInstaller` 不是上游类型**：全树零命中（`rg -n "PluginInstaller" $root` → 0 条），上游 host 侧类是 `PluginManager`（`super(ctx, 'pluginManager')`，`packages/boot/plugin-manager/src/index.ts:381`）。③ 三个方法在 host 侧仍是 `@Remote`：`@Remote async listPlugins(): Promise<PluginInfo[]>`（`:498-499`）、`@Remote async inspect(spec: string, options?: InspectOptions, signal?: AbortSignal): Promise<PluginSpecInspection>`（`:677-678`）、`@Remote installBundle(spec: string, options?: InstallBundleOptions): Promise<ChangeResult>`（`:1047-1048`） | **存在（需对齐调用形状）**：服务与三个方法都在；dsh-ops 的本地接口与它们同名同义。但**客户端网关按声明参数个数严格校验**（见 §4.1），`inspect(spec)` 单参调用会抛（§7 R-03） |
| U-21 | `RuntimeRemote` 消费（`src/client/runtime.ts`；契约 `src/settings/runtime-contract.ts`）——页面通过挂载后的远端对象调 `snapshot`/`plan`/`select`/`execute`/`applyDefaultPreset`/`wizard*` | 机制面不变：dsh-ops 自己 `ctx.provide('opsSettings')` + `ctx.typert.register(...)`（host 半边），浏览器半边 `$mount` 后按 `remote.<namespace>` 取回可调用对象；网关按 `descriptor.namespace/method` 组 endpoint（`packages/api/gateway/src/client/index.ts:771-773`），并按 `descriptor.parameters` 把实参映射到 wire 名（`:537-542`）。`TypertContribution` 形状见 `宿主API对照表.md` C-06（本表未重复核对） | **存在（兼容）**：dsh-ops 自有契约，v0.3.0 机制未变；唯一约束是调用参数个数与声明一致（§4.1） |

### 4.1 远端调用形状：v0.3.0 的严格参数个数校验（本表新发现）

网关在把调用转成 wire 参数前做精确计数校验：

```
packages/api/gateway/src/client/index.ts:510-519
    const expected = descriptor.parameters.length - (projection?.parameterIndex === undefined ? 0 : 1)
    const hasCallerSignal = descriptor.cancellation !== undefined && values.length === expected + 1
    if (values.length !== expected && !hasCallerSignal) {
      ...
      throw new Error(`client api: ${endpoint} expected ${contract}, got ${String(values.length)}`)
```

官方浏览器半边因此**把可选参数也显式传满**：`inspect(spec, { registry }, controller.signal)`（`manager-store.ts:1313`）、`listBundles({})`（`:1168`）、`installBundle(spec, {...})`（`:1347`）、`listVersions(packageName, {})`（`:975`）。对照 dsh-ops：

| dsh-ops 调用（`src/client/detail.tsx`） | 声明参数表 | 计数结果 |
| --- | --- | --- |
| `plugins.listPlugins()`（`:238`、`src/client/row-settings.tsx:29`） | `listPlugins()`（0 参） | 命中 |
| `plugins.installBundle(PWSH7, {})`（`:247`） | `installBundle(spec, options?)`（2 参） | 命中 |
| `plugins.inspect(PWSH7)`（`:227`） | `inspect(spec, options?, signal?)`（3 参） | **不命中** → 网关抛 `client api: pluginManager/inspect expected 3 argument(s), got 1` |

dsh-ops 的 `inspect` 被 `try/catch` 兜住，失败会退化为「计划未知」文案（`:230` `catch { setPwshPlan({ reason: t('pwsh7PlanUnknown') }) }`），所以是**功能降级**而非崩溃。列为 §7 R-03。

### 4.2 远端返回值形状的二次发现

| dsh-ops 读取 | v0.3.0 事实 | 影响 |
| --- | --- | --- |
| `inspect` 结果取 `status`/`version`/`reason`（`detail.tsx:227-229`） | `PluginSpecInspection` 仍是 `{ status: 'accepted', …, version?, … } \| { status: 'refused', problem, reason, registries? }`（`packages/boot/plugin-manager/src/types.ts:259-281`） | 兼容 |
| `installBundle` 结果取 `application`（`detail.tsx:247-248`） | `ChangeResult.application: 'applied' \| 'restart-required' \| 'overridden' \| 'failed' \| 'cancelled'`（`types.ts:176`） | 兼容 |
| `installBundle` 失败取 `result.reason ?? result.error?.message ?? result.message`（`detail.tsx:250`） | `ChangeResult` 无 `reason`、无 `message`；`error?: ManagementError` 只有 `code`/`diagnostic`/`incompatible`/`platforms`，**无 `message`**（`types.ts:173-201`、`:38-45`） | 失败文案链路全部落空 → 显示空串（§7 R-04） |
| `listPlugins` 行取 `moduleName` / `version`（`detail.tsx:42-45`） | `PluginInfo = PluginInventoryEntry & ({patchId} \| {readOnlyReason})`，`PluginInventoryEntry` 字段为 `entryId`/`moduleName`/`meta?`/`enabled`/`fiberPhase`/`diagnostic?`——**无 `version`**（`packages/host/plugin-inventory/src/types.ts:17-28`；`packages/boot/plugin-manager/src/types.ts:57`） | 伴生包「present」判定仍成立，版本号永远读不到（§7 R-05） |

---

## 5. Switch 原生控件（U-17、U-18）

| 编号 | dsh-ops 依赖点（现行位置） | v0.3.0 事实与证据 | 结论 |
| --- | --- | --- | --- |
| U-17 | `export { Switch } from '@deepseek-ai/dsh-client-ui-primitives'`（`src/adapter/dsh/browser.ts:11`，`src/` 里唯一对 DSH 包的值导入） | 仍从该包导出：`export { Switch } from './Switch.tsx'`（`packages/client/ui-primitives/src/client/index.ts:33`）；实现 `export function Switch({ checked, onChange, label, disabled = false, title, className, autoFocus, describedBy }: {...})`（`packages/client/ui-primitives/src/client/Switch.tsx:20-31`）。包仍是真实包且声明了浏览器半边：`"dsh": { "client": { "platform": "web", "inject": [], "immediately": true } }`（`packages/client/ui-primitives/package.json`）；`"."` 与 `"./client"` 的 types 均指向 `./lib/types/client/index.d.ts` | **存在（兼容）** |
| U-18 | 本地最小契约 `declare module '@deepseek-ai/dsh-client-ui-primitives' { interface SwitchProps {...}; function Switch(...) }`（`src/adapter/dsh/primitives.d.ts:11-21`），props `{ checked, label, disabled?, title?, onChange }` | props 契约是**超集**，逐字段：`checked: boolean` ✔、`label: string`（必填，无默认——`Switch.tsx:1-2` 注释「`label` is required and has no default」）✔、`onChange: (next: boolean) => void`（`Switch.tsx:22`；dsh-ops 声明为方法简写 `onChange(checked: boolean): void`，赋值兼容）✔、`disabled?: boolean` ✔、`title?: string \| undefined`（`Switch.tsx:25`，与 dsh-ops 的 `title?: string` 在 `exactOptionalPropertyTypes` 下**方向相反**：宿主接受 `undefined`，dsh-ops 声明不接受）✔；新增可选 `className?`/`autoFocus?`/`describedBy?`（`:28,29,30`） | **存在（签名放宽）**：dsh-ops 本地声明是宿主的真子集，`{checked,label,disabled?,title?,onChange}` 调用完全合法。`title?: string` 若要严格对齐可写成 `title?: string \| undefined`（可选项，非阻塞，§7 R-09） |

**补充事实**：`ui-primitives` 的样式是 `staticLinked`（`docs/upgrade-guide/v0.2.2-rc.2/client-module-metadata/guide.md`：「Styles of `staticLinked` libraries, including `dsh-client-ui-primitives` and `dsh-client-ui-dockkit`, leave the Web shell's CSS file」），CSS Modules 类名格式也已从 `_<local>_<hash>` 改为 `<hash>_<local>`——只影响按类名选择器写测试/CSS 的地方，不影响 dsh-ops 的 `Switch` 用法。

---

## 6. 插件页 props 契约（U-13、U-14、U-15、U-16）

| 编号 | dsh-ops 依赖点（现行位置） | v0.3.0 事实与证据 | 结论 |
| --- | --- | --- | --- |
| U-13 | `SettingsProps = PluginConfigViewProps & { t: Translator }`（`src/client/forms.tsx:2,5`）；组件读 `props.view === 'summary'`（`src/client/index.tsx:94`） | 类型仍导出（`packages/client/ui-plugin-manager/src/client/index.ts:70-73` 从 `./slot-contract.ts` 转出；dsh-ops 的导入子路径 `@deepseek-ai/dsh-client-ui-plugin-manager/client` 仍映射到 `./lib/types/client/index.d.ts`，见该包 `package.json` 的 `exports`）。字段：`readonly view: 'summary' \| 'page'`、`readonly form?: ConfigPageForm \| undefined`（`packages/client/ui-plugin-manager/src/client/slot-contract.ts:26-32`） | **存在（兼容）**：`'summary' \| 'page'` 与 dsh-ops 的分支判断一致 |
| U-14 | `useEditor(form: ConfigPageForm \| undefined, ...)`，读写 `form.state.value` / `.revision` / `.status === 'ready'` / `.writable !== false` / `form.mutate(ops, revision)`（`src/client/forms.tsx:15-40`） | `ConfigPageForm = { readonly state: ConfigFormSnapshot<Record<string, unknown>>; readonly mutate: ConfigForm<Record<string, unknown>>['mutate'] }`（`slot-contract.ts:202-208`）；`ConfigFormSnapshot` 字段 `status: 'loading' \| 'ready' \| 'unavailable'`、`value: T \| undefined`、`base`、`user`、`revision: number \| undefined`、`writable: boolean`（`packages/client/ui-settings/src/client/config-form-types.ts:8-31`）；`mutate(ops: readonly SettingsPathOpView[], expectedRevision?: number): Promise<boolean>`（`:55`） | **存在（兼容）**：dsh-ops 用到的六个读点与一个写点全部命中，「`mode` 字段已消失、只剩 writable」的既有注释也仍然成立 |
| U-15 | `PluginDetailProps` → `hasStatus(subject)` / `DiagnosticsSection(props)`：`subject.kind`（`'item' \| 'bundle' \| 'row'`）、`subject.pkg.name`、`subject.pkg.enabled`、`subject.row.rowId`、`subject.row.enabled`（`src/client/detail.tsx:9,137-143,151-155`） | `PluginDetailProps = { readonly subject: PluginsSubject }`（`slot-contract.ts:68-72`）；`PluginsSubject` 三支联合不变（`:62-66`）；`PluginRowRef = { rowId, moduleName, enabled }`（`:34-42`）；`PluginPackageRef = { name, version?, installed, availability, official, enabled, rows }`（`:44-60`） | **存在（兼容）**：dsh-ops 读的 5 个字段全在；包引用新增 `availability`/`official`（可选读，不影响） |
| U-16 | `RowSettings` / `RowForm` 组合：`RowForm(props: SettingsProps & { Switch: SwitchBinding; pwsh7Installed?: boolean; executor: ExecutorSurface })`（`src/client/row-form.tsx:19-32`）、`RowSettings` 绑定原生 `Switch`（`src/client/row-settings.tsx:17`） | 这两个都是 dsh-ops 自有组件（非宿主契约），宿主侧支撑面未变：`PluginConfigViewProps` 见 U-13，`Switch` 见 §5；`locale` 声明合成 `t` 座位（`packages/client/ui-slots/src/client/index.ts:884-890`） | **存在（兼容）**：自有组合无需对齐 |

**补充事实**：`plugins.row.config`/`plugins.detail.section` 的 owner props 在 v0.3.0 分别是 `PluginConfigViewProps`/`PluginDetailProps`（`slot-contract.ts:180,198`），与 dsh-ops 的组件签名一致；`plugins.detail.section` 的条目「每次都以页面 `subject` 渲染、对无话可说的 subject 返回 null」的约定（`docs/cookbook/adding-a-settings-card.md:46`）与 dsh-ops 的 `hasStatus` + `return null` 写法同构。

---

## 7. 风险项清单（需改项 + 二次发现）

级别：**高**＝不改就跑不通/类型不过；**中**＝功能降级或需人工确认；**低**＝建议对齐/记录在案。

| 编号 | 级别 | 项 | dsh-ops 依赖点 | v0.3.0 事实 | 证据 |
| --- | --- | --- | --- | --- | --- |
| R-01 | **高** | **React 18 → 19**：浏览器半边要求 `react`/`react-dom` `^19.3.1`、`@types/react`/`@types/react-dom` `~19.3`；dsh-ops 仍钉 18.3.1 | `package.json:268`（`@types/react` 18.3.1）、`:272`（`react` 18.3.1）、`:273`（`react-dom` 18.3.1） | 升级指南的 Migration 第 1 条逐字要求改这四项，并要求构建里把 `react`/`react/jsx-runtime`/`react-dom`/`react-dom/client` 保持 external；同时列出 React 19 移除的 API（`createRoot` 渲染、`act` 从 `react` 导入、ref 从 props 读、函数组件 props 用默认参数、`JSX.Element`→`React.JSX.Element`、`useRef<T>()`→`useRef<T>(undefined)`） | `docs/upgrade-guide/v0.2.3-alpha.2/react-19-client-runtime/guide.md`（Change + Migration 1-4） |
| R-02 | **中** | **类型依赖版本面仍钉 0.2.3-alpha.2**：客户端类型包（`ui-slots`/`ui-plugin-manager`/`ui-renderer`/`ui-settings`/`locale`）在 dsh-ops 里是 `0.2.3-alpha.2`，与 v0.3.0-alpha.1 的类型不在同一版本线上；`engines.dsh` 上界也不含 0.3.0 | `package.json:238-244`；`package.json` 的 `engines.dsh = ">=0.2.2-rc.1 <0.2.3-0 \|\| 0.2.3-alpha.2"` | 本表所有类型结论都基于 v0.3.0-alpha.1 源码，而 dsh-ops 编译时吃的是 0.2.3-alpha.2 的 d.ts；升级到 0.3.0 需要同步抬这 5 个 pin 与 `engines.dsh` 下界/上界（`engines.dsh` 属 `dsh-plugin.json`/`package.json` 清单面，TASK-0012 范围，此处只记录耦合） | `package.json:238-244`；`宿主API对照表.md` §5 的 `$root` 路径约定 |
| R-03 | **中** | **`inspect(spec)` 单参调用会被网关拒绝** | `src/client/detail.tsx:227`（`plugins.inspect(PWSH7)`） | 网关按声明参数个数精确校验，`inspect` 声明 3 参，`got 1` 直接抛 `client api: pluginManager/inspect expected 3 argument(s), got 1`；官方调用传满 3 参（`inspect(spec, { registry }, signal)`）。dsh-ops 有 `catch`，降级为「计划未知」 | `packages/api/gateway/src/client/index.ts:510-519`；`packages/client/ui-plugin-manager/src/client/manager-store.ts:1313`；`packages/boot/plugin-manager/src/index.ts:677-678` |
| R-04 | **中** | **伴生包安装失败文案无处可取**：`result.reason` / `result.message` / `result.error.message` 在 v0.3.0 都不存在 | `src/client/detail.tsx:247,250` | `ChangeResult` 失败时提供 `application: 'failed'`、`stage`、`target`、`error?: ManagementError`、`warnings?`；`ManagementError` 只有 `code`/`diagnostic`/`incompatible`/`platforms`，没有 `message`。等价的可用串是 `error.code` 与 `error.diagnostic` | `packages/boot/plugin-manager/src/types.ts:173-201`、`:38-45` |
| R-05 | **低** | **`listPlugins` 行没有 `version`**：伴生包卡片永远显示不出已装版本 | `src/client/detail.tsx:42-45`（`row.version`）、`src/client/detail.tsx:238` | `PluginInventoryEntry` 字段是 `entryId`/`moduleName`/`meta?`/`enabled`/`fiberPhase`/`diagnostic?`；`PluginInfo` 只追加 `patchId` 或 `readOnlyReason`。`moduleName` 仍在，「present/absent」判定不受影响 | `packages/host/plugin-inventory/src/types.ts:17-28`；`packages/boot/plugin-manager/src/types.ts:57` |
| R-06 | **低** | **回退键 `remote.dsh-ops` 是死代码**：v0.3.0 只按贡献里声明的 namespace 建 `remote.<namespace>`，dsh-ops 的 namespace 是 `opsSettings`；另外网关会拒绝与既有 `remote` 服务/已挂命名空间冲突的 namespace | `src/client/index.tsx:39-40` | `remoteServiceKey(namespace)`（`packages/api/gateway/src/client/index.ts:767-769`）+ `createNamespace` 用 `remote.<name>` 作为 plugin 名（`:369-381`）+ 冲突校验（`:308-320`：`namespace … conflicts with the Remote service` / `conflicts with an existing Remote namespace`）。连字符 namespace 本身合法：`TYPERT_REMOTE_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/`（`packages/typert/protocol/src/index.ts:24-33`） | 同上 |
| R-07 | **低** | **手写 `<style>` 注入不再被宿主回收**：禁用/热替换 dsh-ops 后样式残留到刷新 | `src/client/index.tsx:85-89` | 「Modules no longer removes」earlier-preset bundles 的 `<style data-plugin>`；官方路径是构建产物 `meta.stylesheets` 交给渲染器安装（`style[data-plugin][data-path]`） | `docs/upgrade-guide/v0.2.2-rc.2/client-module-metadata/guide.md`；`packages/client/modules/src/client/manifest.ts:9-15` |
| R-08 | **低** | **locale 类型增强用了根说明符**：官方一致写法是 `/client` 子路径 | `src/client/locales.ts:228`（`declare module '@deepseek-ai/dsh-client-ui-slots'`） | 两者解析到同一个 d.ts（`packages/client/ui-slots/package.json` 的 `exports["."]` 与 `exports["./client"]` 的 `types` 同值），当前等价；但若上游将来把根出口拆开，增强会静默失配。官方样例统一用 `/client` | `packages/client/ui-primitives/package.json`/`ui-slots/package.json` 的 `exports`；`packages/client/ui-plugin-manager/src/client/index.ts:75-80`；`packages/client/ui-action-cards/src/client/registry.ts:4` |
| R-09 | **低** | **`Switch` 本地声明的 `title?: string` 在 `exactOptionalPropertyTypes` 下偏窄** | `src/adapter/dsh/primitives.d.ts:17` | 宿主实现是 `title?: string \| undefined`（显式允许 `undefined`，注释说明这是为 `exactOptionalPropertyTypes` 下转发可选类名/标题而写）；`className?`/`describedBy?` 同样带 `\| undefined` | `packages/client/ui-primitives/src/client/Switch.tsx:20-31` |
| R-10 | **低** | **未使用 `remoteAccess` 门控**：官方浏览器半边把 `remote.pluginManager` 调用包在 `ctx.remoteAccess.whenAccess(action, callback)` 里，dsh-ops 直接调用 | `src/client/index.tsx:64-70`、`src/client/detail.tsx:227,238,247` | 机制本身允许直接调用：`remoteAccess` 的每个回答只是布尔提示（「Every answer is a boolean: true for the owner, false without a snapshot or after a non-owner stream fails; **the Host enforces every call regardless**」，`packages/api/remote-access/src/client/index.ts:9-11`），host 侧对 `pluginManager/*` 端点做 owner-only 校验（`packages/experimental/liveshare/src/endpoint-classification.ts:171`）。缺的只是「访问被撤回」的 UI 信号 | 同上；`packages/client/ui-plugin-manager/src/client/index.ts:110`（`ctx.remoteAccess.whenAccess('pluginManager/listBundles', function* () {...})`） |
| R-11 | **低** | **`PluginInstaller` 无法从上游导入**：上游只有宿主侧 `PluginManager` 类与生成的 `@deepseek-ai/dsh-plugin-manager/remote` 模型（构建产物，src 中不存在） | `src/client/detail.tsx:24-30` | dsh-ops 的本地子集接口可以继续用（三个方法名与 host `@Remote` 一致）；如果要换成上游类型，只能引 `PluginManager` 类型或 `@deepseek-ai/dsh-plugin-manager/remote`（后者是 `lib/typert.remote-client.d.ts`，源码树里只有 `exports` 声明） | `packages/boot/plugin-manager/package.json`（`"./remote"` → `lib/typert.remote-client.d.ts`）；`packages/boot/plugin-manager/src/index.ts:498-499,677-678,1047-1048` |

### 7.1 一句话优先级建议（不含实现方案）

1. R-01（React 19）与 R-02（0.2.3-alpha.2 类型 pin）是升级到 0.3.0 的**门槛**，且二者相互耦合（React 19 的类型要求通过客户端类型包传导）。
2. R-03/R-04/R-05 都在「伴生包安装/巡检」这条 UI 链上，属于**同一处改动面**，建议一并处理。
3. R-06 ~ R-11 是可选对齐项，不改也能工作，但会在禁用/热替换、locale 类型增强、`Switch` 严格可选属性这三处留下隐患。

---

## 8. 复核用命令（全部只读，可复现）

```powershell
# 0) 解压到系统临时目录（Expand-Archive 对本包很慢，tar.exe 约 20s；产物不在任何仓库内）
$ui = "$env:TEMP\dsh-v030-ui"; New-Item -ItemType Directory -Path $ui -Force | Out-Null
tar.exe -xf 'D:\DSH-Files-v2\02-DSH开发\历代dsh源码\deepseek-harness-dsh-v0.3.0-alpha.1.zip' -C $ui
$root = "$ui\deepseek-harness-dsh-v0.3.0-alpha.1"
(Get-ChildItem $root -Recurse -File | Measure-Object).Count   # 26051

# 1) 客户端模块契约（name/inject/apply 的官方浏览器半边形状）
rg -n "^export (const|async function|function) (name|inject|apply|reusable)" "$root\packages\client" -g 'index.ts' -g 'index.tsx'
rg -n "browser face exports no .Config|apply\(ctx, config" "$root\packages\client\modules\README.md"
rg -n "a module that exports no plugin|did not export the bootstrap module face" "$root\packages\client\modules\README.md" "$root\packages\client\modules\src\index.ts"
rg -n -A6 "export interface WebBootEntry" "$root\packages\client\modules\src\client\manifest.ts"

# 2) slots 插槽名与描述符
rg -n "plugins\.row\.config|plugins\.detail\.section" "$root\packages\client\ui-plugin-manager\src"
rg -n "type BaseOptions|kind: 'keyed'; scope: 'root'; owner: PluginConfigViewProps|owner: PluginDetailProps" "$root\packages\client\ui-plugin-manager\src\client\slot-contract.ts" "$root\packages\client\ui-slots\src\client\index.ts"
rg -n -A2 "  inject\(key" "$root\packages\client\ui-renderer\src\client\registry.ts"
rg -n "type SlotInjectionEffect" "$root\packages\client\ui-renderer\src\client\registry.ts"

# 3) locale
rg -n "LocaleNamespaceMap|TranslateNS" "$root\packages\client\ui-slots\src\client\index.ts" "$root\packages\client\locale\src\client\index.ts"
rg -n -B4 -A6 "register<N extends Extract<keyof LocaleNamespaceMap" "$root\packages\client\locale\src\client\index.ts"
rg -n "LOCALE_IDS|BuiltInLocaleId" "$root\packages\client\locale\src\locale-settings.ts"
Get-Content "$root\packages\client\ui-slots\package.json" | Select-String -Pattern 'exports' -Context 0,14

# 4) remote / typert
rg -n -F '$mount' "$root\packages\api\gateway\src\client\index.ts"
rg -n -A4 "function remoteServiceKey" "$root\packages\api\gateway\src\client\index.ts"
rg -n -A10 "  private async createNamespace" "$root\packages\api\gateway\src\client\index.ts"
rg -n -A10 "  private prepareInvocation" "$root\packages\api\gateway\src\client\index.ts"   # 参数个数校验 :510-519
rg -n "remote\.pluginManager" "$root\packages\client\ui-plugin-manager\src\client"
rg -n -B2 "async listPlugins|async inspect\(|installBundle\(spec" "$root\packages\boot\plugin-manager\src\index.ts"
rg -n -A24 "export interface ChangeResult" "$root\packages\boot\plugin-manager\src\types.ts"
rg -n -A16 "export interface ManagementError" "$root\packages\boot\plugin-manager\src\types.ts"
rg -n -A14 "export interface PluginInventoryEntry" "$root\packages\host\plugin-inventory\src\types.ts"
rg -n "PluginInstaller" $root   # 期望 0 命中：上游无同名导出

# 5) Switch
rg -n "Switch" "$root\packages\client\ui-primitives\src\client\index.ts"
Get-Content "$root\packages\client\ui-primitives\src\client\Switch.tsx"

# 6) 插件页 props
rg -n "PluginConfigViewProps|PluginDetailProps|ConfigPageForm|PluginRowRef|PluginPackageRef|PluginsSubject" "$root\packages\client\ui-plugin-manager\src\client\slot-contract.ts"
rg -n -A28 "export interface ConfigFormSnapshot" "$root\packages\client\ui-settings\src\client\config-form-types.ts"

# 7) 升级指南（React 19 / 客户端模块元数据 / 包样式隔离）
Get-ChildItem "$root\docs\upgrade-guide" -Directory | Select-Object -ExpandProperty Name
Get-Content "$root\docs\upgrade-guide\v0.2.3-alpha.2\react-19-client-runtime\guide.md"
Get-Content "$root\docs\upgrade-guide\v0.2.2-rc.2\client-module-metadata\guide.md"
```

---

## 9. 只读性自查

- dsh-ops 侧只读：用 `read`/`Select-String` 查看 `src/client/**`、`src/adapter/dsh/**`、`package.json`、`依赖面地图.md`、`宿主API对照表.md`；**未执行** `npm run build` / `npm run build:ptc` / `node test/run.mjs`，未改任何 `src/` 文件，未推送，未合并。
- 本任务唯一的文件变更是本表 `客户端UI面对照表.md`（`git status` 可验证）。
- zip 原文件只读打开；解压产物只落在 `$env:TEMP\dsh-v030-ui`（系统临时目录），不在 worktree 内。
- 首次尝试用 `Expand-Archive` 解压过慢（约 7000/26051 文件后中止并清理），改为 `tar.exe -xf` 重解压得 26051 个文件；两次落点都在系统临时目录。
- 所有 `packages/...`、`vendor/...`、`docs/...` 引用相对 `$root`；dsh-ops 侧行号为当前 HEAD（`ada3fb06`）行号，与 `依赖面地图.md` 记录的旧行号可能有偏移（`src/client/index.tsx` 由 96 行变 110 行），判断以本表行号为准。
