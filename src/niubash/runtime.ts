/** Select the pinned payload in the plugin installation and run directly from it; no runtime copy. */
import fs from 'node:fs'
import path from 'node:path'
import { NIUBASH_WINUXCMD } from './faces.js'
import { NIUBASH_PACKAGE_PATH, NIUBASH_PIN, inspectNiubashTree } from '../cli/niubash-payload.js'

const UNAVAILABLE = 'EXECUTOR_UNAVAILABLE:'
const unavailable = (detail: string): Error => new Error(`${UNAVAILABLE} Niubash payload is unusable: ${detail}. Restore the complete pinned v${NIUBASH_PIN.upstreamVersion} portable tree inside the plugin installation (${NIUBASH_PACKAGE_PATH}) or configure an explicit absolute bashPath; this is not a user authorization denial. Do not bypass confinement or fall back to another shell.`)
const asUnavailable = (error: unknown): Error => error instanceof Error && error.message.startsWith(UNAVAILABLE)
  ? error : unavailable(error instanceof Error ? error.message : String(error))

export interface NativeShellRuntime { file: string; env: NodeJS.ProcessEnv }
export function isNiubashExecutable(file: string): boolean {
  return path.basename(file).toLowerCase() === 'niu.exe'
}

/** Mount-time selection: synchronous, read-only and content-free, so every mode may ask. */
export function selectNiubash(file: string): string {
  try {
    if (!path.isAbsolute(file) || !isNiubashExecutable(file)) throw Error('expected an absolute niu.exe path')
    return inspectNiubashTree(path.dirname(file))
  } catch (error) { throw asUnavailable(error) }
}

/** The child environment for one selected installation tree. Paths name that tree; nothing is copied. */
function runtime(file: string, inheritedPath: string): NativeShellRuntime {
  const root = path.dirname(file)
  return { file, env: { NIU_ROOT: path.join(root, 'winuxcmd'),
    WINUXCMD_PATH: path.join(root, NIUBASH_WINUXCMD), NIU_SKIP_WINUXCMD_ACTIVATION: '1',
    PATH: [root, path.join(root, 'bin'), path.join(root, 'winuxcmd/usr/bin'), path.join(root, 'winuxcmd/bin'), inheritedPath].filter(Boolean).join(path.delimiter) } }
}

function inside(candidate: string, base: string): boolean {
  const relative = path.relative(base, candidate)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** Resolve missing paths through their existing parent for the workspace boundary. */
async function physicalPath(file: string): Promise<string> {
  try { return await fs.promises.realpath(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const parent = path.dirname(file)
    return parent === file ? file : path.join(await physicalPath(parent), path.basename(file))
  }
}

/** Command-time runtime for a selected payload. Host workspace labeling must never reach an
 * executable through the workspace or a junction into it, so the installation tree is checked
 * first. Full access runs without confinement and keeps the account's own authority over every
 * path (#870); the refusal guards exactly the confined modes that label and gate the workspace.
 * Selection validates metadata and never reads bytes, hashes, copies, links or publishes anything.
 */
export async function prepareNiubash(selected: string, inheritedPath = process.env.PATH ?? process.env.Path ?? '', signal: AbortSignal,
  { workspaceRoot, mode }: { workspaceRoot?: string; mode?: 'read-only' | 'workspace-write' | 'danger-full-access' } = {}): Promise<NativeShellRuntime> {
  signal.throwIfAborted()
  if (!path.isAbsolute(selected) || !isNiubashExecutable(selected)) throw unavailable('expected an absolute niu.exe path')
  const base = workspaceRoot !== undefined && workspaceRoot !== '' && mode !== 'danger-full-access' ? path.resolve(workspaceRoot) : undefined
  // Check the workspace before the link refusal: a tree reached through a
  // symlinked alias still sits inside the workspace, and that containment is
  // the honest reason to refuse it in a confined mode.
  const insideWorkspace = async (candidate: string): Promise<boolean> => {
    if (base === undefined) return false
    const physicalBase = await physicalPath(base)
    return inside(path.dirname(candidate), base)
      || inside(await physicalPath(path.dirname(candidate)), physicalBase)
      || inside(await physicalPath(candidate), physicalBase)
  }
  if (await insideWorkspace(selected)) {
    throw unavailable('the Niubash installation tree must stay outside the session workspace in confined modes; install the plugin or configure bashPath outside the workspace')
  }
  let file: string
  try { file = selectNiubash(selected) } catch (error) { throw asUnavailable(error) }
  const root = path.dirname(file)
  if (base !== undefined && (inside(root, base) || inside(await physicalPath(root), await physicalPath(base)))) {
    throw unavailable('the Niubash installation tree must stay outside the session workspace in confined modes; install the plugin or configure bashPath outside the workspace')
  }
  signal.throwIfAborted()
  return runtime(file, inheritedPath)
}

/** The one installation-tree candidate: the payload shipped inside the plugin package. */
export function niubashCandidates(bundleRoot: string): { file: string; source: string }[] {
  return [{ file: path.join(bundleRoot, NIUBASH_PACKAGE_PATH, 'niu.exe'), source: 'bundled' }]
}
