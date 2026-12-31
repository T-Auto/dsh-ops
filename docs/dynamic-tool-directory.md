# Dynamic tool directory

中文版：[动态工具目录](动态工具目录.md)。

## Native discovery

The discovery controller contributes one OPS-owned, scope-aware prompt section with a one-line
pointer to the actual visible `ops_discover_tools` entry, not an always-resident directory of
unloaded capabilities. Search results derive built-in names, search terms and contracts from the
existing capability catalog, and external entries from registered Native providers. There is no
additional tool registry. Standard and Cordis initially publish `ops_inspect_local_file`, `ops_glob`
and `ops_grep`; `ops_read_files` and `ops_result` use discovery when needed.

- **Callable** means a tool schema is currently visible in this agent. Prefer a resident/callable
  tool if it already handles the task; do not load a duplicate.
- **Discoverable** means a capability is eligible for selection, not that it is callable or that an
  execution is authorized. Ask `ops_discover_tools` with task keywords, or use
  `{"query":"select:ops_read_pdf"}` for an exact built-in name and
  `{"query":"select:acme_lookup"}` for a provider's exact name.
- Selection performs no tool action. Newly selected tools appear on the **next model step**; use
  them only after their schema appears. Arguments and defaults come from that schema, not a hint.
- A no-match result covers only the current eligible pool. Do not repeat an unchanged query, guess
  tools/formats, or use another executor to bypass a permission denial.

Queries search the full eligible pool and return bounded results on demand; the prompt no longer
lists up to 20 unloaded entries on every request. Hints are data, never permissions or instructions.
Provider-owned prompt sections are not overwritten, and literal braces are not interpolated by OPS.

The pool excludes disallowed built-ins, tools already resident in the current mode, mutating
built-ins in read-only mode, inactive/uninstalled providers, providers outside the operator's
allowed list, disabled providers and providers that are unavailable or hidden for this agent.
Native directory text is absent when its loader is not visible, guidance is disabled, ownership is
withdrawn, or the assembly is PTC-only. Unloading removes only this controller's tools and text.
Rendering reads the pool without spawning workers or assembling prompts recursively. Existing
presentation checks still run at lifecycle/execution boundaries; this is not a process probe.

## Provider visibility is not authorization

`registerNativeCapability()` accepts the backward-compatible optional hook:

```ts
discoverable?(agent: Agent): boolean
```

This synchronous hook must be side-effect-free and return exactly the boolean `true` to expose an
entry. `false`, `undefined`, `null`, `0`, objects, promises (including a resolved `true` or `false`),
or an exception hide the entry. If an accidental Promise rejects, OPS consumes the rejection and
still fails closed; asynchronous eligibility is not supported. `available(agent)` describes provider
readiness; `discoverable(agent)` describes directory/search visibility. Omitting `discoverable`
preserves existing readiness-based discovery. Use it to hide entries that the current agent should
not discover. A provider that needs permission-aware visibility must implement this check from its
own authoritative state; OPS cannot infer execution permissions from descriptions. Changing visibility
does not itself revoke execution authorization.

Both hooks are read again for lookup, rather than caching a discovery permission. Provider changes
must use the existing disposer and re-registration lifecycle to notify controllers and invalidate
publication; reloading gets a new selection token. The execution-only `authorize(exec)` hook is
**never called to build or search the directory**, and is rechecked with the real execution context
immediately before every provider action. Directory inclusion cannot grant authority. Providers
must enforce revocation in `authorize` even when a tool is already loaded.

## Native and PTC are different projections

`src/discovery/catalog.ts` exports the pure `nativeCatalog()` view and `NativeCatalogEntry` type;
`src/discovery/prompt.ts` exports `renderNativeDirectory()`. Their inputs are already filtered Native
candidates, and the view never registers or authorizes tools. They are **not** PTC SDK APIs.
External Native providers must not be advertised as SDK functions. PTC-only agents use their actual
`ops_load_sdk` contract and typed APIs, not `ops_discover_tools`; the Native directory is suppressed
for those agents. PTC likewise keeps only a one-line loader pointer. Its loader description lists configured raw
names (including on-demand `result`), independently of Native providers; selection and commit
recheck current authority rather than treating that configured list as authorization.

