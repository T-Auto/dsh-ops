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
- **Mount readiness**: a native or integration row waits for its native publication and for the replacement
  controller's initial scope pass, including any restriction deferred by host re-entry, before its `apply`
  resolves. Applying such a row to an existing Agent therefore cannot leave the official tools it replaces
  visible for the first model step. A single Agent's failed native publication is logged and isolated, so
  its official tools stay available without rejecting the row apply. PTC rows are not covered by this
  guarantee; their readiness follows the PTC projection's own attachment.

## The fragment and the sync script

`presets/ops-ptc.patch.yml` is generated; do not hand-edit it:

- Source: `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`; the generator
  `scripts/sync-preset-ops-ptc.mjs` edits the upstream text at anchored lines, preserving `!!js` expressions,
  comments and their expression form, then parses the result to self-check.
- Identity inside the fragment: the declaration id is `preset-ops-ptc` (an internal fragment identifier, not a
  bundle row and not a plugin-manager row), and the preset's `id` / `name` / `description` / `order` are
  `ops-ptc` / `OPS (PTC)` / a one-sentence description / `6`. The fragment keeps upstream `config.plugins`
  byte for byte. Registration keeps upstream goal, planning, compaction, todo, presentation, persona,
  progress updates, instructions, time context, the flattened subagent rows, the PTC row,
  `skill-filesystem` (with upstream directories), `tool-skill`, and the official capability rows
  with no OPS replacement: jobs, schedule, web, document, plugin manager, plus `tool-fs` solely for
  the host `read_image` binding.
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
"Code-driven PTC tool surface, extended by dsh-ops ops_* tools." The host preset schema carries one
unlocalized description string and only translates its own built-in preset ids, so the shipped fragment uses
this English default in every UI locale.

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
| Publication surface | Official PTC tools | Resident OPS bindings and skills, plus `ops_bash` by default. In the first `run_code` round call `tools.ops_bash({...})` directly; extra catalog tools use `ops_discover_tool` and `ops_tool_info`. The `ops_status` diagnostic is separate. |
| Compaction | Official `compaction-basic` | The upstream `compaction` group is enabled by default. Overrides change only `compaction-basic` settings. |
| Subagent delegation | top-level subagent rows (`tool-subagent-control`, `tool-subagent`, `tool-subagent-fork`) | Retains the upstream subagent rows because the `run_code` directory has no equivalent (#1139). The lock keeps `list_agents`, `send_message`, `wait_agent`, `list_subagent_models`, `subagent`, `subagent_fork` and `skill` visible; `interrupt_agent` stays disabled upstream |
| Restored official tools | jobs, schedule, web, document, plugin manager and `read_image` | These upstream rows stay mounted because OPS has no equivalent; the surface lock exempts their tools from the strict directory lock. `tool-fs` is kept for `read_image` while its other file tools stay hidden, and `progress-updates` supplies the official progress prompt section |
| Batch-call guidance | Off by default; opting in uses the legacy user-role lesson and notices | With `batchingGuidance` and `promptPolicy` on (default), system guidance uses only examples admitted this step. No opening user-role lesson; only file-tool bypass can trigger a notice. |
| Single-row section | `ptc` | `ops-ptc` (`enabled`, `dynamicTools`, `toolIndexFile`, `maxCatalogEntries`, `maxCatalogBytes`, `instructionFileCandidates`, `personaSuffix`, `compactionThresholdRatio`, `compactionRetries`, `batchingGuidance`; `bash`, `bashPath`, `publishBashTool`, `allowSystemShellFallback`, `disclosurePolicy` and `residentTools` via YAML) |
| Default preset | decided by the host/operator | set once by the detail page's button (`applied`/`no-update`); never forced; unloading restores the host default only when the current selection is still `ops-ptc` |
| Ordering | order 3 | order 6, sorted after the official rows |

See the OPS PTC section of the [configuration reference](configuration-reference.md) for startup tools, directory selection and guidance settings.

## See also

- [Configuration reference](configuration-reference.md) — every key and default of the `ops-ptc` section
- [Component reference](component-reference.md) — the single row's per-preset sections versus the retired mode rows
- [Dynamic tool directory](dynamic-tool-directory.md) — `dynamicTools` and next-turn visibility of `ops_load_sdk`
