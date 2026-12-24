/**
 * Manual, offline, black-box comparison for Niubash command entry points.
 *
 * This is a targeted diagnostic for the proposed de-duplication: the traditional
 * installation puts a full copy of winuxcmd.exe at every argv0 face, while the
 * lightweight installation puts one small launcher at every face and keeps one
 * winuxcmd.exe beside them. The tool compares those two layouts for a selected
 * set of harmless commands. It is not part of the test runner, package scripts
 * or CI, and it must be invoked by hand in a disposable, isolated Windows x64
 * environment.
 *
 * Static basis: the face names are a subset of NIUBASH_FACES and the argv0
 * layout follows niubashFacePath() in src/niubash/faces.ts and the generated
 * faces in src/cli/niubash-payload.ts. test/niubash-faces-consistency.test.mjs
 * already pins direct faces and the installation tree; test/lib/test-roots.mjs
 * documents why cleanup must be limited to a directory the current run made.
 * This file and its local pipeline module import only Node built-ins. They do
 * not import lib/, runtime/, the 0046 build implementation or any provenance
 * receipt format.
 *
 * Usage:
 *   node test/manual/niubash-launcher-compare.mjs
 *     --launcher <local drive-letter absolute path to launcher.exe>
 *     --winuxcmd <local drive-letter absolute path to frozen winuxcmd.exe>
 *     --launcher-sha256 <64 hexadecimal characters>
 *     --winuxcmd-sha256 <64 hexadecimal characters>
 *     --workdir <local drive-letter absolute existing isolation directory>
 *     [--timing]
 *     [--pipeline]
 *
 * All five value options are required; --timing and --pipeline are optional
 * and off by default; unknown, repeated or missing options are refused.
 * --help prints a short reminder. The two inputs are read only. Their
 * SHA-256 digests must equal the caller-supplied values and the exact verified
 * bytes are what get staged. UNC, device and drive-relative paths are refused.
 * A drive-letter path can still be a mapped network drive; the caller must
 * choose a local isolated directory because this tool does not probe that.
 *
 * Isolation and refusals:
 *  - --workdir must be an existing plain directory, not a symlink or junction
 *    (including in its ancestors), not a drive/filesystem root, outside this
 *    repository checkout, and neither inside nor an ancestor of the users
 *    root, account home, temporary directory, Windows, Program Files,
 *    ProgramData or the per-user app data directories. It must not contain
 *    either input.
 *  - A fresh niubash-launcher-compare-* directory is created below --workdir.
 *    All staged files are written only below that new directory. Nothing is
 *    deleted: neither --workdir, nor the private run directory, nor any input
 *    directory. The private path is printed and retained for inspection,
 *    including after a failure.
 *  - Inputs must be absolute, plain files with the expected digests. A missing
 *    input, an empty input, a digest mismatch, an invalid directory or a
 *    launcher larger than 192 KiB is refused before staging.
 *
 * Layout inside the private directory:
 *   legacy/winuxcmd/usr/bin/winuxcmd.exe       full copy of the frozen main
 *   legacy/winuxcmd/usr/bin/<face>.exe         full copies of the frozen main
 *   light/winuxcmd/usr/bin/winuxcmd.exe        one copy of the frozen main
 *   light/winuxcmd/usr/bin/<face>.exe          copies of the supplied launcher
 *
 * The lightweight launcher must resolve winuxcmd.exe from its own module
 * directory. This tool does not redirect or patch another lookup contract. If
 * the launcher uses a baked external path, the comparison is not isolated and
 * its result must be discarded; a missing master makes the light group fail.
 * Only the following faces are staged and exercised: true, false, test, [,
 * printf, cat, tr, grep. The full face inventory is never materialized or run.
 *
 * The 192 KiB per-entry budget applies to the supplied launcher and to every
 * light face copy. Legacy faces are full copies of the frozen main and are
 * reported separately as the baseline rather than forced under that budget.
 *
 * Each group gets a minimal environment: SystemRoot, WINDIR, SystemDrive,
 * PATH restricted to that group's own bin directory, HOME/USERPROFILE and
 * TEMP/TMP inside the private run, and LC_ALL/LANG=C. The working directory is
 * an empty private directory. This tool itself uses no shell, cmd.exe,
 * inherited PATH, user profile, network or external installation tree to
 * launch a face; the light group relies on the sibling-master contract above.
 *
 * Opt-in paired timing (--timing):
 *  - Without --timing this file behaves exactly as before: no timing launches
 *    and no timing output. With --timing, a measurement phase runs after the
 *    functional cases. It reuses the existing fixed harmless single-step cases
 *    named in TIMING_CASE_IDS; no new command is introduced.
 *  - Each group is warmed up on every timing case first (excluded from the
 *    samples). TIMING_PAIRS sequential pairs then alternate group order:
 *    legacy->light on even pairs, light->legacy on odd pairs. Every measured
 *    launch is checked against the same expected exit code and bytes as the
 *    functional cases.
 *  - A sample is the full child-process round trip, from the spawn request to
 *    process close, measured with process.hrtime.bigint(). It is not the whole
 *    Bash tool call, agent latency or network time.
 *  - At most TIMING_PAIRS pairs are planned and no new launch starts after
 *    TIMING_BUDGET_MS from the start of the timing phase or after the run's
 *    90 s deadline. The per-step 10 s timeout, capture limits and all refusals
 *    still apply. A mismatched, failed, timed-out, overflowed or missing sample
 *    makes the timing result invalid: no benefit is reported and the exit code
 *    is 1.
 *  - The report prints the sample count, both groups' median and p95 and the
 *    paired difference (legacy minus light; positive means light was shorter).
 *    The median/p95 verdict is descriptive, not a significance test.
 *
 * Opt-in concurrent pipelines (--pipeline):
 *  - Without --pipeline no pipeline is spawned, so the default and --timing
 *    paths add no process. With --pipeline, after the functional cases (and
 *    after --timing when both options are given), the fixed pipe-printf-grep
 *    and pipe-cat-tr cases run for both groups as real concurrent pipelines:
 *    the directly spawned upstream stdout is piped to the directly spawned
 *    downstream stdin, with no shell or external tool. Backpressure is left to
 *    Node stream piping and downstream sees EOF when upstream stdout ends.
 *  - The non-empty stdout Buffers, both exit codes and both stderr Buffers of
 *    those cases are compared. A failed start, early downstream close,
 *    overflow, timeout or mismatch fails the pipeline and sets the exit code
 *    to 1. The 10 s step timeout, 90 s run deadline, 64 KiB per-stream capture
 *    limit and bounded cleanup of only the directly spawned children apply;
 *    success is reported only after both direct children have closed. Launcher
 *    descendants are not enumerated or killed, so no descendant-residue claim
 *    is made.
 *
 * Cases invoke each face directly (argv0 dispatch); no "winuxcmd.exe face" form
 * is used. Hard-coded expected bytes cover true/false and test/[, an empty
 * argument, spaces, single and double quotes, shell metacharacters, Unicode,
 * one and two trailing backslashes, text over stdin, grep match and no-match,
 * and two host-fed pipe chains. Both groups are checked against those same
 * expected exit codes and raw stdout/stderr, never against the other group's
 * output, so both sides producing the same wrong bytes still fails.
 *
 * Limits and non-claims:
 *  - This is not a 177-applet sweep, not a conformance suite and not a
 *    replacement for the regular tests. No dangerous applet is invoked.
 *  - It does not cover Ctrl+C or other cancellation, Job Objects or process
 *    groups, process-tree cleanup, interactive terminals, environment
 *    preservation beyond the controlled environment, long command lines,
 *    locale/codepage variation or file-writing applets. The two functional
 *    pipe cases feed one completed face's stdout into the next face's stdin;
 *    concurrent scheduling is covered only by opt-in --pipeline, and neither
 *    covers a shell.
 *  - Every step has a 10 s timeout and the whole run has a 90 s deadline. A
 *    timeout is a failure and its result is never trusted. On Windows
 *    child.kill() can terminate only the direct child; a winuxcmd child created
 *    by the launcher may survive a timed-out light step. No taskkill or Job
 *    Object tree kill is attempted.
 *  - stdout and stderr are each captured up to 64 KiB. Exceeding that limit
 *    stops the direct child and fails the step. Byte counts are still reported.
 *  - This file neither builds nor validates PE architecture or launcher
 *    implementation. Both binaries must have been produced and digested
 *    elsewhere before this tool is called.
 *
 * Exit codes: 0 all cases passed (and the requested timing phase and pipeline
 * checks were valid); 1 a comparison, timing, pipeline or runtime failure;
 * 2 refused input, digest, directory or platform.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPipelineSuites } from './niubash-launcher-pipeline.mjs'

const MAX_ENTRY_BYTES = 192 * 1024
const MAX_CAPTURE_BYTES = 64 * 1024
const STEP_TIMEOUT_MS = 10_000
const TOTAL_TIMEOUT_MS = 90_000
const FACES = Object.freeze(['true', 'false', 'test', '[', 'printf', 'cat', 'tr', 'grep'])
const TIMING_PAIRS = 20
const TIMING_BUDGET_MS = 30_000
const TIMING_CASE_IDS = Object.freeze(['argv0-true', 'test-true', 'grep-match'])
const SCRIPT_PATH = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..', '..')

const USAGE = `Niubash launcher comparison (Windows only, manual, offline)

Usage:
  node test/manual/niubash-launcher-compare.mjs
    --launcher <absolute-launcher.exe>
    --winuxcmd <absolute-winuxcmd.exe>
    --launcher-sha256 <64-hex>
    --winuxcmd-sha256 <64-hex>
    --workdir <absolute-existing-isolation-directory>
    [--timing]
    [--pipeline]

The file header documents refusals, staging layout, cases, limits, exit codes,
the opt-in --timing paired measurement phase and opt-in --pipeline checks.`

class Refusal extends Error {}

function refuse(message) {
  throw new Refusal(message)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function comparablePath(value) {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInside(base, target) {
  const relative = path.relative(comparablePath(base), comparablePath(target))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

export function parseOptions(argv) {
  if (argv.includes('--help')) {
    if (argv.length !== 1) refuse('--help must be used alone')
    return { help: true }
  }
  const known = new Set(['--launcher', '--winuxcmd', '--launcher-sha256', '--winuxcmd-sha256', '--workdir', '--timing', '--pipeline'])
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (!known.has(flag)) refuse(`unknown argument: ${flag}`)
    if (values.has(flag)) refuse(`duplicate option: ${flag}`)
    if (flag === '--timing' || flag === '--pipeline') {
      values.set(flag, true)
      continue
    }
    const value = argv[index + 1]
    if (value === undefined || value === '' || value.startsWith('--')) refuse(`missing value for ${flag}`)
    values.set(flag, value)
    index += 1
  }
  const required = ['--launcher', '--winuxcmd', '--launcher-sha256', '--winuxcmd-sha256', '--workdir']
  const missing = required.filter(flag => !values.has(flag))
  if (missing.length > 0) refuse(`missing required option(s): ${missing.join(', ')}`)
  return {
    help: false,
    launcher: values.get('--launcher'),
    winuxcmd: values.get('--winuxcmd'),
    launcherSha256: values.get('--launcher-sha256'),
    winuxcmdSha256: values.get('--winuxcmd-sha256'),
    workdir: values.get('--workdir'),
    timing: values.has('--timing'),
    pipeline: values.has('--pipeline'),
  }
}

function requireLocalAbsolute(value, label) {
  if (!/^[A-Za-z]:[\\/]/u.test(value)) {
    refuse(`${label} must be a local drive-letter absolute path; UNC, device and drive-relative paths are refused`)
  }
}

function canonicalPath(value, label) {
  let canonical
  try {
    canonical = fs.realpathSync.native(value)
  } catch (error) {
    refuse(`${label} cannot be resolved: ${value} (${errorMessage(error)})`)
  }
  if (comparablePath(value) !== comparablePath(canonical)) {
    refuse(`${label} must not traverse a symbolic link, junction or path alias: ${value}`)
  }
  return canonical
}

function regularFile(value, label) {
  requireLocalAbsolute(value, label)
  const resolved = path.resolve(value)
  let stat
  try {
    stat = fs.lstatSync(resolved)
  } catch {
    refuse(`${label} is missing or inaccessible: ${resolved}`)
  }
  if (stat.isSymbolicLink()) refuse(`${label} must not be a symbolic link: ${resolved}`)
  if (!stat.isFile()) refuse(`${label} must be a regular file: ${resolved}`)
  return canonicalPath(resolved, label)
}

function protectedDirectories() {
  const candidates = [
    path.dirname(os.homedir()), os.homedir(), os.tmpdir(), process.env.USERPROFILE,
    process.env.SystemRoot, process.env.WINDIR,
    process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData,
    process.env.LOCALAPPDATA, process.env.APPDATA,
  ]
  return [...new Set(candidates.filter(value => typeof value === 'string' && value !== '').map(value => {
    const resolved = path.resolve(value)
    try {
      return fs.realpathSync.native(resolved)
    } catch {
      return resolved
    }
  }))]
}

function validateWorkdir(value) {
  requireLocalAbsolute(value, '--workdir')
  const resolved = path.resolve(value)
  let stat
  try {
    stat = fs.lstatSync(resolved)
  } catch {
    refuse(`--workdir must already exist as a plain directory: ${resolved}`)
  }
  if (stat.isSymbolicLink()) refuse(`--workdir must not be a symbolic link: ${resolved}`)
  if (!stat.isDirectory()) refuse(`--workdir must be a directory: ${resolved}`)
  const canonical = canonicalPath(resolved, '--workdir')
  if (comparablePath(canonical) === comparablePath(path.parse(canonical).root)) {
    refuse('--workdir must not be a drive or filesystem root')
  }
  if (isInside(REPO_ROOT, canonical) || isInside(canonical, REPO_ROOT)) {
    refuse('--workdir must be disjoint from this repository checkout')
  }
  for (const protectedDir of protectedDirectories()) {
    if (isInside(protectedDir, canonical)) refuse(`--workdir must not be inside protected directory ${protectedDir}`)
    if (isInside(canonical, protectedDir)) refuse(`--workdir must not contain protected directory ${protectedDir}`)
  }
  return canonical
}

function assertInputsOutsideWorkdir(workdir, launcher, winuxcmd) {
  if (isInside(workdir, launcher)) refuse(`--workdir must not contain the launcher input: ${launcher}`)
  if (isInside(workdir, winuxcmd)) refuse(`--workdir must not contain the winuxcmd input: ${winuxcmd}`)
}

function digestOption(value, label) {
  if (!/^[0-9a-fA-F]{64}$/u.test(value)) refuse(`${label} must be exactly 64 hexadecimal characters`)
  return value.toLowerCase()
}

function verifiedBytes(file, label, expectedSha256, maxBytes) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch (error) {
    refuse(`${label} cannot be inspected: ${file} (${errorMessage(error)})`)
  }
  if (!stat.isFile()) refuse(`${label} must be a regular file: ${file}`)
  if (stat.size === 0) refuse(`${label} is empty: ${file}`)
  if (maxBytes !== undefined && stat.size > maxBytes) {
    refuse(`${label} is ${stat.size} bytes; the ${MAX_ENTRY_BYTES} byte (192 KiB) per-entry budget is exceeded`)
  }
  let bytes
  try {
    bytes = fs.readFileSync(file)
  } catch (error) {
    refuse(`${label} cannot be read: ${file} (${errorMessage(error)})`)
  }
  if (bytes.length !== stat.size) refuse(`${label} changed while it was being read: ${file}`)
  const actualSha256 = createHash('sha256').update(bytes).digest('hex')
  if (actualSha256 !== expectedSha256) {
    refuse(`${label} SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}`)
  }
  return bytes
}

function stageInputs(runDir, launcherBytes, winuxcmdBytes) {
  const legacyBin = path.join(runDir, 'legacy', 'winuxcmd', 'usr', 'bin')
  const lightBin = path.join(runDir, 'light', 'winuxcmd', 'usr', 'bin')
  const cwd = path.join(runDir, 'cwd')
  const temp = path.join(runDir, 'tmp')
  for (const directory of [legacyBin, lightBin, cwd, temp]) fs.mkdirSync(directory, { recursive: true })
  const write = (file, bytes) => fs.writeFileSync(file, bytes, { flag: 'wx' })

  write(path.join(legacyBin, 'winuxcmd.exe'), winuxcmdBytes)
  write(path.join(lightBin, 'winuxcmd.exe'), winuxcmdBytes)
  for (const face of FACES) {
    write(path.join(legacyBin, `${face}.exe`), winuxcmdBytes)
    write(path.join(lightBin, `${face}.exe`), launcherBytes)
  }

  for (const bin of [legacyBin, lightBin]) {
    const stagedMain = fs.lstatSync(path.join(bin, 'winuxcmd.exe'))
    if (!stagedMain.isFile() || stagedMain.size !== winuxcmdBytes.length) {
      throw new Error(`staged winuxcmd.exe has the wrong size in ${bin}`)
    }
  }
  for (const face of FACES) {
    const legacyFace = fs.lstatSync(path.join(legacyBin, `${face}.exe`))
    const lightFace = fs.lstatSync(path.join(lightBin, `${face}.exe`))
    if (!legacyFace.isFile() || legacyFace.size !== winuxcmdBytes.length) {
      throw new Error(`staged legacy face has the wrong size: ${face}`)
    }
    if (!lightFace.isFile() || lightFace.size !== launcherBytes.length) {
      throw new Error(`staged light face has the wrong size: ${face}`)
    }
    if (lightFace.size > MAX_ENTRY_BYTES) {
      throw new Error(`staged light face exceeds the 192 KiB budget: ${face} (${lightFace.size} bytes)`)
    }
  }
  return { runDir, legacyBin, lightBin, cwd, temp }
}

function childEnvironment(staging, binDir) {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
  const windir = process.env.WINDIR ?? process.env.SystemRoot ?? 'C:\\Windows'
  const systemDrive = process.env.SystemDrive
    ?? (/^[A-Za-z]:/u.test(systemRoot) ? systemRoot.slice(0, 2) : 'C:')
  return {
    SystemRoot: systemRoot,
    WINDIR: windir,
    SystemDrive: systemDrive,
    PATH: binDir,
    HOME: staging.temp,
    USERPROFILE: staging.temp,
    TEMP: staging.temp,
    TMP: staging.temp,
    LC_ALL: 'C',
    LANG: 'C',
  }
}

const EMPTY = Buffer.alloc(0)
const utf8 = value => Buffer.from(value, 'utf8')
const lines = (...values) => utf8(values.map(value => `${value}\n`).join(''))
const step = (face, args, code, stdout, stderr = EMPTY) => ({ face, args, expect: { code, stdout, stderr } })

const CASES = Object.freeze([
  {
    id: 'argv0-true',
    input: EMPTY,
    steps: [step('true', [], 0, EMPTY)],
  },
  {
    id: 'argv0-false',
    input: EMPTY,
    steps: [step('false', [], 1, EMPTY)],
  },
  {
    id: 'test-true',
    input: EMPTY,
    steps: [step('test', ['-n', 'alpha'], 0, EMPTY)],
  },
  {
    id: 'test-false',
    input: EMPTY,
    steps: [step('test', ['-z', 'alpha'], 1, EMPTY)],
  },
  {
    id: 'bracket-true',
    input: EMPTY,
    steps: [step('[', ['-n', 'alpha', ']'], 0, EMPTY)],
  },
  {
    id: 'bracket-false',
    input: EMPTY,
    steps: [step('[', ['-z', 'alpha', ']'], 1, EMPTY)],
  },
  {
    id: 'printf-empty-quotes-metacharacters',
    input: EMPTY,
    steps: [step('printf', ['<%s>\\n', '', 'a b"c', "d'e", 'x&y', 'p|q', 'r>s'], 0,
      lines('<>', '<a b"c>', "<d'e>", '<x&y>', '<p|q>', '<r>s>'))],
  },
  {
    id: 'printf-unicode-trailing-backslashes',
    input: EMPTY,
    steps: [step('printf', ['[%s]\\n', '汉字😀', 'quote"tail\\', 'double\\\\'], 0,
      lines('[汉字😀]', '[quote"tail\\]', '[double\\\\]'))],
  },
  {
    id: 'text-cat-stdin',
    input: utf8('alpha\nbeta\n'),
    steps: [step('cat', [], 0, lines('alpha', 'beta'))],
  },
  {
    id: 'text-tr-stdin',
    input: utf8('alpha\nbeta\n'),
    steps: [step('tr', ['a-z', 'A-Z'], 0, lines('ALPHA', 'BETA'))],
  },
  {
    id: 'grep-match',
    input: utf8('alpha\nbeta\n'),
    steps: [step('grep', ['^b'], 0, lines('beta'))],
  },
  {
    id: 'grep-no-match',
    input: utf8('alpha\nbeta\n'),
    steps: [step('grep', ['^z'], 1, EMPTY)],
  },
  {
    id: 'pipe-printf-grep',
    input: EMPTY,
    steps: [
      step('printf', ['alpha\\nbeta\\ngamma\\n'], 0, lines('alpha', 'beta', 'gamma')),
      step('grep', ['^b'], 0, lines('beta')),
    ],
  },
  {
    id: 'pipe-cat-tr',
    input: utf8('MiXeD\n123\n'),
    steps: [
      step('cat', [], 0, lines('MiXeD', '123')),
      step('tr', ['a-z', 'A-Z'], 0, lines('MIXED', '123')),
    ],
  },
])

if (new Set(FACES).size !== FACES.length) throw new Error('the staged face list contains a duplicate')
for (const testCase of CASES) {
  if (typeof testCase.id !== 'string' || testCase.id === '') throw new Error('every case needs an id')
  if (!Buffer.isBuffer(testCase.input)) throw new Error(`case ${testCase.id} needs a Buffer input`)
  if (!Array.isArray(testCase.steps) || testCase.steps.length === 0) throw new Error(`case ${testCase.id} needs at least one step`)
  for (const current of testCase.steps) {
    if (!FACES.includes(current.face)) throw new Error(`case ${testCase.id} uses an unstaged face: ${current.face}`)
    if (!Array.isArray(current.args) || current.args.some(arg => typeof arg !== 'string')) {
      throw new Error(`case ${testCase.id} has non-string arguments`)
    }
    if (!Number.isInteger(current.expect.code) || current.expect.code < 0) {
      throw new Error(`case ${testCase.id} has an invalid expected exit code`)
    }
    if (!Buffer.isBuffer(current.expect.stdout) || !Buffer.isBuffer(current.expect.stderr)) {
      throw new Error(`case ${testCase.id} needs expected stdout and stderr Buffers`)
    }
  }
}
if (new Set(TIMING_CASE_IDS).size !== TIMING_CASE_IDS.length) throw new Error('the timing case list contains a duplicate')
const TIMING_CASES = Object.freeze(TIMING_CASE_IDS.map((id) => {
  const testCase = CASES.find(candidate => candidate.id === id)
  if (testCase === undefined) throw new Error(`timing references an unknown case: ${id}`)
  if (testCase.steps.length !== 1) throw new Error(`timing case ${id} must contain exactly one step`)
  return testCase
}))
const PIPELINE_CASE_IDS = Object.freeze(['pipe-printf-grep', 'pipe-cat-tr'])
const PIPELINE_CASES = Object.freeze(PIPELINE_CASE_IDS.map((id) => {
  const testCase = CASES.find(candidate => candidate.id === id)
  if (testCase === undefined) throw new Error(`pipeline references an unknown case: ${id}`)
  if (testCase.steps.length !== 2) throw new Error(`pipeline case ${id} must contain exactly two steps`)
  return testCase
}))

function runProcess({ executable, args, input, cwd, env, deadline }) {
  return new Promise(resolve => {
    const startedAt = Date.now()
    const timeoutBudget = Math.min(STEP_TIMEOUT_MS, deadline - startedAt)
    if (timeoutBudget <= 0) {
      resolve({
        exitCode: null, signal: null, stdout: EMPTY, stderr: EMPTY,
        stdoutBytes: 0, stderrBytes: 0, timedOut: true, overflow: false, launched: false,
        failure: `the ${TOTAL_TIMEOUT_MS} ms total time budget was exhausted before this step`,
        durationMs: 0,
      })
      return
    }
    let child
    try {
      child = spawn(executable, args, {
        cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false, detached: false,
      })
    } catch (error) {
      resolve({
        exitCode: null, signal: null, stdout: EMPTY, stderr: EMPTY,
        stdoutBytes: 0, stderrBytes: 0, timedOut: false, overflow: false, launched: false,
        failure: `spawn failed: ${errorMessage(error)}`, durationMs: Date.now() - startedAt,
      })
      return
    }

    const stdoutChunks = []
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let keptStdout = 0
    let keptStderr = 0
    let settled = false
    let timedOut = false
    let overflow = false
    let timer

    const finish = (code, signal, failure) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        try { stream?.destroy() } catch { /* best effort */ }
      }
      try { child.unref() } catch { /* already gone */ }
      resolve({
        exitCode: typeof code === 'number' ? code : null,
        signal: signal ?? null,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        stdoutBytes,
        stderrBytes,
        timedOut,
        overflow,
        launched: typeof child.pid === 'number',
        failure: failure ?? null,
        durationMs: Date.now() - startedAt,
      })
    }

    const terminate = () => {
      try {
        if (child.exitCode === null && !child.killed) child.kill()
      } catch { /* best effort */ }
    }

    const collect = (name, chunk) => {
      if (settled) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (name === 'stdout') {
        stdoutBytes += bytes.length
        const take = Math.min(bytes.length, Math.max(0, MAX_CAPTURE_BYTES - keptStdout))
        if (take > 0) {
          stdoutChunks.push(bytes.subarray(0, take))
          keptStdout += take
        }
        if (stdoutBytes > MAX_CAPTURE_BYTES) {
          overflow = true
          terminate()
          finish(null, null, `stdout exceeded the ${MAX_CAPTURE_BYTES} byte capture limit`)
        }
      } else {
        stderrBytes += bytes.length
        const take = Math.min(bytes.length, Math.max(0, MAX_CAPTURE_BYTES - keptStderr))
        if (take > 0) {
          stderrChunks.push(bytes.subarray(0, take))
          keptStderr += take
        }
        if (stderrBytes > MAX_CAPTURE_BYTES) {
          overflow = true
          terminate()
          finish(null, null, `stderr exceeded the ${MAX_CAPTURE_BYTES} byte capture limit`)
        }
      }
    }

    child.stdout?.on('data', chunk => collect('stdout', chunk))
    child.stderr?.on('data', chunk => collect('stderr', chunk))
    child.stdout?.on('error', error => finish(null, null, `stdout read failed: ${errorMessage(error)}`))
    child.stderr?.on('error', error => finish(null, null, `stderr read failed: ${errorMessage(error)}`))
    child.on('error', error => finish(null, null, `spawn failed: ${errorMessage(error)}`))
    child.stdin?.on('error', error => {
      if (error.code !== 'EPIPE') finish(null, null, `stdin write failed: ${errorMessage(error)}`)
    })
    child.on('close', (code, signal) => {
      if (code === null) finish(null, signal, `process ended without an exit code (signal ${signal ?? 'none'})`)
      else finish(code, signal, null)
    })
    timer = setTimeout(() => {
      timedOut = true
      terminate()
      finish(null, null, `timed out after ${timeoutBudget} ms`)
    }, timeoutBudget)
    try {
      child.stdin?.end(input)
    } catch (error) {
      finish(null, null, `stdin write failed: ${errorMessage(error)}`)
    }
  })
}

