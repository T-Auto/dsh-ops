/**
 * What each mode contributes to a session of its preset.
 *
 * This table is the single product contract between the five mode plans and the
 * shared assembly pipeline: resident OPS tools, whether the replacement
 * controller owns official-tool hiding, whether the mode consumes advanced file
 * tools through discovery, and which settings surface it exposes. Consumers read
 * these fields instead of branching on mode ids.
 */
import { publicToolName } from '../policy.js'
import type { ModeId } from './types.js'

import { NATIVE_RESIDENT_RAW } from '../capabilities/profiles.js'
export { NATIVE_RESIDENT_RAW } from '../capabilities/profiles.js'

/** One mode's publication and replacement policy. */
export interface ModePlan {
  /** Publish the resident native file tools for matching Agents. */
  nativeFiles: boolean
  /** Publish the independent OPS Bash tool when the row is on. */
  shell: boolean
  /** Publish Bash on POSIX as well as Windows. */
  shellOnPosix: boolean
  /** Replace the official Windows shell while Bash is visible. */
  hidePwsh: boolean
  /** Publish the PTC SDK APIs for matching Agents. */
  ptc: boolean
  /** Publish the JSON tool directory instead of the typed SDK loader. */
  directory: boolean
  /** The replacement controller hides replaced official tools (otherwise the surface lock owns hiding). */
  replacementsController: boolean
  /** Accept and publish baseline resident file tools. */
  residentTools: boolean
  /** Deliver batching guidance unless the row explicitly turns it off. */
  defaultBatchingGuidance: boolean
  /** The settings surface this mode exposes. */
  settings: 'directory' | 'minimal' | 'enhanced'
  /** The mode's routing section suffix; null publishes no routing text. */
  section: string | null
}

/** Everything one mode publishes; consumers read this instead of branching on ids. */
export const MODE_PLANS: Readonly<Record<ModeId, ModePlan>> = Object.freeze({
  // Minimal keeps its terse prompts: OPS Bash is published independently, and
  // advanced tools arrive through the discovery entry when that row is on.
  minimal: Object.freeze({ nativeFiles: false, shell: true, shellOnPosix: false, hidePwsh: true, ptc: false,
    directory: false, replacementsController: true, residentTools: false, defaultBatchingGuidance: false,
    settings: 'minimal', section: null }),
  standard: Object.freeze({ nativeFiles: true, shell: true, shellOnPosix: false, hidePwsh: true, ptc: false,
    directory: false, replacementsController: true, residentTools: true, defaultBatchingGuidance: false,
    settings: 'enhanced', section: 'standard' }),
  ptc: Object.freeze({ nativeFiles: false, shell: true, shellOnPosix: false, hidePwsh: true, ptc: true,
    directory: false, replacementsController: true, residentTools: true, defaultBatchingGuidance: false,
    settings: 'enhanced', section: 'ptc' }),
  // OPS PTC publishes the JSON directory and Bash on every platform for the next
  // step; the surface lock owns official-tool hiding instead of the replacement
  // controller. It keeps batching guidance and publishes no native routing text.
  'ops-ptc': Object.freeze({ nativeFiles: false, shell: true, shellOnPosix: true, hidePwsh: false, ptc: true,
    directory: true, replacementsController: false, residentTools: true, defaultBatchingGuidance: true,
    settings: 'directory', section: 'ops-ptc' }),
  cordis: Object.freeze({ nativeFiles: true, shell: true, shellOnPosix: false, hidePwsh: true, ptc: false,
    directory: false, replacementsController: true, residentTools: true, defaultBatchingGuidance: false,
    settings: 'enhanced', section: 'cordis' }),
})

/**
 * The resident native capability names of one mode.
 * @param mode - the mode to read.
 * @returns public OPS names, or an empty list when the mode publishes no native file tools.
 */
export function residentTools(mode: ModeId): readonly string[] {
  return MODE_PLANS[mode].nativeFiles ? NATIVE_RESIDENT_RAW.map(raw => publicToolName(raw)) : []
}
