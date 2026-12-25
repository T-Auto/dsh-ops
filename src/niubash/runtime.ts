/** Select the pinned payload in the plugin installation (unpacked tree or bundled archive).
 * An unpacked tree executes directly in place; a bundled compressed archive extracts offline
 * once on first command execution into `<DSH_HOME>/dsh-ops/shells/niubash` using hardlinks. */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { NIUBASH_WINUXCMD } from './faces.js'
import { dshHome } from '../paths.js'
import {
  NIUBASH_HOME_PATH, NIUBASH_PACKAGE_PATH, NIUBASH_PIN,
  inspectNiubashArchiveDir, inspectNiubashTree, niubashBundledArchivePath, stageNiubashArchive,
} from '../cli/niubash-payload.js'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const UNAVAILABLE = 'EXECUTOR_UNAVAILABLE:'
const unavailable = (detail: string): Error => new Error(`${UNAVAILABLE} Niubash payload is unusable: ${detail}. Restore the complete pinned v${NIUBASH_PIN.upstreamVersion} portable tree inside the plugin installation (${NIUBASH_PACKAGE_PATH}) or configure an explicit absolute bashPath; this is not a user authorization denial. Do not bypass confinement or fall back to another shell.`)
const asUnavailable = (error: unknown): Error => error instanceof Error && error.message.startsWith(UNAVAILABLE)
  ? error : unavailable(error instanceof Error ? error.message : String(error))

interface InFlightExtraction {
  target: string
  promise: Promise<void>
  ref: () => void
}
let extractionInFlight: InFlightExtraction | undefined

export interface NativeShellRuntime { file: string; env: NodeJS.ProcessEnv }
export function isNiubashExecutable(file: string): boolean {
  return path.basename(file).toLowerCase() === 'niu.exe'
}

/** Mount-time selection: synchronous, read-only and content-free, so every mode may ask. */
export function selectNiubash(file: string): string {
  try {
    if (!path.isAbsolute(file) || !isNiubashExecutable(file)) throw Error('expected an absolute niu.exe path')
    const directory = path.dirname(file)
    try { return inspectNiubashTree(directory) }
    catch (treeError) {
      if (fs.existsSync(niubashBundledArchivePath(directory))) {
        inspectNiubashArchiveDir(directory)
        return path.join(directory, NIUBASH_PIN.executable)
      }
      throw treeError
    }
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

function runExtractionWorker(archivePath: string, target: string, background: boolean): InFlightExtraction {
  let worker: Worker
  try {
    worker = new Worker(new URL('./extract-worker.js', import.meta.url), {
      workerData: { archivePath, target },
    })
  } catch {
    return {
      target,
      promise: Promise.resolve().then(() => { stageNiubashArchive(archivePath, target) }),
      ref: () => {},
    }
  }
  if (background) worker.unref()
  const promise = new Promise<void>((resolve, reject) => {
    let settled = false
    let ok = false
    worker.once('message', (message: { ok?: boolean }) => {
      if (message?.ok === true) ok = true
    })
    worker.once('error', error => {
      if (!settled) { settled = true; reject(error) }
    })
    worker.once('exit', code => {
      if (settled) return
      settled = true
      if (code === 0 && ok) resolve()
      else reject(new Error(`Niubash extraction worker exited with code ${code}`))
    })
  })
  return { target, promise, ref: () => { worker.ref() } }
}

function startExtraction(archivePath: string, target: string, background: boolean): Promise<void> {
  if (extractionInFlight && extractionInFlight.target === target) {
    if (!background) extractionInFlight.ref()
    return extractionInFlight.promise
  }
  const active = runExtractionWorker(archivePath, target, background)
  extractionInFlight = active
  active.promise.finally(() => {
    if (extractionInFlight === active) extractionInFlight = undefined
  }).catch(() => {})
  return active.promise
}

async function ensureExtractedFromArchive(archivePath: string, target: string): Promise<string> {
  try { return inspectNiubashTree(target) } catch { /* not extracted yet or incomplete */ }
  while (extractionInFlight !== undefined && extractionInFlight.target !== target) {
    await extractionInFlight.promise.catch(() => {})
    try { return inspectNiubashTree(target) } catch { /* proceed */ }
  }
  await startExtraction(archivePath, target, false)
  return inspectNiubashTree(target)
}

/**
 * Trigger a non-blocking background extraction of the bundled Niubash archive on Windows x64.
 * Runs in a detached (unref'd) worker thread so plugin mount never blocks the DSH event loop,
 * and shares the in-flight lock with {@link prepareNiubash} so an early command seamlessly waits.
 */
export function warmupBundledNiubash(bundleRoot = PACKAGE_ROOT): Promise<void> | undefined {
  if (process.platform !== 'win32' || process.arch !== 'x64') return undefined
  if (process.env.DSH_OPS_NO_WARMUP === '1') return undefined
  const directory = path.join(bundleRoot, NIUBASH_PACKAGE_PATH)
  let archivePath: string
  try {
    if (!fs.existsSync(niubashBundledArchivePath(directory))) return undefined
    archivePath = inspectNiubashArchiveDir(directory)
  } catch {
    return undefined
  }
  const target = path.join(dshHome(), NIUBASH_HOME_PATH)
  try { inspectNiubashTree(target); return undefined } catch { /* not yet extracted */ }
  return startExtraction(archivePath, target, true).catch(() => {})
}

/** Command-time runtime for a selected payload. Host workspace labeling must never reach an
 * executable through the workspace or a junction into it, so the installation tree is checked
 * first. Full access runs without confinement and keeps the account's own authority over every
 * path (#870); the refusal guards exactly the confined modes that label and gate the workspace.
 * Pre-unpacked trees run directly in place; bundled compressed archives extract once offline into
 * `<DSH_HOME>/dsh-ops/shells/niubash` using hardlinks.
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
  const selectedDir = path.dirname(selected)
  let file: string
  let archivePath: string | undefined
  try { file = inspectNiubashTree(selectedDir) }
  catch (treeError) {
    try {
      archivePath = inspectNiubashArchiveDir(selectedDir)
      file = path.join(selectedDir, NIUBASH_PIN.executable)
    } catch {
      throw asUnavailable(treeError)
    }
  }
  if (archivePath !== undefined) {
    const target = path.join(dshHome(), NIUBASH_HOME_PATH)
    const targetExe = path.join(target, NIUBASH_PIN.executable)
    if (base !== undefined && (inside(target, base) || inside(await physicalPath(target), await physicalPath(base)))) {
      throw unavailable('the Niubash installation tree must stay outside the session workspace in confined modes; install the plugin or configure bashPath outside the workspace')
    }
    try { file = await ensureExtractedFromArchive(archivePath, target) }
    catch (error) { throw asUnavailable(error) }
    if (file !== targetExe) file = targetExe
  }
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
