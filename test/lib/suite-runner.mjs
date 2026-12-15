import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRunRoot } from './test-roots.mjs'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function testJobs(raw = process.env.DSH_OPS_TEST_JOBS) {
  if (raw === undefined || raw === '') return availableParallelism()
  const jobs = Number(raw)
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error(`invalid DSH_OPS_TEST_JOBS: ${raw}`)
  return jobs
}

/** No exclusive suite overlaps any other suite, including another exclusive suite. */
export async function runPool(suites, { jobs, exclusive = new Set(), run }) {
  const parallel = suites.filter(suite => !exclusive.has(path.basename(suite)))
  const serial = suites.filter(suite => exclusive.has(path.basename(suite)))
  let next = 0
  await Promise.all(Array.from({ length: Math.min(jobs, parallel.length) }, async () => {
    while (next < parallel.length) await run(parallel[next++])
  }))
  for (const suite of serial) await run(suite)
}

/**
 * The variables that decide where a suite resolves its temporary files.
 *
 * Windows environment blocks are case-insensitive, so a stale `Temp` spelling
 * must be removed before the isolated `TEMP` is written; otherwise the child
 * would see two names for two directories.
 */
const ISOLATED_KEYS = new Set(['DSH_HOME', 'TEMP', 'TMP', 'TMPDIR', 'DSH_OPS_TEST_ROOT'])

/**
 * The environment one suite runs in: DSH_HOME and TEMP/TMP are sibling
 * directories below the suite's own root. Keeping them distinct matters —
 * modules such as the panel sink refuse a capture directory that lives inside
 * DSH_HOME, while suites assert that fixture directories under `TEST_HOME` are
 * outside the host's temp root. `DSH_OPS_TEST_ROOT` tells the harness which
 * dedicated root contains the home, because neither TEMP name names it.
 * @param {{home: string, tmp: string, root: string}} paths - the suite's private directories.
 * @param {object} [env] - extra variables that win over the inherited block.
 * @returns {object} a child_process environment.
 */
export function isolatedEnvironment({ home, tmp, root }, env = {}) {
  const inherited = { ...process.env }
  for (const key of Object.keys(inherited)) if (ISOLATED_KEYS.has(key.toUpperCase())) delete inherited[key]
  return { ...inherited, ...env, DSH_HOME: home, DSH_OPS_TEST_ROOT: root, TEMP: tmp, TMP: tmp, TMPDIR: tmp }
}

/**
 * Copy the shared staged payload below one suite's private home so concurrent
 * suites execute (and write into) their own tree.
 * @param {string} source - the verified staged payload directory.
 * @param {string} home - the suite's private directory.
 * @returns {string} the private `niu.exe` path for `DSH_OPS_TEST_NIUBASH`.
 */
export function copyStagedPayload(source, home) {
  if (!statSync(source).isDirectory()) throw new Error(`staged Niubash payload is not a directory: ${source}`)
  const target = path.join(home, 'niubash-payload')
  cpSync(source, target, { recursive: true, dereference: false })
  if (!existsSync(path.join(target, 'niu.exe'))) throw new Error(`staged Niubash payload has no niu.exe: ${source}`)
  return path.join(target, 'niu.exe')
}

let fallbackRunRoot
/** Direct callers (unit tests, single-suite runs) still get the checkout-external root. */
function runRootDirectory(runRoot) {
  if (runRoot !== undefined) return runRoot
  fallbackRunRoot ??= createRunRoot({ packageRoot: PACKAGE_ROOT }).run
  return fallbackRunRoot
}

