/**
 * Per-turn latch over the three batching categories.
 *
 * One notice per category, re-armed by a compliant program: the latch remembers
 * what the model was already told this turn without serializing per-agent state.
 */
import type { Agent } from '../host/types.js'
import { analyzeProgram, violationsOf } from './analyzer.js'
import { noticeText, type GuidanceSurface } from './teaching.js'

/** The three independently latched categories. */
export type BatchingCategory = 'plan' | 'bypass' | 'shape'

/** Delivery priority when one program breaks several categories at once. */
export const CATEGORY_PRIORITY: readonly BatchingCategory[] = Object.freeze(['bypass', 'plan', 'shape'])

/** One notice to deliver, attributed to the category that earned it. */
export interface ProgramNotice {
  readonly category: BatchingCategory
  /** Host turn the notice belongs to; 0 until the host reported one. */
  readonly turn: number
  readonly text: string
}

/** Per-agent latch over the three categories. */
export interface ProgramLatch {
  /** Start a host turn: every category re-arms. Repeating the same turn is a no-op. */
  noteTurn(agent: Agent, turn: number): void
  /** Record one program and return the notice it earns, if any. */
  observe(agent: Agent, code: unknown): ProgramNotice | undefined
  /** Whether a category may still deliver in this turn. */
  isArmed(agent: Agent, category: BatchingCategory): boolean
  /** Deliveries so far this turn, for the optional telemetry line. */
  stats(agent: Agent): { turn: number; plan: number; bypass: number; shape: number; total: number }
  /** Drop all state for one agent. */
  forget(agent: Agent): void
}

/**
 * Create the per-agent latch used by the root `run_code` trigger.
 *
 * Compliance re-arms its own category, so a model that fixes a category and then
 * regresses earns a fresh notice instead of staying silent for the rest of the turn.
 * There is deliberately no per-turn cap: the cost of an extra short notice is bounded
 * by the notice text, while a missed correction lasts the rest of the turn.
 * @returns the latch; state is keyed by agent identity and never serialized.
 */
export function createProgramLatch(surfaceOf: (agent: Agent) => GuidanceSurface, scoped = false): ProgramLatch {
  const states = new WeakMap<Agent, { turn: number; armed: Record<BatchingCategory, boolean>; sent: Record<BatchingCategory, number> }>()
  const fresh = (turn: number) => ({ turn, armed: { plan: true, bypass: true, shape: true }, sent: { plan: 0, bypass: 0, shape: 0 } })
  const stateFor = (agent: Agent) => {
    let state = states.get(agent)
    if (state === undefined) { state = fresh(0); states.set(agent, state) }
    return state
  }
  return {
    noteTurn(agent, turn) {
      const normalised = Number.isSafeInteger(turn) ? turn : 0
      const state = states.get(agent)
      // The host may announce one turn more than once; only a change starts a new turn.
      if (state !== undefined && state.turn === normalised) return
      states.set(agent, fresh(normalised))
    },
    observe(agent, code) {
      const state = stateFor(agent)
      const shape = analyzeProgram(code)
      const violations = violationsOf(shape)
      // A compliant program in a category restores that category's right to speak.
      for (const entry of CATEGORY_PRIORITY) if (!violations[entry]) state.armed[entry] = true
      const category = CATEGORY_PRIORITY.find(entry => (!scoped || entry === 'bypass') && violations[entry] && state.armed[entry])
      if (category === undefined) return undefined
      state.armed[category] = false
      state.sent[category] += 1
      // Read-only policy is per agent, so the surface is resolved at delivery time.
      return { category, turn: state.turn, text: scoped ? 'Use admitted file APIs for file work. Do not bypass path policy or auditing with shell or Node IO.' : noticeText(category, surfaceOf(agent)) }
    },
    isArmed(agent, category) { return stateFor(agent).armed[category] },
    stats(agent) {
      const state = stateFor(agent)
      const { plan, bypass, shape } = state.sent
      return { turn: state.turn, plan, bypass, shape, total: plan + bypass + shape }
    },
    forget(agent) { states.delete(agent) },
  }
}
