#!/usr/bin/env node
/**
 * dsh-std conformance gate for this plugin package.
 *
 * Validates the package-root `dsh-plugin.json` with the pinned Community v0.15
 * parser from `@dsh-std/manifest` — not with a hand-written check — then asserts
 * the facts this repository can get wrong about itself: the manifest version
 * matching `package.json`, the Rust workspace version in `native/Cargo.toml`
 * matching `package.json` (the single version authority) while every Rust
 * workspace member inherits it and the lockfile records that same version, the
 * declared host entry existing, the bundle patch
 * existing, the declared tool namespace matching `lib/policy.js`, every
 * prompt section the manifest advertises actually being registered by name, and
 * the display metadata the Plugin Manager reads without activating the plugin
 * (icon and locale documents) being real, package-relative, and published by the
 * `files` whitelist, and no `prepare`/`postinstall` lifecycle hook shipping a
 * channel this package cannot satisfy.
 *
 * @module dsh-ops/validate-manifest
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { componentChecks } from './lib/catalogue-checks.mjs'
import { parse as parseYaml } from 'yaml'
import {
  IN_PROCESS_TOOLS,
  MODE_SECTION_ORDERS,
  TOOLING_SECTION,
  TOOL_PREFIX,
  publicToolName,
  renderToolingPolicy,
} from '../lib/policy.js'
import { CAPABILITIES, NATIVE_FILE_TOOLS } from '../lib/capabilities/registry.js'
import { PTC_API_TOOLS, definition } from '../lib/projections/ptc/contract.js'
import { resolveMergedConfig } from '../lib/settings/merged.js'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import { composeBundle } from './lib/compose-bundle.mjs'

/** The repository root (`scripts/`'s parent). */
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The loader's own `!!js` extension tag.
 *
 * `cordis.patch.yml` interpolates row config with `!!js` expressions, which the
 * loader evaluates (`vendor/loader/src/config/utils.ts:5-9`) and a
 * general-purpose parser does not know: the tag still resolves to its scalar
 * content either way, so declaring it changes no parsed value — it only stops
 * the parser from warning about an unresolved tag on every run. The expression
 * text reaches this gate exactly as written, and the patch's meaning is the
 * loader's business, not this script's.
 */
const LOADER_TAGS = Object.freeze([
  { tag: 'tag:yaml.org,2002:js', resolve: (value) => value },
])

/** @type {string[]} */
const failures = []
/** @type {string[]} */
const notes = []

/**
 * Record one assertion.
 * @param {boolean} condition - the assertion result.
 * @param {string} description - what was asserted.
 * @param {string} [detail] - extra context for a failure.
 * @returns {void}
 */
function check(condition, description, detail) {
  if (condition) {
    notes.push(`  ok   ${description}`)
    return
  }
  failures.push(detail === undefined ? description : `${description} — ${detail}`)
  notes.push(`  FAIL ${description}`)
}

/**
 * Read and parse one JSON document.
 * @param {string} file - the document path.
 * @returns {any} the parsed value.
 */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/**
 * Whether one `files` whitelist entry publishes one package-relative path.
 *
 * npm reads an entry as a path or a glob relative to the package root; a bare
 * directory name publishes everything below it. Only the two forms this
 * repository uses are supported, and an entry that matches neither is reported
 * as not publishing.
 *
 * @param {string} entry - one `files` entry.
 * @param {string} file - the package-relative path, with `/` separators.
 * @returns {boolean} true when the entry publishes the path.
 */
function publishes(entry, file) {
  if (entry === file) return true
  if (file.startsWith(`${entry}/`)) return true
  if (!entry.includes('*')) return false
  const pattern = entry
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('[^/]*')
  return new RegExp(`^${pattern}$`, 'u').test(file)
}

/** Paths a published package must never carry: build output, fixtures, and the gates themselves. */
const UNPUBLISHABLE = /(?:^|\/)(?:target|tests?|scripts|node_modules)(?:\/|$)|(?:^|\/)\.tmp-/u

/**
 * Whether one `exports` key addresses one package subpath.
 * @param {string} key - an `exports` key such as `./locale/*.json`.
 * @param {string} subpath - the package subpath, such as `./locale/en.json`.
 * @returns {boolean} true when the key addresses the subpath.
 */
function addresses(key, subpath) {
  if (key === subpath) return true
  if (!key.includes('*')) return false
  const pattern = key
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('[^/]*')
  return new RegExp(`^${pattern}$`, 'u').test(subpath)
}

/**
 * The comment and blank lines of one manifest section, without the header row.
 * @param {string[]} lines - every line of the document.
 * @param {string} header - the exact TOML table header, such as `[workspace.package]`.
 * @returns {string[]} the body lines, in document order.
 */
