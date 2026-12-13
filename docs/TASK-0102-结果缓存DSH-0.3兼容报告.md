# TASK-0102 结果缓存迁移到 DSH 0.3 核对报告

> 本报告只描述 `task/task-0102` 工作树相对本地 `main` 的事实。任务分支提交**不是**主线已合入；
> 未合并、未 push。验收通过后由工作台处理合入。

## 1. 结论

总计划 P1 的 B6 条目假设 `sandbox.prepareResultStorage` 在旧宿主存在、需迁移到新宿主的
`spillStore`。源码核对与两版实际运行都证明该假设不成立：

- `0.2.3-alpha.2` 与 `0.3.0-alpha.1` 的 `sandbox` 服务**都没有** `prepareResultStorage`；两版均只
  通过 `sandbox.confine()` 为 Windows workspace-write 会话准备私有临时目录和 temp 写 SID。
- 两版 `spillStore` 都只有 `saveText(input)`，返回不透明 `SpillRef`，不提供会话缓存目录写权限、
  worker 分页或清理接口；它不能替代结果缓存授权。
- 因此无需把结果缓存迁到 `spillStore`。保留现有路径：可选的专用准备接口存在时优先使用，缺失时
  按受限的 `confine` 回退；full-access 且无专用准备接口时明确降级为“缓存不可用”，不伪装成功。

本次实际交付为：一处与 0.3 `readonly` 契约对齐的类型化兼容补丁（无运行时行为变化）、一条针对
“0.3 形态宿主（有 spillStore、无 prepareResultStorage）”的回归测试，以及本契约对照与验证记录。
未改动断言语义、未放宽预算、未延长超时、未跳过测试。

## 2. 基线与提交

| 项目 | 值 |
| --- | --- |
| 基线（本地 `main`） | `404fca21d834ef474a73fba13841af0c3a64f08d` |
| 代码与测试提交 | `aaf0265084403c736657d29a0c79b12cb77479cc` |
| 报告提交 | 本文件所在提交；其父提交为上表的代码与测试提交 |
| 最终交付 HEAD | 任务汇报记录 `git rev-parse HEAD`；验收时以工作树 HEAD 为准 |
| 合并 / push | 未合并、未 push |

## 3. 指南条目、计划原文与勘误

### 3.1 B6 计划原文

`适配方案-DSH-v0.3.0-v1.1.md:197-202`（总计划 P1 B6）写的是：

- 证据：宿主 API 对照表 R-02；`0.3.0` 全树无 `prepareResultStorage`，结果旁路的现役服务是
  `spillStore`（`packages/spill/spill`，抽象服务 `SpillStore`，需子类注册为 `spillStore` 服务）。
- 迁移设计：先确认 dsh-ops 的结果缓存语义（`cordis.patch.yml` 的 `resultCache` 节）在新版由谁承担；
  若 `spillStore` 的职责覆盖，则改为向 `spillStore` 写入；若不覆盖，则把该路径降级为“结果缓存不可用”
  并在诊断里报告，不伪装成功。
- 验证：单测覆盖“宿主提供 spillStore”与“不提供”两种形态；后者的行为必须是明确降级而非静默丢数据。

### 3.2 B6 勘误

`_内部文档/B6-结果缓存勘误.md` 已纠正：原方案假设两处 `prepareResultStorage` 需迁往
`spillStore`，若后者缺失或职责不符就停用缓存；T-11 改按会话授权和 worker 实际读写结果验收。
缺少 `spillStore` 不妨碍缓存，单有它也不能授权缓存。

本任务复核确认勘误成立，并把它落到可执行回归：新增测试同时提供 `spillStore` 和“无
`prepareResultStorage`”的 0.3 形态，断言缓存仍由 `confine()` 授权、`saveText` 从未被调用。

### 3.3 升级迁移清单

对 0.3.0-alpha.1 源码 zip 的 `docs/upgrade-guide/` 全量检索（554 个 `guide*.md`）：

```powershell
$r = Join-Path $env:TEMP 'dsh-v030-alpha1-src\deepseek-harness-dsh-v0.3.0-alpha.1\docs\upgrade-guide'
$files = Get-ChildItem $r -Recurse -File -Filter '*.md'
($files | Select-String -Pattern 'prepareResultStorage|spillStore|result cache|结果缓存' -CaseSensitive:$false).Count
```

结果：`guide_files=554`、`matches=1`；唯一命中是 `v0.2.2-rc.1/forge-pinned-diff/guide.zh.md:23`
中与 forge diff 缓存无关的“不要把结果缓存在旧 head 下”。也就是说，0.2.3-alpha.2→0.3.0-alpha.1
的升级指南没有结果缓存/spill 授权迁移条目；该项来自计划内的 B6 假设，不是升级指南条目。
内部 `升级迁移清单.md` §3.6 的 6 条沙箱/子进程/文件系统条目也不含结果缓存。
`prepareResultStorage` 在两版宿主源码中的命中数均为 **0**。

## 4. 契约对照

### 4.1 逐项对照

