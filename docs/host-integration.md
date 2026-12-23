# Host integration troubleshooting

English | [中文](宿主集成.md)

These checks separate plugin configuration from host presentation and provider
transport failures. They do not establish that an unobserved Desktop freeze or
an old conversation has been repaired.

## DSH 0.2.3–0.4 compatibility

dsh-ops 0.5.11 declares `>=0.2.3-0 <0.3.0-0 || >=0.3.0-0 <0.3.1-0 || >=0.4.0-alpha.1 <0.5.0-0` in both `engines.dsh` and the optional DSH peer. DSH preflight includes every prerelease from `0.2.3-0` through stable `0.3.0`, plus every `0.4.x` prerelease from `0.4.0-alpha.1` and stable releases before `0.5.0-0`. npm defaults match endpoint previews such as `0.2.3-alpha.3` and `0.4.0-alpha.1` but exclude intermediate previews such as `0.2.4-alpha.1` and `0.4.1-alpha.1`. See the [boundary tests](../test/host-metadata.test.mjs).

DSH `0.2.3-alpha.4` depends on Cordis `~4.2.0-alpha.3`, so the optional peer explicitly accepts `4.2.0-alpha.3`; DSH `0.4.0-alpha.1` depends on `~4.2.2-alpha.3`, so the peer also accepts `~4.2.2-alpha.3`. All four older tested hosts resolved Cordis `4.2.1`; exact Cordis `4.2.0-alpha.3` remains untested. Development still uses DSH `0.3.0-rc.2` and Cordis `4.2.0`.

### DSH 0.4 compatibility

The DSH 0.4 ToolsService no longer exposes `registered()`, using `getRegistration` together with `registrations` instead. The OPS tool adapter reads both surfaces and preserves the registered, admitted and visible three-state semantics for unconditional and conditional registrations, including scope inheritance. Under 0.4, PTC still binds only admitted active tools, `toolDefinitions(step)` returns active entries only, and conditionally disabled tools are not bound. `test/04-tools-compat.test.mjs` covers these paths with a fixture that mirrors the 0.4 registry semantics.

DSH 0.4 Cordis normalizes service names to colon form, while 0.3 publishes dot keys only. The browser client therefore does not import `@deepseek-ai/cordis` at runtime; it probes both `remote:opsSettings` and `remote.opsSettings`, and listens on the `remote` service for both `remote:pluginManager` and `remote.pluginManager` internal-service events, supporting 0.3 and 0.4.

Component-level checks ran against real DSH `0.4.0-alpha.1` packages: scope isolation, the conditional-registration three states, step snapshots, catalog reads, and `bindings()`/`toolDefinitions()` all passed with the real `ToolsService`, `tool-registry-ptc` and Cordis. A built checkout packed with `npm pack --ignore-scripts` (without the native worker) was installed through the official CLI into an isolated `DSH_HOME` web profile; `--dump-config` included `dsh-ops`, and the web server answered its tokenized URL with HTTP `200`. A 0.4 headless turn with the packaged worker was not run in that environment, so the 0.4 conclusion is limited to the component-level and install/boot checks above.

### Packaged worker checks for 0.5.9

On Linux x64, we installed the same candidate tarball on `0.2.3-alpha.3`, `0.2.3-alpha.4`, `0.3.0-rc.3`, `0.3.0-rc.4` using the official CLI and separate disposable DSH homes under the system temp directory. Set `disabled: true` on `agent-preset-registry` in the test headless profile only to exercise the OPS Standard fallback. After building the checkout, run the [smoke script](../scripts/host-smoke.mjs) from its root.

```sh
node scripts/host-smoke.mjs "$DSH_BIN" "$DSH_HOME"
```

The script uses a local Messages stub. Each host sent 26 tools in its main request, including five `ops_*` tools. The packaged worker read a random marker via `ops_inspect_local_file`, with `complete=false`, `worker-limit` and `failed=0`. All four runs exited 0. Coverage is limited to these headless turns. Two alpha.3 registry fixtures separately check admission and registration identity. #1254 restores both to the release gate, superseding their exclusion under TASK-0143.

### Earlier rc.1 checks

