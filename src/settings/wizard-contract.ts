/**
 * The catalog wizard's wire contract.
 *
 * The browser half imports this module, so it holds types, two parsers and the
 * remote interface — no `node:` import and no host value, only type imports that the
 * client bundler erases.
 *
 * @module dsh-ops/settings/wizard-contract
 */
import type { RemoteResult } from '../host/types.js'
import { isHostToolName } from '../ptc/host-name.js'
import type { ProposedTool } from './wizard-parse.js'

/** One selectable model: one option in the operator's dropdown. */
export interface WizardModel {
  /** Stable option key: `provider\u0000model`. */
  key: string
  provider: string
  /** The provider-neutral model id the request receives. */
  model: string
  /** What the operator reads; provider and model, never a provider secret. */
  label: string
}

/** The operator's pick. Nothing else is trusted from the page. */
export interface WizardChoice { provider: string; model: string }

/** One proposed entry this package refused, and the parser's reason. */
export interface WizardDiscard { id: string; reason: string }

/** The browser may choose how to save, but cannot supply catalog contents or a path. */
export interface WizardDecision { id: string; mode: 'merge' | 'replace' | 'cancel' }
export interface WizardPreview {
  id: string
  added: ProposedTool[]
  changed: { before: ProposedTool; after: ProposedTool }[]
  omitted: ProposedTool[]
}

export function parseWizardDecision(value: unknown): WizardDecision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a wizard decision')
  const { id, mode } = value as Record<string, unknown>
  if (Object.keys(value).some(key => key !== 'id' && key !== 'mode')
    || typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id)
    || (mode !== 'merge' && mode !== 'replace' && mode !== 'cancel')) throw new Error('Invalid wizard decision')
  return { id, mode }
}

/** What one run did. */
export interface WizardResult {
  status: 'written' | 'unchanged' | 'preview' | 'cancelled' | 'failed' | 'unavailable'
  answerProblem?: 'budget' | 'empty' | 'format' | 'batch'
  preview?: WizardPreview
  backup?: string
  message: string
  /** The catalog document that was written, relative to the DSH home. */
  file?: string
  /** Entries the run kept. */
  kept?: number
  /** Groups in the saved catalog. */
  groups?: number
  /** Proposals the parser refused; the run still writes the entries it kept. */
  discarded?: WizardDiscard[]
}

/** What the dropdown can offer right now. */
export interface WizardCatalog {
  status: 'completed' | 'unavailable'
  models: WizardModel[]
  /** Why the list is empty, or which model the last run used. */
  note?: string
  /** The catalog the row is configured to read, relative to the DSH home. */
  target?: string
  /** The option key of the route used last, when one is remembered. */
  selected?: string
  /**
   * Why this row cannot be written, when its own configuration does not parse.
   *
   * A broken `toolIndexFile` is not the same state as an unset one: the reader refuses
   * the row either way, but the wizard can configure an unset path when saving.
   */
  problem?: string
}

/** One cataloged host target that can be pinned in the organizer card. */
export interface WizardPinEntry { id: string; name: string; target: string }

/** The editable always-visible host list, scoped to the active catalog. */
export interface WizardPinsView {
  file: string
  configured: boolean
  entries: WizardPinEntry[]
  pinned: string[]
  /** Pins that no longer match a catalog host entry; they stay editable so they can be removed. */
  orphan: string[]
  /** Whether the row and its disclosure gates currently let a pin take effect. */
  active: boolean
  revision: string
}

/** A page-chosen subset of known host targets; the host still decides what is admissible. */
export interface WizardPinRequest { revision: string; pinned: string[] }

/**
 * Validate the organizer's pin request before it reaches the host.
 * @param value - the wire value.
 * @returns the current revision and a duplicate-free list of host targets.
 */
export function parseWizardPinRequest(value: unknown): WizardPinRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a pinned tools request')
  const { revision, pinned } = value as Record<string, unknown>
  if (Object.keys(value).some(key => key !== 'revision' && key !== 'pinned')
    || typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision)
    || !Array.isArray(pinned) || pinned.length > 256
    || pinned.some(name => !isHostToolName(name))
    || new Set(pinned).size !== pinned.length) throw new Error('Invalid pinned tools request')
  return { revision, pinned: [...pinned] as string[] }
}

export interface WizardTarget {
  file: string
  configured: boolean
  reservedIds: string[]
  /** Absent if this host cannot reliably check the current catalog. */
  pending?: string[]
  /** User catalog host targets, not a claim that their bindings currently work. */
  collected?: string[]
  /** Existing catalog groups preserved by this flat-entry wizard. */
  groups?: number
  notListed?: string[]
  /** Last batch checked by this service on this exact document. */
  lastCheck?: { success: number; failed: number; unverified: number }
  sources?: { source: string; inferred: boolean; count: number }[]
  batchSize?: number
  /** All catalog rows consume slots; only new targets need additional ones. */
  capacity?: { used: number; limit: number; available: number; overflow: number }
  updates?: number
  revision?: string
}

/** The wizard's slice of the `opsSettings` remote. */
export interface WizardRemote {
  /** Read the effective catalog destination without enumerating providers. */
  wizardTarget(): Promise<RemoteResult<WizardTarget>>
  /** List the models a model call may target, and the row's catalog path. */
  wizardModels(): Promise<RemoteResult<WizardCatalog>>
  /** Generate once. Changes to an existing catalog require a separate decision. */
  wizardRun(choice: WizardChoice): Promise<RemoteResult<WizardResult>>
  /** Consume the current preview without another model request. */
  wizardApply(decision: WizardDecision): Promise<RemoteResult<WizardResult>>
  /** Remember the chosen route without calling it. */
  wizardRemember(choice: WizardChoice): Promise<RemoteResult<WizardCatalog>>
  /** Read the always-visible host bindings available to the organizer card. */
  wizardPins(): Promise<RemoteResult<WizardPinsView>>
  /** Save the reviewed always-visible host list without calling a model. */
  wizardSetPins(request: WizardPinRequest): Promise<RemoteResult<WizardPinsView>>
}

/**
 * Validate one wire choice.
 *
 * The page may only pick a route: a provider and a model id, both bounded, both
 * ordinary host strings. Anything else is refused by name so a malformed request
 * cannot reach the model call.
 * @param value - the wire value.
 * @returns the parsed choice.
 */
export function parseWizardChoice(value: unknown): WizardChoice {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a wizard choice object')
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'provider' && key !== 'model') throw new Error('Unexpected wizard choice key ' + JSON.stringify(key))
  }
  const field = (name: 'provider' | 'model'): string => {
    const raw = record[name]
    if (typeof raw !== 'string' || raw.trim() === '') throw new Error('A wizard choice needs a non-empty ' + name)
    if (raw.length > 200) throw new Error('The wizard ' + name + ' is too long')
    return raw
  }
  return { provider: field('provider'), model: field('model') }
}

/** The dropdown key of one route; the page echoes it back unchanged. */
export function wizardKey(provider: string, model: string): string { return provider + '\u0000' + model }
