/**
 * The host support boundary this package declares: engines.dsh in package.json
 * names the accepted range, and activation time is where an unsupported host
 * must hear it (#701, #1146).
 *
 * A host outside that range used to load anyway and fail later - TypeError scope
 * errors backstage, EXECUTOR_UNAVAILABLE in front. The host's own behaviour
 * while loading an unsupported plugin remains upstream; what this package owns
 * is refusing, at activation, in one named diagnosis. The boundary is the whole
 * declared range, not just its first lower bound: a host above every floor can
 * still sit outside an upper bound or between two alternations, and it is just
 * as unsupported. A version the host will not reveal, and a range this module
 * cannot parse, can never be proven outside the range, so both load as before.
 */
import fs from 'node:fs'
import type { Context } from './types.js'
import { runtimeVersion } from './runtime-version.js'

/** One semver triple plus prerelease identifiers; build metadata never affects precedence. */
interface SemVer { major: number; minor: number; patch: number; pre: string[] }

/** One parsed comparator of the supported range subset. */
interface Comparator { operator: RangeOperator; version: SemVer }

type RangeOperator = '>=' | '>' | '<=' | '<' | '='

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+)?$/u
const NUMERIC = /^[0-9]+$/u
const COMPARATOR = /^(>=|<=|>|<|=)?(v?\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+)?)$/u
const BARE_OPERATOR = /^(>=|<=|>|<|=)$/u

/** Parse one strict semver; anything else is not a version this check can judge. */
function parseSemVer(value: string): SemVer | undefined {
  const match = SEMVER.exec(value)
  if (match === null) return undefined
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] === undefined ? [] : match[4].split('.') }
}

/**
 * Semver precedence: negative when left sorts before right, positive after it,
 * zero for equal precedence. Build metadata is already excluded from parsing.
 */
function compare(left: SemVer, right: SemVer): number {
  for (const field of ['major', 'minor', 'patch'] as const) {
    if (left[field] !== right[field]) return left[field] < right[field] ? -1 : 1
  }
  if (left.pre.length === 0) return right.pre.length === 0 ? 0 : 1
  if (right.pre.length === 0) return -1
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index++) {
    const a = left.pre[index], b = right.pre[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    if (NUMERIC.test(a) && NUMERIC.test(b)) return Number(a) < Number(b) ? -1 : 1
    if (NUMERIC.test(a)) return -1
    if (NUMERIC.test(b)) return 1
    return a < b ? -1 : 1
  }
  return 0
}

/**
 * Parse the comparator subset of a declared range: `||` alternations of
 * whitespace-separated comparators (`<`, `<=`, `>`, `>=`, `=` and a bare
 * version). Any other syntax - caret, tilde, hyphen ranges, x-ranges - is not
 * guessed at here: the range is then unjudged, exactly like an unreadable one.
 * @param {string} range - the declared range string.
 * @returns comparator groups, or undefined when the subset cannot express it.
 */
function parseRange(range: string): Comparator[][] | undefined {
  const groups: Comparator[][] = []
  for (const disjunct of range.split('||')) {
    const tokens = disjunct.trim().split(/\s+/u).filter(token => token !== '')
    const group: Comparator[] = []
    for (let index = 0; index < tokens.length; index++) {
      let token = tokens[index]
      const bare = BARE_OPERATOR.exec(token)
      if (bare !== null && tokens[index + 1] !== undefined) token = `${bare[1]}${tokens[++index]}`
      const match = COMPARATOR.exec(token)
      if (match === null) return undefined
      const version = parseSemVer((match[2] as string).replace(/^v/u, ''))
      if (version === undefined) return undefined
      group.push({ operator: (match[1] ?? '=') as RangeOperator, version })
    }
    if (group.length === 0) return undefined
    groups.push(group)
  }
  return groups.length === 0 ? undefined : groups
}

/**
 * The accepted host range this package declares, read once from engines.dsh;
 * undefined when the manifest names none, which disables the check. The manifest
 * is read from the package root beside this module's own tree, so the declared
 * range stays the single source of truth, never a copy.
 * @returns the declared engines.dsh range, or undefined.
 */
export function declaredHostRange(): string | undefined {
  if (cache === undefined) {
    cache = null
    try {
      const manifest = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { engines?: { dsh?: unknown } }
      const range = manifest.engines?.dsh
      if (typeof range === 'string') cache = range
    } catch { /* An unreadable manifest disables the check rather than guessing a range. */ }
  }
  return cache === null ? undefined : cache
}

/** One read of the declared engines.dsh range; null marks "no range declared". */
let cache: string | null | undefined

/**
 * Whether an actual host version falls outside the declared range.
 * @param {string} actual - the host-reported version.
 * @param {string} range - the declared engines.dsh range.
 * @returns true only when both parse and no alternation of the range accepts
 *   the version; undefined when either side is beyond this module's subset.
 */
export function versionOutsideRange(actual: string, range: string): boolean | undefined {
  const host = parseSemVer(actual)
  if (host === undefined) return undefined
  const groups = parseRange(range)
  if (groups === undefined) return undefined
  const accepted = groups.some(group => group.every(comparator => {
    const order = compare(host, comparator.version)
    switch (comparator.operator) {
      case '>=': return order >= 0
      case '>': return order > 0
      case '<=': return order <= 0
      case '<': return order < 0
      default: return order === 0
    }
  }))
  return !accepted
}

/**
 * Refuse activation with one named diagnosis when the host provably falls
 * outside the declared range; an unknown version is released, never punished.
 * @param {Context} ctx - the host context the version probe reads.
 * @returns {Promise<void>} resolves when the host satisfies the declared range.
 */
export async function assertHostFloor(ctx: Context): Promise<void> {
  const range = declaredHostRange()
  if (range === undefined) return
  const { runtimeVersion: version } = await runtimeVersion(ctx)
  if (version === 'unknown') return
  if (versionOutsideRange(version, range) !== true) return
  throw new Error(`This dsh-ops build declares DSH \`${range}\` (package.json engines.dsh); the running host reports ${version}, which that range excludes. A host that does not enforce engines.dsh loads this plugin halfway at best, showing TypeError scope errors backstage and EXECUTOR_UNAVAILABLE in front; a host that does enforce it skips the bundle instead. Upgrade the host runtime, or install a dsh-ops build that declares ${version}.`)
}