An isolated real `0.3.0-rc.1` host (its own `DSH_HOME` and profile; the
production profile was not read or written) loaded the bundle, put the `ops_*`
tools in the model request table, rendered the built settings page from the
shipped browser record, and executed `ops_inspect_local_file` through the
native worker. A headless Edge session then opened the same built settings page
inside an isolated rc.1 Web profile: the plugin manager listed the installed
`dsh-ops` row, the plugin detail page rendered its runtime cards, and the
settings page showed 12 switches in 9 groups with no console errors. The rc.1
default headless composition advertises 28 tools; with the unrelated
`tool-goal` row disabled by an overlay it advertises the 25 tools recorded for
the alpha.1 smoke, still including five `ops_*` tools. Commands, exit codes and
outputs are in
[the TASK-0134 rc.1 host smoke](<TASK-0134-W-R8-事实底座刷新与rc.1宿主冒烟证据.md>).

The following platform details are from the same rc.1 checks.

The rc.1 runtime keeps the 0.3 contracts OPS reads: `Symbol.for('cordis.root')`
scope root with the Cordis 4.1 property fallback, scoped PTC REPL
`inspect(...)` instead of top-level `return`, provider-owned
`executionInstructions` for output selection, and the injected live
`workingDirectory` service. rc.1 adds `JOB_OBJECT_LIMIT_BREAKAWAY_OK` to the
Windows Job object. That limit only lets a child created with
`CREATE_BREAKAWAY_FROM_JOB` leave; the rc.1 `@deepseek-ai/dsh-win32-process`
code never passes that creation flag, and a directed run of its exact spawn
helper showed the direct child and an inherited grandchild still die when the
Job closes. A positive control with `CREATE_BREAKAWAY_FROM_JOB` escaped as
declared, so the limit is real but inert for OPS worker and shell children (see
the same record).

## DSH 0.2.2 publication migration

All file reads/mutations and result share one scope-owned canonical source, not separate Native/PTC shadow definitions. Native retains its renderer and context-read evidence; values are Outcome.data. File operations retain the existing authoritative cwd, credential, CAS and sandbox bridge. PTC-only jobs and load_sdk remain separate.

Conditions and prompt assembly never change registration. Pending selection commits at step/end. Unchanged entitlement preserves definition identity. A real grant/source change conservatively replaces the shared registration: **other agents sharing that source also lose their previously captured toolSet**. The host reports UNKNOWN_TOOL before dispatch; fresh resolve restores eligible agents. Distinct sources remain independent. This is an availability limit, not per-agent snapshot isolation. An old step never acquires a new grant. Never replay automatically.

Late foreign ancestor sources retain their exact definitions, conditions and restrictions; fallback retires without copying into a child-owned layer. Cancellation vetoes any captured grant revoked during work. If a provider ignores abort, the bounded return is RESULT_UNKNOWN with unknown effects; inspect effects, never replay automatically. See [result budgets](result-budgets.md) for the shared result schema and PTC-only put fence.


From 0.5.3, consumer replacements select the official fallback and the OPS counterpart mutually exclusively during the host's step resolution. A conditional OPS source and the official fallback share one admission decision; unconditional counterparts use the same fallback mechanism. If the counterpart is unavailable, the official tool remains declared and callable. The scoped fallback preserves the original schema and execution callbacks. Existing restrictions, including restrictions added after a step was resolved, still revoke the fallback; original source changes invalidate its captured definition. Prompt assembly never mutates registrations, and there is no replacement pre-execute refusal. Foreign same-scope or conditional official definitions are left untouched rather than discarding their policy. If the host cannot see the fallback probe's scope linkage, OPS warns once for that agent and leaves the official definitions untouched.

