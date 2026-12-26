/**
 * The one temporary root every suite gets, outside the checkout.
 *
 * What this fixes: a fixture created below `os.tmpdir()` inherits whatever
 * directory layout and ACL the caller happened to set up. When TEMP/TMP pointed
 * inside the checkout, a fixture under it could resolve packages from the
 * checkout's own `node_modules` by walking up the tree, and `icacls /setowner`
 * on the fixture was refused by an ACL that does not grant WRITE_OWNER — the
 * same suite then passed or failed depending on where the caller's TEMP
 * happened to be (W-R6; `preset-registration` was the witness).
 *
 * So the suite runner never trusts one ambient directory for the root itself.
 * It walks candidates from the ambient TEMP through the account's own temporary
 * directories, skips any candidate inside the checkout, and accepts the first
 * one where a fixture directory can really be claimed the way the harness
 * claims it. Every suite then gets a private pair of sibling directories below
 * that fixed, per-checkout root — `home` as DSH_HOME and `tmp` as TEMP/TMP —
 * so fixture locations stay distinguishable from the host temp root and from
 * DSH_HOME; the pair is removed when the suite settles.
 *
 * @module dsh-ops/test/test-roots
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Whether `candidate` is `base` itself or lives below it.
 *
 * Windows paths compare case-insensitively, and the caller may hand us a
 * spelling with a different case than the path the OS resolved. Both sides are
 * compared after realpath when they exist; a missing path still compares
 * lexically so the check cannot silently pass.
 * @param {string} base - the containing directory.
 * @param {string} candidate - the path to test.
 * @returns {boolean} true when `candidate` is inside `base`.
 */
