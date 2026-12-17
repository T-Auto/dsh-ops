import { createHash } from 'node:crypto'
import type { HostTool } from './wizard-tools.js'

interface Definition extends Partial<HostTool> { name: string; parameters?: unknown; plugin?: unknown; pluginName?: unknown }
export interface Candidate extends HostTool { source: string; inferred: boolean; fingerprint: string }

export function candidate(tool: HostTool, definition: Definition): Candidate {
  const owner = definition.pluginName ?? definition.plugin
  const declared = typeof owner === 'string' && /^[@a-zA-Z0-9_./-]{1,80}$/u.test(owner) ? owner : undefined
  const mcp = /^mcp__([^_].*?)__/u.exec(tool.name)?.[1]
  const source = declared ?? mcp ?? (tool.name.split(/[_.-]/u)[0] || tool.name)
  const fingerprint = createHash('sha256').update(JSON.stringify([source, definition.description, definition.parameters])).digest('hex')
  return { ...tool, source, inferred: !declared && !mcp, fingerprint }
}

/** Keep each source intact. A single large source is always processed in full. */
export function nextBatch(tools: Candidate[]): Candidate[][] {
  const bySource = new Map<string, Candidate[]>()
  for (const tool of tools) {
    const key = JSON.stringify([tool.inferred, tool.source])
    const group = bySource.get(key) ?? []
    group.push(tool); bySource.set(key, group)
  }
  const groups = [...bySource.values()].sort((a, b) => b.length - a.length)
  if (!groups.length) return []
  if (groups[0]!.length > 50) return [groups[0]!]
  const fits = new Map<number, Candidate[][]>([[0, []]])
  for (const group of groups) {
    for (let n = 50; n >= group.length; n--) {
      const prior = fits.get(n - group.length)
      if (prior && !fits.has(n)) fits.set(n, [...prior, group])
    }
    if (fits.has(50)) break
  }
  return fits.get(Math.max(...fits.keys()))!
}
