/** Trusted cache metadata comes from the host, never tool arguments or selected operation roots. */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import type { SandboxExecutionPolicy, ConfinedArgv } from '../adapter/dsh/types.js'
import type { WorkerStorage } from '../execution/protocol.js'
import { workerEnvelope } from '../execution/protocol.js'
import { CAPABILITIES } from '../capabilities/registry.js'
import { publicToolName } from '../policy.js'
import { sameAuthority } from '../authority-paths.js'
import { prepareWorkspace } from '../workspace-preparation.js'
import { resultSessionNonce, registerResultCleanup } from './result-lifecycle.js'
import type { ResultSession } from './result-lifecycle.js'
import { markCleanupRootLive, registerCleanupRoot, releaseCleanupRootLive } from './result-cleanup-registry.js'
import { rootOf } from '../adapter/dsh/root.js'
import { visibleNames } from '../publication/surface.js'
import { toolLookup } from '../adapter/dsh/tools-compat.js'

interface Subprocess {
  spawn(spec: { argv: string[]; cwd: string; stdio: { stdin: { data: string }; stdout: { maxBytes: number }; stderr: { maxBytes: number } }; graceMs: number; signal: AbortSignal }): {
    done: Promise<{ exitCode: number | null; signal?: unknown }>
    collected: { stdout: { readFrom(offset: number): { text: string; lossy?: boolean } } }
  }
}
export interface StorageHost {
  root?: object
  get(name: 'sandbox'): {
    confine(argv: readonly string[], policy: SandboxExecutionPolicy & { mode: 'read-only' | 'workspace-write' }, signal?: AbortSignal): Promise<ConfinedArgv>
    /** Optional cache-only preparation offered by some providers; neither supported DSH host implements it. */
    prepareResultStorage?(argv: string[], policy: SandboxExecutionPolicy & { mode: 'workspace-write' }, signal?: AbortSignal): Promise<ConfinedArgv>
  } | undefined
  get(name: 'sandboxPolicy'): { resolve(input: { session: ResultSession }): SandboxExecutionPolicy } | undefined
  get(name: 'tools'): unknown
  get(name: 'subprocess'): Subprocess | undefined
}
type Location = { root: string; windowsWriteSid?: string }
const locations = new WeakMap<object, Map<string, Location>>()
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Parse only the runner's pre-separator contract, not the wrapped program's arguments. */
export function windowsCacheLocation(argv: readonly string[]): Location | undefined {
  const separator = argv.indexOf('--')
  if (separator < 1) return undefined
  const flags = argv.slice(1, separator)
  const one = (flag: string): string | undefined => {
    const index = flags.indexOf(flag)
    return index >= 0 && flags.lastIndexOf(flag) === index ? flags[index + 1] : undefined
  }
  const root = one('--temp'), sid = one('--temp-write-sid')
  const match = /^S-1-4-([1-9][0-9]*)-([1-9][0-9]*)-1$/.exec(sid ?? '')
  if (!root || !path.win32.isAbsolute(root) || root.includes('\0') || !match
    || match.slice(1).some(part => Number(part) > 1073741823)) return undefined
  return { root, windowsWriteSid: sid }
}
/**
 * bwrap gives workspace-write children a private tmpfs over /tmp, which hides the host-created
 * cache below tmpdir(). Re-expose exactly that one private directory; every other runner, and
 * read-only bwrap (no tmpfs), already sees it and is returned unchanged.
 */