| # | 契约 | 0.2.3-alpha.2（工作树安装依赖） | 0.3.0-alpha.1（源码 zip） | dsh-ops 调用点 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1 | `SandboxProvider.confine(argv, policy, signal)` | `node_modules/@deepseek-ai/dsh-sandbox/src/index.ts:225`，`argv: readonly string[]` | `packages/sandbox/sandbox/src/index.ts:241`，`argv: readonly string[]` | `src/kernel/result-storage.ts:104`（准备）、`:126`/`:131`（清理） | 两版同形；本次把本地 `StorageHost.confine` 形参改为 `readonly string[]`（`result-storage.ts:29`） |
| 2 | `SandboxExecutionPolicy` | `dsh-sandbox/src/index.ts:48`：`mode`/`workspaceRoot`/`additionalWritableRoots?`/`sessionId?` | `packages/sandbox/sandbox/src/index.ts:56`：同字段 | `result-storage.ts:91-104`、`:115-145`、`:146-197` | 无变化，不需要迁移 |
| 3 | `ConfinedArgv` | `dsh-sandbox/src/index.ts:112`：`argv`/`enforcement`/`denialSignatures`/`runnerFailureRules` | `packages/sandbox/sandbox/src/index.ts:128`：同字段 | `result-storage.ts:106-108` 只读取 `enforcement`/`argv` | 0.3 新增字段不改变本插件判定；接受 `full`/`partial` 并解析 argv |
| 4 | `sandboxPolicy.resolve({session})` | `dsh-sandbox-policy/src/index.ts:212` | `packages/sandbox/sandbox-policy/src/index.ts:224` | `result-storage.ts:117-120`、`:135-137` | 两版均返回同一策略形状；清理前后两次核对会话/权限 |
| 5 | Windows 私有 temp 与写 SID | `dsh-sandbox-local/src/index.ts:389-407`：`--temp temp.dir`、`--temp-write-sid temp.writeSid` | `packages/sandbox/sandbox-local/src/index.ts:413-431`：同参数 | `result-storage.ts:42-55` 只读 `--` 前的唯一 `--temp`/`--temp-write-sid`；`:155-170` 复用/拒绝变化；`:115-145` 清理前重验 | 两版实际宿主都走同一回退；目录或 SID 变化即停用并告警 |
| 6 | `sandbox.prepareResultStorage` | `rg -i prepareResultStorage`：**0 命中** | 全树：**0 命中** | `result-storage.ts:30-32` 声明为可选；`:96-99` 存在才调用 | 两版均不提供；受支持宿主上该分支不会执行 |
| 7 | `spillStore.saveText` | `dsh-spill/src/index.ts:45`（`SpillStore`）、`:55`（`saveText`）；只返回 `locator`/`bytes`/`retrievalHint` | `packages/spill/spill/src/index.ts:45,55`：同一抽象服务 | `src/` 无 `spillStore` 调用；测试 `test/result-storage-cache-prep.test.mjs:123-157` | 不提供分页、清理或会话目录写权限；不能作为结果缓存授权 |
| 8 | 插件 `resultCache` 配置 | 插件自有 `cordis.patch.yml:64-70`：`enabled`/`maxRoots`/`maxTotalBytes`/`maxAgeMs`/`sweepEnabled` | 宿主不提供同名服务；仍由插件 `src/kernel/result-cache-gc.ts` 负责 | `src/kernel/result-cache-gc.ts`、`src/cli/result-cache.ts` | 与宿主 spill/output-retention 是不同职责，预算不变 |
| 9 | 宿主结果/溢出预算 | 旧宿主输出保留与 spill 策略为宿主内部 | 0.3 `docs/subsystems/spill.md`：spill 是可选能力，seam 只管存储，不管保留、替换或检索 | `docs/result-budgets.md:6-20` 明确 OPS 自己的传输/模型/存储预算是分开的 | 不套用宿主预算，也不放宽 OPS 预算 |

### 4.2 调用点行号

| 位置 | 作用 |
| --- | --- |
| `src/kernel/result-storage.ts:26-36` | `StorageHost` 的最小服务面：`sandbox`/`sandboxPolicy`/`tools`/`subprocess`，不声明 `spillStore` |
| `src/kernel/result-storage.ts:42-55` | 只解析 runner 分隔符前的 `--temp` 与合法 `S-1-4-…-1` 写 SID |
| `src/kernel/result-storage.ts:57-67` | POSIX bwrap 私有 `/tmp` 的单目录 bind 暴露 |
| `src/kernel/result-storage.ts:68-80` | POSIX 缓存根的私有属主/权限校验 |
| `src/kernel/result-storage.ts:88-105` | 0.3 契约说明、可选准备接口、受限 `confine` 回退 |
| `src/kernel/result-storage.ts:115-145` | 清理：重新解析策略、核对会话/权限/目录/SID，worker `purge` 必须返回 `completed` |
| `src/kernel/result-storage.ts:146-197` | 入口：会话/nonce/key、Windows 授权复用/变化拒绝、POSIX 删除后重建、权限绑定与工具白名单 |
| `src/kernel/result-storage.ts:191` | `authorityId` 覆盖模式、工作区、额外可写根、deny 根/名字；`allowedTools` 由 `currentTools` 计算 |
| `src/kernel/result-storage.ts:81-87` | 通过 `visibleNames`/`toolLookup` 读取当前可见工具，走双版本适配器 |
| `src/execution/files.ts:180` | Native 文件操作请求结果缓存 |
| `src/execution/jobs.ts:118` | PTC/作业执行请求结果缓存 |
| `src/workspace-preparation.ts:27-44` | 旧回退在调用 `confine()` 前准备 Windows 工作区 ACL（仅 workspace-write） |
| `src/kernel/result-cache-gc.ts` | 插件自有缓存根台账与有界清扫（不属于宿主 spill） |

