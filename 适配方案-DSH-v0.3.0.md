# dsh-ops 适配 DSH v0.3.0-alpha.1 方案

> **方案版本**：v1.0（TASK-0014 落盘版）
> **编制日期**：2026-12-12
> **适用宿主版本**：DSH v0.3.0-alpha.1
> **事实底座（六份分析报告，均位于本仓库根目录）**：`依赖面地图.md`、`包级对照表.md`、`宿主API对照表.md`、`升级迁移清单.md`、`客户端UI面对照表.md`、`插件契约对照表.md`
> **核对说明**：正文中带证据编号的声明已按第 9 节抽样核对；本方案不修改任何源码，只描述改动点。

## 0. 事实底座与核心判断

六份分析报告构成事实底座：

| 报告 | 覆盖面 | 关键数字 |
| --- | --- | --- |
| 依赖面地图.md | dsh-ops 对宿主的全部依赖点 | 209 个依赖点，唯一运行期值导入是 Switch |
| 包级对照表.md | 49 个 npm 包在 v0.3.0 的存在性 | 46 存在 / 2 改名 / 1 消失 |
| 宿主API对照表.md | 24 服务 + 17 事件 + 16 ctx 成员 | 7 个风险项（R-01 至 R-07） |
| 升级迁移清单.md | 0.2.3-alpha.2 到 0.3.0-alpha.1 的官方指南 | 76 条迁移条目，A 类 16 / B 类 19 / C 类 41 |
| 客户端UI面对照表.md | 21 个客户端依赖点 | 11 个风险项（R-01 至 R-11） |
| 插件契约对照表.md | 清单 schema + Loader 补丁 + 版本预检 | 1 个阻断项（版本门槛） |

核心判断三条：

1. 包层面破坏极小：49 个依赖包里 46 个原样存在，2 个只是改名（dsh-tool-executor-ptc 改为 dsh-tool-registry-ptc，dsh-tool-executor-native 改为 dsh-tool-registry-native），1 个消失的 @dsh-std/manifest 本就不是 DSH 仓库内包。适配工作量不在包替换。
2. 真正的破坏集中在六个点：版本门槛、tool registry 方法面、React 19、system-prompt/assemble 签名、sessionProjections 读面搬迁、客户端动态插件包形态。其中 tool registry 是单点最大破坏源（升级迁移清单 §4.3 观察一）。
3. dsh-ops 的既有架构提供了强缓冲：src/ 里对 DSH 包的运行期值导入只有一处（Switch，依赖面地图 1.5 节），其余全部走 ctx.get 可选读取或按需动态 import，因此大部分宿主变更落在类型面而非运行期崩溃面。真正必须改运行期逻辑的只有 tool registry、system-prompt 监听器、sessionProjections 读取三处。

## 1. 适配分级与执行顺序

按「不改的后果」分五级，执行顺序即 P0 到 P4，同级内按依赖关系排序。

| 级别 | 含义 | 条目数 | 说明 |
| --- | --- | --- | --- |
| P0 阻断 | 不改则插件在 v0.3.0 上完全不加载 | 2 | 版本门槛与自检口径 |
| P1 核心 API | 不改则核心功能失效 | 6 | 运行期逻辑必须改 |
| P2 编译期与客户端 | 不改则类型不过或 UI 降级 | 6 | 依赖升级与客户端对齐 |
| P3 行为核对 | 机制同域需逐条确认 | 19 | 升级迁移清单 B 类 |
| P4 可选对齐 | 不改也能工作，但留下隐患 | 8 | 低风险清理 |

执行顺序的依赖关系：P0 必须最先（否则后续改完也无法在 v0.3.0 上验证）；P1 的 B4（包改名）应与 P2 的 C1（devDependencies 升级）同批做，因为类型导入在新包名下才解析得到；P1 的 B1（tool registry）工作量最大且独立，可与其他 P1 并行；P3 的核对应在 P1 与 P2 完成后的真实构建环境里做。

## 2. P0 阻断项（2 条）

### A1 版本门槛解锁

