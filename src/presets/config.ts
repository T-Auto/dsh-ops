/**
 * Configuration for a mode row.
 *
 * A mode row carries the file/PTC resolver settings it needs and accepts the
 * compatibility keys older rows used, so one validator owns every accepted key
 * and a malformed row still fails loud and names the offending key.
 */
import path from 'node:path'
import { LEGACY_FASTCTX_KEYS, resolveConfig, type ResolvedConfig } from '../config.js'
import { parsePtcConfig, type DisclosurePolicy, type PtcConfig } from '../ptc/config.js'
import { editable, settingsConfig, type Field } from '../settings/schema.js'
import { configObject } from '../settings/schema.js'
import { MODE_PLANS } from './defaults.js'
import type { ModeId } from './types.js'

/** Maximum UTF-8 byte length accepted for `ops-ptc` `personaSuffix`. */
export const MAX_PERSONA_SUFFIX_BYTES = 8192
/** Maximum line count accepted for `ops-ptc` `personaSuffix`. */
export const MAX_PERSONA_SUFFIX_LINES = 120

/** One mode row's resolved configuration. */
export interface ModeConfig extends ResolvedConfig {
  allowedTools: PtcConfig['allowedTools']
  toolIndexFile: PtcConfig['toolIndexFile']
  /** Explicit user-catalog capacity; omitted keeps the 256-entry/256-KiB defaults. */
  maxCatalogEntries?: PtcConfig['maxCatalogEntries']
  maxCatalogBytes?: PtcConfig['maxCatalogBytes']
  pinnedHostTools?: PtcConfig['pinnedHostTools']
  ignoredHostTools?: PtcConfig['ignoredHostTools']
  /** Instruction files the `ops-ptc` preset's `agent-instructions` row looks for; undefined keeps the host default. */
  instructionFileCandidates: readonly string[] | undefined
  /** Optional persona suffix appended to the `ops-ptc` preset's `persona` row; undefined keeps upstream untouched. */
  personaSuffix: string | undefined
  /** Optional `thresholdRatio` for `ops-ptc`'s `compaction-basic` row. */
  compactionThresholdRatio: number | undefined
  /** Optional `compactionRetries` for `ops-ptc`'s `compaction-basic` row. */
  compactionRetries: number | undefined
  alwaysLoaded: PtcConfig['alwaysLoaded']
  /** Explicit first-round disclosure tier; the default 'on-demand' is the legacy path (#986). */
  disclosurePolicy: DisclosurePolicy
  /** Publish Bash for this preset's sessions. */
  bash: boolean
  /** Hide the official Windows shell by default while Bash is available. */
  hidePwsh: boolean
  /** Hide the official file tools this mode replaces (gated by the bundle switch). */
  hideOfficialTools: boolean
  /** Publish the discovery entry to this preset's sessions (gated by the bundle switch). */
  dynamicTools: boolean
  /** Publish baseline file tools independently of progressive discovery. */
  residentTools: boolean
  /** Append batching guidance to PTC tool results (YAML-only; defaults on for OPS PTC). */
  batchingGuidance: boolean
  /** Emit one structured line per delivered batching notice (YAML-only diagnostics). */
  batchingTelemetry: boolean
}

/** Every key a mode row accepts: the settings each enhanced preset really reads. */
export const MODE_CONFIG_KEYS: readonly string[] = Object.freeze([
  ...LEGACY_FASTCTX_KEYS,
  'binaryPath', 'required', 'denyCredentialReads', 'promptPolicy', 'extraGuidance',
  'bashPath', 'publishBashTool', 'allowSystemShellFallback', 'configUpdateVersion',
  'spillRetentionDays', 'spillTotalBudgetMiB', 'spillSweepEnabled',
  'allowedTools', 'alwaysLoaded', 'disclosurePolicy', 'toolIndexFile', 'pinnedHostTools', 'ignoredHostTools', 'maxCatalogEntries', 'maxCatalogBytes', 'instructionFileCandidates',
  'personaSuffix', 'compactionThresholdRatio', 'compactionRetries',
  'bash', 'hidePwsh', 'hideOfficialTools', 'dynamicTools', 'residentTools',
  'batchingGuidance', 'batchingTelemetry',
])

