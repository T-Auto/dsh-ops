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

const BATCH_SIZE = 50

/** Keep a whole source if it fits both the catalog and 8,192 output tokens at 128 per tool. */
export function nextBatch(tools: Candidate[], known: Pick<ReadonlySet<string>, 'has'>, available: number): Candidate[][] {
  const bySource = new Map<string, Candidate[]>()
  for (const tool of tools) {
    const key = JSON.stringify([tool.inferred, tool.source])
    const group = bySource.get(key) ?? []
    group.push(tool); bySource.set(key, group)
  }
  const groups: Candidate[][] = []
  for (const group of [...bySource.values()].sort((a, b) => b.length - a.length)) {
    // An update can still fit after the last free slot, even in a later source.
    const eligible = group.filter(tool => {
      if (known.has(tool.name)) return true
      if (!available) return false
      available--
      return true
    })
    if (eligible.length > BATCH_SIZE) {
      return [eligible.length === group.length && eligible.length <= 64 ? eligible : eligible.slice(0, BATCH_SIZE)]
    }
    if (eligible.length) groups.push(eligible)
  }
  const fits = new Map<number, Candidate[][]>([[0, []]])
  for (const group of groups) {
    for (let n = BATCH_SIZE; n >= group.length; n--) {
      const prior = fits.get(n - group.length)
      if (prior && !fits.has(n)) fits.set(n, [...prior, group])
    }
    if (fits.has(BATCH_SIZE)) break
  }
  return fits.get(Math.max(...fits.keys()))!
}
