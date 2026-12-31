
| `instructionFileCandidates` | none (the host's own list) | `ops-ptc` only, YAML-only; which instruction files the preset's `agent-instructions` row looks for, in the workspace and in every directory above it. The list is merged into the preset declaration when it is registered, so the shipped `presets/ops-ptc.patch.yml` fragment stays byte for byte upstream and `--check` is unaffected. Omitted leaves the host's candidates; an explicit list replaces them. Each entry is a relative name that must stay inside the directory it is read from — absolute paths and `..` are rejected, because the resolved file is injected into the system prompt |# Configuration reference
| `personaSuffix` | none | `ops-ptc` only, YAML-only; text merged into the preset's `persona.config.suffix` at registration (`presets/ops-ptc.patch.yml` stays byte for byte upstream and `--check` is unaffected), keeping `prefix` and appending after any existing non-empty `suffix` separated by a blank line. Non-empty string capped at 8192 UTF-8 bytes and 120 lines; allows LF and TAB, rejects other control/format/line-separator characters. Host `dsh-persona` strictly interpolates `{{...}}` variables |
| `compactionThresholdRatio` | host default | `ops-ptc` only, YAML-only; number in `(0, 1]` merged as `thresholdRatio` into `compaction-basic.config`. Upstream `compaction-basic` defaults `retainRatio` to `0.16` and requires `retainRatio < thresholdRatio` |
| `compactionRetries` | host default | `ops-ptc` only, YAML-only; non-negative integer merged as `compactionRetries` into `compaction-basic.config`. |

English | [中文](配置参考.md)

OPS ships **one `dsh-ops` row**, following the single-row plugin-page model. Built-in and explicitly
configured custom presets share one consumer assembler. Installation does not opt unknown presets in.
Plugin authors can also mount the [public integration API](integration-api.md) independently.

## Single-row switches

| Section | Defaults and behavior |
| --- | --- |
| `global` | `bash`, `hidePwsh`, `hideOfficialTools`, `dynamicTools` all true; each gates the corresponding row-managed consumer choice |
| `minimal` | Enabled; no resident file surface; optional Bash and dynamic selection |
| `standard`, `cordis` | Enabled; resident Native inspect/glob/grep profile, optional Bash, replacement and discovery |
| `ptc` | Enabled; typed resident APIs and progressive SDK loading under actual host PTC presentation |
| `ops-ptc` | Enabled. Starts with OPS tools, skills and directory bindings, without the SDK loader. Batching guidance defaults on. |
| `presets` | Empty by default; map of exact preset ids to explicit consumer options |
| `discovery` | Enabled; default built-in Native pool, maxResults 3, no always-loaded selections |
| `panel`, `tui` | Disabled by default; opt-in capture and read-only sidebar |
| `resultCache` | Enabled; sweeps idle result-cache roots at start-up and after the last owner unloads. `maxRoots`/`maxTotalBytes` default 0 (report only), `maxAgeMs` defaults to 3600000 (idle grace), `sweepEnabled` defaults true |
| `other.pwsh7Link` | When absent follows companion detection; saved boolean wins |
| `disk` | Read-only ownership report; `status.includeRepository` false and `status.maxEntries` 5000 by default; the `retention` block is a validated contract only (no eviction in this release) |

`disk.status.*` and the reserved `disk.retention.*` keys are YAML-only. See [Disk and cache](disk-and-cache.md) for
the resource inventory, the read-only `dsh-ops disk status` report and what it deliberately never scans.

The page uses native Switch controls. Built-in cards start collapsed. Disabling a card greys its
switches without erasing saved values. Standard/PTC/OPS PTC/Cordis have `residentTools` (default true),
independent of dynamic loading. Minimal retains its intentionally non-resident default; an explicit
consumer for `minimal` can select a different profile. Bash has an independent publication switch.
File replacement and Windows host-PowerShell hiding are independent.

Bundle switches apply an AND gate and preserve each consumer's saved intent. Companion linkage
forces every row-managed `hidePwsh` off, keeping the host shell available to `dsh-win-pwsh7`.
An unsaved linkage means untouched: saving another switch never turns detection into a stored
value, while flipping the link itself is always written (on or off). Detection reads the profile
that installed this package, so it also answers in the host process, where no `DSH_PROFILE_DIR` is
set.
These are publication choices, not filesystem permissions. No switch bypasses host authorization.

**The default agent preset is an action, not a switch.** The detail page's **Make OPS (PTC) the default** button
writes the same `selectedDefault` field as the Agent presets settings page, once per click, and reports
`applied` / `no-update` / `unavailable` / `failed`. Nothing writes it on apply, on a remount or on unload, so a
default chosen here or on the settings page is never overridden behind your back. The write persists through the
host settings layer into the profile's `cordis.patch.yml` (an `agent-preset-registry` override) and survives a
restart. The removed `global.forceDefaultOpsPtc` key is still accepted on load, so a saved profile keeps working,
and it now has no effect. It changes no tool publication surface or permission.

Saves use exact nested paths and the revision read by the page. Unchanged fields are not written;
conflicts retain the draft. Reset reloads current saved values. The runtime status section shows
actual host platform, managed/Git Bash, PowerShell and companion facts. Installation/removal needs
a preview and explicit execution; configuration saves do not deploy binaries or alter PATH.

**Reset all OPS settings** is separate from **Reset** (discard the draft). After confirmation it restores the inherited `dsh-ops` row in the current configuration layer, including custom presets, YAML-only settings and catalog bindings. Inherited values can re-enable tools. This does not delete catalogs or change installed runtimes, the host default preset, sessions or other plugins. If the revision changes, reload and review before confirming again.

Runtime checks show a busy state. Niubash installation shows observed download bytes when available; cancelling requires confirmation. Open the DSH home directory from the manual install guide if the host allows it; otherwise use the displayed path.

## OPS PTC mode (`ops-ptc`)

`ops-ptc` exposes permitted OPS tools directly through `run_code`. The directory lists extra tools for the next step. Skills, delegation and model discovery, the restored official tools (jobs, schedule, web, document, plugin manager and `read_image`), `progress-updates`, `ops_bash` (when Bash is enabled and a runtime resolves) and `ops_status` remain available. The upstream `compaction` group is enabled by default. Overrides change only `compaction-basic` settings. `toolIndexFile` applies only here. The settings page exposes `dynamicTools` alone, and `batchingGuidance` defaults to true here
(unlike `ptc`). The plugin registers this preset at apply
time through the host `agentPresets.register`, using the shipped `presets/ops-ptc.patch.yml` fragment parsed by
the host's `loadOverlayPatches`; there is no matching preset row in the plugin manager, and disabling the
`dsh-ops` row removes the preset with it. In the host picker it is named `OPS (PTC)` and described as
"Code-driven PTC tool surface, extended by dsh-ops ops_* tools." The host preset schema carries one
unlocalized description string, so the shipped fragment uses this English default in every UI locale; whether
it is the default is controlled by the row's status card, which sets it once when pressed. Generation and the
manual default paths are covered in [Presets and the default mode](presets.md).

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | true | Publish this surface for sessions of the `ops-ptc` preset; page switch, also settable in YAML |
| `residentTools` | true | `ops-ptc` starts with inspect and result, plus stat, glob, grep, edit, write and `remove` as permitted by `allowedTools` and current authority. `alwaysLoaded` adds explicit residents. With dynamic tools enabled, `disclosurePolicy: full` starts with the whole permitted pool. Set `residentTools: false` with dynamic tools enabled for directory-only loading. |
| `bash` | true | Allow publishing `ops_bash`; Windows uses Niubash or an explicit `bashPath`, while POSIX publishes it only for `ops-ptc` using the host Bash. Other built-in POSIX modes keep the host shell. Also gated by `global.bash` |
| `hidePwsh` | true | Hide the official Windows shell while Bash is callable; disabled entirely when `global.hidePwsh` is false. Does not apply to `ops-ptc`: it drops the upstream `tool-bash`/`tool-pwsh` rows and its PTC surface lock hides inherited non-OPS tools except the preset's explicit exemptions (see Dynamic tool directory) |
| `hideOfficialTools` | true | No effect on `ops-ptc`, whose scope lock filters inherited official file tools independently. For replacement modes such as `ptc`: hide the official file tools this mode replaces, including PTC presentation: when the projection can serve the matching `ops_*` API, official `read/glob/grep` leave the tool surface and the SDK declaration. The guidance for a hidden name retires from the assembled prompt in both presentations and one `dsh-ops:replaced-official` note names the executable replacement (#1085). `write`/`edit`/`read_image` stay; a name the projection cannot serve keeps its official tool (an unattached projection, `glob`/`grep` under `dynamicTools: false`, or a name excluded by a narrowed `allowedTools`). Disabled entirely when `global.hideOfficialTools` is false |
| `dynamicTools` | true | Publish the progressive selector: `ops-ptc` publishes the JSON directory `ops_discover_tool` and `ops_tool_info`; ordinary `ptc` publishes the SDK loader `ops_load_sdk`. Effective only while `global.dynamicTools` is also on (AND gate) |
| `toolIndexFile` | none | `ops-ptc` only; a user JSON catalog under DSH home appended to the bundled `catalogs/ops-tools.json`; `version` 1 carries executor entries, `version` 2 adds `kind: "host"` entries, and `version` 3 adds optional literal-prefix `groups`; never shadows bundled IDs or bundled group IDs; any invalid entry rejects the whole document; the path cannot escape DSH home. The detail page opens an official PTC draft and suggests `ops-tools.user.json` when unset. Clicking makes no writes. |
| `maxCatalogEntries` | `256` | YAML only, `ops-ptc`; optional integer 1–4096. Entry cap for the user catalog, the catalog wizard's free-slot and overflow accounting, and `pinnedHostTools`. The bundled catalog keeps its built-in limit. Raising it makes every step's prompt directory longer and costs more tokens |
| `maxCatalogBytes` | `262144` (256 KiB) | YAML only, `ops-ptc`; optional integer 16384–16777216 (16 KiB–16 MiB). Byte cap for one user catalog document, used by mounting, catalog reloads, the wizard's merge/replace and backup verification. Omitted keys keep 256 entries / 256 KiB; non-integers and values outside these ranges are configuration errors naming the key |
| `pinnedHostTools` | `[]` | Always-visible host list for `ops-ptc`. Check cataloged host entries in **Pin always-visible tools** beside **Organize tools** on the detail page, or write YAML directly. With `toolIndexFile`, dynamic tools and residents enabled, exact host `target` names take effect, e.g. `[compress, decompress]`. A matching catalog entry and a registered, host-admitted tool are both required. Pinned targets never join prefix groups at runtime; unpinning returns a matching target to its group. Not catalog IDs or OPS names; use `alwaysLoaded: [read_files]` for OPS APIs. |
| `ignoredHostTools` | `[]` | YAML only, `ops-ptc`, with an explicit `toolIndexFile`. Lists host tool-name prefixes using the same literal-prefix grammar and matcher as group prefixes; a single trailing `*` is accepted as notation, e.g. `[mcp__server__*, remove_me]`. Matching host tools stay hidden from directory rendering, search and selection, and are excluded from group membership even when a group prefix or flat entry would cover them. Not catalog IDs or OPS names. |
| `disclosurePolicy` | `on-demand` | YAML-only explicit first-round disclosure tier: `on-demand` keeps the legacy progressive path (resident + loader); `full` publishes the whole `allowedTools` pool plus `result` in the first round with no loader (implemented; see the D3 addendum in docs/design-decisions-20261119.md). Effective only while `global.dynamicTools` is on — the explicit opt-in never overrides the bundle switch; while it is off the row keeps its legacy resident/always-loaded surface and the saved choice is preserved. Rejected on non-PTC rows; illegal values are errors naming the key and the received value or type. No upgrade, settings save or switch flip ever writes this key for you |
| `batchingGuidance` | true for `ops-ptc`, false otherwise | YAML only. `false` disables batching rules and notices, not tool access. An omitted `ops-ptc` section in an older whole-row override retains the default. |
| `spillRetentionDays` | 30 | Host subprocess spill retention window; `0` reports only and never deletes |
| `spillTotalBudgetMiB` | 256 | Total retained spill budget in MiB; `0` disables the budget |
| `spillSweepEnabled` | true | Run one bounded sweep on activation and every 256 settlements |

The remaining keys (`binaryPath`, `required`, `denyCredentialReads`, `promptPolicy`, `extraGuidance`,
`allowSystemShellFallback`, `allowedTools`, `alwaysLoaded`) keep the PTC meaning (`extraGuidance` only feeds
Native guidance; `allowedTools`/`alwaysLoaded` accept loadable raw API names only, see
[Progressive PTC SDK loading](ptc-sdk-loading.md)). The three `spill*` keys bound host subprocess spill
retention, described under built-in advanced configuration below.

For ordinary `ptc`, the exact first-round `ops_*` name sets for the five legacy inputs — defaults,
`global.dynamicTools:false`, row `dynamicTools:false`, that row plus `alwaysLoaded:[stat]`, and
`residentTools:false` — are locked letter by letter in the
[D1 truth table](design-decisions-20261119.md). Old `dynamicTools:false` publishes only the
resident/always-loaded surface and must not be read as a full selection; the explicit full tier
is a separate `disclosurePolicy` opt-in whose parsing contract and conservative precedence are
recorded in the same document's D2 addendum, with publication owned by the D3 slice.

### Tool catalog format (`toolIndexFile`)

`toolIndexFile` names one user document appended to the bundled `catalogs/ops-tools.json`; both use
the same shape:

```json
{
  "version": 3,
  "tools": [
    { "id": "inspect", "name": "Inspect workspace files", "description": "Inspect bounded text or metadata.", "executor": "inspect_local_file" },
    { "id": "webctl", "name": "Browser tools", "description": "Fetch and search web pages.", "kind": "host", "target": "webctl_tools" }
  ],
  "groups": [
    { "id": "rea-binary", "name": "REA binary analysis", "description": "Inspect, trace, diff and annotate binaries.", "prefixes": ["mcp__rea__binary_"] }
  ]
}
```

- `version` must be `1`, `2` or `3`; the bundled catalog stays version 1, version 2 adds host
  entries, and version 3 adds optional prefix groups. Versions 1 and 2 must not contain `groups`.
  Every version is validated against the same entry field set.
- An **executor entry** (the default when `kind` is absent, or `kind: "executor"`) requires
  `executor`, one of the implemented OPS executors, and forbids `target`.
- A **host entry** (`kind: "host"`) requires `target`, the name of a tool another plugin registered:
  `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`, neither `run_code` nor `ops_`-prefixed. It forbids `executor`.
- `id` (`^[a-z][a-z0-9._-]{0,63}$`), `name` and `description` are required on every entry; `name`
  and `description` must be one line of printable text, at most 80 and 96 characters.
- A **group** (`version` 3 only) has exactly `id`, `name`, `description` and a non-empty `prefixes`
  array. Its id uses the same grammar and shares the tools+groups id namespace. `name`/`description`
  follow the same 80/96 one-line rules. Each prefix is a literal host-tool name prefix
  (`^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`, never `run_code` or `ops_`-prefixed, at most 64 characters).
  Duplicate, mutually-prefixed or cross-group-overlapping prefixes are rejected, as is any prefix
  matching the `target` of a flat host entry; flat executor entries are unaffected. Matching is
  literal `startsWith`, never a regex. Groups are discovery entries, not tools.
- The first violation rejects the whole document — unknown field, duplicate id, unimplemented
  executor, reserved host target, oversized metadata. For a user file the `ops-ptc` mount logs the
  reason and serves the bundled catalog alone; a broken bundled catalog still fails initialization.
  Limits and path rules: the user catalog defaults to 256 KiB and 256 entries; the `ops-ptc` row
  may raise them with `maxCatalogEntries` and `maxCatalogBytes` within the bounds documented above.
  The bundled catalog keeps its built-in limits. The file must be regular and non-symlink inside the
  DSH home, and user ids cannot shadow bundled ids.
  Flat entries and groups share the entry cap; runtime-derived members do not consume slots.

### Batch-call guidance (`batchingGuidance`)

**Default `ops-ptc`.** With `batchingGuidance` and `promptPolicy` enabled, the system prompt separates general `run_code` guidance from rules for tools callable in this step. Answer from sufficient evidence; investigate questions and reviews without changing state. Group independent reads, await dependencies, serialize writes and verify the requested result. The current sandbox and output mode determine which examples appear. A catalog entry is not a callable binding: after selection, check the next step’s SDK. The bulk-read selection hint disappears when that tool is active.
There is no opening user-role lesson or `plan`/`shape` reminder. Only `bypass` can queue a user-role notice for the next pre-step. This guidance does not block or rewrite calls.

**Legacy delivery.** With `batchingGuidance: true`, ordinary `ptc` (the SDK loader mode) and `ops-ptc` with `promptPolicy: false` use the following user-role lesson and notices instead:

- **Opening lesson (not repeated on reattachment if still visible in session history)**: one user-role message rides the first accepted pre-step batch (source kind `dsh-ops:batching-guidance`, no plugin envelope)
  and enters logged history, so the model sees the whole procedure on the first request: the first-line `// plan:` comment, the dependency split, the
  load-before-call step (only while dynamic loading publishes the loader) and the copyable trajectories supported by the current tool surface.
  The first-round text teaches each rule once (revision 8): the anti-pattern rewrite and the prose that
  repeated the dependency split are gone, the core rules state load-only-missing and recheck-after-a-mode-change
  explicitly.
- **On a thin program**: when a **root** `run_code` program breaks one of three latched categories, a short
  notice (source kind `dsh-ops:batching-notice`) is queued by that call and appended to the next pre-step as a user-role message. The tool result keeps
  its value, its content and its existing contexts; the program is never blocked or rewritten.
- The three categories are `bypass` (file work through the shell or `node:fs`), `plan` (no `// plan:` on the
  first physical line) and `shape` (a single operation in its own round trip). Each is latched once per turn,
  and a program that complies with a category re-arms it, so a regression inside the same turn speaks again;
  there is no per-turn cap.
- Delivery priority is `bypass`, then `plan`, then `shape`: one program earns at most one notice.
- Only the root call is inspected (`exec.parent === undefined`). Nested `tools.ops_*` calls belong to the PTC
  execution and say nothing about the shape of the step.
- The analysis is a literal heuristic over the program text: a loop or `map` counts one dispatch site, not its
  runtime fan-out, and strings or comments can mislead it. Notices say so, nothing claims a measured dispatch
  count, and a cancelled or never-dispatched call is not analysed.
- Everything rides the pre-step user batch and the tool schema is untouched, so the system prompt and its
  cache survive. The lesson is spent only once the host commits the delivered message; a batch that is rejected
  or cancelled commits nothing, so the next accepted batch still teaches it.
- The text follows the published surface. While dynamic loading publishes `ops_load_sdk`, the load step is included.
  Its runnable example requires a resident reader and a loader that offers all three requested tools.
  Narrower scopes list their resident and loadable names instead. With `dynamicTools: false` the scope publishes no loader, so that step and
  its table row are replaced by a direct-call section that lists the APIs this scope actually publishes; a
  scope that publishes nothing says so and points at the official tools. When the only file API a loader-less
  scope publishes is `ops_inspect_local_file`, that section states its contract too: one file by exact path,
  directories rejected, and with no `ops_glob` or `ops_grep` published nothing here lists or searches, so
  file work needs concrete paths. The program-shape notices carry the same surface, so `bypass` names neither a
  loader nor an API the scope cannot reach: its file-work line lists only the file APIs that are loadable (or
  resident) here, and a shell tool that bypassed them is never offered as the replacement; the narrow-pool load
  line keeps the lesson's order and loads the published names `for the next program`. A trajectory is included
  only when all its tools are resident or can be loaded with the published loader. The configured pool and
  read-only policy constrain those lists, and loadable tools also pass the loader's per-agent ownership
  and runtime-availability checks.

`batchingTelemetry` (same row, YAML-only, default `false`) emits one structured log line per delivered
notice, for example `dsh-ops batching: turn=3 category=plan plan=1 bypass=0 shape=2 total=3`. It is
observation only: no context, no message, no extra dependency.

The text file is `prompts/batching-guidance.md` (shipped with the package, English, editable). It is read
once per path and cached in the process, so restart to apply edits; an unreadable file logs one warning and
skips delivery, an empty file also skips, and a failed delivery only logs a warning without rewriting the
tool result. Its "Sandbox permissions" section follows the mode the host `sandboxPolicy` reports:
`danger-full-access` keeps only "this is the widest tier, never send `sandbox_permissions` or
`justification`", while `workspace-write` and `read-only` keep their own escalation advice; without a host
policy the shipped three-tier text is delivered unchanged. Only `workspace-write` and `danger-full-access`
are legal values, and an invalid one rejects the program before it runs (#963).

The editable lesson above does not supply the default `ops-ptc` system rules. To turn off both delivery paths, set `batchingGuidance: false` in the relevant section.

## Explicit custom consumers

```yaml
presets:
  acme-chat:
    enabled: true
    files: true
    residentTools: true
    residentNames: [read_files, stat]
    shell: false
    hidePwsh: false
    discovery: true
    allowedTools: [diff, grep]
    alwaysLoaded: [diff]
    replaceOfficial: false
    promptPolicy: true
    extraGuidance: Use bounded repository inspection.
    externalTools: [acme_lookup]
    externalAlwaysLoaded: []
    externalDisabled: []
```

The map key is the exact preset id; do not repeat `preset` inside it. Custom records appear on the
same native-switch page, with enabled/files/resident/Shell/hiding/discovery/guidance switches. The
host descriptor also accepts the detailed validated options; name lists and executor paths can be
saved in YAML. Dot-containing ids are single path segments, not interpreted as nested objects.
Unlisted presets remain unchanged. An explicit binding for a built-in id overrides its default
consumer in either mount order. `enabled: false` keeps that explicit override disabled instead of
falling back to the built-in surface; scoped diagnostics remain accessible.

| Option | Default / meaning |
| --- | --- |
| `profile` | `native`; shortcuts are `native`, `ptc`, `discovery`, `shell` |
| `files` | true for native/PTC, false for discovery/shell; controls resident built-in file surface |
| `residentTools` | true; false removes baseline residency, not explicit discovery selections |
| `residentNames` | Native raw names: `inspect_local_file`, `glob`, `grep`; exact list may be empty. `read_files`/`result` use discovery by default |
| `shell` | false except shell profile; authorized resident Bash, never a discovery choice |
| `hidePwsh` | defaults to `replaceOfficial && shell`; independent Windows shell hiding |
| `presentation` | native except PTC profile; selects projection, never changes host presentation |
| `discovery` | true except shell profile; false removes the selector/SDK loader, not explicit startup selections |
| `allowedTools` | all supported loadable tools when discovery is enabled, otherwise empty |
| `alwaysLoaded` | empty; must be allowed; separate from the Native residentNames profile |
| `disclosurePolicy` | `on-demand`; explicit first-round disclosure tier for PTC-presentation rows: `full` publishes the whole `allowedTools` pool plus `result` in the first round with no loader — the same tier the builtin rows parse since D3. Native-presentation rows reject the key; illegal values are errors naming the key and the received value or type; nothing ever writes it for you |
| `replaceOfficial` | false; replaces only ready, admitted file counterparts; conditional official tools may remain visible |
| `promptPolicy` | true; guidance names only actually published tools |
| `extraGuidance` | empty; Native-only guidance, rejected in PTC |
| `externalTools` / `externalAlwaysLoaded` / `externalDisabled` | empty; explicit external allow/startup/deny lists, disabled wins |
| `binaryPath` / `bashPath` | managed worker/Shell resolution unless explicitly selected |
| `required` | false; missing required worker fails activation |
| `denyCredentialReads` | true; Native-only override, PTC rejects overrides and retains its boundary |
| `downloadGuard.template` | empty; inert until set. A suggested command with standalone unquoted `{url}` (required) and optional `{file}` arguments; never executed automatically |
| `downloadGuard.shell` | `bash` by default; `pwsh` quotes suggested arguments for PowerShell. See [download guard](download-guard.md) for the opt-in row section and detection limits |
| `allowSystemShellFallback` | false; retained for compatibility, never enables implicit Windows Bash fallback; use explicit `bashPath` |

In 0.5, enabling official-tool replacement does not guarantee that a conditional official tool disappears from the model's tool table. When the OPS counterpart has conditional admission, OPS keeps the official registration visible and guards its dispatch only when the same captured step toolSet admits the counterpart and the consumer still has current authority. An absent, revoked or not-yet-ready counterpart cannot disable the official tool as well. Safe unconditional resident replacements may still use host restrictions. OPS never wraps official definitions or hides tools from inside admission conditions or prompt assembly.

`shell: false` retains explicit `bashPath`, `allowSystemShellFallback` and `hidePwsh` intent,
but does not publish Bash or hide the host shell. Re-enabling Shell applies those saved choices.
The custom PTC card locks `files` on and explains that `residentTools` controls startup APIs.
PTC requires `files: true`, actual run_code-only host
presentation and the host PTC runtime. PTC does not accept `residentNames` or external Native
providers as typed SDKs. [Third-party PTC provider registration is not supported](external-provider.md).

Standalone `integration({ preset, ...options })` uses the same options and assembler but belongs
to its own mounting plugin; unrelated bundle global switches do not control it. Avoid duplicate
bindings for the same id/scope. See [scope/lifetime restrictions](integration-api.md#lifecycle-and-ownership).

## Built-in advanced configuration

Built-in sections retain validated worker/Shell settings (`binaryPath`, `required`, `bashPath`,
`denyCredentialReads`, `promptPolicy`, `extraGuidance`, `allowSystemShellFallback`) and the
`publishBashTool` alias for `bash`. `ptc.allowedTools` / `ptc.alwaysLoaded` control typed SDK APIs;
`discovery.allowedTools` / `discovery.alwaysLoaded` configure the built-in Native pool. Use
`presets.<id>` for an exact fully customized profile rather than adding preset-name exceptions.
`resultCache` is a YAML section: the default sweep only reclaims roots with no snapshot data left
(empty roots, or scope directories holding just the lock). The aggregate root/byte budgets default
to 0 and mark over-budget roots as blocked in the report; the sweep never deletes a root that still
holds snapshot data. `dsh-ops result-cache status|reclaim [--apply]` reports and runs the same
bounded pass.

Host subprocess spill retention is bounded by three more built-in keys. `spillRetentionDays`
(default 30; `0` reports only and never deletes) is the window applied to the mtime of a spilled
file. `spillTotalBudgetMiB` (default 256; `0` disables the budget) caps the total retained bytes,
evicting the oldest first. `spillSweepEnabled` (default true) controls the automatic pass on
component activation and every 256 settlements. Only paths recorded at a settlement in
`<DSH_HOME>/ops-spill-ledger.jsonl` are eligible, at most 64 files are removed per pass, and the
host's `dsh-subprocess-*` directories are never removed. Inspect and sweep from the CLI with
`dsh-ops bash-runtime spill-report` (see [usage](usage.md)).

The bundle's `discovery.enabled` controls built-in **Native** dynamic entry publication, not the
PTC SDK loader. PTC loading follows `ptc.dynamicTools` and `global.dynamicTools`. The Native keys
are `maxResults` (1–5, default 3), `allowedTools`, `alwaysLoaded`, `binaryPath`, `required` and
`denyCredentialReads`; alwaysLoaded must be allowed. Per-preset dynamic switches and the global
switch must also be enabled for the selector. Native and PTC selectors do not execute actions;
activation takes effect on the next model step.

## Credential and execution boundaries

The credential fence protects every direction: a denied path cannot be used as a read source or
as a write, copy/move destination or removal target. The historical name `denyCredentialReads`
therefore covers more than reads. It defaults on even in danger-full-access. Refusals
report `CREDENTIAL_DENIED`, no effect and no retry, and do not disclose denied paths or parents.
`DSH_OPS_DENY_READ` can widen the fence; disabling the Native override is an explicit operator
choice for that consumer, not an authorization grant.

Windows Niubash bytes are hashed against the frozen manifest only by the package build and
`provision-shells --bash`. Selection checks that the pinned files are present with their pinned
sizes and reads no contents. The first Bash call in a process prepares one copied runtime at
`<DSH_HOME>/dsh-ops/shells/niubash-prepared/<manifest hash>`, including command faces and six
startup directories. Source files are never hardlinked into it. Later calls reuse that runtime without
per-call cloning, hashing, seals or execution receipts, while every call follows the current host policy (`confine` in restricted modes).
`DSH_HOME` must place the prepared runtime outside the session workspace; each call enforces this.
`DSH_OPS_EXEC_ROOT` and `NIUBASH_VERIFY=deep` are deprecated and ignored by runtime execution.
Only offline legacy execution-tree reclamation still reads `DSH_OPS_EXEC_ROOT` to discover old roots.
A prepared version missing a pinned file or with a wrong size is moved aside and rebuilt once from
the selected payload; failed repair reports both causes instead of looping. After the first successful preparation in a process, other prepared
versions and broken/retired leftovers, plus staging leftovers of the selected hash only are renamed to `.retired-<uuid>`
siblings before best-effort deletion. Only exact prepared-version names and real directories are
touched; a refused rename is not retried until the next host start. `cache status/reclaim --kind
exec-tree` also lists/reclaims these non-current prepared directories (including other hashes'
staging leftovers), never the current hash. If another profile with a different Niubash pin retires
the selected version, its next call prepares that pin once from its selected verified source,
without retiring other versions.

Custom MSYS Bash in Windows restricted modes requires the pinned build and verified private IPC proxies. Unsupported
custom Bash returns `EXECUTOR_UNAVAILABLE`; never bypass confinement or change shells as a repair.
POSIX Bash uses the host executable and host sandbox. Worker and Shell explicit selections never
silently substitute a different executable. PowerShell installation is a separate host action;
OPS does not bundle or override the host PowerShell executable.

## Capture and sidebar

`panel.enabled` starts/stops capture. `capture` defaults true inside an enabled panel; explicit
legacy false remains off. `textLimit` is 64–100000 (default 2000), `maxSessionBytes` is
65536–268435456 (default 8388608). Capture writes only to the session workspace's `.dsh-ops/panel/`,
never the real DSH home. Reports can contain conversation/tool text; ignore that directory in Git.
Capture stores PTC arguments and results, job details, spliced inbox text and todo items in
plaintext up to `textLimit`. This includes pending inbox text that is later withdrawn.
Set `capture: false` to omit these records. The panel links Bash jobs to their Native or PTC
tool calls and shows the replacement of a pruned result.
Closing a session folds its queued events once. Concurrent folds to the same viewer share its
update, and live reports describe the exact log bytes used by that fold.
Stopping cancels queued I/O and waits for issued work, retaining recoverable NDJSON rather than
starting a final fold. `tui` accepts `maxSessions`, `maxActive`, `recentLimit` only; it grants no tool
execution. See [sidebar limits](tui-panel.md#limits).

## Migration

The bundle no longer inserts separate `mode-*`, `discovery`, `compat`, `panel`, `tui`, `shell`,
`file`, `ptc`, `hide-official` or `background` rows. Delete saved overrides after migrating their
values to the single row; OPS never rewrites the profile automatically. Those retired row specifiers
are no longer exported, so a saved override naming one is skipped by the Loader without failing
boot. `dsh-ops/compat` was removed with the old compatibility switch; use `hideOfficialTools: false`
/ `replaceOfficial: false` and `hidePwsh: false`.

Old FastCtx keys remain type-checked for saved configuration migration only; they do not enable an
old executor. `configUpdateVersion` is a migration marker, not a capability switch. `shellPolicy`,
`deniedHostTools`, `replaceTools` and related old hiding keys do not belong to current consumers.

## See also

- [Integration API](integration-api.md), [external providers](external-provider.md), [diagnostics](diagnostics.md)
- [Internal architecture](internal-architecture.md), [usage](usage.md), [troubleshooting](troubleshooting.md)
- [Presets and the default mode](presets.md), [dynamic tool directory](dynamic-tool-directory.md)
