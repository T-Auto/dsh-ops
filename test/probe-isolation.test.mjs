/**
 * Probe-isolation suite entry.
 *
 * The legacy suite is preserved byte-for-byte as probe-isolation.legacy.mjs;
 * its SHA-256 is measured here at run time and recorded in the task report as
 * migration evidence. It is not asserted or pinned by this entry.
 * DSH 0.3.0-alpha.1 replaced the legacy asynchronous `tools.resolve()` admission
 * with a synchronous `ToolStep.capture()`, so the legacy text and the 0.3 step
 * checks cannot answer for the same host contract.
 *
 * This entry boots one minimal real host, reads the live tools contract, then
 * runs the implementation(s): a single contract is loaded in-process through
 * this original suite path, while a hybrid host runs both implementations in
 * separate child processes so each keeps a clean harness tally:
 * - legacy: the 12 original checks when resolve/schemas/get/executable exist;
 * - v030: the step-based checks when setHosts/setRoot/include/getAll/get exist;
 * - hybrid: both, explicitly recorded; one same-named method is not enough to
 *   choose a branch.
 * An unknown or incomplete contract is a named failure, never a skip. The
 * historical legacy failure on DSH 0.3.0-alpha.1 is cited from the original
 * 20e8f926 log (review55-38976/20e8f926.log L2641-L2732: 12/12 failed; first
 * error TypeError: ctx.tools.resolve is not a function at legacy line 34/50);
 * this entry does not reproduce that run.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bootHost, shutdown } from './lib/host.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const legacyModule = path.join(here, 'probe-isolation.legacy.mjs')
const v030Module = path.join(here, 'probe-isolation.v030.mjs')
const legacySha256 = createHash('sha256').update(readFileSync(legacyModule)).digest('hex')

const require = createRequire(import.meta.url)
let hostVersion
try {
  hostVersion = require('@deepseek-ai/dsh-tools/package.json').version
} catch (error) {
  throw new Error(`probe-isolation: cannot read the @deepseek-ai/dsh-tools version: ${error?.message ?? error}`)
}

const LEGACY_APIS = ['resolve', 'schemas', 'get', 'executable']
const V030_APIS = ['setHosts', 'setRoot', 'include', 'getAll', 'get']

/** Read the two complete public contracts without guessing from a single method. */
function contractOf(tools) {
  const has = name => typeof tools?.[name] === 'function'
  return {
    legacy: LEGACY_APIS.every(has),
    v030: V030_APIS.every(has),
    present: [...new Set([...LEGACY_APIS, ...V030_APIS])].filter(has),
  }
}

let ctx
let contracts
try {
  const booted = await bootHost({})
  ctx = booted.ctx
  const tools = ctx.get('tools')
  if (!tools || typeof tools !== 'object') throw new Error('the tools service is unavailable')
  contracts = contractOf(tools)
  if (!contracts.legacy && !contracts.v030) {
    const missing = [...LEGACY_APIS, ...V030_APIS].filter(name => typeof tools[name] !== 'function')
    throw new Error(`unknown or incomplete host tools contract; present [${contracts.present.join(', ')}], missing [${missing.join(', ')}]. Refusing to guess a suite.`)
  }
} catch (error) {
  throw new Error(`probe-isolation: cannot determine the live host tools contract: ${error?.message ?? error}`)
} finally {
  if (ctx) await shutdown(ctx)
}

const contract = contracts.legacy && contracts.v030 ? 'hybrid' : contracts.legacy ? 'legacy' : 'v030'
console.log(`dsh-ops probe-isolation: contract=${contract}, @deepseek-ai/dsh-tools=${hostVersion}, legacy sha256=${legacySha256}, legacy=${contracts.legacy ? 'complete' : 'incomplete'}, v030=${contracts.v030 ? 'complete' : 'incomplete'}`)

/** A child gets its own sub-home under the runner's throwaway DSH_HOME. */
function childHome(name) {
  const home = path.join(process.env.DSH_HOME, `probe-isolation-${name}`)
  mkdirSync(home, { recursive: true })
  return home
}

/** Run one implementation module as a native child of this suite entry. */
function runModule(module, label) {
  const result = spawnSync(process.execPath, [module], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_HOME: childHome(label) },
    stdio: 'inherit',
    timeout: 100_000,
  })
  if (result.error) throw new Error(`cannot run the ${label} module: ${result.error.message}`)
  if (result.signal) throw new Error(`the ${label} module was terminated by ${result.signal}`)
  if (result.status === 77) throw new Error(`the ${label} module skipped itself (exit 77); a skip is not a pass`)
  return result.status ?? 1
}

const results = []
if (contract === 'hybrid') {
  try {
    results.push(['legacy', runModule(legacyModule, 'legacy')])
    results.push(['v030', runModule(v030Module, 'v030')])
  } catch (error) {
    console.error(`\ndsh-ops probe-isolation: ${error?.message ?? error}`)
    process.exit(1)
  }
  console.log(`\ndsh-ops probe-isolation: ${results.map(([label, status]) => `${label}=${status}`).join(', ')}`)
  process.exitCode = results.every(([, status]) => status === 0) ? 0 : 1
} else {
  try {
    await import(pathToFileURL(contract === 'legacy' ? legacyModule : v030Module).href)
  } catch (error) {
    console.error(`\ndsh-ops probe-isolation: the ${contract} module failed: ${error?.message ?? error}`)
    process.exit(1)
  }
}
