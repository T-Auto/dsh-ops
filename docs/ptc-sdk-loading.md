# Progressive PTC SDK loading

The PTC row owns its file APIs independently of the Native file row. A PTC-only agent normally starts with `ops_inspect_local_file` and `ops_load_sdk`. Load `result` on demand with `tools.ops_load_sdk({ tools: ['result'] })` before paging or releasing a returned reference; it remains selectable even with `allowedTools: []`. The host generates the typed SDK from the registered argument and Outcome output schemas. Native presentations receive no SDK loader.

Call `tools.ops_load_sdk({ tools: ['grep', 'read_files'] })` inside `run_code`. A completed Outcome contains `data.tools` and `data.nextTurn: true`. Finish the current tool round; the owning session's committed `step/end` makes the requested APIs visible in the immediately following provider request. They are absent from the current frozen SDK snapshot. Prompt and diagnostic assembly before that boundary, and registry notifications, never activate queued names. Assembly waits for owned publication and obtains a fresh public snapshot when needed; internal presentation probes bypass that barrier to avoid recursion.

PTC and discovery probe independent root sessions separately. Related ancestors and descendants still publish together because their tool overlays depend on one another. If a host prompt hook never returns, that family cannot gain newly verified tools, but another root can create, assemble, change authority and dispose. Superseded probes receive cancellation; disposal and unload release OPS's wait even when the hook ignores its signal, and late responses cannot publish. This isolates the shared-queue failure class; it does not establish the cause or recovery of the multi-plugin Desktop freeze reported in [#359](https://github.com/T-Auto/dsh-ops/issues/359).

The PTC row accepts these settings through central config validation:

| Key | Default | Meaning |
| --- | --- | --- |
| `allowedTools` | All implemented advanced file APIs and batch | Exact raw names the loader may request. An empty list disables configured advanced selections; `result` remains an implicit selection exception regardless of resident publication. |
| `alwaysLoaded` | `[]` | Implemented advanced names published immediately in every PTC agent covered by this row; independent of the allowed pool. |
| `binaryPath` | Packaged worker | Optional absolute worker executable selection. |
| `required` | `false` | Fail component startup when the worker is unavailable. |

Advanced names are `grep, glob, replace, write_file, edit_file, diff, stat, copy, move, remove, read_files, read_table, read_docx, read_pdf, batch, result`. Requests accept 1–5 names atomically. Unknown keys, public-prefixed names, resident names and unimplemented APIs are rejected. The built-in PTC row form edits these validated arrays, plus required and binaryPath, and persists them through the host. Optional custom browser pages currently cover discovery, replacement and shell, not PTC. Fresh profiles derive all implemented advanced APIs; saved explicit allowedTools arrays remain authoritative. The full SDK has 18 APIs, including its two initial entries and on-demand `result`. See [configuration](configuration-reference.md) and [document limits](native-kernel.md).

Selections belong to the exact live agent and persist until its component or agent unloads. Siblings and descendants do not inherit another agent's loaded SDK. A sandbox mode change drops pending selections and cancels active calls; every worker call independently rechecks current authority. Disposal withdraws owned registrations and rejects retained callbacks. Switching to Native removes the PTC surface and restores only the file row's previously visible Native definitions. For overlapping configured PTC rows, the nearest row owns its descendant scopes; a later row wins within the same scope, and unload restores the earlier row. The shared registry is never patched.

Read Outcome status before data. A partial result retains coverage and a continuation; failures retain code, effect state and retry policy. The loader performs no file work and grants no filesystem permission. No token benchmark or IO speedup is claimed here.

## OPS PTC JSON tool directory

With no `toolIndexFile`, `ops-ptc` inherits tools offered by the host, including late registrations. Setting `toolIndexFile` opts into the catalog lock for inherited plugins. For OPS discovery, `ops-ptc` exposes the two directory APIs `ops_discover_tool` and `ops_tool_info` in the first `run_code` round. Seven OPS file bindings are resident by default, and the published `ops_bash` tool joins the default surface when Bash is enabled and a runtime resolves. Inherited official file bindings stay hidden. Only ordinary `ptc` offers `ops_load_sdk`; ordinary `ptc` keeps the typed SDK unchanged. The plugin-level `ops_status` diagnosis is mounted for every built-in mode, is not a directory entry, and is never mounted by a selection.

For a version 2 catalog, open **Pin always-visible tools** beside **Organize tools** on the detail page to check cataloged host tools and save the whitelist without a model call; or set `pinnedHostTools: [compress, decompress]` on the `ops-ptc` row directly. Pins match exact `target` names, and the card only accepts host entries already in the catalog. Both `residentTools` and `dynamicTools` must be on. Pins are recomputed for each agent and on a valid catalog refresh, not copied from another session. Removing a target revokes the pin. They do not enable disabled or unregistered tools. Other selections persist for the session; the host may resend its SDK when the visible set changes. The official `ask_user_question` is kept when the host offers it.