- 证据：插件契约对照表 R-01（阻断）。v0.3.0 的 app-boot 用 semver.satisfies 对运行时版本与 engines.dsh 完整范围做判定（includePrerelease 为 true），dsh-ops 当前范围 `>=0.2.2-rc.1 <0.2.3-0 || 0.2.3-alpha.2` 对 0.3.0-alpha.1 判定为 false，后果是 profile bundle 整层跳过、行被 disabled、安装被拒绝，且是静默跳过（stderr 一行）。
- 改动点一：package.json 的 engines.dsh 与 peerDependencies 的 @deepseek-ai/dsh 两处同值，改为覆盖 0.3.0 预发布的新范围。建议值：`>=0.2.2-rc.1 <0.3.0-0 || 0.3.0-alpha.1`（保留旧窗口兼容，同时精确纳入 0.3.0-alpha.1；后续 0.3.0 正式版发布时再放宽上界）。
- 改动点二：scripts/validate-manifest.mjs 的接受与拒绝断言矩阵（当前把 0.3.0 明确列为必须拒绝），同步改为接受 0.3.0-alpha.1、继续拒绝 0.4.0 及以上。证据：插件契约对照表 §4.3 末段。
- 改动点三（同步）：engines.node 当前为 ^22.19 或 >=24，而 v0.3.0 自身要求 ^24.22.3 或 >=26.13.1（证据：插件契约对照表 R-08）。建议收紧为与宿主一致，避免声明比宿主更宽松造成误导。
- 验证：在改动后的仓库里用 node 调 semver 对 0.3.0-alpha.1、0.2.3-alpha.2、0.2.2-rc.1、0.4.0-0 四个版本做 satisfies 断言，前三个 true、最后一个 false。

### A2 host-floor 自检口径对齐

- 证据：插件契约对照表 R-02。src/adapter/dsh/host-floor.ts 的 declaredHostFloor 只用正则取 engines.dsh 的第一个下界，assertHostFloor 只在低于下界时抛错；因此宿主拒绝加载时插件自检反而放行，用户看到的是「装了但没加载」且无插件侧诊断。
- 改动点：把 declaredHostFloor 与 assertHostFloor 改为与宿主预检同一语义——解析完整范围并做 satisfies 判定（宿主用 semver 且 includePrerelease 为 true），错误信息里写明「哪个范围不满足」与「宿主会跳过本 bundle」。
- 注意：host-floor 只在插件代码真正执行时才有机会运行，而 bundle 被跳过时插件代码根本不执行。因此本条的价值在于「行被 disabled」与「直接加载」两种形态下的诊断，以及未来宿主改动判定方式时的自我保护；它不能替代 A1。
- 验证：构造三个假运行时版本（低于下界、范围内、高于上界）单测 assertHostFloor 的三态行为。

## 3. P1 核心 API（6 条）

### B1 tool registry 方法面迁移（最大工作量）

- 证据：宿主API对照表 R-03 与升级迁移清单 §4.3 观察一。v0.3.0 的 ToolsService 公开成员只剩 register、include、get、getAll、restrict、guard、checkGuards、setRoot、setHosts、execute、names；被移除的是 schemas、definitions、executable、resolve 四个成员，以及 register 带第二参 when 的形态。schema 投影改由包级纯函数 projectToolSchema(definition, detachParameters) 提供，从 @deepseek-ai/dsh-tools/schema 导出。
- 影响面：依赖面地图 A-01 列出的 14 处 ctx.get('tools') 使用点（分布在 13 个文件：src/publication/ 的 native.ts、ptc.ts、replacements.ts、registrar.ts、providers.ts，以及 src/official-tool-hiding.ts、src/discovery/controller.ts、src/integration/diagnostics.ts、src/kernel/result-storage.ts、src/legacy/host.ts、src/projections/native/runtime.ts、src/session-shells.ts、src/shells/job-wait-guidance.ts）。
- 迁移设计：
  1. 凡调用 schemas() 取全量 schema 的地方，改为 getAll() 取定义列表，再对每个定义调用 projectToolSchema 得到投影。
  2. 凡调用 definitions() 的地方，改为 getAll()。
  3. 凡调用 executable(name) 判断可执行性的地方，改为 get(name) 后按定义的存在性与 guard 结果判断。
  4. 凡调用 resolve 的地方，改为 get(name) 加 restrict 与 guard 的组合判定；若 resolve 承担的是「按 agent 作用域解析可见集」职责，则改用 restrict 的返回面配合 agent 作用域自行过滤。
  5. register 调用若传了第二参 when，改为单参 register，时机控制改由宿主的工具注册生命周期或插件自己的 fiber 生命周期承担。
  6. 可见面控制（official-tool-hiding 与 publication 的替换表）改为监听 tools/change 事件后用 getAll 对账，而不是依赖已消失的 resolve 快照。
- 验证：为每个迁移点补一条「撤掉迁移即失败」的断言；重点覆盖「隐藏官方 read 工具后模型看不到该工具」这条既有行为（对应 test/native-guidance.test.mjs 的时序断言）。

### B2 system-prompt/assemble 三参数签名

- 证据：宿主API对照表 R-05。v0.3.0 的监听器签名是 (assembly, context, next)，装配结果类型为 PromptPresentation；按两参写法注册的监听器会把 context 当作 next 调用。
- 影响面：依赖面地图 A-51 的 5 处监听（src/publication/native.ts、src/publication/ptc.ts、src/publication/replacements.ts、src/discovery/controller.ts、src/official-tool-hiding.ts）。
- 迁移设计：五处监听器统一改为三参形态，中间的 context 参数按需读取（AssembleContext 提供 agent 与 session 上下文），next 保持末位。
- 验证：单测断言监听器收到的第二参是 context 对象而非函数；端到端跑一次系统提示装配确认区段顺序不变。

