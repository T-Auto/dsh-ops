# TASK-0134 W-R8 事实底座刷新与 rc.1 宿主冒烟证据

TASK-0134 · 2026-12-14 · 基线 `main @ 9c7e31fd04f4573d30f5305d5bf028a4a023e385` · 执行 worktree：
`D:\dsh-workstation\data\workstation\worktrees\TASK-0134`。

本文只记录本任务实际执行过的命令、退出码与关键输出。任务脚本、profile、宿主安装、
浏览器 user-data-dir 与证据文件都在 `D:\dsh-workstation\data\workstation\temp\TASK-0134`
的隔离目录内；没有读写生产 `DSH_HOME`、生产 profile，也没有把证据写入
`C:\Users\Nicholas023`。

## 0. 结论摘要

| # | 项 | 结果 |
|---|---|---|
| 1 | 声明面精确双版本收紧 | `engines.dsh` / DSH peer / `package-lock.json` 根两处均改为 `0.3.0-alpha.1 \|\| 0.3.0-rc.1`；`validate-manifest` 108/108、`host-metadata` 4/4、`integration-host-floor` 21/21 |
| 2 | 事实底座刷新 | `docs/host-integration.md`、`docs/宿主集成.md`、`test/EXECUTOR-COMPAT.md`、TASK-0104 系列加版本范围/历史标注；README、usage 两份、CHANGELOG 同步 |
| 3 | 真实 rc.1 宿主冒烟 | 隔离安装 `@deepseek-ai/dsh@0.3.0-rc.1`（664 包）；bundle 加载、25 项工具表含 `ops_*`、设置页渲染、worker 经宿主执行四项均取得实机证据 |
| 4 | Windows Job breakaway | rc.1 的 `JOB_OBJECT_LIMIT_BREAKAWAY_OK` 真实存在（flags `0x2800`），但 host 从不传 `CREATE_BREAKAWAY_FROM_JOB`；定向实测与正向对照均证明 OPS 的 worker/shell 子进程仍受 kill-on-close 约束，无需改码 |
| 5 | 浏览器实机（0124 N-01） | 隔离 rc.1 Web profile + headless Edge 159 实机执行：首页、插件页（列出已安装 dsh-ops）、插件详情页、OPS 设置页（12 开关/9 分组）均渲染，全程 0 控制台错误；边界见 §5 |

## 1. 声明面收紧（维护者前置决策）

维护者决策：声明面精确锁定 `0.3.0-alpha.1 || 0.3.0-rc.1` 两个版本，其余一律拒绝
（0.2.x 全部、0.3.0 正式版、未来版本），不承诺未来适配。该改动作为本任务前置改动完成。

### 1.1 改动位置

| 文件 | 旧值 | 新值 |
|---|---|---|
| `package.json` `engines.dsh` | `>=0.2.2-rc.1 <0.2.3-0 \|\| >0.2.3-0 <0.3.0-0 \|\| 0.3.0-alpha.1 \|\| 0.3.0-rc.1` | `0.3.0-alpha.1 \|\| 0.3.0-rc.1` |
| `package.json` `peerDependencies["@deepseek-ai/dsh"]` | 同上 | 同上 |
| `package-lock.json` 根 `packages[""].engines.dsh` | 同上 | 同上 |
| `package-lock.json` 根 `packages[""].peerDependencies["@deepseek-ai/dsh"]` | 同上 | 同上 |
| `scripts/validate-manifest.mjs` | 接受 0.2.2 线/0.2.3 线/alpha.1/rc.1 | 只接受 alpha.1、rc.1（含 build metadata） |
| `test/host-metadata.test.mjs` | 同上宽区间矩阵 | 同上精确矩阵；额外断言两个声明字符串逐字相等且等于精确白名单 |
| `test/integration-host-floor.test.mjs` | 0.2.2 线 + alpha.1 + rc.1 激活矩阵 | 只接受 alpha.1、rc.1；`declaredHostFloor()` 在精确白名单下不再提取下界（断言为 `undefined`），`versionBelowFloor` 仅作为通用比较工具单独测试 |

`declaredHostFloor()` 只在测试中使用，是“旧范围第一个 `>=` 下界”的兼容 helper；精确双版本
没有开放下界，因此保留函数、断言其返回 `undefined`，不把 `0.3.0-alpha.2` 之类的“高于下界”
版本误当成受支持。