function tomlSection(lines, header) {
  const start = lines.findIndex((line) => line.trim() === header)
  if (start === -1) return []
  const next = lines.findIndex((line, index) => index > start && /^\[/u.test(line.trim()))
  return lines.slice(start + 1, next === -1 ? lines.length : next)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
}

/**
 * The single `version` a Cargo manifest section declares, as written. A dotted
 * key (`version.workspace = true`) is a reference, not a declaration, and comes
 * back as `{ kind: 'inherit' }`: a crate that follows the workspace must not
 * also claim a version of its own.
 * @param {string[]} lines - every line of the document.
 * @param {string} header - the exact TOML table header, such as `[package]`.
 * @returns {{kind: 'value', value: string} | {kind: 'inherit'} | {kind: 'duplicate'} | {kind: 'absent'}} what the section declares.
 */
function cargoDeclaredVersion(lines, header) {
  const entries = tomlSection(lines, header)
    .map((line) => {
      const literal = /^version\s*=\s*"([^"]*)"$/u.exec(line)
      return {
        value: literal === null ? undefined : literal[1],
        inherit: literal === null && /^version\s*\.\s*workspace\s*=\s*true$/u.test(line),
      }
    })
    .filter((entry) => entry.value !== undefined || entry.inherit)
  if (entries.some((entry) => entry.inherit)) return { kind: 'inherit' }
  if (entries.length === 0) return { kind: 'absent' }
  if (entries.length > 1) return { kind: 'duplicate' }
  return { kind: 'value', value: entries[0].value }
}

/**
 * The literal `version` string of one Cargo manifest section, or `undefined`
 * when the section writes none (a missing section included).
 * @param {string[]} lines - every line of the document.
 * @param {string} header - the exact TOML table header, such as `[workspace.package]`.
 * @returns {string | undefined} the declared value.
 */
function cargoLiteralVersion(lines, header) {
  const declared = cargoDeclaredVersion(lines, header)
  return declared.kind === 'value' ? declared.value : undefined
}

/**
 * One literal string field of one Cargo manifest section, such as `name` or
 * `rust-version` in `[package]`.
 * @param {string[]} lines - every line of the document.
 * @param {string} header - the exact TOML table header, such as `[package]`.
 * @param {string} key - the bare key name.
 * @returns {string | undefined} the declared value.
 */
function cargoStringField(lines, header, key) {
  const pattern = new RegExp(`^${key}\\s*=\\s*"([^"]*)"$`, 'u')
  for (const line of tomlSection(lines, header)) {
    const match = pattern.exec(line)
    if (match !== null) return match[1]
  }
  return undefined
}

/**
 * The `[workspace] members` patterns of one Cargo workspace manifest.
 * @param {string[]} lines - every line of the workspace manifest.
 * @returns {string[] | undefined} the patterns, or `undefined` when the table or list is absent.
 */
function cargoWorkspaceMembers(lines) {
  const start = lines.findIndex((line) => line.trim() === '[workspace]')
  if (start === -1) return undefined
  const next = lines.findIndex((line, index) => index > start && /^\[/u.test(line.trim()))
  const body = lines.slice(start + 1, next === -1 ? lines.length : next).join('\n')
  const match = /(?:^|\n)\s*members\s*=\s*\[([^\]]*)\]/u.exec(body)
  if (match === null) return undefined
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((entry) => entry[1])
}

/**
 * Expand one `[workspace] members` pattern under `native/` into the manifests
 * it names. Only the exact directory and the trailing `*` wildcard this
 * repository uses are understood; anything else is returned as an exact path,
 * so the caller reports it as a missing manifest instead of silently ignoring it.
 * @param {string} nativeRoot - the absolute `native/` directory.
 * @param {string} pattern - one member pattern, such as `crates/*`.
 * @returns {{relative: string, file: string}[]} the member directories and their manifests.
 */
function cargoMemberManifests(nativeRoot, pattern) {
  if (!pattern.endsWith('/*')) {
    return [{ relative: pattern, file: path.join(nativeRoot, pattern, 'Cargo.toml') }]
  }
  const prefix = pattern.slice(0, -2)
  const directory = path.join(nativeRoot, prefix)
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      relative: `${prefix}/${name}`,
      file: path.join(directory, name, 'Cargo.toml'),
    }))
}

/**
 * Every `[[package]]` name and version in one Cargo lockfile.
 * @param {string} text - the lockfile document.
 * @returns {Map<string, string[]>} versions per package name, in file order.
 */
function cargoLockVersions(text) {
  const versions = new Map()
  let name
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed === '[[package]]') {
      name = undefined
      continue
    }
    const field = /^(name|version)\s*=\s*"([^"]*)"$/u.exec(trimmed)
    if (field === null) continue
    if (field[1] === 'name') {
      name = field[2]
      continue
    }
    if (name === undefined) continue
    versions.set(name, [...(versions.get(name) ?? []), field[2]])
  }
  return versions
}

const manifestFile = path.join(PACKAGE_ROOT, 'dsh-plugin.json')
const packageFile = path.join(PACKAGE_ROOT, 'package.json')
const manifestText = fs.readFileSync(manifestFile, 'utf8')
const manifestRaw = JSON.parse(manifestText)
const pkg = readJson(packageFile)

let manifest
let projection
try {
  const { parseManifest, projectManifest } = await import('@dsh-std/manifest')
  manifest = parseManifest(manifestText, { source: 'dsh-plugin.json' })
  projection = projectManifest(manifest)
  check(true, 'dsh-plugin.json parses under the Community v0.15 parser')
} catch (error) {
  check(false, 'dsh-plugin.json parses under the Community v0.15 parser', String(error?.message ?? error))
}