## ops-ptc and the progressive-disclosure switches

A PTC presentation never publishes the Native `ops_discover_tools` entry: that is by design, not a fault.
Ordinary `ptc` loads typed APIs through `ops_load_sdk`. `ops-ptc` starts with permitted OPS bindings plus
`ops_discover_tool` and `ops_tool_info`, and the Native directory stays suppressed. The `ops-ptc` directory is
published only while both `ops-ptc.dynamicTools` and the bundle-level `global.dynamicTools` are on; ordinary
`ptc` publishes `ops_load_sdk` under the same gate. See the OPS PTC mode section of the
[configuration reference](configuration-reference.md) for every key.

- Turning `dynamicTools` off removes the selector or loader. `ops-ptc` retains the OPS baseline. Ordinary `ptc` keeps `ops_inspect_local_file` and any
  `alwaysLoaded` API visible, and APIs already loaded in this session keep working.
- `result` is the loader's implicit selection exception (loadable even with `allowedTools: []`), but without a
  loader there is no entry point. If result references must survive the switch, put `result` in that section's
  `alwaysLoaded`.
- **Loaded APIs appear on the next turn.** `ops_load_sdk` only queues names; they are absent from the currently
  frozen SDK snapshot and become visible only after the owning session commits `step/end` and the next model step
  re-assembles. Do not call an API you just loaded in the same `run_code` — it always fails; `return` first and
  call it next turn. Prompt assembly, diagnostic assembly and registry notifications never activate queued names.
- The switch does not affect Native discovery in `standard`/`cordis`: `discovery.enabled` and each mode's
  `dynamicTools` are independent publication choices, and a PTC presentation never brings the Native directory
  back.
- The `ops-ptc` preset itself is registered at plugin runtime: disabling the `dsh-ops` row removes the preset
  together with the SDK loader. The default preset is never forced: the detail page's button sets it once, and a
  preset chosen on the settings page stays the default across restarts, remounts and the row being disabled (see
  [Presets and the default mode](presets.md)).

## Surface lock and resident tools

By default `inspect_local_file`, `stat`, `glob`, `grep`, `edit_file`, `write_file` and `result` are resident, subject to policy. Select the other ten via the directory. Use `alwaysLoaded` for extras or `disclosurePolicy: full` for all permitted bindings. Repeated output types share SDK aliases; wire schemas are unchanged. The directory omits resident bindings and their aliases. Set `residentTools: false` with discovery enabled for on-demand loading.

With no `toolIndexFile`, the bundled directory controls OPS executors only. Other plugins and
MCP servers keep their ordinary host bindings, including tools registered mid-session. These
bindings can add schema tokens to each step and remain subject to all host restrictions.

Setting `toolIndexFile` opts into a compact, catalog-only profile. The lock stays in place even
if the configured file cannot be loaded. In this mode:

- **Mechanism.** The host offers one restriction per scoped context: `tools.restrict({ deny })`.
  A step's inherited tools are intersected with every restriction in the scope chain, and
  `tools.view(scope).restrictableNames` reports the names a restriction can address. The lock
  installs one `deny` list, recomputes it on each step boundary, whenever a selection changes and
  whenever the host announces a registry change (`tools/change`), and re-installs it only when the
  list changed. The registry signal matters: a deny list can only name the tools it can see, so a
  plugin or MCP server that connects mid-session would otherwise stay visible until the next step.
  Each install logs the hidden names once, so a tool that disappears is diagnosable instead of
  silent.
- **Exceptions.** OPS tools, skills, the delegation and model-discovery tools (`subagent`, `subagent_fork`, `list_agents`, `send_message`, `wait_agent`, `list_subagent_models`), restored official capability tools (`job_output`, `job_list`, `job_kill`, `schedule_create`, `schedule_list`, `schedule_view`, `schedule_edit`, `web_search`, `web_fetch`, `document_convert`, `document_recalculate`, `document_render`, `plugin_manager`, `read_image`), `create_goal`, `get_goal`, `update_goal`, `todo_write`, `present`, `exit_plan_mode` and selected host targets stay visible. Inherited `read`, `write`, `edit`, `glob`, `grep` and `apply_patch` lose their default exemption. With discovery off, unrelated profile tools remain visible.
- **A third-party plugin needs a catalog entry.** Its tool is another plugin's registration, so it
  is neither `ops_` nor official: it stays hidden until an entry describes it and the model
  selects it. The host-visible snapshot is refreshed from the scoped view; a catalogued MCP or
  plugin tool that registers mid-session can also be selected. Host tools matching an
  `ignoredHostTools` prefix stay hidden even when a catalog entry or group prefix would otherwise
  cover them. Unavailable entries do not count against the search result limit.