### 1.2 接受/拒绝矩阵（`includePrerelease: true`）

| 版本 | 结果 |
|---|---|
| `0.3.0-alpha.1`、`0.3.0-alpha.1+build.42`、`0.3.0-rc.1`、`0.3.0-rc.1+build.7` | 接受 |
| `0.2.0-rc.2`、`0.2.1-rc.5`、`0.2.1`、`0.2.2-alpha.2`、`0.2.2-rc.0`、`0.2.2-rc.1`、`0.2.2-rc.2`、`0.2.2`、`0.2.3-alpha.1`、`0.2.3-alpha.3`、`0.2.3`、`0.2.99-beta.2` | 拒绝 |
| `0.3.0-0`、`0.3.0-alpha.0`、`0.3.0-alpha.2`、`0.3.0`、`0.3.0+build.42`、`0.3.1`、`0.4.0-0`、`0.4.0`、`1.0.0` | 拒绝 |

### 1.3 验证命令与退出码

```console
$ node scripts/validate-manifest.mjs
validate-manifest: all 108 checks passed                                   # exit 0

$ node test/run.mjs host-metadata
=== host-metadata.test.mjs (0.30s)
  ok   explicit host compatibility is consistent and bounded (0.3.0-rc.1)
  ...
dsh-ops host-metadata: all 4 checks passed                                 # exit 0

$ node test/run.mjs integration-host-floor
  ok   the manifest supplies the entire exact allowlist and no open-ended floor
  ok   semver precedence stays a comparison helper, not a support decision
  ... (21 checks)
dsh-ops integration-host-floor: all 21 checks passed                       # exit 0
```

`npm run typecheck` exit 0，`node scripts/check-file-size.mjs` exit 0（913 个代码文件，
最长 996 行），`npm run build` exit 0（12 个 browser 模块、18 个 PTC 能力声明、60 个资源）。

## 2. 事实底座刷新

### 2.1 当前事实源（双语同改）

- `docs/host-integration.md` / `docs/宿主集成.md`
  - “DSH 0.2.3-alpha.2 compatibility” 一节改为 “DSH 0.3.0-rc.1 compatibility”：精确双版本、
    rc.1 依赖树（32 个 `@deepseek-ai/dsh-*`、Cordis 4.2.0 稳定版）、rc.1 冒烟四项摘要、
    Windows Job breakaway 结论。
  - 文末“0.5 adapter 面向 …”段落同步为精确双版本，并删除“保留 0.2.2 线”的旧声明。
- `README.md` / `README.en.md`、`docs/usage.md` / `docs/使用指南.md`
  - 宿主兼容表与兼容性段落改为精确双版本，不再声称 0.2.2 线或 `0.2.3-alpha.2`。
- `test/EXECUTOR-COMPAT.md`
  - 标题与版本范围块标注：构造器/registry 契约在 `0.3.0-alpha.1` 实测、rc.1 源码逐字节相同
    （TASK-0125 §3、§6.1 第 6–8 项），并新增“rc.1 status”一节，说明 rc.1 冒烟只覆盖真实
    host 执行、不重复八套构造器探针。
- `docs/TASK-0104-T17-18-19-实测复验记录.md`、`docs/TASK-0104-T20-客户端行为核对.md`、
  `docs/TASK-0104-需改项清单与后续建议.md`
  - 顶部加“版本范围（历史记录）”块：alpha.1 运行值保留为历史证据；76 条迁移指南在
    alpha.1/rc.1 发布包中逐字节相同（TASK-0125 §5.1）；当前声明是精确双版本，不再把
    alpha.1 的旧范围当作支持声明。
- `docs/CHANGELOG.md` `## [Unreleased]` 增加中英两条：精确双版本收紧 + rc.1 事实底座/冒烟。

### 2.2 有意保留的历史文档

`docs/TASK-0113-边界版本判定矩阵.md`、`docs/TASK-0125-rc.1差异扫描.md`、
`docs/TASK-0126-rc.1全量归因报告.md`、`docs/TASK-0127-W-R1-声明矩阵测试同步证据.md`、
`docs/DSH适配后续计划.md`、`docs/release-notes/v0.5.7.md` 与旧 CHANGELOG 条目是带日期/基线的
历史记录或发布快照，不回写；当前事实源已在上文文件中刷新。

## 3. 隔离真实 rc.1 宿主冒烟

### 3.1 环境与隔离

