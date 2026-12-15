/**
 * The catalog wizard's wire contract.
 *
 * The browser half imports this module, so it holds types, two parsers and the
 * remote interface — no `node:` import and no host value, only type imports that the
 * client bundler erases.
 *
 * @module dsh-ops/settings/wizard-contract
 */
import type { RemoteResult } from '../adapter/dsh/types.js'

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

/** What one run did. */
export interface WizardResult {
  status: 'written' | 'unchanged' | 'failed' | 'unavailable'
  message: string
  /** The catalog document that was written, relative to the DSH home. */
  file?: string
  /** Entries the run kept. */
  kept?: number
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
   * the row either way, but only the unset case is fixed by one click.
   */
  problem?: string
}

export interface WizardTarget { file: string; configured: boolean; reservedIds: string[] }

/** The wizard's slice of the `opsSettings` remote. */
export interface WizardRemote {
  /** Read the effective catalog destination without enumerating providers. */
  wizardTarget(): Promise<RemoteResult<WizardTarget>>
  /** List the models a model call may target, and the row's catalog path. */
  wizardModels(): Promise<RemoteResult<WizardCatalog>>
  /** Ask one model to propose catalog entries and write the accepted ones. */
  wizardRun(choice: WizardChoice): Promise<RemoteResult<WizardResult>>
  /** Remember the chosen route without calling it. */
  wizardRemember(choice: WizardChoice): Promise<RemoteResult<WizardCatalog>>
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