export function isInside(base, candidate) {
  const canonical = (value) => {
    let resolved = path.resolve(value)
    try { resolved = realpathSync.native(resolved) } catch { /* missing path: keep the lexical form */ }
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const relative = path.relative(canonical(base), canonical(candidate))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** An 8-hex identity for one checkout, so two checkouts never share one fixed root. */
function checkoutId(packageRoot) {
  return createHash('sha256').update(path.resolve(packageRoot)).digest('hex').slice(0, 8)
}

function localAppDataTemp(env) {
  const local = env.LOCALAPPDATA ?? env.LocalAppData
  return local === undefined || local === '' ? undefined : path.join(local, 'Temp')
}

function homeTemp(env, home) {
  if (process.platform !== 'win32') return undefined
  return path.join(env.USERPROFILE ?? home, 'AppData', 'Local', 'Temp')
}

/**
 * The fixed root candidates for one checkout, most natural first.
 *
 * The ambient temporary directory wins when it is usable; the account's own
 * temporary directories follow, then platform fallbacks, and the checkout's
 * parent is the last resort. Every candidate is outside the checkout and is a
 * fixed path (no random suffix), so repeated runs reuse the same location.
 * @param {string} packageRoot - the checkout that must stay out of the root.
 * @param {object} [options] - inputs.
 * @param {string} [options.ambient] - the platform temporary directory (`os.tmpdir()`).
 * @param {object} [options.env] - the environment to read account directories from.
 * @param {string} [options.home] - the account home directory.
 * @returns {string[]} candidate roots, outside `packageRoot`, without duplicates.
 */
export function rootCandidates(packageRoot, { ambient = tmpdir(), env = process.env, home = homedir() } = {}) {
  const name = `dsh-ops-test-${checkoutId(packageRoot)}`
  const bases = [ambient, localAppDataTemp(env), homeTemp(env, home)]
  bases.push(...(process.platform === 'win32' ? [] : ['/var/tmp', '/tmp']))
  bases.push(path.dirname(path.resolve(packageRoot)))
  const candidates = []
  for (const base of bases) {
    if (base === undefined || base === '') continue
    const root = path.join(path.resolve(base), name)
    if (isInside(packageRoot, root)) continue
    if (!candidates.includes(root)) candidates.push(root)
  }
  return candidates
}

/**
 * The preferred fixed root: the first candidate. Used for reports and tests;
 * {@link createRunRoot} still probes the candidates in order.
 * @param {string} packageRoot - the checkout that must stay out of the root.
 * @param {object} [options] - same as {@link rootCandidates}.
 * @returns {string} the preferred fixed root, outside `packageRoot`.
 */
export function fixedRootPath(packageRoot, options) {
  return rootCandidates(packageRoot, options)[0]
}

/** The current account's SID, read the same way the fixture owner claim reads it. */
function currentUserSid() {
  if (process.platform !== 'win32') return undefined
  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  const probe = spawnSync(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' })
  if (probe.status !== 0 || probe.error) return undefined
  const record = /^"(?:[^"\x00-\x1f\x7f]|"")+","([^"\r\n]+)"(?:\r?\n)?$/.exec(probe.stdout ?? '')
  return record?.[1]
}

/**
 * Whether the harness's fixture ownership claim works below this root.
 *
 * `ownWindowsFixture` runs `icacls /setowner` on every fixture it creates. A
 * temporary area on another volume can own the directory already and still deny
 * that call (it needs WRITE_OWNER), which used to make a suite depend on the
 * caller's TEMP drive. Probing here picks a root where the claim is real rather
 * than discovering it halfway through a suite.
 * @param {string} root - a candidate root.
 * @param {string} [sid] - the account SID, resolved once by the caller.
 * @returns {boolean} whether a fixture below `root` accepts the ownership claim.
 */
export function rootIsUsable(root, sid = currentUserSid()) {
  let probe
  try {
    mkdirSync(root, { recursive: true })
    probe = mkdtempSync(path.join(root, 'probe-'))
    if (process.platform === 'win32') {
      if (sid === undefined) return false
      const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
      const result = spawnSync(path.join(system32, 'icacls.exe'), [probe, '/setowner', `*${sid}`], { encoding: 'utf8' })
      return result.status === 0
    }
    writeFileSync(path.join(probe, 'writable'), 'ok')
    return true
  } catch {
    return false
  } finally {
    if (probe !== undefined) {
      try { rmSync(probe, { recursive: true, force: true }) } catch { /* best effort */ }
    }
  }
}

/**
 * Run directories this process created. Removal is restricted to these paths
 * and re-checks their identity first: a caller-supplied path must never make
 * cleanup delete the shared fixed root, a user directory or another run's
 * directory. The map is keyed by the resolved spelling because Windows paths
 * compare case-insensitively.
 */
const createdRuns = new Map()

function runKey(run) {
  const resolved = path.resolve(run)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function rememberRun(run) {
  const stats = lstatSync(run, { bigint: true })
  createdRuns.set(runKey(run), { path: path.resolve(run), dev: stats.dev, ino: stats.ino })
}

/**
 * Create a run-private directory below the first usable fixed root.
 * @param {object} options - inputs.
 * @param {string} options.packageRoot - the checkout to stay outside.
 * @param {string} [options.ambient] - the ambient temporary base.
 * @param {object} [options.env] - the environment to read account directories from.
 * @param {string} [options.home] - the account home directory.
 * @returns {{root: string, run: string}} the fixed root and this run's directory.
 */
export function createRunRoot({ packageRoot, ambient = tmpdir(), env = process.env, home = homedir() }) {
  if (typeof packageRoot !== 'string' || packageRoot === '') throw new Error('createRunRoot needs the checkout root to stay outside')
  const sid = currentUserSid()
  const rejected = []
  for (const root of rootCandidates(packageRoot, { ambient, env, home })) {
    if (isInside(packageRoot, root)) { rejected.push(`${root} (inside the checkout)`); continue }
    if (!rootIsUsable(root, sid)) { rejected.push(`${root} (fixture ownership unavailable)`); continue }
    const run = mkdtempSync(path.join(root, 'run-'))
    try {
      rememberRun(run)
    } catch (error) {
      try { rmSync(run, { recursive: true, force: true }) } catch { /* best effort */ }
      throw error
    }
    return { root, run }
  }
  throw new Error(`no temporary root outside the checkout can host fixtures; refused: ${rejected.join('; ')}`)
}

/**
 * Remove one run-private directory created by {@link createRunRoot} in this
 * process. The fixed root is left in place: it is the stable, documented
 * location, and deleting it while another run is using it would defeat the
 * point.
 *
 * Everything this process did not create is refused: the shared fixed root,
 * a user path, another run's directory and non-string targets. A created path
 * whose directory has since been replaced by a link or a different directory
 * is refused as well; the device and file id recorded at creation are checked
 * before deleting, so swapping the path cannot redirect cleanup.
 * @param {string} run - the directory {@link createRunRoot} returned.
 * @returns {boolean} whether this call removed the registered directory (or
 * found the one it created already gone).
 */
export function removeRunRoot(run) {
  if (typeof run !== 'string' || run === '') return false
  const key = runKey(run)
  const created = createdRuns.get(key)
  if (created === undefined) return false
  let stats
  try {
    stats = lstatSync(created.path, { bigint: true, throwIfNoEntry: false })
  } catch {
    return false
  }
  if (stats === undefined) {
    createdRuns.delete(key)
    return true
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) return false
  if (stats.dev !== created.dev || stats.ino !== created.ino) return false
  try {
    rmSync(created.path, { recursive: true, force: true, maxRetries: 3 })
    createdRuns.delete(key)
    return true
  } catch {
    return false
  }
}
