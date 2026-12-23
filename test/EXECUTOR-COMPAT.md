# Executor construction compatibility record (DSH 0.3.0-alpha.1, revalidated on 0.3.0-rc.1)

Task: TASK-0079. Scope: `test/` and the auxiliary benchmark tree only. Production code, `package.json`,
`package-lock.json`, and `prepareStep` are unchanged.

> **Version scope.** The constructor and registry contract below was measured on
> DSH `0.3.0-alpha.1` (TASK-0079). The current declaration admits exactly
> `0.3.0-alpha.1 || 0.3.0-rc.1`; no 0.2.x host and no later 0.3 host is declared.
> The rc.1 tree keeps the same `NativeToolRegistry` / `PtcToolRegistry` contract:
> `packages/core/tool-registry-native/src` and
> `packages/core/tool-registry-ptc/src` are byte-identical between the two hosts
> (TASK-0125 §3, §6.1 items 6–8). The `0.3.0-alpha.1` values and commands below
> describe that historical measurement. The rc.1 revalidation is the
> [TASK-0134 rc.1 host smoke](<../docs/TASK-0134-W-R8-事实底座刷新与rc.1宿主冒烟证据.md>),
> which executed an OPS tool through the real 0.3.0-rc.1 host registry root.

## Contract change

DSH 0.3.0-alpha.1 renamed the two executor packages and replaced their executor
classes with registries selected as the scope root:

| Item | Before (0.2.3-alpha.2) | After (0.3.0-alpha.1) |
| --- | --- | --- |
| Native package | `@deepseek-ai/dsh-tool-executor-native` | `@deepseek-ai/dsh-tool-registry-native` |
| Native class | `NativeToolExecutor(ctx, maxParallel?)` | `NativeToolRegistry(label?)` |
| Native selection | `ctx.tools.setExecutor(new NativeToolExecutor(ctx))` | `ctx.tools.setRoot(new NativeToolRegistry())` |
| PTC package | `@deepseek-ai/dsh-tool-executor-ptc` | `@deepseek-ai/dsh-tool-registry-ptc` |
| PTC class | `PtcExecutor(ctx, config?, maxParallel?)` | `PtcToolRegistry(ctx, options)` |
| PTC selection | `ctx.tools.setExecutor(new PtcExecutor(ctx))`; the executor owned `tools:ptc-only`/`tools:sdk` sections | `new PtcToolRegistry(ctx, { name, config?, host? }).mountRoot()`; `mountRoot()` selects the root and owns both prompt sections |
| PTC program entry | implicit `RUN_CODE_NAME` from the executor | required `options.name`; the shipped plugin passes `RUN_CODE_NAME`, `host: 'bound'`, and its config |
| PTC utilities | `jsonSchemaToTs`, `renderToolsSdk` from `dsh-tool-executor-ptc` | same exports from `dsh-tool-registry-ptc` |
| Plugin names | `native-tool-executor`, `ptc-tool-executor` | `native-tool-registry`, `ptc-tool-registry` |

`PtcToolRegistry.mountRoot()` is not optional: constructing the registry alone
does not select a root and does not publish the PTC prompt sections. This is
why the old `new Executor(ctx)` shape cannot be kept and why the fix cannot be
only a package-specifier rename.

## Per-call-site record