const PTC_KEYS = new Set(['allowedTools', 'alwaysLoaded', 'disclosurePolicy', 'toolIndexFile', 'pinnedHostTools', 'ignoredHostTools', 'maxCatalogEntries', 'maxCatalogBytes'])
/** Keys that configure the `ops-ptc` preset declaration rather than this row's own surface. */
const PRESET_KEYS = new Set(['instructionFileCandidates', 'personaSuffix', 'compactionThresholdRatio', 'compactionRetries'])
/** Boolean switches and gates, each supplying its own default below. */
const SWITCH_KEYS = new Set(['bash', 'hidePwsh', 'hideOfficialTools', 'dynamicTools', 'residentTools', 'batchingGuidance', 'batchingTelemetry'])

/** Reject control, Unicode format and line/paragraph separators while allowing multi-line LF and TAB. */
const PERSONA_SUFFIX_DISALLOWED = /(?!\n|\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** Validate the optional `personaSuffix` appended to `ops-ptc`'s `persona.config.suffix`. */
function parsePersonaSuffix(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error('personaSuffix must be a non-empty string')
  }
  if (PERSONA_SUFFIX_DISALLOWED.test(value)) {
    throw new Error('personaSuffix must not contain control, format, or line/paragraph separator characters')
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_PERSONA_SUFFIX_BYTES) {
    throw new Error(`personaSuffix must be at most ${MAX_PERSONA_SUFFIX_BYTES} bytes`)
  }
  if (value.split('\n').length > MAX_PERSONA_SUFFIX_LINES) {
    throw new Error(`personaSuffix must be at most ${MAX_PERSONA_SUFFIX_LINES} lines`)
  }
  return value
}

/** Validate the optional `compactionThresholdRatio` forwarded to `compaction-basic.config.thresholdRatio`. */
function parseCompactionThresholdRatio(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Error('compactionThresholdRatio must be a number in (0, 1]')
  }
  return value
}

/** Validate the optional `compactionRetries` forwarded to `compaction-basic.config.compactionRetries`. */
function parseCompactionRetries(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('compactionRetries must be a non-negative integer')
  }
  return value
}

/**
 * Validate the instruction file candidates the `ops-ptc` preset hands to its
 * `agent-instructions` row.
 *
 * The list is joined against every directory above the workspace and the result
 * is injected into the system prompt, so a value that escapes the directory
 * (absolute, drive-lettered, `..`) would turn a preset key into an arbitrary
 * file read. Undefined keeps the host's own candidates: only an explicit value
 * changes them.
 * @param value - the raw key value, when the row carries it.
 * @returns the validated candidates, or undefined when the row leaves them to the host.
 * @throws ConfigError naming the key when the value is not a list of relative names.
 */
function instructionFileCandidates(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('instructionFileCandidates must be an array of relative file names')
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '' || entry.trim() !== entry) {
      throw new Error('instructionFileCandidates must contain non-empty relative file names')
    }
    if (path.isAbsolute(entry) || path.win32.isAbsolute(entry) || /^[A-Za-z]:/.test(entry) || entry.split(/[\\/]/).includes('..')) {
      throw new Error('instructionFileCandidates must stay relative to the directory they are read from')
    }
  }
  return Object.freeze([...value] as string[])
}

/**
 * Validate one mode row's config.
 * @param rawConfig - the loader row's config value.
 * @param mode - when supplied, enforces Minimal's lack of resident file tools.
 * @returns the resolved configuration.
 * @throws ConfigError naming an unknown or malformed key.
 */