if (manifest !== undefined) {
  check(
    manifest.manifestVersion === '0.15',
    'manifestVersion is 0.15',
    `got ${JSON.stringify(manifest.manifestVersion)}`,
  )
  check(
    typeof manifest.$schema === 'string' && /^[a-z][a-z0-9+.-]*:/i.test(manifest.$schema),
    '$schema is an absolute URI',
    `got ${JSON.stringify(manifest.$schema)}`,
  )
  check(
    manifest.version === pkg.version,
    'manifest version matches package.json',
    `manifest ${manifest.version} vs package ${pkg.version}`,
  )
  check(
    manifest.name === pkg.name,
    'manifest name matches package.json',
    `manifest ${manifest.name} vs package ${pkg.name}`,
  )
  check(
    manifest.license === pkg.license,
    'manifest license matches package.json',
    `manifest ${JSON.stringify(manifest.license)} vs package ${JSON.stringify(pkg.license)}`,
  )

  const entry = manifest.facets.host.entry
  check(
    fs.existsSync(path.join(PACKAGE_ROOT, entry)),
    `declared host entry exists (${entry})`,
  )
  check(
    manifest.facets.host.apiVersion === 'v1alpha1',
    'host facet declares the host activation apiVersion',
    `got ${JSON.stringify(manifest.facets.host.apiVersion)}`,
  )

  const toolContract = manifest.requires.contracts.find((contract) => contract.kind === 'Tool')
  check(
    toolContract?.apiVersion === 'tools.dsh/v1alpha1',
    'requires.contracts declares the Tool protocol coordinate',
    `got ${JSON.stringify(manifest.requires.contracts)}`,
  )
}

if (projection !== undefined) {
  const facetNames = projection.spec.facets.map((facet) => facet.name)
  check(
    facetNames.includes('host'),
    'the host projection contains the host facet',
    `facets: ${facetNames.join(', ')}`,
  )
  check(
    projection.metadata.version === pkg.version,
    'the host projection carries the package version',
    `projection ${projection.metadata.version}`,
  )
}

// The Rust workspace declares the plugin version too — the worker crate reads
// `[workspace.package] version` through `version.workspace = true` so its
// `--version` reports the package version. That copy has drifted before
// (0.5.4 beside 0.5.11), because nothing read it at build time. `package.json`
// stays the single authority: the Cargo copy may only repeat it, and the
// assertion below fails on any difference.
const cargoManifest = path.join(PACKAGE_ROOT, 'native', 'Cargo.toml')
const pkgVersion = typeof pkg.version === 'string' ? pkg.version : ''
check(
  pkgVersion.trim() !== '',
  'package.json.version is a non-empty string and is the single version authority',
  `got ${JSON.stringify(pkg.version)}`,
)
let cargoLines
try {
  cargoLines = fs.readFileSync(cargoManifest, 'utf8').split(/\r?\n/u)
} catch (error) {
  cargoLines = undefined
  check(false, 'native/Cargo.toml is readable', String(error?.message ?? error))
}
if (cargoLines !== undefined) {
  const workspaceDeclared = cargoDeclaredVersion(cargoLines, '[workspace.package]')
  const workspaceVersion = cargoLiteralVersion(cargoLines, '[workspace.package]')
  const coreDeclared = cargoDeclaredVersion(cargoLines, '[package]')
  check(
    workspaceVersion !== undefined && workspaceVersion === pkgVersion && pkgVersion.trim() !== '',
    'native/Cargo.toml [workspace.package] version matches package.json',
    workspaceDeclared.kind === 'value'
      ? `workspace ${workspaceVersion} vs package ${pkgVersion}`
      : `workspace version declaration is ${workspaceDeclared.kind}`,
  )
  check(
    coreDeclared.kind === 'inherit',
    'the worker crate inherits the workspace version instead of declaring its own',
    coreDeclared.kind === 'value'
      ? `[package] declares version ${coreDeclared.value}; write version.workspace = true`
      : `[package] version declaration is ${coreDeclared.kind}`,
  )

  // Every member of the workspace follows the same rule as the worker crate: it
  // writes `version.workspace = true` and never keeps a literal of its own. The
  // members drifted at 0.5.0 (some at 0.5.0-alpha3) while the package shipped
  // 0.5.11, because nothing read them; the root check above alone could not see
  // it. The lockfile is part of the same assertion: a member version recorded
  // there has to be the package version too, or a `--locked` build goes stale.
  const rootRustVersion = cargoStringField(cargoLines, '[package]', 'rust-version')
  check(
    rootRustVersion !== undefined && rootRustVersion.trim() !== '',
    'native/Cargo.toml [package] rust-version is declared',
    `got ${JSON.stringify(rootRustVersion)}`,
  )

  const workspaceNames = []
  const rootName = cargoStringField(cargoLines, '[package]', 'name')
  if (rootName !== undefined) workspaceNames.push(rootName)

  const memberPatterns = cargoWorkspaceMembers(cargoLines)
  check(
    Array.isArray(memberPatterns) && memberPatterns.length > 0,
    'native/Cargo.toml [workspace] declares its member patterns',
    `got ${JSON.stringify(memberPatterns)}`,
  )
  const nativeRoot = path.join(PACKAGE_ROOT, 'native')
  const memberManifests = (memberPatterns ?? []).flatMap((pattern) => cargoMemberManifests(nativeRoot, pattern))
  check(
    memberManifests.length > 0,
    'the workspace member patterns resolve to at least one crate manifest',
    `patterns ${JSON.stringify(memberPatterns)} matched no Cargo.toml`,
  )
  for (const member of memberManifests) {
    let memberLines
    try {
      memberLines = fs.readFileSync(member.file, 'utf8').split(/\r?\n/u)
    } catch (error) {
      check(false, `workspace member ${member.relative} Cargo.toml is readable`, String(error?.message ?? error))
      continue
    }
    const memberDeclared = cargoDeclaredVersion(memberLines, '[package]')
    check(
      memberDeclared.kind === 'inherit',
      `workspace member ${member.relative} inherits the workspace version instead of declaring its own`,
      memberDeclared.kind === 'value'
        ? `[package] declares version ${memberDeclared.value}; write version.workspace = true`
        : `[package] version declaration is ${memberDeclared.kind}`,
    )
    const memberName = cargoStringField(memberLines, '[package]', 'name')
    check(
      typeof memberName === 'string' && memberName.trim() !== '',
      `workspace member ${member.relative} declares its package name`,
      `got ${JSON.stringify(memberName)}`,
    )
    if (memberName !== undefined) workspaceNames.push(memberName)
    const memberRustVersion = cargoStringField(memberLines, '[package]', 'rust-version')
    check(
      rootRustVersion !== undefined && memberRustVersion === rootRustVersion,
      `workspace member ${member.relative} rust-version matches the workspace root`,
      `member ${JSON.stringify(memberRustVersion)} vs root ${JSON.stringify(rootRustVersion)}`,
    )
  }

  let lockVersions
  try {
    lockVersions = cargoLockVersions(fs.readFileSync(path.join(nativeRoot, 'Cargo.lock'), 'utf8'))
  } catch (error) {
    lockVersions = undefined
    check(false, 'native/Cargo.lock is readable', String(error?.message ?? error))
  }
  if (lockVersions !== undefined) {
    for (const name of workspaceNames) {
      const locked = lockVersions.get(name) ?? []
      check(
        locked.length === 1 && locked[0] === pkgVersion,
        `native/Cargo.lock records ${name} at the package version`,
        `got ${JSON.stringify(locked)} vs package ${pkgVersion}`,
      )
    }
  }
}

