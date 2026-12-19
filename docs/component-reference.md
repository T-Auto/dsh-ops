# Component reference
What the single `dsh-ops` row publishes for built-in and explicit consumers, with parameters and permission requirements.
---

## Components at a glance

Third-party presets should use [`dsh-ops/integration`](integration-api.md) rather than mounting
one of the five built-in identities. It adds independently configured tools and `ops_status`
diagnostics, while external Native plugins may use the [provider contract](external-provider.md).

| Row `name` | Description | Default | Published tools |
| --- | --- | --- | --- |
| `dsh-ops` | Single-row bundle: built-in Standard/Cordis Native tools, PTC typed APIs, Minimal dynamic surface, and optional custom consumers | On | Depends on the selected preset and presentation |
| `dsh-ops/panel` | Legacy entry retained for old profiles; use `panel.enabled` in the merged row | Off | None; see the [configuration reference](configuration-reference.md) |
| `dsh-ops/tui` | Legacy entry retained for old profiles; use `tui.enabled` in the merged row | Off | None; see the [sidebar guide](tui-panel.md) |
| `dsh-ops/mode-ops-ptc` | Legacy mode row retained for old profiles; use the merged row's `ops-ptc` section | On (inert and warns under the merged bundle) | Typed PTC APIs for `ops-ptc` sessions only; publishes nothing under the merged bundle |

The `dsh-ops` row owns built-in and explicitly configured consumer plans. Native discovery and the PTC SDK loader are independent publication choices; file replacement and host-shell hiding are independent masks. Legacy entries remain only so old profiles can load; new configuration belongs to the single row. The former
`dsh-ops/shell`, `dsh-ops/file`, `dsh-ops/ptc` and `dsh-ops/hide-official` modules remain as
unsupported legacy exports for old profiles and are not part of the bundle.

The plugin registers `ops-ptc` at runtime. It starts with permitted resident tools, a directory for additional tools when dynamic loading is on, and step-specific system guidance by default. The legacy `dsh-ops/mode-ops-ptc` row only warns under the merged bundle; use the `ops-ptc` section instead. See [Presets and the default mode](presets.md).

The former `dsh-ops/background` component (FastCtx background jobs: `ops_run`, `ops_run_background`, `ops_job_output`, `ops_job_list`, `ops_job_kill`) has been removed. A profile row that still names it loads as a no-op: it accepts any config, publishes nothing, and logs one warning that the row can be deleted.

---

## Tool summary

The shared catalogue has 20 entries. The generated PTC SDK contains 18 APIs: 15 file/document tools plus batch, result and load_sdk; bash and discover_tools belong to other entry points. Catalogue membership does not mean residency or permission. Fresh PTC pools follow the implemented catalogue; saved explicit pools remain authoritative. Document tools load on demand.

| Tool | Purpose | Full-access requirement |
| --- | --- | --- |
| `ops_read_files` | Bounded UTF-8 ranges from 1-32 files | No command permission gate¹ |
| `ops_inspect_local_file` | Bounded UTF-8 text lines and hex | No command permission gate¹ |
| `ops_grep` | Rust regex search, multiple file filters, counts/summaries | No command permission gate¹ |
| `ops_glob` | List immediate entries or search with patterns and exclusions | No command permission gate¹ |
| `ops_replace` | Mechanical cross-file literal replacement; use host edit for precise changes | No command permission gate¹ |
| `ops_write_file` / `ops_edit_file` | File writes and atomic edits within one file, retaining revision/CAS | Writes follow current authority¹ |
| `ops_diff` / `ops_stat` | Compare text and inspect metadata | No command permission gate¹ |
| `ops_copy` / `ops_move` / `ops_remove` | Fixed file operations | Writes follow current authority¹ |
| `ops_read_table` / `ops_read_docx` / `ops_read_pdf` | Bounded CSV/TSV, DOCX and restricted PDF readers; see below | No command permission gate¹ |
| `ops_bash` | Preferred general bash command executor; `command` for short commands, `script_path` for long scripts | Confined in restricted modes; matched Windows x64 private IPC runtime |
| `ops_batch` | Preflight and execute copy / move / remove with audit and recovery | See the PTC notes |
| `ops_result` | Bounded result references: put, page, release | See the PTC notes |
| `ops_load_sdk` | Load 1-5 named PTC APIs for the next model step; no file operation runs | PTC-only |
| Host `pwsh` | Windows-native operations using the host-selected PowerShell | Host policy |

