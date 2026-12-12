/**
 * Which host tools a catalog may describe, and how one becomes a catalog line.
 *
 * The wizard writes entries for *other plugins'* tools, so the enumeration is the
 * whole host tool registry minus this package's own names and the PTC transport —
 * exactly the names a `kind: "host"` entry may address.
 *
 * @module dsh-ops/settings/wizard-tools
 */
import { isHostToolName } from '../ptc/tool-index.js'

/** One tool the wizard may propose: a name the profile already publishes. */
export interface HostTool { name: string; description: string }

/** The first sentence of a description, bounded to the catalog limit. */
export function firstSentence(text: string, limit = 96): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  const stop = flat.search(/[.!?](?:\s|$)/u)
  const sentence = stop < 0 ? flat : flat.slice(0, stop + 1)
  // Count code points, not UTF-16 units: a cut between a surrogate pair would make
  // the description invalid UTF-8 for no reason.
  const points = [...sentence]
  return points.length <= limit ? sentence : points.slice(0, limit).join('').trim()
}

/**
 * Reduce the registry to the tools a catalog may describe.
 *
 * `ops_*` names belong to this package and `run_code` is the presentation
 * transport: a host entry may address neither, so neither is offered.
 * @param definitions - every definition the host registry reports.
 * @returns the enumerable tools, deduplicated and sorted by name.
 */
export function enumerableHostTools(definitions: readonly { name: string; description?: string }[]): HostTool[] {
  const seen = new Set<string>()
  const out: HostTool[] = []
  for (const definition of definitions) {
    if (!isHostToolName(definition.name) || seen.has(definition.name)) continue
    seen.add(definition.name)
    out.push({ name: definition.name, description: firstSentence(definition.description ?? '') || definition.name })
  }
  return out.sort((left, right) => left.name.localeCompare(right.name))
}
