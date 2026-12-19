# Advanced tools on demand

Custom presets must explicitly opt in through [the integration API](integration-api.md). External
Native plugins use [the provider contract](external-provider.md); installing a plugin alone never
allows all sessions to discover it. PTC provider SDK registration is not yet supported.

中文：[工具发现](工具发现.md).

The merged `dsh-ops` row publishes `ops_discover_tools` for eligible Native consumers. The PTC SDK loader is a separate choice controlled by the PTC and global dynamic switches. Custom presets must explicitly opt in through the integration API or the row's `presets` map.

Describe a capability (`metadata revision hash`) or select an exact public name (`select:ops_stat`).
Discovery only chooses tools; it performs no action. Selection stays pending through the current
round and activates at the owning session's committed `step/end`, for the next provider request.
Diagnostic assemblies cannot activate it early. The pinned host assembles before `agent/pre-step`;
queued publication drains and the public prompt service rebuilds stale snapshots. Newly published
tools remain owner-scoped. Parents, children and siblings select independently.

In `ops-ptc`, use the bindings in this step’s SDK. With dynamic tools enabled, `tools.ops_tool_info` describes an entry. If `read` is listed, `await tools.ops_discover_tool({query:"id:read"})` selects `ops_read_files` for the next step if admitted. Ordinary `ptc` uses `ops_load_sdk` instead. Neither selector executes the tool.
A completed user turn drops dynamic selections unused in that turn, not residents. After a mode or permission change, check the SDK again: a previous selection grants no authority.

The merged row owns the following Native discovery settings (inside `discovery`):

```yaml
discovery:
  enabled: true
  maxResults: 3
  allowedTools: [inspect_local_file, read_files, result, glob, grep, replace, write_file, edit_file, diff, stat, copy, move, remove, read_table, read_docx, read_pdf]
  alwaysLoaded: []
```

| Setting | Default | Contract |
| --- | --- | --- |
| `enabled` | `true` | Publish the Native discovery entry. `false` still preserves explicit `alwaysLoaded` tools; the PTC loader is controlled separately. |
| `maxResults` | `3` | Maximum selections per call, integer 1-5. A call's optional `max_results` is also validated as 1-5 and capped by this setting. |
| `allowedTools` | All implemented advanced names above | Allowed pool of raw capability names. Unknown/unimplemented formats are rejected, rather than advertised as usable. |
| `alwaysLoaded` | `[]` | Choices from the allowed pool that bypass discovery and are available at the first eligible step. |
| `binaryPath` / `required` | Automatic / `false` | Worker selection and activation failure behavior, as for native file tools. |
| `denyCredentialReads` | `true` | Preserve the native file credential fence. |

Configuration arrays are copied and deduplicated; unknown configuration keys are errors naming the key. Search is a deterministic keyword match over reviewed metadata, with stable tie ordering; it does not call a model. `query` is nonempty and at most 512 characters; extra action arguments are rejected. The implemented read_table, read_docx and read_pdf capabilities are discoverable with the bounded CSV/TSV, DOCX and restricted PDF contracts in [native-kernel.md](native-kernel.md). Binary DOC, OCR and unsupported PDF encodings are not advertised as usable.

Routing names the document case instead of a bare "when needed": a `.pdf`, `.docx`, `.csv` or `.tsv` file whose reader is absent from the tool table is a reason to select that reader, while creating, editing, rendering or exporting Office documents belongs to the host Office skill, and a document read that fails falls back to that skill rather than retrying the reader. That sentence names formats, never unpublished tool names. A document-heavy profile can instead pay once at startup: `read_pdf`, `read_docx` and `read_table` in `alwaysLoaded` measure **810 tokens / 3619 UTF-8 bytes** as one tool list by the pinned method below, which removes the discovery round before the first document and keeps every other capability on demand.

Every activated file tool keeps its declared path base, argument schema, Native rendering, worker permission checks and revision/CAS contract. Read-only scopes cannot activate mutation tools. A sandbox-mode change clears that session's pending requests, cancels its active calls and re-evaluates registrations; other sessions retain their choices. Disposing an agent or unloading the component removes registrations and invalidates cached definitions. Pure PTC scopes do not publish this Native discovery surface; the PTC adapter owns its SDK.

