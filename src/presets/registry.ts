/** Built-in consumer state; Compatibility is retired by the single-row model. */
import type { Context } from '../host/types.js'
import type { ModeConfig } from './config.js'
import type { ModeId } from './types.js'
import { rootOf } from '../host/service.js'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** A built-in consumer changed its enabled state or configuration. */
    'dsh-ops/modes'(): void
  }
}

export type HeadlessFallbackMode = ModeId | 'none'

interface HeadlessFallbackEntry {
  readonly mode: HeadlessFallbackMode
}

interface State {
  modes: Map<ModeId, ModeConfig>
  headlessFallback?: HeadlessFallbackEntry
}

const states = new WeakMap<object, State>()

/** The shared state of one Cordis root. */
function stateOf(ctx: Context): State {
  const key: object = rootOf(ctx)
  let state = states.get(key)
  if (state === undefined) { state = { modes: new Map() }; states.set(key, state) }
  return state
}

/** Emit a built-in consumer change. */
function notify(ctx: Context): void {
  try { ctx.emit('dsh-ops/modes') } catch { /* an observer's failure is reported by that observer */ }
}

/**
 * Register one enabled mode row.
 * @param ctx - the row's context.
 * @param id - the mode the row enables.
 * @param config - the row's resolved configuration.
 * @returns the disposer that unregisters the mode.
 */
export function joinMode(ctx: Context, id: ModeId, config: ModeConfig): () => void {
  const state = stateOf(ctx)
  state.modes.set(id, config)
  notify(ctx)
  return () => {
    if (state.modes.get(id) !== config) return
    state.modes.delete(id)
    notify(ctx)
  }
}

/**
 * Set the fallback mode used when the host provides no `agentPresets` registry.
 * @param ctx - the row's context.
 * @param mode - built-in mode id or `'none'` to leave headless sessions unmatched.
 * @returns the disposer that restores the `'standard'` default if still active.
 */
export function setHeadlessFallbackMode(ctx: Context, mode: HeadlessFallbackMode): () => void {
  const state = stateOf(ctx)
  const entry: HeadlessFallbackEntry = { mode }
  state.headlessFallback = entry
  notify(ctx)
  return () => {
    if (state.headlessFallback !== entry) return
    state.headlessFallback = undefined
    notify(ctx)
  }
}

/**
 * Current headless fallback mode for this Cordis root (default `'standard'`).
 * @param ctx - any context on the root.
 * @returns the active headless fallback mode.
 */
export function headlessFallbackModeOf(ctx: Context): HeadlessFallbackMode {
  return stateOf(ctx).headlessFallback?.mode ?? 'standard'
}

/**
 * The enabled modes and their configuration.
 * @param ctx - any context on the root.
 * @returns a snapshot keyed by mode id.
 */
export function enabledModes(ctx: Context): ReadonlyMap<ModeId, ModeConfig> {
  return new Map(stateOf(ctx).modes)
}

/**
 * Observe built-in consumer changes.
 * @param ctx - the row's context; the listener is disposed with it.
 * @param listener - the callback to run after a change.
 * @returns the unsubscribe function.
 */
export function onModesChange(ctx: Context, listener: () => void): () => void {
  return ctx.on('dsh-ops/modes', listener)
}