| 项 | 值 |
|---|---|
| 宿主安装 | `temp\TASK-0134\host`，`@deepseek-ai/dsh@0.3.0-rc.1`，`npm install --no-audit --no-fund --ignore-scripts` exit 0，`added 664 packages in 4m` |
| 宿主版本 | `dsh --version` → `0.3.0-rc.1`，exit 0 |
| DSH_HOME | `temp\TASK-0134\dsh-home`（隔离；生产 profile 未读写） |
| headless profile | `dsh-home\profiles\ops\package.json`：bundles `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-headless`、`dsh-ops`；`node_modules\dsh-ops` 是指向本 worktree 的 junction |
| profile patch | 禁用 `agent-preset-registry`；`llm-pi-ai` 指向本机 mock 网关 `127.0.0.1:18942`；`agent-default-model` = mock/mock-1 |
| 模型 | 本机 OpenAI 兼容 mock 网关，不接外网、不读真实凭据；每个请求落盘 |
| Node | `v24.22.1`；宿主 `engines.node` 为 `^24.22.3 \|\| >=26.13.1`，npm 仅报 `EBADENGINE` 警告（与 TASK-0124 相同） |
| worker | `runtime/win32-x64/dsh-ops-worker.exe`，SHA-256 `1096C5FE14DE4F57FC4F3AE6387A0C0FEE6811147B3006ED23E2F58F56CF06DA`；`provenance.json` 字段 `version=0.5.7`、`target=win32-x64`、`executable=dsh-ops-worker.exe`、同哈希 |

worker 来源边界：本机没有 Rust 工具链（`cargo`/`rustc` 不在 PATH），该二进制是
TASK-0130 worktree（同为 `main @ 9c7e31fd`、`native/` 干净）里已存在的同源码重建产物
`1096C5FE…`，复制到本 worktree 的未跟踪 `runtime/` 并按其实际哈希生成收据。它不是本轮
`cargo build` 的产物，也不主张与任何其他原件逐字节一致；它证明的是“该 worker 在当前基线
源码下经真实 rc.1 宿主可执行”。

### 3.2 冒烟一：bundle 加载

```console
$ dsh --profile ops --dump-config
# exit 0
...
# == dsh-ops
- id: dsh-ops
  name: dsh-ops
```

全日志只有一行 `dsh-ops` 行，`skipped` / `warning` / `error` / `disabling` 均无命中。

### 3.3 冒烟二：工具表（25 项，`ops_*` 可见）

同一个 profile 跑了两次 headless 回合：

1. 默认 rc.1 headless 组合：模型主请求工具表 **28 项**，含 5 个 `ops_*`。
2. 用覆盖层停用无关的 `tool-goal` 行（`goal-off.yml`：`- id: tool-goal` / `disabled: true`）：
   工具表 **25 项**，与 TASK-0124 的 alpha.1 冒烟数量一致，仍含 5 个 `ops_*`：

```text
tools=25
ops_discover_tools, ops_glob, ops_grep, ops_inspect_local_file, ops_status
official: apply_patch, edit, glob, grep, job_kill, job_list, job_output, list_agents,
          pwsh, read, read_image, send_message, skill, subagent, subagent_fork,
          todo_write, wait_agent, web_fetch, workflow, write
```

命令与退出码：

```console
$ dsh --profile ops --json "use the ops inspector on package.json"                       # exit 0
$ dsh --profile ops --patch goal-off.yml --json "use the ops inspector on package.json" # exit 0
```

两次请求日志都显示 4 个请求：`/v1/models`、主 `chat/completions`（带工具表）、
标题/辅助请求、带 `tool` 结果的 `chat/completions`。主请求与工具结果回传请求的工具表一致，
`ops_*` 可见性有真实模型请求证据，不是只读注册表推断。

与 alpha.1 记录的差异：TASK-0124 的 25 项含 6 个 `ops_*`（其中有 `ops_bash`），本隔离树没有
经过校验的 Bash 载荷，`ops_bash` 按预期不发布；rc.1 默认组合另有 3 个 goal 工具
（`create_goal`/`get_goal`/`update_goal`），所以默认是 28 项。停用 `tool-goal` 只是把
官方工具**数量**对齐 0124 基线，不是隐藏 OPS 工具，也没有改动 OPS 任何断言。

### 3.4 冒烟三：设置页渲染