function preview(bytes) {
  if (bytes.length === 0) return '""'
  const shown = JSON.stringify(bytes.subarray(0, 160).toString('utf8'))
  return bytes.length > 160 ? `${shown}... (${bytes.length} bytes)` : shown
}

function compareStep(expected, actual) {
  const issues = []
  if (actual.failure !== null) issues.push(actual.failure)
  if (actual.exitCode !== expected.code) {
    issues.push(`exit code: expected ${expected.code}, got ${actual.exitCode === null ? 'none' : actual.exitCode}`)
  }
  if (!actual.stdout.equals(expected.stdout)) {
    issues.push(`stdout: expected ${expected.stdout.length} bytes ${preview(expected.stdout)}, got ${actual.stdoutBytes} bytes ${preview(actual.stdout)}`)
  }
  if (!actual.stderr.equals(expected.stderr)) {
    issues.push(`stderr: expected ${expected.stderr.length} bytes ${preview(expected.stderr)}, got ${actual.stderrBytes} bytes ${preview(actual.stderr)}`)
  }
  return issues
}

async function runCase(testCase, group, deadline) {
  const results = []
  let input = testCase.input
  for (const current of testCase.steps) {
    const actual = await runProcess({
      executable: path.join(group.binDir, `${current.face}.exe`),
      args: current.args,
      input,
      cwd: group.cwd,
      env: group.env,
      deadline,
    })
    results.push({ face: current.face, actual, issues: compareStep(current.expect, actual) })
    input = actual.stdout
  }
  return results
}

