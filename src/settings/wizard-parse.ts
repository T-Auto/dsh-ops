/**
 * Tolerant parsing of one model answer into catalog entries.
 *
 * A model asked for JSON still wraps it in prose, in a fence, or in both. This module
 * finds the document, validates every entry against the catalog grammar, and keeps an
 * explicit ledger of what it refused: a run that silently drops half the answer is
 * worse than one that writes three entries and says which nine it refused and why.
 *
 * Nothing here performs IO. `parseToolIndex` remains the authority on the finished
 * document; this parser only decides what may enter it.
 *
 * @module dsh-ops/settings/wizard-parse
 */
import { isCatalogText, isIndexedToolId, isHostToolName, MAX_ENTRIES } from '../ptc/tool-index.js'

/** One entry the wizard may write, already reduced to the four allowed keys. */
export type ProposedTool =
  | { id: string; name: string; description: string; kind: 'host'; target: string }
  | { id: string; name: string; description: string; kind: 'executor'; executor: string }

/** What one answer parsed into. */
export type WizardParse =
  | { ok: true; tools: ProposedTool[]; discarded: { id: string; reason: string }[] }
  | { ok: false; reason: string }

const NAME_LIMIT = 80
const DESCRIPTION_LIMIT = 96

/**
 * Find the first balanced JSON object in arbitrary text.
 *
 * Brace counting is string-aware: a `}` inside a quoted description must not close
 * the document early, which is exactly what a naive regex gets wrong on real answers.
 * @param text - the model's whole answer.
 * @returns the balanced object text, or undefined when there is none.
 */
export function firstJsonObject(text: string): string | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return text.slice(start, index + 1)
      if (depth < 0) return undefined
    }
  }
  return undefined
}

/** One rejected proposal, keyed by whatever the model called it. */
const reason = (id: unknown): string => typeof id === 'string' && id !== '' ? id : '(no id)'

/**
 * Parse one model answer.
 * @param text - the model's whole answer.
 * @param executors - the executor names this package implements and may mount.
 * @param maxEntries - effective user-catalog entry cap; omitted keeps the 256 default.
 * @returns the accepted entries plus the refusal ledger, or one reason the whole
 *   answer was unusable.
 */
export function parseWizardAnswer(text: string, executors: readonly string[], maxEntries: number = MAX_ENTRIES): WizardParse {
  const document = firstJsonObject(text)
  if (document === undefined) {
    // A truncated answer is the one failure worth naming apart: it means the model ran
    // out of budget or the transport cut the stream, which the operator can fix by
    // retrying, while "no JSON at all" means the prompt or the model is wrong.
    return { ok: false, reason: text.includes('{')
      ? 'the answer was truncated before the JSON object closed'
      : 'the answer contained no JSON object' }
  }
  let value: unknown
  try { value = JSON.parse(document) }
  catch (error) { return { ok: false, reason: 'the answer was not valid JSON: ' + (error instanceof Error ? error.message : String(error)) } }
  const list = Array.isArray(value) ? value : (value as { tools?: unknown }).tools
  if (!Array.isArray(list)) return { ok: false, reason: 'the answer carried no tools array' }
  const accepted: ProposedTool[] = []
  const discarded: { id: string; reason: string }[] = []
  const ids = new Set<string>()
  const known = new Set(executors)
  for (const raw of list) {
    const entry = raw as Record<string, unknown> | null
    const id = reason(entry?.id)
    // The catalog is capped, but the ledger still has to explain every proposal that
    // does not become an entry: a silent break would leave the operator believing a
    // refusal-free answer was fully written.
    if (accepted.length >= maxEntries) {
      discarded.push({ id, reason: 'the catalog holds at most ' + maxEntries + ' entries; this one was not added' })
      continue
    }
    const refuse = (why: string): void => { discarded.push({ id, reason: why }) }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { refuse('the entry is not an object'); continue }
    if (!isIndexedToolId(entry.id)) { refuse('the id must match ^[a-z][a-z0-9._-]{0,63}$'); continue }
    if (ids.has(entry.id)) { refuse('the id is repeated'); continue }
    const name = entry.name, description = entry.description
    if (!isCatalogText(name, NAME_LIMIT)) { refuse('the name must be one line of at most ' + NAME_LIMIT + ' printable characters'); continue }
    if (!isCatalogText(description, DESCRIPTION_LIMIT)) { refuse('the description must be one line of at most ' + DESCRIPTION_LIMIT + ' printable characters'); continue }
    if (entry.kind === 'host') {
      if (!isHostToolName(entry.target)) { refuse('the target must name a host tool this profile already publishes'); continue }
      ids.add(entry.id)
      accepted.push({ id: entry.id, name, description, kind: 'host', target: entry.target })
      continue
    }
    if (entry.target !== undefined) { refuse(entry.kind === undefined ? 'a host entry must say kind: "host"' : 'an executor entry must not carry a target'); continue }
    if (typeof entry.executor !== 'string' || !known.has(entry.executor)) { refuse('the executor is not an implemented OPS executor'); continue }
    ids.add(entry.id)
    accepted.push({ id: entry.id, name, description, kind: 'executor', executor: entry.executor })
  }
  if (accepted.length === 0) return { ok: false, reason: discarded.length === 0 ? 'the tools array was empty' : 'every proposed entry was refused' }
  return { ok: true, tools: accepted, discarded }
}