`render-settings.mjs` 直接读取构建产物 `lib/client.js` 的浏览器模块记录，按宿主 `Switch`
绑定契约（`checked`/`label`/`disabled`/`onChange`）在 jsdom 中挂载
`lib/client/row-form.js`。输出 exit 0：

```text
bundle id=dsh-ops
bundle factory=function
bundle meta.stylesheets=src/client/styles.ts
bundle factory imports=@deepseek-ai/dsh-client-ui-primitives/client,react,react/jsx-runtime
bundle factory apply=function
render root=true
render switches=12
render switch labels=Enable the Bash tool|Hide the host PowerShell|Hide the official tools|Enable dynamic OPS tool loading|Optimize the built-in Minimal preset|Optimize the built-in Standard preset|Optimize the built-in PTC preset|OPS PTC preset|Optimize the built-in Cordis preset|Activity capture|TUI-OPS link|dsh-win-pwsh7 link
render groups=9
render group labels=Bundle switches|Optimize the built-in Minimal preset|Optimize the built-in Standard preset|Optimize the built-in PTC preset|OPS PTC preset|Optimize the built-in Cordis preset|Other|Bash executor|PTC disclosure tier
render text-bytes=3130
settings render: ok
```

边界：这一步证明**构建出的设置页可以按宿主契约渲染**，不等于浏览器实机截图；浏览器实机
另见 §5。模块记录、样式表、懒加载 factory 与 apply 都是真实产物，不是测试夹具伪造。

### 3.5 冒烟四：worker 经宿主执行

`ops_inspect_local_file` 由真实 rc.1 宿主注册表选中并执行，headless 输出 exit 0：

```text
{"type":"tool_call","callId":"call_smoke_1","tool":"ops_inspect_local_file","input":{"path":"package.json","offset":0,"limit":6}}
{"type":"tool_result","callId":"call_smoke_1","status":"completed","result":"[cwd: resolvedFrom=…TASK-0134; cwdSource=workingDirectory.]\n=== FILE: …TASK-0134\package.json (Lines 1-6 of 286) ===\n[Notice: revision=d795b8a0…d6656; bytes=12800.]\n1 | {\n2 |   \"name\": \"dsh-ops\",\n3 |   \"version\": \"0.5.7\",\n…\n[Notice: 6 items displayed; complete=false; TruncatedBy: worker-limit; nextOffset=6; omitted=280; matched=286; failed=0.]"}
{"type":"final","sessionId":"session-f8a0a637-…","reason":{"kind":"completed"},"text":"ok"}
```

返回体包含行号、revision、`worker-limit` 截断声明与 `failed=0`，是 worker 的完整输出；
`provenance.json` 的版本/目标/可执行名/SHA-256 经 `verifyPackagedWorker` 校验通过。
两次 headless 回合（默认与 `goal-off` 覆盖层）都成功执行了该工具。

## 4. Windows `JOB_OBJECT_LIMIT_BREAKAWAY_OK` 定向实测

### 4.1 rc.1 源码事实

- `@deepseek-ai/dsh-win32-process@0.3.0-rc.1` 的 `src/abi.ts` 新增
  `JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x00000800`；`src/process.ts:345` 的 Job flags 变为
  `KILL_ON_JOB_CLOSE | BREAKAWAY_OK`。
- 已安装发布包的编译产物同一事实：`dsh-win32-process/lib/index.js:547`
  `information.writeUInt32LE(10240, 16)`，`10240 = 0x2800`。
- 该包与 `dsh-subprocess-local` 的编译产物都没有 `CREATE_BREAKAWAY_FROM_JOB` 字面量
  （`16777216` / `0x1000000`）；`CreateProcessW` 的 creation flags 仍是
  `CREATE_SUSPENDED` / `CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT`。

### 4.2 运行时实测：Job 关闭仍清掉直接子进程与孙进程

用 rc.1 包自己的 `spawnCurrentTokenJobProcess`（host subprocess 走的同一条路径）启动一个
Node 子进程；子进程再用普通 `child_process.spawn` 创建孙进程。父进程查询 Job flags 后关闭
Job 句柄：

```console
$ node host/breakaway-probe.mjs
spawned child pid=18200
child pid=18200 alive=true
grandchild pid=10604 alive=true
job limit flags=0x2800 KILL_ON_CLOSE=true BREAKAWAY_OK=true
job handle closed
after close child alive=false
after close grandchild alive=false
containment=kill-on-close still holds
```

### 4.3 正向对照：只有带 `CREATE_BREAKAWAY_FROM_JOB` 的子进程才脱离

