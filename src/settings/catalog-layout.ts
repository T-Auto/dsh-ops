/** Stage-2 catalog layout: whole-catalog flat/prefix-group decision, strict validation and one repair. */
import { randomUUID } from 'node:crypto'
import { isCatalogText, isHostToolPrefix, MAX_ENTRIES } from '../ptc/tool-index.js'
import { CATALOG_REASONING_EFFORTS, deadline, streamFailureText, type CatalogLlm, type CatalogReasoningEffort } from './catalog-model.js'
import type { ModelRoute } from './catalog-route.js'
import type { CatalogUsageInput } from './session-usage.js'

export const LAYOUT_MAX_TOKENS = 24_576
export const LAYOUT_SYSTEM_PROMPT = [
  'Organize the supplied tools into flat entries and prefix groups.',
  '',
  'Inputs:',
  '- catalog: {"version":2,"tools":[{"id":"...","name":"...","description":"...","kind":"host","target":"..."}]}',
  '- usage: {"window":{...},"coverage":{...},"usage":[{"target":"...","calls":N,"sessions":N,"lastUsedAt":"..."}]}',
  '',
  'Return one JSON object only (no prose, no markdown fences, no extra keys):',
  '{"groups":[{"name":"...","description":"...","prefixes":["..."]}],"flat":["target1","target2"]}',
  '',
  'Rules:',
  '- Partition every target in catalog.tools exactly once: either in flat, or matched by exactly one group prefix (target.startsWith(prefix)). Do not invent, omit, or duplicate targets.',
  '- flat contains catalog target strings only. No group prefix may match any target in flat.',
  '- Each group has exactly name, description, and prefixes (no id). Write English single-line printable text with no leading/trailing spaces; aim for 40-80 chars for descriptions (hard limits: name <= 80, description <= 96).',
  '- Each prefix is a literal tool-name prefix (1-64 chars, starts with letter/underscore, only letters/digits/underscore/dot/dash, no regex/wildcards) that matches at least one catalog target. Prefixes must be distinct and non-overlapping within and across groups.',
  '- Prefer broad family prefixes (e.g., one shared prefix for a whole namespace) over splitting a family into many narrow prefixes; only carve out narrow prefixes when a pinned or high-frequency tool from that family must stay in flat.',
  '- At most 64 groups; flat.length + groups.length must not exceed the capacity given in the user message.',
  '- usage is guidance, not a hard cutoff: keep high-call/multi-session tools in flat; group low-use or unrecorded families sharing a prefix. Missing from usage only means no calls in this window.',
  '- Work by prefix families rather than enumerating all targets one by one in reasoning; keep planning concise and emit the JSON directly.',
].join('\n')

export interface LayoutGroup { name: string; description: string; prefixes: string[] }
export interface LayoutDecision { groups: LayoutGroup[]; flat: string[] }
export interface LayoutCatalogEntry { id: string; name: string; description: string; kind: 'host'; target: string }
export interface LayoutCatalogDocument { version: number; tools: LayoutCatalogEntry[] }
export interface LayoutInput { catalog: LayoutCatalogDocument; usage: CatalogUsageInput; pinned?: readonly string[]; capacity?: number; totalSlots?: number }
export interface LayoutCallOptions { signal?: AbortSignal; timeoutMs?: number; maxTokens?: number; reasoningEffort?: CatalogReasoningEffort }
export interface LayoutValidation { ok: boolean; errors: string[] }

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const overlaps = (left: string, right: string): boolean => left.startsWith(right) || right.startsWith(left)
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

export function buildLayoutUserMessage(catalog: LayoutCatalogDocument, usage: CatalogUsageInput, pinned: readonly string[] = [], capacity = MAX_ENTRIES, totalSlots = MAX_ENTRIES): string {
  const targets = new Set(catalog.tools.map(tool => tool.target))
  const keptPins = [...new Set(pinned.filter(target => targets.has(target)))]
  const limit = Number.isInteger(capacity) && capacity >= 0 ? capacity : MAX_ENTRIES
  return 'Generate the layout decision from these two JSON documents.\n\nCatalog:\n' + JSON.stringify(catalog, null, 2) + '\n\nUsage:\n' + JSON.stringify(usage, null, 2)
    + '\n\nLayout requirements:\n- Pinned targets (keep each in flat; no group prefix may match them): ' + (keptPins.length ? keptPins.join(', ') : 'none')
    + '\n- Capacity: flat.length + groups.length must be <= ' + limit + ' (existing preserved entries reserve ' + (totalSlots - limit) + ' of the ' + totalSlots + ' slots)'
}

