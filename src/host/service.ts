/** Narrow DSH 0.4 host-service lookup and module helpers. */
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { readdirSync, realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from './types.js'

export { resolveSessionDirectory, currentSessionDirectory } from './workdir.js'
export type { DirectoryBasis } from './workdir.js'

export function service<T>(ctx: Pick<Context, 'get'>, name: string): T | undefined {
  try {
    const value = ctx.get(name as never)
    return value === undefined || value === null ? undefined : value as T
  } catch { return undefined }
}

/** The Cordis 4.2 root symbol is the only supported root lookup. */
export function rootOf<T extends object>(ctx: T): T {
  try {
    const root = (ctx as Record<symbol, unknown>)[Symbol.for('cordis.root')]
    return typeof root === 'object' && root !== null ? root as T : ctx
  } catch { return ctx }
}

export function hostEntry(entry = process.argv[1]): string | undefined {
  return entry !== undefined && path.isAbsolute(entry) ? entry : undefined
}

export function profileLayer(): string {
  return path.join(process.env.DSH_HOME ?? path.join(homedir(), '.dsh'), 'profiles')
}

export function hostEntryAnchor(entry: string | undefined = hostEntry()): string | undefined {
  if (entry === undefined) return undefined
  try { return realpathSync.native(entry) } catch { return undefined }
}

export function sameModule(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false
  if (a === b) return true
  try { return realpathSync.native(fileURLToPath(a)) === realpathSync.native(fileURLToPath(b)) } catch { return false }
}

/** The module resolved from one require anchor's own module tree. */
function moduleFrom(anchor: string, specifier: string): string | undefined {
  try { return pathToFileURL(createRequire(anchor).resolve(specifier)).href } catch { return undefined }
}

/** The module the running host entry resolves: the tree the process actually uses. */
function hostModuleUrl(specifier: string): string | undefined {
  const entry = hostEntryAnchor()
  return entry === undefined ? undefined : moduleFrom(entry, specifier)
}

/** This package's own install root: a copy resolved inside it is never the running host's. */
const packageRoot = new URL('../../', import.meta.url).href

/** Package.json anchors in the profile layer, for hosts reachable only there. */
function profileAnchors(): string[] {
  const layer = profileLayer()
  const anchors = [path.join(layer, 'package.json')]
  let names: string[] = []
  try {
    names = readdirSync(layer, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  } catch { /* no profile layer */ }
  // Prefer the profile that loads this copy, so a sibling profile's hoist is never chosen.
  const own = path.relative(layer, fileURLToPath(packageRoot)).split(path.sep)[0]
  if (own !== '' && own !== '..' && !path.isAbsolute(own)) {
    const index = names.indexOf(own)
    if (index > 0) names = [own, ...names.slice(0, index), ...names.slice(index + 1)]
  }
  for (const name of names) anchors.push(path.join(layer, name, 'package.json'))
  return anchors
}

/** The module resolved from the profile layer, for hosts that only expose it there. */
function profileModuleUrl(specifier: string): string | undefined {
  for (const anchor of profileAnchors()) {
    const url = moduleFrom(anchor, specifier)
    if (url !== undefined) return url
  }
  return undefined
}

/** Whether one URL sits inside this package's checkout or the profile tree that loads it. */
function untrustedSource(url: string): boolean {
  return url.startsWith(packageRoot) || url.startsWith(`${pathToFileURL(profileLayer()).href}/`)
}

/**
 * Pick which copy of a host module to load (#752).
 *
 * `@deepseek-ai/dsh-scope` tags a context with `Symbol('dsh.scope')` and keeps
 * ancestry in a module-private `WeakMap`, so a second copy reads neither:
 * `scopeOf` returns `undefined`, every ancestor lookup collapses to the key
 * itself, and session publication fails its scope check. A `link:`ed checkout
 * resolves the copy inside that checkout, and a profile install can resolve a
 * copy another bundle hoisted ahead of the host's interception layer. When the
 * bare resolution starts inside this package or the profile tree, re-point it
 * at the running host entry's copy, then the profile layer, then the bare copy;
 * every other resolution already is the host's. A re-pointed URL naming the
 * same file as the bare one keeps the bare spelling, so the file loads once.
 * @param bare - URL the bare specifier resolves to from this package.
 * @param host - URL the running host entry resolves to, when it resolves one.
 * @param profile - URL the profile layer resolves to, when it resolves one.
 * @returns the URL to import, or `undefined` when no copy can be resolved.
 */
export function selectModuleSource(bare: string | undefined, host: string | undefined, profile?: string): string | undefined {
  if (bare === undefined) return host ?? profile
  if (!untrustedSource(bare)) return bare
  if (host === undefined) return profile ?? bare
  return sameModule(bare, host) ? bare : host
}

/** Chosen once per specifier: the running host's module tree does not change in one process. */
const moduleSources = new Map<string, string>()

/** Load a host module from the copy the running host uses, never a second copy. */
async function loadHostModule<T>(specifier: string): Promise<T> {
  let source = moduleSources.get(specifier)
  if (source === undefined) {
    let bare: string | undefined
    try { bare = import.meta.resolve(specifier) } catch { bare = undefined }
    source = selectModuleSource(bare, hostModuleUrl(specifier), profileModuleUrl(specifier))
    if (source === undefined) throw new Error(`The host provides no ${specifier} to load`)
    moduleSources.set(specifier, source)
  }
  return import(source) as Promise<T>
}

/** The host's own scope helpers; DSH 0.4 exposes them from `@deepseek-ai/dsh-scope`. */
export type ScopeHelpers = typeof import('@deepseek-ai/dsh-scope')

export function loadScopes(): Promise<ScopeHelpers> {
  return loadHostModule<ScopeHelpers>('@deepseek-ai/dsh-scope')
}

export async function loadUserMessage(): Promise<typeof import('@deepseek-ai/dsh-llm').createUserMessage> {
  return (await loadHostModule<typeof import('@deepseek-ai/dsh-llm')>('@deepseek-ai/dsh-llm')).createUserMessage
}