## 5. 实施内容

### 5.1 代码

`src/kernel/result-storage.ts`：

- `StorageHost.get('sandbox').confine` 的 `argv` 形参改为 `readonly string[]`，与 0.2.3-alpha.2 和
  0.3.0-alpha.1 的 `SandboxProvider.confine(argv: readonly string[], …)` 对齐；运行时不变。
- 把“两版都无 `prepareResultStorage`、`spillStore` 不能替代授权”的原因写进该回退路径的注释
  （`:88-90`），避免后续把 B6 的原始假设再带回来。

### 5.2 回归测试

`test/result-storage-cache-prep.test.mjs:123-157` 新增一条 0.3 形态用例：

- 使用真实 `LocalSandboxProvider` 子类，显式移除 `prepareResultStorage`；
- 提供 `spillStore.saveText` 并计数；
- 让 `confine()` 返回冻结的 `ConfinedArgv`，断言插件不会改写宿主 argv；
- 断言 `resultStorage()` 仍拿到缓存根、`put` 产生 `ref://`、`page` 读回一致、会话结束后 blob 被清理，
  且 `saveText` 调用次数为 0、专用准备接口调用次数为 0。

旧有用例未删改：原 `legacy host retains its normal confinement fallback` 等 7 条保持原断言，测试数
由 7 增至 8。

## 6. 验证命令与退出码

环境：Windows x64；Node `v24.22.1`；npm `11.19.1`；worker
`D:\dsh-workstation\data\workstation\worktrees\TASK-0090\native\target\release\dsh-ops-worker.exe`
（SHA-256 `23B299C19F6D846A102EBCA82F4F8CB0435266C0546E7078AA72E09F00D9CE86`）。

### 6.1 旧宿主（0.2.3-alpha.2，任务工作树依赖）

| 命令 | 退出码 | 关键结果 |
| --- | ---: | --- |
| `npm ci --ignore-scripts --no-audit --no-fund` | 0 | 安装 155 个包；仅有既有 `EBADENGINE` 环境提示 |
| `npm run build` | 0 | `compiled src/ to lib/ and copied 60 assets` |
| `npm run typecheck` | 0 | `tsc -p . --noEmit` 无诊断 |
| `node test/run.mjs result-storage` | 0 | 2 个套件通过：`cache-prep` 8/8、`host` 5/5；合计 13/13 |

### 6.2 新宿主（0.3.0-alpha.1，验证用临时树）

为实际执行 0.3 路径，在系统临时目录建立验证树：复制本任务构建后的 `lib/`、`test/`、`bin/` 等，
把 `node_modules` 指向已有 0.3.0-alpha.1 依赖树
`D:\dsh-workstation\data\workstation\worktrees\TASK-0084-main-based\node_modules`
（其中 `dsh-sandbox`/`dsh-sandbox-local`/`dsh-sandbox-policy`/`dsh-spill` 均为 `0.3.0-alpha.1`）。
该树只用于验证，不在仓库内，不提交。

| 命令（在临时树中执行） | 退出码 | 关键结果 |
| --- | ---: | --- |
| `node test/result-storage-cache-prep.test.mjs` | 0 | 8/8 通过，含新增 0.3 形态用例 |
| `node test/result-storage-host.test.mjs` | 0 | 5/5 通过，含真实 0.3 `LocalSandboxProvider`/`Subprocess` 的引用绑定、只读降级与 bwrap 缓存 bind |

两次运行均设置 `DSH_OPS_REQUIRE_RUNTIME=1` 与上述 worker 绝对路径；无跳过，未延长超时。

### 6.3 未改变项

- 未修改 `test/` 中既有断言的语义或期望值；未用 `skip`/延长超时/放宽预算换取通过。
- `docs/result-budgets.md` 的 10 MiB/结果、100 MiB/会话等预算未改。
- `cordis.patch.yml:64-70` 的 `resultCache` 默认值未改。
- 未修改依赖、锁文件、预设或发布准入。

## 7. 边界与遗留

- 本次 0.3 证据覆盖结果缓存/授权/分页/清理路径，使用真实 0.3 `sandbox-local`、`subprocess-local`
  和真实 worker；不是完整 0.3 应用启动验证。
- 其他套件在临时 0.3 树中出现的失败（如 `native-result` 的测试夹具仍调用 0.2.x `tools.definitions`）
  属于测试夹具的双版本迁移范围，不在本任务交付内，也未作为本任务的通过证据。
- 任务分支未合并、未 push；最终由工作台验收后处理。