const patch = pkg.dsh?.bundle?.patch
check(
  typeof patch === 'string' && fs.existsSync(path.join(PACKAGE_ROOT, patch)),
  `dsh.bundle.patch exists (${String(patch)})`,
)

// The bundle patch is the mount declaration: it is read by the loader at every
// boot, so a syntax error or an unknown config key in it takes the profile down.
// Parsing it here, and running the row's config through the plugin's own
// validator, is the only place those two facts are checked together.
if (typeof patch === 'string' && fs.existsSync(path.join(PACKAGE_ROOT, patch))) {
  const patchText = fs.readFileSync(path.join(PACKAGE_ROOT, patch), 'utf8')
  let document
  try {
    document = parseYaml(patchText, { customTags: LOADER_TAGS })
    check(true, 'the bundle patch is valid YAML')
  } catch (error) {
    check(false, 'the bundle patch is valid YAML', String(error?.message ?? error))
  }

  if (document !== undefined) {
    check(Array.isArray(document), 'the bundle patch is a list of loader patch entries')
    try {
      const composed = composeBundle([document])
      check(composed.length === 1, 'the host composes the single dsh-ops row')
    } catch (error) { check(false, 'the host composes the single dsh-ops row', String(error?.message ?? error)) }
    const rows = Array.isArray(document)
      ? document.flatMap((entry) => (Array.isArray(entry?.insert) ? entry.insert : []))
      : []
    check(rows.length === 1, 'the bundle declares exactly one row')
    const row = rows[0]
    check(row?.id === pkg.name && row?.name === pkg.name, 'the row id and specifier are the package name')
    check(row?.disabled !== true, 'the row ships enabled')
    try {
      const resolved = resolveMergedConfig(row?.config)
      check(true, 'the row config is valid')
      const defaults = resolveMergedConfig({})
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
      check(same(resolved.global, defaults.global), 'the bundle switches written in the patch match their code defaults')
      for (const section of ['minimal', 'standard', 'ptc', 'ops-ptc', 'cordis', 'discovery', 'panel', 'tui']) {
        check(resolved[section].enabled === defaults[section].enabled, `${section} enabled matches its code default`)
      }
    } catch (error) { check(false, 'the row config is valid', String(error?.message ?? error)) }
  }
}

const namespaces = Array.isArray(manifestRaw.contributes?.['x-tool-namespaces'])
  ? manifestRaw.contributes['x-tool-namespaces']
  : []