| # | Call site | Old writing | New writing | Difference |
| --- | --- | --- | --- | --- |
| 1 | `test/lib/executor-packages.mjs` (new helper) | none | `importExecutorPackage(current, legacy)` dynamically imports the registry package and falls back to the executor package only when the registry package itself is absent | Keeps one fixture layer usable on both dependency lines. A failure inside an installed package is rethrown instead of masked by the fallback. |
| 2 | `test/lib/executor.mjs` `selectExecutor()` | `const Executor = native.NativeToolExecutor : ptc.PtcExecutor; ctx.tools.setExecutor(new Executor(ctx))` | When `tools.setRoot` and `NativeToolRegistry` exist: `setRoot(new NativeToolRegistry())` for native; `new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, host: 'bound' }).mountRoot()` for PTC. Otherwise keep the legacy `setExecutor(new Executor(ctx))` path | Constructor arity and selection API differ; PTC also needs `mountRoot()` for root selection and prompt sections. The legacy branch remains in the helper for the 0.2 dependency line, which the current declaration no longer admits. |
| 3 | `test/lib/agent-loop.mjs` plugin mount | `import * as NativeExecutor/PtcExecutor from '@deepseek-ai/dsh-tool-executor-*'`; `ctx.plugin(ptcMode ? PtcExecutor : NativeExecutor, {})` | Modules come from `executor-packages.mjs` as `NativeTools`/`PtcTools`; same `ctx.plugin(...)` mount | Only the module identity changes: 0.3 `apply()` calls `setRoot` internally, 0.2 `apply()` calls `setExecutor`. |
| 4 | `test/lib/host.mjs` `bootHost()` | dynamic `import(toolsMode === 'ptc' ? '@deepseek-ai/dsh-tool-executor-ptc' : '@deepseek-ai/dsh-tool-executor-native')` | static import of `NativeTools`/`PtcTools` from `executor-packages.mjs`; plugin mount unchanged | The package resolution now follows the installed generation once per process instead of naming the legacy package in the boot helper. |
| 5 | `test/lib/prompt-injection-host.mjs` | `import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'`; `ctx.plugin(NativeExecutor)` | `nativeTools as NativeTools` from `executor-packages.mjs`; `ctx.plugin(NativeTools)` | Same plugin, resolved for either package generation. |
| 6 | `test/niubash-security-host.test.mjs` | `import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'`; plugin list contains `NativeExecutor` | `nativeTools as NativeTools` from `executor-packages.mjs`; plugin list contains `NativeTools` | Same mount point; 0.3 installs the native registry root instead of the native executor. |
| 7 | `test/ptc.test.mjs` (two real-host setups) | `ctx.plugin(await import('@deepseek-ai/dsh-tool-executor-native'), {})` | `ctx.plugin(NativeTools, {})` with `NativeTools` imported from `executor-packages.mjs` | Removes the hard-coded legacy package from both host boots. |
| 8 | auxiliary host harness (removed with the benchmark tree) | `import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'`; `ctx.plugin(NativeExecutor, {})` | `nativeTools as NativeTools` from `../../test/lib/executor-packages.mjs`; `ctx.plugin(NativeTools, {})` | The harness booted against either installed generation. |
| 9 | auxiliary run harness (removed with the benchmark tree) | `import * as PtcExecutor from '@deepseek-ai/dsh-tool-executor-ptc'`; `ctx.plugin(PtcExecutor, {})` | `ptcTools as PtcTools` from `../test/lib/executor-packages.mjs`; `ctx.plugin(PtcTools, {})` | Same PTC plugin, resolved for either package generation. |
| 10 | `test/batching-examples.test.mjs`, `test/docx-host.test.mjs`, `test/file-sdk-render.test.mjs`, `test/pdf-host.test.mjs`, `test/ptc-sdk.test.mjs`, `test/ptc-schema.test.mjs`, `test/ptc-outcome.test.mjs`, `test/table-host.test.mjs` | `import { jsonSchemaToTs } from '@deepseek-ai/dsh-tool-executor-ptc'` or `import { renderToolsSdk } from '@deepseek-ai/dsh-tool-executor-ptc'` | same named imports from `test/lib/executor-packages.mjs`, which re-exports them from the installed PTC package | The utilities themselves are unchanged; only the package that owns them moved. |

`test/preset-registration.test.mjs` is deliberately not touched: it exercises
preset row selection, not Executor construction, and its version-dependent rows
belong to the dependency/preset adaptation. `test/ptc-declaration-surface.test.mjs`
still has a local helper named `setExecutor`; that is a test-local function name,
not `ctx.tools.setExecutor`.