### B3 sessionProjections 读面搬迁到 sessionData

- 证据：升级迁移清单 session-state-map（A 类）与 session-projection-stopped-units（A 类）；宿主API对照表 A-15。v0.3.0 把注册的 Session 状态从投影注册表迁入 ctx.sessionData，evaluateState 与投影 checkpoint 系列被删除；stateOf 的旧两参读法在新版仍存在但语义归属变化。
- 影响面：src/consumer/identity.ts 的预设身份三段回退链（composedPreset 到 sessionProjections.stateOf 到 session.header.agentPreset），即依赖面地图 P-13 与 P-14。
- 迁移设计：第二段回退改为优先读 ctx.get('sessionData') 的状态读取面（按 session-state-map 指南的 register 返回 SessionStateHandle 与 stateOf 读法），保留 sessionProjections.stateOf 作为兼容回退；三段回退的顺序与空值语义保持不变。
- 验证：单测覆盖「有预设注册表」「只有 sessionData」「两者皆无」三种宿主形态下的身份判定结果。

### B4 包改名对齐

- 证据：包级对照表 §5.1 与 §5.2；升级迁移清单 tool-registry-roots。dsh-tool-executor-ptc 改为 dsh-tool-registry-ptc，dsh-tool-executor-native 改为 dsh-tool-registry-native，Loader 行名同步改为 tool-registry-ptc 与 tool-registry-native，插件名同步改为 ptc-tool-registry 与 native-tool-registry，配置字段不变。
- 影响面：package.json 的 devDependencies 两项（依赖面地图 N-14 与 N-33）；若 cordis.patch.yml 或预设片段里点名了旧行名，一并改。
- 迁移设计：改 devDependencies 名称与版本到 0.3.0-alpha.1；全仓搜索 dsh-tool-executor 与旧插件名，确认除历史文档外无残留引用。
- 验证：构建通过且 typecheck 无「找不到模块」错误。

### B5 jobs.wait 增加 timeoutMs

- 证据：宿主API对照表 R-06。v0.3.0 的签名是 wait(id, timeoutMs, caller 可选, signal 可选)，timeoutMs 变为必填。
- 影响面：src/execution/monitored.ts 与 src/session-shells.ts 两处调用（依赖面地图 A-07）。
- 迁移设计：补一个明确的超时值（建议从配置读取，缺省给一个与既有行为等价的值），保持 caller 与 signal 的既有传参。
- 验证：单测断言超时后返回的 JobView 形态与超时前一致。

### B6 sandbox.prepareResultStorage 迁移到 spillStore

- 证据：宿主API对照表 R-02。v0.3.0 全树无 prepareResultStorage，结果旁路的现役服务是 spillStore（packages/spill/spill，抽象服务 SpillStore，需子类注册为 spillStore 服务）。
- 影响面：src/kernel/result-storage.ts 的两处调用（依赖面地图 A-05）。
- 迁移设计：先确认 dsh-ops 的结果缓存语义（cordis.patch.yml 的 resultCache 节）在新版由谁承担；若 spillStore 的职责覆盖，则改为向 spillStore 写入；若不覆盖，则把该路径降级为「结果缓存不可用」并在诊断里报告，不伪装成功。
- 验证：单测覆盖「宿主提供 spillStore」与「不提供」两种形态；后者的行为必须是明确降级而非静默丢数据。

## 4. P2 编译期与客户端（6 条）

### C1 devDependencies 全量升级

- 证据：插件契约对照表 R-06。31 个 @deepseek-ai/dsh- 开头的包钉在 0.2.3-alpha.2，需升到 0.3.0-alpha.1；Cordis 全家从 4.2.0-alpha.1 与 1.2.0-alpha.1 升到 alpha.4；@types/react 与 react 相关见 C2。
- 迁移设计：批量改版本号，重装依赖，跑 npm run verify 全量门禁。
- 验证：verify 全绿，或失败集与基线一致（基线本身存在环境性失败，需对比而不是要求绝对全绿）。

### C2 React 19

- 证据：客户端UI面对照表 R-01（高）；升级迁移清单 react-19-client-runtime（A 类）。浏览器半边要求 react 与 react-dom 为 ^19.3.1、@types/react 与 @types/react-dom 为 ~19.3；React 19 移除了 ReactDOM.render、findDOMNode、字符串 ref、旧版 context、函数组件 defaultProps，全局 JSX 命名空间移除，useRef 必须传参。
- 迁移设计：改四个版本号；全仓搜索已移除 API 的用法；src/client 下的组件按 19 类型编译。
- 验证：typecheck 通过；客户端构建产物在 v0.3.0 宿主里渲染一次确认无运行期报错。