export function buildLayoutRepairMessage(catalog: LayoutCatalogDocument, usage: CatalogUsageInput, previousResponse: string, errors: readonly string[], pinned: readonly string[] = [], capacity = MAX_ENTRIES, totalSlots = MAX_ENTRIES): string {
  return buildLayoutUserMessage(catalog, usage, pinned, capacity, totalSlots)
    + '\n\nYour previous answer was rejected:\n' + previousResponse.trim()
    + '\n\nValidation errors:\n' + errors.map(error => '- ' + error).join('\n')
    + '\n\nReturn a complete corrected JSON object only.'
}

/** Deterministic validation of one layout decision against the complete catalog and pinned list. */
export function validateLayoutDecision(value: unknown, targets: readonly string[], pinned: readonly string[] = [], capacity = MAX_ENTRIES): LayoutValidation {
  const errors: string[] = []
  const targetSet = new Set(targets)
  const limit = Number.isInteger(capacity) && capacity >= 0 ? capacity : MAX_ENTRIES
  if (!isObject(value)) return { ok: false, errors: ['decision must be a JSON object'] }
  for (const key of Object.keys(value)) if (key !== 'groups' && key !== 'flat') errors.push('unexpected top-level key: ' + key)
  for (const key of ['groups', 'flat']) if (!(key in value)) errors.push('missing top-level key: ' + key)
  const groups = Array.isArray(value.groups) ? value.groups : null
  const flat = Array.isArray(value.flat) ? value.flat : null
  if (groups === null) errors.push('groups must be an array')
  if (flat === null) errors.push('flat must be an array')
  if (groups && groups.length > 64) errors.push('groups has ' + groups.length + ' entries; maximum is 64')
  const prefixOwner: { prefix: string; where: string }[] = []
  if (groups) {
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]
      const where = 'groups[' + gi + ']'
      if (!isObject(group)) { errors.push(where + ' must be an object'); continue }
      for (const key of Object.keys(group)) if (!['name', 'description', 'prefixes'].includes(key)) errors.push(where + ' unexpected key: ' + key)
      for (const key of ['name', 'description', 'prefixes']) if (!(key in group)) errors.push(where + ' missing key: ' + key)
      if (!isCatalogText(group.name, 80)) errors.push(where + '.name must be a single printable line of at most 80 characters with no padding')
      if (!isCatalogText(group.description, 96)) errors.push(where + '.description must be a single printable line of at most 96 characters with no padding')
      if (!Array.isArray(group.prefixes) || group.prefixes.length === 0) errors.push(where + '.prefixes must be a non-empty array')
      else {
        for (let pi = 0; pi < group.prefixes.length; pi++) {
          const prefix = group.prefixes[pi]
          const pw = where + '.prefixes[' + pi + ']'
          if (typeof prefix !== 'string' || !isHostToolPrefix(prefix)) { errors.push(pw + ' is not a valid host-tool prefix: ' + JSON.stringify(prefix)); continue }
          for (const other of prefixOwner) if (overlaps(prefix, other.prefix)) errors.push(pw + ' overlaps ' + other.where + ' (' + other.prefix + '): ' + prefix)
          prefixOwner.push({ prefix, where: pw })
        }
      }
    }
  }
  const flatSet = new Set<string>()
  if (flat) {
    for (let fi = 0; fi < flat.length; fi++) {
      const target = flat[fi]
      if (typeof target !== 'string') { errors.push('flat[' + fi + '] must be a string'); continue }
      if (!targetSet.has(target)) errors.push('flat contains unknown target: ' + target)
      if (flatSet.has(target)) errors.push('duplicate flat target: ' + target)
      flatSet.add(target)
    }
  }
  if (groups) {
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]
      if (!isObject(group) || !Array.isArray(group.prefixes)) continue
      const prefixes = group.prefixes.filter((p): p is string => typeof p === 'string' && isHostToolPrefix(p))
      if (!targets.some(t => prefixes.some(p => t.startsWith(p)))) errors.push('groups[' + gi + '] matches no catalog target')
    }
  }
  for (const owner of prefixOwner) for (const target of flatSet) if (target.startsWith(owner.prefix)) errors.push('prefix ' + owner.prefix + ' matches flat target ' + target)
  let missing = 0, doubled = 0, multiple = 0
  for (const target of targets) {
    const inFlat = flatSet.has(target)
    const groupsMatching: number[] = []
    if (groups) for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi]
      const prefixes = isObject(group) && Array.isArray(group.prefixes) ? group.prefixes.filter((p): p is string => typeof p === 'string' && isHostToolPrefix(p)) : []
      if (prefixes.some(p => target.startsWith(p))) groupsMatching.push(gi)
    }
    const inGroup = groupsMatching.length > 0
    if (!inFlat && !inGroup) { if (missing < 20) errors.push('uncovered target: ' + target); missing++ }
    if (inFlat && inGroup) { if (doubled < 20) errors.push('target both flat and matched by prefix: ' + target); doubled++ }
    if (groupsMatching.length > 1) { if (multiple < 20) errors.push('target matched by multiple groups (' + groupsMatching.join(',') + '): ' + target); multiple++ }
  }
  if (missing > 20) errors.push('... and ' + (missing - 20) + ' more uncovered targets')
  if (doubled > 20) errors.push('... and ' + (doubled - 20) + ' more both-flat-and-prefix targets')
  if (multiple > 20) errors.push('... and ' + (multiple - 20) + ' more multiple-group targets')
  for (const target of pinned) {
    if (!targetSet.has(target)) continue
    if (!flatSet.has(target)) errors.push('pinned target must be in flat: ' + target)
    for (const owner of prefixOwner) if (target.startsWith(owner.prefix)) errors.push('pinned target ' + target + ' is matched by prefix ' + owner.prefix)
  }
  if (flat && groups && flat.length + groups.length > limit) errors.push('flat.length + groups.length = ' + (flat.length + groups.length) + ' exceeds capacity ' + limit)
  return { ok: errors.length === 0, errors }
}