const hostedNamespace = namespaces[0]
check(
  !namespaces.some((entry) => entry?.serverName === 'fastctx' || entry?.transport === 'stdio'),
  'no namespace advertises the removed FastCtx backend',
)
if (hostedNamespace === undefined) {
  check(false, 'contributes.x-tool-namespaces declares the hosted tool namespace')
} else {
  const declared = [...hostedNamespace.tools]
  const expected = [...NATIVE_FILE_TOOLS]
  check(
    declared.length === expected.length && expected.every((toolName) => declared.includes(toolName)),
    'the native file namespace matches catalogue Native file projections',
    `manifest ${declared.join(',')} vs contract ${expected.join(',')}`,
  )
  check(
    hostedNamespace.serverName === 'dsh-ops',
    'the native file namespace uses dsh-ops as its owner',
    `got ${JSON.stringify(hostedNamespace.serverName)}`,
  )
  check(
    hostedNamespace.transport === 'in-process',
    'the native file namespace is in-process',
    `got ${JSON.stringify(hostedNamespace.transport)}`,
  )
  check(
    hostedNamespace.publicPrefix === TOOL_PREFIX,
    `the declared namespace publishes its tools under ${TOOL_PREFIX}`,
    `got ${JSON.stringify(hostedNamespace.publicPrefix)}`,
  )
}

// The tooling policy as a deployment that resolved every rung renders it: the
// text both tool-namespace checks below are read against.
const equippedPolicy = renderToolingPolicy({
  mounted: true,
  levels: { files: true, bash: true, pwsh: true },
})

// Shell routing names the owned shell surface. PTC/discovery controls have their
// own scoped guidance; the static inventory must not make them resident.
check(
  IN_PROCESS_TOOLS.every((toolName) => equippedPolicy.includes(publicToolName(toolName))),
  'the tools this plugin registers itself are named by the tooling policy',
  `policy never names ${IN_PROCESS_TOOLS.filter((name) => !equippedPolicy.includes(publicToolName(name))).map(publicToolName).join(', ')}`,
)
for (const [index, entry] of namespaces.slice(1).entries()) {
  const declared = Array.isArray(entry?.tools) ? entry.tools : []
  const identified = declared.filter((toolName) => typeof toolName === 'string'
    && CAPABILITIES.some(capability => capability.rawName === toolName))
  check(
    declared.length > 0 && identified.length === declared.length
      && entry.serverName === 'dsh-ops' && entry.transport === 'in-process' && entry.publicPrefix === TOOL_PREFIX,
    `every tool of the namespace at index ${index + 1} is published under ${TOOL_PREFIX} by this plugin itself`,
    `declared ${JSON.stringify(entry?.tools)} vs catalogue ${CAPABILITIES.map(entry => entry.rawName).join(', ')}`,
  )
}
const namespaceTools = namespaces.flatMap(entry => Array.isArray(entry?.tools) ? entry.tools : []).sort()
const catalogueTools = CAPABILITIES.map(entry => entry.rawName).sort()
check(
  JSON.stringify(namespaceTools) === JSON.stringify(catalogueTools),
  'the namespace inventory covers every owned capability exactly once',
  `manifest ${namespaceTools.join(',')} vs catalogue ${catalogueTools.join(',')}`,
)

const sections = manifestRaw.contributes?.['x-prompt-sections'] ?? []
const sectionNames = sections.map((section) => section.name)
const expectedSections = Object.keys(MODE_SECTION_ORDERS).map(suffix => `${TOOLING_SECTION}:${suffix}`)
check(
  sectionNames.length === expectedSections.length && expectedSections.every(name => sectionNames.includes(name)),
  'the declared prompt sections match lib/policy.js',
  `declared ${sectionNames.join(', ')} vs policy ${expectedSections.join(', ')}`,
)
check(
  sections.every((section) => typeof section.order === 'number' && Number.isFinite(section.order)),
  'every declared prompt section carries a numeric order',
)

// Display metadata. The Plugin Manager cards, the bundle detail rows, and the
// settings inventory render this plugin's title, description, and icon without
// activating it: the host resolves `<specifier>/locale/en.json`,
// `<specifier>/locale/<language>.json`, and `<specifier>/package.json` through
// the package's own exports, reads `meta.title`/`meta.description` from each
// locale document, and reads `icon` from the manifest. Every one of those paths
// is therefore a packaging fact — a missing locale document or a `files` entry
// that drops it silently degrades the card to the package name and the panel's
// default artwork, with no error anywhere.
const displayRows = manifestRaw.contributes?.['x-display']
const display = Array.isArray(displayRows) ? displayRows[0] : undefined
check(
  Array.isArray(displayRows) && displayRows.length === 1,
  'contributes.x-display registers exactly one display contribution',
  `got ${JSON.stringify(displayRows)}`,
)