### C3 客户端动态插件包形态

- 证据：升级迁移清单 client-packages-dynamic-plugins（A 类，命中面大）；客户端UI面对照表 R-08。dsh-client-ui-slots、dsh-client-ui-primitives、dsh-client-ui-dockkit 改为动态插件包，值、类型与 declare module 扩展的推荐写法都是「包名加斜杠 client」的子路径（例如 @deepseek-ai/dsh-client-ui-primitives/client）。
- 影响面：src/adapter/dsh/browser.ts 的 Switch 值导入（U-17）、src/client/locales.ts 的 declare module 增强（U-11）、package.json 的 dsh.client.inject 清单（H-31）。
- 迁移设计：Switch 的导入路径评估是否需要改为 @deepseek-ai/dsh-client-ui-primitives/client（当前根入口仍导出，但官方一致写法是 client 子路径）；locale 的 declare module 增强目标从根说明符改为 @deepseek-ai/dsh-client-ui-slots/client；dsh.client.inject 按响应式标准 props 的要求评估是否需要加入 dsh-client-ui-responsive。
- 验证：typecheck 通过；客户端插槽注册与语言包加载各跑一次冒烟。

### C4 remote 调用形状对齐

- 证据：客户端UI面对照表 R-03、R-04、R-05。v0.3.0 的客户端网关按声明参数个数严格校验；inspect 声明三参而 dsh-ops 传一参会抛错；ChangeResult 失败时无 reason 与 message 字段；listPlugins 行无 version 字段。
- 影响面：src/client/detail.tsx 的 inspect 调用、installBundle 失败文案链路、listPlugins 版本读取。
- 迁移设计：inspect 改为传满三参（spec、options 对象、signal）；失败文案改为读 error.code 与 error.diagnostic；版本号展示改为「不可得」而非读空值。
- 验证：单测断言三参调用的 wire 形状；失败路径的文案不为空串。

### C5 tuiPanels 消失处置

- 证据：宿主API对照表 R-01。v0.3.0 全树无 tuiPanels，也无 TUI 面板服务包；对应 UI 面是浏览器侧 slots 与 ui-session-panel，不是同一契约。
- 影响面：src/components/tui/index.ts（依赖面地图 A-18），以及 cordis.patch.yml 的 tui 配置节（H-28）。
- 迁移设计（需产品决策）：三选一——其一，把 TUI 组件改为浏览器侧面板（用 slots 体系重写）；其二，保留组件但在 v0.3.0 上标记为不可用并给出明确诊断；其三，直接移除该组件与配置节。方案文档记录三种选项的代价，默认推荐其二（成本最低且不伪装可用）。
- 验证：若选其二，单测断言在无 tuiPanels 服务时组件给出具名诊断且不影响其他功能。

### C6 属性直取与 inject 配套

- 证据：宿主API对照表 R-07。v0.3.0 的 ctx.tools、ctx.slots、ctx.subprocess、ctx.typert、ctx.systemPrompt、ctx.locale 属性直取必须与 inject 声明配套，未声明会抛 cannot get property 错误；ctx.get(name) 不受此限。
- 影响面：依赖面地图 A-33 至 A-38 的属性直取点。
- 迁移设计：两条路——其一，在使用点的 fiber 上补 inject 声明；其二，统一改为 ctx.get(name) 读取。推荐其二，因为 dsh-ops 的既有风格就是 ctx.get 可选读取（依赖面地图 D-07 的 service 包装），统一后行为更可预期。
- 验证：typecheck 通过；每个改写点有「服务缺失时不抛未捕获错误」的断言。

## 5. P3 行为核对（19 条）

来源：升级迁移清单 §4.2 的 B 类 19 条。这些条目机制同域但未确认命中，需要在 P1 与 P2 完成后的真实构建环境里逐条核对。核对方式统一为：读该条指南原文，对照 dsh-ops 的对应模块，给出「命中需改」或「确认不受影响」的结论，并记录依据。

必须逐条核对的 19 条：agent-creation-registry、apply-patch-default-on、bundle-row-package-selection、declarative-agent-config、deepseek-chat-import-bundle-retired、environment-protocol-1、exec-host-rename、general-settings-group-slots、message-feedback-live-sessions、office-tools-renamed-document、pi-ai-request-defaults、projection-cache-cached-snapshot-options、session-construction-data、session-data-package、session-data-service-binding、session-empty-seed、session-panel-indicator-removed、session-projection-publication、theme-standard-prop。