用 C# P/Invoke 编译一个最小对照程序（`breakaway-control.exe`）：Job 同样设置
`KILL_ON_CLOSE | BREAKAWAY_OK`，成员进程正常加入 Job 后，再用
`CREATE_BREAKAWAY_FROM_JOB` 创建子进程。

```console
$ breakaway-control.exe parent breakaway-control.exe logs\breakaway-control-pids.txt
member pid=15516 alive=True
breakaway child pid=4292 alive=True
job handle closed
after close member alive=False
after close breakaway child alive=True
positive-control=breakaway child escaped as declared
```

### 4.4 结论

`JOB_OBJECT_LIMIT_BREAKAWAY_OK` 在 rc.1 中真实生效，但它只是“允许”以
`CREATE_BREAKAWAY_FROM_JOB` 创建的子进程脱离；OPS 使用的 host subprocess 路径
（`@deepseek-ai/dsh-win32-process` / `@deepseek-ai/dsh-subprocess-local`）没有传该
创建标志。实测也确认：经同一 spawn 路径创建的 worker/shell 类子进程及其继承的孙进程，
在 Job 关闭时仍全部退出。**OPS 的 worker、Bash、PTC 退出清理不因该标志改变，不需要改码。**
边界：本隔离树没有经过校验的 Bash 载荷，因此没有单独起真实 Bash/PTC 进程；它们与 worker
共用 host 的 subprocess 路径（同一 `spawnCurrentTokenJobProcess`），结论按该路径成立。

## 5. 浏览器实机（TASK-0124 / TASK-0117 N-01）

### 5.1 环境与启动

- 隔离 Web profile：复制 shipped `web` 模板生成 `opsweb`（`dsh --profile opsweb --from-default-profile web --dump-config` exit 0），
  bundles 为 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`dsh-ops`。
- 用本 worktree `npm pack --ignore-scripts` 的 `dsh-ops-0.5.7.tgz` 走真实安装路径：
  `dsh plugin --profile opsweb add <tgz> --ignore-scripts` → pnpm `Done in 6.7s`，exit 0；
  profile `dependencies` 出现 `"dsh-ops": "file:…dsh-ops-0.5.7.tgz"`，`node_modules` 不是 junction。
- 启动：`dsh web --profile opsweb --no-open --port 18952`，stdout 打印
  `dsh web: http://127.0.0.1:18952/?token=…`，端口 18952 LISTENING。
- 浏览器：Edge `159.0.4402.55`，`--headless=new --remote-debugging-port=9223 --user-data-dir=<task scratch>`；
  CDP（Node 24 内置 WebSocket）打开 token URL、点击页面元素、`Page.captureScreenshot`、收集
  `Runtime.exceptionThrown` / `Log.entryAdded` / `console.error`。未使用生产 profile，也未使用
  workstation 自带的 Web GUI。

### 5.2 实机结果

| 页面 / 检查 | 实际观察 |
|---|---|
| 首页加载 | `title=DeepSeek Harness`；工作区 `TASK-0134`；headless 冒烟产生的会话“ok”出现在侧栏；无控制台错误 |
| 插件页 | 点击侧栏“插件”后渲染“安装、启用和配置插件”，出现“已安装插件 / dsh-ops / …”与“查看 dsh-ops”“启用 dsh-ops”控件；无控制台错误 |
| 插件详情页 | `dsh-ops`、`v0.5.7`、来源 `file:…dsh-ops-0.5.7.tgz`、“包含的组件 共 1 个 · 1 运行中”、运行时状态卡（刷新于 09:44:00；platform `win32`；未检测到 Bash 与执行器；Git Bash 候选来自宿主）、诊断卡与目录向导卡均渲染；无控制台错误 |
| OPS 设置页 | 点击“配置 dsh-ops”后打开真实设置页：`opsSwitches=12`、`opsGroups=9`，12 个开关的中文标签与 §3.4 的英文标签逐项对应（开启 Bash 工具 / 隐藏宿主 PowerShell / 隐藏原版工具 / 启用 OPS 动态工具加载 / 优化原版极简模式 / 优化原版标准模式 / 优化原版 PTC 模式 / OPS PTC 预设 / 优化原版创造模式 / 数据采集 / TUI-OPS 联动 / dsh-win-pwsh7 联动）；保存/重置、运行时状态、默认预设与目录向导均可见；无控制台错误 |
| slot / 控制台 | 全程 `consoleErrors=[]`（含 `Runtime.exceptionThrown`、`Log.entryAdded` error、`console.error`）；未出现 slot 注册失败或组件加载报错 |

