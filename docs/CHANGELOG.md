# Changelog

All notable changes to this package are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this package adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.14] — [release notes](release-notes/v0.5.14.md)

- Restrict catalog retention to generated backup and snapshot files, ignore linked session directories, and disclose usage summaries before generation. / 目录清理仅处理生成的备份和快照文件，忽略链接到别处的会话目录，并在生成前说明用量统计的发送范围。
- Verify the JavaScript members of the final release archive against the staged sources. / 发布前对照暂存源文件校验最终归档中的 JavaScript 文件。

- Fix the dsh-ops settings detail page staying on "Loading host settings": serialize the public settings descriptor as the `{ uid, refs }` graph the host rehydrates with Schemastery, so non-empty `pinnedHostTools` arrays and preset records reach the form instead of collapsing its nested fields into missing refs.
- 修复 dsh-ops 设置详情页停留在「正在加载宿主设置…」的问题：将公开设置描述符序列化为宿主用 Schemastery 还原所需的 `{ uid, refs }` 引用图，使非空的 `pinnedHostTools` 数组与预设记录能正常到达表单，不再因嵌套字段引用丢失而卡在加载状态。
- Keep `ops-ptc` dynamic selections for the session instead of releasing tools unused in a completed user turn. The visible surface and `tools:sdk` no longer shrink and regrow on every turn, avoiding repeated full SDK replacements (about 45–65 KB each) and keeping prompt prefixes stable.
- `ops-ptc` 的动态选择在会话内持续保留，不再在已完成的用户轮次结束时释放本轮未调用的工具；可见工具面与 `tools:sdk` 不再逐轮缩退再重载，避免重复整份 SDK 替换（每份约 45–65 KB）并保持提示前缀稳定。
- Fix concurrent `ops_replace` calls returning `NOT_FOUND` when a finishing writer removes the update-lock sidecar between the create-exclusive attempt and the follow-up open; lock acquisition now restarts and reports contention instead.
- 修复并发 `ops_replace` 时，完成中的写入者在创建独占更新锁文件与后续打开之间删除 sidecar，导致调用返回 `NOT_FOUND` 的问题；锁获取现在会重新尝试并按争用语义报告。
- Make the `ops-ptc` user-catalog entry and byte caps configurable with `maxCatalogEntries` (1–4096, default 256) and `maxCatalogBytes` (16 KiB–16 MiB, default 256 KiB). Mounting, catalog reloads, wizard planning/capacity and `pinnedHostTools` share the effective limits; the bundled catalog keeps its built-in caps.
- `ops-ptc` 用户目录的条目与字节上限改由 `maxCatalogEntries`（1–4096，默认 256）与 `maxCatalogBytes`（16 KiB–16 MiB，默认 256 KiB）配置。挂载、目录热重载、向导规划/容量与 `pinnedHostTools` 共用有效上限；内置目录仍按内置上限校验。
- Stop a new session from making every open session re-check the tools it publishes. Registry writes now
  keep the session they belong to even when the shared retry queue runs them later, so only that session
  and its descendants re-check (#1378, #1143, #1301).
- 新建会话不再让所有已打开的会话重新检查各自发布的工具。注册写入即使由共享重试队列延后执行，也会保留其
  所属会话，因此只有该会话及其子会话重新检查（#1378、#1143、#1301）。

- Ship an English default description for the `OPS (PTC)` preset: "Code-driven PTC tool surface, extended by dsh-ops ops_* tools." The host preset declaration schema accepts only one unlocalized description string and translates only its own built-in preset ids, so the generated fragment no longer shows a Chinese-only description in non-Chinese UIs (#1298).
- 将 `OPS (PTC)` 预设的默认描述改为英文「Code-driven PTC tool surface, extended by dsh-ops ops_* tools.」。宿主预设声明只接受一个未本地化的 `description` 字符串，且只翻译宿主内置预设 id，因此生成片段不再在非中文界面中显示中文描述（#1298）。
- Fix `ops-ptc` prompt behavior and missing official tool capabilities: regenerate the preset fragment from the installed 0.4.0-rc.1 upstream (restoring `progress-updates` and flattened delegation rows), restore official jobs, schedule, web, document, plugin-manager and `read_image` capabilities, exempt them from the strict directory lock, and use the real subagent-control and model-discovery tool names (`list_agents`, `send_message`, `wait_agent`, `list_subagent_models`) so they stay visible. Exclude these always-visible official tools from the Organize tools wizard's pending suggestions.
- 修复 `ops-ptc` 的行为提示与官方工具缺口：从已安装的 0.4.0-rc.1 上游重新生成预设片段（补回 `progress-updates` 与扁平化的委派行），恢复 jobs、schedule、web、document、plugin manager 与 `read_image` 官方能力并在严格目录锁中放行，同时改用真实子代理控制与模型发现工具名（`list_agents`、`send_message`、`wait_agent`、`list_subagent_models`），避免被目录锁误藏；并在「整理工具」向导的待整理建议中排除这些默认可见工具。
- Wait for native publication and the replacement controller's initial scope pass, including any
  restriction deferred by host re-entry, before a row `apply` resolves, so applying a native or
  integration row to an existing Agent cannot expose the official tools it replaces for one model
  step (#1383). A single Agent's failed native publication is logged and isolated instead of
  rejecting the row apply.
- 行 `apply` 现在会等待 native 发布和替换控制器的首次作用域扫描（含因宿主拒绝重入而延迟的限制）完成；
  把 native 或 integration 模式行应用到已有 Agent 时，首个模型步骤不会再看到本应被替换的官方工具
  （#1383）。单个 Agent 的 native 发布失败只记录日志并被隔离，不会让整行 `apply` 失败。

- Add version 3 host-tool groups to the `ops-ptc` catalog directory: each prefix group occupies
  one discovery row, `ops_discover_tool` returns live host members with `@<group-id>/<target>`
  selection keys, and `ops_tool_info` reports group and member details. The 256-entry cap counts
  flat entries plus groups, and version 1/2 catalogs remain valid.
- 为 `ops-ptc` 工具目录新增 version 3 host 工具分组：每个前缀分组只占一行发现入口，
  `ops_discover_tool` 按需返回实时宿主成员及 `@<group-id>/<target>` 选择键，
  `ops_tool_info` 返回分组与成员详情。256 条上限按展平条目数加分组条目数计算，version 1/2
  目录保持兼容。

- Add the YAML-only `ignoredHostTools` prefix list for `ops-ptc` to hide matching host tools from
  the catalog directory and prefix groups. The legacy catalog wizard preserves existing version 3
  groups, counts them toward capacity, excludes tools already covered by a group prefix from
  pending work, and displays the current group count.
- 新增仅 YAML 的 `ops-ptc` 配置 `ignoredHostTools` 前缀列表，使匹配的宿主工具从工具目录与
  前缀分组中隐藏。旧版目录向导会保留已有 version 3 分组，将分组计入容量，跳过已被组前缀覆盖
  的工具，并显示当前分组数量。

- Rebuild the whole `ops-ptc` catalog as a layered version 3 document when clicking **Generate catalog** in the legacy catalog wizard: label live host tools in batches (excluding restored official always-visible tools and `ignoredHostTools` matches), choose flat entries and prefix groups with pinned targets and remaining capacity, validate the generated document, then back up and atomically replace the catalog and refresh active sessions. The run is no longer limited to 20 tools, no longer uses the preview/merge/replace flow, skips binding verification, reports refresh/state failures as failures, appends the saved group count to its result summary, and removes the obsolete preview RPC; the Organize tools batch flow stays unchanged.
- 点击旧版目录向导的「生成目录」时，将整份 `ops-ptc` 目录重建为分层的 version 3 文档：按批标注当前宿主工具（排除已恢复的官方常驻工具与 `ignoredHostTools` 匹配项），结合固定目标与剩余容量选择展平条目与前缀分组，校验生成的文档后先备份再原子替换目录并刷新活动会话。本次生成不再受 20 个工具上限限制，不再使用预览/合并/替换流程，不执行绑定验证，会将刷新或状态保存失败报告为失败，在结果摘要中追加已保存的分组数量，并移除过时的预览 RPC；「整理工具」批量流程保持不变。
- Let **Organize tools** remove cataloged host entries whose targets are no longer listed by the live registry. The inventory remains read-only; the explicit cleanup button uses no model, keeps a verified backup, and refreshes active sessions (#1366).
- 让「整理工具」可以移除目标已不在当前注册表中的宿主目录条目。清单扫描仍保持只读；显式清理按钮不调用模型、保留已验证的备份，并刷新活动会话（#1366）。
- PTC joined reads now return a string `text` for partial and paged ranges, containing only the complete lines that page returned while preserving `complete: false`, `truncated`, `omitted`, `nextOffset` and continuation facts. In PTC, `ops_inspect_local_file` defaults to the joined text view; explicit `joined: false` keeps `items` (#1353).
- PTC 的 joined 读取在 partial 与分页范围也会返回字符串 `text`，只包含本页实际返回的完整行，同时保留 `complete: false`、`truncated`、`omitted`、`nextOffset` 与续读事实。PTC 下 `ops_inspect_local_file` 默认使用 joined 文本视图；显式 `joined: false` 仍返回 `items`（#1353）。
- Cancel or drain non-2xx response bodies from the manual-install **open home** request and the report viewer's session-index/report loads, so repeated failures cannot leak undrained HTTP sockets/file descriptors; failure display, busy-state reset, and viewer fallback behavior are unchanged.
- 手动安装「打开目录」请求及报告查看器的会话索引/报告加载返回非 2xx 时取消或读尽响应体，避免连续失败泄漏未排空的 HTTP 连接/文件描述符；失败提示、忙碌状态复位和查看器退级行为保持不变。

## [0.5.13] — [release notes](release-notes/v0.5.13.md)

- Add an always-visible host-tool whitelist beside **Organize tools**: check cataloged host targets, save `pinnedHostTools` without a model call, and see or clear pins whose catalog entry is gone. The card requires an explicit catalog and rejects stale or invented targets; host authority is unchanged.
- 在「整理工具」旁新增始终可见的宿主工具白名单：可勾选当前目录中的宿主目标，并在不调用模型的情况下保存 `pinnedHostTools`；也可查看或取消目录条目已消失的旧固定项。卡片要求显式目录配置，并拒绝过期或自造的宿主目标；宿主权限不变。
- Restore the #752 host-module anchoring dropped in 0.5.12: resolve `@deepseek-ai/dsh-scope` and `@deepseek-ai/dsh-llm` from the running host entry first, then the profile layer, and only then the bare specifier. A `link:`ed checkout or hoisted profile copy can no longer load a second `dsh-scope` instance and fail session publication with `Publication scope must match its registration context`.
- 恢复 #752 的宿主模块锚定：`@deepseek-ai/dsh-scope` 与 `@deepseek-ai/dsh-llm` 依次从运行入口、profile 层、最后裸导入解析。0.5.12 退回裸导入会让 `link:` 检出或 profile 中被提升的副本加载第二份 `dsh-scope`，导致会话发布报 `Publication scope must match its registration context`。

## [0.5.12] — [DSH 0.4.0+ only](release-notes/v0.5.12.md)

- DSH 0.4.0+ only from 0.5.12: declare `>=0.4.0-rc.1` in both `engines.dsh` and the optional DSH peer, with optional Cordis `~4.3.0`, covering the DSH 0.4.0 RC line and later releases, and stop supporting DSH 0.3.x and versions below 0.4.0-rc.1. Move development to DSH `0.4.0-rc.1` / Cordis `4.3.0`. Reintroduce a deliberately small `src/adapter/dsh/` wire adapter for rc registration-lookup spelling and per-tool `tools:sdk` compaction; migrate LLM type augmentations to `@deepseek-ai/dsh-llm/types`, Cordis associated service keys to `:`, and fixtures for the removed PTC execution modes and `agent/request-finish` retry hook. Version-range checks cover DSH 0.4.0-rc.1 and later; the pinned rc.1 development host is part of the published compatibility range, and heavy interface or behavioral changes must not extend the adapter.
- 从 0.5.12 起只支持 DSH `0.4.0+`：`engines.dsh` 与可选 DSH peer 均声明 `>=0.4.0-rc.1`，可选 Cordis peer 为 `~4.3.0`；覆盖 DSH 0.4.0 的 RC 与后续版本，不再支持 DSH 0.3.x 及低于 0.4.0-rc.1 的版本。开发依赖切到 DSH `0.4.0-rc.1` / Cordis `4.3.0`。重新引入刻意保持很小的 `src/adapter/dsh/` 线格式轻适配器，只处理 rc 线注册读取成员拼写与逐工具 `tools:sdk` 压缩；同时把 LLM 类型扩展迁到 `@deepseek-ai/dsh-llm/types`、Cordis 关联服务键改用 `:`，并更新已移除 PTC 执行模式与 `agent/request-finish` 重试钩子的夹具。版本范围检查覆盖 DSH 0.4.0-rc.1 及更高版本；固定的 rc.1 开发宿主属于发布的兼容范围，重型接口或行为变更不得扩展该 adapter。
- Add a persistent pooled `dsh-ops-worker --serve` NDJSON transport, make `ops_read_files` resident
  in `ops-ptc`, and shorten `resolvedFrom`-contained paths in Native `glob`/`grep` listings.
- 新增 `dsh-ops-worker --serve` 常驻复用池（NDJSON），在 `ops-ptc` 中常驻 `ops_read_files`，并在
  Native `glob`/`grep` 输出中将 `resolvedFrom` 内的路径缩短为相对路径。

- Add optional `args` (separate positional argv entries) and `stdin` (raw UTF-8 input) parameters
  to `ops_bash`, and ignore harmless null/stdio device redirects in `shell-file-work.ts`.
- 为 `ops_bash` 新增可选 `args`（独立位置参数）和 `stdin`（原始 UTF-8 输入）参数，并修复
  `shell-file-work.ts` 对空设备/标准流重定向的误判。

- Fix Native rendering of `joined: true` `ops_inspect_local_file` results so `inspect(r)` renders
  numbered lines instead of `(no lines in this range)`, and clarify the OPS Outcome
  `{ status, data, coverage }` envelope, distinct-file edit concurrency, and `r.data.revision`
  reuse in `opsRules`.
- 修复 `joined: true` 下 `ops_inspect_local_file` 结果在 Native 渲染（如 PTC `inspect(r)`）中误报
  `(no lines in this range)` 的问题，并在 `opsRules` 中明确 `{ status, data, coverage }` 返回信封、
  不同文件并发编辑与复用 `r.data.revision` 的规则。

- Upgrade `@deepseek-ai/dsh-*` devDependencies (plus matching Cordis `4.2.1` / plugins `1.2.1` and
  Schemastery `3.20.1`) to `0.3.0-rc.5` and include `0.3.0-rc.5` in the manifest and host-metadata
  compatibility checks.
- 将 `@deepseek-ai/dsh-*` 开发依赖（及配套 Cordis `4.2.1` / 插件 `1.2.1`、Schemastery `3.20.1`）
  升级到 `0.3.0-rc.5`，并在 manifest 与宿主元数据兼容性检查中加入 `0.3.0-rc.5`。

- Ship the verified 34 MB `niubash-v1.5.8-win-x64.tar.gz` archive plus its `provenance.json`
  receipt under `runtime/win32-x64/niubash/` instead of the unpacked 174 MB–1.79 GB directory tree,
  and extract it offline into `<DSH_HOME>/dsh-ops/shells/niubash` using NTFS hardlinks
  (`fs.linkSync`). Plugin mount (`apply()`) triggers a non-blocking `worker_threads` background
  warmup on Windows x64 sharing the in-flight lock with `prepareNiubash()`. This keeps upstream
  binaries verbatim, removes the Windows-only launcher CI build step, and drops the npm tarball
  from ~722 MB to ~37 MB.
- 在 `runtime/win32-x64/niubash/` 下改为随包携带已校验的 34 MB `niubash-v1.5.8-win-x64.tar.gz`
  归档与 `provenance.json` 回执（不再随包携带解压后的 174 MB–1.79 GB 目录树），通过 NTFS 硬链接
  （`fs.linkSync`）离线解压到 `<DSH_HOME>/dsh-ops/shells/niubash`。插件挂载（`apply()`）时会在
  Windows x64 后台 `worker_threads` 线程静默预热解压，并与 `prepareNiubash()` 共享并发锁，
  不阻塞宿主启动。保留 100% 上游原版二进制，移除 CI 的 Windows 前置启动器编译任务，使 npm `.tgz`
  从 ~722 MB 降至 ~37 MB。

- Package Niubash command aliases as regular files so Windows installs retain every executable.
  将 Niubash 命令别名打包为普通文件，避免 Windows 安装时丢失可执行文件。

- A read closure that panics now fails only its own prefetched item: the bounded read worker stays
  alive and later groups keep using the same two threads, so no read is lost or repeated.
- 预取读取闭包发生 panic 时，仅当前条目返回失败；受界限读取线程保持存活，后续分组继续复用同一对线程，不丢失也不重复读取。
- The file and shell bridges resolve the live working-directory service through the host lookup, so
  a scope that did not declare the directory injection still answers the real credential or
  authority refusal instead of `EXECUTOR_UNAVAILABLE`.
- 文件与 Shell 桥接通过宿主查找解析实时工作目录服务，未声明目录注入的作用域仍返回真实的凭据或权限拒绝，而不是 `EXECUTOR_UNAVAILABLE`。
- The registry identity check for an unselected pool API accepts a model step that directly declares
  the exact registered definition, so a host that ignores admission reaches the projection's own
  deferred-selection or permission verdict instead of a generic denial.
- 未选中池 API 的注册表身份校验接受直接声明该注册定义的模型步骤，忽略准入的宿主会得到投影自身的延迟选择或权限判定，而不是笼统拒绝。
- The manifest validator skips its source-forwarder scan when a published package carries no `src/`
  directory, so the install-channel gate runs against the shipped tree.
- 已发布包不含 `src/` 目录时，清单验证器跳过源码转发扫描，使安装通道门禁可针对随包发布的树运行。
- Trimmed the resident `ops_bash` description and parameter text, the
  `ops_discover_tools` description and query text, and the Bash guidance and shell routing wording so
  the mounted `minimal` prompt-plus-wire increment fits the existing 4730-byte allowance again;
  tool names, registration and semantics are unchanged, and only the matching wording assertions were updated.
- 精简最小预设常驻的 `ops_bash` 描述与参数说明、`ops_discover_tools` 描述与查询说明以及 Bash 指引和
  路由文案，使挂载后的提示与 wire 增量重新落在既有 4730 字节限额内；工具名、注册与语义不变，仅同步更新了对应措辞断言。
- Add an opt-in offline Niubash lightweight-entry candidate entry
  (`scripts/lib/build/niubash-candidate.mjs`): it stages the 164 verified upstream members and
  176 reviewed launcher faces into a brand-new directory from explicit local archive and launcher
  inputs, then independently verifies the complete 340-member candidate tree and package with the
  compiled candidate pins. The release stage, package checks and runtime are unchanged and still
  reject the candidate layout; see the [offline candidate guide](niubash-candidate.md).
- 新增可选的离线 Niubash 轻量入口候选入口（`scripts/lib/build/niubash-candidate.mjs`）：从显式本地归档与
  启动器输入，把 164 个已校验上游成员和 176 个已复核启动器入口组装到全新目录，并用编译期候选 pin 独立
  复核完整的 340 项候选目录与包。正式 stage、验包与运行期不变，仍拒绝候选布局；见[离线候选说明](niubash-candidate.zh.md)。
- Bash guidance now tells models that `${...}` in a PTC TS template literal is TypeScript
  interpolation rather than Bash and that Bash single quotes do not stop it, states that `command`
  reaches Bash verbatim, and documents UTF-8 output decoding with truncation checks and retained
  U+FFFD replacement characters. Assertions lock special-character fidelity at the argv entry for
  both the `ops_bash` executor and the `run_code` PTC path.
- Bash 提示现在说明 PTC TS 模板字面量中的 `${...}` 是 TypeScript 插值而非 Bash 语法、Bash 单引号
  不会阻止它，`command` 原样进入 Bash，并说明输出按 UTF-8 解码、需检查截断并保留 U+FFFD 替换字符。
  断言同时锁定 `ops_bash` 执行器与 `run_code` PTC 路径的特殊字符 argv 入口保真。
- `ops_bash` no longer resolves and stats one invocation twice per call: the host projection hands
  the workdir-resolved, validated invocation to the session layer, which starts the subprocess
  directly instead of building a second legacy tool definition and re-parsing the arguments.
  Niubash commands still inspect the complete pinned installation tree once per command (no
  cross-call cache), and the legacy tool definition keeps its one validation for direct callers.
- `ops_bash` 每次调用不再对同一调用参数解析并 `stat` 两次：宿主投影把已解析工作目录、已校验的调用交给会话层，
  会话层直接启动子进程，不再重建第二份旧版工具定义并重复解析参数。Niubash 命令仍会为每条命令检查一次完整的
  固定安装树（不使用跨调用缓存）；旧版工具定义对直接调用方仍保留一次校验。
- Batch jobs now report an `unknown` effect state, with the original error code preserved, when
  persisting the job manifest fails after a verified completion or after an earlier item has
  completed or become unknown; the message states that effects may have occurred. A preflight
  failure with no side effects still reports the persistence failure itself.
- 批量作业在已核实完成之后、或前面已有条目完成/变为未知之后若清单落盘失败，现在以 `unknown`
  副作用状态返回并保留原错误码，提示操作可能已经发生；没有副作用的预检失败仍只报告落盘失败本身。
- A stored empty result (`put` with zero items) now returns `complete: true` and `omitted: 0`
  without a paging `nextAction`, so clients do not page it again; non-empty receipts keep
  `complete: false`, `omitted: <total>`, and the paging hint.
- 保存的空结果（零条目的 `put`）现在返回 `complete: true` 与 `omitted: 0`，且不带分页 `nextAction`，
  避免客户端再次分页；非空回执仍保留 `complete: false`、`omitted: <total>` 与分页提示。
- Repeating a discovery selection in the same step now reports the pending tools as pending for the
  next step instead of newly activated: they stay out of `activated` and are not callable until the
  step commits, while tools already available are reported separately.
- 同一步内重复进行发现选择时，已待生效的工具现在被报告为下一步待生效而非新激活：它们不计入
  `activated`，在该步提交前仍不可调用；已经可用的工具则单独报告。
- Text inspection now validates UTF-8 and counts lines once, reusing the validated text and line
  count for pagination and facts; the revision hash still covers the original bytes and invalid
  UTF-8 keeps its error.
- 文本查看现在只做一次 UTF-8 校验与计行，并把已校验文本与行数同时复用于分页和事实信息；revision
  哈希仍覆盖原始字节，非法 UTF-8 的错误保持不变。
- `ops_stat` now opens the checked file once and derives both content facts and platform metadata
  from that single handle, so revision and permissions cannot describe different files; absent
  paths and linked leaves are still refused before opening.
- `ops_stat` 现在只打开受检文件一次，并从同一个句柄得到内容事实与平台元数据，避免 revision
  与权限来自不同文件；不存在的路径与链接叶节点仍在打开前拒绝。
- `read_files` now uses one bounded prefetch reader per request and reuses its workers across groups
  instead of spawning and joining threads for every group; results keep request order, a single-file
  read stays on the caller thread, and early stops and drops join the workers.
- `read_files` 现在每次请求只用一个有界预取读取器，在各组之间复用工作线程，不再为每组创建并回收线程；
  结果保持请求顺序，单文件读取仍在调用线程完成，提前停止与释放时都会等待工作线程结束。
- Unix search walks now take the symlink answer from the metadata of the entry the opened directory
  enumerated instead of re-statting its display path, so a renamed ancestor cannot turn a valid
  handle into a spurious lookup error; Windows keeps its host metadata check.
- Unix 搜索遍历现在用已打开目录枚举条目时取得的元数据判断符号链接，不再对显示路径重新 `stat`，
  避免祖先目录改名后把有效句柄变成误报的查找错误；Windows 仍保留宿主元数据检查。
- Niubash selection now reuses one immutable module-level member checklist with prebuilt names,
  normalized relative paths, and expected sizes instead of rebuilding entries on every call; every
  selection still joins each relative path with the live tree directory and `lstat`s every pinned
  member, with no cross-call filesystem cache.
- Niubash 选择现在复用模块级只读成员清单（预建名称、规范化相对路径与期望大小），不再每次重建条目；
  每次选择仍会把相对路径与实时目录拼接并 `lstat` 全部固定成员，不跨调用缓存文件系统状态。
- The retired component row modules and compatibility forwarders are gone: `src/components/`,
  `src/legacy/`, `src/compat/`, `src/modes/`, `src/file/`, `src/panel/`, `src/tui/` and `src/client/`
  are removed, and `package.json` now exports only the package root plus the non-row contracts
  (`./client`, `./policy`, `./prompt-injection`, `./ptc-sdk`, `./integration`, `./locale/*.json` and
  `./package.json`). A saved profile row naming a retired specifier is skipped by the Loader without
  failing boot; old tool-name aliases and the `lean-ptc` section migration still apply on load. The
  panel template now lives at `src/ui/panel/panel.html`, and the browser entry and its stylesheet are
  composed from `src/ui/settings/` into the unchanged `lib/client.js` artifact.
- The single row now installs the `shellPolicy: "deny-host-shell"` gate itself, so its per-agent
  restriction and pre-execute refusal survive the removal of the legacy shell row.
- `engines.dsh` and `peerDependencies["@deepseek-ai/dsh"]` are both
  `>=0.3.0-rc.1 <0.3.1-0`. This is the SemVer spelling of the blueprint's 0.3.0 RC1-intent: the
  literal `rc1` comparator would exclude the published `rc.1` through `rc.4` release candidates, and
  `<0.3.1` would still admit `0.3.1-0`. The declared range accepts `0.3.0-rc.1` through `0.3.0-rc.4`,
  the stable `0.3.0` and build-metadata spellings, and rejects `0.2.x`, alpha/beta/`rc.0`, and the
  whole `0.3.1` line.
- 旧组件行模块与兼容转发已清除：删除 `src/components/`、`src/legacy/`、`src/compat/`、`src/modes/`、
  `src/file/`、`src/panel/`、`src/tui/` 与 `src/client/`；`package.json` 只再导出包根与非行公共契约
  （`./client`、`./policy`、`./prompt-injection`、`./ptc-sdk`、`./integration`、`./locale/*.json` 与
  `./package.json`）。旧 profile 中写着已退役行名的条目会被 Loader 跳过，不会导致启动失败；旧工具名
  别名与 `lean-ptc` 分区迁移仍在加载时生效。面板模板改为 `src/ui/panel/panel.html`，浏览器入口与
  样式由 `src/ui/settings/` 构建成路径不变的 `lib/client.js`。
- 单行现在自己安装 `shellPolicy: "deny-host-shell"` 门禁，旧 shell 行删除后按 agent 屏蔽与
  pre-execute 拒绝行为仍保留。
- `engines.dsh` 与 `peerDependencies["@deepseek-ai/dsh"]` 均为 `>=0.3.0-rc.1 <0.3.1-0`。这是蓝图
  “0.3.0 RC1 起且仅限 0.3.0 周期”意图的 SemVer 写法：字面 `rc1` 比较符会排除已发布的
  `rc.1` 至 `rc.4`，而 `<0.3.1` 仍会接受 `0.3.1-0`。新范围接受 `0.3.0-rc.1` 至 `0.3.0-rc.4`、
  稳定 `0.3.0` 及 build 元数据写法，拒绝 `0.2.x`、alpha/beta/`rc.0` 与整条 `0.3.1` 线。

- The opt-in review snapshot CLI now lives only in `src/cli/review.ts`: its previous `src/review/`
  modules (command, process runner, merge probe and snapshot builder) are folded into that single
  module, `src/review/` is removed, and `bin/dsh-ops.mjs` plus `test/review-snapshot.test.mjs` import
  the new path. The `dsh-ops review snapshot` command, its arguments and its output are unchanged.
- 审阅快照 CLI 现在只保留在 `src/cli/review.ts`：原先 `src/review/` 下的命令、子进程执行器、合并探测与快照构建
  模块合并进该单文件，`src/review/` 已删除，`bin/dsh-ops.mjs` 与 `test/review-snapshot.test.mjs` 改为导入新路径。
  `dsh-ops review snapshot` 命令、参数与输出保持不变。
- PTC batch-call guidance is split into `src/ptc/teaching.ts` (shipped lesson, sandbox/loader/output
  rewrites and notice text), `src/ptc/analyzer.ts` (static program shape and violations) and
  `src/ptc/latch.ts` (the per-turn latch over the three categories); there is no `batching-guidance.ts`
  module, and consumers import these modules directly: `src/publication/ptc.ts` for delivery and
  `test/batching-guidance.test.mjs` for analysis and latching.
  The surface lock reads the DSH 0.3.0 scoped name view only and degrades to no lock with
  one warning when it is unavailable; `src/ptc/registry.ts` is the single `PtcToolRegistry` root
  mount point. Progressive discovery retires the PTC presentation when the selected root stops
  being a PTC registry, without a legacy section fallback. `ops_bash` is now authored through the
  DSH 0.3.0 `defineTool` pipeline while keeping its invocation validator and error diagnoses.
- PTC 批量调用教学拆分为 `src/ptc/teaching.ts`（随包教学文本、sandbox/loader/output 改写与提示文本）、
  `src/ptc/analyzer.ts`（程序静态形态与违规判定）与 `src/ptc/latch.ts`（三个类别按轮次的提示锁定）；
  不存在 `batching-guidance.ts` 模块，消费者直接从这些模块导入：`src/publication/ptc.ts` 导入教学与锁定，
  `test/batching-guidance.test.mjs` 导入分析与锁定。surface lock 只读取 DSH 0.3.0 的按 scope 名称视图，
  缺失时降级为无锁并只警告一次；`src/ptc/registry.ts` 是 `PtcToolRegistry` 根注册表的唯一挂载点。
  渐进发现按当前选中的根是否为 PTC 注册表收起 PTC 呈现，不再回退到旧 section 探测。
  `ops_bash` 改由 DSH 0.3.0 `defineTool` 流水线定义，同时保留调用参数校验与错误诊断。
- Host bindings now converge in `src/host` on the DSH 0.3.0 native host APIs: the tool-registry
  boundary reads the selected Native/PTC roots and scoped registrations directly, records masked
  names per scope and conditionally includes tools through the host's inclusion view, while the
  working-directory, sandbox-policy, tool-definition and client-control bindings live beside it.
  The old `src/adapter/dsh` compatibility layer, dual-dialect tool-registry branches, activation-time
  host version gates and root double-reads are removed, and every product import now consumes `src/host`.
  Diagnostics no longer probe or report a runtime version: `engines.dsh` is the only compatibility
  declaration, and the host loader enforces it.
- 宿主绑定已收敛到 `src/host` 并直接使用 DSH 0.3.0 原生宿主接口：工具注册表边界读取当前
  Native/PTC 根与按 scope 的注册视图，按 scope 记录 masked names，并通过宿主的 inclusion 视图
  条件包含工具；工作目录、sandbox policy、工具定义和客户端控件绑定也移动到同一层。旧的
  `src/adapter/dsh` 兼容层、双方言工具注册表分支、激活期宿主版本门和 root 双读已删除，所有产品
  导入都改为消费 `src/host`。诊断不再探测或报告运行时版本：`engines.dsh` 是唯一的兼容性声明，
  由宿主加载器负责判定。
- Resolve `@deepseek-ai/dsh-llm` in `loadUserMessage()` from the running host entry and profile layer
  (matching `loadScopes()`), fixing `ERR_MODULE_NOT_FOUND` in `OPS (PTC)` when `dsh-ops` is installed
  in a profile tree without a local copy of `@deepseek-ai/dsh-llm`. Also guard batching-guidance
  delivery in `src/publication/ptc.ts` so a `loadUserMessage()` failure warns and skips the guidance
  message instead of failing the turn.
- `loadUserMessage()` 现在与 `loadScopes()` 一致，从运行中的宿主入口与 profile 层解析
  `@deepseek-ai/dsh-llm`，修复 `dsh-ops` 安装在不含本地 `@deepseek-ai/dsh-llm` 的 profile 目录时
  `OPS (PTC)` 报 `ERR_MODULE_NOT_FOUND` 的问题。同时为 `src/publication/ptc.ts` 的批量调用引导投递
  加上异常保护，解析失败时仅记录警告并跳过该引导消息，不再导致整个对话轮次失败。
- Remove the repository-only benchmark suite and its references: the `bench/` tree, its 24 `test/bench-*.test.mjs` suites, `.github/workflows/benchmark-gates.yml`, the six `npm run bench:*` scripts, the `bench/` entries in `.gitignore`, `scripts/host-smoke.mjs`, and the ten benchmark documents. Hard references in `test/resident-tools.test.mjs`, `test/docs-facts.test.mjs`, `test/ops-panel-collect.test.mjs` and `scripts/check-workflows.mjs` are decoupled, so tests, lint and CI no longer depend on the benchmark repository.
- 移除仅存在于仓库的 benchmark 套件及其全部引用：`bench/` 目录、24 个 `test/bench-*.test.mjs` 套件、`.github/workflows/benchmark-gates.yml`、6 条 `npm run bench:*` script、`.gitignore` 中的 `bench/` 条目、`scripts/host-smoke.mjs` 以及 10 篇 benchmark 文档；`test/resident-tools.test.mjs`、`test/docs-facts.test.mjs`、`test/ops-panel-collect.test.mjs` 与 `scripts/check-workflows.mjs` 中的硬引用已解耦，测试、lint 与 CI 不再依赖 benchmark 仓库。
- `package.json` is now the single version authority for the native worker: `native/Cargo.toml` declares the version once in `[workspace.package]`, `dsh-ops-core` follows it through `version.workspace = true` instead of carrying its own stale 0.5.4, and `scripts/validate-manifest.mjs` fails when the Rust workspace version drifts from `package.json.version` or the worker crate declares a version of its own. The worker now reports the package version from `--version`.
- `package.json` 现在是 native worker 的唯一版本权威：`native/Cargo.toml` 只在 `[workspace.package]` 声明一次版本，`dsh-ops-core` 通过 `version.workspace = true` 跟随，不再自带落后的 0.5.4；`scripts/validate-manifest.mjs` 在 Rust workspace 版本与 `package.json.version` 漂移、或 worker crate 自行声明版本时直接失败。worker 的 `--version` 现在报告包版本。
- The composition root, presets and publication policy now speak only the DSH 0.3.0 native registry: every mode reads one `ModePlan` field set (JSON directory, POSIX Bash, PowerShell replacement, settings surface and batching default) instead of branching on mode ids or a parallel `typedDiscovery` gate, and the consumer assembly layer lives in `src/assembly`. Official-tool hiding uses only `ctx.tools.restrict()` with the `tools/pre-execute`/`tools/post-execute` pipeline; the per-scope `setHosts` mask wrapper is removed, the ops-ptc preset no longer adapts to 0.2.x/alpha host dialects, and spill retention defaults move into the merged configuration so `cordis.patch.yml` names only deliberate deviations.
- 组合根、preset 与发布策略现在只使用 DSH 0.3.0 原生注册表接口：每个模式读取同一组 `ModePlan` 字段（JSON 目录、POSIX Bash、PowerShell 替换、设置页面形态与批量引导默认值），不再按模式名分支或维护平行的 `typedDiscovery` gate，装配层迁至 `src/assembly`。官方工具隐藏只通过 `ctx.tools.restrict()` 与 `tools/pre-execute`/`tools/post-execute` 流水线完成，按 scope 的 `setHosts` 蒙版包装已删除；ops-ptc preset 不再适配 0.2.x/alpha 宿主方言；spill 保留默认值移入合并配置，`cordis.patch.yml` 只写出显式偏离。
- An execution host registry now keeps step identity on the offered copy and ownership on its `origin` chain: a host over a PTC registry still offers only its program entry, resolves binding publications through the scope's registrations, and requires the captured step to declare the offered program copy. A PTC step captured before the host selection therefore cannot adopt the host copy, while the host-wrapped root still admits its declared bindings.
- 执行宿主注册表现在把步骤身份保留在所提供的副本上，并把归属沿 `origin` 链追溯：覆盖 PTC 注册表的宿主仍只提供程序入口，通过 scope 的注册视图解析绑定发布，并要求捕获的步骤声明所提供的程序副本。因此在宿主选中前捕获的 PTC 步骤无法采用宿主副本，而宿主包装后的根仍会承认其声明的绑定。
- Publication admission is now synchronous only: `whenSync` evaluates synchronous presentation predicates, asynchronous presentation must provide `presentSync`, and an `async present` without it is neither called nor accepted as a verdict. Native, PTC and discovery admission route PTC scope detection through the synchronous `isPtcScopeSync` probe, including when an execution host wraps the root.
- 发布授权准入现在只走同步路径：`whenSync` 只求值同步呈现谓词，异步呈现必须提供 `presentSync`，缺少它的 `async present` 既不会被调用，也不会被当作准入结论。Native、PTC 与渐进发现的准入都通过同步 `isPtcScopeSync` 探测判定 PTC scope，包括执行宿主包装根的情况。
- Runtime prompts, release checks, the NOTICE source note and both READMEs now name the pinned 1.5.8 payload; code reads that version from the loaded manifest instead of repeating it.
- 运行提示、发布检查、NOTICE 来源说明与双语 README 现在统一指向固定的 1.5.8 载荷；代码从已加载的清单读取版本，不再重复书写。

- Creating a session no longer re-resolves the sandbox authority of every live session:
  `mountSessionBash` narrows the `agent/created` and `tools`-injection reconcile to the
  entry it just attached, and a full pass requested during the same burst still supersedes
  that narrowing (#1143).
- A publication answers "does a source exist for my tool" with one `registered(name, scope)`
  read per ancestor instead of rebuilding the whole tools table, and a publication that holds
  no grant and has published nothing returns without probing at all. Every `tools/change`
  used to cost O(publications × tools), which is the first profile entry in #1301.
- 新建会话不再重新解析每个存活会话的沙箱权限：`mountSessionBash` 把 `agent/created` 与
  `tools` 注入触发的 reconcile 收窄到刚挂载的那个条目，同一批次里请求的全量通过仍然优先于
  收窄（#1143）。
- publication 判断"我的工具来源是否存在"时，改为每个 ancestor 只做一次
  `registered(name, scope)` 读取，不再重建整张工具表；没有 grant、也没有发布过定义的
  publication 直接返回、不做任何探测。此前每一次 `tools/change` 都要付
  O(publications × tools)，正是 #1301 profile 的第一名。
## [0.5.11] — [OPS-PTC and catalog maintenance](release-notes/v0.5.11.md)

- Text inspection no longer repeats the last line of the previous page when paging a legacy
  `offset: 0` request. `offset` is a 1-based line number, but `0` is legacy for "first line", so
  `offset=0` and `offset=1` both start at line 1 and must both resume at line 2; the resumption base
  was the raw argument, so `offset=0` reported `nextOffset: 1` and returned line 1 again. The base is
  now the skipped line count plus one, matching the hex path's `end.div_ceil(16) + 1` (#1045).
- 文本查看在 legacy `offset: 0` 续页时不再重复上一页末行。`offset` 是 1-based 行号，但 `0` 是
  "从第 1 行开始" 的旧写法，因此 `offset=0` 与 `offset=1` 都从第 1 行开始、也都应续到第 2 行；原
  实现把原始参数当作续页基准，于是 `offset=0` 返回 `nextOffset: 1` 并再次返回第 1 行。现在基准改为
  "已跳过的行数 + 1"，与 hex 路径的 `end.div_ceil(16) + 1` 一致（#1045）。
- `ops_grep` in `outputMode: "definitions"` now honours `lineNumbers: false`. That branch hard-coded
  `index + 1`, so the declarations kept real line numbers while `content` returned `0`; both modes now
  answer the same way (#1045).
- `ops_grep` 的 `outputMode: "definitions"` 现在遵守 `lineNumbers: false`。该分支写死了 `index + 1`，
  导致声明行仍带真实行号，而 `content` 模式返回 `0`；现在两种模式行为一致（#1045）。
- Verify clipped matches through the PTC hex reader using `matchByte`. Original recovery work: @buguoshixc (#1117, #1113); typed output support: #1267.
- 验证 PTC 可按 `matchByte` 从十六进制视图找回被截断的匹配内容。原始定位功能由 @buguoshixc 贡献（#1117、#1113），类型支持见 #1267。
- The ops-ptc batching lesson is no longer injected into a Native executor. A row mounted under an
  executor without `run_code` cannot run the root program the lesson teaches, so delivery now checks
  the same PTC-presentation predicate that gates tool registration. A step with nothing to deliver
  also skips the presentation probe entirely, and a notice a Native step could not use stays queued
  instead of being dropped (#1045).
- ops-ptc 的批量调用教学不再注入 Native executor。挂在没有 `run_code` 的执行器下时，模型无法执行
  教学所讲的根程序，因此投递改用与工具注册相同的 PTC 呈现判定。无内容可投递的步骤整体跳过呈现探测，
  Native 步骤用不上的提醒保留在队列中而非被丢弃（#1045）。
- Text inspection treats legacy `offset: 0` as line 1 when checking continuation progress.
  It offers a cursor for the first unconsumed line after a page that read at least one complete
  line, and leaves the hex recovery action available if the page made no progress (#1045).
- 文本查看按第 1 行判断 legacy `offset: 0` 的续页进度。读完至少一整行时，游标指向第一条尚未
  读完的行。没有进展时，可继续使用十六进制查看操作（#1045）。
- Raise the legacy catalog wizard output ceiling to 128,000 tokens for up to 20 tools. Larger inventories still require explicit batch review (#1205, #1219).
- 旧版目录向导在工具不超过 20 个时将输出上限提高至 128,000 Token；更大的目录仍需逐批确认（#1205、#1219）。
- Restore inherited OPS settings from the drawer with explicit confirmation and a revision check. Resetting a draft still makes no write (#1287).
- 抽屉新增「完全重置 OPS 配置」，二次确认并校验版本后恢复继承配置；原「重置」仍只撤销草稿（#1287）。
- Browse one directory with `ops_glob` without a pattern, request joined text in PTC and get path and edit recovery hints. `ops-ptc` adds `ops_remove` to permitted residents and pairs outcome-focused guidance with rules for the current step’s callable tools (#1283).
- `ops_glob` 省略模式即可浏览单层目录；PTC 支持合并文本读取，并改进路径与编辑冲突的恢复提示。`ops-ptc` 在权限允许时默认常驻 `ops_remove`，并按任务目标和本步可调用工具生成系统提示（#1283）。
- Send a fresh session routing id with every catalog-wizard model call, including maintenance proposals, so OpenCode Go receives the routing header it requires (#1256).
- 每次目录向导模型调用（含整理提案）都发送独立的会话路由 ID，让 OpenCode Go 收到它要求的请求路由头（#1256）。
- Verify JSON-safe batching examples with partial search results and mixed read outcomes. Original contribution: @ViscaOwO (#1086, #1060).
- 验证批量调用示例在搜索结果不完整、文件读取部分失败时仍能输出无损 JSON。原始贡献：@ViscaOwO（#1086、#1060）。
- Keep explicitly pinned catalog host targets visible across turns and agents without bypassing host permissions. Restore the official question panel and accept byte offsets on clipped grep results (#1273, #1280, #1263, #1267).
- 显式固定的目录宿主工具跨轮、跨智能体保持可见，仍受宿主权限限制；恢复官方提问面板，允许截断搜索结果保留字节偏移（#1273、#1280、#1263、#1267）。
- Show runtime progress, confirm cancellation and retain catalog feedback. Review large inventories in bounded batches and verify bindings before reloading the row. Distinguish empty, truncated and invalid legacy answers (#1259, #1261, #1284, #1205, #1219).
- 设置页显示运行进度、确认取消并保留目录回执。大目录分批确认，配置重载前先验证绑定。旧向导区分空正文、额度截断与格式错误（#1259、#1261、#1284、#1205、#1219）。

## [0.5.10] — [ops-ptc default Bash](release-notes/v0.5.10.md)

- Publish `ops_bash` in the default `ops-ptc` surface: POSIX uses the host Bash and Windows keeps its Niubash/explicit-path resolution. Preserve `bash:false`, the global gate, session confinement and other built-in POSIX modes (#1265).
- `ops-ptc` 默认工具面发布 `ops_bash`：POSIX 使用宿主 Bash，Windows 保留 Niubash/显式路径解析；尊重 `bash:false`、全局开关、会话沙箱及其它内置 POSIX 模式的原有行为（#1265）。

## [0.5.9] — [DSH 0.3.0 and PTC](release-notes/v0.5.9.md)

- Accept DSH from `0.3.0-alpha.1` through `0.3.0`, including `0.3.0-rc.3`, at installation and activation (#1248).
- 安装和激活时支持 DSH `0.3.0-alpha.1` 至 `0.3.0` 正式版，包含 `0.3.0-rc.3`（#1248）。
- Release unused PTC selections after a completed user turn, deduplicate directory labels and share OPS SDK output types in both PTC modes.
- 每轮用户问答完成后回收未调用的动态工具，精简目录重复名称，在两种 PTC 模式下复用 OPS 输出类型。
- Limit catalog dismissal to the current conversation, batch whole sources, and distinguish Team activation from tool selection.
- 工具整理提醒仅在当前会话跳过，按来源整组分批，并区分 Team 启用条件与工具选择状态。
- Suggest missing tools in blank OPS PTC sessions. Review a dedicated draft before spending quota, merge accepted entries and check next-step bindings (#1235).
- 在空白 OPS PTC 会话中提示新工具。专用草稿由用户发送后才消耗额度，合并有效条目并检查下一步挂载（#1235）。
- Restore official core capabilities in the compact `ops-ptc` preset: replace the five-entry allowlist with an explicit drop list so the upstream `compaction` group (`compaction-basic`, `command-compact`, `tool-result-pruner`), `command-goal`, `tool-goal`, `planning` (`plan-mode`), `tool-todo`, and `present` rows mount again. Keep their visible tools (`create_goal`, `get_goal`, `update_goal`, `todo_write`, `present`, `exit_plan_mode`) in the surface lock's allowlist so the directory does not hide them (#1209).
- 恢复紧凑 `ops-ptc` 预设的官方核心能力：用显式的丢弃列表取代五项白名单，让上游 `compaction` 组（`compaction-basic`、`command-compact`、`tool-result-pruner`）、`command-goal`、`tool-goal`、`planning`（`plan-mode`）、`tool-todo` 与 `present` 行重新挂载。在 surface lock 放行名单中保留这些官方工具（`create_goal`、`get_goal`、`update_goal`、`todo_write`、`present`、`exit_plan_mode`），避免目录重新把它们藏起来（#1209）。

- Support YAML-only `personaSuffix`, `compactionThresholdRatio`, and `compactionRetries` on the `ops-ptc` row: registration merges `personaSuffix` into `persona.config.suffix` (bounded to 8192 bytes and 120 lines without control/format characters) and applies any supplied overrides to the existing `compaction-basic.config`, while keeping `presets/ops-ptc.patch.yml` byte for byte upstream (#1121).
- `ops-ptc` 行新增仅 YAML 可配的 `personaSuffix`、`compactionThresholdRatio` 与 `compactionRetries`：注册时将 `personaSuffix`（限制 8192 字节 / 120 行且拒绝控制与格式字符）合并进 `persona.config.suffix`，并将压缩配置合并进 `compaction-basic.config`；未配置保持原样，随包片段 `presets/ops-ptc.patch.yml` 仍与上游逐字一致（#1121）。

- Accept `instructionFileCandidates` on the `ops-ptc` row: registration merges the list into that preset's `agent-instructions` row, so the shipped `presets/ops-ptc.patch.yml` fragment stays byte for byte upstream, `--check` is unaffected, and a profile's own instruction file candidates no longer fall back to the host defaults whenever the preset is selected (#1083).
- `ops-ptc` 行接受 `instructionFileCandidates`：注册时把该列表合并进预设的 `agent-instructions` 行，随包片段 `presets/ops-ptc.patch.yml` 仍与上游逐字一致、`--check` 不受影响，profile 自己的指令文件候选不会再因为选中该预设而退回宿主默认（#1083）。

- Keep inherited host bindings in `ops-ptc` without a custom catalog. Explicit `toolIndexFile` profiles retain the scope lock.
- `ops-ptc` 未配置自定义目录时保留宿主工具绑定；显式配置 `toolIndexFile` 的预设继续启用作用域锁。
- Start `ops-ptc` with seven resident OPS tools and skills, share repeated output types, hide inherited official file tools and open catalog maintenance as an official PTC draft (#1220, #1206).
- `ops-ptc` 默认常驻七项 OPS 工具并恢复技能，复用重复输出类型，隐藏继承的官方文件工具。工具目录维护改为打开官方 PTC 草稿（#1220、#1206）。
- Show batching trajectories only where all example tools are reachable. A loader-less scope with only exact-path file inspection gets a matching example (#1062).
- 批量调用教案只展示所需工具均可达的轨迹。没有加载器且只能按精确路径读取文件时，改用对应的读取示例（#1062）。
- Fix optional legacy wizard regeneration and live updates (#1212). Review changes before saving, preserve existing tools by default and verify a backup before explicit replacement. Active OPS PTC sessions refresh without a restart.
- 修复可选旧版目录向导重新生成时覆盖旧条目、保存后当前会话不更新的问题（#1212）。保存前可核对差异，默认保留旧条目。明确选择替换时先备份并校验，保存后无需重启 OPS PTC 会话。
- Extend DSH compatibility from `0.2.3-0` through stable `0.3.0`, including rc.3 and rc.4. Accept Cordis `4.2.0-alpha.3` and require both alpha.3 registry suites in the release gate (#1254).
- 扩展 DSH 兼容范围，从 `0.2.3-0` 到 `0.3.0` 正式版，含 rc.3 和 rc.4。补充 Cordis `4.2.0-alpha.3` 声明，恢复两套 alpha.3 注册表测试的发布门禁（#1254）。

## [0.5.8] — [DSH 0.3 / OPS PTC](release-notes/v0.5.8.md)

- Record the Windows local gate recipe: run from a short task root (about 40 characters or less) with only `TEMP`/`TMP` shortened, keep `USERPROFILE`, `DSH_HOME` and the npm cache inside that root, and prewarm `semver@7.8.6`'s packument before the isolated npm-pack consumer. The recipe removes the three environment failures (`niubash-preparation`, `niubash-workspace-mode`, `niubash-consumer`) with no source, assertion or deadline change; see [the recipe record](TASK-0142-门禁环境配方修复记录.md) and the Windows sections of [ci.md](ci.md) and [ci-troubleshooting.md](ci-troubleshooting.md).
- 记录 Windows 本地门禁配方：在短任务根（约 40 字符以内）下运行，只缩短 `TEMP`/`TMP`，`USERPROFILE`、`DSH_HOME` 与 npm 缓存都留在该根内，并在隔离的 npm-pack consumer 前预热 `semver@7.8.6` 的 packument。该配方消除三套环境失败（`niubash-preparation`、`niubash-workspace-mode`、`niubash-consumer`），源码、断言与超时零改动；见[配方修复记录](TASK-0142-门禁环境配方修复记录.md)与 [ci.md](ci.md)、[ci-troubleshooting.md](ci-troubleshooting.md) 的 Windows 小节。
- Land the rc.1 release-gate criterion: `alpha3-tools-compat` and `alpha3-publication-compat` leave the release gate's execution list (maintainer decision 2026-12-14; outside the supported host surface per TASK-0133) while their files and assertions stay. The gate hands the registered list to the runner, counts them as skipped and never as passed, and fails if one is deleted, renamed or executed. Record the `settings-wizard` symlink environment limitation and the five TASK-0129 W-R3 written exemptions (failing, not passed, assertions unchanged) in [the rc.1 gate criterion](TASK-0143-rc.1发布门禁口径.md). `npm test` and `npm run verify` still run every suite.
- 落地 rc.1 发布门禁口径：`alpha3-tools-compat` 与 `alpha3-publication-compat` 移出门禁执行清单（维护者 2026-12-14 裁决；按 TASK-0133 不在支持面），文件与断言保留；门禁把登记清单交给 runner，两套计为 skipped、永不计通过，并在文件被删除/改名或被实际执行时失败。`settings-wizard` 符号链接环境限制与 TASK-0129 五套 W-R3 书面豁免（失败但不计通过、断言不动）登记在 [rc.1 门禁口径](TASK-0143-rc.1发布门禁口径.md)。`npm test` 与 `npm run verify` 仍执行全部套件。
- Report a catalog-wizard registry that fails while enumerating as `failed` instead of `unavailable`, while a host that exposes no reader still reports `unavailable`; a host whose only enumerable reader is `getAll()` remains readable, so the wizard no longer hides a catalogue it can receive.
- 目录向导对“读取时抛错”的工具注册表报 `failed` 而不是 `unavailable`；宿主完全不提供读法时仍报 `unavailable`。仅暴露 `getAll()` 的宿主保持可枚举，向导不再把本可读取的目录判为不可用。
- Known environment limitation (test gate; carry into the release notes as a separate item): the `settings-wizard` symlink check needs `SeCreateSymbolicLinkPrivilege` or Developer Mode. The current gate image has neither, so the suite reports 16/17 and that single case is a documented exemption, not a pass; no assertion was relaxed. Enabling the capability and re-running `node test/run.mjs settings-wizard` reaches 17/17 and lifts the exemption. See `docs/TASK-0131-W-R5-载荷与环境裁定-证据记录.md` §3 and §7.2.
- 已知环境限制（测试门禁；发布说明中单列）：`settings-wizard` 的符号链接检查需要 `SeCreateSymbolicLinkPrivilege` 或 Developer Mode。当前门禁镜像两者都没有，因此套件为 16/17，该条记为书面豁免而不是通过，断言未做任何放宽；管理员开启能力后重跑 `node test/run.mjs settings-wizard` 达到 17/17 即解除。证据见 `docs/TASK-0131-W-R5-载荷与环境裁定-证据记录.md` §3 与 §7.2。
- Lock the declared host surface to the exact allowlist `0.3.0-alpha.1 || 0.3.0-rc.1 || 0.3.0-rc.2` in `engines.dsh`, the DSH peer and the lockfile root: every 0.2.x release and preview, every other 0.3.0 prerelease, the 0.3.0 release and later versions are refused, and no future host is promised. `validate-manifest`, `host-metadata` and `integration-host-floor` assert the same accept/reject matrix.
- 在 `engines.dsh`、DSH peer 与锁文件根节点把宿主声明收紧为精确白名单 `0.3.0-alpha.1 || 0.3.0-rc.1 || 0.3.0-rc.2`：所有 0.2.x 正式版与预发行、其它 0.3.0 预发行、0.3.0 正式版及之后版本都会被拒绝，不承诺未来适配；`validate-manifest`、`host-metadata`、`integration-host-floor` 断言同一矩阵。
- Refresh the host-integration fact base for rc.1 (both languages), label the alpha.1-only records as historical where their contract survives, and record the isolated rc.1 host smoke (bundle load, tool table, settings render, worker execution) plus the Windows `JOB_OBJECT_LIMIT_BREAKAWAY_OK` measurement and its conclusion.
- 刷新 rc.1 宿主集成事实底座（双语），对仍适用契约的 alpha.1 记录标注历史，并记录隔离 rc.1 宿主冒烟（bundle 加载、工具表、设置页渲染、worker 执行）与 Windows `JOB_OBJECT_LIMIT_BREAKAWAY_OK` 定向实测及结论。
- Isolate the test runner from the caller's directory layout: every suite now runs under a fixed, per-checkout temporary root outside the repository (ambient TEMP, then the account's own temporary directories), with a private pair of sibling directories below that root as `DSH_HOME` and TEMP/TMP. A fixture root inside the checkout used to resolve the checkout's `node_modules` by walking up the tree and inherit an ACL that refused the harness's owner claim, so `preset-registration` answered differently depending on where TEMP pointed. The runner also runs `permissions` and `niubash-faces-consistency` exclusively after the pool (their real PowerShell/ACL, host, PTC and per-face spawn work fits the unchanged deadlines alone but exceeded them alongside the pool), pre-warms the legacy MSYS fixture for `permissions` outside that suite's deadline, and gives the suites that execute the staged Niubash payload (`niubash-faces-consistency`, `niubash-security-host`) a private copy below their own home, so the shared staged tree is never executed or written concurrently.
- 隔离测试运行器与调用方的目录布局：每套件现在运行在仓库外固定的、按检出区分的临时根下（先取 ambient TEMP，再取账户自身的临时目录），并在其下拥有一对并列目录，分别作为 `DSH_HOME` 与 TEMP/TMP。此前夹具根位于检出区内时，会沿目录上溯解析到检出区的 `node_modules`，并继承一个拒绝夹具所有者声明的 ACL，导致 `preset-registration` 随 TEMP 指向而变绿或变红。运行器还把 `permissions` 与 `niubash-faces-consistency` 放到并行池结束后独占运行（其真实 PowerShell/ACL、宿主装配、PTC 启动与逐个 face 的启动探测在未改的期限内独占可通过，与并行池同时运行则超期），在 `permissions` 期限开始前预热 legacy MSYS 夹具，并让真正执行 staged Niubash 载荷的 `niubash-faces-consistency` 与 `niubash-security-host` 在自己的 home 下使用私有副本，共享 staged 树不再被并发执行或写入。
- Move the development host tree to DSH `0.3.0-rc.1` (32 `@deepseek-ai/dsh-*` packages, Cordis `4.2.0` stable, `cosmokit` `1.10.0`, `schemastery` `3.20.0`), add `0.3.0-rc.1` to the declared DSH range and `~4.2.0` to the Cordis peer range, and keep the manifest gate's accept/reject matrix in step. The host's removed `dsh-client-ui-rewind` package has no reference in this plugin.
- 开发依赖树切换到 DSH `0.3.0-rc.1`（32 个 `@deepseek-ai/dsh-*` 包、Cordis `4.2.0` 稳定版、`cosmokit` `1.10.0`、`schemastery` `3.20.0`）；声明的 DSH 范围加入 `0.3.0-rc.1`、Cordis peer 加入 `~4.2.0`，清单门禁的接受/拒绝矩阵同步；宿主移除的 `dsh-client-ui-rewind` 在本插件中零引用。
- Declare DSH `0.2.3-alpha.3`, and every pre-`0.3.0` host, outside the supported host surface: the support claim is exactly `0.3.0-alpha.1` and `0.3.0-rc.1`, and no later release is promised. The declared install range is unchanged. The `alpha3-tools-compat` and `alpha3-publication-compat` suites are kept with unchanged assertions as a written registration, listed as unsupported in [the registration record](TASK-0133-alpha.3不支持面登记与复核证据.md), and are expected to fail instead of being silently deleted or skipped.
- 声明 DSH `0.2.3-alpha.3` 及所有 `0.3.0` 以前的宿主不在受支持宿主面内：支持面仅精确版本 `0.3.0-alpha.1` 与 `0.3.0-rc.1`，不承诺后续版本；声明的安装范围不变。`alpha3-tools-compat` 与 `alpha3-publication-compat` 两套测试保留原断言作为书面登记，在[登记记录](TASK-0133-alpha.3不支持面登记与复核证据.md)中列为不在支持面，按预期失败，不静默删除、不跳过。
- Stop declaring the exact DSH prerelease `0.2.3-0` as supported while keeping the rest of its line: the declared range is now `>=0.2.2-rc.1 <0.2.3-0 || >0.2.3-0 <0.3.0-0 || 0.3.0-alpha.1`, and the manifest gate's accept/reject matrix follows the declaration.
- 不再把 DSH 预发行 `0.2.3-0` 声明为受支持，同时保留同线其余版本：声明范围改为 `>=0.2.2-rc.1 <0.2.3-0 || >0.2.3-0 <0.3.0-0 || 0.3.0-alpha.1`，清单门禁的接受/拒绝矩阵随声明同步。
- Record the manifest boundary in the host-integration docs (both languages): `contributes` stays extension-only because the DSH 0.3 reader registers no `x-` contribution, and `dsh.bundle.platforms` stays omitted because `os` already admits the three supported platforms and the field cannot express architecture. `test/manifest.test.mjs` fails if either decision is reversed without a doc.
- 在宿主集成文档（双语）记录清单边界：DSH 0.3 的读取方不登记任何 `x-` 贡献，因此 `contributes` 只保留扩展字段；`dsh.bundle.platforms` 继续省略，因为 `os` 已恰好允许三个受支持平台，而该字段无法表达架构。两处决定若被反转而未更新文档，`test/manifest.test.mjs` 会失败。
- Document the two temporary admission paths for an incompatible plugin version: the profile's `compatibility.json` exact-pair exemptions and `dsh plugin allow-version` (with the `plugin_manager` equivalents), including what neither one waives.
- 记录不兼容插件版本的两种临时准入路径：profile 的 `compatibility.json` 精确版本对放行，与 `dsh plugin allow-version`（及 `plugin_manager` 的等价入口），并写明两者各自不豁免什么。
- Publish the settings page's CSS as the browser module's `meta().stylesheets` instead of appending a `<style>` element, so the Host's renderer installs it with the module record and removes it when the module is disabled or replaced (R-07).
- 设置页样式改由浏览器模块的 `meta().stylesheets` 发布，不再自行追加 `<style>` 元素；宿主渲染器随模块记录安装样式，并在模块被禁用或替换时移除（R-07）。
- Widen the page's `Switch` binding `title` to `string | undefined`, matching the Host's own declaration so a render site can forward an absent title under `exactOptionalPropertyTypes`; compile-time checks in `row-settings.tsx` and a `tsc` fixture keep both directions asserted (R-09).
- 页面绑定的 `Switch` 的 `title` 放宽为 `string | undefined`，与宿主声明一致，渲染点在 `exactOptionalPropertyTypes` 下可直接转发空标题；`row-settings.tsx` 的编译期校验与一个 `tsc` 夹具同时固定两个方向（R-09）。
- Keep the companion installer behind the Host's access gate: the settings bundle subscribes `remote.pluginManager` only while `pluginManager/listPlugins` is allowed, so a peer without that grant is never asked and receives no install control. The retired `remote.dsh-ops` lookup is gone; the gateway names the service after the declared namespace (`remote.<namespace>`), so only `remote.opsSettings` can answer (R-06, R-10).
- 同伴安装器收进宿主的访问门控：设置包只在 `pluginManager/listPlugins` 被允许时订阅 `remote.pluginManager`，无授权的一端不会被询问，也看不到安装入口。已移除失效的 `remote.dsh-ops` 查找：网关按声明的命名空间命名服务（`remote.<namespace>`），只有 `remote.opsSettings` 能作答（R-06、R-10）。
- Read the DSH 0.3 tool registry through one dual-dialect adapter: `definitions`/`schemas`/`executable`/`resolve`/`view` now have 0.3 equivalents (`registrations.getAll`, `registered`, `names`, `ToolStep`), conditional registrations keep their registered-but-unadmitted state, and a host missing a read fails by naming it instead of returning an empty set.
- 通过统一的双方言适配层读取 DSH 0.3 工具注册表：`definitions`/`schemas`/`executable`/`resolve`/`view` 均有 0.3 等价读法（`registrations.getAll`、`registered`、`names`、`ToolStep`），条件注册保留“已注册未准入”状态；宿主缺少读法时报出成员名而不是返回空集合。
- Keep registration and callability distinct on 0.3: a conditional registration stays readable as the registered state (`registrations`/`registered`), while a step-less callability read asks the host's own scoped entries (`getAll(scope)`), so a replacement restriction is re-derived and lifted against the admission the scope actually has.
- 在 0.3 上区分“已注册”与“可调用”：条件注册仍从注册视图（`registrations`/`registered`）读到，无 step 的可调用性读取改用宿主自身的作用域条目（`getAll(scope)`），替换限制按作用域真实准入重算与抬起。
- The optional OPS sidebar logs service waits, registration failures and recovery, and accepts late `tuiPanels` injection.
- 可选 OPS 侧栏支持迟到的 `tuiPanels` 服务，并记录等待、注册失败和恢复状态。
- Preserve the written file's own `LastWriteTime` on Windows: an atomic replace no longer restores the pre-edit timestamp, so equal-length edits advance mtime and Git or Python no longer reuses stale bytes (#1070, #1072).
- 在 Windows 上保留本次写入的 `LastWriteTime`：原子替换不再回填编辑前的时间戳，等长编辑也会推进 mtime，Git 与 Python 不再复用旧字节（#1070、#1072）。
- Accept the restorable Windows `PINNED` and `UNPINNED` attributes in the metadata whitelist, so pinned files can be replaced atomically (#1096).
- 在元数据白名单中放行可恢复的 Windows `PINNED` 与 `UNPINNED` 属性，被固定的文件也能原子替换（#1096）。
- Share one `definitions` view per scope across publications and invalidate it at `internal/dispatch`, so one `tools/change` costs one scan per scope instead of one per publication (#1104, #1050).
- 同一作用域内共享一份 `definitions` 视图，并在 `internal/dispatch` 阶段失效；一次 `tools/change` 从“每发布项各扫一次”降为“每作用域扫一次”（#1104、#1050）。
- Retire the dead official `tool:read` section in native assemblies by judging each assembly's own admission set, and route the mounted image reader with a disambiguation line (#1085, #1101).
- 按每次装配自身的准入集合退役 native 下失效的官方 `tool:read` 段，并为已挂载的图片读取器补上归属消歧句（#1085、#1101）。
- Bridge both host tool dialects: adapt the DSH 0.2.3-alpha.3 tool registry and Cordis 4.2 contexts through one compatibility layer, and name an unrecognizable tools surface instead of throwing `AggregateError` (#1084).
- 兼容宿主的两种工具方言：通过一层兼容层适配 DSH 0.2.3-alpha.3 的工具注册表与 Cordis 4.2 上下文；工具面无法识别时给出具名错误，而不是 `AggregateError`（#1084）。
- Publish `ops_status` through the shared publication lease so a preset handoff reuses one registration instead of re-registering into a live scope (#1098).
- `ops_status` 改走共享发布租约，预设交接时复用同一注册，不再向活动作用域重复注册（#1098）。
- Support brace alternation, character classes and escaping in glob patterns, and reject malformed patterns with `INVALID_ARGUMENT` before traversal instead of answering zero matches with `scanComplete: true` (#1110).
- glob 模式支持花括号选择、字符类与转义；畸形模式在遍历前以 `INVALID_ARGUMENT` 拒绝，不再返回 0 条却报 `scanComplete: true`（#1110）。
- Make a truncated line reachable through its byte offset: the native hint prints the hex row arithmetic instead of pointing at a non-existent “smaller or binary range” (#1113).
- 截断行可通过字节偏移到达：native 提示改为给出 hex 行偏移算式，不再指向不存在的 “smaller or binary range”（#1113）。
- Keep the batching-guidance completions JSON-safe with `?? null` and conditional spreads, state the lossless-JSON rule, and correct the read-only trajectory comment that contradicted the shipped lesson (#1060, #1062).
- 批量调用教学的完成值改为 JSON 安全（`?? null` 与条件展开），写明 lossless JSON 规则，并修正与随包教案矛盾的只读轨迹注释（#1060、#1062）。
- Materialize the 26 winuxcmd applets the frozen Niubash payload implements and pin the face list to the applet inventory and to real command probes (#973).
- 补齐冻结 Niubash 载荷实际实现的 26 个 winuxcmd applet，并把 face 清单钉到 applet 账目与真实命令探测上（#973）。
- Name the re-grant path when a selected capability has no grant, distinguishing “never selected” from “grant withdrawn” (#784).
- 当已选能力缺少授权时给出恢复路径，区分“从未选中”与“授权被收回”（#784）。

- Give one-time batching lessons and corrective notices distinct message sources, so the full `dsh-ops:batching-guidance` lesson is not mislabeled as a second injection when a later shape notice is delivered.
- 批量调用的一次性教学与后续纠偏使用不同消息来源，避免后续提醒也显示成第二条 `dsh-ops:batching-guidance` 教学注入。重新挂载时，若教学仍在模型可见历史中，则不再投递。
- Replace the typed-SDK `ops-ptc` mode with the compact JSON-directory preset from PR #1080. Its first round exposes exactly two directory APIs as `run_code` program bindings: `ops_discover_tool` and `ops_tool_info`. The catalog is the bundled `catalogs/ops-tools.json` plus any user file appended under DSH home; entries carry a short description and an OPS executor mount point. The plugin-level `ops_status` diagnosis is mounted for `ops-ptc` exactly as for every other built-in mode: it is not a catalog entry, and no selection mounts it. The old `ops_load_sdk` and resident surface are removed from `ops-ptc`; batching guidance remains external. Ordinary `ptc` keeps the typed SDK (#1093).
- 将 `ops-ptc` 从类型化 SDK 模式替换为 PR #1080 的紧凑 JSON 目录预设。首轮以 `run_code` 程序绑定的形式只暴露两个目录 API：`ops_discover_tool` 与 `ops_tool_info`。目录由内置的 `catalogs/ops-tools.json` 与 DSH home 下追加的用户文件组成；条目只含极短说明和 OPS executor 挂载点。插件级 `ops_status` 诊断在 `ops-ptc` 下与其他内置模式一致照常挂载：它不是目录条目，选中任何条目也不会挂载它。旧 `ops_load_sdk` 与常驻面从 `ops-ptc` 移除；批量调用指导保持外置。普通 `ptc` 继续使用类型化 SDK（#1093）。
- Document the verified GitHub Release archive route for DSH alpha.2, separate npm 0.5.5 compatibility from GitHub publication, and clarify Desktop/Web/TUI installation and safe upgrades (#1071).
- 为 DSH alpha.2 补齐已验证的 GitHub Release 归档安装入口，区分 npm 0.5.5 兼容性与 GitHub 发布，并明确 Desktop/Web/TUI 安装及安全升级步骤（#1071）。
- Mount the read-only `ops_status` diagnosis on `ops-ptc` sessions like every other built-in mode; the directory preset previously answered no scope diagnosis while the mount comment claimed all built-in modes did.
- 与其他内置模式一致，为 `ops-ptc` 会话挂载只读诊断 `ops_status`；此前目录预设不回答任何作用域诊断，而挂载处注释却声称所有内置模式都回答。
- Correct both preset documents to reflect that `ops-ptc` registration drops the upstream `compaction` group, including `compaction-basic`.
- 修正两份预设文档中 `ops-ptc` 的压缩说明，明确注册时整组丢弃上游 `compaction`（含 `compaction-basic`）。
- Rewrite the `ops-ptc` section of the configuration reference, which still described the removed typed-SDK surface: state the JSON directory, the two first-round directory APIs, the dropped compaction group, and that `toolIndexFile` is this row's own key while the settings page exposes only `dynamicTools`.
- 重写配置参考里的 `ops-ptc` 一节：原先仍在描述已移除的类型化 SDK 面。改为写明 JSON 目录、首轮两个目录 API、被丢弃的压缩组，以及 `toolIndexFile` 为本行专有键、设置页只暴露 `dynamicTools`。
- Keep user JSON catalog entries out of the system prompt: bundled entries now carry an explicit `ops` trust tag on every branch, so the directory filter cannot empty the default install while user entries stay discoverable and selectable by exact id. Reject Unicode separators, zero-width and bidi characters in catalog names and descriptions, ignore an unreadable user catalog with a logged reason instead of silently dropping the whole `ops-ptc` row, filter the prompt directory by the current sandbox authority, and drop the unreachable `not_found`/`available` fields from `ops_tool_info`.
- 用户 JSON 目录条目不再进入系统提示：内置条目在所有分支都带显式 `ops` 信任标记，渲染过滤因而不会清空默认安装的目录，用户条目仍可通过搜索与精确 id 选中。目录名称与描述拒绝 Unicode 分隔符、零宽与 bidi 字符；用户目录不可读时记录原因后忽略，不再让整个 `ops-ptc` 行静默消失；系统提示目录按当前 sandbox 权限过滤；删除 `ops_tool_info` 中不可达的 `not_found`/`available` 字段。
- Add PTC binding regression coverage for `ops_result` put/page inside `run_code` and an exact `ops_tool_info` description assertion. The real-runtime fixture narrows only the put/page window to `workspace-write` because hosts without cache-only preparation refuse a full-access result cache, and that refusal previously appeared only as a misleading lossless-JSON binding error.
- 为 `run_code` 内的 `ops_result` put/page 增加 PTC 绑定回归覆盖，并精确断言 `ops_tool_info` 的描述。真实运行时夹具只把 put/page 窗口收窄到 `workspace-write`，因为无 cache-only 准备能力的宿主会拒绝 full-access 的结果缓存，而该拒绝此前只表现为误导性的 lossless-JSON 绑定错误。
- Teach the directory step to a loader-less scope that publishes `ops_discover_tool`: the batch-call guidance now renders `## Step 3 - choose a tool` for the `ops-ptc` preset, so the model is told to search the index or select an exact entry instead of being taught a loader this scope does not publish.
- 为发布 `ops_discover_tool` 的无 loader 作用域补上选择工具这一步：批量调用指导在 `ops-ptc` 预设下渲染 `## Step 3 - choose a tool`，提示模型搜索索引或精确选择条目，不再教一个该作用域根本不发布的 loader。
- Keep the upstream `delegation` group when registering `ops-ptc` so the compact directory preset can delegate through `subagent`, `subagent_fork`, and `subagent-control`. Registration previously dropped the group, leaving the model unable to spawn a subagent (#1139). The shipped preset fragment was regenerated from the installed host preset.
- 注册 `ops-ptc` 时保留上游 `delegation` 组，使紧凑目录预设仍可通过 `subagent`、`subagent_fork` 与 `subagent-control` 委派。此前注册时会整组丢弃，导致模型无法启动子代理（#1139）。随包预设片段已依据本机安装的宿主预设重新生成。

- Make the JSON directory the only surface of an `ops-ptc` scope: a new agent-scope lock (`src/ptc/surface-lock.ts`) hides every inherited tool the row may not show, so a profile with web, search or office plugins no longer ships those schemas on every step. Only `ops_` names, the delegation trio (`LOCK_ALWAYS_VISIBLE`, #1139), the host's own file tools (`LOCK_OFFICIAL_TOOLS`) and mounted catalog selections survive; a third-party plugin therefore needs a catalog entry before the model can reach it, and each install logs the hidden names once so a vanished tool is diagnosable. The lock re-derives on every registry change, so a plugin or MCP server that connects mid-session cannot slip into the next step, and a catalog entry whose tool unregistered stops being listed and stops being selectable. Typed discovery stays off whenever the row withholds progressive loading, so the lock cannot outlive the directory that justifies it, and a host without a usable restriction degrades to no lock with one warning. Version 2 catalogs may add `kind: "host"` entries whose `target` names another plugin's tool; selecting one lifts the lock for that name and `ops_tool_info` answers the live registered description. A validated user catalog entry is now listed in the prompt directory as one fixed line, replacing the earlier `source` filter: the single-line printable parser is the trust gate, and `ops_`-prefixed or `run_code` host targets are refused.
- 让 JSON 目录成为 `ops-ptc` 作用域唯一的发布面：新增 `src/ptc/surface-lock.ts`，把该行不该显示的所有继承工具全部藏起来，挂了 web、search 或 office 插件的 profile 不再每步下发那些 schema。只有 `ops_` 名字、委派三件套（`LOCK_ALWAYS_VISIBLE`，#1139）、宿主自带的文件工具（`LOCK_OFFICIAL_TOOLS`）与已挂载的目录选择存活；第三方插件因此必须先有条目描述才能被模型触达，每次安装把被藏的名字记一条日志，「工具凭空消失」才有迹可查。锁在每次宿主注册表变化时重算，会话中途连上的插件或 MCP 服务无法渗进下一步；工具已卸载的目录条目不再列出、也不再可选中。行不授予渐进加载时目录层直接关闭，锁不会比支撑它的目录活得更久；宿主无法施加限制时降级为无锁并打一条 warning。v2 目录可新增 `kind: "host"` 条目，用 `target` 指向其它插件注册的工具；选中即放开该名字的锁，`ops_tool_info` 返回活注册表里的描述。通过校验的用户目录条目现在以固定单行进入提示词目录，取代此前按 `source` 过滤的行为：解析期单行可打印校验是信任闸门，`ops_` 前缀与 `run_code` 的 host 目标一律拒绝。

- Add a catalog wizard to the plugin detail page: one dropdown of the routes the host offers, one button that asks the chosen model for version 2 catalog entries and writes the accepted ones to the row's `toolIndexFile`. The call spends the operator's own provider credentials and quota and only runs on an explicit click. Entries are rebuilt field by field and validated with the reader's own grammar (`isIndexedToolId`, `isCatalogText`, `isHostToolName`); every refusal is reported with its reason; an unusable answer writes nothing; the document is written atomically under the DSH home and read back through `parseToolIndex`; a row with no `toolIndexFile` gets `ops-tools.user.json` plus the setting that reads it; and a row whose configuration cannot be parsed refuses before any model call. The last route is remembered in `$DSH_HOME/dsh-ops/wizard.json`. This is the package's first model call, and the graphical way to express what a hand-written version 2 catalog says anyway: an entry describing a third-party plugin's tool, so it can re-enter a locked `ops-ptc` surface.
- 插件详情页新增目录向导：一个下拉框列出宿主提供的路由，一个按钮让选中的模型给出 v2 目录条目，并把通过校验的条目写进本行的 `toolIndexFile`。调用使用操作者自己的 provider 凭据与额度，且只在显式点击时发生。条目逐字段重建，用读取端同一套语法校验（`isIndexedToolId`、`isCatalogText`、`isHostToolName`）；每次拒绝都带理由上报；一条都用不了的回答什么都不写；文档原子写入 DSH home 并用 `parseToolIndex` 读回校验；未配置 `toolIndexFile` 的行会写入 `ops-tools.user.json` 并配上读取它的设置；配置本身无法解析的行会在任何模型调用之前拒绝。上次使用的路由记在 `$DSH_HOME/dsh-ops/wizard.json`。这是本包第一次调用模型，也是把手写 v2 目录本来就能表达的条目图形化：让描述第三方插件工具的条目重新进入被锁的 `ops-ptc` 发布面。

## [0.5.7] — 2026-11-27 — Patch release

- Preserve sealed panel reports when a merge overlaps session close. Concurrent folds share
  viewer updates, invalid workspaces share one warning per activation, and a live fold hashes
  the same bytes it parses (#976).
- 面板折叠与会话关闭重叠时保留已封存的报告。并发折叠共享查看器更新，无效工作区每次启用
  只告警一次，实时折叠从同一份日志字节生成内容和哈希（#976）。
- Track registry admission per agent, preserve the original failure on cleanup, and restore Bash
  and official-tool replacements when the tools service restarts at the same configuration (#953).
- 按 agent 跟踪注册结果，清理时保留原始失败原因；工具服务按原配置重启后恢复 Bash 和官方工具替换（#953）。
- Pass the agent and selected model into presentation probes so persona variables resolve
  during Native and PTC detection (#954).
- 展示探测带上 agent 和已选模型，让 Native 与 PTC 模式判断时正常解析人设变量（#954）。
- Capture PTC dispatches, job lifecycle, inbox splices and todo writes in the panel. Bash jobs
  pass their host call identities, and a pruned result stays visible when it replaces a row
  in a full view (#698, #909).
- 面板记录 PTC 派发、作业生命周期、收件箱改写和待办写入。Bash 作业传递宿主调用 ID，
  视图满额时保留裁剪后的工具结果（#698、#909）。
- Keep executor edits and other settings in one revision-checked draft, and retranslate save
  notices when the display language changes (#1028).
- 执行器与其他设置共用带修订号的草稿，保存提示随界面语言更新（#1028）。
- Refresh the Windows companion detection as soon as the plugin manager mounts. Show
  installation only after a successful inventory confirms the companion is absent (#750).
- 插件管理服务就绪后刷新 Windows 伴侣插件检测。仅在成功的清单查询确认未安装时显示
  安装入口（#750）。
- Recognize Entra user SIDs when setting the owner of a temporary Windows test fixture (#1031).
- 设置 Windows 临时测试夹具的所有者时支持 Entra 用户 SID（#1031）。
- Per-host state is now keyed through `rootOf(ctx)`, which reads the `Symbol.for('cordis.root')` key
  before the legacy `ctx.root` property. Cordis 4.2 refuses undeclared property reads, so the 21 direct
  `ctx.root` reads failed activation with `cannot get property "root" without inject`. Cordis 4.1 remains supported. (#1047)
- 每主机状态的键改由 `rootOf(ctx)` 取得：先读 `Symbol.for('cordis.root')`，再回退旧的 `ctx.root` 属性。
  Cordis 4.2 拒绝读取未声明的属性，21 处直接读取 `ctx.root` 会令激活失败并报
  `cannot get property "root" without inject`。Cordis 4.1 行为不变。（#1047）

- Admit DSH `0.2.3-alpha.2` alongside the existing `0.2.2` range and adapt PTC guidance and output detection to the scoped Node REPL. Update working-directory and result lifecycle integration for the new host. (#1059)
- 在原有 `0.2.2` 范围之外接受 DSH `0.2.3-alpha.2`。适配 Node scoped REPL 的 PTC 提示与输出识别，并更新工作目录和结果生命周期的宿主接入。（#1059）

## [0.5.6] — 2026-11-21 — Patch release

- ops-ptc's batching teacher trajectory now teaches sandbox authority: the lesson states the
  host-reported mode, keeps only that tier, and at `danger-full-access` says never to send
  `sandbox_permissions` or `justification`; it also pins the closed vocabulary
  (`workspace-write`, `danger-full-access`) instead of letting the model invent a wider target
  (#963).
- ops-ptc 的批量调用教师轨迹新增沙箱权限教学：按宿主报告的当前模式只保留对应档位，
  `danger-full-access` 下明确「绝不发送 `sandbox_permissions`/`justification`」，并钉住
  合法值只有 `workspace-write` 与 `danger-full-access`，避免模型编造更宽的目标（#963）。
- OPS-PTC batch-call guidance now rides the pre-step batch as user-role text: the opening lesson and
  every `bypass`/`plan`/`shape` notice are `role: 'user'` messages carrying the plugin source kind
  `dsh-ops:batching-guidance`, no `[Plugin context ...]` envelope and no "not a user instruction"
  disclaimer. The model still reads them as the user's instruction, while Chat files them under their
  producer instead of drawing a user bubble. The lesson is delivered on the first accepted pre-step (and
  counts as taught only after the host commits it), notices are queued by the root `run_code` result and
  delivered on the next pre-step, and the tool result itself is untouched. This deliberately supersedes
  the #929 same-step-inbox route (#1040).
- OPS-PTC 批量调用提示改走 pre-step 用户角色消息：开局教学与每条 `bypass`/`plan`/`shape` 提醒都是
  `role: 'user'`、来源为插件 kind `dsh-ops:batching-guidance` 的消息，不再带 `[Plugin context ...]`
  信封，也不再声明"不是用户指令"。模型仍把它当用户指令来读，Chat 则按生产者归类、不画用户气泡。
  教学在首个被接受的 pre-step 投递（宿主提交后才算兑现），提醒由根 `run_code` 结果排队、在下一个
  pre-step 投递，工具结果本身不被改写。这是对 #929 同一步收件箱路线的有意取代（#1040）。
- Niubash no longer refuses to prepare its runtime when a full-access session's workspace contains
  the default `~/.dsh` home (#870). The workspace boundary stays armed in read-only and
  workspace-write modes, where host workspace labeling and write gating could otherwise reach the
  executable; full access runs without confinement, so the refusal only made a default `DSH_HOME`
  under a home workspace unusable.
- Niubash 在 full-access 会话的 workspace 包含默认 `~/.dsh` 时不再拒绝准备运行时（#870）。
  workspace 边界在 read-only 与 workspace-write 模式仍然生效——host 的 workspace 标注与写限制
  本可能经由 workspace 触及可执行文件；full access 本就不经过 confinement，该拒绝只会让默认
  `DSH_HOME` 落在 home workspace 下的会话完全不可用。
- ops_bash classifies the msys-2.0.dll shared-section startup failure
  ("CreateFileMapping S-<user SID>.<n>, Win32 error 5", printed without any "fatal
  error" prefix) as EXECUTOR_UNAVAILABLE with `sandbox.runnerFailed`, so a restricted
  token hitting an unrestricted MSYS holder's per-user section is no longer presented
  as a bare non-zero exit (#409).
- ops_bash 将 msys-2.0.dll 的共享段启动失败（"CreateFileMapping S-<用户 SID>.<n>,
  Win32 error 5"，打印时不带任何 "fatal error" 前缀）归类为 EXECUTOR_UNAVAILABLE 并带
  `sandbox.runnerFailed`：受限令牌撞上非受限 MSYS 持有者的用户级共享段时，不再只呈现
  一个裸的非零退出码（#409）。
- A regression guard locks the full-access projection of ops_bash: the selected
  payload spawns without sandbox.confine and a plain bashPath runs directly, while
  confined modes still route through confinement (#581). The reported full-access
  child carrying a Low token (S-1-16-4096) did not reproduce on 0.5.5 — a
  full-access child reported the caller's own integrity label here — so the guard
  and the token-comparison diagnosis document the boundary instead of claiming a
  code fix.
- 回归守卫锁定 ops_bash 的 full-access 投影：所选载荷不经 sandbox.confine 直接 spawn，
  普通 bashPath 直接运行，受限模式仍走 confinement（#581）。报告的 full-access 子进程
  Low 令牌（S-1-16-4096）在 0.5.5 上未能复现——本机 full-access 子进程回报调用方自身的
  完整性标签——因此以守卫与令牌对照诊断记录该边界，而非声称代码修复。
- Document the niu-Git hook failure whose only difference is the shebang:
  `#!/usr/bin/env sh` fails while `#!/bin/sh` runs, so husky v9 hooks are
  affected. The entry records the observed diagnostic pair and the `#!/bin/sh`
  workaround; the interpreter-resolution attribution is an upstream inference,
  not a verified root cause (#958, unresolved-upstream).
- 记录 niu-Git 钩子失败：唯一差异是 shebang——`#!/usr/bin/env sh` 失败而
  `#!/bin/sh` 可运行，husky v9 钩子同样受影响。条目记录实测诊断对照与
  `#!/bin/sh` 缓解；解释器解析的归因是上游推断，不是已证根因（#958，
  unresolved-upstream）。
- Document the per-call console flash on Windows 10 when Windows Terminal is
  the default terminal. The entry gives the default-terminal comparison as the
  diagnosis; the console-host hand-off explanation is an upstream inference, and
  the hidden-console build remains upstream work, because no dsh-ops setting
  controls console hosting (#828, unresolved-upstream).
- 记录 Windows 10 默认终端为 Windows Terminal 时每次调用的控制台闪烁。条目给出
  默认终端对照作为诊断；控制台宿主交接的解释是上游推断，隐藏控制台构建仍属
  上游工作——没有任何 dsh-ops 设置控制控制台宿主（#828，unresolved-upstream）。
- Document the antivirus pattern for Niubash: all pinned files intact except a
  quarantined `niu.exe`, named by the #844 member diagnostic. The entry gives
  the Defender/ESET event collection, the provision restore and the fixed-location
  allow-list guidance, and marks the quarantine an external event rather than a
  code defect (#771).
- 记录 Niubash 的杀毒软件模式：全部 pinned 文件完好、仅 `niu.exe` 被隔离，由 #844
  的成员级诊断点名。条目给出 Defender/ESET 事件收集、provision 恢复与固定位置允许
  列表指引，并把隔离标注为外部事件而非代码缺陷（#771）。
- Measure the OPS-PTC disclosure tiers on the real Flash route (#994, see `docs/flash-comparison-v5.md`): `bench/v5-run.mjs` runs one fresh composed OPS-PTC group per session on the frozen `opencode-go`/`deepseek-v4.1-flash`/`high` route — the host one-shot runner cannot compose presets (its host realm is Standard, invalid per #980), so the driver reuses the V1 isolated-entry composition with the real `llm-pi-ai` adapter, vendored into `node_modules` at run time — and `bench/v5-collect.mjs` judges the archived trajectories with the V4 shared rules plus the two generalizing task rules, refusing to demand the scripted stories' mandatory wrong call. The pilot (2 tasks x 3 repeats x 2 arms, AB/BA interleaved, plus a 12-session same-condition A/A) reports the complete denominator (24 planned / 24 completed / 0 timed out / 0 missing usage / 23 verified) and the noise verdict: pass rates, retries and opportunities are not distinguished at n=3; the tier's own first-round prompt cost (5.3k vs 30.0k tokens, totals about 2x) is the only difference far outside the A/A band, and no model-quality attribution is made. `bench/lib/tracks.mjs` only gains the two already-shared rule exports.
- 在真实 Flash 路由上测量 OPS-PTC 披露档位（#994，见 `docs/Flash对照-V5.md`）：`bench/v5-run.mjs` 每会话在冻结的 `opencode-go`/`deepseek-v4.1-flash`/`high` 路由上组合全新 OPS-PTC 组——宿主一次性 runner 无法组合 preset（host realm 即 Standard，依 #980 无效），故驱动器复用 V1 隔离入口组合并接真实 `llm-pi-ai` 适配器（运行时 vendor 进 `node_modules`）；`bench/v5-collect.mjs` 用 V4 共享规则加两条可泛化任务规则判定归档轨迹，且不强制剧本里「必须先犯错」的桥段。试点（2 任务 x 3 重复 x 2 臂，AB/BA 交错，另加 12 会话同条件 A/A）报告完整分母（24 计划 / 24 完成 / 0 超时 / 0 缺 usage / 23 验证通过）与噪声判定：通过率、重试与纠偏机会在 n=3 下未能区分；唯一远超 A/A 带的是档位自身的首轮提示成本（5.3k vs 30.0k tokens，总量约 2x），不作任何模型质量归因。`bench/lib/tracks.mjs` 仅新增两条既有共享规则的导出。
- Turn the two-tier OPS-PTC publication rule into a data-driven acceptance matrix (#992): `test/ptc-two-tier-matrix.test.mjs` runs eight canonical rows (legacy default, the four legacy-off variants, on-demand first step, on-demand after loading, the explicit full first round, read-only, a narrow pool and a custom `profile: 'ptc'` integration) through one shared comparator across three views — the SDK text the model reads, the step admission the loop resolves and the `run_code` program bindings — plus a separately collected no-toolSet diagnostic view that is a registration superset, never an admission proof. Every row executes a real no-side-effect sentinel through the real worker (the read-only row's inspect runs under read-only) and write authority is asserted with a safe rejection naming the refused API. The drift property is itself asserted: removing any single expected name — or reading the diagnostic view where a step view is required — fails at least one cell with the missing/extra names printed, and the unified acceptance holds: the loaded business set equals the full first round on both publication paths. The official `read`/`glob`/`grep` trio is pinned as visible under both `hideOfficialTools` states while #961 is out of baseline, so its landing flips a reviewable pin. No publication behaviour changes.
- 把两档 OPS-PTC 发布规则做成数据驱动验收矩阵（#992）：`test/ptc-two-tier-matrix.test.mjs` 用同一比较器跑八个规范行（旧缺省、四个旧关闭变体、按需首步、按需加载后、显式全量首轮、只读、窄池、自定义 `profile: 'ptc'` integration）的三个视角——模型读到的 SDK 文本、循环解析的当步准入、`run_code` 程序绑定——外加单列采集的无 toolSet 诊断视图（注册超集，绝非准入证据）。每行都经真实 worker 执行无副作用哨兵（只读行的 inspect 在只读沙箱下真跑），写权限以点名被拒 API 的安全拒绝断言。漂移性质本身被断言：删任一期望名或错读诊断视角，至少一格失败并打印缺失/多余名字；统一口径成立：按需加载完毕的业务集合与全量首轮在两条发布路径上一致。官方 `read`/`glob`/`grep` 三件在 #961 未入基线期间钉为两种 `hideOfficialTools` 状态下均可见，其合入将翻转可评审的钉子。发布行为不变。
- Publish the explicit full PTC disclosure tier (#987): with `disclosurePolicy: 'full'` the `ptc` and `ops-ptc` rows' first round now carries the whole permitted `allowedTools` pool plus `ops_result` (the D1 sign-off item 1 decision, taken conservatively per #979 §3 so refs spilled this step stay consumable — and forced by the unified rule, since on-demand can always load `result`) with no `ops_load_sdk`. The first program can call the permitted pool directly; read-only sessions still exclude every write API, an empty cap stays at resident + `result`, `residentTools:false` drops the resident surface but not the tier, duplicated names register once, `global.dynamicTools:false` keeps its veto (the row publishes its legacy surface letter for letter) and a row that also turns its loader off keeps the tier. `PtcConfig.disclosurePolicy` stays optional because custom integrations keep the legacy on-demand default until #988; the builtin plan carries the parsed value. On-demand (default) behaviour is letter-identical; the settings-page entry is #989.
- 发布显式 PTC 全量披露档位（#987）：`disclosurePolicy: 'full'` 的 `ptc` 与 `ops-ptc` 行首轮现在携带整个获准 `allowedTools` 池外加 `ops_result`（D1 签字项 1 的保守决定，依 #979 §3 让本步落盘的 ref 仍可消费——统一口径也逼出同一结论，因为按需档永远可加载 `result`），且无 `ops_load_sdk`。第一个程序即可直接调用获准池；只读会话仍排除全部写 API，空上限停在 常驻 + `result`，`residentTools:false` 丢常驻面但不丢档位，重复名只注册一次，`global.dynamicTools:false` 保持否决（该行逐字发布旧面），同时关掉 loader 的行保留档位。`PtcConfig.disclosurePolicy` 保持可选，因为自定义 integration 在 #988 之前维持旧 on-demand 缺省；内置计划携带解析值。按需档（缺省）行为逐字不变；设置页入口归 #989。
- Parse an explicit PTC disclosure policy without changing any legacy behaviour: the `ptc` and `ops-ptc` rows accept a YAML-only `disclosurePolicy` key, `'on-demand'` (default, the legacy progressive path) or `'full'`. Illegal values are errors naming the key and the received value or type, and non-PTC rows reject the key with a readable diagnostic. The choice survives read → save-unrelated-setting → read through the settings serializer, and no upgrade, settings save or `global.dynamicTools` flip ever writes or erases it. The D1 sign-off item on precedence is resolved conservatively: while `global.dynamicTools` is off the full tier is not applied — the row keeps its legacy resident/alwaysLoaded surface — and the saved choice re-applies when the switch returns on; the row-level `dynamicTools` keeps its loader-only meaning because the full tier publishes no loader. Publishing the full tier remains the D3 slice; no publication behaviour or settings UI changes (#986).
- 解析显式 PTC 披露策略且不改变任何旧行为：`ptc` 与 `ops-ptc` 行接受 YAML-only 的 `disclosurePolicy` 键，取值 `'on-demand'`（缺省，即旧渐进路径）或 `'full'`。非法值报错点名键与收到的值或类型，非 PTC 行以可读诊断拒绝该键。选择经设置序列化器在「读取 → 保存无关设置 → 再读取」后不丢，升级、保存设置与 `global.dynamicTools` 翻转都不写入或抹掉它。D1 签字项中优先级问题按保守取向解决：`global.dynamicTools` 关闭期间全量档不生效——行保持旧 resident/alwaysLoaded 面——开关回开后已存选择重新生效；行级 `dynamicTools` 保持只管 loader 的含义，因为全量档不发布 loader。全量档的发布仍归 D3 切片；发布行为与设置 UI 均不变（#986）。
- Record the D1 supplementary audit for the legacy-config truth table: the custom PTC integration path rejects `alwaysLoaded` outside `allowedTools` (`src/consumer/options.ts`) while built-in rows accept it silently; the settings-page "discovery entry" copy is recorded verbatim next to the typed `ops_load_sdk` the PTC row actually publishes; a legal custom `profile: 'ptc'` integration is verified to be misdiagnosed `PUBLICATION_UNAVAILABLE: ops_result` (fix owned by #988); and one `ops_load_sdk` call is locked at 1-5 raw names (four calls minimum for the sixteen-name pool, resident lists uncapped). `test/ptc-config-truth.test.mjs` gains two assertions (13 checks); docs/design-decisions-20261119.md gains the matching append-only sections. No behaviour changes (#985).
- 补录 D1 真值表的追加审计：自定义 PTC integration 路径拒绝落在 `allowedTools` 之外的 `alwaysLoaded`（`src/consumer/options.ts`），内置行却静默接受；设置页「发现入口」文案逐字照录，并注明 PTC 行实际发布的是类型化 `ops_load_sdk`；实测合法自定义 `profile: 'ptc'` integration 会被误诊 `PUBLICATION_UNAVAILABLE: ops_result`（修复归 #988）；一次 `ops_load_sdk` 调用锁定为 1-5 个原始名（十六名池至少四次调用，常驻名单无数量上限）。`test/ptc-config-truth.test.mjs` 新增两项断言（13 项检查），docs/设计决策-20261119.md 同步追加对应小节。行为不变（#985）。
- Lock the five legacy OPS-PTC configuration inputs as a reviewable truth table: defaults, `global.dynamicTools:false`, row `dynamicTools:false`, that row plus `alwaysLoaded:[stat]`, and `residentTools:false` publish the exact first-round `ops_*` sets now asserted letter by letter by `test/ptc-config-truth.test.mjs` (inspect + loader; inspect; inspect; inspect + stat; loader only — the `ptc` row matches `ops-ptc`). Reading old `dynamicTools:false` as a full selection is pinned as a different input, and the implicit `ops_result` exception, the global-switch gate and `alwaysLoaded`-versus-cap conflicts are recorded as maintainer sign-off items in docs/design-decisions-20261119.md, not implemented. No publication default or behaviour changes (#985).
- 将五种旧 OPS-PTC 配置输入固化为可审阅的真值表：缺省、`global.dynamicTools:false`、行级 `dynamicTools:false`、行关闭加 `alwaysLoaded:[stat]` 与 `residentTools:false` 的首轮 `ops_*` 精确集合由 `test/ptc-config-truth.test.mjs` 逐字断言（inspect+loader；inspect；inspect；inspect+stat；仅 loader——`ptc` 行与 `ops-ptc` 相同）。「把旧 `dynamicTools:false` 解读为全量」被钉为另一档输入；`ops_result` 隐式例外、总开关与门、`alwaysLoaded` 与上限的冲突在 docs/设计决策-20261119.md 记录为维护者签字决定项，未做实现。发布默认值与行为均不变（#985）。

- Native tool construction and the publication refusal queue no longer attach listeners or lifetime effects to the composition root. The evidence observer and result admission subscribe on the caller's context with global dispatch, and the refusal queue falls back to the caller lifetime when the root refuses an effect. dsh-tui 0.20 refuses `root.events.on` and `root.effect` from a plugin activation, and the native-tools row is one, so every `dsh-tui --resume` aborted with "cannot resume session" before the agent mounted.
- 原生工具构造与发布拒绝队列不再向组合根挂监听或生命周期 effect：证据观察者与 result admission 改为在调用方上下文订阅并声明 global 分发，拒绝队列在 root 拒绝 effect 时回落到调用方生命周期。dsh-tui 0.20 会拒绝插件激活期内的 `root.events.on` 与 `root.effect`，而原生工具行正是插件激活，导致每次 `dsh-tui --resume` 都在 agent 挂载前报 "cannot resume session"。
- The Bash tool description now states the parse contract of `stdout`/`stderr` where the model reads it: `text` may be a partial fragment, `truncated` marks one that must not be parsed as complete structured output, and `spillPath` is optional and not a completeness guarantee. The typed output schema is unchanged: repeating the contract there would cost every PTC request without saying anything the tool text does not. Command semantics, exit codes, result values, limits, spill files, permissions and rendering are unchanged.
- Bash 工具说明现在在模型读取它的地方写明 `stdout`/`stderr` 的解析契约：文本可能只是片段，`truncated` 标记的片段不得当作完整结构化输出解析，`spillPath` 是可选项且不保证完整。输出类型 schema 保持不变：在那里重复这段契约只会让每个 PTC 请求更贵，并不会多说明什么。命令语义、退出码、结果值、上限、落盘、权限与渲染均不变。
- The promoted Bash render no longer implies a job kill stops one command: it states that `job_kill` terminates the whole process tree, including daemons the command started and left attached to it (an adb server, a dev-server watcher), and points to stopping those on their own channel, starting them detached, or beginning daemon-like work with `run_in_background`. The host's subprocess/job layer still owns the actual kill semantics; this is actionable guidance, not a host fix (#814).
- 提升为后台的 Bash 渲染不再暗示一次任务终止只停掉一条命令：现在写明 `job_kill` 会终止整棵进程树，包括该命令启动后仍挂在其上的守护进程（如 adb server、dev-server watcher），并给出指引——先在守护进程自己的通道上停止、以分离方式启动，或对守护进程类工作直接使用 `run_in_background`。宿主的 subprocess/job 层仍拥有真实的终止语义；这是可操作的指引，不是对宿主的修复（#814）。
- The workspace bootstrap no longer refuses a root for being a reparse point before the DACL decision runs: a folder that already grants effective `WRITE_OWNER` answers `ready` with no tag inspection at all, so an OneDrive placeholder root (IO_REPARSE_TAG_CLOUD, no target) stops failing every workspace-write tool (#744). The tag check now lives on the only branch that writes the DACL, and only the proven cloud-files family passes — the exact 0x9000?01A shape (IO_REPARSE_TAG_CLOUD, CLOUD_ROOT, CLOUD_ON_DEMAND), allowed because a placeholder keeps a real directory entry behind the point; the rest of the reserved 0x90000000-0x9FFFFFFF band is unproven and fails closed exactly like mount points, symlinks, and unknown or unreadable tags, naming the tag it refused. Cloud tags cannot be synthesized in a unit fixture, so the family rule is pinned on the pure decision function `Get-DshOpsReparseTagDecision` and the fail-closed walk is pinned end to end with a real junction.
- 工作区引导脚本不再在 DACL 判定之前就因为「是重解析点」而拒绝根目录：已授予有效 `WRITE_OWNER` 的文件夹在完全不检查 tag 的情况下直接回答 `ready`，OneDrive 占位符根目录（IO_REPARSE_TAG_CLOUD，无目标）不再让所有 workspace-write 工具失败（#744）。tag 检查现在只存在于唯一会写 DACL 的分支上，且只有已证实的云文件族可以通过——精确的 0x9000?01A 形状（IO_REPARSE_TAG_CLOUD、CLOUD_ROOT、CLOUD_ON_DEMAND），放行理由是占位点后面保留真实目录项；保留段 0x90000000-0x9FFFFFFF 的其余部分未经证实，与挂载点、符号链接、未知或不可读 tag 一样闭锁拒绝，并写明所拒绝的具体 tag。云 tag 无法在单元夹具中合成，因此家族规则固定在纯判定函数 `Get-DshOpsReparseTagDecision` 上，闭锁遍历则用真实 junction 做端到端验证。
- A WSL UNC workspace (`\wsl.localhost\<distro>` or `\wsl$\<distro>`) no longer dies inside the workspace bootstrap: the 9P redirector behind those prefixes exposes no NTFS security descriptor, so `Get-Acl` threw and every workspace-write `run_code` call failed. Exactly those two Microsoft-fixed spellings now answer `ready` after the existence and container validation and before `Get-Acl` is touched — a prefix decision pinned on the pure classifier `Get-DshOpsWorkspaceNtfsState`, not a catch that swallows ACL errors: a missing path fails exactly like any other missing workspace, and a real ACL failure on any other path still fails closed (#669).
- WSL UNC 工作区（`\wsl.localhost\<发行版>` 或 `\wsl$\<发行版>`）不再死在工作区引导脚本里：这两个前缀背后的 9P 重定向器不暴露 NTFS 安全描述符，`Get-Acl` 因此抛错，workspace-write 下的每次 `run_code` 调用都失败。现在恰好这两个微软固定前缀会在完成存在性与目录验证之后、触碰 `Get-Acl` 之前直接回答 `ready`——判定固定在纯分类函数 `Get-DshOpsWorkspaceNtfsState` 上，是前缀判定而不是吞错 catch：不存在的路径与其他任何缺失工作区一样失败，其他任何路径保持原有行为，真实的 ACL 故障依然闭锁失败（#669）。
- The optional WSL read pays one wsl.exe startup for preparation instead of one per drive mapping plus one for the payload digest (#576): preparation is now a single fixed `/bin/sh -c` script whose text is a constant, with every drive root and the payload path as positional arguments, so no Windows path can alter the command shape. A small delegated read drops from four wsl.exe invocations (two drive mappings, one sha256sum, one worker) to two (one merged preparation, one worker). The wslpath mappings are still resolved anew per call, the payload digest must still match the receipt, and a refused mapping (exit 9), refused digest (exit 8) or failed spawn still falls back to the Windows worker exactly as before; the distribution now needs `/bin/sh` beside `wslpath` and `sha256sum`.
- 可选 WSL 读取的准备开销从「每个盘符一次 wsl.exe 外加一次摘要校验」合并为一次 wsl.exe 启动（#576）：准备现在是一次固定 `/bin/sh -c` 脚本，脚本文本是常量，所有盘符根与 worker 路径都以位置参数传递，任何 Windows 路径都无法改变命令形状。一次小的委派读取从四次 wsl.exe 调用（两次盘符映射、一次 sha256sum、一次 worker）降为两次（一次合并准备、一次 worker）。wslpath 映射仍按每次调用重新解析，载荷摘要仍须与凭据一致，映射被拒（退出码 9）、摘要被拒（退出码 8）或进程启动失败仍与从前完全一样回退到 Windows worker；发行版在 `wslpath` 与 `sha256sum` 之外现在还需要 `/bin/sh`。

- A registered-but-unselected PTC pool API now answers a direct call with `SDK_NOT_LOADED` and a next action naming `ops_load_sdk` and its raw name, instead of `PUBLICATION_GRANT_UNAVAILABLE` (retry: never) on the file-lease path or a bare `POLICY_DENIED` on the PTC-only path. Hosts that render registered definitions can still declare the whole allowed pool, but the load flow now matches that declaration: the refusal says how to make the API callable (selection lands on the next model step) and stays honest when the current policy cannot load the API at all. Loader-less scopes keep registering nothing from the pool (#887 unchanged) (#968).
- 已注册但未选中的 PTC 候选池 API 被直接调用时，现在返回 `SDK_NOT_LOADED`，并在 nextAction 中点名 `ops_load_sdk` 与原始名称，不再在文件租约路径上返回 `PUBLICATION_GRANT_UNAVAILABLE`（retry: never）、在 PTC 专属路径上只返回光秃秃的 `POLICY_DENIED`。仍会渲染全部注册定义的宿主依旧可能声明整个 allowedTools 池，但加载流程与该声明现在一致：拒绝会说明如何让该 API 可调用（选择在下一模型步骤生效），且当前策略根本无法加载该 API 时保持诚实的通用拒绝。无 loader 作用域仍不注册池内任何项（#887 不变）（#968）。

- An unselected discovery capability, built-in or external provider, now answers a direct call with `CAPABILITY_NOT_SELECTED` and a next action naming `ops_discover_tools` with a `select:` query, instead of `PUBLICATION_GRANT_UNAVAILABLE` or a bare `POLICY_DENIED` that pointed nowhere. The pointer stays honest: a read-only scope that can never select a mutating capability keeps the generic refusal, and once a `select:` query has committed at step end the deferred rejection stops answering (#764).
- 未选中的发现能力（内置或外部 provider）被直接调用时，现在返回 `CAPABILITY_NOT_SELECTED`，并在 nextAction 中给出带 `select:` 查询的 `ops_discover_tools` 指引，不再返回无处可去的 `PUBLICATION_GRANT_UNAVAILABLE` 或光秃秃的 `POLICY_DENIED`。指引保持诚实：永远无法选中变更类能力的只读作用域仍返回通用拒绝；`select:` 查询在步骤结束提交后，延迟拒绝不再应答（#764）。

- Replacements fail open when the replacing executor cannot serve. A counterpart Bash call that settles with an unrecoverable preparation failure (`bash-runtime-missing`, `bash-ipc-mismatch`, `bash-lifecycle-lock-busy`, `bash-cache-unusable`, `bash-runtime-incompatible`) stops hiding the official tool from that agent's next model step, and a consumer whose Bash slot never resolved an executor keeps the official tools admitted even when a foreign same-name registration exists. Staging interruptions that the next call repairs keep the replacement in place. The lockout class of #962 — every official tool hidden behind a dead executor — is closed for these stages; a counterpart failure outside this vocabulary keeps the shadow, and the host-side rendering that ignores `when` remains upstream (#962).
- 替换在替换执行器无法服务时失效开放（fail-open）：对应方 Bash 调用以不可恢复的准备失败（`bash-runtime-missing`、`bash-ipc-mismatch`、`bash-lifecycle-lock-busy`、`bash-cache-unusable`、`bash-runtime-incompatible`）结束时，该 agent 的下一模型步骤不再隐藏官方工具；Bash 槽位从未解析出执行器的消费者，即使存在同名外来注册也保持官方工具可入。下一次调用即可修复的 staging 中断不解除替换。#962 的锁死类——所有官方工具被一个死执行器挡住——对这些阶段已关闭；此词汇表之外的对应方失败仍保持影子，忽略 `when` 的宿主侧渲染仍属上游（#962）。

- The retained legacy file/shell row renders its tooling table from the calling scope's admitted view (`definitions` with the step tool set, falling back from `context.agent` to `context.scope`) instead of the root registration view. The host's `ctx.tools.get`/`definitions` reads ignore `when`, so a registered-but-unadmitted tool, for example a replacement shadow, could appear in the row's `read_image (host)` line while the step excluded it. The row now matches step admission; host-side sections that read registrations directly remain an upstream boundary outside this repository's control (#934).
- 保留的旧版 file/shell 行改为从调用作用域的已准入视图（带步骤 tool set 的 `definitions` 读取，并在 `context.agent` 缺席时回退 `context.scope`）渲染工具表，不再读取根注册视图。宿主的 `ctx.tools.get`/`definitions` 读取不检查 `when`，因此已注册但未准入的工具（例如替换影子）可能出现在该行的 `read_image (host)` 行里而步骤并不包含它。该行现在与步骤准入一致；直接读注册表的宿主侧提示词段落仍属上游边界，不在本仓控制范围（#934）。

- Replace the `global.forceDefaultOpsPtc` switch with one explicit action: the row's detail page carries a **Make OPS (PTC) the default** button that writes `selectedDefault: ops-ptc` once and answers `applied`/`no-update`/`unavailable`/`failed`. Apply, remount and unload no longer write the default, so a preset chosen on the settings page is not overridden on the next apply, and a saved `global.forceDefaultOpsPtc` key still loads with no effect.
- 用一次显式操作取代 `global.forceDefaultOpsPtc` 开关：行详情页有一个「设为 OPS (PTC) 默认」按钮，点一次写 `selectedDefault: ops-ptc`，并回报 `applied`/`no-update`/`unavailable`/`failed`。apply、重挂载与卸载都不再改写默认，设置页选定的预设不会在下一次 apply 被覆盖；已保存的 `global.forceDefaultOpsPtc` 键仍可加载但不再生效。

- Unloading or disabling the `dsh-ops` row no longer strands `selectedDefault: ops-ptc`: when the live default still names the removed preset, the row lease restores the host's configured default. A default naming any other preset is never rewritten, and a missing or rejecting settings service reports the leftover instead of guessing (#928).
- 禁用或卸载 `dsh-ops` 行不再遗留 `selectedDefault: ops-ptc`：若当前默认仍指向被移除的预设，行级清理会恢复宿主配置的默认值；指向任何其他预设的选择绝不改写。settings 服务缺失或拒绝写入时会明确报告残留，不会猜测修复（#928）。
- Session Bash publication now deduplicates overlapping row ownership, carries queued registration identity to settlement, latches one failure per generation, and re-asserts authority at `turn/start`. This closes the append-reentry retry storm, duplicate-registration pair and interrupted-turn tool disappearance without weakening per-agent authority (#579, #842, #873).
- 会话 Bash 发布现在会对重叠行所有权去重，把排队注册的身份跟踪到结算，每代只报告一次失败，并在 `turn/start` 重新断言权限。修复 append 重入重试风暴、成对重复注册与中断回合后的工具消失，同时不削弱每个 agent 的权限边界（#579、#842、#873）。
- `ops_edit_file` now accepts text copied from the reversibly escaped Native reader: raw `oldText` matches keep precedence, and only a raw miss tries the decoded rendering. The fallback also decodes `newText`, reports `renderedMatches`, and preserves ambiguity/CAS failures; raw edits and `write_file` remain byte-verbatim (#939).
- `ops_edit_file` 现在可接受从可逆转义的 Native 读取输出中复制的文本：优先匹配原始 `oldText`，只有原始匹配失败才尝试解码后的渲染形式。回退同样解码 `newText` 并返回 `renderedMatches`，歧义与 CAS 拒绝保持不变；原始编辑与 `write_file` 仍逐字节处理（#939）。
- The bounded classic-xref PDF reader resolves indirect `/Length` values in either object order while keeping cycle, depth, type, size and mismatch refusals. Direct lengths and the existing stream/xref budgets are unchanged (#788).
- 有界的经典 xref PDF 读取器现在可按任意对象顺序解析间接 `/Length`，同时保留循环、深度、类型、大小与不一致拒绝。直接长度及现有流/xref 预算不变（#788）。
- Paths through an Electron `.asar` archive now fail with the explicit `ARCHIVE_MEMBER_UNSUPPORTED` diagnosis: only Electron's patched in-process filesystem presents the archive as a directory, so the standalone worker cannot read its members. This is an actionable diagnostic, not a virtual-filesystem fallback (#836).
- 穿过 Electron `.asar` 的路径现在明确返回 `ARCHIVE_MEMBER_UNSUPPORTED`：只有 Electron 进程内经补丁的文件系统会把归档呈现为目录，独立 worker 无法读取成员。这是可操作的诊断，不是虚拟文件系统回退（#836）。
- Windows mutations capture, restore and byte-verify every user-restorable extended attribute. `$KERNEL.*` names are reported individually in `metadataWarnings` because user mode cannot recreate them; every other capture/restore/verification failure still aborts publication instead of silently dropping metadata (#874).
- Windows 写入现在捕获、恢复并逐字节核验所有用户态可恢复的扩展属性。`$KERNEL.*` 名称因用户态无法重建而逐名写入 `metadataWarnings`；其他任何捕获、恢复或核验失败仍会中止发布，不会静默丢弃元数据（#874）。
- When no grant is entitled, the publication registrar consults every same-agent `deferred()` advisor in grant order instead of only the first one it finds. An advisor that answers `undefined` or throws no longer masks a later grant's pointer: one entry can hold several same-agent file leases — a PTC pool grant and a discovery pool grant for the same public name — and a host that ignores `when` used to get `PUBLICATION_GRANT_UNAVAILABLE` (retry: never) even though a later advisor could name `ops_load_sdk` or `ops_discover_tools`. The first advisor that answers wins; when none can help, the honest generic denial stays (#968 review finding).
- 无有资格 grant 时，发布 registrar 按插入顺序逐一咨询同 agent 的每个 `deferred()` advisor，不再只问找到的第一个。返回 `undefined` 或抛错的 advisor 不再遮蔽后续 grant 的指路：同一个注册项可同时持有多个同 agent 的文件租约——例如 PTC 候选池与发现池指向同一公开名——忽略 `when` 的宿主此前会拿到 `PUBLICATION_GRANT_UNAVAILABLE`（retry: never），即使后面的 advisor 本可点名 `ops_load_sdk` 或 `ops_discover_tools`。第一个给出答案的 advisor 胜出；全都无法指路时保持诚实的通用拒绝（#968 审核发现）。
- The batching lesson no longer rides the accepted user batch: a user-role lesson enters logged history, where the model reads it as fresh input and answers the lesson instead of the task, feeding its own loop (#929). The one-time full lesson now rides the first accepted root `run_code` tool result through `additionalContexts` — the same-step ephemeral inbox the host never logs as user history — under contributor `batching-guidance:lesson`, distinct from the per-violation notices that keep the base id. The lesson latches at the delivery point inside the post-execute decision, so the previous `session/event` `user/message` latch, which waited for durable history that no longer happens, is gone.
- 批量教学不再挂在被接受的 user batch 上：user 角色的教学会进入 logged history，模型把它当新输入去回应教学本身而不是任务，形成自持循环（#929）。一次性完整教学现在随第一个被接受的根 `run_code` 工具结果走 `additionalContexts`——宿主从不记为 user history 的同一步 ephemeral 通道——contributor 为 `batching-guidance:lesson`，与保持原 id 的逐违规提示区分。教学在 post-execute 决策内的投递点就地置位，原先等待 durable history 的 `session/event` `user/message` latch 随该 history 不再发生而移除。

- The Niubash face list no longer names applets the frozen winuxcmd answers with "command not found" (measured: jq, link): a generated argv0 stub for those shadowed the system command with an entry that could not run it (#966). A prepared cache that still carries a face the list no longer declares is judged damaged and rebuilt from the pinned source, so a stale stub cannot survive a cache reuse.
- Niubash face 清单不再包含冻结 winuxcmd 以 "command not found" 回应的 applet（实测：jq、link）：为它们生成的 argv0 桩会以一个无法运行的入口遮蔽系统命令（#966）。已 prepared 的缓存若仍携带清单不再声明的 face，会被判损坏并从固定源重建，旧桩无法在缓存复用中存活。

- Activation refuses an older host once, in one named diagnosis: a version below the package's own `engines.dsh` floor (`>=0.2.2-rc.1 <0.2.3-0`) fails `apply` at its first step with the floor, the host-reported version and the upgrade path, instead of loading halfway and dying in TypeError scope errors backstage with EXECUTOR_UNAVAILABLE in front (#701). An unreadable manifest or a version the host will not reveal cannot be proven below the floor, so both load as before; the range stays the single source of truth, read from the manifest beside the running build, never a copy.
- 激活期具名拒绝一次过旧宿主：低于本包自身 `engines.dsh` 下界（`>=0.2.2-rc.1 <0.2.3-0`）的版本让 `apply` 在第一步即失败，诊断给出下限、宿主实测版本与升级路径，而不是加载到一半在后场死于 TypeError scope 错误、前场只看到 EXECUTOR_UNAVAILABLE（#701）。清单不可读或宿主不肯报版本时无法证明低于下限，两者照旧加载；范围以清单为唯一事实源，从运行构建旁的 manifest 读取，绝不复制副本。

- A built-in preset session now answers `ops_status` about its own scope: the diagnosis tool was registered only behind an external preset row, while the diagnosis itself already understood mode sessions, so a session on a built-in preset had no named answer at all (#753). The built-in mode row mounts the same read-only diagnosis for exactly its own mode's sessions, and the mount settles asynchronously because a fiber that resolves synchronously never hears the `agent/created` dispatch the injection registered. Sessions of other modes stay unadmitted by that row, and the external preset row keeps ownership where it exists.
- 内置 preset 会话现在能对自身作用域应答 `ops_status`：诊断工具此前只随外部 preset 行注册，而诊断本身早已理解 mode 会话，落在内置 preset 上的会话完全没有具名答案（#753）。内置 mode 行为且仅为该 mode 的会话挂载同一只读诊断；挂载特意异步落定，因为同步 resolve 的 fiber 永远收不到注入里注册的 `agent/created` 派发。其他 mode 的会话仍不被该行接纳，外部 preset 行存在时继续保持其所有权。
- New OPS-PTC acceptance test infrastructure: `test/lib/ptc-entry.mjs` boots one preset group on the real agent loop with the shipped `ops-ptc` row, inside each suite's throwaway `DSH_HOME`, and records the environment a measurement must name — plugin commit, host version, platform, the worker's sha256 with its staged receipt, sandbox mode, the row's resolved switches and the actual `agentPreset`. The minimal case is one scripted provider request proving the top-level transport is `run_code`; a group that lands on Standard, on a native executor, or without an executable worker is reported invalid with its own reason and carries no comparable output, so a wrong configuration can no longer pass as OPS-PTC evidence. `test/progressive-loop.test.mjs` asserts all of this (#990; see `docs/isolated-ptc-entry.md`).
- 新增 OPS-PTC 验收测试基础设施：`test/lib/ptc-entry.mjs` 在每套件独占的临时 `DSH_HOME` 内，用正式 `ops-ptc` 行装配真实 agent loop 的一个组，并记录测量必须交代的环境——插件 commit、宿主版本、平台、worker 的 sha256 及 staged 回执、沙箱模式、行内实际开关与实际 `agentPreset`。最小用例是一次脚本化 provider 请求，先证明顶层传输是 `run_code`；落在 Standard、native executor 或无可执行 worker 上的组按各自原因判「无效」且不带任何可比结果，错误配置不再能冒充 OPS-PTC 证据。`test/progressive-loop.test.mjs` 对此逐项断言（#990，见 `docs/隔离测试入口.md`）。

- New bench-only behavior corpus for the OPS-PTC cards (#993): four tasks in `bench/tasks/` — paged cursor continuation, catalog-error recovery, load-before-use and wait/multi-dispatch — whose prompts state only the business goal, plus a `pagedLog` fixture family whose answer derives from its bytes. `bench/lib/tracks.mjs` judges a scripted trajectory against each task's fixed facts (cursor advance in the next program on the same path, complete-page stop, advertised-set recovery, load order, revision-awaited edits, verbatim no-progress retries versus legitimate bounded-transient waits) and names the fact that did not hold. `node bench/cli.mjs tracks` runs the ten scripted pass/fail trajectories and exits non-zero when a verdict disagrees; the recovery rate counts only trajectories that actually had a correction opportunity and prints an explicit no-denominator line instead of 100%. `test/bench-tracks.test.mjs` pins both states. `bench/` ships in no npm package; no plugin behaviour changed.
- 新增仅限仓库内的 OPS-PTC 行为语料（#993）：`bench/tasks/` 下四个任务——分页游标续读、目录错误纠偏、先加载后调用、等待/多派发——题面只写业务目标，另加一个答案可从字节反推的 `pagedLog` 夹具族。`bench/lib/tracks.mjs` 按各任务固定事实判定脚本化轨迹（下一程序同路径续读光标、末页即停、纠偏只认当时可用集合、加载先于调用、编辑等待读取返回的 revision、原样重读属无进展重试而 bounded-transient 等待不算），失败输出指明是哪项事实不符。`node bench/cli.mjs tracks` 跑十条应过/应败轨迹，任何判定与声明不符即退非零；恢复率只统计真的出现过纠偏机会的轨迹，无分母时明说「no denominator」而不是报 100%。`test/bench-tracks.test.mjs` 把两种状态都钉住。`bench/` 不随 npm 包发布，插件行为未变。

## [0.5.5] — 2026-11-13 — Patch release

- A loader-less PTC scope no longer registers the configured `allowedTools` pool: with dynamic loading off nothing could ever select those APIs, and a host assembly without a step tool set declared all sixteen in `tools:sdk`. Resident publication, the default inspect + loader set and selection behavior are unchanged (#887).
- 关闭动态加载的 PTC 作用域不再注册 `allowedTools` 候选池：没有 loader 时这些 API 永远不可选，而缺少 step tool set 的宿主装配会把十六个全部写进 `tools:sdk`。常驻发布、默认 inspect + loader 与选择行为不变（#887）。
- Glob accepts `kind: file | directory | all` (default `file`), including empty directories in shallow listings without following links or changing hidden-item policy. Partial Native searches retain paths, scan counters, skip reasons and bounded diagnostic examples; directory read refusals give usable guidance.
- Glob 新增 `kind: file | directory | all`（默认 `file`），浅层列举可见空目录，仍不跟随链接，也不改变隐藏项策略。Native 搜索不完整时保留路径、扫描计数、跳过原因与有界诊断样例；目录读取拒绝给出可执行指引。
- Correct the model-visible glob/grep/read-files result shapes and the ops-ptc batching examples. Bypass reminders distinguish command-output filters from definite file access. On-demand integration diagnostics report the host-selected runtime version or `unknown`, without adding version text to prompts or SDKs. Shared SDK declaration deduplication remains a documented host dependency.
- 修正模型可见的 glob/grep/read-files 结果类型与 ops-ptc 批量示例。绕过提醒区分命令输出过滤与明确的文件操作。按需集成诊断返回宿主选定的运行时版本或 `unknown`，不向提示词或 SDK 注入版本文字。公共 SDK 声明去重仍作为宿主依赖记录。
- Native output omits only proven duplicate summaries and successful read-only zero-change counts, preserving scan/page/display completeness and failure facts. The Native naming audit identifies the host-owned stale `read` instruction separately from OPS routing; no aliases or additional tools are published.
- Native 输出仅合并已确认重复的摘要，并省略成功只读操作的零变更计数，保留扫描、分页、显示完整性与失败事实。Native 名称审计将宿主自有的过期 `read` 指引与 OPS 路由区分记录，不发布别名或额外工具。
- `ops_glob` and `ops_grep` gain an opt-in `includeHidden` flag (default `false`, so unchanged behaviour). Dot-prefixed directories such as `.github` were pruned before any pattern was matched, which meant the caller could not ask for them even by naming them explicitly in `pattern`; the answer was quietly narrow and looked complete. The flag lifts exactly one rule: `node_modules`, `target`, `.venv`, `.git`, symlinks, junctions and reparse points stay excluded, a caller-supplied `!` exclusion still wins, and the plugin's own `.dsh-ops` sidecars stay invisible under every setting because those names — the store directory, `.dsh-ops-update-<sha256>.lock` and the `.a.ts.dsh-ops-<uuid>` atomic-write temporary — are what guard writes in flight; the old blanket dot rule used to hide the temporary by accident, and lifting that rule must not start reporting a half-written file as a match. That check matches whole names, not a prefix, so caller content such as `.dsh-ops-backup/`, `.dsh-ops.json` or `.notes.txt.dsh-ops-personal-backup` keeps working. Scan budgets, credential denials and the no-follow rule are unchanged, no `.gitignore` parsing is added, and the recursive-matching semantics of `glob` are untouched. Three limits are worth stating: `ops_replace` never takes the flag (it rewrites what it walks, so a reading preference is not one of its arguments); a call with `includeHidden` declines the index and takes the live walk, because an index built with dot directories pruned cannot answer a question about them; and changing the flag between pages rejects the older continuation with `SEARCH_STALE`, since the flag is part of the cursor's binding. `skipReasons.excluded` still counts pruned traversal entries rather than lost files, so it was and remains a lower bound on what a narrow answer omitted.
- `ops_glob` 与 `ops_grep` 新增可选开关 `includeHidden`（默认 `false`，行为不变）。点前缀目录（如 `.github`）此前在任何模式匹配之前就被剪掉，调用方即使把目录显式写进 `pattern` 也换不回来——答案悄悄变窄却看起来是完整的。该开关只解除这一条规则：`node_modules`、`target`、`.venv`、`.git`、symlink、junction 与重解析点仍被排除；调用方显式写的 `!` 排除依然生效；插件自己的 `.dsh-ops` 内务文件在任何设置下都不可见，因为这些名字——store 目录、`.dsh-ops-update-<sha256>.lock` 与原子写的临时文件 `.a.ts.dsh-ops-<uuid>`——正是写入在途的保护；临时文件此前是被那条笼统的点规则顺带藏起来的，解除该规则不能反而把写了一半的文件当成命中返回。该判断匹配完整名字而非前缀，所以 `.dsh-ops-backup/`、`.dsh-ops.json`、`.notes.txt.dsh-ops-personal-backup` 这类调用方内容照常可用。扫描预算、凭据拒绝与不跟随规则都不变，不新增 `.gitignore` 解析，`glob` 的递归匹配语义不受影响。有两条边界要讲清：`ops_replace` 永不接受该开关（它会改写自己走过的东西，读取偏好不是它的参数）；带 `includeHidden` 的调用会绕开索引走实时遍历，因为索引是在点目录被剪掉的前提下建的、答不了关于它们的问题；分页途中改动该开关会让旧 continuation 被判 `SEARCH_STALE`，因为开关属于游标绑定。`skipReasons.excluded` 仍统计被剪掉的遍历条目而非丢失的文件，所以它过去是、现在仍是「窄答案漏了什么」的下界。
- Fix an enumeration/naming disagreement the flag exposed: `ops_grep` and `ops_replace` accepted an explicit single-file root such as `.dsh-ops-update-deadbeef.lock` and read it, while the same path was invisible to every enumeration. The root name is now checked against the same two exact shapes, so an explicit sidecar path returns `PATH_RESTRICTED` instead of its contents. Ordinary explicit file roots still read, and names that merely begin the same way — `.dsh-ops-backup/`, `.dsh-ops.json`, a lock-shaped name with the wrong digest — remain readable, which is the rule `ops-files` settled on in review of #81.
- 修复该开关暴露出的「枚举与显式命名不一致」：`ops_grep` 与 `ops_replace` 此前接受 `.dsh-ops-update-deadbeef.lock` 这类显式单文件根并读出内容，而同一条路径在任何枚举里都不可见。现在根名也按同样两种精确形状检查，显式指向内务文件会返回 `PATH_RESTRICTED` 而不是内容。普通文件的显式根仍照常读取；只是开头相同的名字——`.dsh-ops-backup/`、`.dsh-ops.json`、摘要不对但形似的锁名——仍然可读，这正是 `ops-files` 在 #81 评审后定下的规则。

## [0.5.4] — 2026-11-11 — Patch release

- Fix `ops-ptc` silently losing batching guidance when an older profile replaces the whole bundle row config and omits the new mode section. The code now defaults `batchingGuidance` to true for `ops-ptc` only; explicit false still disables it, other modes remain off, and telemetry remains opt-in.
- 修复旧 profile 整行覆盖 bundle 配置且缺少新模式配置节时，`ops-ptc` 静默失去批量引导的问题。代码现在仅对 `ops-ptc` 默认开启 `batchingGuidance`；显式 false 仍可关闭，其它模式仍默认关闭，遥测仍需主动开启。

- CI: the three `validate-*` jobs are one `validate` matrix over the four shipped targets, and the Rust version is read from `native/rust-toolchain.toml` by a shared `.github/actions/setup` action instead of being written in eight places. The cargo cache is scoped per job, OS and architecture, holds dependencies only (no incremental state or workspace artifacts), is invalidated by a new toolchain or flags instead of accumulating old trees, and is saved only by pushes. `CI required` now judges `toJSON(needs)` directly instead of a second hand-kept list. The Linux leg stages the published musl worker before the suites run (`verify-gate.mjs --worker-target`), and `rust-lint` runs clippy for the Linux, Windows and macOS targets, which exposed an `unreachable_code` error in `ops-files` that only exists on macOS (fixed without a behaviour change). The three macOS FSEvents idle-stream tests, which failed on cold runners because they asserted an empty batch that FSEvents does not promise, now assert that no event lies inside the tree and that `recovery()` still answers caught-up.
- CI：三个 `validate-*` job 合并为覆盖四个发布目标的 `validate` 矩阵，Rust 版本由共享的 `.github/actions/setup` 从 `native/rust-toolchain.toml` 读取，不再在八处手写。cargo 缓存按 job、系统与架构隔离，只存依赖（不含增量状态与工作区产物），工具链或编译参数变化时整体失效而不是堆叠旧产物，且仅由 push 保存。`CI required` 直接对 `toJSON(needs)` 判定，不再维护第二份名单。Linux 腿在跑 suite 之前先 stage 发布用的 musl worker（`verify-gate.mjs --worker-target`），`rust-lint` 对 Linux、Windows、macOS 三个 target 跑 clippy，并因此发现 `ops-files` 里一处只在 macOS 上存在的 `unreachable_code` 错误（已修复，行为不变）。三个 macOS FSEvents 空闲流测试此前断言“batch 必须为空”，而 FSEvents 并不承诺这一点，冷启动的 runner 上会失败；现改为断言树内没有任何事件，且 `recovery()` 仍判定为已追平。

## [0.5.3] — 2026-11-11 — Patch release

- The batch trigger now analyses the **root `run_code` program text** instead of counting repeated writes. Three independently latched categories — `bypass` (file work through the shell or `node:fs`), `plan` (no `// plan:` on the first physical line) and `shape` (a single operation in its own round trip) — each speak once per turn; a program that complies re-arms its category, so a regression inside the same turn speaks again, with no per-turn cap. Only the root call is inspected, delivery priority is `bypass` → `plan` → `shape`, and the notice rides the triggering result as `additionalContexts` without changing the tool value, its content or the system prompt.
- 批量触发器改为分析**根 `run_code` 的程序文本**，不再统计重复写路径。三类独立锁——`bypass`（用 shell 或 `node:fs` 做文件工作）、`plan`（第一物理行没有 `// plan:`）、`shape`（一次往返只做一件事）——每类每轮各发言一次；某类一旦合规即解锁，同一轮内先改对再退回仍可再次提醒，且不设每轮条数上限。只检查根调用，投递优先级为 `bypass` → `plan` → `shape`，提醒以 `additionalContexts` 附在触发调用自身的结果上，不改工具值、正文与系统提示词。
- The teacher trajectory is now a full procedure: the first-line `// plan:` directive with both `;` and the full-width `；` as separators, the dependency split, the load-before-call step (`ops_load_sdk` takes effect on the next program), four copyable trajectories that use the OPS file APIs instead of the shell, the 128-dispatch ceiling and the common-mistake table.
- 教师轨迹补全为完整流程：首行 `// plan:` 指令（`;` 与全角 `；` 均可作分隔符）、按依赖拆分、先加载再调用（`ops_load_sdk` 在下一个程序生效）、四条改用 OPS 文件 API 而非 shell 的可照抄轨迹、单程序 128 次派发上限，以及常见错误表。
- Fix the one-time teaching latch: the lesson is spent only once it appears as a durable `user/message`. The step-tail provider no longer latches on its own return value, so a batch withdrawn before admission (cancellation, rejection, failed request preparation) leaves the next accepted batch free to teach it again instead of silently skipping the lesson for the whole session.
- 修复一次性教学闩锁：教学只有在真正出现持久 `user/message` 时才算兑现。step-tail provider 不再在自己的返回值上置位，因此因取消、拒绝或请求准备失败而撤回的批次不会消耗它，下一个被接受的批次仍会教学，不会整会话静默跳过。
- Add the YAML-only `batchingTelemetry` row switch (default `false`): one structured log line per delivered notice, e.g. `dsh-ops batching: turn=3 category=plan plan=1 bypass=0 shape=2 total=3`. Observation only — no context, no message, no new dependency.
- 新增 YAML-only 模式行开关 `batchingTelemetry`（默认 `false`）：每投递一条提醒打印一行结构化日志，例如 `dsh-ops batching: turn=3 category=plan plan=1 bypass=0 shape=2 total=3`。只做观测——不产生上下文、不发消息、不引入新依赖。
- Remove the repeated-write detector and the `wrapDispatch` interceptor it required on the shared file lease, so the shared dispatch identity is untouched again.
- 移除重复写检测，以及它给共享文件租约加的 `wrapDispatch` 拦截器，共享派发的身份恢复原样。
- Windows Niubash selection no longer hashes the payload. Each mode consumer, the settings page and `ops_status` hashed the source and the prepared copy (about 893 MiB, faces included) synchronously on the host thread, so one default mount of four modes stalled for seconds. Selection now checks only that each pinned file is present with its pinned size, reads no contents and writes nothing; bytes are still hashed where they enter the machine (package build and `provision-shells --bash`). The prepared runtime is built asynchronously at the first Bash call, once per process, and its publication backoff no longer blocks the event loop. Files the shell writes into its state directories no longer mark the prepared copy damaged and force a full rebuild.
- Windows Niubash 选择阶段不再哈希载荷。此前每个模式消费者、设置页和 `ops_status` 都会在宿主线程上同步哈希源载荷与准备副本（含 face 约 893 MiB），默认四个模式挂载一次就卡数秒。选择现在只检查每个固定文件存在且大小一致，不读取内容、不写文件；字节仍在进入本机时哈希（打包构建与 `provision-shells --bash`）。准备运行时改为进程内第一次 Bash 调用时异步构建一次，发布退避不再阻塞事件循环。Shell 写入启动目录的文件不再使准备副本被判为损坏而整份重建。
- Prepared-version retirement (online, and offline `cache reclaim --kind exec-tree`) removes an already `.retired-` sibling in place instead of renaming it again. Two hosts cleaning up at once could split one tree across two names, and `rmSync(force)` reported success for the half it no longer found, leaking the rest.
- 准备版本退役（在线退役与离线 `cache reclaim --kind exec-tree`）对已是 `.retired-` 的兄弟目录改为原地删除，不再二次改名。两个宿主同时清理时可能把一棵树拆到两个名字下，而 `rmSync(force)` 对找不到的那一半照样报告成功，剩余部分因此泄漏。
- Add the `global.forceDefaultOpsPtc` bundle switch (default true): while the `dsh-ops` row is enabled and the `ops-ptc` preset registered, it forces the profile's default preset to `ops-ptc` at runtime by writing `selectedDefault` through the host settings service (the settings-page mechanism, overriding a manual choice). Turning the switch off, disabling or unloading the row restores the value captured before forcing, or the host `config.default` (the official default) when nothing was captured or the captured value is `ops-ptc`. The forced default persists through the host settings layer into the profile patch and survives a restart; saving another switch on the row re-confirms it, and a failed registration never forces while best-effort restoring a leftover forced default. A missing settings service or a failed write only logs a warning.
- 新增 bundle 总开关 `global.forceDefaultOpsPtc`（默认 true）：`dsh-ops` 行启用且 `ops-ptc` 预设注册成功时，在运行时通过宿主 settings 服务把 `selectedDefault` 写成 `ops-ptc`，强制新会话默认使用该预设（与设置页同一机制，会覆盖手动选择）。关闭开关、禁用或卸载插件行时恢复强制前捕获的值；未捕获或捕获值本身是 `ops-ptc` 时回退宿主 `config.default`（官方默认）。强制值经宿主设置层持久化到 profile patch，重启后保持；保存该行其它开关会重新确认；注册失败不强制，仅尽力回退残留默认。宿主 settings 服务缺失或写入失败只记 warning。
- Describe the `OPS (PTC)` preset in Chinese: "代码驱动的 PTC 工具面，由 dsh-ops 的 ops_* 工具扩展。" The name stays `OPS (PTC)`; the generated fragment and its sync script carry the new description.
- `OPS (PTC)` 预设描述改为中文「代码驱动的 PTC 工具面，由 dsh-ops 的 ops_* 工具扩展。」，名称仍为 `OPS (PTC)`；生成片段与同步脚本同步该描述。

- Add the `ops-ptc` enhanced preset as the fifth built-in mode. `dsh-ops` registers it at apply time through the host agent preset registry from the shipped `presets/ops-ptc.patch.yml` loader fragment (parsed by the host's `loadOverlayPatches`), not from a bundle patch or a plugin-manager row; the merged row gains an `ops-ptc` section with the same typed PTC surface, and compaction stays the official `compaction-basic`.
- 新增第五个内置增强模式 `ops-ptc`：`dsh-ops` 在 apply 时通过宿主预设注册表注册它，定义来自随包片段 `presets/ops-ptc.patch.yml`（由宿主 `loadOverlayPatches` 解析），不再是 bundle patch 或插件管理器行；单行配置新增 `ops-ptc` 分区并发布同一套类型化 PTC 工具面，压缩沿用官方 `compaction-basic`。
- Fix `ops-ptc` preset ownership: drop the old bundle-layer wiring (the fragment is no longer a bundle patch and the default is no longer a static `agent-preset-registry` override), so the preset is a runtime registration that lives and dies with the `dsh-ops` row and a missing or rejected fragment only warns while the tools keep working. Default handling now lives in the explicit `global.forceDefaultOpsPtc` switch; with the switch off, a manually set `ops-ptc` default must be switched before disabling that row or new sessions cannot resolve the preset.
- 修正 `ops-ptc` 预设归属：移除旧的 bundle 层接线（片段不再作为 bundle 补丁，默认也不再用静态 `agent-preset-registry` 覆盖），预设改为随 `dsh-ops` 行启停的运行时注册，片段缺失或注册被拒只告警、工具面照常工作。默认处理改由显式的 `global.forceDefaultOpsPtc` 开关负责；开关关闭时，手动设成 `ops-ptc` 的默认仍须先切换再禁用该行，否则新会话解析不到预设。
- Move the batch-call guidance to the editable English `prompts/batching-guidance.md`, delivered from that one file: a lesson once in the session's first accepted user-message batch (logged history, visible to the first request, never the system prompt), plus the shape notices described by the entry above; the prompt prefix and tool schemas stay unchanged, and an unreadable file skips delivery instead of failing the call. Progressive disclosure under `ops-ptc` still follows `dynamicTools` (mode switch AND bundle switch), and loaded APIs appear only on the next model step.
- 批量调用提示改为可编辑的英文外置文件 `prompts/batching-guidance.md`，统一从该文件投递：会话首个被接受的用户消息批次里教学一次（进入历史、模型第一条请求可见、不改系统提示词），另加上一条所述的形状提醒；系统提示词前缀与 tool schema 不变，文件读不到时跳过投递而不影响调用。`ops-ptc` 的渐进式披露仍由 `dynamicTools`（模式开关与 bundle 总开关的与门）控制，新加载的 API 只在下一模型步骤可见。

- The package no longer ships the duplicate `README.zh.md`; `README.md` is the Chinese readme and `README.en.md` the English one.
- 发行包不再包含重复的 `README.zh.md`：`README.md` 即中文说明，`README.en.md` 为英文说明。

- Run Niubash preparation/security suites in the parallel pool using their private prepared copies; only the prepack consumer remains exclusive. Reduce the cold-payload watchdog and Windows release-gate budget from 600 to 300 seconds, retaining explicit overrides and ample headroom above the measured cold setup.
- Niubash 准备与安全套件使用各自 prepared 副本进入并行池，仅 prepack consumer 保持独占；完整载荷看门狗与 Windows 发布门禁预算从 600 秒调为 300 秒，保留显式覆盖，并为实测冷启动保留充分余量。

- Windows publication now distinguishes genuine sharing/lock conflicts from unsupported exFAT locks and preserves unrelated IO errors instead of fabricating `REVISION_CONFLICT`. Volumes without named-stream/ACL support preserve available basic metadata with `metadataWarnings`; source metadata that is present but unsupported still fails closed (#800).
- Windows 发布错误现在区分真实的共享/锁冲突、exFAT 不支持的锁及其他 IO 错误，不再伪造 `REVISION_CONFLICT`。不支持命名流/ACL 的卷会保留可用基本元数据并返回 `metadataWarnings`；源文件确有不受支持的元数据时仍闭锁拒绝（#800）。
- `stat`, `copy`, `move` and `remove` compute SHA-256 revisions by streaming, so revision checks no longer impose the 32 MiB whole-content buffer limit. Hex inspection seeks for its requested window instead of materializing the file; content-holding operations retain explicit size errors, and an unsupported inspect `encoding` is an `INVALID_ARGUMENT` naming that field.
- `stat`、`copy`、`move` 与 `remove` 改为流式计算 SHA-256 revision，不再受 32 MiB 完整内容缓冲限制。hex 检查按请求窗口定位读取，不再物化整个文件；必须持有内容的操作保留明确的大小错误，不支持的 inspect `encoding` 改为指明该字段的 `INVALID_ARGUMENT`。
- Search depth overflow now skips only the affected subtree and records `skipReasons`, while entry/file budget stops also record their cause. Blank glob entries name their index, grep pattern/limit errors are distinct, and directory replace records permission-denied reads and continues eligible neighbors while lock, staging and publication denials still fail (#796, #797).
- 搜索深度超限现在只跳过对应子树并记录 `skipReasons`，目录项/文件预算停止也会记录原因。空白 glob 条目会指明索引，grep 的 pattern 与 limit 错误分别报告；目录 replace 会记录读取权限拒绝的路径并继续处理其他合格文件，更新锁、暂存与发布阶段的权限拒绝仍使调用失败（#796、#797）。
- Read-only file/result worker deadlines, caller cancellation, lossy output and nonzero exits now report `effectState: none` with `TIMEOUT`, `ABORTED`, `OUTPUT_LIMIT` or `EXECUTOR_UNAVAILABLE` as appropriate; signal death remains `RESULT_UNKNOWN` without implying mutation. Mutating calls retain uncertainty. Bash preparation that never returned a process handle likewise reports no effects and keeps its failure-specific retry advice.
- 只读文件/结果 worker 的真实截止、调用方取消、输出丢失与非零退出现在报告 `effectState: none`，分别使用 `TIMEOUT`、`ABORTED`、`OUTPUT_LIMIT` 或 `EXECUTOR_UNAVAILABLE`；信号死亡仍为 `RESULT_UNKNOWN`，但不暗示发生写入。写入调用仍保留不确定性。Bash 准备在返回进程句柄前失败时同样报告无效果，并保留按失败类别给出的重试建议。
- `write_file`/`edit_file` descriptions and bilingual contracts now state the effective 2 MiB request budget, and oversized writes name `content` and advise splitting. Bash guidance requires background jobs for long-running/daemon starts and notes that `job_kill` terminates the job's process tree.
- `write_file`/`edit_file` 说明及双语契约现在标明实际的 2 MiB 请求预算，超大写入错误会指明 `content` 并建议拆分。Bash 指引要求长时间运行进程/守护进程使用后台任务，并说明 `job_kill` 会终止该任务的进程树。

- If another profile with a different Niubash pin retires the selected runtime, recover it once on the next call from its selected verified source without retiring other pins. Online retirement leaves other hashes' in-progress staging directories for offline cleanup.
- 同一 DSH_HOME 的另一 profile 使用不同 Niubash pin 并退役所选运行时时，下次调用从原选定的已验证源恢复一次，不退役其他 pin；在线退役保留其他哈希构建中的 stage 目录，交由离线回收。

- Retire obsolete prepared Niubash versions, broken/retired leftovers and same-hash staging leftovers after successful selection: rename each exact namespace directory once before best-effort deletion, leave busy versions for later, and keep unrelated paths untouched. `cache status/reclaim --kind exec-tree` also covers non-current prepared versions, never the current hash.
- 成功选择 Niubash 后退役旧准备版本及 broken/retired 和同哈希 stage 残留：仅处理精确命名空间目录，先尝试改名一次再尽力删除，保留繁忙版本待后续清理，不碰无关路径；`cache status/reclaim --kind exec-tree` 同样覆盖非当前准备版本，绝不回收当前哈希。

- Prepare Windows Niubash once per frozen manifest hash under `DSH_HOME`, copying the source without hardlinks and publishing command faces plus startup directories atomically. Calls reuse the prepared runtime outside the workspace and retain host confinement, without per-call execution trees, hashing, seals, receipts or disposal. `DSH_OPS_EXEC_ROOT` and `NIUBASH_VERIFY=deep` no longer configure execution; the former remains available only to discover legacy trees for offline reclamation (#817).
- Windows Niubash 按冻结清单哈希在 `DSH_HOME` 中一次性准备：复制源载荷但不建立源硬链接，预生成命令 face 与启动目录后原子发布。每次调用复用工作区外的准备运行时、保留宿主约束，不再创建执行树、哈希、封印、写收据或释放副本。`DSH_OPS_EXEC_ROOT` 与 `NIUBASH_VERIFY=deep` 不再配置运行行为；前者仅为离线回收发现旧执行树保留（#817）。

- Bound Windows first-preparation publication rename backoff to 10 seconds for temporary scanner sharing refusals only; preserve explicit publication diagnostics and never retry commands.
- Windows 首次准备发布时，仅对扫描器临时共享拒绝的目录 rename 退避最多 10 秒，保留明确发布诊断，绝不重试命令。
- Repair a damaged prepared Niubash version once at selection: move it aside, rebuild from the verified source, clean the old version best-effort, and report both causes if fresh preparation fails.
- 准备后的 Niubash 版本损坏时，在选择阶段移走旧目录并从已验证源载荷重建一次，尽力清理旧版本；新准备仍失败时同时报告两次错误。
- Reclaim incomplete legacy Niubash execution trees without requiring a completed execution receipt; verify every existing payload member, clear legacy deny ACEs/read-only attributes, and retain unknown contents. Offline confirmation is still required (#808).
- 回收不完整的旧 Niubash 执行树时不再要求完整执行收据；核验每个现存载荷成员，解除旧 deny ACE/只读属性，保留未知内容，仍要求明确离线确认（#808）。
- Official read/glob/grep declarations now yield to an admitted OPS replacement in the same model step, sharing the source's conditional admission rather than publishing both and refusing official calls with `MODE_REPLACEMENT`. When the counterpart is unavailable, official fallback keeps its schema and execution callbacks and respects existing restrictions; an unlinked host scope leaves the original official definitions untouched (#787).
- 官方 read/glob/grep 与 OPS 替代工具现在按同一模型步骤的准入结果互斥声明，不再同时发布后以 `MODE_REPLACEMENT` 拒绝官方调用；替代工具不可用时，官方回退保留原 schema 和执行回调，并遵守已有工具限制；宿主作用域关联失效时保留官方原始定义（#787）。
- Publication diagnostics distinguish stale or unadmitted definitions (`PUBLICATION_IDENTITY_MISMATCH`) from missing or conflicting dispatch grants (`PUBLICATION_GRANT_UNAVAILABLE`), without changing authorization boundaries or claiming a root-cause fix for #784.
- 发布诊断区分过期或未准入的定义（`PUBLICATION_IDENTITY_MISMATCH`）与缺失或冲突的分派授权（`PUBLICATION_GRANT_UNAVAILABLE`）；不改变授权边界，也不将诊断改进宣称为 #784 根因修复。
- Retain explicit create-only `expectedRevision: "absent"` guidance in compact tool help and refresh deferred-tool security/regression fixtures (#817).
- 精简工具说明时保留 create-only 所需的 `expectedRevision: "absent"` 明示，并同步延迟加载工具的安全与回归测试夹具（#817）。

- Reduce per-request tool overhead: Standard/Cordis keep only inspect/glob/grep resident, with read_files/result discovered on demand; PTC initially keeps inspect and load_sdk, with result loadable on demand even when allowedTools is empty. Replace always-resident capability directories with one-line loader pointers and remove prompt/schema repetition without changing argument defaults, limits, paging completeness or authority checks (#817).
- 减少每请求固定工具开销：Standard/Cordis 仅常驻 inspect/glob/grep，read_files/result 按需发现；PTC 初始仅保留 inspect 与 load_sdk，即使 allowedTools 为空仍可按需加载 result。常驻能力目录改为一行加载器指引，删除提示词与 schema 的重复说明，不改变参数默认值、限额、分页完整性或权限检查（#817）。
- Give CPU-bound test compilers, packers and fixture checks a shared 120-second subprocess budget so parallel-load contention is not mistaken for a hang; the CI suite watchdog remains in force and no failure is retried.
- 测试中的编译器、打包器和 fixture 检查统一使用 120 秒子进程预算，避免把并行负载争用误判为挂死；保留 CI 套件 watchdog，失败不重试。

- Run test suites in a bounded worker pool with isolated processes/homes, buffered output, per-suite timings and a slowest-ten summary; `DSH_OPS_TEST_JOBS=1` restores serial execution. Only the Niubash consumer stays exclusive because prepack rebuilds shared `lib/`; preparation and security suites use private prepared copies and run with the pool. Cache CLI fixtures use unique scratch directories across runs. Remove timeout retries and avoid repeating the plugin build and manifest validation inside the release gate.
- 测试套件改为有界并行，保留独立进程与临时 home，整块输出每套结果、耗时和最慢十套；`DSH_OPS_TEST_JOBS=1` 可恢复串行。仅 Niubash consumer 因 prepack 重建共享 `lib/` 保持独占；准备与安全套件改用各自 prepared 副本，可进入并行池。缓存 CLI fixture 使用跨运行唯一的 scratch 目录；删除超时重试，并去掉发布门禁内重复的插件构建与 manifest 校验。

- Unsealing an execution tree no longer skips a file whose Windows `dev:ino` matches another member's. That key is not unique on Windows, so a skipped file stayed read-only, could not be removed, and left the whole tree behind in the temp directory; a repeated `chmod` on a genuinely shared inode is harmless (#804).
- 解封执行树时不再按 `dev:ino` 跳过文件：该键在 Windows 上并不唯一，被跳过的成员会一直只读、删不掉，进而把整棵树留在临时目录里。对真正共享的 inode 重复 `chmod` 无害（#804）。
- A hardlink clone the filesystem refuses with `UNKNOWN` now rebuilds the tree as copies. Windows reports the per-inode link limit under that single code, so the five-code fallback gate never matched and every Bash call failed until the condition cleared on its own; the fallback now also records the payload's highest link count so the ceiling is visible next time (#804).
- 硬链接克隆遇到 `UNKNOWN` 失败时改为重建为复制副本。Windows 把 inode 链接上限归到这一个错误码下，此前五码白名单永远匹配不到，复制兜底不触发，每次 Bash 调用都会失败，只能等外部条件自行消失；现在回退还会记录 payload 的最高链接数，下次能直接看出是否触顶（#804）。
- A Bash/Niubash preparation failure now shows the link-count paragraph only when the failure itself carries a link-count signature, and that paragraph no longer tells an installation already on 0.5.2 to upgrade to 0.5.2. Every other unclassified failure keeps its own reason and falls through to the default text (#805).
- Bash/Niubash 准备失败现在只在错误本身带 link-count 特征时才显示那段说明，且该段不再要求已经运行 0.5.2 的安装去升级到 0.5.2；其余未分类失败保留自身原因、走默认文案（#805）。
- A Bash slot whose executor never resolved now says so in the prompt instead of rendering an empty section: the notice quotes the resolution `source` and `detail` (which already ends with the deployment remedy), points file work at the OPS file tools, and refuses to imply that swapping shells is a repair. Official PowerShell is still never hidden while Bash is unavailable.
- Bash 执行器未能解析时，提示段落不再留空，而是明确说明不可用：引用解析结果的 `source` 与 `detail`（后者已含部署侧修复办法），指明文件读写应走 OPS 文件工具，并明确不得以换 shell 充当修复；Bash 不可用时官方 PowerShell 仍绝不被隐藏。
- Load `@deepseek-ai/dsh-scope` from the copy the running host resolves. A bundle that hoists its own copy into the profile tree used to shadow the host's, so scope contexts read as unscoped and creating a session failed with `Publication scope must match its registration context` (#752). The adapter resolves the host entry's copy, then the profile layer, then the bare specifier.
- 从宿主实际解析到的那份 `@deepseek-ai/dsh-scope` 加载 scope 助手。某个 bundle 把副本提升进 profile 目录树时会遮蔽宿主那份，作用域上下文读不到标签，新建会话报 `Publication scope must match its registration context`（#752）。adapter 依次从运行入口、profile 层、最后才是裸导入解析。

## [0.5.2] — 2026-11-08 — Patch release

- Fix concurrent Windows Niubash preparation by verifying stable file identities instead of shared hardlink counts; retain preparing trees through disposal without replacing the zero-copy path or reverting 0.5.1's bounded retention.
- 修复 Windows Niubash 并发准备：以稳定文件身份而非共享硬链接计数校验，准备中的执行树参与释放协调；保留零拷贝路径和 0.5.1 的有界保留修复。
- Allow the merged settings row to persist and clear the selected Git Bash path in all four built-in modes.
- 合并设置行可在四种内置模式中保存、清除选定的 Git Bash 路径。
- Offline execution-cache reclamation discovers configured/same-volume roots and clears the verified tree's read-only/deny-delete seal before removal; Niubash failures give specific recovery commands instead of promising a retry fixes every failure.
- 离线执行缓存回收覆盖显式及同卷根目录，删除前解除已验证树的只读/拒绝删除封印；Niubash 故障提供具体恢复命令，不再笼统承诺重试可修复。

## [0.5.1] — 2026-11-08 — Patch release

- Bound temporary-resource growth through ownership ledgers, deferred result-cache cleanup and explicit cache reclamation; preserve data-bearing snapshots and user content. Host output spills now have bounded retention rather than accumulating indefinitely.
- 通过归属台账、结果缓存延迟清理与显式缓存回收约束临时资源增长，保留含数据的快照与用户内容；宿主输出 spill 采用有界保留，不再无限积累。
- Packing an installed package no longer requires repository-only build scripts; source checkouts still build and verify their payload before packing.
- 从已安装包重新打包不再依赖仓库专用构建脚本；源码检出打包前仍执行构建与载荷校验。
- Include the integrated cross-platform index/query work and its verified Windows, Linux and macOS correctness fixes; the Windows MFT source remains opt-in.
- 包含已集成的跨平台索引/查询及经过验证的 Windows、Linux、macOS 正确性修复；Windows MFT 来源仍须显式开启。

- `ops_grep` gains `outputMode: "definitions"`: it returns only the lines where the matched identifier is declared (function, method, type, variable, macro), classified lexically in the native worker — no parser, no new dependency, same no-follow/credential/limit boundaries. `matched` counts every matching line and `total` the returned declarations, so a complete scan reports how many references it withheld; `multiline` and context flags are refused in this mode.
- Add `dsh-ops cache status|reclaim`: report every temporary resource OPS can reproduce — kept provision downloads, Niubash staging/previous siblings, quarantined Bash IPC generations, audit-store writer temporaries and per-call execution trees — with per-row ownership evidence, `deleted`/`kept`/`unverified` decisions and byte totals. It previews by default, refuses `--yes` without `--all-hosts-stopped`, and never deletes on a name pattern, mtime or dead PID.
- Failed provision downloads are registered under `<DSH_HOME>/dsh-ops/pending/` and reclaimed under a count/byte/age budget; a shell version is unpacked and verified in a staging sibling and only then renamed into place, so a failed or interrupted install leaves the previous version usable and no half-unpacked tree.
- Niubash staging and previous siblings are verified before use: a complete staged tree is reused, a complete previous tree is restored when the target is missing, and trees that do not verify are kept. A refused previous-tree removal no longer reports a completed install as failed.
- Offline Bash IPC cleanup reclaims quarantined copies beyond the newest two; audit-store `.tmp` writer files are swept when the store is opened for writing.
- `ops_grep` 新增 `outputMode: "definitions"`：只返回匹配标识符处于声明位置的行（函数、方法、类型、变量、宏），由 native worker 做词法判定——不引入解析器与新依赖，沿用 no-follow/凭证/限额边界。`matched` 计所有匹配行、`total` 计返回的声明行，完整扫描可据此知道略过了多少引用；该模式拒绝 `multiline` 与上下文参数。
- 新增 `dsh-ops cache status|reclaim`：报告 OPS 可再生的全部临时资源（保留的 provision 下载、Niubash staging/previous 兄弟目录、被隔离的 Bash IPC generation、审计写入临时文件和每调用执行树），逐项给出来源证据、`deleted`/`kept`/`unverified` 决策与字节数。默认预览，缺少 `--all-hosts-stopped` 时拒绝 `--yes`，绝不按名字、mtime 或死 PID 删除。
- 失败的 provision 下载登记到 `<DSH_HOME>/dsh-ops/pending/` 并按数量/字节/年龄预算回收；shell 版本先在 staging 兄弟目录中解包校验、再 rename 就位，失败或中断不再留下半解包目录，也不再破坏旧版本。
- Niubash 的 staging/previous 兄弟目录先验证后使用：完整 staging 直接复用、target 缺失时用完整 previous 恢复、无法验证的保留；删除 previous 失败不再把已完成的安装报成失败。
- 离线 Bash IPC 清理会回收最新两份之外被隔离的副本；审计存储以写模式打开时清扫 `.tmp` 写入残留。
- The per-call Niubash execution root now follows the payload's volume on Windows. When `DSH_OPS_EXEC_ROOT` is unset and `os.tmpdir()` sits on another volume, the clone is created below `<payload volume>\dsh-ops-exec`, and the default configuration keeps the zero-copy hardlink path instead of silently falling back to copying 785 MiB per call. That directory must be a real directory the current account owns — a junction, a directory owned by another account, or a path overlapping the payload is refused and the call falls back to the temp directory with the reason reported; an explicit `DSH_OPS_EXEC_ROOT` is validated the same way but fails loudly instead of being silently replaced. POSIX paths always reduce to one volume root, so a tmpfs `/tmp` still needs an explicit `DSH_OPS_EXEC_ROOT`.
- 每次调用的 Niubash 执行根在 Windows 上改为跟随载荷所在卷：未设置 `DSH_OPS_EXEC_ROOT` 且 `os.tmpdir()` 与之不同卷时，克隆改在 `<载荷所在卷>\dsh-ops-exec` 下创建，默认配置因此保持零拷贝硬链接路径，而不是静默回退为每次调用复制 785 MiB。该目录必须是当前账户拥有的真实目录——重解析点、被其他账户拥有的目录、或与载荷路径重叠时会被拒绝，调用回退到临时目录并报告原因；显式设置的 `DSH_OPS_EXEC_ROOT` 走同样校验，但会直接报错，不会被静默替换。POSIX 路径一律归约为同一个卷根，因此 tmpfs 上的 `/tmp` 仍需显式设置 `DSH_OPS_EXEC_ROOT`。
- Fixed the stale `niubash-consumer` assertion that still expected `all 10 checks passed` after `niubash-security-host` grew to 11 checks, which failed every full-gate run.
- 修正 `niubash-consumer` 中过时的断言：`niubash-security-host` 增至 11 项检查后，consumer 仍断言 `all 10 checks passed`，导致完整门禁必挂。
- An execution root below the workspace now clones by copy instead of hard links. The host sandbox labels the workspace tree with an inheritable Low mandatory label; a hard-linked payload would export that label onto the shared file object, and every later `niu.exe` image would run at Low integrity — full access included, where an unconfined shell must be able to write a Medium directory.
- 位于工作区之下的执行根改为复制克隆而不是硬链接：宿主沙箱会给工作区树打上可继承的 Low 强制标签，硬链接会把该标签带到共享文件对象上，之后每次 `niu.exe` 镜像都会以 Low 完整性运行——包括 full access，而不受限的 shell 本应能写 Medium 目录。

- Every merge gate is now a real gate. `validate-windows`, `validate-macos-intel` and `tools-trial` lost `continue-on-error` and joined `CI required`'s `needs` and failure loop; the bench smoke moved to `benchmark-gates.yml` (dispatch + monthly schedule) so `ci.yml` has no non-blocking job; `node-floor` runs on Linux and Windows; a new `rust-lint` job gates `cargo fmt --check` and `clippy -D warnings` on the pinned 1.97.1 toolchain (`native/rust-toolchain.toml`). `scripts/check-workflows.mjs` now states the blocking topology in one place (`EXPECTED_BLOCKING`) and fails when a job is unclassified, when `needs` disagrees, or when a failure-loop entry is missing; timeouts are tightened from measured p99.
- Publishing is immutable. The release `gate` refuses a tag that was force-moved away from the built commit, requires a successful `CI required` check on the tagged commit, runs the same `verify-gate.mjs` as CI (restoring the skip-is-not-a-pass assertions and running the Niubash payload suites instead of skipping them), and `publish` only appends missing assets — no `--clobber`. `v0.5.0`'s four tag moves and post-publication asset replacement are the accident this prevents. The ruleset template also carries a merge queue, applied by the idempotent `scripts/apply-ruleset.mjs`.
- 每个合并门禁都成为真正的门禁：`validate-windows`、`validate-macos-intel`、`tools-trial` 去掉 `continue-on-error` 并加入 `CI required` 的 `needs` 与失败判定循环；bench smoke 移到 `benchmark-gates.yml`（手动 + 每月调度），`ci.yml` 不再有非阻塞 job；`node-floor` 覆盖 Linux 与 Windows；新增 `rust-lint`，用 `native/rust-toolchain.toml` 钉住的 1.97.1 门禁 `cargo fmt --check` 与 `clippy -D warnings`。`scripts/check-workflows.mjs` 用 `EXPECTED_BLOCKING` 单一事实源校验“job 已分类 / needs 与循环一致”，并按实测 p99 收紧超时。
- 发布不可变：release `gate` 拒绝被 force-move 的 tag，要求 tag commit 的 `CI required` 为 success，并改用与 CI 相同的 `verify-gate.mjs`（恢复“skip 不是通过”的断言，Niubash 载荷套件真跑）；`publish` 只补缺失资产，不再 `--clobber`。规则集模板带上 merge queue，由幂等的 `scripts/apply-ruleset.mjs` 下发。

## [0.5.0] — 2026-11-06 — Stable release

- This stable release summarizes the user- and developer-facing changes since v0.4.0, including the 0.4.1-0.4.4 patch releases and the 0.5.0 previews. **Breaking:** the 0.5 series targets DSH 0.2.2-rc.1 and later 0.2.2 releases only; older hosts are no longer supported.
- 本正式版汇总自 v0.4.0 起（含 0.4.1-0.4.4 补丁版与 0.5.0 预览版）的用户与开发者相关变更。**破坏性变更**：0.5 系列仅面向 DSH 0.2.2-rc.1 起的 0.2.2 发行线，不再支持旧宿主。

- The built-in Minimal, Standard, PTC and Cordis presets now hide the host PowerShell by default, still only while their Bash replacement is callable, the global gate allows it and the dsh-win-pwsh7 link is off; saved explicit values, custom presets and the global veto are unchanged.
- 内置极简、标准、PTC 与创造预设默认隐藏宿主 PowerShell，但仍要求其 Bash 替代工具可调用、总闸允许且未开启 dsh-win-pwsh7 联动；已保存的显式值、自定义预设与总闸否决保持不变。

- Plugin detail pages now show a curated introduction through the locale meta.detail entry instead of the repository README.
- 插件详情页通过 locale 的 meta.detail 展示专门编写的介绍，不再直接使用仓库 README。

- Align the runtime settings surfaces with the shipped Niubash payload. The status card reports the executor the host actually resolves per mode (packaged payload, provisioned copy, explicit path, PATH or well-known install) instead of an install inventory, names each mode when they disagree, and no longer claims no Bash exists while the packaged payload is running. The install preview now names the pinned Niubash archive, its digest, and the DSH_HOME target it really writes, replacing the leftover Git for Windows facts.
- 设置页运行时卡片与随包 Niubash 对齐：状态按宿主对各模式的实际解析（随包载荷、托管副本、显式路径、PATH 或标准安装位置）报告执行器，模式之间不一致时逐项列出，不再在随包载荷可用时声称没有 Bash；安装预览改为真正会下载的固定 Niubash 归档、摘要与 DSH_HOME 目标，替代遗留的 Git for Windows 数据。

- Add a Bash executor card to the row page. It switches every mode between the packaged Niubash rung (removing `bashPath`) and one Git Bash/MSYS executable, offers the host's scanned installations, accepts a typed absolute path, and validates the choice through the host before the revision-checked save writes `bashPath`; the CLI exposes the same choice as `bash-runtime niubash` and `bash-runtime git --path`.
- 配置页新增 Bash 执行器卡片：在所有模式之间切换随包 Niubash（移除 `bashPath`）或一个 Git Bash/MSYS 可执行文件，列出宿主扫描到的安装、允许输入绝对路径，并在带版本校验的保存写入 `bashPath` 之前由宿主校验；CLI 以 `bash-runtime niubash` 与 `bash-runtime git --path` 暴露同一选择。

- 运行时状态卡片不再把随包载荷当作“未安装”：只有在 DSH_HOME 真的存在托管副本、或随包载荷缺失需要恢复时才显示该行；同时排除 Windows Store 的 `WindowsAppsash.exe`（WSL 别名），它不会被当作 Git Bash。
- The runtime card no longer treats the packaged payload as a missing installation: the managed-copy row appears only when one exists or when installing is the recovery, and the Windows Store `WindowsAppsash.exe` alias (WSL) is never offered as Git Bash.
- 插件详情页说明进入设置页的路径：向下翻页后点击“包含的组件”内的“dsh-ops>”进入设置界面。
- The plugin detail now names the navigation: scroll down, then open the settings page through “dsh-ops>” inside “Included components”.
- The Windows default shell is now the complete official Niubash v1.5.0 payload shipped inside the package: the archive, source tree and every per-call execution copy are verified, a missing payload never falls back implicitly to ambient Bash, and managed install, status, select and remove commands are provided.
- Windows 默认 Shell 改为随主包携带的完整官方 Niubash v1.5.0 载荷：逐条校验归档、源树与每次调用的执行副本，缺少载荷时不隐式回退到环境 Bash，并提供托管安装、状态、选择与卸载命令。

- Run `prepack` through `bin/prepack.mjs`: a checkout still builds and checks the payload, while packing an installed package without the repository `scripts/` directory no longer fails with `MODULE_NOT_FOUND`.
- `prepack` 改由 `bin/prepack.mjs` 执行：仓库检出仍会构建并校验载荷，而从已安装包（没有仓库 `scripts/`）重新打包不再以 `MODULE_NOT_FOUND` 失败。

- Add the read-only `dsh-ops disk status [--json]` report: an ownership registry for every disk family the plugin writes (R1–R13), a bounded measurement that never follows links, per-category default actions, reclaim evidence with blocked reasons, and a validated `disk.status`/`disk.retention` config skeleton (the retention keys are a contract only; this release deletes nothing).
- 新增只读的 `dsh-ops disk status [--json]`：为插件写入的每个磁盘家族（R1–R13）建立归属清单，提供不跟随链接的有界测量、按类别的默认动作、带阻塞原因的回收证据，以及经校验的 `disk.status`/`disk.retention` 配置骨架（retention 键只是契约，本版不删除任何内容）。

- Keep zero-byte ERROR_MORE_DATA completions incomplete instead of treating them as end-of-data.
- ERROR_MORE_DATA 零字节完成保留不完整状态，不再误报数据结束。

- Record deferred result-cache cleanup for a root before its first caller can use it, retry it with bounded exponential backoff when workspace-write authority returns or at the next start-up, and reclaim idle roots that no session references. The native purge deliberately keeps the root, its scope directory and the lock; the new host-side sweep reclaims empty and lock-only roots by default, validates the whole directory structure before deleting a name, skips and reports any root with an unknown entry, excludes this process's live roots, and reports aggregate root/byte budget violations as blocked roots without ever deleting a root that still holds snapshot data. A session whose cache root was removed externally now recreates it instead of failing. `dsh-ops result-cache status|reclaim [--apply]` exposes the same bounded pass (#721).
- 在首个调用可使用结果缓存根之前登记该根的延迟清理；恢复 workspace-write 授权或下次启动时按有界指数退避重试，并回收已无会话引用的空闲根。native purge 有意保留根目录、作用域目录与锁，新的宿主侧清扫默认回收空根与只剩 lock 的根，删除任何名字前校验完整目录结构，遇未知条目整根跳过并报告，排除本进程活跃根，并把聚合根数/字节预算超限的根标为 blocked，永不删除仍含快照数据的根。缓存根被外部删除后，会话会重建它而不是报错。`dsh-ops result-cache status|reclaim [--apply]` 暴露同一次有界清扫（#721）。
- Clone each Windows Niubash execution tree by hardlink, seal the shared payload inodes read-only for the duration of the command, and verify the clone stat-only before spawn. The execution receipt records the clone mode, the copy-fallback cause when hardlinks are refused, the source manifest digest and the seal level; `DSH_OPS_EXEC_ROOT` moves the execution root parent (physically resolved against the payload) and `NIUBASH_VERIFY=deep` restores the full per-call re-hash.
- 每调用的 Windows Niubash 执行树改为硬链接克隆，命令运行期间把共享载荷 inode 封印为只读，spawn 前只做 stat 校验。执行收据记录克隆模式、硬链接被拒时的复制回退原因、源清单摘要与封印级别；`DSH_OPS_EXEC_ROOT` 移动执行根父目录（按载荷做物理路径解析），`NIUBASH_VERIFY=deep` 恢复每调用全量重哈希。
- Preserve PTC paging of session-owned legacy snapshots and batch audits through the shared result adapter, while Native still accepts only ref:// references. Refuse result storage when the active PTC parent's presentation changes or its inspection fails before cache IO. Await shared publication readiness and roll back permanent delayed initialization failures.
- 共享 result 适配器保留 PTC 对会话自有旧快照与 batch 审计的分页，Native 仍仅接受 ref:// 引用；活动 PTC 父调用的展示变化或检查失败时，在缓存 IO 前拒绝存储。等待共享发布就绪，并回滚延迟初始化的永久失败。

- Share a bounded registry-refusal cooldown across publication rows, retaining refused withdrawals and recovering owed registrations without another session event. Include accepted PTC dispatch settlements in TUI attention badges.
- 各发布行共享有界注册拒绝冷却，保留被拒绝的撤销操作，并在没有新会话事件时恢复待发布项；TUI 提醒徽章计入已接受的 PTC 分派结算。

- Roll back rejected discovery attachments without leaving registrations or selection observers, observe background failures, and verify settings persistence with Cordis 4.1.0. Render PTC guidance only after the public presentation waterfall confirms PTC; Native prompt text and wire declarations remain unchanged when PTC is enabled.
- discovery 挂载失败时回滚注册与选择观察器，接住后台失败，并验证 Cordis 4.1.0 设置持久化；仅在公开展示 waterfall 确认 PTC 后生成专属引导，启用 PTC 不改变 Native 提示词与 wire 声明。

- Restore the previous scoped PTC SDK after overlapping rows unload; stop superseded asynchronous attachments before publishing through disposed contexts. Conditional official replacements may remain model-visible: dispatch is guarded only by same-step OPS admission and current consumer authority, so an unavailable counterpart cannot disable both tools.
- 重叠行卸载后恢复原作用域 PTC SDK；异步挂载被取代后停止发布，避免使用已释放上下文。条件性原版替换可能仍对模型可见；仅同一步骤准入 OPS 对应项且消费者当前有权限时守卫分派，避免对应项不可用时两边同时禁用。

- Unify Native/discovery/PTC file and result publication with typed Outcome values and separate compact Native rendering; preserve fresh-read evidence, CAS and authority. Result uses one put/page/release schema, rejects Native put before IO, and defaults root to live cwd in both projections. Real source/grant changes conservatively invalidate all old steps sharing that registration; resolve again, never automatically replay.
- Native/发现/PTC 文件与 result 统一发布，执行值为类型化 Outcome，Native 文本独立紧凑渲染，保留新鲜读取证据、CAS 与权威检查。result 统一 put/page/release schema，Native put 在 IO 前拒绝，两投影 root 均默认实时 cwd；真实来源/grant 变化保守使共享注册旧步全部失效，须重新 resolve，禁止自动重放。

- Make the 0.5 series native to DSH 0.2.2-rc.1 and later 0.2.2 releases, dropping older hosts while retaining the DSH adapter. Use stable conditional discovery/PTC definitions, captured step admission for replacement guards, required live working directories and complete writable-root authority checks.
- 0.5 系列原生面向 DSH 0.2.2-rc.1 起的 0.2.2 发行线，停止支持旧宿主但保留 DSH adapter；发现/PTC 使用稳定条件注册，替换 guard 使用本步准入集，必须提供实时工作目录，并完整复核额外可写根权限。

- Accept package-manager hardlinks only in rehashed Niubash source payloads while requiring exclusive execution copies; cover a real offline pnpm hardlink consumer and keep gate orchestration fixtures independent of a host Git Bash installation.
- Niubash 源载荷逐字节校验后兼容包管理器硬链接，执行副本仍要求独占文件；增加真实离线 pnpm 硬链接消费者验证，并让门禁编排测试不依赖宿主 Git Bash 安装。

- Repin the rebuilt official Niubash 1.5.0 Windows x64 archive after checking its GitHub asset digest, published SHA256SUMS and complete member inventory; keep strict archive and per-file validation.
- 核对 GitHub 资产摘要、官方 SHA256SUMS 与完整成员清单后，重新固定官方重建的 Niubash 1.5.0 Windows x64 归档；保留严格归档与逐文件校验。

- Document binary locations and ownership for npm/marketplace/CLI updates, fixed-directory replacement, disposable execution copies, explicit legacy cleanup and shared-store limits; do not add unsafe automatic uninstall hooks.
- 说明 npm/市场/CLI 更新的二进制位置与归属、固定目录替换、临时执行副本、显式旧载荷清理和共享缓存边界；不添加不安全的自动卸载钩子。

- Preserve preparation-time Bash runtime and authority error codes separately from spawn diagnostics; recheck the absolute monotonic deadline before spawning even when synchronous legacy MSYS preparation blocks its timer. Preparation can still exceed the budget, but an expired call never starts a command.
- 保留 Bash 准备阶段的运行时与权限错误码，与实际 spawn 诊断分开；即使同步 legacy MSYS 准备阻塞计时器，也在 spawn 前复核单调时钟绝对 deadline。准备本身仍可能超出预算，但已超时调用不会启动命令。

- Embed the complete frozen official Niubash v1.5.0 Windows x64 payload as the default shell backend; verify source and per-call execution trees, include preparation in cancellation/deadlines, preserve results on cleanup failure, and integrate managed install/status/select/removal. Missing payloads never switch implicitly to ambient Bash; explicit Git Bash and POSIX system Bash remain supported. This full-package-first choice does not rule out rubash-only later.
- Windows x64 默认 Shell 改为固定官方 Niubash v1.5.0 完整载荷；校验源树及每调用执行树，准备阶段纳入取消/超时，清理失败不覆盖结果，并接通托管安装/状态/选择/卸载。缺载荷不隐式切换环境 Bash，保留显式 Git Bash 与 POSIX 系统 Bash。这是先完整包的阶段选择，不否定后续 rubash-only。
- Stop attempting an inherited-tool restriction for a Bash this consumer published into the Agent's own layer, which `restrict()` never masks: a preset that does not own the publication no longer reports `inherited bash restriction failed: tools.restrict() names unknown global tool "ops_bash"` on every reconcile (#652).
- 不再对注册在 Agent 自有层的 Bash 尝试继承工具限制（`restrict()` 本就不遮蔽自有层注册）：不持有该发布的 preset 不再在每一轮 reconcile 重复报告 `inherited bash restriction failed: tools.restrict() names unknown global tool "ops_bash"`（#652）。
- Keep `turn` on projected `tool/call` and `tool/result` records. A step number restarts at 1 in every turn, so a log row that carried only `step` could not be attributed to the turn it happened in (#644).
- 投影后的 `tool/call` 与 `tool/result` 记录保留 `turn`。step 编号在每个 turn 都从 1 重来，只带 `step` 的日志行无法归到它实际发生的那个 turn（#644）。

- Stop refusing a replaced official tool on behalf of a request that never carried its replacement: the guard now answers for the tool surface that request was assembled with instead of the registry's current view, so a replacement that landed after the request was captured is no longer enforced against the call the model can actually make (#578).
- 不再因某次请求从未携带替换而拒绝被替换的官方工具：替换守卫改为按该请求组装时的工具面判定，而不是注册表当前视图；在请求快照之后才落地的替换，不再被用来拒绝模型实际能发出的那次调用（#578）。
- Accept a Windows workspace that already grants the host's effective WRITE_OWNER prerequisite even when another account (for example BUILTIN\Administrators) owns it, require ownership only when preparation must add that ACE, and report an owner mismatch separately from a missing WRITE_OWNER (#651).
- Windows 工作区若已具备宿主所需的有效 WRITE_OWNER，即使所有者是 `BUILTIN\Administrators` 等其它账户也直接使用；只有确实需要补该 ACE 时才要求所有者是当前用户，并把「所有者不匹配」与「缺少 WRITE_OWNER」分开报告（#651）。

- Give an Electron self-runner Node mode instead of refusing every confined Bash call: a confined Windows sandbox runs the Desktop executable itself as the Node runner, so `ops_bash` could answer every command in `read-only` and `workspace-write` with `EXECUTOR_UNAVAILABLE`. Only a self-runner (a prepared argv whose first element is the Desktop executable) gains `ELECTRON_RUN_AS_NODE=1`; sandbox, policy and command are unchanged (#574).
- 让 Electron 自跑 runner 进入 Node 模式，而不是拒绝所有受限档位的 Bash 调用：Windows 受限沙箱会把 Desktop 可执行文件自身当作 Node runner，导致 `read-only` 与 `workspace-write` 下 `ops_bash` 对任何命令都回答 `EXECUTOR_UNAVAILABLE`。现在只有自跑 runner（准备阶段 argv 的第一个元素即 Desktop 可执行文件）会补上 `ELECTRON_RUN_AS_NODE=1`，沙箱、策略与命令本身不变（#574）。
- Give the discovery routing sentence an evaluable document condition — a `.pdf`, `.docx`, `.csv` or `.tsv` file whose reader is absent from the tool table — and state that creating, editing, rendering or exporting Office documents belongs to the host office skill, with a failed document read falling back to that skill instead of retrying the reader. Formats are named, never unpublished tool names; adds 279 characters (64 cl100k_base tokens) to the discovery-enabled prompt and changes no tool schema, so the pinned schema budgets stay valid.
- 发现路由句改为可判定的文档条件：读取器不在工具表中的 `.pdf`、`.docx`、`.csv` 或 `.tsv` 文件；并写明创建、编辑、渲染或导出 Office 文档归宿主 office 技能，读取失败时回退到该技能而不是重试读取器。只写格式、不写未发布的工具名；发现开启时提示词增加 279 字符（64 个 cl100k_base token），工具 schema 未变，已固定的 schema 预算仍然有效。
- Preserve trailing backslashes in install specs delegated through Windows cmd launchers without relaxing injection refusal. / Windows cmd 启动器委派安装参数时保留末尾反斜杠，且不放宽注入拒绝。

- Key the hidden-surface snapshot by view identity instead of projecting every schema, so the replacement guard and the assemble waterfall stop deep-copying the whole catalog on every pass; the optional scope now reaches the same cheap path and a scope-less read describes the global layer.
- 隐藏面快照改用视图条目身份作键，不再为每个定义投影 schema；替换守卫与装配瀑布因此不再每次检查都深拷贝整个工具目录，可选作用域走同一条低价路径，无作用域读取描述全局层。
- Read the discovery guidance's callable set from the view instead of `schemas()`, removing one schema projection per prompt assembly.
- 渐进披露指引的可调用集合改从视图读取，不再每条提示词装配投影一次 `schemas()`。
- Read a scope's surface without throwing when the host publishes no projection: both readers answer empty, so a dispatch path never turns a missing `schemas()` into an exception.
- 宿主不发布投影时，作用域表面读取不再抛错：两个读者都返回空，派发路径不会把缺失的 `schemas()` 变成异常。
- Keep a forged entry out of the surface key: the projection fallback pairs each name with the description it already holds, so both separator characters are escaped before they enter the key, and a description that is not a string cannot throw on a dispatch path.
- 防止表面键被伪造条目：投影兜底把每个名字与它已有的描述并列，因此两个分隔符在进入键之前先转义，非字符串的描述也不会在派发路径上抛错。
- Read a scope's visible names from the entries its view publishes, not only from `keys()`: a view that offers entries without keys now reports its names, so the replacement planner stops treating every selected counterpart as absent there.
- 作用域的可见名字改从视图条目读取，不再只认 `keys()`：只发布条目、不发布键的视图现在也能报出名字，替换计划不再把每个已选对应项当成缺失。
- Refuse an install spec the Windows launcher line cannot carry: the profile installer quotes every argument it hands to `cmd.exe /s /c` and rejects the cmd metacharacters a `.cmd` expands again, so an `&` or `|` in `DSH_OPS_INSTALL_SPEC` can no longer become a second command. A `--dry-run` preview refuses the same input as the real run instead of reporting success.
- 拒绝 Windows 启动器行承载不了的 install spec：配置档安装器给交给 `cmd.exe /s /c` 的每个参数加引号，并拒绝会被 `.cmd` 再次展开的 cmd 元字符，`DSH_OPS_INSTALL_SPEC` 里的 `&` 或 `|` 不再能变成第二条命令。`--dry-run` 预览与真跑拒绝同一批输入，不再报告成功。
- Enforce zero-entry MFT result budgets before appending and report exact-fit results as complete.
- MFT 结果预算在追加前检查，零预算不返回条目，恰好容纳的结果不再误报截断。
- Preserve exact-head fork PR CI evidence with empty Actions associations, including approval-required runs, and report GitHub mergeability with its base identity separately from local merge probes (#495).
- 保留 Actions 关联为空的 fork PR 准确 head CI 证据（含待批准运行），并将 GitHub 可合并性及其基线身份与本地合并预演分开报告（#495）。
- Report PowerShell ConstrainedLanguage before workspace ACL preparation and preserve a named diagnostic without changing security policy (#458). / 工作区 ACL 准备前明确报告 PowerShell ConstrainedLanguage，并保留具名诊断，不改变安全策略（#458）。

- Classify a confined Windows Bash preparation failure by the stage that failed (`bash-staging-failed`, `bash-generation-quarantine-failed`, `bash-lifecycle-lock-busy`, `bash-runtime-missing`, `bash-ipc-mismatch`), keep the actionable reason, and stop answering a recoverable staging interruption with the blanket "Do not retry" paragraph (#512).
- 按失败阶段对 Windows 受限 Bash 准备失败分类（`bash-staging-failed`、`bash-generation-quarantine-failed`、`bash-lifecycle-lock-busy`、`bash-runtime-missing`、`bash-ipc-mismatch`），保留可操作原因，不再用"不要重试"的笼统文案回答本可恢复的 staging 中断（#512）。
- Reclaim interrupted `stage-*` copies in the private Bash runtime cache after one hour, count them in the reported reclaimable bytes, and remove them together with a confirmed `bash-runtime clean-cache` (#512).
- 一小时后回收私有 Bash 运行时缓存中被中断的 `stage-*` 副本，计入可回收字节，并在确认后的 `bash-runtime clean-cache` 中一并清除（#512）。
- Document how to diagnose and recover an interrupted restricted-Bash staging or lifecycle lock.
- 文档补充受限 Bash staging 中断与生命周期锁的诊断与恢复方法。
- Document how to identify the failing dependency in `ERR_PNPM_UNKNOWN` / `UNKNOWN: unknown error, open '<path>'` reports without inferring an unverified filesystem or security-software cause, and state that the
  `git+https`/source channel cannot produce a loadable plugin because `lib/` and the staged
  `runtime/` are not in Git. The manifest gate now fails if `package.json` declares any
  install-time lifecycle hook — `prepare`, `preprepare`, `postprepare`, `install`, `preinstall`
  or `postinstall` — and names the gate's rule truthfully, so "fix the Git channel with `prepare`"
  cannot land silently (#524).
- 说明如何从 `ERR_PNPM_UNKNOWN` / `UNKNOWN: unknown error, open '<path>'` 报告确定失败依赖，而不推断未经验证的文件系统或安全软件根因；同时明确直接 `git+https`/未构建源码通道无法提供完整发行物，因为
  `lib/` 与已 stage 的 `runtime/` 不在 Git 里。清单门禁现在会在 `package.json` 声明任何
  安装期生命周期钩子时失败——`prepare`、`preprepare`、`postprepare`、`install`、
  `preinstall`、`postinstall`——并按实际行为描述该规则，使「用 prepare 修 Git 通道」
  无法静默落地（#524）。
- Preserve completed, failed and pending per-file receipts when multi-file replacement stops after a publication failure; retain uncertain effects and never offer a write replay cursor. Clarify the required literal `expectedRevision: "absent"`, document read/edit/write/replace contracts, and verify same-call PTC read-to-edit CAS and stale reads (#419, #421, #422).
- 多文件替换在发布失败后保留已完成、失败和待处理文件的回执，保留未知副作用且不提供重放写入游标。明确必填字面量 `expectedRevision: "absent"`，补充读取、编辑、写入、替换契约，并用真实 PTC 同轮读改与过期读取回归验证 CAS（#419、#421、#422）。

- Keep one build serving both ends of the supported range. The whole suite now passes on the locked `0.2.0-rc.2` graph and on the `0.2.1-rc.5` graph over the same source, and the compatibility assertion names rc.5 alongside the earlier ones. The precheck case that needed the removed `both` mode now pins the seam instead: a registry mode the precheck cannot answer from the scope chain still owes a probe.
- 同一份构建同时服务受支持范围的两端：整套测试在锁定的 `0.2.0-rc.2` 依赖图与 `0.2.1-rc.5` 依赖图上分别全绿，兼容性断言也把 rc.5 与更早版本并列。原先需要已删除的 `both` 模式的预检用例改为锁住接缝：作用域链解析不出的注册表模式仍要付一次探针。
- Track the official 0.2.1-rc.5 line: `@deepseek-ai/dsh-*` moves to `0.2.1-rc.5` and Cordis to `4.0.5`. `ToolPresentationMode` no longer carries `both`, so every presentation list, loader description and doc sentence names only `native` and `ptc`; `ConfigFormSnapshot` no longer carries `mode`, so a Client form is editable when it is ready and writable; and `run_code` now asks the host for the directory it executes in, which the test hosts provide only where a suite really runs code. Test fixtures follow rc.5 as well: `invoke` names its `PeerScope`, a user message carries its `source`, and the gateway client is resolved through its condition exports.
- 跟进官方 0.2.1-rc.5 线：`@deepseek-ai/dsh-*` 升到 `0.2.1-rc.5`，Cordis 升到 `4.0.5`。`ToolPresentationMode` 不再有 `both`，因此所有展示模式清单、加载器描述与文档句子只写 `native` 与 `ptc`；`ConfigFormSnapshot` 不再有 `mode`，Client 表单改为「就绪且可写即可编辑」；`run_code` 现在会向宿主索取执行目录，测试宿主只在真正运行代码的套件里提供。测试夹具同样跟进 rc.5：`invoke` 必须指明 `PeerScope`，用户消息必须携带 `source`，gateway 客户端按其条件导出解析。
- Retire the last `both` traces rc.5 invalidated: the presentation-mismatch diagnostic no longer offers a mode that does not exist, the docs name only `native` and `ptc`, test scopes request a real presentation instead of the removed one, and the discovery-incremental case that needed a mixed scope retires with it. A ready Host document that refuses writes is now asserted to stay uneditable.
- 清理 rc.5 使 `both` 失效后残留的痕迹：展示不匹配诊断不再建议一个已不存在的模式，文档只写 `native` 与 `ptc`，测试作用域改为申请真实存在的展示模式，需要混合模式的 discovery-incremental 用例随该模式一起退役；并补上「就绪但拒绝写入的宿主文档不可编辑」的断言。

- Bound an unattributed `tools/change` to one representative probe: the registry notification may name the affected scope, and when the host names none only one session is re-probed synchronously while the rest stay stale until their next `agent/pre-step` or tool execution, both of which check freshly regardless of cached state. `system-prompt/change` takes the same lazy path, a scope the host names but no session knows falls back to the conservative path, and the representative probe no longer cascades into its own scope family. This removes the one-full-assembly-per-live-session cost that made session creation scale with the live count (198 live sessions: 23,143ms and 1,393 assemblies before, 7,097ms and 400 after with only the discovery path bounded; zero live sessions are unchanged at 103-129ms).
- 未点名作用域的 `tools/change` 收敛为只同步重探一个代表会话：宿主点名时只失效该作用域及其后代；未点名时其余条目保持过期，在各自下一个 `agent/pre-step` 或工具执行时重新观测——这两处无论缓存状态如何都会做新鲜检查。`system-prompt/change` 走同一条惰性路径；宿主点名但无任何会话认识的作用域改走保守路径；代表会话的探测不再连带重探它自己的作用域族。这去掉了「每个存活会话一次完整装配」的成本（198 存活会话：修复前 23,143ms / 1,393 次装配，仅收敛 discovery 路径后 7,097ms / 400 次；零存活会话时两者一致，103-129ms）。
- Reduce the first Native-to-PTC switch from seven prompt assemblies to four in the 150-tool host fixture. Keep full host presentation probes and their Native withdrawal, but do not rebuild a private probe after withdrawal; rebuild a public assembly only when its PTC publication generation is stale, so next-step SDK declarations still arrive exactly at request two (#490).
- 在 150 工具宿主夹具中，首次 Native→PTC 切换的提示词装配从 7 次降到 4 次。保留完整宿主展示探针及其 Native 撤回，但私有探针撤回后不再重建；公共装配仅在 PTC 发布代次过期时重建，下一请求的 SDK 声明仍恰好在第二次请求出现（#490）。
- Stop spending a presentation probe per session on an unattributed `tools/change`. A registration the host reports without naming a scope cannot move a presentation mode — only `presentAs` does — so the publish still runs, but the verdict is deferred and the next real probe confirms it at pre-step. A `system-prompt/change` since the last re-derivation is the evidence that a mode may have flipped, and only then does the next change owe that probe.
- 未点名作用域的 `tools/change` 不再逐会话花一次展示探针。宿主报告但没有点名作用域的注册不可能移动展示模式——只有 `presentAs` 会——所以发布照常进行，但判定被延后，由下一次真实探针在 pre-step 确认。自上次重推导以来出现过 `system-prompt/change` 才是「模式可能已翻转」的证据，只有那时下一次变化才欠这次探针。
- Answer a probe whose scope resolves to a non-`ptc` registry mode from the scope chain instead of assembling: `modeFor` is the same source the collapsed section reads, so an assembly for such a scope can only return the verdict already held. A mixed-native deployment still probes, because only `ptc` renders the collapsed section.
- 作用域链解析出的注册表模式不是 `ptc` 时，直接由链上答案回答而不装配：`modeFor` 正是折叠段落读取的同一来源，对它做装配只能得到已经持有的判定。混合 Native 部署仍照常探测，因为只有 `ptc` 会渲染折叠段落。
- Scan a scope's Native providers against one registry view: the scan asked the registry once per provider whether that scope resolves the provider's own definition, and `tools.get(name, scope)` rebuilds the entire scope view on every call, so a publish that touches every live scope rebuilt the view once per provider per scope — 82,365 rebuilds for one unattributed `tools/change` over 198 live sessions. Reading the view once and looking the names up in the map it returns removes that whole factor: one unattributed change over 198 sessions drops from 3,970 assemblies' worth of rebuilds and 8,580ms to 1 assembly and 218ms, and `create-ptc` from 1,194 to 6.5 assemblies. A host that serves no view still resolves through `get()`, as `surfaceOf` already does.
- 作用域的 Native provider 扫描改为只读一次注册表视图：原先对每个 provider 都要问一次该作用域是否解析到它自己那份定义，而 `tools.get(name, scope)` 每次调用都会重建整个作用域视图，于是「一次触及所有存活作用域的发布」的重建次数是「provider 数 × 作用域数」——198 个存活会话上的单次未点名 `tools/change` 就重建了 82,365 次。改为读一次视图、在它返回的 Map 里逐个查名，整个因子消失：198 会话上单次未点名变化从相当于 3,970 次装配的重建量、8,580ms 降到 1 次装配、218ms，`create-ptc` 从 1,194 次装配降到 6.5 次。宿主不提供视图时仍走 `get()` 解析，与 `surfaceOf` 的既有做法一致。
- Reject an unadapted Electron self-runner before it can report empty Bash success; preserve legitimate empty output and explicitly prepared host runners (#484).
- 在未适配的 Electron 自身 runner 启动前拒绝执行，避免 Bash 空输出假成功；保留合法空输出与宿主显式准备的 runner（#484）。
- Name Windows `STATUS_DLL_INIT_FAILED` exit values without claiming that commands had no effects or that the host startup failure was repaired (#417).
- 为 Windows `STATUS_DLL_INIT_FAILED` 退出值提供明确诊断，不将命令效果误报为无，也不宣称宿主启动失败已修复（#417）。
- Stop optional Windows result caching from invoking workspace ACL preparation or confinement in full-access sessions on legacy hosts. Cache-only hosts retain spill, paging and cleanup; legacy hosts return explicit bounded output when storage is unavailable (#411).
- 修复旧版 Windows 宿主的完全访问会话仅为可选结果缓存而准备工作区 ACL 或请求沙箱的问题。支持专用缓存准备的宿主仍可溢出、分页和清理；旧宿主缓存不可用时返回明确有界的结果（#411）。

- Transfer the owned Bash registration when an agent changes preset, before the new consumer publishes. PTC-to-Standard/Minimal switches no longer lose `ops_bash` to a same-layer registration collision; the retired consumer cannot remove its successor or execute a retained callback. Foreign same-name providers remain untouched.
- 切换预设时，在新消费者发布前交接所属 Bash 注册。PTC 切到 Standard/Minimal 不再因同层同名冲突丢失 `ops_bash`；已退役消费者不能移除接任者或继续执行保留的回调，也不会撤销其它插件的同名工具。
- Let Windows compute and verify ordinary parent DACL inheritance for create-only files after private staging is complete, preserving inherited denies and creator-owner rules so restricted workspace processes can edit, rename and remove newly written files. Existing overwrite/copy and private-cache ACL contracts remain separate (#420).
- 仅新建文件完成私有暂存后，由 Windows 计算并验证普通父目录 DACL 继承，保留继承拒绝与创建者规则，使受限工作区进程可编辑、重命名和删除新文件；覆盖、复制与私有缓存的 ACL 契约保持独立（#420）。
- Overlap at most two bounded native reads inside `ops_read_files`, retaining request order, duplicate ranges, full revisions, per-file errors, credential/no-follow checks and ordered aggregate capture. Single-file reads avoid thread setup; the worker deadline remains authoritative (#477).
- `ops_read_files` 内部最多重叠两个有界原生读取，保留输入顺序、重复范围、完整 revision、逐文件错误、凭证/no-follow 检查和有序总预算捕获；单文件不启动线程，仍以 worker 截止为准（#477）。
- Record the evidence and go/no-go decisions for revision/anchor editing, symbol maps, and review tooling; retain current production contracts while defining the conditions for reconsideration (#424, #459, #534).
- 记录 revision/anchor 编辑、符号地图与审阅工具的证据和推进决策；保留现有生产契约并明确重新评估条件（#424、#459、#534）。
- Prepare search glob segments once per request and add opt-in, content-free worker stage timing with a same-corpus comparison runner; retain security checks, scan budgets and completeness semantics (#474).
- 搜索 glob 路径段改为每请求准备一次，增加不含正文的可选 worker 阶段计时及同语料对比 runner；保留安全检查、扫描预算与完整性语义（#474）。
- Accept npm 12 package-keyed pack reports alongside earlier arrays through one strict release/source-closure parser, preserving post-repair tar hashes and provenance (#560).
- 发布打包与源码闭包检查共用严格解析器，同时支持 npm 12 按包名组织的打包报告与此前数组格式，保留 tar 修复后的摘要和 provenance 校验（#560）。
- Add an opt-in WSL readonly file route for same-distribution UNC workspaces, preserving Windows credential/path restrictions, backend-bound search cursors and Windows-owned result storage; see [WSL file reads](wsl-readonly.md) (#498).
- 为同发行版 UNC 工作目录增加可选 WSL 只读文件路由，保留 Windows 凭据和路径限制、后端绑定搜索游标及 Windows 结果存储所有权；见 [WSL 只读文件操作](WSL只读文件操作.md)（#498）。
- Verify WSL fallback against the original Windows bounded result when a legacy host has no cache-only capability; keep reference paging mandatory when that capability exists (#411, #498).
- 旧宿主缺少仅缓存准备能力时，将 WSL 回退结果与原 Windows 有界结果对比；宿主提供该能力时，仍必须验证引用分页（#411、#498）。

- Complete the manifest namespace inventory with PTC batch/SDK-loading and Native discovery controls; validate exact capability coverage without changing scoped publication or model schemas (#484).
- 补齐清单命名空间中的 PTC batch/SDK 加载与 Native 发现控制入口，并校验能力目录完整性；不改变作用域发布或模型 schema（#484）。
- Keep Native file routing separate from the independent Bash prompt section, so resident Native + Shell consumers do not repeat Bash guidance or advertise host PowerShell routing. Keep deployment guidance single-owned across Bash, Native and discovery sections, including withdrawal and reload.
- 将 Native 文件路由提示与独立 Bash 提示段分开，避免 Native + Shell 常驻消费者重复 Bash 指导或把 Bash 宣传为宿主 PowerShell 路由。部署指导在 Bash、Native 与发现提示段之间仅保留一份，并覆盖撤回与重载。
- Update preset hints and rendered settings UI to describe default Bash/PowerShell coexistence; hiding host PowerShell remains an explicit choice.
- 更新预设提示和渲染后的设置界面，说明 Bash 与 PowerShell 默认共存；隐藏宿主 PowerShell 仍需显式选择。
- Document the limits of Windows payload checks and read-only evidence for Low-integrity images, mixed MSYS startup, antivirus correlation, heredoc and approval reports; do not present missing reproductions as fixes (#446, #439, #425, #426).
- 补充 Windows 载荷检查边界，以及 Low 程序标签、混合 MSYS 启动、杀软相关性、heredoc 和审批反馈的只读取证；缺少复现不能标为已修复（#446、#439、#425、#426）。
- Clarify step-tail snapshot handoff: disposal withdraws pending contributions only before the batch returns from `agent/pre-step`; an already handed-off batch may still be admitted and logged, while replacements wait for a later nonempty batch.
- 明确步骤尾部快照交接：释放只会在 batch 从 `agent/pre-step` 返回前撤回等待中的贡献；已经交接的 batch 仍可能被接纳并写入日志，替代注册等待后续非空 batch。
- Add scoped job-wait guidance after a successful standalone long sleep, with zero added prompt bytes before the trigger, Native/PTC coverage and live consumer/prompt-policy withdrawal (#507).
- 成功完成独立长延时后，按作用域提示使用宿主 job 等待；触发前不增加提示词字节，覆盖 Native/PTC 并跟随消费者/提示策略撤回（#507）。
- Honor configured PTC `allowedTools` when resident APIs are disabled; only `result` remains an implicit selection exception, with the directory and loader sharing the same pool.
- 关闭常驻 API 时遵守 PTC 的 `allowedTools` 配置，仅保留 `result` 隐式选择例外，目录与加载器共用同一允许池。
- Build Windows Bash IPC proxies from non-ASCII checkout/tool/temp paths using ASCII batch instructions and Unicode environment values; reproducible linker metadata keeps identical sources byte-identical across checkout paths (#553).
- Windows Bash IPC 构建以 ASCII 批处理与 Unicode 环境变量支持非 ASCII 检出/工具/临时路径，并使用可复现链接元数据，使相同源码跨检出路径生成相同字节（#553）。
- Detect the `dsh-win-pwsh7` companion from the profile that installed this package, so the row's link also resolves in the host process, which gets no `DSH_PROFILE_DIR`; a save no longer freezes a detected link into an explicit value, while a flipped link is always written.
- 从安装本包的 profile 探测 `dsh-win-pwsh7` 联动，宿主进程没有 `DSH_PROFILE_DIR` 也能判定；保存其它开关不再把「跟随检测」写成显式值，而手动拨动联动开关一定落盘。
- Name the row setting instead of the removed Compatibility mode when an official tool has an OPS replacement.
- 官方工具被 OPS 替代时，拒绝信息改指行设置，不再提已删除的兼容模式。
- Stop the discovery refresh/reconcile feedback loop (#526). A tool or prompt
  registry change made while this plugin's own presentation probe is assembling
  is now attributed to that probe instead of being applied inline, and each
  external activation may spend at most one trailing reconciliation; a component
  that keeps mutating the registry during assembly gets a single warning and its
  change is dropped. One external `tools/change` now costs one reconcile (two
  with a one-off in-assembly change) instead of an unbounded boot-time storm.
- 修复 discovery 的 refresh/reconcile 自激回路（#526）。本插件自身展示探针装配期间发生的
  工具或 prompt 注册表变更，现在归属到该探针而不再内联应用；每次外部触发最多追加一次尾随
  收敛；在装配期间持续修改注册表的组件只告警一次，其变更被丢弃。一次外部 `tools/change`
  现在只产生一次收敛（装配内有一次性变更时为两次），不再是无界的启动期风暴。
- Bound a presentation withdrawal to one rebuild per request: `claimPresentationRebuild` in `src/publication/presentation.ts` lets the first hook that retires tools re-assemble, and every later hook in the same request keeps the assembly it already holds. Two hooks that each withdrew in one request used to re-assemble in turns, which is the spin behind an idle Host burning a core.
- 将展示撤回限制为每个请求最多重建一次：`src/publication/presentation.ts` 的 `claimPresentationRebuild` 只允许第一个撤回工具的发钩重建，同一请求中后续钩子保留已有装配。此前两个钩子在同一请求里交替重建，正是空闲宿主吃满单核的自旋。
- Stop the session shell hook from waiting on reconciles scheduled after its own assembly started, and let it answer an inspection instead of waiting for a publication an inspection cannot change.
- 会话 shell 钩子不再等待自身装配开始之后才排队的 reconcile；探测（inspection）不再等待它无法改变的发布。

- Add an opt-in download guard with operator-owned Bash/PowerShell alternatives, conservative literal-command detection and actual Native/PTC dispatch coverage. Unconfigured, ambiguous and streaming calls stay unchanged; replacements are never executed automatically (#506).
- 新增可选下载约束，由用户配置 Bash/PowerShell 替代下载命令，保守识别字面命令并覆盖真实 Native/PTC 派发。未配置、含歧义或流式输出的调用保持原状，绝不自动执行替代命令（#506）。
- Inspect Windows Bash image and ancestor integrity labels in `ladder`, warn about Low labels, and keep unreadable labels and runtime health distinct from static payload compatibility (#446).
- `ladder` 只读检查 Windows Bash 映像与祖先路径的完整性标签，告警 Low 标签，并区分不可读标签、运行时健康和静态载荷兼容性（#446）。
- Record every host subprocess spill path the plugin settles in `$DSH_HOME/ops-spill-ledger.jsonl` and reclaim only those ledger-owned files: a TTL window (default 30 days), an oldest-first total byte budget (default 256 MiB), at most 64 files per bounded pass, plus `bash-runtime spill-report [--json] [--sweep --yes]` and a one-line `bash-runtime status` summary. The provider's `dsh-subprocess-*` directories are never removed, unrecorded files and other providers' paths are never touched, and a failed unlink keeps its entry with `lastError` for the next pass (#720).
- 在结算点把宿主 subprocess 的每个 spill 路径登记到 `$DSH_HOME/ops-spill-ledger.jsonl`，并且只回收账本内的文件：TTL 窗口（默认 30 天）、最旧优先的总字节预算（默认 256 MiB）、单次有界 pass 最多 64 个文件，并提供 `bash-runtime spill-report [--json] [--sweep --yes]` 与 `bash-runtime status` 的一行摘要。永不删除宿主的 `dsh-subprocess-*` 目录，不触碰未登记文件与其它 provider 的路径，删除失败时保留条目与 `lastError` 供下一轮重试（#720）。

- Let `/Prev` and `/XRefStm` be ordinary PDF dictionary keys: they mark an unsupported
  incremental update only as trailer keys, so an outline item's `/Prev` no longer makes the
  whole document unreadable (#427).
- 允许 `/Prev` 与 `/XRefStm` 作为普通 PDF 字典键：仅当它们出现在 trailer 中才表示不支持的增量更新，大纲项里的 `/Prev` 不再使整份文档被判不可读（#427）。

- Add current-scope `ops_status` diagnostics and public `diagnose(ctx, agent)` inspection; report integration, host/runtime, presentation and external provider readiness without executing or activating capabilities (#440).
- 新增当前作用域 `ops_status` 与公开 `diagnose(ctx, agent)`，区分接入、宿主/运行时、展示及外部提供者状态，不执行或激活能力（#440）。
- Expose opt-in Native capability providers with original names/contracts, explicit preset allow/startup/disable controls, per-instance selection invalidation and provider-owned authorization; reuse scoped discovery publication without requiring the OPS worker for external-only sessions (#440).
- 开放 Native 第三方能力注册，保留原名与契约，预设显式允许/启动/禁用，按实例撤销选择并由提供者负责授权；复用作用域发现发布，纯外部会话不依赖 OPS worker（#440）。
- Add explicit `dsh-ops/integration` preset opt-in with independent files, Bash, Native/PTC, discovery, replacement and guidance choices; unknown presets no longer receive the bundled discovery row implicitly. Existing headless/built-in and explicit legacy components retain their compatibility paths (#440).
- 新增 `dsh-ops/integration` 显式预设接入，独立控制文件、Bash、Native/PTC、发现、替换和提示词；未知预设不再隐式获得 bundle 的发现行。内置/无预设 headless 与显式 legacy 组件保留兼容路径（#440）。
- Separate scoped Native publication and replacement lifecycle from built-in preset policy; move Native rendering/read evidence to `file/native` and typed PTC projection to `ptc/projection`, without changing tool contracts or component exports (#440).
- 将作用域内 Native 发布与替换生命周期从内置预设策略分离；Native 渲染/读取证据归入 `file/native`，类型化 PTC 投影归入 `ptc/projection`，工具契约和组件导出保持不变（#440）。
- 收敛所有 DSH 产品类型、懒加载 scope 与 profile carrier 入口到项目自有 `adapter/dsh` 边界；保持现有 Cordis 工具注册、提示词、权限、subprocess、PTC、结果与 UI 行为不变，并将宿主兼容声明扩展至 `>=0.2.0-rc.2 <0.2.2-0`，覆盖已验证的 DSH 0.2.1-rc.4。
- Converge DSH product types, lazy scope loading and profile-carrier entrypoints behind the project-owned `adapter/dsh` boundary without changing existing Cordis tool, prompt, policy, subprocess, PTC, result or UI behavior; widen the bounded host range to `>=0.2.0-rc.2 <0.2.2-0`, including validated DSH 0.2.1-rc.4.
- Make benchmark model/reasoning selections actual shared routing conditions, archive composed configuration, and record the condition in sealed evidence. Repeated selections produce separate condition groups and reports; cross-condition pairing is refused, while historical runs remain readable as unknown (#294).
- 将 benchmark 的模型与思考档位选择用于两臂实际路由，归档合成配置并在封存证据中记录条件。重复选项生成独立条件组和分组报告，拒绝跨条件配对；历史运行仍可按未知条件读取（#294）。
- Make benchmark setup skip Windows-only checks explicitly on POSIX, preserve platform/component configuration in summaries and sealed arms, reject cross-platform comparisons by default, and expand the optional tools smoke to Linux, Windows and macOS (#295).
- 基准准备在 POSIX 上明确跳过 Windows 专用检查，普通摘要和封存数据保留平台及组件配置，默认拒绝跨平台混配，可选 tools 自检覆盖 Linux、Windows、macOS（#295）。
- Document the owned Bash restriction boundary and publication switch (#380),
  provider tool-change error ownership (#367), and scoped discovery troubleshooting (#346).
- 说明 Bash 自有工具的掩码边界与发布开关、提供商工具变更错误的职责边界及 discovery 作用域排查方法。
- Add macOS Intel (`darwin-x64`) as a first-class native target on macOS 13+: accept it in the resolver and profile commands, declare it in every component row, ship its Mach-O worker with a receipt, and add a non-blocking `macos-15-intel` CI leg plus the fourth release artifact. The Intel leg measured 318 s, so it follows the >300 s non-blocking rule. macOS 12 is not part of this support: its kernel lacks `CLONE_ACL`, so the write path fails closed; that fallback is a separate follow-up. See [macOS](macos.md).
- 将 macOS Intel（`darwin-x64`）作为 macOS 13+ 的一等原生目标：解析器与 profile 命令接受它，所有组件行声明它，发布其 Mach-O worker 与收据，并新增非阻塞的 `macos-15-intel` CI leg 与第四个发布 artifact。Intel leg 实测 318 秒，因此按 >300 秒规则作为非阻塞信号。macOS 12 不在本次支持范围内：其内核缺少 `CLONE_ACL`，写路径会 fail closed；该回退是独立后续项。说明见 [macOS](macos.zh.md)。
- Declare DSH 0.2.0-rc.2 and 0.2.1-rc.2 consistently in engines/peers, export every
  component icon, and validate bundle composition with the host patch API (#200).
  中英文兼容范围、组件图标导出与升级检查同步更新；宿主 patch 校验拒绝丢失目标的 override。
- Derive discovery names, file mutation/rendering classes, retrieval continuations, read observations, PTC residency and browser replacement choices from shared catalogue facts. Check all component declarations and explicit bundle defaults against runtime definitions, cover every worker tool in the Rust dispatch boundary, and expose missing shell/discovery settings fields with explicit compatibility exclusions (#315).
- 从共享目录定义派生发现工具名、文件变更渲染分类、读取续页、读取观察、PTC 常驻状态及浏览器替换选项。将各组件声明和 bundle 显式默认值与运行时逐项校验，覆盖全部工具的 Rust 分派边界，并补齐 shell/discovery 设置字段、明确兼容字段的排除项（#315）。
- Add opt-in `exactTotal: false` to grep for bounded prefix queries. Stop after the requested matching rows, report lower bounds without stable continuation, and preserve exact totals by default and for summaries. Keep invalid encoding as an explicit coverage gap instead of inventing a complete total (#384).
- grep 新增可选 `exactTotal: false`，按所需匹配行数提前停止，返回下界且不提供稳定续页；默认查询和 summary 保留完整扫描。无效编码仍明确标为覆盖缺口，不伪造完整总数（#384）。
- Summarize large intact JSON spills for successful Native foreground Bash calls, with bounded samples and a full-output path. Preserve canonical/PTC values, stderr, exit status, host spill ownership and fallback rendering; add no command rewriting or runtime dependency (#297).
- 成功的 Native 前台 Bash 调用可将大型完整 JSON 溢出输出显示为有限样本和完整输出路径；规范/PTC 数据、stderr、退出状态、宿主溢出存储及降级展示保持不变，不重写命令、不增加运行依赖（#297）。
- Present `ops_bash` through the host's terminal-card contract with multiline commands, cwd, captured output and durable exit/signal facts. Background jobs retain their collection guidance; older UIs retain generic rendering (#32).
- `ops_bash` 通过宿主 terminal card 契约展示多行命令、工作目录、已捕获输出和持久化退出码/信号；后台任务保留收集指引，旧 UI 保留通用展示（#32）。
- Isolate PTC and discovery presentation probes by inheritance family so an unanswered host hook cannot block unrelated roots. Cancel obsolete probe waits on supersession, disposal and unload; reject late publication while preserving atomic family overlays and live authority checks (#359).
- PTC 与 discovery 的呈现探测按继承族隔离，宿主 hook 未返回时不阻塞无关根会话；探测被取代、销毁或卸载时取消旧等待并拒绝迟到发布，同时保留继承族原子叠加层与实时权限检查（#359）。
- Defer and coalesce Bash lifecycle publication until session event delivery completes, preserve live authority checks for retained callbacks, and cancel queued publication on unload (#386). Accept text-only prompt presentation hooks without weakening complete PTC assembly checks (#387). Add a delayed-discovery first-prompt regression for the readiness fix already integrated in #366 (#375).
- Bash 生命周期发布延后到会话事件分发结束后并合并通知，保留旧回调的实时权限校验，卸载时取消待发布任务（#386）；兼容纯文本提示词呈现 hook，同时保留完整 PTC 装配检查（#387）。为 #366 已合入的就绪修复增加延迟 discovery 首轮回归（#375）。
- Reuse discovery presentation decisions with live context/session/policy inputs and explicit prompt, configuration and service invalidation; keep pre-step and execution checks fresh. Avoid empty Native provider notifications (#345, #333).
- discovery 按实时 context/session/policy 输入复用呈现判定，并在 prompt、配置和服务变化时失效；pre-step 与执行检查保持新鲜。不为空 Native provider 发送通知（#345、#333）。
- Publish PTC projections by affected inheritance family, merge superseded requests and track hidden Native provider changes. Attribute OPS-owned tool changes locally so independent sessions keep their definitions and cached probes; unknown external changes remain conservative (#333).
- PTC 投影按受影响继承族发布，合并被取代的请求并跟踪隐藏 Native provider 变化。OPS 工具变化在本地记录作用域，使独立会话保留定义与缓存探测；未知外部变化仍保守处理（#333）。
- Retain unchanged Bash layers and inherited restrictions; explicitly refresh definitions when shared jobs or executor services change. Add real-host bounded-probe/event and definition-identity regressions (#333).
- 保留未变化的 Bash 层与继承限制，仅在共享 jobs 或执行器服务变化时显式刷新定义；增加真实宿主探测/事件有界和定义身份回归（#333）。

- Read the tool names the tooling sections render through the scope view instead of the schema projection. `visibleTools` (the `tooling:shell`/`tooling:file` prompt section and the host-shell denial gate) asked `tools.schemas()` and kept only the names, so every prompt assembly paid one deep copy of every visible definition: 34.2 ms for 258 tools at the issue's own surface shape on the published 0.2.1-rc.2 runtime, against 0.043 ms through `tools.view()` — about 800x for the same name list in the same order, verified against `schemas()` for a scoped key and for the global layer. Cost tracks nested schema nodes, not payload bytes: the same host spends 16.5 ms on 811 KB of flat string fields but 34.2 ms on 705 KB carrying eight nested groups per tool, so the fixture is pinned to the issue's measurement (705,008 bytes of `parameters` against the recorded 691,714). The discovery pre-step probe is deliberately left alone: its per-step assembly is the path by which a presentation that flips without the names moving corrects itself, so memoizing it there trades a measured cost for a correctness regression (#369).
- 工具区段取工具名改用 scope 视图，不再走 schema 投影。`visibleTools`（`tooling:shell`/`tooling:file` 提示词区段与宿主 shell 拒绝门）之前问 `tools.schemas()` 后只保留名字，于是每次提示词装配都要把所有可见定义深拷贝一遍：已发布的 0.2.1-rc.2 运行时上，按 issue 自身的表面形状造 258 工具要 34.2 ms，而走 `tools.view()` 只要 0.043 ms——同一份名字、同一顺序下约 800 倍，并在 scoped key 与全局层两种形态下逐一对照 `schemas()` 验证一致。代价取决于 schema 的嵌套节点数而非 payload 字节：同一宿主上 811 KB 的扁平字符串字段只要 16.5 ms，而 705 KB、每工具八组嵌套对象要 34.2 ms，因此 fixture 按 issue 的度量固定（`parameters` 合计 705,008 字节，issue 记录值 691,714）。discovery pre-step 探针刻意不动：它每步的那次装配正是「呈现已翻转但工具名未变」这类 scope 自我纠正的路径，在那里加备忘等于用实测成本换正确性回归（#369）。
- Read the per-publish surface from the scope's derived view instead of its wire schemas, and carry the definition identity in the key. `surfaceOf` asked `tools.schemas()` for the names it memoizes, and that projector rebuilds one deep copy of every visible parameter schema per call: on the published 0.2.1-rc.2 tool runtime a single 258-tool read costs 24.58 ms against 0.094 ms for one view read naming the same surface, so the memo key cost more than the prompt assembly it was meant to skip — measured end to end with 1/2/4/8 agents the probe ran 6.5/14.3/32.8/58.2 ms before and 25.9/47.4/94.6/198.4 ms after, i.e. 2.9–4.0x the work it saves. Names now come from `tools.view(scope).visible`, which resolves the same visible map without projecting it; `schemas()` is kept as a fallback for a runtime that does not expose a view. The key pairs each name with a `WeakMap` identity for the definition the view holds, because a names-only key returns a stale hit when a scoped registration shadows a global of the same name — the shadow is what a publish captures, so missing it publishes nothing on the change that owed a republish. Identity costs one lookup against an object already in hand rather than the `tools.get()` pairing that would rebuild the whole view per name and turn the key into O(names²) (#368, #369).
- 每次发布的工具快照改为读取 scope 的派生视图，不再读取其 wire schema，并让键携带定义身份。`surfaceOf` 之前用 `tools.schemas()` 取名当备忘键，而该投影每次调用都会把所有可见工具的参数 schema 深拷贝一遍：在已发布的 0.2.1-rc.2 工具运行时上，一次 258 工具读取要 24.58 ms，而读取同一份表面的单次视图只要 0.094 ms，于是这个备忘键比它想省掉的那次提示词装配更贵——端到端实测 1/2/4/8 个 agent 时，探针改动前为 6.5/14.3/32.8/58.2 ms，改动后为 25.9/47.4/94.6/198.4 ms，即多做了 2.9–4.0 倍的功。现在工具名取自 `tools.view(scope).visible`，它在不投影的前提下解出同一份可见映射；保留 `schemas()` 作为运行时未暴露视图时的回退。键为每个名字配上该视图所持定义的 `WeakMap` 身份，因为只含名字的键在 scoped 注册遮蔽同名全局定义时会返回陈旧命中——被遮蔽的那份定义才是发布实际捕获的对象，漏掉它就会在该重新发布的变化上什么都不发。身份只需对已持有的对象查一次表，而非改用 `tools.get()` 逐名配对（后者会为每个名字重建整份视图，把键的代价变成 O(名字数²)）（#368、#369）。
- Keep the per-agent re-probe from retiring live registrations or stranding an unpublished surface. `reconcile` advanced its epoch on every call, so the passes the new `targets` argument turns into no-ops still invalidated every published `execute` guard and every Native shadow, which then answered `POLICY_DENIED` for a scope that was still authoritative; and a probe recorded its surface on the entry before the republish that consumes it ran, so a pass a later reconcile superseded left the next pass reading that surface as already published and returning early forever, which is how a PTC verdict could never take effect. A separate `published` counter now moves only when a pass actually republishes, the guards compare it, and probed surfaces stay pending until that republish commits them. `discovery` compares `published` for the same reason its probe cannot: assembling the prompt reconciles other scopes. A departure's empty target set is also a probe-free pass now, instead of being normalized to "no restriction" and re-probing every survivor, and the per-publish snapshot reads tool names through one shared `surfaceOf` rather than a copy per plugin (#368).
- 让逐 agent 重探针不再作废仍有效的注册，也不再把未发布的结果留在 entry 上。`reconcile` 每次调用都推进 epoch，于是新增 `targets` 参数变成空转的那些 pass 仍会作废所有已发布的 `execute` 守卫与 Native 影子工具，它们随后对仍然有效的 scope 返回 `POLICY_DENIED`；探针还会在消费它的那次重发布执行之前就把 surface 记到 entry 上，被后一次 reconcile 取代的 pass 由此让下一个 pass 把该 surface 当作已发布而永远提前返回，PTC 判定因此始终无法生效。现在单独的 `published` 计数器只在某个 pass 真正重发布时推进，守卫改为比较它，探针结果保持待提交直到那次重发布写入。`discovery` 同样比较 `published`：它的探针要装配提示词，而装配会 reconcile 其它 scope。离开 agent 时的空目标集合现在是真正的免探测 pass，不再被归一化成“无限制”而对全部幸存者重探；每次发布的工具快照改由共享的 `surfaceOf` 读工具名，不再每个插件各存一份（#368）。
- Stop re-probing every tracked agent on each PTC publish. `ptc` and `discovery` both assembled the entire prompt once per agent per reconcile, so a new session paid for every session still tracked: on Windows x64 with 38 bundles the same `session/create` took 264 / 308 / 396 / 475 / 590 / 681 / 748 / 947 ms over eight rounds. Each agent now memoizes its presentation verdict against the tool names it publishes and re-probes only when that set changes, `reconcile` accepts the agents a change actually touches, and the per-publish tool snapshot reads names instead of rebuilding a scope view per tool. The same eight rounds now measure 195 / 226 / 270 / 260 / 295 / 329 / 358 / 373 ms (#333, #359).
- 不再在每次 PTC 发布时重新探测全部已跟踪 agent。`ptc` 与 `discovery` 都在每次 reconcile 里对每个 agent 完整装配一次提示词，因此新建一个会话要付出所有仍在跟踪的会话的代价：Windows x64、38 个 bundle 下，同一个 `session/create` 八轮为 264 / 308 / 396 / 475 / 590 / 681 / 748 / 947 ms。现在每个 agent 按自己发布的工具名缓存呈现判定、只有该集合变化时才重新探测，`reconcile` 接受「本次真正受影响的 agent」，每次发布的工具快照只读工具名而不再为每个工具重建一次 scope 视图。同样八轮实测为 195 / 226 / 270 / 260 / 295 / 329 / 358 / 373 ms（#333、#359）。
- Run CI on every PR target branch, including stacked feature branches; provide a checked ruleset payload and explicit administrator acceptance steps for required checks (#303). Repository enforcement still requires admin application.
- CI 覆盖所有 PR 目标分支（包括堆叠功能分支），提供校验过的规则 JSON 与管理员验收步骤（#303）；仓库强制保护仍需管理员实际应用。

- Stop `dsh-ops-hide-official` from blocking a `run_code` (PTC) scope when `replaceTools` is set. That scope presents one program entry, and the selected counterparts are SDK functions rather than owned native providers, so readiness could never be proven and every PTC session failed prompt assembly with `READINESS_BLOCKED` as soon as one tool was selected. Readiness is now judged on the assembled surface: a scope that really kept a selected official tool still fails closed, while a collapsed scope's transport is not gated and the selected official names stay refused there.
- 修复 `dsh-ops-hide-official` 在设置 `replaceTools` 后阻塞 `run_code`（PTC）作用域的问题。该作用域只呈现一个程序入口，所选替代工具是 SDK 函数而非已拥有的 native provider，就绪状态永远无法成立，只要选择了一项工具，每个 PTC 会话的提示词组装都会以 `READINESS_BLOCKED` 失败。现在改以装配出的表面判定：真正保留了所选官方工具的作用域仍然失败闭合；折叠作用域的 transport 不再被门禁阻塞，所选官方工具在该作用域内仍被拒绝。
- Name the bytes each published checksum covers (#300): `SHA256SUMS` is authoritative for the released tarballs, and every tarball records its native worker's digest in `runtime/<target>/provenance.json`; the Release body defines neither. The 0.3.1 notes headed that table `Target | SHA-256` and listed the worker digest, while 0.3.2 kept the heading and listed the ZIP digest, so anyone comparing archive against worker saw a false mismatch. The troubleshooting guides now carry the in-package check (`node package/bin/native-runtime.mjs check --root package --platform <target>`), which needs no platform-specific hashing tool, and `docs/PROVENANCE.md` records the historical mismatch. Published Release bodies are left as they were.
- 说明已发布的摘要到底覆盖哪些字节（#300）：`SHA256SUMS` 是发布 tarball 的权威，每个 tarball 在 `runtime/<target>/provenance.json` 里记录自带 native worker 的摘要，两者都不由 Release 正文定义。0.3.1 的正文把 `Target | SHA-256` 填成 worker 摘要，0.3.2 在同样表头下填成 ZIP 摘要，比对归档与 worker 的人因此看到假的不匹配。排查文档新增包内校验命令（`node package/bin/native-runtime.mjs check --root package --platform <target>`），不依赖平台专有的哈希工具；`docs/PROVENANCE.md` 记录这段历史口径。已发布的 Release 正文保持原样。
- Make the Windows CI leg non-blocking while keeping it running on every event (#316): split `validate` into blocking `validate-posix` (Linux x64, macOS arm64) and `continue-on-error` `validate-windows`, and keep `ci-required` from depending on any `continue-on-error` job, so the aggregate neither waits for nor fails with the slowest leg. On `main` after #307 the Windows leg takes 527 / 529 s — up from 482 s before #307, because `npm ci` now downloads the 411 MB Windows Bash payload — against 136–139 s (Linux) and 168–182 s (macOS). `scripts/check-workflows.mjs` now enforces "every blocking job in the aggregate, no non-blocking job in it" and that the aggregate's failure loop names exactly the blocking jobs, so a job cannot stay in `needs` but escape judgement; the Windows result is a signal to act on, not a merge gate.
- 将 CI 的 Windows 腿改为非阻塞、但仍每次触发都运行（#316）：把 `validate` 拆成阻塞的 `validate-posix`（Linux x64、macOS arm64）与 `continue-on-error` 的 `validate-windows`，并让 `ci-required` 不依赖任何 `continue-on-error` job，聚合既不等待也不随最慢的一腿失败。`main` 在 #307 合入后实测 Windows 腿 527 / 529 秒（#307 之前 482 秒，因为 `npm ci` 现在要拉 411 MB 的 Windows Bash 载荷），Linux 136–139 秒、macOS 168–182 秒。`scripts/check-workflows.mjs` 现在强制“每个阻塞 job 都在聚合里、聚合里没有非阻塞 job”，并要求失败判定循环里的 job 集合与阻塞集合完全相等，避免 job 留在 `needs` 却逃过判定；Windows 结果是待处理的信号，不是合并门禁。
- Bound each `ops_replace` output to the same 32 MiB UTF-8 byte ceiling as file writes. Check expansion with overflow-safe arithmetic for the entire plan before constructing replacement content or publishing any file, including dry runs; an over-limit target returns `OUTPUT_LIMIT` with no file changes (#330).
- 将 `ops_replace` 的每个文件产出限制为与文件写入相同的 32 MiB UTF-8 字节上限。在构造替换内容或发布任何文件前，使用检查溢出的算术核验整个计划，dry-run 使用相同口径；任一目标超限即返回 `OUTPUT_LIMIT`，不修改任何文件（#330）。
- Anchor a POSIX-style absolute `workdir` on Windows sessions (#318). bash itself writes `/d/…` for `D:\…` and models follow that spelling, but the `/`-rooted form slipped past the `driveRooted` escape in `sessionWorkdir` and reached the executor unchanged, where Node's `fs` read it against the *host process's* current drive: with no such directory there, a path that exists was reported as `must be an existing directory`; with a decoy directory there, the command ran in the wrong tree with exit 0. The drive-letter form (`/d/x`, `/d`) is now mapped onto `D:\x` and anchored and validated like any other absolute path; a drive-less POSIX absolute (`/`, `/tmp/x`) is refused with the reason and the accepted spellings, so nothing silently falls back to an unrelated drive. Forward-slash UNC (`//server/share`) keeps its passthrough, `\child` and `D:child` keep their #180 anchoring, and POSIX sessions are unchanged.
- Windows 会话上的 POSIX 风格绝对 `workdir` 现在正确锚定（#318）。bash 自身把 `D:\…` 写作 `/d/…`，模型也沿用这种写法；但 `/` 开头的形态躲过了 `sessionWorkdir` 里为 `\child` 设的 `driveRooted` 分支，原样到达执行器后被 Node 的 `fs` 按**宿主进程当前盘**解读：那里没有目录时，明明存在的路径被报成 `must be an existing directory`；那里恰有同名目录时，命令会在错误的目录里 exit 0 静默执行。现在带盘符的写法（`/d/x`、`/d`）会映射为 `D:\x`，与其它绝对路径走同样的锚定与校验；无盘符的 POSIX 绝对路径（`/`、`/tmp/x`）被显式拒绝并说明原因与可接受写法，不再静默落到无关盘符。正斜杠 UNC（`//server/share`）维持原样透传，`\child` 与 `D:child` 保留 #180 的锚定语义，POSIX 会话行为不变。
- Preserve caller-installed tool precedence after the required private MSYS `usr/bin`, before optional bundled `ucrt64/bin` and `cmd` programs (#364). Clarify that `script_path` always uses Bash. Supply empty stdin through a closed pipe instead of Windows NUL, retaining EOF semantics while avoiding the reported MSYS fd-0 device initialization condition (#372).
- 保持用户自行安装工具的优先级：仅必要的私有 MSYS `usr/bin` 在前，可选的 `ucrt64/bin` 和 `cmd` 排在用户 PATH 后（#364）。明确 `script_path` 始终使用 Bash。空 stdin 改用立即关闭的管道，保留 EOF 语义并避免报告中的 MSYS fd-0 设备初始化条件（#372）。
- Add concise, field-level help to discoverable core file-tool input schemas, including quoted glob-array examples, regex/literal distinctions, search defaults and preview semantics. Keep resident `read_files`, validation constraints and runtime behavior unchanged; improved guidance does not guarantee model-generated JSON correctness (#328).
- 为按需发现的核心文件工具输入 schema 补充简短字段说明，包括带引号的 glob 数组示例、正则与字面量的区别、搜索默认值和预览语义。常驻 `read_files`、校验约束和运行时行为不变；改善指引不代表保证模型生成的 JSON 一定正确（#328）。
- Report unsupported update locks as `LOCK_UNSUPPORTED` instead of a misleading `REVISION_CONFLICT`; actual writes on filesystems without the required lock support remain refused (#326).
- 文件系统不支持所需更新锁时返回 `LOCK_UNSUPPORTED`，不再误报 `REVISION_CONFLICT`；此类文件系统上的实际写入仍然被拒（#326）。

- Restore UNC directory enumeration for `ops_glob`, `ops_grep` and directory-level `ops_replace`: enumerate through the validated display path, verify before and after that it still names the opened directory, and report `PATH_CHANGED` instead of a possibly complete empty result (#326).
- 恢复 `ops_glob`、`ops_grep` 与目录级 `ops_replace` 的 UNC 目录枚举：通过已校验的 display 路径枚举，并在枚举前后校验它仍指向已打开的目录；目录被替换时返回 `PATH_CHANGED`，避免将替换后的目录误报为完整结果（#326）。
- Use `ops_bash`'s description as the host job label, and include the same label in background/promoted results and their rendered text (#322). Keep command/script/default fallbacks for internal callers without a description; document migration from the retired OPS background tools to host job controls.
- `ops_bash` 使用任务说明作为宿主 job 标签，后台及超时转后台的返回值和显示文本同时带上该标签（#322）。内部调用未提供说明时保留命令、脚本路径及默认名称回退，并补充旧 OPS 后台工具迁移到宿主任务控制的说明。
- Keep `ref://` result references usable on Linux hosts whose sandbox runs workers under bwrap (#337). bwrap gives workspace-write children a private tmpfs over `/tmp`, so the PTC worker behind `ops_result` never saw the session cache that the host keeps below `tmpdir()`: every page returned `REFERENCE_EXPIRED`, and the session purge silently left the cache behind. The worker argv now binds exactly that one private (0700, owner-checked) cache directory back in, for page/put and for the session purge. Landlock, Seatbelt, Windows and read-only bwrap are unchanged.
- 修复 Linux 宿主沙箱走 bwrap 时 `ref://` 结果引用不可用（#337）：bwrap 给 workspace-write 子进程挂了私有 tmpfs `/tmp`，`ops_result` 背后的 PTC worker 看不到宿主放在 `tmpdir()` 下的会话缓存，于是每次分页都报 `REFERENCE_EXPIRED`，会话清理也悄悄把缓存留在原地。现在 worker 的 argv 只把这一个私有（0700、校验属主）缓存目录重新绑定进去，分页/写入和会话清理都覆盖。Landlock、Seatbelt、Windows 与只读 bwrap 行为不变。
- Classify Native file and `ops_result` outcomes in the OPS TUI sidebar from bounded, replayable presentation metadata rather than compact model text. Preserve PTC child JSON handling and exclude paths, content and error messages from the metadata; cover the producer and consumer in always-on tests and the real dsh-TUI host loop (#339).
- OPS TUI 侧栏通过有界、可重放的展示元数据识别 Native 文件工具和 `ops_result` 的业务结果，不再尝试解析面向模型的精简文本。保留 PTC 子调用的 JSON 处理，元数据不含路径、正文和错误消息；补充 CI 必跑的生产/消费回归及真实 dsh-TUI 宿主闭环测试（#339）。
- Distinguish ordinary nonzero Bash exits (`failure.code: EXIT_CODE`, `retry: after-input-change`) from interrupted or unavailable execution. Keep failed command status and unknown side effects, but let callers inspect output and correct inputs instead of categorically forbidding another command. Timeout, cancellation, signal death and execution refusals retain their existing retry guidance (#331).
- 将 Bash 正常结束但退出码非零（`failure.code: EXIT_CODE`、`retry: after-input-change`）与执行中断或执行器不可用区分开。保留失败状态和副作用未知，不再一概禁止再次调用，而是指导先检查输出并修改输入；超时、取消、信号终止和执行拒绝的重试语义不变（#331）。
- Retry a quarantined Bash IPC generation with a bounded backoff (100/200/400/800/1000 ms, about 2.5 s in total) instead of stranding it on the first refusal. On Windows a freshly written generation can stay un-renamable for about 1.5 s — observed up to 1.64 s: the same rename that raises `EPERM` at +2 ms succeeds later, from another process too, so a single attempt turned a recovery the cache would have finished a moment later into "could not be quarantined" and failed the `bash-ipc` suite with it (#352). The budget is deliberately above that worst measured sample; only `EPERM`/`EBUSY`/`EACCES` are retried, and the publish rename uses the same helper.
- 隔离 Bash IPC generation 时改用 100/200/400/800/1000 ms 有界退避重试（累计约 2.5 秒），不再因第一次拒绝就把缓存搁置。Windows 上新写入的 generation 约 1.5 秒内不可改名——实测最坏到 1.64 秒：同一条 rename 在 +2 ms 报 `EPERM`、稍后成功（换进程同样如此），单次尝试会把本可稍后完成的恢复变成 "could not be quarantined"，`bash-ipc` 套件也随之变红（#352）。预算刻意高于这一最坏样本；只对 `EPERM`/`EBUSY`/`EACCES` 重试，发布用的 rename 走同一助手。

- Relicense the current distribution as MIT. FastCtx was removed in 0.3.2, so the composite `MIT AND Apache-2.0` statement no longer describes the code; earlier releases keep their own notices, and FastCtx's Apache-2.0 text and required attribution remain in `licenses/fastctx/` and `NOTICE` for them.
- 当前发行版改为 MIT 许可。FastCtx 已在 0.3.2 移除，复合 `MIT AND Apache-2.0` 不再描述现有代码；早期版本保留各自声明，FastCtx 的 Apache-2.0 文本与要求转载的归属仍保留在 `licenses/fastctx/` 与 `NOTICE` 中。
- Reserve the exact `.dsh-ops` component case-insensitively on absolute public file-tool paths as well as relative batch paths. Reads, writes, edits, copy/move sources and destinations, removals, and explicit search/replace paths return `PATH_RESTRICTED` before content access or publication. Preserve ordinary hidden-search exclusions and trusted batch audit/result/cache lifecycle access (#329).
- 绝对路径公开文件工具与相对 batch 通道统一将完整组件 `.dsh-ops` 视为保留名，忽略大小写。读取、写入、编辑、复制/移动的源与目标、删除及显式搜索/替换路径均在内容访问或发布前返回 `PATH_RESTRICTED`；保留普通隐藏搜索排除规则，以及可信 batch 审计、结果和缓存生命周期访问（#329）。

- Fix independent restricted Windows Bash roots failing to reopen the current user's MSYS shared section while another root is alive (#363). Preserve the original ACL and the existing verified object-directory, pagefile-only and Low restricted-token boundaries; unrelated sections and filesystem permissions are unchanged.
- 修复 Windows 受限模式中，一个 Bash 根进程仍在运行时，独立根进程无法重新打开当前用户的 MSYS 共享段的问题（#363）。保留原有 ACL，以及经过验证的对象目录、仅分页文件共享段、Low 受限令牌边界；不改变其它共享段和文件系统权限。

## [0.5.0-alpha3] — 2026-10-30 — Unstable development prerelease

- This unstable prerelease summarizes changes since v0.5.0-alpha2; use an isolated test environment.
- 本不稳定预发布版汇总自 v0.5.0-alpha2 以来的变更，建议仅在隔离测试环境使用。

- Assemble built-in and explicit preset consumers through one responsibility-based pipeline, with exact custom-preset Switch cards and independent residency, discovery, Bash, file replacement and host-shell hiding. Preserve saved intent under global gates and keep Native discovery independent of typed PTC loading.
- 内置与显式预设通过同一个按职责组织的流程装配；自定义预设提供精确身份的原生开关卡片，常驻、发现、Bash、文件替换和宿主 Shell 隐藏独立控制。总开关保留保存意图，Native 发现与类型化 PTC 加载独立。
- Cancel owned calls on consumer/Agent/preset/presentation/authority retirement, return no-effect cancellation before dispatch and retire external publication without indefinitely waiting for non-cooperative provider promises. Unfinished foreign effects remain unknown.
- 消费者、Agent、预设、展示或权限撤销时取消所属调用；派发前取消返回无效果结果，外部发布撤回不无限等待不协作的提供者 promise，未完成的外部副作用仍明确为未知。
- Document the single-row migration, responsibility boundaries and removed dangling Compatibility export; Native text and PTC typed projections retain separate contracts over shared worker execution.
- 更新单行迁移、职责边界和悬空兼容导出的移除说明；Native 文本与 PTC 类型化投影共享 worker 执行但保留不同契约。

- Preserve Unix worker executable modes in Windows-built release tarballs and reject invalid runtime TAR members before publishing checksum records.
- 修复 Windows 构建发布包丢失 Unix worker 执行位，并在生成校验记录前拒绝异常运行时 TAR 成员。

- Add the real-corpus `calls` comparison: host-dispatched official `grep`/`glob` versus OPS, or two OPS builds in one process, with a declared corpus shape, a content identity and coverage recorded per arm. Timings stay manual evidence and never gate CI.
- 新增真实语料 `calls` 对比：真实 host 派发的官方 `grep`/`glob` 对 OPS，或同进程内两套 OPS 构建；语料 shape、内容身份与覆盖率按臂记录。耗时仍为人工证据，不进入 CI 门禁。

## [0.5.0-alpha2] — 2026-10-30 — Unstable development prerelease

- This unstable development prerelease summarizes changes since v0.5.0-alpha1. Use an isolated development or test environment rather than replacing a stable installation.
- 本不稳定开发预发布版汇总自 v0.5.0-alpha1 以来的变更，仅建议在隔离开发测试环境中使用，不建议替换稳定安装。

### Improved

- Reconcile official-tool replacement incrementally: plan only the newly created Agent, narrow attributed tool changes to affected Agents and coalesce event bursts, avoiding tool-view scans across all open sessions on each session creation (#464).
- 增量协调原版工具替换：只规划新建 Agent，将有归属的工具变更限定到受影响 Agent，并合并突发事件，避免每次新建会话都扫描所有已开会话的工具视图（#464）。
- Safely reuse private Windows Bash IPC payload generations by executable content identity, protect active generations with durable leases and expose cache usage plus preview-first offline cleanup with explicit stopped-host confirmation (#492).
- 按可执行内容身份安全复用 Windows 私有 Bash IPC 载荷代次，以持久租约保护活动代次，并显示缓存占用、提供默认预览且需明确确认宿主已停止的离线清理（#492）。

### Fixed

- Follow the live session working directory for Native file paths, Bash workdirs and default Native result roots; retain workspace write-authority boundaries and explicit stored-reference roots, and report directory provenance (#475).
- Native 文件路径、Bash 工作目录与 Native 结果默认根目录跟随会话实时工作目录；保留工作区写权限边界与显式存储引用根目录，并报告目录来源（#475）。
- Read classic-xref PDFs whose outline items contain `/Prev`; continue rejecting incremental PDFs when `/Prev` or `/XRefStm` appears in the trailer (#432).
- 修复大纲条目含 `/Prev` 的传统交叉引用表 PDF 无法读取的问题；trailer 中含 `/Prev` 或 `/XRefStm` 的增量 PDF 仍被拒绝（#432）。
- Prepare and purge Windows result caches through the optional cache-only host capability without workspace grants when available; preserve the legacy path on older hosts (#465).
- 宿主提供可选的仅缓存准备能力时，通过该能力准备和清理 Windows 结果缓存，不授予工作区访问权限；旧宿主保留原有路径（#465）。
- Vendor the PTC SDK declaration generator so builds do not depend on the removed host `jsonSchemaToTs` export. This fixes build code generation only; it does not expand the declared host compatibility range or establish full DSH 0.2.2 support (#485).
- 内置 PTC SDK 声明生成器，使构建不再依赖宿主已移除的 `jsonSchemaToTs` 导出。此项仅修复构建代码生成，不扩大声明的宿主兼容范围，也不代表完整支持 DSH 0.2.2（#485）。

### Tests

- Add deterministic Windows replace refusal and sidecar-lock reader regressions from PR #128, with explicit cross-platform skips and an honest coverage map.
- 提取 PR #128 的 Windows replace 拒绝与 sidecar 锁读取确定性回归，准确接入跨平台 skip，并记录覆盖与未测范围。

- Ship the Linux x64 native worker as a `x86_64-unknown-linux-musl` static-pie binary so the artifact carries no `GLIBC_*` floor: the previous gnu build required `GLIBC_2.30`/`GLIBC_2.32` and failed on glibc 2.28 hosts. Add `dsh-ops build-ptc --target <rust-triple>` (staging from `native/target/<triple>/release`) and assert the static link in CI and release.
- Linux x64 原生 worker 改为 `x86_64-unknown-linux-musl` 静态链接（static-pie），发布产物不再带 `GLIBC_*` 下限：此前的 gnu 构建要求 `GLIBC_2.30`／`GLIBC_2.32`，在 glibc 2.28 主机上无法执行。新增 `dsh-ops build-ptc --target <rust-triple>`（从 `native/target/<triple>/release` 取产物），并在 CI 与发布流程中断言静态链接。

## [0.5.0-alpha1] — 2026-10-30 — Unstable development prerelease

- This is an unstable development prerelease relative to v0.4.4, intended for isolated testing rather than stable production use. The single-row configuration is a breaking migration: move saved legacy-row settings into `dsh-ops`; resident tools and dynamic loading are independent.
- 本版本为相对 v0.4.4 的不稳定开发预发布版，仅建议隔离测试，不建议稳定生产环境使用。单行配置属于破坏性迁移：旧行设置需迁入 `dsh-ops`；常驻工具与动态加载独立控制。

- Keep explicit preset integration mounts independent of retired Loader rows; migrate release scope and benchmark switches to the merged row, and retain component behavior checks through a mount-local test fixture.
- 显式预设集成挂载不再被旧 Loader 行退役防护误拦截；发布范围及 benchmark 开关迁移至单行配置，旧组件行为测试使用仅挂载期间有效的局部夹具。

- Separate resident OPS file tools from dynamic loading for Standard, PTC and Cordis; Minimal has no resident-tools option. Preserve on-demand baseline access when residency is off and connect the PTC discovery switch.
- 标准、PTC、创造模式新增独立的 OPS 常驻工具开关，与动态加载相邻；极简模式不提供常驻选项。关闭常驻时基础 API 仍可动态加载，并接通 PTC 动态开关。

- Verify the hide-official assembled surface through the scope view when the host withholds the tool array. DSH 0.2.1 transforms a `PromptPresentation` in `system-prompt/assemble` and attaches `tools` afterwards, so the guard's `Array.isArray(result?.tools)` threw `assembled tool schemas unavailable` for every scoped assembly once `replaceTools` was non-empty — every turn was blocked, not one tool. A host that still supplies schemas keeps the stricter assembled-surface assertion (#413).
- 宿主不再提供工具数组时，hide-official 改由作用域视图核验组装面。DSH 0.2.1 的 `system-prompt/assemble` 只变换 `PromptPresentation`，`tools` 在瀑布之后才追加，于是 `replaceTools` 非空时该校验的 `Array.isArray(result?.tools)` 对每个作用域都抛出 `assembled tool schemas unavailable`——整轮不可用，而非某个工具不可用。仍提供 schema 的宿主保留更严格的组装面断言（#413）。
- Add candidate-only benchmark component switches with conservative patch editing, composed-config verification and a bounded readiness turn. Archive effective switches, show them in reports, and reject comparisons across different candidate switch sets (#296).
- 为 benchmark 增加仅作用于 candidate 的组件开关，保守编辑补丁并核验合成配置及有时限的就绪 turn；归档实际开关、在报告中展示，并拒绝不同 candidate 开关集的混配（#296）。

### Changed — breaking

- The compatibility fallback component and its switch were removed: the four presets,
  the discovery entry, activity capture and the TUI link are the whole surface. A saved
  `compat` section is ignored by the resolver instead of failing startup.
- The bundle now inserts one Loader row named `dsh-ops` (like a single-plugin bundle):
  its browser half mounts on that row, and the Plugins page configures it from one page.
  Per the maintainer's decision that page keeps two bundle switches (hide the official
  tools, dynamic tool discovery) plus four switches per preset (enable the Bash tool,
  hide the host PowerShell, hide the official tools, dynamic tool discovery). The last
  two only apply while the matching bundle switch is on; the mode keeps its saved value
  and the control is disabled. Worker paths, PTC pools, routing text, capture limits and
  the credential fence stay YAML-only, so the page cannot grow into a second settings app.
- Saved patch entries for the old row ids (`dsh-ops-mode-*`, `dsh-ops-discovery`,
  `dsh-ops-compat`, `dsh-ops-panel`, `dsh-ops-tui`, and the older `shell`/`file`/`ptc`/
  `hide-official`/`background`) are tolerated but no longer authoritative: their modules
  log one warning and publish nothing. Move those settings into the single row.
- The optional client carrier (`dsh-ops/lib/profiles/client`) and the
  `dsh-ops settings-profile` command are removed: the single row mounts the browser half
  directly, so the migration is unnecessary and no profile is rewritten.
- 移除了兼容模式组件及其开关：四个预设、动态工具加载、数据采集与 TUI 联动构成全部配置面；已保存的
  `compat` 段会被忽略而不是导致启动失败。
- 现在 bundle 只插入一行 `dsh-ops`：浏览器半侧挂在这一行上，插件页用一个页面配置它。按维护者裁定，
  页面只保留两个总开关（隐藏原版工具、动态工具加载）加上每个预设的四个开关（开启 Bash 工具、
  隐藏宿主 PowerShell、隐藏原版工具、动态工具加载）；后两个仅在对应总开关开启时生效，模式保留
  已保存值、控件置灰。worker 路径、PTC 池、路由补充、采集上限与凭据围栏仍为 YAML-only，
  配置页不会长成第二个设置中心。
- 旧行 id 的已保存补丁条目仍被容忍但不再生效：对应模块记录一条警告并不发布任何东西，请把设置
  迁进这一行。可选承载 bundle 与 `dsh-ops settings-profile` 命令一并删除。

### Changed

- The Plugins page configures all seven rows that have keys (four mode rows, discovery, data
  capture, TUI link) from one schema-driven form: booleans use the host's native Switch, advanced
  keys fold by default, and only keys that actually changed are written with the revision the page
  read. A status section on shell rows and the bundle page reports only the host runtime snapshot and
  owns the install/remove/upgrade actions, which used to live inside the configuration form.
- 插件页面用同一套 schema 驱动的表单配置全部七个有键的行（四个模式行、发现、数据采集、TUI 联动）：
  布尔项使用宿主原生 Switch，高级键默认折叠，只写入真正改动的键并沿用页面读到的 revision。
  shell 行与组合包页面新增状态区，只报告宿主运行时快照；安装/删除/升级动作从配置表单移入该区。

### Fixed

- Resolve Native file paths, Bash workdirs and default result roots through the live DSH
  working-directory service after `working_directory` changes (#447). Keep workspace write
  authority and stored reference roots independent; show directory provenance in file/Bash output.
- The PTC row no longer offers Bash publication and an executor override, which its schema never
  accepted; the discovery page now exposes the worker override, "fail when the worker is missing"
  and the credential fence that already existed in its schema.
- PTC 行的页面不再显示它从未接受的 Bash 发布与执行器路径；发现页面补上了 schema 里已存在的
  worker 路径覆盖、「worker 缺失即失败」与凭据围栏。

### Fixed

- Prepare Windows result caches without granting workspace access when the host supports cache-only preparation; retain the legacy path on older hosts.
- 当宿主支持仅准备缓存时，Windows 结果缓存准备不再授予工作区访问权限；旧宿主继续使用原有路径。

- Withdraw PTC publication and cancel calls when a session leaves its selected preset; keep other
  sessions' discovery selections intact and authorize external calls only in their owned wrapper.
- Diagnose the selected discovery/shell services and scoped publication; clarify the host's
  ancestor-registration/restriction limit for nested unrelated preset integrations.
- 切换离开已接入预设时撤回 PTC 发布并取消调用；保留其他会话的发现选择，外部调用仅在自有包装内授权一次。
- 诊断所选发现/Shell 的服务与作用域发布，并说明无关预设嵌套时宿主继承祖先注册/限制的边界。
- Plan only the new Agent on `agent/created` instead of re-reading every live session's tool
  view, and reconcile the Agents a `tools/change` actually reached; coalesce the passes the host
  emits unattributed. Creating a session no longer costs O(open sessions) tool-view scans, which
  was the visible lag when starting one with many sessions open.
- 新建会话时只规划新 Agent，不再重读所有存活会话的工具视图；`tools/change` 只核对它实际触达的
  Agent，宿主未标注归属的变更合并为一次处理。新建会话不再随已开会话数线性扫描工具视图。

## [0.5.0] — 2026-10-27 — Preset-mode component roster

### Breaking changes

- Replace the seven-row component roster with eight rows: `dsh-ops/mode-minimal`,
  `dsh-ops/mode-standard`, `dsh-ops/mode-ptc` and `dsh-ops/mode-cordis` for the built-in
  presets, `dsh-ops/discovery` for dynamic tool loading, `dsh-ops/compat` for Compatibility
  mode, `dsh-ops/panel` for data inspection and `dsh-ops/tui` for TUI integration. The former
  `dsh-ops/shell`, `dsh-ops/file`, `dsh-ops/ptc` and `dsh-ops/hide-official` rows are gone
  from the bundle; their modules remain as unsupported legacy exports for old profiles.
- A mode row publishes OPS tools only for sessions composed from its preset. Standard and Cordis
  replace the official `read`, `glob` and `grep`; every enabled mode replaces the official
  Windows shell (`pwsh`/`pwsh_persistent` with `ops_bash` on Windows). A replaced tool is
  hidden only while its OPS counterpart is visible in the same scope.
- `dsh-ops/compat` inverts the removed per-tool `replaceTools` selection: enabling
  Compatibility mode keeps every official tool visible while OPS tools stay available, and lifts
  hiding without unloading any row. It is off by default; while it is on, token efficiency and
  model ability are reduced.
- Windows sessions route command execution through `ops_bash` instead of the official `pwsh`
  when a mode row is enabled and the OPS counterpart is visible.
- Restore the OPS icon on every component row.

### Upgrade

- Delete saved profile patch overrides for `dsh-ops-shell`, `dsh-ops-file`, `dsh-ops-ptc` and
  `dsh-ops-hide-official`; a leftover override names no row in the new bundle and produces a
  startup `patch: entry ... not found` warning. Set the mode switches you want afterwards.
- The optional client carrier migration now only switches the profile bundle name. It preserves
  every component row, switch and effective configuration; the nested client bundle renames only the
  standard-mode row to the package root, so a name-qualified `dsh-ops/mode-standard` override is
  refused for manual review instead of being rewritten.

## [0.4.1] — 2026-10-20 — Update locks stop leaving files behind

- Stop the update lock from leaving `.dsh-ops-update-*.lock` sidecars behind (#319). The writer that takes the lock removes it on release, and only after proving the name still leads to the inode it locked, so a waiter that opened the old inode can never publish under it. A published write, a request refused after the lock and a directory-wide `replace` now leave the directory exactly as they found it; a sidecar left by a killed writer is not a stuck lock — the next write of that name binds to it, publishes under it and removes it.
- 更新锁不再在目录里遗留 `.dsh-ops-update-*.lock`（#319）：持锁的写者在释放时删除它，并且先确认名字仍指向自己锁住的 inode，因此打开过旧 inode 的等待者不会在它上面发布。成功写入、拿锁之后被拒的请求、整目录 `replace` 都不再留下痕迹；被硬杀的写者留下的边车不是死锁——下一个同名写入会锁定它、用它发布并删除它。

- Restore `ops_bash` background jobs. The tool read the host `jobs` registry at definition time and then required `ctx.get('jobs')` to be identity-equal at call time; a tracked Cordis service returns a fresh traceable proxy on every read, so the comparison could never hold and every `run_in_background` call failed with `EXECUTOR_UNAVAILABLE` while the schema still advertised the parameter, and a foreground timeout killed the command instead of promoting it. Bind the registry once through `ctx.inject(['jobs'], …)`, exactly as the host's own bash tool does, and pass it into the definition; re-register when the service mounts or unloads. Regression tests cover the tracked-service proxy, background admission, and timeout promotion.
- 恢复 `ops_bash` 的后台任务能力。原实现定义工具时读取一次宿主 `jobs` 注册表，执行时要求 `ctx.get('jobs')` 与它身份相等；Cordis 的被跟踪服务每次读取都返回新的 traceable proxy，比较永远不成立，于是 schema 声明了 `run_in_background` 却必然报 `EXECUTOR_UNAVAILABLE`，前台超时也只会杀进程而不会转后台。改为像宿主自带 bash 一样经 `ctx.inject(['jobs'], …)` 只绑定一次注册表并传入工具定义，服务挂载/卸载时重新注册；补了被跟踪服务代理、后台受理与超时升级的回归测试。

- Restore extended attributes before the replacement's final mode, so a read-only file keeps its `user.*` attributes and macOS stops reporting `com.apple.provenance` unrestored on every `0400` replace. The mode matrix now carries a user attribute, so the order is asserted on every host rather than only where macOS supplies that attribute for free (#324).
- 恢复扩展属性时改在写入最终模式之前进行，只读文件不再丢失 `user.*` 属性，macOS 的 `0400` 替换也不再报告 `com.apple.provenance` 未恢复；模式矩阵用例改为携带用户属性，使该顺序在所有平台都受断言约束，而不只依赖 macOS 自带的属性（#324）。
- Stop inventing audit references for new batch validation failures that occur before a job is saved, and for synchronous failures before worker creation. Preserve worker-provided references, existing resume identities and recovery ids for interrupted or ambiguous execution; no additional worker calls are made (#78).
- 新批次在审计记录创建前发生已确认的校验失败，或工作进程创建前同步失败时，不再返回不存在的审计引用。保留 worker 返回的引用、已有 resume 标识，以及执行中断或状态不明时的恢复标识；不增加 worker 调用（#78）。
- Document stopped-host upgrades and removal, explicit trusted-registry selection for lockfile policy checks, and the 0.3.x-to-0.4.x migration contracts (#175, #335, #372). Distinguish file locks, missing registry metadata and unconfirmed native crash causes; retain security policies and provide scoped crash-evidence guidance.
- 补充停止宿主后升级/卸载、锁文件策略检查时显式选择可信 registry，以及 0.3.x 到 0.4.x 的迁移契约（#175、#335、#372）。区分文件占用、registry 元数据缺失与未确认的原生崩溃原因；保留安全策略并提供按应用收集证据的方法。
- Validate the selected profile CLI before both dry-run and execution (#100): reject missing or unusable launchers and missing Node bin targets, preserve PATH lookup and Windows PATHEXT/batch launchers, and apply Windows command-script path checks during preview. Dry-run never executes the candidate or changes the profile.
- 在安装/卸载的预演与实际执行前共用 CLI 静态检查（#100）：拒绝缺失或不可用的启动文件及缺失的 Node bin 入口，保留 PATH 查找与 Windows PATHEXT/命令脚本，并在预演时同样检查 Windows 命令脚本路径。预演不启动候选程序、不修改 profile。

- Fix the generated `ops_load_sdk` declaration (the builder still keyed on the pre-rename `sdk` name), cover the rename alias plus the `select:` and SDK request paths with tests, and align the catalogue facts in the current docs (20/18/15, 242 tokens/1101 bytes) with a docs guard (#302).
- 修复生成的 `ops_load_sdk` 声明（构建脚本仍按改名前的 `sdk` 判定）、为改名别名与 `select:`/SDK 请求路径补测试，并把当前文档的目录事实（20/18/15、242 tokens/1101 bytes）对齐并加守护（#302）。