其中优先核对的四条（与 dsh-ops 核心面直接相关）：

1. bundle-row-package-selection：bundle 插入行的包解析来源改变，影响 dsh-ops 的「必须加载运行中宿主那一份 dsh-scope」策略（依赖面地图 D-03）。
2. office-tools-renamed-document：office_ 前缀的工具改名为 document_ 前缀，dsh-ops 的官方工具替换表按名称匹配（src/official-tool-hiding.ts 的 OFFICIAL_REPLACEMENTS），需确认表里是否含旧名。
3. cordis-emit-error-isolation 与 cordis-listener-removal-snapshot（这两条在 A 类，但核对动作与 B 类相同）：emit 聚合错误改为 AggregateError、分发中注销的监听器不再执行，影响依赖面地图 A-27 与 A-28 的事件面。
4. time-context-reminder：time-context 日志加 system-reminder 外框，影响依赖面地图 A-50 的 agent/pre-step 注入。

## 6. P4 可选对齐（8 条）

来源：客户端UI面对照表 R-06 至 R-11 与插件契约对照表 R-03 至 R-10 里的记录级条目。

1. 清理回退键 remote.dsh-ops（客户端UI面对照表 R-06，死代码）。
2. 手写 style 注入改为构建产物 meta.stylesheets 路径（R-07，避免禁用后样式残留）。
3. Switch 本地声明的 title 类型补 undefined（R-09）。
4. remote.pluginManager 调用补 remoteAccess 门控（R-10）。
5. PluginInstaller 本地接口保留但注释说明上游无同名导出（R-11）。
6. dsh-plugin.json 的 contributes.x- 开头字段在 v0.3.0 无读取方，保持现状但不再期待其生效（插件契约对照表 R-03）。
7. 评估声明 dsh.bundle.platforms（R-05，可选加固）。
8. 在 dsh-ops 文档里主动提示 compatibility.json 与 dsh plugin allow-version 的临时放行路径（R-10，用户沟通项）。

## 7. 验证策略

分四层，每层有明确的通过判据：

1. 静态层：typecheck 通过；check:size 通过（1000 行门）；validate-manifest 的断言矩阵更新后通过。
2. 单测层：npm run verify 的失败集与基线一致或更少；为 P0 与 P1 的每个改动点补「撤掉即失败」的断言。
3. 集成层：在 v0.3.0-alpha.1 宿主上做一次真实 profile 启动冒烟，确认 bundle 不再被跳过、工具可见面正确、设置页与详情页可渲染。
4. 回归层：native-guidance 的时序断言（隐藏官方 read 工具）在四个平台矩阵上稳定通过；该断言在本次适配前的 CI 里已出现过一次 darwin-x64 的偶发失败，适配后需确认其稳定性。

## 8. 工作量与风险

- 工作量分布：B1（tool registry）约占 P1 的一半；C1 与 C2 是机械性升级但涉及面广；P3 的 19 条核对是纯阅读与判断，单条成本低但总量不可忽略。
- 三个主要风险：其一，B1 的迁移若把「按 agent 作用域解析可见集」的语义简化掉，会造成工具可见面错乱，这是功能性风险最高的点；其二，C2 的 React 19 升级若客户端组件用了已移除 API，会在运行期而非编译期暴露；其三，P3 的核对若遗漏，会出现「编译通过但行为悄悄变化」的隐性回归。
- 建议的提交切分：A1 与 A2 一批（解锁验证环境）；B4 与 C1 一批（依赖与类型基线）；B1 单独一批（最大且独立）；B2、B3、B5、B6 一批；C2 至 C6 一批；P3 核对结论一批；P4 一批。每批独立可验证，符合仓库对 PR 规模的约束（单 PR 约 1000 行实现）。

## 9. 事实核对附录

### 9.1 核对方法与口径

