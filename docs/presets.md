# Presets and the default mode

English | [中文](预设与默认模式.md)

`ops-ptc` is OPS's fifth enhanced built-in mode. The host composes sessions only from registered preset
declarations, so OPS no longer inserts a preset row from a bundle patch: the `dsh-ops` plugin registers
`ops-ptc` at apply time through the host preset registry. This page covers the registration, the fragment and
the sync script, how to make it the default, and the ordering required before disabling the plugin.

## Runtime registration

- **Entry point**: `src/index.ts` calls `registerOpsPtcPreset(root)` at the start of `apply`; the
  module is `src/presets/ops-ptc/register.ts`.
- **Registration**: once the host `agentPresets` service is available (`ctx.inject(['agentPresets'])`), the
  plugin calls `agentPresets.register(definition)`, and the fiber that owns the injection calls the returned
  release on disposal. One root registers once; a second apply does not register again.
- **Definition source**: the shipped `presets/ops-ptc.patch.yml` fragment (`package.json` `files` includes
  `presets`). The plugin does not parse YAML itself: it resolves the host `@deepseek-ai/dsh-app-boot` through
  `resolveAppBoot` (this package, the running host entry, then the profile layer) and calls its
  `loadOverlayPatches('dsh-ops', FRAGMENT_FILE)`, so `!!js` platform expressions stay data and are evaluated
  by the host loader. It then finds the declaration with `name: '@deepseek-ai/dsh-agent-preset'` and
  `config.id: 'ops-ptc'`, verifies that `plugins` is non-empty, and hands it to the registry. An unresolvable
  app-boot or fragment only warns and leaves the preset unavailable.
- **Consequences**: there is no `ops-ptc` preset row in the plugin manager; the preset and the `ops_*` tool
  surface belong to the same `dsh-ops` row. Enabling the row brings both; disabling or unloading it releases
  the registration and removes both. A missing or malformed fragment, a host without the preset registry, or a
  rejected registration only warns once and leaves the preset unavailable; it never takes down the plugin row
  or its tools.

## The fragment and the sync script

`presets/ops-ptc.patch.yml` is generated; do not hand-edit it:

- Source: `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`; the generator
  `scripts/sync-preset-ops-ptc.mjs` edits the upstream text at anchored lines, preserving `!!js` expressions,
  comments and their expression form, then parses the result to self-check.
- Identity inside the fragment: the declaration id is `preset-ops-ptc` (an internal fragment identifier, not a
  bundle row and not a plugin-manager row), and the preset's `id` / `name` / `description` / `order` are
  `ops-ptc` / `OPS (PTC)` / a one-sentence description / `6`. The fragment keeps upstream `config.plugins`
  byte for byte. Registration removes only the rows in `COMPACT_PLUGIN_DROP` (the shell, file/search, job,
  schedule, skill, ask-user, web, document, and plugin-manager rows) and mounts every other upstream row.
  Besides the identity rows, `delegation`, and the PTC row of either host dialect, this keeps the upstream
  `compaction` group (`compaction-basic`, `command-compact`, `tool-result-pruner`), `command-goal`,
  `tool-goal`, `planning` (`plan-mode`), `tool-todo`, and `present`; the `run_code` JSON directory has no
  equivalent for those capabilities (#1139, #1209). The `delegation` group's workflow plugins are disabled
  upstream.
- The file header records the source and its `sha256`; the generator writes the new digest.

Common commands:

```console
node scripts/sync-preset-ops-ptc.mjs              # regenerate the fragment
node scripts/sync-preset-ops-ptc.mjs --check      # verify drift; exit code 1 on drift
node scripts/sync-preset-ops-ptc.mjs --stdout     # print it, write nothing
node scripts/sync-preset-ops-ptc.mjs --source <ptc.patch.yml or its directory> [--out <file>]
```

Source resolution tries `--source`, `DSH_WEB_APP_PRESETS`, package resolution of
`@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`, an upward `node_modules` walk, and finally the copy shipped
with an installed `@deepseek-ai/dsh`. An unresolvable source is a failure, never a quiet pass. Re-run the script
after upgrading the host and review the diff; `--check` fits a local verification step.

## Making `ops-ptc` the default (one-shot action)

`dsh-ops` never changes the default preset on its own. The plugin's detail page carries one button — **Make
OPS (PTC) the default** — that writes `selectedDefault: ops-ptc` exactly once, through the same host settings
mechanism the Agent presets settings page uses. There is no switch, and no default preset is baked into the
bundle:

- **Pressing the button**: while the `ops-ptc` preset is registered, the plugin writes
  `selectedDefault: ops-ptc` on `agent-preset-registry` — the same volatile field the Agent presets settings
  page writes. That click is the only thing that overrides a manual choice.
- **Doing nothing**: nothing is written. Apply and a remount caused by saving another switch leave the current
  default alone, so a preset picked on the settings page survives restarts.
- **Disabling or unloading the `dsh-ops` row**: releases the registration, then checks the live default. If it still
  names `ops-ptc`, the row lease restores the host's `config.default`; a default naming any other preset is never
  rewritten. A missing or rejecting settings service reports the leftover and asks the operator to choose another
  default instead of pretending the profile was repaired.
- The button answers with a status: `applied`, `no-update` (it is already the default), or `unavailable`/`failed`
  with the reason — the preset is not registered, the host settings service is missing, or the write was rejected.
- The written value persists through the host settings layer into the profile's `cordis.patch.yml` (an
  `agent-preset-registry` override) and survives a restart. Saving another switch on the row remounts the fiber
  without touching it.
