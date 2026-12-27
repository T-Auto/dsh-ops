import type { Agent, Context } from '../host/types.js'
import { hostEntryAnchor, loadScopes } from '../host/service.js'
import { toolExecutable, toolLookup } from '../host/tool-registry.js'
import { hostToolKnown, mountSurfaceLock } from '../ptc/surface-lock.js'
import type { IndexedTool } from '../ptc/tool-index.js'
import type { MaintenanceReport } from './maintenance-contract.js'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

/** Verify host bindings in an isolated scope. No agent loop or target execution. */
export async function verifyBindings(ctx: Context, items: IndexedTool[], report: MaintenanceReport) {
  if (!items.length) return
  const unresolved = new Set(items.map(item => item.executor))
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
        const root = new PtcToolRegistry(inner, { name: 'run_code', host: 'bound' })
        root.mountRoot()
        const selected = new Set<string>()
        const before = new Map(items.map(item => [item.executor, toolLookup(tools, item.executor, agent)]))
        const lock = mountSurfaceLock(agent, () => selected, () => {})
        try {
          const first = ToolStep.capture(tools, agent)
          root.bindings(agent, first)
          const candidates = new Set<string>()
          const direct = new Map<string, boolean>()
          const ok = (def: unknown, source: unknown, name: string) => def !== undefined && def === source
            && (def as { name?: unknown }).name === name && Boolean((def as { parameters?: unknown }).parameters)
            && typeof (def as { execute?: unknown }).execute === 'function'
          for (const item of items) {
            const name = item.executor
            if (!before.get(name) || !hostToolKnown(tools, agent, name)) continue
            candidates.add(name)
            // Complementary host tools are no longer locked behind a catalog
            // selection; a directly visible binding is already verified.
            const current = toolExecutable(tools, name, agent, first)
            if (current !== undefined) direct.set(name, ok(current, before.get(name), name))
            else selected.add(name)
          }
          if (selected.size) lock.refresh()
          const next = ToolStep.capture(tools, agent)
          for (const item of items) {
            const name = item.executor
            if (!candidates.has(name)) continue
            const verified = direct.has(name) ? direct.get(name)! : ok(toolExecutable(tools, name, agent, next), before.get(name), name)
            if (verified) report.success.push(name)
            else report.failed.push(name)
            unresolved.delete(name)
          }
        } finally { lock.dispose() }
      } })
    } finally { await scope.dispose() }
  } catch (error) { report.problem = String(error) }
  report.unverified.push(...unresolved)
}