- 核对对象：本方案正文中标注了证据编号（报告名 + 编号/章节）的声明。
- 核对方式：只读打开对应报告的目标章节，逐条比对「数字、编号、签名、路径、条目名」四类要素；源文件层面的补充核对（如 `src/adapter/dsh/host-floor.ts`、`src/capabilities/replacements.ts`）只用于确认报告已给出的结论，不重新分析 DSH 源码。
- 核对结果只有两种取值：**一致**（正文与报告相符）与**已修正**（正文与报告不符或不如报告精确，已按报告改写正文并在 9.3 记录）。
- 抽样规模：共 48 条，覆盖六份报告（按「对应报告与章节」列统计：依赖面地图 12 条、包级对照表 4 条、宿主API对照表 8 条、客户端UI面对照表 7 条、插件契约对照表 7 条、升级迁移清单 10 条；部分记录同时引用两份报告，故合计略多于 48），另有 1 条补充核对引用仓库内的两份 CI 报告。
- 写法说明：正文里的版本范围按报告原文的符号写出（`>=0.2.2-rc.1 <0.2.3-0 || 0.2.3-alpha.2`），任务书正文该处以「空格或」占位，落盘时还原为 `||`（与依赖面地图 1.4 节 N-50/N-51 的原始值一致）。
- 报告间摘录差异：客户端UI面对照表 §7 R-01 与升级迁移清单 §2.1 对同一份 `react-19-client-runtime` 指南的「React 19 已移除 API」摘录不同——R-01 记的是 createRoot 渲染、act 从 react 导入、ref 从 props 读、函数组件 props 用默认参数、JSX.Element→React.JSX.Element、useRef 传参；升级迁移清单 §2.1 要点记的是 ReactDOM.render、findDOMNode、字符串 ref、旧版 context、函数组件 defaultProps、全局 JSX 命名空间移除、useRef 必须传参。本方案正文沿用后者（与任务书原文一致），两组并存记入 V-31，两者不构成对同一事实的否定；实施时以指南原文与 typecheck 为准。

### 9.2 抽样核对记录