Only this plugin's scoped `ctx.tools.register`, `restrict`, prompt sections and lifecycle listeners are used. No host method or shared tool registry is replaced. Publication compares the desired tool names before changing registrations so it can coexist with PTC lifecycle listeners.

## Incremental presentation checks

Adding an agent probes its presentation without reassembling unchanged agents. Background reconciliation reuses only a successful presentation decision, keyed by the agent context, session, cwd and freshly resolved sandbox policy (mode, workspace root and session identity). Starting the discovery worker with no resident tools does not emit a no-op tool-registry change. The inexpensive policy/ownership and desired-tool diff still visits existing entries; this is not a claim of constant-time reconciliation.

`tools/change`, `system-prompt/change`, runtime configuration updates and discovery-row ownership changes invalidate decisions. The global runtime-update hook awaits `next()` before invalidating: the pinned host's default returns an asynchronous `Fiber.restart()` despite its `void` declaration, while an in-place update can be synchronous. The pinned host's registry notifications carry no affected-scope payload, but a notification may name one: when it does, only that scope and its descendants lose cached decisions. When it names none — an empty or absent payload — every entry is still invalidated conservatively, including a new scoped presentation declaration, but the re-probe is bounded to one representative that answers for its whole scope family; the remaining entries keep their cached verdict and re-observe their presentation at the next `agent/pre-step` or tool execution, both of which check freshly regardless of cached state. A `system-prompt/change` takes the same lazy path, because a prompt change can only move presentation. OPS-owned synchronous registration changes carry package-local scope attribution and need no host payload; an OPS registration inside a host-attributed notification is still narrowed by the host's payload. No host event or registry method is replaced. Discovery registers its own prompt provider once per row, not once per agent. A session's `sandbox/mode` event invalidates only its entries. Required host-service unload removes the row's registrations and cache; reload rebuilds them. Optional PTC-runtime mount/unmount also refreshes decisions, and failed probes are not cached.

A change emitted while this plugin's own presentation probe is assembling is attributed to that probe, not to an external actor: it is counted and, after the probe returns, applied at most once as a trailing reconciliation. Each external activation therefore costs one traversal, or two when a component makes a one-off registry change during assembly. A component that keeps mutating the registry on every assembly has its trailing change dropped and is named once in a warning, because reassembling to observe such a change is exactly the feedback loop this attribution closes. The probe marker is per asynchronous flow (`AsyncLocalStorage`), so an unrelated later change during a slow assembly is still treated as external.

Arbitrary dynamic prompt providers need not emit any change event. For that reason, each model pre-step and every tool execution performs a fresh check for its own agent; this cache never authorizes a call. Runtime policy and cwd remain live inputs, including when the same agent object is reused. Native presentations can publish discovery; pure PTC cannot. Invalidation during an asynchronous probe retires that result before publication; queued work and unload cleanup remain authoritative.

`node test/run.mjs discovery-incremental discovery-feedback-loop discovery-composition presentation-readiness progressive-loop` covers counting, invalidation, scoped ownership, the assembly-feedback attribution and lifecycle races. The incremental fixture adds one agent beside twelve existing agents and asserts **zero old-agent probes and one new-agent probe**; this is a deterministic assembly count, not a wall-clock benchmark.

## Incremental publication boundaries

When a preset switch changes the owner of an agent's Bash tool, the eligible consumer first retires the previous OPS registration if that consumer's live gate no longer admits the agent. The handoff stays outside the session append window and does not retry registration or remove foreign providers. Later cleanup by the former owner cannot remove the new definition.

PTC publication lifts and rebuilds only the affected inheritance family, preserving unrelated root sessions' SDK and Bash definition identities. A connected parent/child family is processed together because an ancestor's PTC claim can hide the Native provider a child must inherit. Native source-provider revisions detect registrations hidden behind an existing PTC override; unknown external registry changes conservatively revalidate Native shadows so a foreign ancestor restriction cannot be bypassed. Superseded publication requests are merged rather than dropped. Live execution still checks the authoritative calling scope and presentation.