function summarize(results) {
  const last = results[results.length - 1].actual
  const stdoutBytes = results.reduce((total, result) => total + result.actual.stdoutBytes, 0)
  const stderrBytes = results.reduce((total, result) => total + result.actual.stderrBytes, 0)
  return `steps=${results.length} exit=${last.exitCode === null ? 'none' : last.exitCode} stdout=${stdoutBytes}B stderr=${stderrBytes}B`
}

function numericSamples(values, label) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error(`${label} must be a non-empty array of finite numbers`)
  }
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`${label} must contain only finite numbers`)
    }
  }
  return values
}

/** Median: the middle value, or the mean of the two middle values. */
export function median(values) {
  const samples = numericSamples(values, 'median samples').slice().sort((left, right) => left - right)
  const middle = Math.floor(samples.length / 2)
  return samples.length % 2 === 1 ? samples[middle] : (samples[middle - 1] + samples[middle]) / 2
}

/** Nearest-rank percentile: the smallest sample at or above the requested rank. */
export function percentile(values, fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
    throw new Error('percentile fraction must be finite and greater than 0 and at most 1')
  }
  const samples = numericSamples(values, 'percentile samples').slice().sort((left, right) => left - right)
  return samples[Math.ceil(fraction * samples.length) - 1]
}

/**
 * Summarize paired samples. `complete` must be exactly true for the summary to
 * be valid; unequal or empty sample arrays are rejected, never averaged.
 */
