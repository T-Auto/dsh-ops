/** Match proposals against operator data before any existing catalog can change. */
import { randomUUID } from 'node:crypto'
import { DEFAULT_CATALOG_LIMITS, formatByteLimit, loadToolIndex, parseToolIndex, type CatalogLimits } from '../ptc/tool-index.js'
import type { WizardDiscard, WizardPreview } from './wizard-contract.js'
import type { ProposedTool } from './wizard-parse.js'
import { catalogDocument } from './wizard-file.js'

const binding = (item: ProposedTool): string => item.kind === 'host' ? 'host:' + item.target : 'executor:' + item.executor

export interface CatalogPlan {
  preview: WizardPreview
  merged: string
  replacement: string
  discarded: WizardDiscard[]
}

/** Keep original spelling, ordering and metadata unless replacement is explicitly chosen. */
export function planCatalog(previous: string | undefined, proposals: readonly ProposedTool[],
  hosts: ReadonlySet<string>, refused: WizardDiscard[], limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): CatalogPlan | undefined {
  const raw = previous === undefined ? { version: 2, tools: [] } : JSON.parse(previous)
  const old = parseToolIndex(raw, 'existing catalog', 'user', limits).map<ProposedTool>(item => {
    const { id, name, description, executor } = item
    return item.kind === 'host' ? { id, name, description, kind: 'host', target: executor }
      : { id, name, description, kind: 'executor', executor }
  })
  const bundled = new Set(loadToolIndex().entries.map(entry => entry.id))
  const byId = new Map(old.map(item => [item.id, item]))
  for (const id of byId.keys()) if (bundled.has(id)) throw new Error('existing catalog shadows bundled id ' + id)
  const accepted: ProposedTool[] = []
  for (const item of proposals) {
    const prior = byId.get(item.id)
    if (bundled.has(item.id)) refused.push({ id: item.id, reason: 'the bundled catalog already uses this id' })
    else if (prior && binding(prior) !== binding(item)) refused.push({ id: item.id, reason: 'this id already names another tool' })
    else if (item.kind === 'host' && !hosts.has(item.target)) refused.push({ id: item.id, reason: 'the profile did not offer this target' })
    else accepted.push(item)
  }
  if (accepted.length === 0) return undefined

  // Reserve exact IDs first. Several hand-authored aliases may refer to the same tool.
  const exact = new Set(accepted.map(item => item.id))
  const remaining = new Set(old)
  const added: ProposedTool[] = [], changed: WizardPreview['changed'] = []
  for (const after of accepted) {
    const before = byId.get(after.id) ?? old.find(item => remaining.has(item) && !exact.has(item.id) && binding(item) === binding(after))
    if (!before) { added.push(after); continue }
    remaining.delete(before)
    if (before.id !== after.id || before.name !== after.name || before.description !== after.description) {
      changed.push({ before, after })
    }
  }
  const render = (tools: readonly ProposedTool[]): string => {
    const text = catalogDocument(tools, raw)
    parseToolIndex(JSON.parse(text), 'wizard catalog', 'user', limits)
    if (Buffer.byteLength(text) > limits.maxFileBytes) throw new Error('the merged catalog exceeds ' + formatByteLimit(limits.maxFileBytes))
    return text
  }
  const merged = previous !== undefined && !added.length ? previous : render([...raw.tools, ...added])
  return { preview: { id: randomUUID(), added, changed, omitted: [...remaining] },
    merged, replacement: render(accepted), discarded: refused }
}