| 编号 | 正文声明 | 对应报告与章节 | 核对结果 |
| --- | --- | --- | --- |
| V-01 | §0 表格：依赖面地图覆盖「209 个依赖点」 | 依赖面地图「总依赖面清单」（合计 209） | 一致 |
| V-02 | §0 判断 3：src/ 里对 DSH 包的运行期值导入只有一处（Switch，1.5 节） | 依赖面地图 1.5 节末段；U-17；D-08 | 一致 |
| V-03 | B1 影响面：A-01 的 14 处 ctx.get('tools') 使用点，正文列举 12 个文件 | 依赖面地图 2.1 节 A-01（共 14 处、13 个文件，含 `src/integration/diagnostics.ts:35`） | 已修正（补入 `src/integration/diagnostics.ts`，并明确「14 处 / 13 个文件」） |
| V-04 | B2 影响面：A-51 的 5 处监听 | 依赖面地图 2.3 节 A-51（native.ts:144、ptc.ts:557、replacements.ts:263、controller.ts:264、official-tool-hiding.ts:212） | 一致 |
| V-05 | B5 影响面：A-07 的两处调用（monitored.ts 与 session-shells.ts） | 依赖面地图 2.1 节 A-07（monitored.ts:23、session-shells.ts:421） | 一致 |
| V-06 | B6 影响面：A-05 在 src/kernel/result-storage.ts 的两处调用 | 依赖面地图 2.1 节 A-05（result-storage.ts:92,130） | 一致 |
| V-07 | C5 影响面：A-18（src/components/tui/index.ts）与 H-28（cordis.patch.yml 的 tui 配置节） | 依赖面地图 2.1 节 A-18；3.2 节配置节清单 H-28（cordis.patch.yml:72-73） | 一致 |
| V-08 | C3 影响面：U-17（browser.ts 的 Switch 值导入）、U-11（locales.ts 的 declare module）、H-31（dsh.client.inject） | 依赖面地图 第 4 节 U-17/U-11；3.3 节 H-31（package.json:154-160，5 个客户端包） | 一致 |
| V-09 | C6 影响面：A-33 至 A-38 的属性直取点 | 依赖面地图 2.2 节 A-33…A-38（tools/slots/subprocess/typert/systemPrompt/locale） | 一致 |
| V-10 | B3 影响面：P-13 与 P-14 的三段回退链 | 依赖面地图 第 5 节 P-13（composedPreset → stateOf → session.header.agentPreset）、P-14 | 一致 |
| V-11 | A1 改动点一：engines.dsh 与 peerDependencies 的 @deepseek-ai/dsh 两处同值 | 依赖面地图 1.4 节 N-50/N-51（两处同值 `>=0.2.2-rc.1 <0.2.3-0 || 0.2.3-alpha.2`） | 一致 |
| V-12 | §0 表格：49 个包 46 存在 / 2 改名 / 1 消失 | 包级对照表「总体结论（先给数字）」 | 一致 |
| V-13 | §0 判断 1：两个改名包的具体新旧名；消失的 @dsh-std/manifest 本就不是 DSH 仓库内包 | 包级对照表 总体结论第 2/3 条；§5.1、§5.2、§5.3 | 一致 |
| V-14 | B4 影响面：package.json 的 devDependencies 两项（N-14 与 N-33） | 依赖面地图 1.1 节 N-14、1.2 节 N-33；包级对照表 §5.1/§5.2 | 一致 |
| V-15 | B4 证据：Loader 行名改为 tool-registry-ptc / tool-registry-native，配置字段不变 | 包级对照表 §5.1 证据 2（指南原文同时点名插件名 `native-tool-registry`/`ptc-tool-registry`） | 已修正（正文补入插件名同步改名，并补一条检索旧插件名的动作） |
| V-16 | B1 证据：ToolsService 公开成员只剩 11 个；移除 schemas/definitions/executable/resolve；projectToolSchema 自 @deepseek-ai/dsh-tools/schema 导出 | 宿主API对照表 §7 R-03（含 `packages/core/tools/src/schema.ts:647`） | 一致 |
| V-17 | B1 证据：register 带第二参 when 的形态也被移除 | 升级迁移清单 §3.2 ② 与 §2.1 tool-registry-roots 条目（`register(tool,{when})` 移除） | 一致 |
| V-18 | B2 证据：监听器签名为 (assembly, context, next)，装配结果为 PromptPresentation | 宿主API对照表 §7 R-05；§1 A-51 | 一致 |
| V-19 | B3 证据：A-15 sessionProjections 的 stateOf(session,'agentPreset') 读法仍存在 | 宿主API对照表 §1 A-15（`register`、`stateOf(session,key)`，结论「存在」） | 一致 |
| V-20 | B5 证据：wait(id, timeoutMs, caller?, signal?) 且 timeoutMs 必填 | 宿主API对照表 §7 R-06；§1 A-07 | 一致 |
| V-21 | B6 证据：全树无 prepareResultStorage，现役服务是 spillStore | 宿主API对照表 §7 R-02；§1 A-05 | 一致 |
| V-22 | C5 证据：全树无 tuiPanels，对应 UI 面是浏览器 slots 与 ui-session-panel | 宿主API对照表 §7 R-01；§1 A-18 | 一致 |
| V-23 | C6 证据：属性直取需与 inject 配套，未声明抛 cannot get property | 宿主API对照表 §7 R-07 | 一致 |
| V-24 | §0 表格：宿主API对照表覆盖 24 服务 + 17 事件 + 16 ctx 成员 | 宿主API对照表开篇口径与 §2 事件表（17 行 / 16 个事件名） | 一致 |
| V-25 | §0 表格与 §5：升级迁移清单 76 条，A 类 16 / B 类 19 / C 类 41 | 升级迁移清单 §4.1 覆盖面（76 篇）、§4.2 三组数量与明细 | 一致 |
| V-26 | §5 P3 必须逐条核对的 19 条条目名 | 升级迁移清单 §4.2 B 类 19 条列表 | 一致 |
| V-27 | §0 判断 2：tool registry 是单点最大破坏源（§4.3 观察一） | 升级迁移清单 §4.3 观察 1（tool-registry-roots 为单点最大破坏源） | 一致 |
| V-28 | B3 证据：session-state-map 与 session-projection-stopped-units 均为 A 类 | 升级迁移清单 §4.2 A 类列表；§2.4、§2.3 对应条目 | 一致 |
| V-29 | §5 优先核对第 4 条：time-context-reminder 影响 A-50 的 agent/pre-step 注入 | 升级迁移清单 §2.1 time-context-reminder 条目（A-50）；§3.8 该条 | 一致 |
| V-30 | §5 优先核对第 3 条：cordis-emit-error-isolation 与 cordis-listener-removal-snapshot 在 A 类，影响 A-27/A-28 | 升级迁移清单 §2.2 两条条目；§3.8（AggregateError、分发中注销的监听器不再执行） | 一致 |
| V-31 | C2 证据：react-19-client-runtime 为 A 类；React 19 移除 API 清单（ReactDOM.render、findDOMNode、字符串 ref、旧版 context、函数组件 defaultProps、全局 JSX 命名空间移除、useRef 必须传参） | 升级迁移清单 §2.1 react-19-client-runtime「要点」（ReactDOM.render、findDOMNode、字符串 ref、旧版 context、函数组件 defaultProps、全局 JSX 命名空间移除、useRef 必须传参）；同一指南在 客户端UI面对照表 §7 R-01 另摘为 createRoot 渲染、act 从 react 导入、ref 从 props 读、函数组件 props 用默认参数、JSX.Element→React.JSX.Element、useRef 传参 | 一致（正文与 升级迁移清单 §2.1 要点逐项相符；R-01 的差异摘录见 9.1「报告间摘录差异」） |
| V-32 | C3 证据：client-packages-dynamic-plugins 为 A 类，推荐写法为「包名/client」子路径 | 升级迁移清单 §2.1 该条；§4.3 观察 2 | 一致 |
| V-33 | §0 表格：客户端UI面对照表覆盖 21 个依赖点、11 个风险项（R-01…R-11） | 客户端UI面对照表 总体结论（19 兼容 / 2 需对齐 / 11 条风险） | 一致 |
| V-34 | C2 证据：react/react-dom 要求 ^19.3.1，@types/react 与 @types/react-dom 要求 ~19.3 | 客户端UI面对照表 §7 R-01；§1 补充事实 | 一致 |
| V-35 | C3 证据：locale 的 declare module 增强应改用 /client 子路径（R-08） | 客户端UI面对照表 §7 R-08 | 一致 |
| V-36 | C4 证据：网关按声明参数个数严格校验，inspect 一参调用会抛错（R-03） | 客户端UI面对照表 §4.1（网关校验代码片段与三参对照表）、§7 R-03 | 一致 |
| V-37 | C4 证据：ChangeResult 失败时无 reason 与 message，可用串是 code 与 diagnostic（R-04） | 客户端UI面对照表 §4.2、§7 R-04 | 一致 |
| V-38 | C4 证据：listPlugins 行无 version 字段（R-05） | 客户端UI面对照表 §4.2、§7 R-05 | 一致 |
| V-39 | §6 P4 第 1–5 项与客户端UI面对照表 R-06/R-07/R-09/R-10/R-11 的对应关系 | 客户端UI面对照表 §7 风险表；§8 结论 3（R-06…R-11 为可选对齐项） | 一致 |
| V-40 | §0 表格：插件契约对照表 1 个阻断项（版本门槛） | 插件契约对照表 §0「一句话」结论 | 一致 |
| V-41 | A1 证据：宿主用 semver.satisfies + includePrerelease 判完整范围，当前范围判 0.3.0-alpha.1 为 false，后果是静默跳过/行 disabled/安装拒绝 | 插件契约对照表 §0 版本兼容性预检行、§4.2、§4.3（含实跑输出 false） | 一致 |
| V-42 | A1 改动点二：validate-manifest.mjs 现把 0.3.0 明确列为必须拒绝 | 插件契约对照表 §4.3 末段（`scripts/validate-manifest.mjs:588-593`） | 一致 |
| V-43 | A1 改动点三：engines.node 声明 `^22.19 \|\| >=24`，宿主要求 `^24.22.3 \|\| >=26.13.1` | 插件契约对照表 §7 R-08 | 一致 |
| V-44 | A2 证据：declaredHostFloor 只取第一个下界、assertHostFloor 只在低于下界时抛错 | 插件契约对照表 §4.4、§7 R-02；补充只读核对 `src/adapter/dsh/host-floor.ts:55-67,78-81,89-97` 与描述相符 | 一致 |
| V-45 | C1 证据：31 个 @deepseek-ai/dsh-* 钉在 0.2.3-alpha.2；Cordis 由 alpha.1 升到 alpha.4 | 插件契约对照表 §7 R-06 | 一致 |
| V-46 | §6 P4 第 6/7/8 项与插件契约对照表 R-03/R-05/R-10 的对应关系 | 插件契约对照表 §7 R-03（x-* 惰性字段）、R-05（dsh.bundle.platforms）、R-10（compatibility.json 与 allow-version） | 一致 |
| V-47 | §5 优先核对第 2 条：需确认替换表里是否含 office_ 旧名 | 升级迁移清单 §2.1 office-tools-renamed-document（`src/` 内 office_ 零命中）；补充只读核对 `src/capabilities/replacements.ts` 的表项只有 read/glob/grep，不含 office_* | 一致（核对结论：替换表不含旧名，确认不受影响） |
| V-48 | §7 回归层：native-guidance 时序断言在适配前出现过一次 darwin-x64 偶发失败 | CI结果与合并-报告.md（单平台 darwin-x64 失败、分类为环境/竞态）；重跑CI与合并-报告.md（重跑通过，确认为 flaky） | 一致（补充证据，不属六份报告） |

### 9.3 已修正项明细

1. **V-03（B1 影响面文件清单）**：正文原列 12 个文件（含 `src/publication/` 5 个、`official-tool-hiding.ts`、`discovery/controller.ts`、`kernel/result-storage.ts`、`legacy/host.ts`、`projections/native/runtime.ts`、`session-shells.ts`、`shells/job-wait-guidance.ts`），漏掉 `src/integration/diagnostics.ts:35`。依据：依赖面地图 2.1 节 A-01 明确列出该点，14 处分布在 13 个文件。已改为「14 处 / 13 个文件」并把 diagnostics.ts 补入清单。
2. **V-15（B4 包改名范围）**：正文原只写包名与 Loader 行名变化。依据：包级对照表 §5.1 证据 2 引用指南原文「with plugin names `native-tool-registry` and `ptc-tool-registry` and Loader rows `tool-registry-native` and `tool-registry-ptc`. Configuration fields are unchanged.」，插件名同样改名。已补入插件名，并把「全仓搜索」的检索词从 `dsh-tool-executor` 扩为同时检索旧插件名。

除上述两处外，其余 46 条抽样核对均与报告一致，正文未作其它改动。
