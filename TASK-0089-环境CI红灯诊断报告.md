# TASK-0089 环境 CI 红灯诊断报告

## 结论

**未发现可复现的、独立环境类 CI 红灯；没有环境修复。** 只读核对显示本次 TASK-0089 worktree 所在主机当前 Node 版本低于项目要求，且没有 Cargo/Rust 工具进入 PATH；这些事实意味着本机现在不能直接回答完整验证门禁，但没有证据证明它们造成了 TASK-0084 验收中的失败。没有重跑任何 TASK-0084 失败套件或 `ptc-sdk`，也没有安装、构建、测试或运行 release gate。

TASK-0084 的验收状态为 **rejected**。验收结束时间及失败矩阵结论来自主会话提供的信息；本地可见材料没有包含 TASK-0084 的最终验收报告或完整命令/退出码日志，故不虚构其红灯退出码或修复前后结果。

## TASK-0084 验收基线与证据限制

- 最终状态：rejected；最终结论已形成、无返工/重新打开记录。此状态由主会话于 2026-12-13 告知，非本报告从本地最终验收报告独立复核所得。
- 本地任务 worktree 基线：`main` / `8ec7f961e43363acd708e110479271d80cd4da02`。这是 TASK-0089 当前 worktree 的 HEAD，不是 TASK-0084 的最终候选 HEAD。
- 只读发现本地 `task/task-0084` ref 为 `7e61f27a97405810becc2beab9cfda01513f7142`，时间 `2026-12-13T15:06:10+08:00`；这只记录当前本地 ref，不将其宣称为最终验收基线。主会话没有提供验收结束的精确时间或最终候选 HEAD。
- 本地工作台可见任务书和 `TASK-0084-package-lock-before-restore.json`，没有发现已公布的最终验收报告全文。基线、结束时间、逐红灯命令和真实退出码因而不可独立核验。

## 失败分类

### 已确认的代码/API/测试问题（不属于本任务，不作环境归因）

根据主会话公布的 TASK-0084 失败矩阵：

- `publication-reentry`
- `publication-reentry-rows`
- `ptc-deferred-rejection`
- `publication-registrar`
- `replacements-admission`

上述五项为已明确的代码/适配失败，不重跑、不修改、不以环境问题解释。

`ptc-sdk` 为已公布的 skip；skip 不等于 pass，也不归类为本机工具链红灯，不重跑或改变其状态。

### 独立环境类红灯

没有从可用验收证据中发现单独列出的 Node/npm、锁安装、构建工具、native worker、DSH_HOME/TEMP 隔离或 runner 配置失败。因此结论是**未发现可复现或有证据的独立环境类红灯**，不是断言整个任务分支从未存在环境风险。

## 只读环境证据

本报告仅在 TASK-0089 worktree 对现有文件、git refs 和 PATH 做只读核对。未运行 npm install、build、typecheck、测试、Rust 构建或 gate。

| 项目 | 只读结果 | 对 TASK-0084 的解释 |
|---|---|---|
| TASK-0089 当前基线/工作树 | HEAD `8ec7f961e43363acd708e110479271d80cd4da02`；`git status --short --branch` 仅显示 `## task/task-0089`，无变更 | 报告开始前 worktree 干净 |
| `git diff --check` / cached | 两项均 exit 0 | 当前无 diff whitespace 问题；不是 TASK-0084 CI 结果 |
| Node | PATH 的 `node.exe` 为 `D:\nodejs\node-v24.22.1-win-x64\node.exe`；`node.exe --version` 为 `v24.22.1`，exit 0 | 低于 package.json 要求 `^24.22.3 || >=26.13.1`，是本机验证限制；没有 TASK-0084 运行版本证据，不能据此解释其失败 |
| npm | 解析到同一便携 Node 目录的 `npm.cmd`；其伴随 package metadata 显示 npm `11.19.1` | TASK-0084 建议优先使用 npm `12.2.1`；本机版本差异未被证明为任务验收根因 |
| Cargo/Rust | `cargo.exe`、`rustc.exe` 未在 PATH 找到 | 当前不能在此环境完成 Rust/native worker 门禁；TASK-0084 的实际 runner/安装状态未知 |
| 锁文件和依赖工具 | `package-lock.json` 锁格式 v3，含 TypeScript `6.0.3`；`package.json` 声明 TypeScript `6.0.3`。`tsdown`、`vitest` 没有作为项目依赖出现；构建脚本直接调用 `node_modules/typescript/lib/tsc.js` | 没有发现缺失的 `tsdown`/`vitest` 导致本次指定失败的证据；未做锁安装解析或安装验证 |
| 测试隔离 | `test/lib/suite-runner.mjs` 为各 suite 使用 `os.tmpdir()` 下独立 `DSH_HOME` | 静态机制可见，未实际运行验证环境行为 |
| native worker | 忽略规则排除 `runtime/`、`native/target/`；当前 worktree 没有 `native/target` 或 `runtime/win32-x64/dsh-ops-worker.exe` | 干净 checkout 无构建产物是预期现象；没有任务验收中缺 worker 或路径错误的日志 |
| runner/CI | workflow 通过共享 setup action 安装 Node 与 `native/rust-toolchain.toml` 中的 Rust `1.97.1`；验证步骤有 `npm ci --ignore-scripts --registry=https://registry.npmjs.org`、显式 target 和 `DSH_OPS_REQUIRE_RUNTIME=1`；Node floor lanes 单独配置 | 配置静态上可确定工具链和 skip 约束；没有验收执行日志可证实 runner 实际值或失败根因 |
| `npm ci` | 未执行（exit code：不适用） | 按只读授权禁止 |
| typecheck/build/native/test/gate | 均未执行（exit code：不适用） | 按只读授权禁止 |

## 修复前后对照、遗留问题

- 环境修复前：没有可引用的独立环境红灯命令或退出码；TASK-0084 五组失败及 skip 按公布分类属于代码/测试事项。
- 环境修复后：未实施修复、未重跑。不存在可声称的修复后验证结果。
- 未解决代码问题：仅登记主会话已分类的五项失败；由独立代码任务处理。本任务不修改生产适配逻辑。
- 证据缺口：如需事后逐项还原 TASK-0084 真实命令、退出码、安装/构建/native 状态和验收结束时间，应以其最终验收发布记录/日志为准；当前可见副本缺少该报告，不能将未知项补造为 PASS/FAIL/SKIP/TIMEOUT。

## 范围与工作树

只增加本诊断报告；没有代码、依赖、锁、CI、脚本或配置改动。没有执行提交、合并或 push。