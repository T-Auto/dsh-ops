# PTC 结果契约

读取后编辑的完整示例、revision 字段对照及部分替换回执见[文件读写契约](文件读写契约.md)。

English: [PTC result contracts](ptc-outcomes.md).

0.4.0 的 PTC 组件独立提供文件、批处理和结果引用 SDK，不依赖 Native 文件组件。
每个绑定都返回 `Outcome<T>` 值。Native 继续输出紧凑文本；PTC 的 `data` 保留规范结构化数据。
搜索与读取的 Outcome 另带顶层紧凑 `text` 供直接打印：每个文件先用一个工作区相对路径作标题，随后是 `line | text` 行（hex 行使用 `@offset | text`）；`data` 仍保留结构化 `items` 供程序筛选。`glob` 与 `grep` 默认即提供该文本视图，不改变规范行数据。
可见性与下一轮激活规则见 [SDK 按需加载](PTC按需加载.md)。

| 状态 | 必需字段 | 调用方操作 |
| --- | --- | --- |
| `completed` | `data` | 处理本次请求对应的结果。 |
| `partial` | `data`、不完整的 `coverage`、`continuation`、可选 `nextAction` | 按 `nextAction` 给出的显式调用续读；报告 `complete=true` 的那一页就是最后一页。 |
| `rejected`、`conflict`、`error`、`unknown` | `error`，可选保留 `data` | 根据 `code`、`effectState`、`retry` 和 `nextAction` 处理。 |

成功的 plan 只表示规划完成，不表示修改已执行。`result.put` 不回显行仍可表示存储完成。
批处理中失败的条目保留在数据中，并返回错误；中断的修改绝不会获得自动重试游标。
`unknown` 必须通过只读检查确认副作用。不能在 `partial` 上访问 `error`，也不能把所有非错误
状态当成完整结果。

PTC 文本读取可在 `ops_inspect_local_file` 或 `ops_read_files` 顶层传 `joined: true`。完整、partial、truncated 或截行的范围仍返回字符串 `text`（由本次实际返回的完整行折叠），并在同一结果保留 `complete`、`nextOffset`、`reason`（Outcome 上还有 `continuation`），不再静默退回对象树。截行不进入 `text` 并以 `reason: "incomplete-line-omitted"` 说明；hex 行拒绝 `joined: true`。`ops_inspect_local_file` 在 `data` 保留范围事实（如 `data.text`、`data.complete`、`data.nextOffset`、`data.revision`）。`ops_read_files` 返回扁平 per-file `{ path, text, complete, nextOffset, error? }`（可用时附 `revision`、`truncated`、`omitted`、`skipped`），不再嵌套逐行对象；单文件错误也有 `text: ""`。仍须逐文件检查错误。续读保留 `joined`。Native 仍按行编号。
各行以 LF 连接，不额外补末尾换行。`offset` 不从首行开始时，完整范围也可能只是文件后半段；`text` 不是原文件的逐字节副本。编辑时将成功读取返回的整文件 `revision` 用作 `expectedRevision`，不要对 `text` 自行求哈希。

```ts
// 当前 agent 已激活 ops_read_files 后：
const result = await tools.ops_read_files({
  files: [{ path: "src/a.ts", offset: 1, limit: 20 }]
});
if (result.status === "completed") {
  return { lines: result.data.items?.map(file => file.items?.length ?? 0) };
}
if (result.status === "partial") {
  return { coverage: result.coverage, continuation: result.continuation };
}
return { code: result.error.code, effectState: result.error.effectState,
  retry: result.error.retry, action: result.error.nextAction };
```

续取值描述有界只读操作，保留原查询、分页上限、所选字段和操作根目录。修改回执溢出后，
续取使用 `result.page`，绝不重复写入。引用页沿原引用推进，不会生成嵌套引用。没有进展、
物理搜索未完成、描述符过大或无法安全续取时，返回 `RESULT_PARTIAL`、保留数据与明确指引，
不伪造游标。每次续取仍核实当前权限与 SDK 可见性；没有自动执行或自动重试工具的辅助器。

读取不完整时按 `nextAction` 从 `nextOffset` 续读。glob 续页传 `data.continuation` 中的搜索游标，不传外层 Outcome 的续取描述。
失败且 `effectState: "none"` 时，`error.nextAction` 可建议本步获准的读取操作，不建议写入。非 UTF-8 输入可改读 hex。文件不存在（`NOT_FOUND`）时核对当前代理的工作目录；路径是目录时，如本步可用，先用 `ops_glob({path})` 列举再选具体文件。
遇到 `EDIT_CONFLICT` 时检查每个 `oldText` 是否恰好匹配一次。遇到 `REVISION_CONFLICT` 时重新读取并审阅当前内容，再决定是否使用新版本号。副作用不确定时先核实实际状态，不要重放写操作。

搜索扫描覆盖、快照捕获完整性和页面完整性是不同事实。读完已存储页不代表原始扫描完整。
使用快照时检查 `data.source` 和原始搜索报告，详见[结果预算](结果预算.md)。

## 生成类型声明

`npm run build` 从与宿主校验和 SDK 段相同的能力清单及 Outcome schema 生成
`lib/ptc/sdk.d.ts`，并随 npm 包发布。此文件属于构建产物，不可手工修改。TypeScript 调用方
可以使用纯类型导出：

```ts
import type { OpsSdk, Outcome, StorageReference } from "dsh-ops/ptc-sdk";
```

`OpsSdk` 描述完整受支持 API，不代表某个 agent 已加载全部绑定；宿主实际 SDK 段只包含
当前可见且已激活的绑定。必需参数、枚举、嵌套范围/编辑结构与状态收窄保持类型约束；扩展
数据保持 JSON。参数说明中的数值上限由 worker 执行。此导出不会加载宿主服务或创建另一运行时。