¹ **Fixed file operations use a trusted-operation policy fence, matching DSH fs-sandbox, not arbitrary-code isolation.** OS-readable paths are readable in all modes subject to the credential fence and current scoped authority; read-only rejects replacement, including its dry run; workspace-write permits writes under the workspace and this session's private temporary directory, and full access adds no write fence. The fixed Rust worker uses host subprocess governance plus no-follow traversal, budgets and CAS. Bash/run_code still require OS confinement; no unconfined fallback exists. On Windows, a workspace whose DACL already grants the effective WRITE_OWNER prerequisite is used as-is whatever its owner; otherwise preparation adds a directory-only WRITE_OWNER ACE, with DACL backups, only when the current user owns the root; no recursive ACL edits or ownership changes (#651). That preparation runs the package's own script as the current user before sandbox confinement applies, only in workspace-write, with `-ExecutionPolicy Bypass` (Group Policy still wins).

---

## Preset modes — file tools

Standard and Cordis publish the resident OPS file surface: `ops_inspect_local_file`, `ops_glob`
and `ops_grep`. Load `ops_read_files` and `ops_result` through discovery when needed. The Minimal preset publishes
no resident file tool; its sessions receive the dynamic-loading entry and activate advanced contracts
through [tool discovery](discovery.md). PTC mode exposes the same capabilities through the typed SDK.
Routing lists only the tools currently published in that scope.

Relative paths use the agent’s live DSH `workingDirectory`. In DSH 0.2.3-alpha.2, new in-process children inherit the parent’s current directory unless the host sets one. Shell `workdir` applies to one call. OPS does not accept model-selected workspace roots. DSH can restore the original project when a directory disappears; a replacement at the same path may be a different project. Check the active workspace before resuming edits. Host sandbox policy still applies.

`ops_read_files` takes a `files` array of paths with independent 1-based offsets and limits; single-file operations take `path`. The Native reference pager accepts the original reference `root`. No file tool accepts `workspace`, `cwd` or `file_path` aliases. Text tools are UTF-8 first; document tools use their own bounded format/encoding contracts. glob and grep do not traverse symlinks, junctions, reparse points, or `.git`; dot-prefixed entries are hidden by default.

When the host provides its `fs` service, `ops_inspect_local_file` reads and real `ops_replace` writes are recorded in the host's read-before-edit table (`fs/observed`) exactly like host `read`/`edit`: a file read with ops can be edited with host `edit` directly, and an ops write does not make the host's earlier read look like an external change. `ops_grep`, `ops_glob` and `dryRun` record nothing.

### `ops_inspect_local_file`

Read bounded UTF-8 text lines, or a hex view of one path. Directories are rejected — use `ops_glob` or `ops_grep` instead.

Native emits a file header, numbered escaped source lines and revision/continuation notices. PTC retains canonical typed records. Backslashes, controls and Unicode line separators are reversibly escaped; source text cannot forge extra rows. Worker byte limits and long-line continuation remain explicit. See [Native range rendering](native-ranges.md). Rendered bytes are not measured tokens.

| Parameter | Type | Notes |
| --- | --- | --- |
| `path` | string | Resolved against the DSH session cwd |
| `offset` | integer ≥ 0 | 1-based line/hex row, default 1; legacy 0 also reads the first unit |
| `limit` | integer 1–10000 | Maximum lines returned |
| `encoding` | `utf-8` | Encoding |
| `view` | `text` \| `hex` | View mode |
| `joined` | boolean | PTC text only, default `false`; also supported on `ops_read_files`. See [result contracts](ptc-outcomes.md). |