if (display !== undefined) {
  check(
    display.icon === pkg.icon,
    'the declared icon matches package.json icon',
    `manifest ${JSON.stringify(display.icon)} vs package ${JSON.stringify(pkg.icon)}`,
  )

  /**
   * The declared icon as a package-relative path, when it is a usable one. The
   * manifest writes it as the host reads it (`./icon.svg`); `package.json`
   * `files` entries and the checks below use the bare path.
   */
  const icon = typeof display.icon === 'string' ? display.icon : undefined
  const iconPath = icon === undefined ? undefined : icon.replace(/^\.\//u, '')
  check(
    icon !== undefined && !path.isAbsolute(icon) && ['.svg', '.png'].includes(path.extname(icon).toLowerCase()),
    'the declared icon is a package-relative SVG or PNG',
    `got ${JSON.stringify(display.icon)}`,
  )

  if (iconPath !== undefined) {
    const iconFile = path.resolve(PACKAGE_ROOT, iconPath)
    const withinPackage = path.relative(PACKAGE_ROOT, iconFile)
    let iconStat
    try {
      iconStat = fs.statSync(iconFile)
    } catch {
      iconStat = undefined
    }
    check(
      iconStat?.isFile() === true && iconStat.size <= 256 * 1024,
      'the declared icon exists, is a regular file, and is at most 256 KiB',
      iconStat === undefined ? `${iconPath} is missing` : `${iconStat.size} bytes`,
    )
    check(
      withinPackage !== '' && !withinPackage.startsWith('..') && !path.isAbsolute(withinPackage),
      'the declared icon stays inside the package directory',
      `resolves to ${withinPackage}`,
    )
    if (iconStat?.isFile() === true && path.extname(iconFile).toLowerCase() === '.png') {
      const png = fs.readFileSync(iconFile)
      check(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        && png.length >= 33 && png.toString('ascii', 12, 16) === 'IHDR'
        && png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0,
      'the declared PNG has a valid signature and nonzero dimensions')
    }
    if (iconStat?.isFile() === true && path.extname(iconFile).toLowerCase() === '.svg') {
      const svg = fs.readFileSync(iconFile, 'utf8')
      // A card icon is inlined as a data URL and rendered on both light and dark
      // surfaces: it must carry its own monochrome ink and reach nothing outside
      // its own bytes.
      const external = /<image\b|<script\b|\bhref\s*=|\burl\(/iu.exec(svg)
      check(
        external === null,
        'the declared icon references no external resource',
        external === null ? undefined : `found ${external[0]}`,
      )
      const gradient = /<(?:linear|radial)Gradient\b|\bfilter\s*=/iu.exec(svg)
      check(
        gradient === null,
        'the declared icon paints with one theme-independent color, not a gradient',
        gradient === null ? undefined : `found ${gradient[0]}`,
      )
    }
  }

  /** The declared locale documents, as package-relative paths. */
  const locales = Array.isArray(display.locales) ? display.locales.filter((file) => typeof file === 'string') : []
  check(
    locales.includes('locale/en.json') && locales.length === display.locales?.length,
    'the declared locales name the English document every other language shares a directory with',
    JSON.stringify(display.locales),
  )

  /** Parsed display text per declared locale, keyed by path. */
  const texts = new Map()
  /** Detail documents declared by locale `meta.detail`, as package-relative paths. */
  const detailFiles = []
  for (const file of locales) {
    const document = path.join(PACKAGE_ROOT, file)
    let parsed
    try {
      parsed = readJson(document)
    } catch (error) {
      check(false, `the declared locale document parses (${file})`, String(error?.message ?? error))
      continue
    }
    const title = parsed?.meta?.title
    const description = parsed?.meta?.description
    check(
      typeof title === 'string' && title.trim() !== '' && typeof description === 'string' && description.trim() !== '',
      `the declared locale document carries meta.title and meta.description (${file})`,
      JSON.stringify(parsed?.meta),
    )
    const detail = parsed?.meta?.detail
    if (detail !== undefined) {
      const detailPath = typeof detail === 'string' ? detail.replace(/^\.\//u, '') : undefined
      const validSyntax = typeof detail === 'string' && detail.trim() !== '' && !path.isAbsolute(detail)
      const resolvedDetail = validSyntax && detailPath !== undefined ? path.resolve(PACKAGE_ROOT, detailPath) : undefined
      const withinPackage = resolvedDetail === undefined ? '' : path.relative(PACKAGE_ROOT, resolvedDetail)
      const insidePackage = withinPackage !== '' && !withinPackage.startsWith('..') && !path.isAbsolute(withinPackage)
      check(
        validSyntax && insidePackage,
        `the declared meta.detail stays inside the package directory (${file})`,
        `got ${JSON.stringify(detail)}`,
      )
      if (validSyntax && insidePackage && resolvedDetail !== undefined && detailPath !== undefined) {
        let detailStat
        try {
          detailStat = fs.statSync(resolvedDetail)
        } catch {
          detailStat = undefined
        }
        check(
          detailStat?.isFile() === true && detailStat.size > 0,
          `the declared meta.detail exists and is non-empty (${file})`,
          detailStat === undefined ? `${detailPath} is missing` : `${detailStat.size} bytes`,
        )
        detailFiles.push(detailPath)
      }
    }
    texts.set(file, { title, description })
  }

  const english = texts.get('locale/en.json')
  check(
    english?.title === display.title,
    'the declared English title is the text locale/en.json carries',
    `manifest ${JSON.stringify(display.title)} vs locale ${JSON.stringify(english?.title)}`,
  )
  check(
    english?.description === display.description,
    'the declared English description is the text locale/en.json carries',
    `manifest ${JSON.stringify(display.description)} vs locale ${JSON.stringify(english?.description)}`,
  )

  /** The locale directory the host enumerates, from the resolved English document. */
  const localeDir = path.join(PACKAGE_ROOT, 'locale')
  const onDisk = fs.existsSync(localeDir)
    ? fs.readdirSync(localeDir).filter((name) => name.endsWith('.json')).map((name) => `locale/${name}`).sort()
    : []
  check(
    onDisk.length > 0 && onDisk.every((file) => locales.includes(file)) && locales.length === onDisk.length,
    'the declared locales are the whole locale directory',
    `declared ${locales.join(', ')} vs on disk ${onDisk.join(', ')}`,
  )

  const localeExport = pkg.exports?.['./locale/*.json']
  const manifestExport = pkg.exports?.['./package.json']
  check(
    typeof localeExport === 'string' && typeof manifestExport === 'string',
    'package.json exports the locale documents and its own manifest, as the host resolves them',
    `./locale/*.json ${JSON.stringify(localeExport)}, ./package.json ${JSON.stringify(manifestExport)}`,
  )
  const exportKeys = Object.keys(pkg.exports ?? {})
  check(
    locales.every((file) => exportKeys.some((key) => addresses(key, `./${file}`)))
    && exportKeys.some((key) => addresses(key, './package.json')),
    'every document the host reads for the card is reachable through the package exports',
    `exports: ${exportKeys.join(', ')}`,
  )

  /**
   * Paths the host must be able to read after unpacking. `package.json` is not
   * listed: npm always packs it, and the check above proves the host can resolve
   * it through this package's exports.
   */
  const published = [...(iconPath === undefined ? [] : [iconPath]), ...locales, ...detailFiles]
  const uncovered = published.filter((file) => !(pkg.files ?? []).some((entry) => publishes(entry, file)))
  check(
    uncovered.length === 0,
    'the files whitelist publishes the icon, every locale document, and every detail document',
    `uncovered: ${uncovered.join(', ') || '(none)'}`,
  )
}

/** Payload the published package must carry, as `files` entries or paths they cover. */
const components = manifestRaw.contributes?.['x-components'] ?? []
const single = components[0]
for (const fact of componentChecks(components)) check(...fact)
check(single?.entry === 'dsh-ops' && single?.defaultEnabled === true, 'the single row is enabled by default and keeps its presentation')
check([...PTC_API_TOOLS, 'load_sdk'].map(publicToolName).every(tool => (single?.tools ?? []).includes(tool)),
  'the declaration covers the generated PTC tool contract')
check(PTC_API_TOOLS.every(t => definition(t, () => {}).parameters.type === 'object'), 'PTC schemas remain structured')
check(JSON.stringify(pkg.os) === '["win32","linux","darwin"]' && JSON.stringify(pkg.cpu) === '["x64","arm64"]' &&
  JSON.stringify(single?.platforms) === '["win32","linux","darwin"]' &&
  JSON.stringify(single?.targets) === '["win32-x64","linux-x64","darwin-arm64","darwin-x64"]',
  'Supported exact targets are Windows x64, Linux x64 and macOS arm64/x64; Intel Mac is supported')
/** One declaration states every platform the package serves; the row carries no per-feature claims. */
const claims = JSON.stringify(single?.platforms)
check(claims === '["win32","linux","darwin"]', 'the row serves the declared platform matrix')
check(!components.some(component => component.id === 'dsh-ops-background'),
  'the removed background component is no longer declared')
check(claims === '["win32","linux","darwin"]' && fs.existsSync(path.join(PACKAGE_ROOT, 'lib/ui/panel/panel.html')),
  'the single row carries panel capture on the declared targets (static files, no platform payload)')
/** The viewer is runtime output, so the template itself has to be in the package. */
const panelTemplate = 'lib/ui/panel/panel.html'
check(
  fs.existsSync(path.join(PACKAGE_ROOT, panelTemplate)) && (pkg.files ?? []).some((entry) => publishes(entry, panelTemplate)),
  'the panel viewer template ships inside the published package',
  `missing or unpublished: ${panelTemplate}`,
)
const REQUIRED_ENTRIES = [
  'native/Cargo.toml',
  'native/Cargo.lock',
  'native/src',
  'native/bash-ipc',
  'runtime',
  'lib',
  'bin',
  'cordis.patch.yml',
  'dsh-plugin.json',
  'docs/assets/icon.png',
  'locale',
  'LICENSE',
  'NOTICE',
  'licenses',
  'README.md',
  'README.en.md',
  'docs/PROVENANCE.md',
  'docs/CHANGELOG.md',
  'docs/plugin-detail.en.md',
  'docs/plugin-detail.zh.md',
]
const missingEntries = REQUIRED_ENTRIES.filter((entry) => !(pkg.files ?? []).includes(entry))
check(
  missingEntries.length === 0,
  'the files whitelist names every published payload the plugin ships',
  `missing: ${missingEntries.join(', ')}`,
)

/** `files` entries that would publish build output, fixtures, or the gates. */
const unpublishable = (pkg.files ?? []).filter((entry) => UNPUBLISHABLE.test(entry))
check(
  unpublishable.length === 0,
  'the files whitelist excludes build output, test fixtures, and the gate scripts',
  `got: ${unpublishable.join(', ')}`,
)

// The `git+https` channel is not a supported install channel, and no install-time
// lifecycle hook may pretend otherwise (#524). `prepare` runs for a git-hosted
// dependency after pnpm unpacks it, so adding one would "fix" the missing `lib/` —
// but the native worker is staged by `npm run build:ptc`, which needs cargo, and
// `prepack` never stages it. A git install would still resolve no worker and
// silently publish no file tools, while every install would take on a full
// TypeScript build. The other `*install` hooks are refused for the reason
// `bin/check-release.mjs` refuses `postinstall`: the payload arrives as a declared
// optional dependency, never from a download or build hook.
// The rule matches the whole install-time family — `install`, `preinstall`,
// `postinstall`, `prepare`, `preprepare`, `postprepare` — including hooks that
// have nothing to do with building this package. Intent is not something a gate can
// read, and an unrelated `preinstall` still runs code on every consumer's machine.
const LIFECYCLE_HOOKS = /^(?:pre|post)?(?:prepare|install)$/u
const lifecycleHooks = Object.keys(pkg.scripts ?? {}).filter((name) => LIFECYCLE_HOOKS.test(name))
check(
  lifecycleHooks.length === 0,
  'package.json declares no install-time lifecycle hook: the git channel cannot be fixed with one',
  `found ${lifecycleHooks.join(', ')}; docs/upgrading.md explains why no install-time hook can fix the git channel and which channel is supported`,
)

check(
  typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh === pkg.peerDependencies?.['@deepseek-ai/dsh'],
  'engines.dsh and the legacy DSH peer declare the same compatibility range',
)
check(pkg.engines?.node === '^24.22.3 || >=26.13.1', 'the Node range matches supported DSH hosts')
// Exercise the full supported interval: DSH 0.4.0+ declared as >=0.4.0-rc.1,
// with build metadata. The host evaluates ranges with prereleases included, so
// the 0.4.0 RC line and later releases are admitted while everything below
// 0.4.0-rc.1 is rejected.
for (const version of [
  '0.4.0-rc.1', '0.4.0-rc.1+build.7', '0.4.0-rc.2', '0.4.0-rc.3', '0.4.0-rc.4',
  '0.4.0-rc.5', '0.4.0-rc.6', '0.4.0-rc.99',
  '0.4.0', '0.4.0+build.42', '0.4.1', '0.4.1-0', '0.4.99', '0.5.0', '0.5.0-rc.1', '0.9.9', '1.0.0', '1.0.0-rc.1', '2.0.0',
]) {
  check(evaluatePluginCompatibility(pkg, {}, version) === undefined, `the declared range accepts DSH ${version}`)
}
for (const version of [
  '0.2.0-rc.2', '0.2.1-rc.5', '0.2.1', '0.2.2-alpha.2', '0.2.2-rc.0',
  '0.2.2-rc.1', '0.2.2-rc.2', '0.2.2', '0.2.2+build.42', '0.2.3-0', '0.2.3', '0.2.4', '0.2.99',
  '0.3.0-0', '0.3.0-alpha.0', '0.3.0-alpha.1', '0.3.0-beta.1', '0.3.0-rc.0',
  '0.3.0-rc.1', '0.3.0-rc.5', '0.3.0', '0.3.1-0', '0.3.1-rc.0', '0.3.1-rc.1', '0.3.1', '0.3.1+build.42',
  '0.4.0-0', '0.4.0-alpha.1', '0.4.0-alpha.3', '0.4.0-beta.1', '0.4.0-rc.0', '0.4.0-rc.0+build.1',
]) {
  check(evaluatePluginCompatibility(pkg, {}, version) !== undefined, `the declared range rejects DSH ${version}`)
}
/** Row subpath exports are gone: the package root is the only component entry. */
const rowNames = ['shell', 'file', 'background', 'ptc', 'panel', 'tui', 'discovery', 'download-guard', 'hide-official',
  'mode-minimal', 'mode-standard', 'mode-ptc', 'mode-ops-ptc', 'mode-cordis']
for (const row of rowNames) {
  const exported = Object.keys(pkg.exports ?? {}).some(key => key === `./${row}` || key.startsWith(`./${row}/`))
  check(!exported, `the retired component row ${row} is no longer exported`)
}
check(!Object.keys(pkg.exports ?? {}).some(key => key.startsWith('./adapter/')),
  'the retired adapter subpath is no longer exported')
/** The removed component row modules and compatibility forwarders stay deleted. */
for (const directory of ['components', 'legacy', 'compat', 'modes', 'file']) {
  check(!fs.existsSync(path.join(PACKAGE_ROOT, 'src', directory)), `the retired source directory src/${directory} is removed`)
}
const sourceFiles = []
const collectSources = (directory) => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const from = path.join(directory, entry.name)
    if (entry.isDirectory()) collectSources(from)
    else if (entry.isFile() && /\.[cm]?[jt]sx?$/u.test(entry.name)) sourceFiles.push(from)
  }
}
// A published package ships compiled lib/ and no host sources, so the source
// scan runs only when a checkout (or a fixture carrying src/) actually has one.
const sourceRoot = path.join(PACKAGE_ROOT, 'src')
if (fs.existsSync(sourceRoot)) collectSources(sourceRoot)
const forwarders = sourceFiles.filter(file => /^\s*export \* from /mu.test(fs.readFileSync(file, 'utf8')))
check(forwarders.length === 0, 'src/ carries no pure export-star forwarder',
  forwarders.map(file => path.relative(PACKAGE_ROOT, file)).join(', '))

for (const line of notes) console.log(line)
if (failures.length > 0) {
  console.error(`\nvalidate-manifest: ${failures.length} check(s) failed`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exitCode = 1
} else {
  console.log(`\nvalidate-manifest: all ${notes.length} checks passed`)
}