export function resolveModeConfig(rawConfig?: unknown, mode?: ModeId): ModeConfig {
  if (rawConfig !== undefined && rawConfig !== null && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
    throw new Error('config must be an object')
  }
  const raw = (rawConfig ?? {}) as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!MODE_CONFIG_KEYS.includes(key)) {
      throw new Error(`unknown key(s) ${JSON.stringify(key)}; accepted keys are ${MODE_CONFIG_KEYS.map(entry => JSON.stringify(entry)).join(', ')}`)
    }
  }
  const plan = mode === undefined ? undefined : MODE_PLANS[mode]
  // The directory keys and preset declaration belong to the mode whose plan
  // publishes the JSON directory, so a row without that surface must not accept
  // them and silently do nothing.
  if (plan !== undefined && !plan.directory) {
    for (const key of ['toolIndexFile', 'pinnedHostTools', 'ignoredHostTools', 'maxCatalogEntries', 'maxCatalogBytes']) {
      if (Object.hasOwn(raw, key)) throw new Error(`${key} applies to the ops-ptc row only`)
    }
    for (const key of PRESET_KEYS) {
      if (Object.hasOwn(raw, key)) throw new Error(`${key} applies to the ops-ptc row only`)
    }
  }
  // The disclosure policy names a PTC publication tier: a row without a PTC
  // surface must fail loud instead of silently carrying the key.
  if (Object.hasOwn(raw, 'disclosurePolicy') && plan !== undefined && !plan.ptc) {
    throw new Error('disclosurePolicy applies to PTC rows only (ptc, ops-ptc)')
  }
  const core = Object.fromEntries(Object.entries(raw).filter(([key]) => !PTC_KEYS.has(key) && !SWITCH_KEYS.has(key) && !PRESET_KEYS.has(key)))
  const ptc = Object.fromEntries(Object.entries(raw).filter(([key]) => PTC_KEYS.has(key)))
  const switches = Object.fromEntries(Object.entries(raw).filter(([key]) => SWITCH_KEYS.has(key)))
  for (const [key, value] of Object.entries(switches)) {
    if (typeof value !== 'boolean') throw new Error(`${key} must be boolean`)
  }
  const sw = (key: string, fallback: boolean): boolean => (typeof switches[key] === 'boolean' ? switches[key] as boolean : fallback)
  const bash = sw('bash', typeof core.publishBashTool === 'boolean' ? core.publishBashTool : true)
  // `bash` is this surface's name for publishing the shell tool; the legacy key
  // keeps working for saved rows and is owned by the same resolver.
  const resolved = resolveConfig({ ...core, publishBashTool: bash })
  const api = parsePtcConfig(ptc)
  return { ...resolved, allowedTools: api.allowedTools, alwaysLoaded: api.alwaysLoaded,
    disclosurePolicy: api.disclosurePolicy ?? 'on-demand', toolIndexFile: api.toolIndexFile,
    ...(api.pinnedHostTools ? { pinnedHostTools: api.pinnedHostTools } : {}),
    ...(api.ignoredHostTools ? { ignoredHostTools: api.ignoredHostTools } : {}),
    ...(api.maxCatalogEntries === undefined ? {} : { maxCatalogEntries: api.maxCatalogEntries }),
    ...(api.maxCatalogBytes === undefined ? {} : { maxCatalogBytes: api.maxCatalogBytes }),
    instructionFileCandidates: instructionFileCandidates(raw.instructionFileCandidates),
    personaSuffix: parsePersonaSuffix(raw.personaSuffix),
    compactionThresholdRatio: parseCompactionThresholdRatio(raw.compactionThresholdRatio),
    compactionRetries: parseCompactionRetries(raw.compactionRetries),
    bash, hidePwsh: sw('hidePwsh', true),
    hideOfficialTools: sw('hideOfficialTools', true), dynamicTools: sw('dynamicTools', true),
    residentTools: (plan?.residentTools ?? true) && sw('residentTools', true),
    batchingGuidance: sw('batchingGuidance', plan?.defaultBatchingGuidance ?? false),
    batchingTelemetry: sw('batchingTelemetry', false) }
}

/**
 * Editable settings fields for one mode row, in the order the host renders them.
 * @param mode - the mode the row enables.
 * @returns field descriptors for the row settings form.
 */
export function modeFields(mode: ModeId): Record<string, Field> {
  const plan = MODE_PLANS[mode]
  // The compact directory preset has exactly one meaningful switch: whether the
  // JSON directory is published. Other keys stay YAML-only.
  if (plan.settings === 'directory') return { dynamicTools: editable('boolean', 'Publish the JSON tool directory to this mode.') }
  // Minimal has no resident file surface; enhanced presets expose its switch.
  // Other accepted keys stay YAML-only to keep the settings page small.
  return {
    ...(plan.residentTools ? { residentTools: editable('boolean', 'Publish baseline file tools independently of dynamic loading.') } : {}),
    bash: editable('boolean', 'Publish Bash for authorized sessions.'),
    hidePwsh: editable('boolean', 'Hide the official Windows shell while Bash is available; enabled by default.'),
    hideOfficialTools: editable('boolean', 'Hide the official file tools this mode replaces.'),
    dynamicTools: editable('boolean', 'Publish the discovery entry to this mode.'),
  }
}

/**
 * The settings descriptor one mode component exports as `Config`.
 * @param mode - the mode the row enables.
 * @returns a settings descriptor that validates with {@link resolveModeConfig}.
 */
export function modeConfigForm(mode: ModeId) {
  return settingsConfig(value => {
    const raw = configObject(value ?? {})
    const resolved = resolveModeConfig(raw, mode)
    // Keep raw ordinary keys: the host saves individual paths, and the component
    // owns normalization when the row activates.
    return { ...raw, publishBashTool: resolved.publishBashTool, promptPolicy: resolved.promptPolicy }
  }, modeFields(mode))
}