export function exposePosixCache(argv: readonly string[], storage: WorkerStorage | undefined): string[] {
  const separator = argv.indexOf('--')
  if (!storage || storage.windowsWriteSid !== undefined || separator < 1 || path.basename(argv[0]) !== 'bwrap'
    || !argv.slice(1, separator).some(option => option === '--tmpfs' || option.startsWith('--tmpfs='))
    || !path.isAbsolute(storage.root)) return [...argv]
  return [...argv.slice(0, separator), '--bind', storage.root, storage.root, ...argv.slice(separator)]
}
function posixCacheLocation(key: string, create: boolean): Location | undefined {
  const parent = fs.realpathSync(tmpdir()), root = path.join(parent, `dsh-ops-results-${key}`)
  // Only one fresh leaf under the canonical temp root. No recursive mkdir through caller paths.
  if (create) {
    try { fs.mkdirSync(root, { mode: 0o700 }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  if (!fs.existsSync(root)) return undefined
  const info = fs.lstatSync(root)
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0
    || (process.getuid && info.uid !== process.getuid())) throw new Error('Result cache parent must be private and owned')
  return { root }
}
function currentTools(ctx: StorageHost, scope: unknown, tool: string): string[] {
  const scopeObj = scope && typeof scope === 'object' ? scope : undefined
  const tools = ctx.get('tools')
  const visible = tools === undefined ? new Set<string>() : new Set(visibleNames(tools, scopeObj))
  return CAPABILITIES.filter(item => item.rawName === tool
    || (visible.has(publicToolName(item.rawName)) && toolLookup(tools, publicToolName(item.rawName), scopeObj)))
    .map(item => item.rawName)
}
// Both supported host generations (0.2.3-alpha.2 and 0.3.0-alpha.1) expose session temp
// grants through confine and implement no prepareResultStorage. spillStore.saveText returns
// an opaque locator and cannot authorize worker paging or purge, so it is never a substitute.
async function windowsGrant(ctx: StorageHost, file: string, policy: SandboxExecutionPolicy,
  signal?: AbortSignal, admission?: () => boolean): Promise<ConfinedArgv | undefined> {
  const sandbox = ctx.get('sandbox')
  if (!sandbox || policy.mode === 'read-only' || (admission && !admission())) return undefined
  const writable = { ...policy, mode: 'workspace-write' as const }
  if (sandbox.prepareResultStorage !== undefined) {
    if (typeof sandbox.prepareResultStorage !== 'function') return undefined
    return sandbox.prepareResultStorage([file], writable, signal)
  }
  // Ordinary confinement also prepares workspace ACLs. Never request it for full access.
  if (policy.mode !== 'workspace-write' || policy.additionalWritableRoots?.length || typeof sandbox.confine !== 'function') return undefined
  await prepareWorkspace(writable)
  if (admission && !admission()) return undefined
  return sandbox.confine([file], writable, signal)
}
function grantedLocation(grant?: ConfinedArgv): Location | undefined {
  if (!grant || !['full', 'partial'].includes(grant.enforcement) || !Array.isArray(grant.argv)) return undefined
  return windowsCacheLocation(grant.argv)
}
function unavailable(ctx: StorageHost): undefined {
  const host = ctx as StorageHost & { logger?: { warn?(message: string): void } }
  host.logger?.warn?.('Session result cache unavailable under current host authority.')
  return undefined
}
async function purge(ctx: StorageHost, session: ResultSession, file: string, storage: WorkerStorage,
  original: SandboxExecutionPolicy): Promise<void> {
  const policyService = ctx.get('sandboxPolicy'), subprocess = ctx.get('subprocess')
  const policy = policyService?.resolve({ session })
  if (!policy || !subprocess || policy.mode === 'read-only' || !sameAuthority(policy, original)
    || (process.platform === 'win32' && policy.sessionId !== session.id)) throw new Error('Cleanup authority unavailable')
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000)
  timer.unref?.()
  try {
    let argv = [file]
    if (process.platform === 'win32') {
      const grant = await windowsGrant(ctx, file, policy, controller.signal)
      const location = grantedLocation(grant)
      if (!grant || location?.root !== storage.root || location.windowsWriteSid !== storage.windowsWriteSid) throw new Error('Cleanup cache grant changed')
      if (policy.mode !== 'danger-full-access') argv = grant.argv
    } else if (policy.mode !== 'danger-full-access') {
      const confined = await ctx.get('sandbox')?.confine(argv, { ...policy, mode: 'workspace-write' }, controller.signal)
      if (!confined || !['full', 'partial'].includes(confined.enforcement) || !confined.argv.length) throw new Error('Cleanup confinement unavailable')
      argv = exposePosixCache(confined.argv, storage)
    }
    const latest = policyService?.resolve({ session })
    if (!latest || !sameAuthority(latest, policy)
      || (process.platform === 'win32' && latest?.sessionId !== session.id)) throw new Error('Cleanup authority changed')
    const envelope = workerEnvelope('ptc', { root: policy.workspaceRoot, scope: session.id, tool: 'result', args: { action: 'purge' }, read_only: false }, 5000, storage)
    const handle = subprocess.spawn({ argv, cwd: policy.workspaceRoot, stdio: { stdin: { data: JSON.stringify(envelope) }, stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } }, graceMs: 1000, signal: controller.signal })
    const outcome = await handle.done, output = handle.collected.stdout.readFrom(0)
    const value: unknown = JSON.parse(output.text)
    if (outcome.exitCode !== 0 || outcome.signal || output.lossy || !value || typeof value !== 'object'
      || !('status' in value) || value.status !== 'completed') throw new Error('Cache purge did not complete')
  } finally { clearTimeout(timer) }
}
export async function resultStorage(ctx: StorageHost, session: ResultSession, scope: unknown, file: string,
  tool: string, policy: SandboxExecutionPolicy, denyRoots: string[], denyNames: boolean,
  signal?: AbortSignal, confined?: ConfinedArgv, admission?: () => boolean): Promise<WorkerStorage | undefined> {
  if (admission && !admission()) return undefined
  const nonce = resultSessionNonce(ctx, session), key = digest([session.id, policy.workspaceRoot, nonce])
  const owner = rootOf(ctx)
  let cache = locations.get(owner)
  if (!cache) { cache = new Map(); locations.set(owner, cache) }
  let location = cache.get(key)
  if (process.platform === 'win32') {
    if (policy.sessionId !== session.id) return unavailable(ctx)
    if (policy.mode !== 'read-only') {
      // A remembered location pins the expected grant but cannot renew it.
      try {
        if (confined === undefined) confined = await windowsGrant(ctx, file, policy, signal, admission)
      } catch (error) {
        signal?.throwIfAborted()
        return unavailable(ctx)
      }
      if (admission && !admission()) return undefined
      const current = grantedLocation(confined)
      location = cache.get(key)
      if (!current || (location && (current.root !== location.root || current.windowsWriteSid !== location.windowsWriteSid))) return unavailable(ctx)
      location = current
    }
  } else {
    if (admission && !admission()) return undefined
    // An external reclaimer or the result-cache sweep may have removed the root since the last
    // call; never hand a stale path to the worker. A read-only call simply loses the cache.
    if (location !== undefined && !fs.existsSync(location.root)) { location = undefined; cache.delete(key) }
    location ??= posixCacheLocation(key, policy.mode !== 'read-only')
  }
  if (admission && !admission()) return undefined
  if (!location) return undefined
  const known = cache.has(key)
  cache.set(key, location)
  const root = location.root
  // Register the root in the durable ledger before any caller can use it: a crash between the
  // create above and this write would still leave a reclaimable directory, and a cleanup that
  // fails later must not lose the only name that can address it (#714 mechanism 3). A root that
  // was recreated after an external removal is registered again.
  if (!known) {
    registerCleanupRoot(root, { sessionHeading: digest(session.id), workspaceRoot: policy.workspaceRoot })
    markCleanupRootLive(root)
  }
  const storage: WorkerStorage = { ...location, authorityId: digest([nonce, policy.mode, policy.workspaceRoot, policy.additionalWritableRoots ?? [], denyRoots, denyNames]), allowedTools: currentTools(ctx, scope, tool) }
  registerResultCleanup(ctx, session, key, async () => {
    try { await purge(ctx, session, file, storage, policy) }
    finally { cache.delete(key); releaseCleanupRootLive(root) }
  }, root)
  return storage
}