export function summarizeTimingPairs(legacyMs, lightMs, { complete = true } = {}) {
  const legacy = numericSamples(legacyMs, 'legacy timing samples')
  const light = numericSamples(lightMs, 'light timing samples')
  if (legacy.length !== light.length) {
    throw new Error('paired timing needs the same number of legacy and light samples')
  }
  if (legacy.some(value => value < 0) || light.some(value => value < 0)) {
    throw new Error('legacy and light timing samples must not be negative')
  }
  const differences = legacy.map((value, index) => value - light[index])
  return {
    valid: complete === true,
    sampleCount: legacy.length,
    legacy: { medianMs: median(legacy), p95Ms: percentile(legacy, 0.95) },
    light: { medianMs: median(light), p95Ms: percentile(light, 0.95) },
    paired: {
      medianDiffMs: median(differences),
      p95DiffMs: percentile(differences, 0.95),
      positiveCount: differences.filter(value => value > 0).length,
      negativeCount: differences.filter(value => value < 0).length,
    },
  }
}

/** Descriptive verdict; an invalid or incomplete summary never claims a benefit. */
export function timingVerdict(summary) {
  if (summary === null || typeof summary !== 'object' || summary.valid !== true
    || typeof summary.paired?.medianDiffMs !== 'number' || typeof summary.paired?.p95DiffMs !== 'number'
    || !Number.isFinite(summary.paired.medianDiffMs) || !Number.isFinite(summary.paired.p95DiffMs)) {
    return { kind: 'invalid', text: 'INVALID: the timing samples are incomplete or invalid; no timing benefit is claimed' }
  }
  const { medianDiffMs, p95DiffMs } = summary.paired
  if (medianDiffMs > 0 && p95DiffMs > 0) {
    return {
      kind: 'benefit',
      text: 'VALID: light entries show a shorter paired child-process round trip at both median and p95 (descriptive, not a significance test)',
    }
  }
  if (medianDiffMs > 0 || p95DiffMs > 0) {
    return { kind: 'mixed', text: 'VALID but mixed: median and p95 disagree; no clear benefit is claimed' }
  }
  return { kind: 'no-benefit', text: 'VALID: light entries do not show a shorter paired child-process round trip; no benefit is claimed' }
}

