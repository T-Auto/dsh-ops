/** Optional read-only panel. Missing tuiPanels leaves only this component pending. */
import type { Context } from '../../adapter/dsh/types.js'
import type {} from '../../adapter/dsh/types.js'
import type { AttentionLevel } from '../../tui/attention.js'
import { createActivityStore, resolveActivityConfig } from '../../tui/activity.js'
import { createOpsPanel } from '../../tui/panel.js'
import { createAttentionStore } from '../../tui/attention.js'
import { retired as retiredLegacyRow } from '../../settings/legacy.js'

export { Config } from '../../settings/tui-config.js'
export const name = 'dsh-ops-tui'
type State = 'waiting' | 'declined' | 'failed' | 'registered'
export { resolveActivityConfig as resolveTuiConfig }

/** Narrow injected API-v1 surface, independent of a host TUI/React installation. */
export interface TuiPanels {
  register(descriptor: { apiVersion: 1; id: string; title: string; minColumns: number; component: ReturnType<typeof createOpsPanel> }): unknown
  list(): readonly { id: string }[]
  badge(id: string, value: { level: AttentionLevel | undefined; unread: number } | null): void
}
export function apply(ctx: Context, rawConfig?: unknown): void {
  if (retiredLegacyRow(ctx, 'tui')) return
  const config = resolveActivityConfig(rawConfig)
  // Check retirement during the merged mount, even if the service arrives later.
  let state: State | undefined
  function report(next: State): void {
    if (state === next) return
    state = next
    const prefix = 'dsh-ops: tuiPanels API v1'
    if (next === 'registered') ctx.logger.info(`${prefix} registered the OPS sidebar.`)
    else if (next === 'waiting') ctx.logger.warn(`${prefix} unavailable. Waiting for the service. Enable or upgrade dsh-TUI, or disable tui.enabled.`)
    else ctx.logger.warn(`${prefix} registration ${next}. Check dsh-TUI compatibility and panel admission. OPS tools are unchanged.`)
  }
  if (!ctx.get('tuiPanels', false)) report('waiting')
  ctx.on('internal/service', (service, value) => {
    if (service === 'tuiPanels' && !value) report('waiting')
  })
  ctx.inject(['tuiPanels'], inner => mount(inner, config, report))
}

function mount(ctx: Context, config: ReturnType<typeof resolveActivityConfig>, report: (state: State) => void): void {
  const panels = ctx.get('tuiPanels') as TuiPanels
  const store = createActivityStore(config)
  const attention = createAttentionStore()
  let dispose: (() => void) | undefined
  let panelId: string | undefined
  const release = (): void => {
    try { dispose?.() } catch { /* The host may already have withdrawn the service. */ }
    attention.dispose(); store.dispose()
  }
  try {
    const registered = panels.register({ apiVersion: 1, id: 'overview', title: 'OPS', minColumns: 28,
      component: createOpsPanel(store, attention) })
    if (typeof registered !== 'function') {
      release(); report('declined')
      return
    }
    dispose = () => registered()
    // list() returns this activation's host-prefixed IDs.
    panelId = panels.list().find(panel => panel.id.endsWith(':overview'))?.id
  } catch {
    release(); report('failed')
    return
  }
  report('registered')
  const unsubscribe = attention.subscribe(() => {
    const alert = attention.snapshot()
    try { if (panelId) panels.badge(panelId, alert.unread ? { level: alert.level, unread: alert.unread } : null) }
    catch { /* A presentation failure cannot escape into the committed event observer. */ }
  })
  ctx.on('session/event', (session, event) => {
    if (store.observe(session.id, event) && (event.type === 'tool/result' || event.type === 'tool/ptc-dispatch')) {
      attention.observe(store.snapshot(session.id).recent[0])
    }
  })
  ctx.effect(() => () => { unsubscribe(); release() })
}
