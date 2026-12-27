import type { Agent, Context } from '../host/types.js'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { hostEntryAnchor, loadScopes } from '../host/service.js'
import { toolDefinitions, toolExecutable, toolLookup } from '../host/tool-registry.js'
import { hostToolKnown, mountSurfaceLock } from '../ptc/surface-lock.js'
import type { IndexedTool } from '../ptc/tool-index.js'
export interface BindingReport { success: string[]; failed: string[]; unverified: string[]; missing?: string[]; problem?: string }

/** Keep unresolved names conservative: without a complete registered inventory nothing is declared missing. */
export function partitionUnresolved(unresolved: Iterable<string>, registered: ReadonlySet<string> | undefined): { unverified: string[]; missing: string[] } {
  const unverified: string[] = [], missing: string[] = []
  for (const name of unresolved) (registered === undefined || registered.has(name) ? unverified : missing).push(name)
  return { unverified, missing }
}

/** Verify host bindings in an isolated scope. No agent loop or target execution. */
export async function verifyBindings(ctx: Context, items: IndexedTool[], report: BindingReport) {
  if (!items.length) return
  const unresolved = new Set(items.map(item => item.executor))
  let registered: Set<string> | undefined
  try {
    const require = createRequire(hostEntryAnchor() ?? import.meta.url)
    const resolve = (name: string) => import(pathToFileURL(require.resolve(name)).href)
    const [{ createScope }, { ToolStep }, { PtcToolRegistry }] = await Promise.all([
      loadScopes(), resolve('@deepseek-ai/dsh-tools/pipeline'), resolve('@deepseek-ai/dsh-tool-registry-ptc'),
    ])
    const id = `ops-catalog-check-${randomUUID()}`
    const agent = { id, session: { id } } as unknown as Agent
    const scope = createScope(ctx, agent)
    try {
      Object.assign(agent, { ctx: scope.ctx })
      await scope.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(inner) {
        const tools = inner.get('tools')!
        try { registered = new Set(toolDefinitions(tools).map(definition => definition.name)) } catch { registered = undefined }
        const root = new PtcToolRegistry(inner, { name: 'run_code', host: 'bound' })
        root.mountRoot()
        const selected = new Set<string>()
        const before = new Map(items.map(item => [item.executor, toolLookup(tools, item.executor, agent)]))
        const lock = mountSurfaceLock(agent, () => selected, () => {})
        try {
          const first = ToolStep.capture(tools, agent)
          root.bindings(agent, first)
          for (const item of items) {
            const name = item.executor
            if (!before.get(name) || !hostToolKnown(tools, agent, name)) continue
            if (!toolExecutable(tools, name, agent, first)) selected.add(name)
          }
          lock.refresh()
          const next = ToolStep.capture(tools, agent)
          for (const name of selected) {
            const def = toolExecutable(tools, name, agent, next)
            const ok = def && def === before.get(name) && def.name === name && def.parameters && typeof def.execute === 'function'
            if (ok) report.success.push(name)
            else report.failed.push(name)
            unresolved.delete(name)
          }
        } finally { lock.dispose() }
      } })
    } finally { await scope.dispose() }
  } catch (error) { report.problem = String(error) }
  const split = partitionUnresolved(unresolved, registered)
  report.unverified.push(...split.unverified)
  if (report.missing) report.missing.push(...split.missing)
  else report.unverified.push(...split.missing)
}