Replacement controllers isolate `tools/change` and reconcile refreshes per agent (#953). A disposed Cordis fiber (`uid = null`) causes cached state to be removed and replacement shadows withdrawn even if `agent/disposed` has not arrived. Synchronous disposal during registration and queued callbacks cannot retain an inactive shadow. Ordinary errors for live agents emit a warning with the mode, agent and safely formatted error; other agents continue refreshing, and the affected agent can recover on a later refresh.

Shared publication also checks disposed and unloading fibers before setup, before queued execution and after registration (#953). Cancelled handles retain rejected readiness and report `pending: false`; ordinary errors still propagate synchronously for rollback. Controllers read the explicit `pending` / `settled` / `cancelled` / `failed` lease verdict rather than treating `pending: false` as landed: a cancelled registration is never cached as a live replacement shadow, bash layer or official-tool restriction. Replacement refresh and hide-official fail open on a cancelled lease (the official tools stay visible and callable) and retry on a later pass; bash admission clears the attempt without the per-generation failure latch, so a restarted inject republishes at the same generation. Registration during the legitimate loading phase remains allowed. Returned undo operations remain owed until withdrawal succeeds. If the root refuses lifetime effects, every caller fiber retains the shared queue so unloading one caller cannot discard a live sibling's withdrawal. Failed lifetime setup removes the cached queue; stopping the last owner cancels new publication while still draining owed withdrawals.

Publication refusals distinguish `PUBLICATION_IDENTITY_MISMATCH` (stale definition or missing step admission) from `PUBLICATION_GRANT_UNAVAILABLE` (missing eligible grants or conflicting dispatch). Capture the exact code alongside the scoped request tools and toolSet when investigating #784; these diagnostics do not establish that report's root cause.

The host can refuse a registry write while publishing a session append. OPS shares one cooldown per host root (25, 100, 400, then 1000 ms), stops at the first refusal, and keeps both pending registration and withdrawal work. Recovery does not require another session event. Deferred tools are unavailable until registered; current execution guards still reject withdrawn authority. Ordinary configuration errors are not retried. Warnings retain suppressed counts and report recovery; unloading a scope cancels its pending registration.

The retained explicit `hide-official` row remains strict: each selected counterpart must be an exact live OPS definition admitted by that step. A same-name foreign definition cannot satisfy readiness. Deferred permanent initialization errors reject awaited readiness and trigger attachment rollback; they do not become retry loops.

The shared result adapter preserves PTC's existing `j-` batch audit and legacy `r-` snapshot routes only under a verified live `run_code` parent. Worker checks still bind session, root and root identity; audit records cannot be released. Native permits only `ref://` page/release. A live admission ticket is rechecked across directory, confinement and cache preparation, and immediately before worker dispatch. Failed inspection or withdrawn admission refuses pre-dispatch work with no effects. Public prompt-change notices have no scope attribution, so another scope's prompt update can conservatively refuse an in-flight PTC preflight in the same host. No call is replayed.

PTC guidance is filled only after the public text waterfall confirms the executor's `tools:ptc-only` section. Shared callable file names do not establish presentation. Enabling the PTC row must leave the complete Native prompt and wire tool list unchanged, while the PTC assembly keeps its admitted SDK.

## Agent variables during presentation inspection (#954)

Presentation inspection passes the target agent as both `scope` and `agent`, with
the caller's cancellation signal. During tool activation, the SDK and official
replacement checks share the probe for that activation's `modelSelection`.
The host uses this selection to resolve `model` and `provider`. Independent
diagnostics omit the selection and use the agent defaults. Other variables,
including `cwd`, require a host variable provider. Probe identity ends when
assembly completes or throws.

## Source ownership

`src/presets/` owns built-in preset defaults. `src/consumer/` assembles built-in and external
consumers through one pipeline. Scoped publication lives in `src/publication/`, Native and typed
PTC projections in `src/projections/`, and shared worker execution in `src/execution/`. These are
internal paths, not public plugin-author imports. See [internal architecture](internal-architecture.md).

## Plugin manifest boundary

`dsh-plugin.json` describes the plugin to repository tooling and to a future manifest reader. The
running DSH 0.3 host does not act on most of what this file says, so nothing in OPS may depend on
it.

**`contributes` keys stay extension-only.** Every entry under `contributes` begins with `x-`: the
DSH 0.3 manifest reader registers only its own contribution kinds, and an `x-`-prefixed key is an
author extension with no reader in the running host. No slot, prompt section, tool namespace or
component row is created from `x-display`, `x-prompt-sections`, `x-tool-namespaces` or
`x-components`. They remain because `scripts/validate-manifest.mjs` and this repository use them as
the machine-checkable description of the plugin, and because a host release could claim one later.
Do not add an unprefixed contribution key expecting the Host to read it: an unprefixed key claims a
registered contract, and a manifest that claims one the Host ignores is wrong in a way nothing
validates. What actually mounts is the bundle row in `cordis.patch.yml`, the host registration in
`src/index.ts`, and the client's own slot registrations.

**`dsh.bundle.platforms` is omitted on purpose.** The field, when present, must be a nonempty list
of Node platform names (or `wsl`); the launcher validates it before reading the bundle patch, and an
unsupported Host skips the entire layer, keeps the saved selection and reports the reason through
`skippedBundles`. OPS supports exactly the three platforms its `package.json` `os` field already
admits (`win32`, `linux`, `darwin`), so a declaration would list all of them and change nothing,
while npm already refuses installation on any other platform. The field also cannot express
architecture: `win32-arm64` and `linux-arm64` pass `os`/`cpu` but have no shipped worker, so the
plugin loads and publishes no file tools. That gap needs a native payload, not a platform
declaration. The field earns its place only if a platform is dropped later: then it converts an
installed-but-inert plugin into an explicit `skippedBundles` reason instead of a silent empty tool
list.

## A temporary admission for an incompatible version

Two mechanisms admit a plugin the Host would otherwise refuse, and both are exact-pair grants, not
support statements. Use them only when a version mismatch is the single reason for the refusal.

`compatibility.json` lives in the profile directory, beside `package.json`, `pnpm-lock.yaml` and
`cordis.patch.yml`. It maps one exact `package@version` to a list of exact DSH runtime versions.
Writing it changes no dependency, no bundle selection and no patch layer. A missing file means no
exemptions. A malformed file never stops the profile from starting: the records its reader accepts
still apply, each rejected record is reported on stderr next to the plugin denial, and the file is
then treated as read-only, so granting or revoking refuses and asks for a manual repair rather than
overwriting the content. Neither a plugin upgrade nor a DSH upgrade inherits permission: a new pair
needs a new grant.

`dsh plugin` and the `plugin_manager` tool own the write:

```console
dsh plugin --profile <profile> version-exemptions
dsh plugin --profile <profile> allow-version <package@version> --dsh-version <exact> --accept-risk
dsh plugin --profile <profile> revoke-version <package@version> --dsh-version <exact>
```

`allow-version` prints the risk warning before saving, and the grant covers only that package
version on that DSH version. The Web page and the `plugin_manager` tool expose the same pair through
`list_version_exemptions` and `set_version_exemption`, which also require the explicit
`acceptRisk` acknowledgement. A refusal elsewhere is not waived by an exemption: a compatibility
refusal carries `incompatible-version` with each package's unmet `requirements`, while missing
services, peer problems and runtime errors keep their own diagnostics. An exempted plugin runs with
the incompatibility still present, so it may crash the application or corrupt data; grant it for a
named pair after reviewing the exact version, and revoke it once a compatible release exists.

## A whitelist does not hide `ops_bash` (#380)

In the pinned DSH tools API, `tools.restrict()` masks inherited registrations.
An agent's own registrations are resolved separately. OPS publishes Bash in the
agent's scope so its definition follows that session's authority and services;
an inherited-tool whitelist therefore cannot be assumed to remove `ops_bash`.
The fact that the same whitelist hides a globally registered file tool does not
prove it also hides the session's shell. A read-only sandbox is also a filesystem
permission mode, not a promise that every command tool is absent.

To stop OPS Bash publication, set `bash: false` in the built-in section of the single `dsh-ops`
row, or `shell: false` in an explicit consumer. Keep the other saved keys:

```yaml
standard:
  bash: false
```

Check every enabled mode row in the effective configuration: another row can
still publish its own tool for sessions of its preset. Apply the change through
the host settings or profile lifecycle, then verify a new session's tool list.
This switch controls OPS Bash; it does not disable independently installed
command tools.

Per-preset command denial requires a host execution policy that covers owned
tools, or a verified scoped mounting arrangement. Merely enabling a mode
row is not established as an isolation guarantee: the row also enumerates
already live agents when mounted. Before relying on such an arrangement,
verify both allowed and disallowed presets, existing and newly created sessions,
and actual invocation rejection. OPS does not rewrite the shared tool registry
to make inherited restrictions act on owned tools.

## A provider rejects `tool_addition` in an old conversation (#367)

OPS publishes tool definitions through the host registry. DSH records changes
to the available tool set and serializes provider messages; OPS does not construct
`tool_addition` blocks or choose their wire-message roles. The reported
`tool_addition blocks can only be in system messages` error is therefore a
host/provider serialization boundary, even when an OPS discovery change triggers it.

For a bounded diagnostic, choose the intended configuration before creating a
fresh session, then keep the tool set stable during that run. Configure any
`alwaysLoaded` discovery capabilities before session creation and avoid changing
selections or component settings mid-conversation. Disabling discovery removes
that progressive-publication trigger but also removes access to capabilities
that were available only through discovery. This does not repair retained history
or guarantee compatibility with every provider.

If the rejection persists, retain the exact host/plugin versions, provider/model,
request ID, added/removed tool names, and the smallest redacted message-role
fragment that demonstrates the invalid block. The host/provider adapter needs
that evidence; changing OPS tool names or editing historical message roles is
not a plugin-side serializer fix. [Issue #367](https://github.com/T-Auto/dsh-ops/issues/367)
tracks the reported trigger.

## `ops_discover_tools` is missing (#346)

First inspect the profile actually used by the application, using its own CLI.
Desktop uses its bundled CLI; the ordinary CLI does not manage the reserved
Desktop profile. For a non-Desktop test profile:

```console
dsh plugin --profile ops-test add dsh-ops@latest
dsh --profile ops-test --dump-config
dsh --profile ops-test --dump-config-schema
```

Replace `@latest` with the intended version or packed checkout when testing an
unpublished fix. Put `--profile` before `add` and package-manager arguments. The
effective configuration should contain the enabled single `dsh-ops` row, with global and
matching preset dynamic switches on (or an explicit integration with discovery enabled). Inspect
saved custom `presets`, overrides and duplicate bindings before adding another row. A stale profile missing discovery is a different
case from an enabled row whose publication stalls.

Presentation matters: ordinary Native scopes use `ops_discover_tools`; PTC scopes
use the PTC SDK loader under the host's `run_code` presentation. Check the scoped
assembled tools and presentation, not just a global registry or a prompt section
name. An empty discovery section alone does not identify the cause.

Host imports remain centralized in `src/adapter/dsh`, with type-only declarations and lazy runtime loading. The 0.3 host owns executor selection and captures a `ResolvedToolSet` before prompt assembly and pre-step. Stable conditional registrations expose committed discovery/PTC selection on the next step; prompt callbacks never publish tools. Request guidance reads the captured set, replacement fallbacks share step-time admission, and registry diagnostics use public `definitions()` without schema cloning. A missing live working-directory service is an infrastructure error, not permission to use the original session header as an execution directory. Runtime evidence must name the tested dependency graph and actual checks; version strings alone do not establish compatibility.

The original #346 report also describes an enabled row and a stalled publication
chain. The profile checks above do not prove that failure fixed. If the row is
enabled and the expected scoped tool remains absent, capture a minimal profile,
exact versions, Native/PTC mode, affected scoped schemas, and a timed lifecycle
trace showing the pending publication. Restart/new-session results are useful
comparisons, not proof that an indefinite hot-mount stall cannot recur.

## Host module instances

`scopeOf` and `scopeChainOf` come from `@deepseek-ai/dsh-scope`, which tags a context with
`Symbol('dsh.scope')` and keeps ancestry in a module-private `WeakMap`. A second copy therefore reads
nothing: `scopeOf` returns `undefined`, every ancestor lookup collapses to the key itself, and
creating a session fails with `Publication scope must match its registration context`. Two install
shapes can resolve such a copy: a `link:`ed development checkout resolves the copy inside that
checkout, and a profile install can resolve a copy another bundle hoisted into the profile tree
before the host's interception layer runs. When the bare resolution starts inside either tree, the
adapter re-points it at the copy the host's own entry (`process.argv[1]`) resolves, falling back to
the profile layer; every other resolution already is the host's. A re-pointed URL that names the
same file as the bare one is left alone, so a spelling difference cannot load the file twice. No
scope check is relaxed by that choice; the wrong copy simply never loads.