The Bash component retains unchanged per-session definitions and inherited masks. Authority transitions update changed layers, while jobs/subprocess service replacement explicitly refreshes definitions. Neither component eliminates all inexpensive ownership, policy or tool-view scans. Real-host counter tests (`session-incremental`, `shells-incremental`) assert bounded attach probe/event counts and unchanged unrelated definition identities, separately from wall-clock GUI/session-create performance.

Bash publication coalesces lifecycle notifications until the next event-loop turn, after the host finishes publishing the session event. Retained callbacks still check current authority before execution, including while withdrawal is queued. Component unload cancels queued publication. Awaited agent creation includes Bash publication; a prompt racing a pending pass waits and rebuilds its schema snapshot. Disposal requested during an append also defers registry writes, while retained callbacks become inactive immediately. The PTC assembly listener accepts the text-only `PromptPresentation` waterfall introduced in DSH 0.2.1-rc.3; its separate full-assembly probes still require the single `run_code` schema and the nonempty PTC instruction. This hook compatibility is not a claim that every rc.3 host API has been validated. `session-lifecycle` also covers a first prompt racing delayed discovery startup: selected replacement validation waits for publication instead of rejecting a correct configuration.

## Measurement boundaries

The deterministic entry measurement uses `js-tiktoken@1.0.21` with `cl100k_base`, encoding compact JSON of the pinned host `ToolSchema` fields (`name`, `description`, `parameters`). The discovery entry is **114 tokens / 511 UTF-8 bytes**. This is a reproducible schema measurement, not provider billing, and excludes tool-message framing, prompt guidance and other OPS components. The tokenizer is a test-only dependency published on 2025-08-09; its locked `base64-js` dependency is also test-only.

With the shared optional `joined` parameter, the `ops_read_files` + `ops_discover_tools` fixture now measures **289 tokens / 1302 bytes** (cl100k_base). The 400-token file/discovery gate is unchanged.

The historical 0.4.0 default file/discovery snapshot used `ops_read_files` plus `ops_discover_tools` (not the current Standard/Cordis resident set): **261 tokens / 1196 bytes** in actual host assembly order. The reader accepts multiple file ranges in one startup call; `ops_inspect_local_file` (including hex), search, mutations and Native result paging are discoverable. Routing names only published tools. The final Windows provider order with the full Bash/jobs contract measures **697 tokens / 3408 bytes** (the pre-rename snapshot was 660/3219; the older catalogue-order figure was 661 tokens). These full totals remain visible under the explicitly approved BM-03 scope: the ≤400-token gate applies to file/discovery schemas, while Bash remains at startup. Numeric bounds, defaults, path bases and permission contracts remain intact. Operator always-loaded choices expand the initial surface. See [benchmark evidence](benchmark-gates.md).

BM-04 now runs the implemented PDF reader through the real AgentLoop: its schema is absent initially, remains pending in the current round, appears in the owning next provider request, stays absent for a sibling, and then returns the fixture text. This verifies the supported PDF subset, not general PDF/OCR coverage.

Built-in settings persist validated arrays. The native-switch page edits publication choices; detailed arrays remain YAML configuration, as described in [configuration](configuration-reference.md).

Overlapping discovery rows use the nearest owning scope; the last row mounted in the same scope wins until it is unloaded. File rows may mount before or after discovery. Only exact OPS-owned Native registrations are yielded or masked; unrelated external registrations remain visible. PTC Native shadows retain their exact origin, and discovered activations cannot be inherited by another agent. Native `result` is page/release only and may be discovered in read-only mode; the worker still rejects forbidden release actions. Standard/Cordis initially keep inspect/glob/grep resident; `read_files` and `result` use discovery. Discoverable `read_files` and `edit_file` retain their existing per-file completeness and CAS contracts.

BM-03 now gates the approved file/discovery subtotal, and separately reports Bash and the full default Native surface. The exact default inventory remains mandatory, including a usable Bash (pinned Windows payload or host Bash) and its host jobs contract; absence blocks the measurement rather than earning a smaller score. Scope approval does not change tool defaults, arguments or permission boundaries.