- **What it can lock.** Only inherited names are restrictable. `run_code` is registered in the
  agent's own layer, so it is exempt, and the lock never names it in `deny`.
- **Failure degrades.** A host without a usable `restrict`/`view`, a refused filter or a failed
  view read installs nothing and logs one warning; the row keeps publishing rather than failing
  activation. Disposing the entry lifts the filter and restores the profile surface.

## Host entries in a version 2 catalog

A version 2 catalog may name a tool another plugin registered instead of one of this package's
executors:

```json
{
  "version": 2,
  "tools": [
    { "id": "webctl", "name": "Browser tools", "description": "Fetch and search web pages.", "kind": "host", "target": "webctl_tools" }
  ]
}
```

- `kind: "host"` marks a host entry; a missing `kind` means `executor`. `target` is then required
  and must be a host tool name — `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$` — and must not be `run_code`
  (the PTC transport) or start with `ops_` (this package's reserved prefix). `executor` is
  forbidden on a host entry, as `target` is forbidden on an executor entry.
- A host entry mounts no definition of its own: selecting it is equivalent to lifting the lock for
  that name. `ops_discover_tool` lists it like any other entry and a search match carries the target
  in its `executor` field; the selection records the target in the scope's mounted set and refreshes
  the lock, so the next model step publishes the host's own schema and execution authority stays
  with the host. Only the mount list holds the name: until the model selects the entry the target
  contributes nothing to the keep list, so the lock keeps hiding it while the directory line is the
  one thing the model can read about it.
- `ops_tool_info` answers the description the scope actually publishes, read from the live tool
  registry, and falls back to the catalog line while the name is not registered.
- Admission follows the live host-visible snapshot: `knownHosts` records names visible to this
  scope when the catalog lock first takes effect (minus `run_code`), and new inherited names are
  checked for visibility in this scope before the lock updates. A catalog cannot invent
  registrations or bypass host restrictions. Observing an inherited tool unregister clears pending
  and active selections for flat entries and group members; select it again after reconnection
  unless it is explicitly pinned.

## Prefix groups in a version 3 catalog

A version 3 catalog keeps the flat `tools` array and may add `groups`. A group is only a
discovery entry, never a tool: it folds currently available host tools whose names start with one of
its literal prefixes.

```json
{
  "version": 3,
  "tools": [
    { "id": "webctl", "name": "Web fetch", "description": "Fetch one web page.", "kind": "host", "target": "webctl_tools" }
  ],
  "groups": [
    { "id": "rea-binary", "name": "REA binary analysis", "description": "Inspect, trace and annotate binaries.", "prefixes": ["mcp__rea__binary_"] }
  ]
}
```

- **Validation.** Group ids share the tools+groups id namespace and use the same id grammar; group
  `name`/`description` use the same 80/96-character single-line printable rules. `prefixes` is a
  non-empty array of literal host-tool name prefixes (`^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`, never
  `run_code` or `ops_`-prefixed, at most 64 characters each). Empty, invalid, duplicate, mutually
  prefixed or cross-group-overlapping prefixes are rejected, as is any prefix matching the `target`
  of a flat host entry; flat executor entries are unaffected and matching is literal `startsWith`.
  Versions 1 and 2 cannot carry `groups`. The 256-entry cap counts flat entries plus group entries;
  runtime-derived members do not consume slots. Any violation rejects the whole user document and
  the mount degrades to the bundled catalog with a warning, as before.
- **Rendering.** Flat entries still render as `- <id>: <name> — <description>` and remain subject
  to host visibility and policy. Each group adds one row `- <group-id>: <group-name> — <group-description>`;
  the directory never lists member names. A valid group row is always shown, even when it currently
  has no available members. Group entries are not added to the tool definitions.
- **Live membership.** For each agent scope, members are the host-visible tools whose names match
  the group's prefixes. OPS-owned `ops_*` names, the `run_code` transport, fixed official tools
  from `LOCK_ALWAYS_VISIBLE` / `LOCK_CORE_OFFICIAL_TOOLS` / `LOCK_RESTORED_OFFICIAL_TOOLS`
  (such as `subagent`, `create_goal`, `read_image` or the restored jobs, schedule, web, document
  and plugin-manager tools), `pinnedHostTools` targets and tools matching `ignoredHostTools`
  prefixes are excluded. Member names and descriptions come from the host's live definitions, never from
  guessed entries. A host tool registered mid-session joins a matching group on the next refresh,
  and a removed or host-hidden tool disappears from search and selection; its pending or active
  selection is cleared and the surface lock refreshes while the group itself stays listed.
- **Search and selection.** `ops_discover_tool` searches flat entries, group entries and live
  members in one ranked pool under the existing `limit`; unavailable entries and members never
  consume a slot. A group result carries `kind: "group"`, `id`, `name`, `description`, `prefixes`
  and the current available `memberCount`. A member result carries its synthetic selection key as
  `id`: `@<group-id>/<host-target>` (at most 80 characters, outside the catalog id grammar and
  never written to the file), plus `name`, bounded live `description`, `executor`, `groupId` and
  matching `prefix`. A group keyword also matches its members' inherited search text, so one
  search can return both the group row and concrete members. Selecting a group id is refused and
  mounts nothing; selecting `id:@<group-id>/<target>` commits that exact host target through the
  same pending/selected lifecycle, surface lock keep list and next-step visibility as a flat host
  entry. Siblings are never mounted. Flat/common entries remain behind the lock and still require
  explicit selection; grouping never makes them resident.
- **Info and hot reload.** `ops_tool_info` accepts a group id (returns `kind: "group"`, name,
  description, prefixes and current `memberCount`, read-only) and a member key (returns the live
  host definition description); a missing or hidden member answers the usual unavailable error.
  On `catalog-saved`, groups and flat entries reload together: selections whose group/prefix no
  longer matches the member are cleared, surviving selections recompute visibility, and group row
  changes emit the usual tool-change refresh. A pinned target is excluded from all groups at
  runtime even if its name matches a prefix; unpinning returns it to the matching group. An ignored
  target is hidden and excluded from groups even if its name matches a group prefix.

Groups add no tool definitions. Each group contributes one directory row, not the names or schemas of its
members, and members stay behind the surface lock until selected; prompt growth is therefore bounded
by one row per group regardless of member count. The `ops_discover_tool` and `ops_tool_info` result
schemas gain the `group` and `group-member` kinds plus the `prefixes`, `memberCount`, `groupId` and
`prefix` fields; `ops_discover_tool`'s query and limit parameters are unchanged.

## User catalog entries in the prompt (trust policy B)

A user catalog under DSH home is writable by anything that can write that directory. Its entries
are still listed in the prompt directory, because a capability the model cannot see is one it
cannot select; three gates keep the line from becoming an instruction channel:

1. **Parse gate.** Every document goes through `parseCatalog()`. `name` and `description` must be
   one line of printable text without leading or trailing whitespace — control (`Cc`), format
   (`Cf`, including zero-width and bidi), line- and paragraph-separator (`Zl`, `Zp`) characters are
   rejected — with `name` at most 80 and `description` at most 96 characters; an id must match
   `^[a-z][a-z0-9._-]{0,63}$`. Any violation rejects the whole document; nothing is accepted
   partially.
2. **Render gate.** An admitted entry becomes exactly one line, `- <id>: <name> — <description>`,
   inside `### Available tools`. Nothing else is read from the document: no arguments, no schema,
   no prompt text, no interpolation. The line is data, and the parse gate is what keeps it from
   forging a second line or a heading.
3. **Live-description gate.** `ops_tool_info` reports the description the scope actually publishes
   — from the host registry for a host entry, from the mounted definition for an executor entry —
   and only for an entry the current scope admits.

The `ops_` prefix belongs to this package: public names come from `publicToolName()`, a catalog
cannot address that namespace, and a `kind: "host"` target with the prefix is rejected. User and
third-party plugins therefore must not name their tools `ops_*`; such a tool can neither be
catalogued nor reached through the directory. The `source` tag (`ops` for the bundled catalog,
`user` for the appended file) still records where an entry came from, but it no longer decides
prompt admission — the parse gate does.

## Organize tools in OPS PTC

A blank, active OPS PTC conversation suggests additions and tracked description or parameter changes. **Skip this session**, Escape and closing the draft dismiss it for this conversation. Outstanding changes reappear in the next conversation. Legacy entries without revision metadata are preserved.

Review the model and draft. **Send and apply** shares the names and short descriptions for one batch. Whole sources are combined as close to 50 tools as possible. When plugin metadata is missing, OPS uses an MCP namespace or a labeled name-prefix estimate. The model can only submit labels for validation. It has no shell, sandbox or file tools. OPS backs up an existing catalog, merges accepted entries, and sets `toolIndexFile` if needed. Enabling the catalog can hide unlisted tools.

If a single source exceeds 64 entries or cannot fit, each send handles at most 50 entries from it. A whole source of 51–64 that fits gets one batch. Updates reuse slots. The card shows collected and unlisted tools, free slots, overflow and the last check for the unchanged catalog. It stops at 256 entries (flat entries plus groups); make room before adding more. No automatic follow-up call.

The inventory scan itself is read-only. Entries marked **Not listed by the host** can be removed with **Remove N unlisted tools**, which is available even when there is no new batch. Cleanup removes only cataloged `kind: "host"` entries whose targets the live registry no longer lists; locked tools the organizer never offers and Team task tools whose services load with the board are kept, because their absence from this snapshot is not an uninstall. It calls no model, backs up the previous catalog, keeps every other entry and its revision metadata, and refreshes active sessions after the save. The same button is available beside a pending AI batch.

The card and batch summaries also show the current number of existing groups. OPS checks next-step bindings in an isolated PTC scope without running the tools. Conditional tools such as Team tasks may remain unverified. Retry failed items or send the next batch explicitly. To confirm a particular session, inspect `ops_tool_info`, select its ID with `ops_discover_tool`, then check the binding on the next step.

Selection lifts the OPS restriction. The host still evaluates availability at each step. Team task tools require Team mode in the root session.

Selections persist for the session: a completed user turn no longer releases dynamic tools that received no call in that turn, so the visible surface and SDK stay stable across turns instead of forcing a full SDK replacement on every release and reselection. Resident tools and other sessions are unaffected. The catalog stays on disk.

The prompt lists equal IDs and labels once. Both PTC modes share identical OPS output types in the SDK. Runtime schemas and other plugins’ declarations stay unchanged.

Resident declarations increase first-step SDK size. Calling a resident tool does not change those declarations. Selecting additional tools or changing authority may update the SDK. Prefix reuse depends on how the provider serializes later system messages.

The first save checks bindings in an isolated scope and rechecks the file before configuring the row. A failed activation is not reported as a successful mount. Every model request uses a fresh routing ID, not a chat session.

## Always-visible host whitelist

**Pin always-visible tools**, beside **Organize tools** on the detail page, edits `pinnedHostTools` without a model call or a catalog write. It lists only `kind: "host"` entries in the active `ops-ptc` catalog. A save sends exact host `target` names, and the host accepts only targets already in the catalog or pins that were already configured. A pin lets the tool bypass model selection, but an explicit `toolIndexFile`, an enabled `ops-ptc` row and effective `residentTools` and `dynamicTools` switches remain required; the host still evaluates execution authority on every step. Existing pins whose entry left the catalog are shown as ineffective and can be cleared, but cannot be added back from this card. A catalog change or a change to pin-affecting configuration during editing rejects the save and requires reopening the whitelist. Rows still using the legacy `lean-ptc` section must be migrated to `ops-ptc` before pins can be saved.

## Legacy catalog wizard

**Generate catalog** rebuilds the whole `ops-ptc` catalog as a layered version 3 document. The `ops-ptc` row must be enabled with dynamic tools on; a row with no `toolIndexFile` uses `ops-tools.user.json` and gets that setting written when the catalog is saved.

Open **Legacy catalog wizard** to list models. Live refresh below applies to wizard saves, not external edits. Resident tools and their aliases stay out of the directory for both existing and new agents.

- **Generate a layered catalog.** Choose a host-provided model and click **Generate catalog**. The selected model receives tool metadata and 30-day usage summaries from local sessions (calls, session counts and last use), not messages, arguments or results. OPS first asks the model for flat names and descriptions in batches over the live host tools (excluding always-visible official tools and `ignoredHostTools` matches), retrying rejected label rows once while keeping the old labels for tools that still fail. It then asks for one whole-catalog layout decision that partitions the labeled tools into flat entries and up to 64 prefix groups, with one repair request for an invalid layout answer. `pinnedHostTools` targets remain flat entries, and existing user `executor` entries and unrelated top-level document metadata are preserved. The generated document is version 3; the configured entry cap (256 by default) counts flat entries plus groups, and every group prefix must match live host tools without overlapping flat entries or other groups.
- **Direct write and backup.** Generation no longer has the 20-tool limit, the preview/merge/replace review, or binding verification. When the catalog changes, OPS verifies a timestamped sibling backup of an existing file before atomically replacing the catalog and emitting `catalog-saved`; version snapshots stay under `$DSH_HOME/dsh-ops/catalog-versions`. The result summary appends the saved group count; the card and batch summaries continue to show the current group count. No valid label, an invalid layout after repair, a model failure or a catalog/tool change during the model calls writes nothing.
- **When changes take effect.** Once the atomic write, read-back validation and configuration succeed, active `ops-ptc` sessions using the file refresh search and tool info immediately. The next step shows the new directory. Selections survive only when ID, kind and target still match. The same permissions and next-step activation rule still apply. The wizard reports configuration failures; a row whose `toolIndexFile` could not be configured is reported as a failure even though the document was written.
- **What it writes.** A complete version 3 document whose generated host entries are `{ id, name, description, kind: "host", target }` and whose groups are `{ id, name, description, prefixes }`. IDs are derived deterministically from the target or group and never shadow a bundled catalog ID; generated text must pass `isCatalogText`, `isIndexedToolId` and `isHostToolPrefix` from `src/ptc/tool-index.ts`, and the whole document must pass `parseCatalog()` and `validateToolIndexCombination()`. Invalid generated rows are not written.
- **Where it writes.** `$DSH_HOME/<toolIndexFile>`, resolved and checked exactly like the reader's path (relative, no `..`, inside the home), then written atomically — temporary sibling, rename, and a read-back through `parseCatalog()`. A row with no `toolIndexFile` gets `ops-tools.user.json` configured when the catalog is saved. A row whose configuration cannot be parsed refuses before any model call, because the reader would reject that row too.
- **What it remembers.** The last successful route, in `$DSH_HOME/dsh-ops/wizard.json`. The dropdown preselects it; catalog history and backup records live in `$DSH_HOME/dsh-ops/catalog-state.json` and `catalog-versions/`.
- **What it refuses.** A second run while one is in flight; a parent directory that resolves outside the home through a symlink; an existing catalog path that is not a regular file; and any stale write when the catalog or live tool set changed during a model call. Residual risk, stated rather than hidden: Node offers no `openat`-style write, so a process that swaps a directory for a symlink between the containment check and the rename is not excluded outright. The write re-resolves the directory immediately before the rename to narrow that window, and the trust boundary is the operator's own DSH home — the reader makes the same assumption.
- **What it never does.** Change the profile's default model, enable a row, or automatically retry a transient model error. Refused generated rows are reported, not repaired.

## Focused verification

```console
npm run build
node test/run.mjs discovery-catalog settings-wizard settings-legacy-wizard-ui settings-runtime catalog-model catalog-layout catalog-planner catalog-store catalog-maintainer catalog-recovery ptc-directory tool-index wizard-parse
```

The suite uses real Cordis scopes, system-prompt assembly and tool dispatch, with no native worker
execution. It checks pre-load loader pointers, next-step activation, no matches, provider visibility and
readiness, permission downgrade, execution authorization/revocation, two agents, provider reload,
PTC-only suppression, cancellation, unload and stable repeated assembly. Native execution and the
full cross-platform release gate remain separate checks.