- The action only changes the default preset choice; it changes no tool surface, permission or preset content.

In the host picker the preset is named `OPS (PTC)` and described as
"代码驱动的 PTC 工具面，由 dsh-ops 的 ops_* 工具扩展。".

## Setting another default preset manually

`ops-ptc` becomes the default only through the button above (or the settings page). Removing the row restores the
host default only when the current selection is still `ops-ptc`; it never restores `ops-ptc` itself. Other default
presets are still decided by the host/operator:

- **Host Agent presets settings page**: picking an already registered preset such as `standard` or `ptc`
  persists `selectedDefault`.
- **Explicit profile patch** (paste into `$DSH_HOME/profiles/<profile>/cordis.patch.yml`):

```yaml
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  config:
    default: standard
    selectedDefault: standard
```

`default` is the deployment default used when no user selection exists; `selectedDefault` is the user-level
default new sessions resolve first, and it is what the settings page writes. **An id-targeted patch does not
deep-merge**: it replaces the matched row's whole `config`, so restate both keys. A profile without the
`dsh-web-app` bundle never loads the `agent-preset-registry` row: the patch prints one non-fatal
`patch: entry "agent-preset-registry" not found` and is skipped, the settings page does not exist, and the
default comes from that profile's own composition.

### Risks and rollback

- **After pressing the button**: the choice is an ordinary settings-page selection, so it survives restarts. If the
  row is removed while this choice is still active, the lease restores the host default instead of stranding it.
- **Before disabling or unloading**: no manual rewrite is required while the default is `ops-ptc`; the row handles
  that case. A default belonging to another preset is left exactly as the operator chose it. If restoration cannot
  be persisted, choose another default on the settings page after the warning.
- A missing fragment or a host upgrade that breaks parsing leaves the preset unavailable while the tools keep
  working; the default preset stays untouched and the button reports `unavailable`. Regenerate the fragment and
  restart the host to recover.
- Not finding an `ops-ptc` preset row in the plugin manager is by design; do not add a declaration by hand.
- Existing sessions keep the composition they already bound; changing the default only affects sessions created
  afterwards.

## Differences from the official PTC preset

| Item | Official PTC (`ptc`) | OPS PTC (`ops-ptc`) |
| --- | --- | --- |
| Preset declaration | `dsh-web-app` bundle's `presets/ptc.patch.yml` | registered at runtime by `dsh-ops` at apply time; definition from the shipped `presets/ops-ptc.patch.yml` fragment |
| Plugin-manager row | a dedicated preset row | no preset row; lives and dies with the `dsh-ops` row |
| Publication surface | official PTC tools | The OPS JSON directory exposes `ops_discover_tool` and `ops_tool_info` as `run_code` bindings; no `ops_load_sdk` or resident file tools. The plugin-level `ops_status` diagnosis is mounted for every built-in mode and is not a directory entry |
| Compaction | official `compaction-basic` | Keeps the upstream `compaction` group (`compaction-basic`, `command-compact`, `tool-result-pruner`) because the JSON directory has no equivalent (#1209) |
| Subagent delegation | upstream `delegation` group | Retains the upstream `delegation` group (`subagent`, `subagent_fork`, and `subagent-control`) because the `run_code` directory has no equivalent (#1139). The group's workflow plugins are disabled upstream |
| Goal, todo, present and plan mode | upstream `tool-goal` / `command-goal`, `tool-todo`, `present`, and `planning` / `plan-mode` rows | Retains the same upstream rows and keeps their tools visible beside the directory: `create_goal`, `get_goal`, `update_goal`, `todo_write`, `present`, and `exit_plan_mode` (#1209) |
| Batch-call guidance | none | `batchingGuidance`: defaults true in code and the packaged `ops-ptc` section, including legacy whole-row overrides that omit the section; explicit false disables it; one lesson riding the first accepted pre-step batch, then shape notices for root `run_code` programs (`bypass`/`plan`/`shape`, each latched per turn and re-armed by compliance); both are delivered as user-role messages that enter logged history, with the lesson under `dsh-ops:batching-guidance` and corrections under `dsh-ops:batching-notice` (no plugin envelope); text in the editable `prompts/batching-guidance.md` |
| Single-row section | `ptc` | `ops-ptc` (`enabled`, `dynamicTools`, `toolIndexFile`, `batchingGuidance`; no `bashPath` or `disclosurePolicy`) |
| Default preset | decided by the host/operator | set once by the detail page's button (`applied`/`no-update`); never forced; unloading restores the host default only when the current selection is still `ops-ptc` |
| Ordering | order 2 | order 6, sorted after the official rows |

The contrast arm is directory discovery versus the typed SDK: `ptc` keeps the official typed surface,
while `ops-ptc` publishes the JSON directory first and mounts a selected executor on the next step. See the OPS PTC mode section of the [configuration reference](configuration-reference.md) for trigger
conditions, delivery and how to edit the text file.

## See also

- [Configuration reference](configuration-reference.md) — every key and default of the `ops-ptc` section
- [Component reference](component-reference.md) — the `dsh-ops/mode-ops-ptc` legacy row versus the merged section
- [Dynamic tool directory](dynamic-tool-directory.md) — `dynamicTools` and next-turn visibility of `ops_load_sdk`
