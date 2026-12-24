# Native tool-registry and publication contract (DSH `>=0.3.0-rc.1 <0.3.1-0`)

This record replaces the pre-0.3 Executor construction note. The declared host
line is `>=0.3.0-rc.1 <0.3.1-0` (`engines.dsh`,
`peerDependencies["@deepseek-ai/dsh"]`). No 0.2.x host and no later 0.3 host is
a supported target.

## Roots and registration

| Item | Current contract |
| --- | --- |
| Native root | `@deepseek-ai/dsh-tool-registry-native` exports `NativeToolRegistry`; `ctx.tools.setRoot(new NativeToolRegistry())` selects it |
| PTC root | `@deepseek-ai/dsh-tool-registry-ptc` exports `PtcToolRegistry`; `new PtcToolRegistry(ctx, { name, host: 'bound' }).mountRoot()` selects it and owns the `tools:ptc-only` / `tools:sdk` sections |
| Native entries | `NativeToolRegistry.get` / `getAll` expose the scope's native registrations after shadowing and restrictions |
| PTC entries | `PtcToolRegistry.getAll()` exposes only the program entry (`run_code`); program bindings are resolved per captured `ToolStep` through `bindings()` / `declaredBy()` |
| Composition | `ctx.tools.include(registry)` composes live registries; `ctx.tools.restrict({ allow?, deny? })` is the only scope mask; `ctx.tools.guard()` is the monotonic execution guard |
| Model step | `ToolStep.capture(tools, agent)` is synchronous and owns the step's declarations; `agent`, `toolStep` and `exec` carriers are the 0.3 names |
| Host surface | The plugin boundary reads `registered`, `registrations.getAll`, `names`, `selectRoot`, `get`, `getAll`, `register`, `include`, `restrict` and `guard`; it does not read `resolve`, `definitions`, `schemas` or `executable` |

The legacy executor packages (`@deepseek-ai/dsh-tool-executor-native` /
`-ptc`), `setExecutor`, `ToolExecutor` and the pre-0.3 conditional registration
shape are outside this contract. `test/lib/executor-packages.mjs` and
`test/lib/executor.mjs` still carry their historical fallback helper branches;
the supported host line and the release-gate suites do not use them.

## Publication

1. A publication acquires a canonical definition and grants it to an exact
   agent scope (`src/publication/registrar.ts`).
2. The registrar publishes the definition through the host's
   `ctx.tools.include()` view, with `whenSync` gating admission per scope. The
   registered identity stays readable while an unselected conditional binding
   is not admitted by the selected root.
3. Native providers (`src/publication/providers.ts`) and replacement controllers
   publish through the same scoped registration and `restrict({ deny })` mask;
   they never mutate the shared `ctx.tools` object.
4. Dispatch re-checks the captured step identity (`PUBLICATION_IDENTITY_MISMATCH`
   when the definition is stale or the step is not admitted). PTC wiring uses
   the real `PtcToolRegistry` root; a presentation probe is marked by exact
   assembly-context identity.

## Release-gate contract

`scripts/verify-gate.mjs` requires two suites on every platform:

- `native-tools-registration` — registration, conditional admission, captured
  `ToolStep` identity, presentation probes, the complete 0.3 service surface
  and the scope name view.
- `native-publication` — provider publication, conditional grants, replacement
  scope restrictions, presentation retirement and the named rejection of an
  incomplete tools service.

Both suites use the installed `>=0.3.0-rc.1 <0.3.1-0` packages and real host
boots. They do not skip by platform. The gate fails when either suite file is
missing, when it is not executed, when it is skipped, or when it fails; those
checks are exercised as positive and negative cases by
`test/verify-gate.test.mjs`. Artifact failures, `--keep-going`, `--json` and the
platform skip list remain unchanged.

## Old assertion disposition

| Old suite / check | Destination |
| --- | --- |
| `alpha3-tools-compat`: scope selection and conditional per-scope admission | `native-tools-registration` — native/PTC root selection, conditional registration, snapshot and stale-step checks |
| `alpha3-tools-compat`: registered-but-unadmitted identity | `native-tools-registration` — registered identity, definitions view, no-step admission and revocation |
| `alpha3-tools-compat`: presentation probes with `toolStep` | `native-tools-registration` — both roots, probe identity and PTC-only verdict |
| `alpha3-tools-compat`: surface, providers, diagnostics, result-admission, job-wait | Existing real-host suites: `native-providers-view`, `integration-diagnostics`, `context-root`, `publication-root-guard`, `job-wait-guidance` |
| `alpha3-tools-compat`: result storage without `schemas()` and `rootOf` | Existing real-host suites: `result-storage-host`, `context-root` |
| `alpha3-tools-compat`: session-shell restrictable names | Existing `shells-session` / `scoped-tools-delay` suites; `native-tools-registration` checks the same `names(scope).restrictable` view |
| `alpha3-tools-compat`: incomplete tools service | `native-tools-registration` — complete 0.3 surface, legacy-looking service rejected, no `AggregateError` |
| `alpha3-publication-compat`: conditional grants and `toolStep` identity | `native-publication` — `publishedDefinition`, identity, step execute and stale-step rejection |
| `alpha3-publication-compat`: replacements hide PTC officials before `ops_load_sdk` | `native-publication` — real PTC root, conditional leases, scope restriction, presentation retirement and lift |
| `alpha3-publication-compat`: official-tool-hiding | Existing `official-tool-hiding` real-host suite |
| `alpha3-publication-compat`: PTC/native/discovery controller publication | Existing `probe-isolation` v0.3, `discovery-composition`, `ptc-registry` and `native-providers-view` suites; `native-publication` covers provider publication and withdrawal |
| `alpha3-publication-compat`: unknown tools service | `native-publication` — one named error, no `AggregateError` |
| `alpha3-publication-compat`: foreign step in Native replacement assembly | Existing `replacements-admission` real-host suite |

The old alpha.3 fixture's synthetic `registered`/`getName` cycle guards and
0.2 `toolSet`/`legacy` branches are not ported: they asserted the fixture itself
or a removed host contract, not the `>=0.3.0-rc.1 <0.3.1-0` API.

## History

`alpha3-tools-compat` and `alpha3-publication-compat` were the 0.2.3-alpha.3
dialect record; that host is outside the supported surface and both files were
removed. Assertions that still describe the current behavior moved to the two
native suites above. Subsystem checks that already have dedicated real-host
suites (presentation, result admission, job-wait guidance, official-tool
hiding, controller mount and replacement admission) remain in those suites
instead of being duplicated here.