## Why the eight suites stopped at "Executor is not a constructor"

The eight suites named by the C1 isolation record — `canonical-projection-prototype`,
`download-guard-dispatch`, `job-wait-guidance`, `presentation-context`,
`prompt-ownership`, `ptc-declaration-surface`, `ptc-directory`,
`scoped-native-inheritance` — all route their mode switches through
`test/lib/executor.mjs#selectExecutor()`. With the 0.3 packages installed, the
old `native.NativeToolExecutor`/`ptc.PtcExecutor` properties are `undefined`, so
`new Executor(ctx)` threw before any assertion ran. The first error after this
fix should be the next unimplemented 0.3 contract (`tools.resolve`, migrated by
the sibling resolve task), not the constructor. This record does not claim the
eight suites pass end to end.

## Verification evidence

Isolated 0.3 copy: extracted C1 dependency candidate commit `20e8f926` into a
system-temp directory, ran `npm ci --ignore-scripts` (Node 24.22.1; the
repository engine range is a warning only) and `npm run build` there. The
installed packages included `@deepseek-ai/dsh-tools`,
`@deepseek-ai/dsh-tool-registry-native`, and
`@deepseek-ai/dsh-tool-registry-ptc` at `0.3.0-alpha.1`. The working tree's
`test/lib/executor.mjs` and the new `test/lib/executor-packages.mjs` were
overlaid only in that copy; nothing outside the task worktree was edited.

- Before the fix, the eight suites failed at `test/lib/executor.mjs:10` with
  `TypeError: Executor is not a constructor`; the same C1 log showed the
  constructor-first error in more suites, and the eight assigned here all route
  their mode switches through this helper.
- After the fix, a single run of the eight suites on the 0.3 copy produced
  **0** occurrences of `is not a constructor`. Their first failures are the
  next unaffected 0.3 contract gaps: `tools.resolve is not a function`
  (`prepareStep`, owned by the sibling resolve task), and for
  `ptc-directory` an assertion before that path. One target suite,
  `presentation-context`, passed all five checks on 0.3.
- `ptc-schema` (2 checks), `ptc-outcome` (17 checks), and `file-sdk-render`
  (15 checks) passed on the same 0.3 copy, covering the moved
  `jsonSchemaToTs` export.
- A helper-load probe on the 0.3 copy resolved
  `NativeToolRegistry`/`PtcToolRegistry` and imported `host.mjs`,
  `agent-loop.mjs`, `prompt-injection-host.mjs`, and the auxiliary host harness
  successfully. The auxiliary run harness was checked syntactically.
- A fallback probe against the pre-0.3 `node_modules` resolved
  `NativeToolExecutor`, `PtcExecutor`, `jsonSchemaToTs`, and `renderToolsSdk`
  through the same helper, so the legacy dependency line still loads.

The exact commands and result excerpts are in the task report. No full
`npm run verify`, typecheck, or complete test sweep was run; the acceptance
commands are deliberately limited to the target and adjacent suites.

## rc.1 status

- The published `@deepseek-ai/dsh-tool-registry-native` and
  `@deepseek-ai/dsh-tool-registry-ptc` sources are byte-identical in the
  `0.3.0-alpha.1` and `0.3.0-rc.1` trees (TASK-0125 §3), so the constructor and
  `mountRoot()` contract above carries over without a code change.
- The declaration now names exactly `0.3.0-alpha.1 || 0.3.0-rc.1`. The legacy
  `setExecutor` branch and the 0.2 fixture helper stay for old installations,
  but no 0.2.x host is a supported target.
- The rc.1 host smoke executed `ops_inspect_local_file` through the real host's
  registry root and native worker (TASK-0134 record §3.5). It did not re-run the
  eight-suite alpha.1 construction probe, so this section claims contract
  equivalence from the unchanged package sources, not a second eight-suite run.