截图（任务 scratch，不随仓库提交）：`logs/home.png`、`logs/plugins.png`、`logs/plugin-detail.png`、
`logs/ops-settings.png`。

### 5.3 边界

- 这是隔离 rc.1 Web profile + headless Edge 的实机渲染与点击验证，不覆盖真实用户账号、真实
  provider 模型回合或生产 Desktop profile；页面底部“开始使用 / 登录 DeepSeek 账号”提示仍在，
  因为隔离 profile 没有配置凭据（不影响设置页与插件页渲染）。
- 活动图标 slot 的逐项截图没有单独产出；已观察到会话侧栏正常渲染、详情页 `1 运行中` 与
  `consoleErrors=[]`，但没有把“活动图标逐个可见”写成已通过。
- 该实机在“dsh-ops 以 npm tarball 安装”的形态下完成；§3 的 headless 冒烟用的是链接 worktree
  的形态。两者都指向同一构建产物（`v0.5.7`、worker 同哈希），但安装形态不同已如实记录。

## 6. 可复核性

- 关键日志（均不入库，位于 `D:\dsh-workstation\data\workstation\temp\TASK-0134\logs\`）：
  `npm-ci.log`、`host-install.log`、`build.log`、`typecheck.log`、`size.log`、
  `validate-manifest.log`、`test-host-metadata.log`、`test-integration-host-floor2.log`、
  `dump-config.log`、`headless-toolcall.log`、`headless-goaloff.log`、
  `mock-requests-toolcall.jsonl`、`render-settings.log`、`breakaway.log`、
  `breakaway-control-pids.txt`、`web-server2.out.log`、`web-server3.out.log`、`plugin-add.log`、
  `web-cdp-home.log`、`web-cdp-plugins3.log`、`web-cdp-detail.log`、`web-cdp-ops-settings.log`。
- 临时脚本：`mock-gateway.mjs`、`render-settings.mjs`、`host/breakaway-probe.mjs`、
  `host/breakaway-child.mjs`、`host/breakaway-grandchild.mjs`、`breakaway-control.cs/.exe`、
  `web-cdp.mjs`；均在 task scratch，不随仓库提交。
- 仓库改动只有 `package.json`、`package-lock.json`、`scripts/validate-manifest.mjs`、
  `test/host-metadata.test.mjs`、`test/integration-host-floor.test.mjs`、
  `test/EXECUTOR-COMPAT.md`、`docs/host-integration.md`、`docs/宿主集成.md`、
  `docs/TASK-0104-*.md`（3 个）、`README.md`、`README.en.md`、`docs/usage.md`、
  `docs/使用指南.md`、`docs/CHANGELOG.md` 与本文。
- 未合并、未 push；提交后 `git status --porcelain` 为空。

## 7. 未覆盖与诚实边界

1. **Node 版本**：本机 Node `v24.22.1` 低于宿主声明的 `^24.22.3`，安装时只有
   `EBADENGINE` 警告；冒烟证明该 rc.1 宿主可在本机运行，不等于验证了官方 Node 下限。
2. **无 Rust**：`cargo`/`rustc` 不在 PATH，未跑 `cargo test`、`npm run build:ptc`、
   `verify-gate`；worker 使用同源码重建产物，来源见 §3.1。
3. **设置页渲染**：§3.4 是 jsdom + 构建产物；§5 另在真实 rc.1 Web UI + headless Edge 上
   打开同一构建产物的设置页（12 开关/9 分组、0 控制台错误），但未覆盖真实账号/模型回合。
4. **工具数量**：25 项是停用 `tool-goal` 覆盖层后的数量，默认 rc.1 组合是 28 项；
   `ops_bash` 因无经过校验的 Bash 载荷而不在表内，详见 §3.3。
5. **breakaway**：正向对照与负向实测都在隔离进程内；没有在真实模型回合中中断 host 进程
   来观察孤儿进程，结论限定在 host subprocess 的 Job 路径。
6. **生产隔离**：全程使用 `temp\TASK-0134` 的 HOME/USERPROFILE/TEMP/TMP/DSH_HOME 与 npm
   缓存；没有读写生产 `DSH_HOME` 或生产 profile。