function formatTimingMs(value) {
  return `${value.toFixed(3)} ms`
}

async function launchTimed(group, testCase, deadline) {
  const command = testCase.steps[0]
  const startedAt = process.hrtime.bigint()
  const actual = await runProcess({
    executable: path.join(group.binDir, `${command.face}.exe`),
    args: command.args,
    input: testCase.input,
    cwd: group.cwd,
    env: group.env,
    deadline,
  })
  const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6
  const issues = compareStep(command.expect, actual)
  return { elapsedMs, issues, valid: actual.launched && !actual.timedOut && !actual.overflow && issues.length === 0 }
}

async function runTiming(legacy, light, deadline, failedCases) {
  console.log('Timing (explicit --timing; full child-process round trip from spawn request to process close measured with process.hrtime.bigint(), not the whole Bash call or tool-call latency):')
  if (failedCases > 0) {
    console.log(`Timing invalid: ${failedCases} functional case(s) failed; the timing phase was not run`)
    console.log('Timing result: INVALID: no timing benefit is claimed')
    return false
  }
  const timingDeadline = Math.min(Date.now() + TIMING_BUDGET_MS, deadline)
  const expired = () => Date.now() >= timingDeadline
  const invalid = (reason) => {
    console.log(`Timing invalid: ${reason}`)
    console.log('Timing result: INVALID: no timing benefit is claimed')
    return false
  }
  for (const testCase of TIMING_CASES) {
    for (const [label, group] of [['legacy', legacy], ['light', light]]) {
      if (expired()) return invalid(`the ${TIMING_BUDGET_MS} ms timing budget or the ${TOTAL_TIMEOUT_MS} ms run deadline ended before the warm-up on ${testCase.id}`)
      const warmUp = await launchTimed(group, testCase, deadline)
      if (!warmUp.valid) {
        return invalid(`${label} warm-up on ${testCase.id} did not produce a matching result: ${warmUp.issues.join('; ') || 'launch failed'}`)
      }
    }
  }
  const legacyMs = []
  const lightMs = []
  let invalidReason = null
  for (let pair = 0; pair < TIMING_PAIRS && invalidReason === null; pair += 1) {
    if (expired()) {
      invalidReason = `the ${TIMING_BUDGET_MS} ms timing budget or the ${TOTAL_TIMEOUT_MS} ms run deadline ended after ${legacyMs.length} of ${TIMING_PAIRS} planned pairs`
      break
    }
    const testCase = TIMING_CASES[pair % TIMING_CASES.length]
    const order = pair % 2 === 0
      ? [['legacy', legacy], ['light', light]]
      : [['light', light], ['legacy', legacy]]
    const elapsed = {}
    for (const [label, group] of order) {
      if (expired()) {
        invalidReason = `the timing budget or the run deadline ended during pair ${pair + 1} of ${TIMING_PAIRS}`
        break
      }
      const outcome = await launchTimed(group, testCase, deadline)
      if (!outcome.valid) {
        invalidReason = `${label} ${testCase.id} in pair ${pair + 1} did not produce a matching result: ${outcome.issues.join('; ') || 'launch failed'}`
        break
      }
      elapsed[label] = outcome.elapsedMs
    }
    if (invalidReason === null) {
      legacyMs.push(elapsed.legacy)
      lightMs.push(elapsed.light)
    }
  }
  const completedPairs = legacyMs.length
  if (invalidReason === null && completedPairs !== TIMING_PAIRS) {
    invalidReason = `only ${completedPairs} of ${TIMING_PAIRS} planned pairs completed`
  }
  if (invalidReason !== null) {
    console.log(`  completed pairs: ${completedPairs}/${TIMING_PAIRS}; no median is reported for invalid samples`)
    return invalid(invalidReason)
  }
  const summary = summarizeTimingPairs(legacyMs, lightMs, { complete: completedPairs === TIMING_PAIRS })
  const verdict = timingVerdict(summary)
  console.log(`  cases (existing fixed harmless commands): ${TIMING_CASE_IDS.join(', ')}`)
  console.log(`  warm-up launches excluded from samples: ${TIMING_CASES.length * 2}`)
  console.log(`  paired samples: ${summary.sampleCount}; group order alternated (even pairs legacy->light, odd pairs light->legacy)`)
  console.log(`  legacy: median ${formatTimingMs(summary.legacy.medianMs)}, p95 ${formatTimingMs(summary.legacy.p95Ms)}`)
  console.log(`  light: median ${formatTimingMs(summary.light.medianMs)}, p95 ${formatTimingMs(summary.light.p95Ms)}`)
  console.log(`  paired difference legacy - light (positive means light shorter): median ${formatTimingMs(summary.paired.medianDiffMs)}, p95 ${formatTimingMs(summary.paired.p95DiffMs)}; positive ${summary.paired.positiveCount}/${summary.sampleCount}, negative ${summary.paired.negativeCount}/${summary.sampleCount}`)
  console.log(`Timing result: ${verdict.text}`)
  return verdict.kind !== 'invalid'
}