### `ops_glob`

**Browse one level.** `ops_glob({})` lists the current directory; `ops_glob({path:"src"})` lists only the children of `src`, including empty directories. When both `pattern` and `outputMode` are omitted, results are names such as `main.ts` and `lib/`, relative to the listed directory. Setting `outputMode` to `paths` or `details` returns full paths; browsing with `details` also reports `kind`.

Pages default to 100 entries. Without `pattern`, a page can end earlier at a whole entry to fit about 20,000 JSON characters in `items` or a smaller byte budget. Check `scanComplete`, `pageComplete` and `nextOffset`: a complete page need not be the last. After a complete scan, reuse `data.continuation` with unchanged query options; omit `offset` or use `nextOffset`. A changed query or directory listing can invalidate the cursor (`SEARCH_STALE`); restart the query. Narrow incomplete scans.

**Search explicitly.** `pattern: ["*"]` returns full paths of immediate files by default, not a directory listing. `pattern` is an **array** of globs matched segment by segment against paths relative to `path` (ASCII case-insensitive), e.g. `["**/*.md","!vendor/**"]`: `*.md` matches the top level only and `**/*.md` any depth; a `!` prefix excludes, and at least one positive entry is required. An empty array, `null` or a bare string is rejected; there is no `include` field.

Each segment accepts this syntax, ASCII and case-insensitive like the literal comparison it extends:

| Syntax | Meaning |
| --- | --- |
| `*` | Any run of bytes within one segment |
| `?` | Exactly one byte |
| `[abc]`, `[a-z]` | One byte from the set or the range; a leading `]` is a member (`[]]`), and `[!abc]` or `[^abc]` negates the class |
| `\` | The next byte literally: `\{`, `\}`, `\,`, `\[`, `\]`, `\*`, `\?`, `\\` |
| `{a,b}` | Alternation: branches nest, may contain any of the syntax above, and may contain `/`; `{a}` is the group `a` rather than the text `{a}`; `{a,}` admits the empty branch |

`?` and each character class consume exactly one **byte**, not one character, so a non-ASCII name needs `*`. Braces, brackets and a backslash used to be literal bytes: a pattern that meant the text `{a}` now has to say `\{a\}`.

A pattern that cannot be parsed is refused **before anything is walked**, as `INVALID_ARGUMENT` naming the field and the index (`pattern[0]`, `glob[1]`): an unclosed `{` or `[`, an inverted range such as `[z-a]`, an entry ending with `\`, an entry that expands past 256 alternatives, or a request that expands past 512. `nextAction` says to escape the byte or to split the entry into separate array items. A call never reports `matchedTotal: 0` for a pattern it could not read.

`outputMode: "details"` adds `bytes` (the on-disk size) and `modified`, a real modification time in **milliseconds since the Unix epoch** — the same quantity and unit `ops_stat` reports as `modifiedMs`, and `null` when the filesystem cannot report one. `sort: "modified"` orders newest first and is stable: equal timestamps keep the walk's path order. `sort: "path"` and an omitted `sort` both keep that walk order.

Dot-prefixed directories (`.github`, `.vscode`, `.config`) are pruned by default, and the pruning happens before any pattern is matched, so naming one in `pattern` cannot bring it back. Set `includeHidden: true` to traverse them. The switch lifts **only** that rule:

- `node_modules`, `target`, `.venv` and `.git` stay pruned, as do symlinks, junctions and reparse points.
- The plugin's own `.dsh-ops` sidecars — the store directory, the `.dsh-ops-update-<sha256>.lock` update lock and the `.<name>.dsh-ops-<uuid>` atomic-write temporary — stay invisible under every setting. The lock guards concurrent writes and the temporary holds bytes that are not yet committed, so neither a directory-wide rewrite nor a search may reach them. These are matched as whole names rather than a prefix, which is why caller content such as `.dsh-ops-backup/` or `.dsh-ops.json` keeps working.
- A caller-supplied `!` exclusion still wins.
- Scan budgets, credential denials and the no-follow rule are unchanged.

`includeHidden` also declines the index for that call and takes the live walk: an index built with dot directories pruned cannot answer a question about them, and teaching it a second policy would make two answers disagree. Change the flag between pages and the older continuation is rejected with `SEARCH_STALE` — the flag is part of the cursor's binding.

| Parameter | Type | Notes |
| --- | --- | --- |
| `path` | string | Search root |
| `pattern` | string[] (optional, ≥1) | Omit to browse one level |
| `kind` | `file` \| `directory` \| `all` | Defaults to `all` when browsing, `file` with a pattern |
| `outputMode` | `paths` \| `details` | Output shape |
| `sort` | `path` \| `modified` | Ordering |
| `offset` | integer | Paging start |
| `limit` | integer 1–10000 | Maximum entries; default 100 |
| `continuation` | string | Opaque search cursor from a complete scan |
| `includeHidden` | boolean | Traverse dot-prefixed directories; default `false` |

### `ops_grep`

Search UTF-8 files below `path` with Rust regex, bounded output, paging and optional line context. `pattern` is **one** regex string; filter files with `glob`, an array in the same syntax as `ops_glob`. **There is no `include` field.** `glob` may contain only exclusions ("everything except"); when `path` is a single file, `glob` is ignored.

`includeHidden` behaves exactly as it does in `ops_glob` — same default, same scope, same `.dsh-ops` and reserved-tree exclusions — so the two tools cannot disagree about which files exist. Naming a dot directory in `glob` does not substitute for it: the walk prunes before matching.

Use `summary` for aggregate file/match totals, `count` for per-file counts, `content` for matching text (default), or `definitions` for only the lines where the matched identifier is declared: function, method, class/interface/type, variable and macro positions, including function-valued declarations. The classification is lexical — it recognises declaration keywords, modifiers and line shape, skips comment and string bodies, and is not a parser, so a miss does not prove absence; use `content` for the exhaustive set. `definitions` searches individual lines only, so `multiline`, `beforeContext` and `afterContext` are rejected. On a complete scan, `matched` counts every matching line the walk saw and `total` counts the returned declaration lines, so `matched - total` is the reference count it did not return; each item adds `kind`. Each item page defaults to 100 entries. By default (`exactTotal: true`), each call scans candidates to count global totals while materializing only the requested window. Set `exactTotal: false` for a first-prefix query that stops at `offset + limit` matching rows; content stops within a file, while count/file modes finish that file so per-file counts remain exact. An early stop reports `scanComplete: false`, `truncatedBy: row-limit` and `matchedObserved` as a lower bound, with no `matchedTotal`, `total` or stable continuation. Start a fresh exact query for complete totals. Summary mode and requests with a continuation always scan fully.

Follow a returned continuation for stable remaining pages, keeping query options unchanged; incomplete scans must not be blindly retried. Non-UTF-8 and oversized files are coverage gaps counted in `skippedFiles`, so they prevent exact totals even when `failed` is zero. Invalid UTF-8 can contain matching ASCII bytes or other encoded text; skipping it does not establish absence. Filter out unwanted files explicitly with `glob`. Read failures also increment `failed`. Traversal/file-size bounds still apply, and repeated pages rescan rather than use a persistent cursor.

| Parameter | Type | Notes |
| --- | --- | --- |
| `pattern` | string (required) | Rust regex |
| `path` | string | Search root |
| `glob` | string[] | Restrict files |
| `outputMode` | `files_with_matches` \| `content` \| `count` \| `summary` \| `definitions` | Output shape; `definitions` returns declaration lines only (lexical, no multiline/context) |
| `caseInsensitive` | boolean | Ignore case |
| `includeHidden` | boolean | Traverse dot-prefixed directories; default `false` |
| `lineNumbers` | boolean | Show line numbers |
| `beforeContext` / `afterContext` | integer ≤ 32 | Context lines |
| `multiline` | boolean | Multi-line matching |
| `exactTotal` | boolean | Default true; false permits a bounded prefix with lower-bound totals; summary/continuation still scan fully |
| `offset` / `limit` | integer ≥ 0 / integer 1–10000 | 0-based offset (default 0); limit default 100 |

### `ops_replace`

Perform a deterministic UTF-8 replacement under `path`. `pattern` is **literal text, not a regex**; `glob` works as in `ops_grep`. `dryRun` observes only; writes use revision checks and atomic replacement. Read-only sessions are rejected.

Each proposed file is limited to **32 MiB of UTF-8 bytes**, including in `dryRun`. The complete plan is checked with overflow-safe arithmetic before replacement content is constructed or any file is published. If any file would exceed the bound, the whole call returns `OUTPUT_LIMIT` with no file changes; narrow `path`/`glob` or reduce the replacement size. `maxReplacements` remains a separate match-count ceiling, not a truncation setting.

Cooperating writers serialise on a hidden update-lock sidecar beside each target (`.dsh-ops-update-<sha256 of the lowercased name>.lock`). It is created before the target is read and removed by the writer that holds it, so a refused call leaves nothing behind; see [Update-lock sidecars](native-ptc.md#update-lock-sidecars) for the binding rule that makes removal safe and for the one residue a killed writer can leave.

| Parameter | Type | Notes |
| --- | --- | --- |
| `pattern` | string (required) | Literal text |
| `replacement` | string (required) | Replacement text |
| `path` | string | Operation root |
| `glob` | string[] | Restrict files |
| `maxReplacements` | integer 1–100000 | Hard replacement limit |
| `dryRun` | boolean | Never writes |

### Document readers

`ops_read_table` reads CSV/TSV string cells (UTF-8 by default, with explicit UTF-16LE/BE support). `ops_read_docx` reads DOCX main-body paragraphs and table coordinates, not legacy binary DOC. Both default to offset 1 and limit 200 (maximum 1000), with a 32 MiB input bound. `ops_read_pdf` handles only PDF 1.3–1.7 classic xref and standard Type 1 font text, up to 16 MiB/32 pages; offset defaults to 1 and limit to 10 (maximum 32). It excludes OCR, embedded fonts and modern object/xref streams.

Each reader separates scan, page, display and reference-capture completeness. A later error may retain safe preceding complete records, but cannot produce a false full total or revision; an offset cannot bypass a physical scan gap. See [native kernel contracts](native-kernel.md) for all format bounds, encoding rules and recovery guidance.

### Results and errors

- **File tools, `ops_batch` and `ops_result` return failures as values.** PTC Outcomes use completed or partial data, or rejected/conflict/error/unknown with an error code, effect state and retry policy. Batch plan/run states remain in typed data. A try/catch alone misses returned failures; check status and coverage before data. Native projects the same facts into text.
- **`ops_bash`** returns host-compatible `foreground`, `background` or `promoted` values. Failures, including invalid arguments and unavailable executors, return values rather than throwing. A foreground failure retains the string `error` plus structured `failure` code, effect state and retry policy. Effects after launch can be unknown; do not replay automatically. Collect background output through host job tools.
- Host tools (`read` / `write` / `edit` / `pwsh` …) throw `ToolCallError` on failure.

---

## PTC mode — native batches and result references

The `dsh-ops/mode-ptc` row is on by default and publishes these tools only in sessions composed from
the PTC preset. Its host row switch preserves explicit disablement and its configured pool. The merged
row describes it with the `ptc` section. Unlike the ordinary SDK loader, `ops-ptc` uses a directory for additional tools. See the [configuration reference](configuration-reference.md).

In `ops-ptc`, `ops_remove` is resident by default only when allowed by the tool pool and current permissions. It requires `path` and the observed `expectedRevision` and unlinks one regular file without trash. No directories, links or recursion. Read-only scopes cannot remove files.

### `ops_batch`

Preflight and verify copy / move / remove.

| Parameter | Type | Notes |
| --- | --- | --- |
| `action` | `plan` \| `run` \| `resume` (required) | Action |
| `root` | string | Defaults to session cwd; when supplied it must be an absolute path (a relative root is rejected at preflight with `INVALID_ARGUMENT`) |
| `operations` | array, ≤512 items | Each item: `op` (`copy`/`move`/`remove`) + `path` + `to` |
| `operationsRef` | string | Reference a stored operation list |
| `protect` | string[], ≤128 items | Protected paths |
| `id` | string | The existing plan for `resume` |

> `action=plan` requires `operations` and creates a no-effect audit plan; execute that exact plan with `action=resume` plus `id` (**do not change it to `run`**). `action=run` requires `operations` and executes immediately. Operations use relative `/` paths, with no overwrite or link traversal. Page a plan's `detailsRef` with `ops_result`, passing the same `root` when it differs from the session workspace root (otherwise the page returns `NOT_FOUND`).

### `ops_result`

Bounded session-owned result references: PTC can put object rows; Native file tools expose page/release only for ref:// handles. Page uses top-level equals/fields and quantity/byte budgets. New references default to session lifetime (ttlMs=0), optionally up to seven days; only legacy r- snapshots use 24h expiry. Job audits are read-only and remain PTC-only. References are observations, never authority. Native and PTC default to the current session cwd; after a directory change pass the original `root`. See [paging and capture completeness](result-budgets.md#native-and-ptc-reference-pages).

| Parameter | Type | Notes |
| --- | --- | --- |
| `action` | `put` \| `page` \| `release` (required) | Action |
| `items` | object array, ≤10000 items | PTC put; whole request ≤2 MiB, snapshot ≤10 MiB |
| `ttlMs` | integer 0–604800000 | PTC put; default 0 means session lifetime |
| `root` / `id` | string | Operation root and result id |
| `offset` | integer ≥ 0 | Paging start |
| `limit` | integer 1–512 | Rows per page |
| `maxBytes` | integer 512–65536 | Byte budget per page |
| `fields` | string[], ≤32 items | Projected fields |
| `equals` | object | Top-level filter |

---

## Preset modes — terminal and shells

Routing: **toolkit → bash → host PowerShell**. Every enabled mode replaces the Windows official shell
(`pwsh`/`pwsh_persistent`) with `ops_bash` while that counterpart is visible; POSIX sessions already
run the host's own bash.

On Windows x64 the package embeds the complete official Niubash v1.5.0 portable payload (rubash and WinuxCmd plus all upstream bundled tools/licenses). Each invocation verifies the immutable source and uses a fresh verified execution copy. `dsh-ops bash-runtime install` installs this same pinned archive into DSH_HOME; `status`, `niubash` and confirmed `remove --yes` manage that copy. The settings page's **Bash executor** card switches to Niubash, picks a scanned Git Bash or accepts an absolute path, and writes `bashPath` on save; a `bashPath` naming a Niubash tree counts as the default executor. `bashPath` may explicitly select Git Bash; missing or corrupt Niubash never falls back to ambient Bash, even with `allowSystemShellFallback: true`. Restricted calls still require the host sandbox (Windows reports partial enforcement); incompatible custom MSYS is rejected. POSIX hosts execute the system Bash. PowerShell stays host-selected. This is a staged distribution choice, not a claim that rubash-only is unusable.

- `ops_bash`: the preferred general command executor. Use `command` for short commands and `script_path` for long scripts.
  Cancellation also stops pending sandbox preparation; a late preparation result cannot start the command. When cancellation races a timeout, the first cause is reported.
  Relative `workdir` paths (including `.`) resolve against the calling agent's live working directory, not the host process directory. Omitting `workdir` or passing a blank string uses that directory. `workdir` affects only this call; absolute paths remain absolute. Missing or non-directory targets are rejected before execution, with the resolved path in the error.
  On Windows, `\child` uses the session's drive; a drive-relative path such as `C:child` on a different drive must be written as an absolute path. A POSIX-style absolute path names its drive as `/d/…` (bash's own spelling for `D:\…`) and is mapped onto the Windows form before validation; a `/`-rooted path with no usable drive letter (`/`, `/tmp/x`) is refused, because Windows would read it against the host process's current drive.
- Host `pwsh`: Windows-native operations, using the host-selected PowerShell.

`ops_bash` requires a non-empty `description` and keeps the host Bash fields and result kinds: `foreground`, `background`, or `promoted`. Its default timeout is 120 seconds and the cap is 600 seconds. When the host jobs service is available, `run_in_background: true` returns a job ID immediately; a foreground timeout promotes the same running job. Use the host `job_output` and `job_kill` tools to collect or stop it. Without host jobs, the background parameter is absent and a foreground timeout stops the command. Unknown arguments return a failed foreground value before execution. The compatible string `error` remains; `failure` adds stable code, effect state and retry guidance. Invalid arguments have no command effects and require input changes. An ordinary nonzero exit keeps `status: failed` and unknown effects, but reports `failure.code: EXIT_CODE` with `retry: after-input-change`: inspect the exit code and output, then correct the command or its inputs before retrying; prior effects may remain. Timeouts, cancellation, signal termination and execution failures retain their conservative retry guidance. If job admission fails after accepting its run hook, the queued starter is cancelled and no foreground retry occurs.

`sandbox_permissions` plus `justification` can request a strictly wider mode through the host approval service. An allowed-once grant applies to that command only; rejection never executes it or changes the session mode. Authority is checked again after approval and sandbox preparation. Windows confinement reports the host provider’s actual enforcement (including `partial`); incompatible Bash runtimes fail closed.

Successful Native foreground Bash calls can show a bounded JSON summary when stdout has an intact host spill between 8 KiB and 2 MiB. It reports object keys, array lengths, limited samples and sampled error records, with the full-output path; this is explicitly lossy and does not prove the absence of application errors. The summary is used only when at least 20% smaller in bytes than the ordinary rendered result. Stderr and exit information remain visible. Malformed, oversized, unavailable or unhelpful JSON keeps the ordinary output. No command is rewritten and no second output store is created. Canonical results and nested PTC SDK values are unchanged; background output still belongs to the host job tools. Hosts without execution-prepared content projection retain ordinary rendering.

`ops_bash` supplies the host's terminal-card presentation: multiline command or script path, session-relative working directory, captured output, and recorded exit code or signal. Hosts supporting this public presentation contract can show a dedicated card without a tool-name-specific client registration; older UIs retain their generic fallback. This is captured-output presentation, not a live terminal connection. Background and promoted calls retain their job IDs; collect later output with host job tools.

`script_path` (instead of `command`), `graceMs`, and `includeDiagnostics` remain explicit OPS compatibility extensions. They do not change the host command contract or its timeout limits.

"Prefer bash as the terminal" means prompting the model to use `ops_bash` first; it **does not change the system default terminal, PATH or existing host shell tool names**. OPS never overlays the host PowerShell executor configuration. Use `dsh-ops upgrade-host-pwsh` to preview an explicit standard PowerShell 7 installation; `--yes` executes it. Restart DSH afterwards, and review any custom host `pwshPath` in host settings. Existing running commands and old provisioned copies are not removed.

The plugin renders routing guidance from what it actually published. The excerpt below is a synthesised example; in production the model sees the file and shell prompt sections separately, each rendered from its own published tools (including `ops_discover_tools`, `ops_read_files`, the document readers and the other file tools):

```
# Shell routing: bash → host PowerShell

| Task | Tool |
| --- | --- |
| Bounded UTF-8 text / hex | ops_inspect_local_file |
| Images | read_image (host) |
| Search contents | ops_grep |
| Find paths | ops_glob |
| Batch replacement; use host edit for precise edits | ops_replace |
| General commands / builds / git / pipelines / scripts — preferred command executor | ops_bash |
| Windows-native cmdlets / registry / services only | pwsh (host PowerShell) |
```

---

## Compatibility mode — official tools stay visible

Standard and Cordis replace the official `read`, `glob` and `grep` with these reviewed read/search
workflows; every enabled mode replaces the Windows official shell. Their names, arguments and results
differ from the host tools; calls are never translated or forwarded under an official name. The
`run_code` transport itself is never masked or gated. The replacement table covers `read`, `glob` and
`grep` only — `write`, `edit` and `read_image` are never in it — and the replaced officials are hidden
only after an explicit opt-in: `hideOfficialTools` for the built-in modes, `replaceOfficial` (default
`false`) for explicit consumers; by default every official tool stays published. The same opt-in
covers both presentations: under PTC an official name leaves the surface only while the projection can
serve the matching `ops_*` API, and an unattached, probe-failing or narrowed projection keeps the
official tool. Whichever presentation hides a name also retires that name's `tool:*` guidance from the
assembled prompt and leaves one note naming the executable OPS replacement (#983, #1085).

<!-- hide-official-scope:start -->
| Official tool | OPS alternative | Reviewed purpose |
| --- | --- | --- |
| `read` | `ops_inspect_local_file` | Bounded local UTF-8 text reading; optional hex view |
| `glob` | `ops_glob` | Bounded regular-file path search |
| `grep` | `ops_grep` | Bounded UTF-8 content search |
<!-- hide-official-scope:end -->

- **read:** both use 1-based line offsets and bounded limits. OPS additionally offers hex viewing, returns revision and paging information, and uses its local-file permission and credential fences. This selection does not replace `read_image`, attachments, directories, or non-local filesystem providers.
- **glob:** the host accepts one pattern string and matches a bare basename at any depth, including hidden and ignored files. OPS can browse without a pattern or accept an array of globs relative to `path`; `*.ts` matches only the top level, so use `**/*.ts` for recursion. OPS supports exclusions and paging and skips hidden entries by default. Symlinks, reparse points and `.git` stay excluded. The search coverage and ordering are not identical.
- **grep:** the host accepts a single glob filter and ripgrep regular expressions. OPS uses Rust regex, an array of relative globs, optional context and output modes, plus bounded paged coverage. Read its completion/truncation fields; a partial scan is not an exhaustive negative result. Host overflow artifacts and OPS paging are different workflows.

All OPS calls keep their own session-cwd base, permission checks and output contracts. Replacing an official tool does not broaden authority.

`write`, `edit`, and `str_replace_editor` are deliberately not replaced. OPS write/edit require an observed `expectedRevision` and CAS publication; host write and replace-all edit do not share that contract. A similarly named registration is not evidence of compatibility. Shells, `run_code`, delegation, jobs, media and third-party tools also remain visible without a warning list.

The `dsh-ops/compat` row is removed. Set `hideOfficialTools: false` for built-ins or
`replaceOfficial: false` for explicit consumers, and `hidePwsh: false` independently, to retain
the corresponding official tools. Removed `replaceTools` and other legacy hiding keys grant no replacement authority.

Hiding is per agent scope and only applies while the OPS counterpart is registered and visible as an
exact OPS-owned Native definition. A foreign registration with the same name or identical schema does
not qualify, and a missing counterpart leaves the official tool exposed instead of blocking prompt
assembly. Ownership changes are rechecked even when the schema bytes stay unchanged; Native shadows
created by the OPS PTC adapter retain their tracked ownership. Disabling a consumer or its
replacement switch restores the corresponding official tool.

A refusal answers for the surface the last assembled request carried, not for the registry's
current state. When a request was assembled before its replacement became visible, the official
name it still carries is not refused, so a session is never told to call a tool that request was
never given (#578).

The on-demand `ops_read_files` is not the counterpart for `read`; Standard and Cordis publish
`ops_inspect_local_file`, `ops_glob` and `ops_grep` as the reviewed counterparts.

The single row exports StandardSchemaV1 validation and public JSON schema descriptors. Its browser
page uses native Switch controls; see [configuration](configuration-reference.md).


---

## See also

- [Configuration reference](configuration-reference.md) — keys and owning components
- [Usage](usage.md) — install, update, remove, CLI
- [Troubleshooting](troubleshooting.md) — errors and diagnosis
- [Native PTC](native-ptc.md) — the PTC design and build
