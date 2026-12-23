/** Narrow DSH 0.3.0 host-service lookup and module helpers. */
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { realpathSync } from 'node:fs'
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

/** The host's own scope helpers; DSH 0.3.0 exposes them from `@deepseek-ai/dsh-scope`. */
export type ScopeHelpers = typeof import('@deepseek-ai/dsh-scope')

export function loadScopes(): Promise<ScopeHelpers> {
  return import('@deepseek-ai/dsh-scope')
}

export async function loadUserMessage(): Promise<typeof import('@deepseek-ai/dsh-llm').createUserMessage> {
  const llm = await import('@deepseek-ai/dsh-llm')
  return llm.createUserMessage
}

export interface CarrierHost {
  readonly boot: typeof import('@deepseek-ai/dsh-app-boot')
  readonly yaml: typeof import('yaml')
  readonly atomic: typeof import('@deepseek-ai/dsh-atomic-write')
}

export async function loadCarrierHost(_anchor: string): Promise<CarrierHost> {
  const [boot, yaml, atomic] = await Promise.all([
    import('@deepseek-ai/dsh-app-boot'),
    import('yaml'),
    import('@deepseek-ai/dsh-atomic-write'),
  ])
  return { boot, yaml, atomic }
}

export interface RuntimeVersion {
  runtimeVersion: string
  runtimeVersionSource?: 'host:app-boot/getDshRuntimeVersion'
}

/**
 * On-demand runtime version from the host installation the session serves.
 * A missing, ambiguous, escaped or unreadable installation reports unknown
 * instead of inferring a version from OPS dependencies or environment.
 */
export async function runtimeVersion(ctx: Context): Promise<RuntimeVersion> {
  try {
    const packages = service<import('@deepseek-ai/dsh-app-boot').PluginPackages>(ctx, 'pluginPackages')
    const entries = packages?.resolution?.entries.filter(entry =>
      entry.scope === 'installation' && entry.name === '@deepseek-ai/dsh-app-boot') ?? []
    if (entries.length !== 1 || !path.isAbsolute(entries[0]!.packageDir)) return { runtimeVersion: 'unknown' }
    const require = createRequire(path.join(entries[0]!.packageDir, 'package.json'))
    const file = realpathSync.native(require.resolve('@deepseek-ai/dsh-app-boot'))
    const relative = path.relative(realpathSync.native(entries[0]!.packageDir), file)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return { runtimeVersion: 'unknown' }
    const boot = await import(pathToFileURL(file).href) as {
      getDshRuntimeVersion?: () => unknown
    }
    const version = boot.getDshRuntimeVersion?.()
    if (typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u.test(version)) {
      return { runtimeVersion: version, runtimeVersionSource: 'host:app-boot/getDshRuntimeVersion' }
    }
  } catch { /* Optional host authority unavailable: do not infer a version from another source. */ }
  return { runtimeVersion: 'unknown' }
}