function reportStaging(staging, launcherBytes, winuxcmdBytes) {
  console.log(`private run directory (retained): ${staging.runDir}`)
  console.log(`staged faces: ${FACES.join(', ')}`)
  console.log(`lightweight entry: ${launcherBytes.length} bytes each, budget ${MAX_ENTRY_BYTES} bytes (192 KiB)`)
  console.log(`legacy face: ${winuxcmdBytes.length} bytes each (full frozen main, baseline)`)
  console.log(`main copy: ${winuxcmdBytes.length} bytes in both groups`)
  console.log('controlled environment: PATH=<group bin only>, HOME/TEMP/TMP=<private>, LC_ALL=LANG=C')
  console.log('')
}

async function runSuite(staging, { timing = false } = {}) {
  // The third argument keeps the original signature pinned by the stats test.
  const pipeline = arguments[2] === true
  const legacy = {
    binDir: staging.legacyBin,
    cwd: staging.cwd,
    env: childEnvironment(staging, staging.legacyBin),
  }
  const light = {
    binDir: staging.lightBin,
    cwd: staging.cwd,
    env: childEnvironment(staging, staging.lightBin),
  }
  const deadline = Date.now() + TOTAL_TIMEOUT_MS
  const startedAt = Date.now()
  let failedCases = 0
  let launches = 0
  for (const testCase of CASES) {
    const legacyResults = await runCase(testCase, legacy, deadline)
    const lightResults = await runCase(testCase, light, deadline)
    const passed = [...legacyResults, ...lightResults].every(result => result.issues.length === 0)
    launches += [...legacyResults, ...lightResults].filter(result => result.actual.launched).length
    if (!passed) failedCases += 1
    console.log(`${passed ? 'PASS' : 'FAIL'} ${testCase.id} | legacy ${summarize(legacyResults)} | light ${summarize(lightResults)}`)
    if (!passed) {
      for (const [label, results] of [['legacy', legacyResults], ['light', lightResults]]) {
        for (const [index, result] of results.entries()) {
          for (const issue of result.issues) {
            console.log(`  ${label} step ${index + 1} (${result.face}): ${issue}`)
          }
        }
      }
    }
  }
  const stepPairs = CASES.reduce((total, testCase) => total + testCase.steps.length, 0)
  let timingOk = true
  if (timing) {
    console.log('')
    timingOk = await runTiming(legacy, light, deadline, failedCases)
  }
  let pipelineOk = true
  let pipelineSummary = { failed: 0, total: 0, launched: 0 }
  if (pipeline) {
    console.log('')
    pipelineSummary = await runPipelineSuites({
      cases: PIPELINE_CASES,
      groups: { legacy, light },
      deadline,
      timeoutMs: STEP_TIMEOUT_MS,
      captureLimit: MAX_CAPTURE_BYTES,
      compareStep,
      log: line => console.log(line),
    })
    pipelineOk = pipelineSummary.failed === 0
  }
  const passed = failedCases === 0 && timingOk && pipelineOk
  console.log('')
  console.log(`Summary: ${CASES.length - failedCases}/${CASES.length} cases passed, ${failedCases} failed; ${stepPairs} step pairs compared, ${launches} of ${stepPairs * 2} planned child processes launched.`)
  if (pipeline) {
    console.log(`Pipelines: ${pipelineSummary.total - pipelineSummary.failed}/${pipelineSummary.total} passed, ${pipelineSummary.failed} failed; ${pipelineSummary.launched} pipeline child processes launched.`)
  }
  console.log(`Elapsed: ${Date.now() - startedAt} ms; per-step timeout ${STEP_TIMEOUT_MS} ms; total deadline ${TOTAL_TIMEOUT_MS} ms; capture limit ${MAX_CAPTURE_BYTES} bytes per stream.`)
  console.log(`Result: ${passed ? 'PASS' : 'FAIL'}`)
  return passed ? 0 : 1
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  if (process.platform !== 'win32') refuse('this comparison requires Windows')
  const launcherPath = regularFile(options.launcher, '--launcher')
  const winuxcmdPath = regularFile(options.winuxcmd, '--winuxcmd')
  if (comparablePath(launcherPath) === comparablePath(winuxcmdPath)) {
    refuse('--launcher and --winuxcmd must name different files')
  }
  const workdir = validateWorkdir(options.workdir)
  assertInputsOutsideWorkdir(workdir, launcherPath, winuxcmdPath)
  const launcherSha256 = digestOption(options.launcherSha256, '--launcher-sha256')
  const winuxcmdSha256 = digestOption(options.winuxcmdSha256, '--winuxcmd-sha256')
  const launcherBytes = verifiedBytes(launcherPath, '--launcher', launcherSha256, MAX_ENTRY_BYTES)
  const winuxcmdBytes = verifiedBytes(winuxcmdPath, '--winuxcmd', winuxcmdSha256)

  let runDir
  try {
    runDir = fs.mkdtempSync(path.join(workdir, 'niubash-launcher-compare-'))
  } catch (error) {
    refuse(`could not create a private directory under --workdir: ${errorMessage(error)}`)
  }
  let staging
  try {
    staging = stageInputs(runDir, launcherBytes, winuxcmdBytes)
  } catch (error) {
    console.error(`FAILED: could not stage inputs: ${errorMessage(error)}`)
    console.error(`Private run directory retained for inspection: ${runDir}`)
    return 1
  }
  reportStaging(staging, launcherBytes, winuxcmdBytes)
  try {
    return await runSuite(staging, { timing: options.timing }, options.pipeline)
  } catch (error) {
    console.error(`FAILED: comparison aborted: ${errorMessage(error)}`)
    console.error(`Private run directory retained for inspection: ${runDir}`)
    return 1
  }
}

const ENTRY_POINT = process.argv[1] !== undefined
  && comparablePath(path.resolve(process.argv[1])) === comparablePath(SCRIPT_PATH)
if (ENTRY_POINT) {
  main().then((code) => {
    process.exitCode = code
  }, (error) => {
    if (error instanceof Refusal) {
      console.error(`REFUSED: ${errorMessage(error)}`)
      process.exitCode = 2
      return
    }
    console.error(`FAILED: ${errorMessage(error)}`)
    process.exitCode = 1
  })
}