/**
 * Prepare the legacy MSYS runtime through the same production call the suite
 * uses, but before the suite's own deadline starts.
 *
 * The permission matrix already does this itself because one cold staging pass
 * (measured 12.7s on an idle host, 17-34s under load) exceeds its 10-second
 * command budget. That setup is fixture work, not the behavior under test; with
 * a dozen other suites and other workstations running, the staging consumed a
 * third of the 120-second suite deadline and pushed the suite over it. The
 * suite still calls production `confinedBash` and still asserts the prepared
 * runtime lives below its `DSH_HOME`; it simply finds a warm copy, exactly as a
 * user's second call does.
 * @param {string} file - the pinned `bash.exe` path.
 * @param {string} home - the suite's private DSH_HOME.
 * @returns {Promise<string>} the prepared executable path.
 */
export async function prewarmLegacyBash(file, home) {
  const [{ resolveShells }, { confinedBash }] = await Promise.all([
    import('../../lib/shells.js'), import('../../lib/bash-ipc.js'),
  ])
  const shells = resolveShells({ allowSystemShellFallback: true, bashPath: file })
  if (!shells.bash.available) throw new Error(`legacy Bash fixture is unavailable: ${shells.bash.detail ?? shells.bash.source}`)
  return confinedBash(shells.bash.file, { home, source: shells.bash.source }).file
}

/** Buffer stdout and stderr together in arrival order; the caller prints one finished block. */
export async function runSuite(suite, { cwd, env = {}, timeoutMs, runRoot, payloadSource, warmLegacyBash }) {
  const root = runRootDirectory(runRoot)
  const suiteRoot = mkdtempSync(path.join(root, 'dsh-ops-test-suite-'))
  const home = path.join(suiteRoot, 'home')
  const tmp = path.join(suiteRoot, 'tmp')
  mkdirSync(home, { recursive: true })
  mkdirSync(tmp, { recursive: true })
  const label = path.basename(suite)
  const started = performance.now()
  const chunks = []
  if (warmLegacyBash !== undefined) {
    const warmStarted = performance.now()
    try {
      const prepared = await prewarmLegacyBash(warmLegacyBash, home)
      chunks.push(Buffer.from(`--- ${label}: pre-warmed the legacy Bash runtime at ${prepared} in ${Math.round(performance.now() - warmStarted)}ms (outside the suite deadline)\n`))
    } catch (error) {
      chunks.push(Buffer.from(`--- ${label}: legacy Bash pre-warm failed: ${error}\n`))
    }
  }
  let childEnv
  try {
    childEnv = isolatedEnvironment({ home, tmp, root: suiteRoot }, payloadSource === undefined
      ? env
      : { ...env, DSH_OPS_TEST_NIUBASH: copyStagedPayload(payloadSource, home) })
  } catch (error) {
    rmSync(suiteRoot, { recursive: true, force: true })
    return { label, status: 1, timedOut: false, durationMs: performance.now() - started,
      output: `--- ${label} could not prepare its private Niubash payload copy: ${error}\n` }
  }
  const child = spawn(process.execPath, [suite], {
    cwd, env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  })
  child.stdout.on('data', chunk => chunks.push(chunk))
  child.stderr.on('data', chunk => chunks.push(chunk))
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    chunks.push(Buffer.from(`--- ${label} exceeded the ${Math.round(timeoutMs / 1000)}s suite deadline; stopping its owned process tree\n`))
    if (!child.pid) return
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 })
    } else {
      try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
        if (error.code !== 'ESRCH') chunks.push(Buffer.from(`${error}\n`))
      }
    }
  }, timeoutMs)
  const status = await new Promise(resolve => {
    let settled = false
    const finish = code => {
      if (settled) return
      settled = true
      resolve(code)
    }
    child.once('error', error => { chunks.push(Buffer.from(`${error}\n`)); finish(null) })
    child.once('close', finish)
  })
  clearTimeout(timer)
  let cleanupFailed = false
  try { rmSync(suiteRoot, { recursive: true, force: true }) } catch (error) {
    cleanupFailed = true
    chunks.push(Buffer.from(`cannot remove suite home: ${error}\n`))
  }
  return { label, status: cleanupFailed ? 1 : status, timedOut,
    durationMs: performance.now() - started, output: Buffer.concat(chunks).toString('utf8') }
}