- `tools.ops_discover_tool({ query: "workspace search" })` searches the directory and returns each entry's ID, name, short description and its mount point: the Rust executor for an executor entry, or the host's own tool name for a version 2 host entry.
- Select one entry with `{ query: "my-search" }` or `{ query: "id:my-search" }`; the mapped native OPS tool, or the named host tool, appears only after the step commits, on the next model step.
- `tools.ops_tool_info({ id: "my-search" })` returns the description the scope actually publishes: the live registered one for an executor entry and for a host tool the scope still exposes, the catalog line for an entry whose tool is not registered. It is read-only and never mounts or executes.

The bundled catalog is `catalogs/ops-tools.json`, shipped at package root and directly reviewable and editable. A user may create another JSON file under DSH home and set `toolIndexFile: catalogs/tools.json` on the `ops-ptc` row. User entries append and cannot shadow bundled IDs. Format:

```json
{
  "version": 1,
  "tools": [
    { "id": "my-search", "name": "Search project", "description": "Search workspace files", "executor": "grep" }
  ]
}
```

A JSON entry is either an executor entry — referencing an implemented OPS executor admitted by config and current sandbox authority — or, in a version 2 catalog, a host entry (`kind: "host"` plus `target`): the latter points at a tool the scope already publishes, and selecting it only lifts the surface lock so the tool appears exactly as the host defines it. Version 1 catalogs carry executor entries only. Neither form can add arguments, alter a schema, provide shell commands or execute code; a host entry keeps the original tool name, schema, permission checks and runtime. Files are limited to 256 KiB and 256 entries; `name` is capped at 80 characters and `description` at 96. A user file that cannot be read, parsed or trusted is named in the log and ignored, so `ops-ptc` keeps serving the bundled catalog instead of disappearing; a broken bundled catalog still fails initialization. User paths cannot escape DSH home.

Catalogue entries reach the system prompt directory — bundled and user entries alike — whenever admission lets the current scope reach them; the earlier rule that filtered user entries out by `source` is gone. A user entry gets there through three gates: the parser accepts only single-line printable `name` and `description` values, rejecting control, format (zero-width and bidi) and line/paragraph-separator characters; the authoritative description is the live one, which `ops_tool_info` returns from the actual definition rather than from the file; and each admitted entry renders as one fixed line, `- id: name — description`, so the text stays data and never becomes structure or instructions. An entry is missing from the directory only because admission refused it — the current sandbox authority or the scope's pool — not because it came from a user file.

## Result shapes and host boundaries

Glob `details` returns `{path, bytes, modified, kind?}`. Grep
`files_with_matches` returns `{path}`, `count` returns `{path, count}`, `content` returns
`{path, line, text}`, and `definitions` adds `kind`; `summary` returns no rows and puts
totals in `files` and `matches`. Text rows can also carry clipping facts. `read_files`
returns per-file receipts, each with its own `items`, `complete`, `nextOffset` or `error`.
The PTC output schemas describe these distinct row shapes and omit unrelated top-level
search metadata. They do not change canonical values or Native rendering.

The pinned DSH `renderToolsSdk` generates `ToolArgsMap` and `ToolOutputMap` independently
from each registered JSON schema. Its supported subset has no `$ref`/`$defs`, and its
`ToolDefinition` has no custom SDK declaration hook. Sharing `Outcome<T>`, page and
reference declarations across the **model-visible** SDK, or making return types depend
on `outputMode` arguments, therefore requires a host extension. Changing only the
package's `.d.ts` would not fix that prompt. This remains a host dependency of #865;
OPS does not replace the host renderer or add another declaration block.

The ops-ptc batching lesson and reminders are separate from this shared SDK. Its examples
use the actual row shapes, check returned failures, and do not assume local variables
survive the next program. Bypass notices distinguish literal shell file access from
filters of command output (for example `git diff | head`); uncertain shell syntax earns
no definite accusation. Use the current SDK and load only missing APIs. Disabling
`batchingGuidance` leaves these lessons and notices absent; ordinary PTC and Native do
not gain the ops-ptc lesson.

## Compact loader guidance

The scoped OPS prompt section contains only a one-line pointer to the actual visible `ops_load_sdk`, not an always-resident task directory. The loader description lists configured raw names plus the implicit `result` exception. This is a configured pool, not proof of current execution authority: selection and commit recheck current authority, and actual calls enforce it again. Use callable SDK APIs first; otherwise select 1–5 exact raw names and wait for the next model step. There is no keyword-search SDK API.

With resident publication disabled, the loader still uses configured `allowedTools` plus `result` only; it does not implicitly restore `inspect_local_file`, or `read_files` absent from that pool. `result` remains loadable with `allowedTools: []` whenever the loader is enabled and available, including for read-only page/release. Disabling dynamic loading removes the loader; an eligibility exception does not create an unavailable loader.

Unavailable workers/services, non-owning rows and Native/both presentation advertise no PTC loader guidance. Selection rejects mutations and batch under read-only authority. It does not infer path/action permission, probe the worker or call Native providers. A sandbox event drops pending selections; already loaded schemas can remain visible, but invocation never bypasses current authority. Configuration reload, scope ownership change, presentation withdrawal, disposal and agent retirement refresh or remove the pointer and loader through the existing PTC lifecycle.

中文：[PTC SDK 按需加载](./PTC按需加载.md)。