async function callLayoutText(llm: CatalogLlm, route: ModelRoute, system: string, userText: string, options: LayoutCallOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxTokens = options.maxTokens ?? LAYOUT_MAX_TOKENS
  const reasoningEffort = options.reasoningEffort ?? CATALOG_REASONING_EFFORTS.layout
  const stop = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  const chunks = llm.stream({ ...route, sessionId: randomUUID(), signal: stop, maxTokens, reasoningEffort, system,
    messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
  })
  let text = '', finish: string | undefined, done = false, failure: string | undefined
  const pump = (async () => {
    for await (const chunk of chunks) {
      stop.throwIfAborted()
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk.type === 'finish') { finish = chunk.reason?.kind; done = finish === 'stop'; failure = streamFailureText(chunk.reason) }
    }
  })()
  const limit = deadline(timeoutMs)
  let onAbort: (() => void) | undefined
  const cancelled = options.signal === undefined ? undefined : new Promise<never>((_resolve, reject) => {
    const cancel = (): void => reject(new Error('the catalog layout model call was cancelled'))
    if (options.signal!.aborted) { cancel(); return }
    onAbort = cancel
    options.signal!.addEventListener('abort', cancel, { once: true })
  })
  try { await Promise.race(cancelled === undefined ? [pump, limit.promise] : [pump, limit.promise, cancelled]) }
  finally { limit.cancel(); if (onAbort !== undefined) options.signal?.removeEventListener('abort', onAbort) }
  if (!done) throw new Error('The catalog layout answer was incomplete (finish: ' + (finish ?? 'none') + (failure ? ', failure: ' + failure : '') + ')')
  if (!text.trim()) throw new Error('The catalog layout answer was empty')
  return text.trim()
}

/**
 * Ask the model for a whole-catalog layout decision. Invalid JSON/semantic answers get
 * at most one repair request carrying the original inputs, previous answer and exact errors.
 */
export async function proposeCatalogLayout(llm: CatalogLlm, route: ModelRoute, input: LayoutInput, options: LayoutCallOptions = {}): Promise<LayoutDecision> {
  const targets = input.catalog.tools.map(tool => tool.target)
  const pinned = input.pinned ?? []
  const capacity = input.capacity ?? MAX_ENTRIES
  const first = buildLayoutUserMessage(input.catalog, input.usage, pinned, capacity, input.totalSlots)
  const raw1 = await callLayoutText(llm, route, LAYOUT_SYSTEM_PROMPT, first, options)
  const firstErrors = parseAndValidate(raw1, targets, pinned, capacity)
  if (firstErrors.decision) return firstErrors.decision
  const repair = buildLayoutRepairMessage(input.catalog, input.usage, raw1, firstErrors.errors, pinned, capacity, input.totalSlots)
  const raw2 = await callLayoutText(llm, route, LAYOUT_SYSTEM_PROMPT, repair, options)
  const second = parseAndValidate(raw2, targets, pinned, capacity)
  if (second.decision) return second.decision
  throw new Error('Invalid catalog layout proposal: ' + second.errors.slice(0, 20).join('; '))
}

function parseAndValidate(raw: string, targets: readonly string[], pinned: readonly string[], capacity: number): { decision?: LayoutDecision; errors: string[] } {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch (error) { return { errors: ['response is not one valid JSON object: ' + errorText(error)] } }
  const validation = validateLayoutDecision(parsed, targets, pinned, capacity)
  if (!validation.ok) return { errors: validation.errors }
  return { decision: parsed as LayoutDecision, errors: [] }
}
