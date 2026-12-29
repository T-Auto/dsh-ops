/**
 * The catalog wizard: list routes, ask one model, review and save validated changes.
 *
 * This is the only place in the package that spends an operator's model quota, so it
 * is built to fail closed: no route or no catalog path means no call, and a call that
 * errors, times out or answers unusably writes nothing.
 *
 * The host services are reached through `ctx.get` and narrowed locally, the same way
 * the surface lock reaches `tools.restrict`: the plugin must not value-import another
 * package at load time.
 *
 * @module dsh-ops/settings/wizard-actions
 */
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { service } from '../host/service.js'
import { LOCK_ALWAYS_VISIBLE, LOCK_CORE_OFFICIAL_TOOLS } from '../ptc/surface-lock.js'
import { candidate, nextBatch, type Candidate } from './maintenance-batch.js'
import { propose } from './maintenance-model.js'
import { verifyBindings } from './maintenance-verify.js'
import { parseMaintenance, type MaintenanceRequest, type MaintenanceReport } from './maintenance-contract.js'
import type { Context } from '../host/types.js'
import { isMissingToolReader, toolCatalog } from '../host/tool-registry.js'
import { CATALOG_EXECUTORS, catalogEventPath, DEFAULT_CATALOG_FILE, loadToolIndex, MAX_ENTRIES, MAX_FILE_BYTES, parseToolIndex } from '../ptc/tool-index.js'
import { dshHome } from '../paths.js'
import { resolveModeConfig } from '../presets/config.js'
import { effectiveMode, resolveMergedConfig } from './merged.js'
import { enumerableHostTools } from './wizard-tools.js'
import { WIZARD_SYSTEM, wizardUserMessage } from './wizard-prompt.js'
import { parseWizardAnswer } from './wizard-parse.js'
import { catalogDocument, readCatalog, readExisting, resolveCatalogTarget, writeCatalogAtomic, type CatalogTarget } from './wizard-file.js'
import { planCatalog, type CatalogPlan } from './wizard-merge.js'
import { wizardKey } from './wizard-contract.js'
import { parseWizardPinRequest, type WizardCatalog, type WizardChoice, type WizardDecision, type WizardPinRequest, type WizardPinsView, type WizardResult, type WizardModel, type WizardTarget } from './wizard-contract.js'

/** The model service this module needs; narrowed because the plugin cannot use the host types. */
export interface WizardLlm {
  listProviders(): readonly { id: string; name?: string }[]
  listModels(provider: string): Promise<readonly { id: string; name?: string }[]>
  stream(options: Record<string, unknown>): AsyncIterable<{ type: string; text?: string; block?: { type: string; name?: string; arguments?: string }; reason?: { kind?: string } }>
}

/** The tool registry slice the enumeration needs. */
type WizardDefinitions = readonly { name: string; description?: string }[]
export interface WizardToolRegistry {
  definitions?(): WizardDefinitions
  getAll?(): WizardDefinitions
  registered?: unknown
  registrations?: { getAll?(): WizardDefinitions }
}

/** The settings service, narrowed to the one write the wizard performs. */
export interface WizardSettings { update(namespace: string, value: unknown): Promise<unknown> }

/** How one wizard service is constructed. */
export interface WizardActionOptions {
  context: Context
  /** The composed row configuration the mounted fiber owns. */
  config?: () => unknown
  env?: NodeJS.ProcessEnv
  /** Wall-clock budget of one model call. */
  timeoutMs?: number
  /** Clock used for one-use catalog previews. */
  now?: () => number
  /** Injected in tests; each defaults to the host service of that name. */
  llm?: () => WizardLlm | undefined
  tools?: () => WizardToolRegistry | undefined
  settings?: () => WizardSettings | undefined
}

/** The file the operator's last route is remembered in, under the DSH home. */
const MEMORY = path.join('dsh-ops', 'wizard.json')
/** The catalog the wizard writes when the row names none; also what it then configures. */
export const WIZARD_CATALOG_FILE = DEFAULT_CATALOG_FILE
const MAX_PROVIDERS = 20
const MAX_MODELS = 200
const DEFAULT_TIMEOUT_MS = 120_000
/** Conditional host capabilities: a missing service is not proof of uninstallation. */
const CONDITIONAL_HOST_TOOLS = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'] as const

const text = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** A single, short-lived preview. Only its ID and the diff leave this service. */
interface PendingCatalog {
  target: CatalogTarget
  configured?: string
  choice?: WizardChoice
  previous?: string
  plan: CatalogPlan
  expires: number
}

function catalogDigest(file: string): string { return createHash('sha256').update(file).digest('hex') }

export class WizardActions {
  private pending?: PendingCatalog
  private readonly options: WizardActionOptions
  async withReset(restore: (revision: number) => Promise<boolean>, revision: number): Promise<boolean> {
    if (this.running) return false
    this.running = true
    try {
      const done = await restore(revision)
      if (done) { this.pending = undefined; this.lastCheck = undefined; this.failures.clear() }
      return done
    } finally { this.running = false }
  }

  private running = false
  private failures = new Set<string>()
  private lastCheck?: { path: string; digest: string; counts: WizardTarget['lastCheck'] }
  private now(): number { return this.options.now?.() ?? Date.now() }
  constructor(options: WizardActionOptions) { this.options = options }
  private home(): string { return dshHome(this.options.env ?? process.env) }
  private llm(): WizardLlm | undefined {
    return this.options.llm?.() ?? (this.options.context.get?.('llm') as unknown as WizardLlm | undefined)
  }
  private registry(): WizardToolRegistry | undefined {
    return this.options.tools?.() ?? (this.options.context.get?.('tools') as unknown as WizardToolRegistry | undefined)
  }
  private settings(): WizardSettings | undefined {
    return this.options.settings?.() ?? (this.options.context.get?.('settings') as unknown as WizardSettings | undefined)
  }
  /**
   * The catalog document the `ops-ptc` row is configured to read.
   *
   * A row whose configuration cannot be parsed is reported, not treated as unset: the
   * reader will refuse that row on mount, so silently writing the default document
   * would leave the operator with a file nothing loads and no reason why.
   * @returns the configured value, the parse error, or neither when the row names none.
   */
  targetState(): { configured?: string; error?: string } {
    try {
      const merged = resolveMergedConfig(this.options.config?.())
      const value = resolveModeConfig(effectiveMode(merged['ops-ptc'], merged.global, false), 'ops-ptc').toolIndexFile
      return value === undefined ? {} : { configured: value }
    } catch (error) { return { error: text(error) } }
  }
  /** Read-only inventory for an operator draft. No model or settings writes. */
  maintenanceTarget(): WizardTarget { return this.inventory([]) }
  /** Current always-visible host list and the catalog entries it can pin. No writes. */
  pins(): WizardPinsView { return this.pinsView() }
  /**
   * Save the organizer's always-visible host list.
   *
   * Only a cataloged host target, or a pin already in the settings, is accepted; the
   * page cannot invent a target. A changed catalog, pin-affecting configuration or
   * concurrent catalog operation invalidates the read revision so a stale tab cannot
   * overwrite a newer choice.
   * @param input - the read revision and the complete desired pin list.
   * @returns the refreshed view after the host accepted the write.
   */
  async setPins(input: WizardPinRequest): Promise<WizardPinsView> {
    const request = parseWizardPinRequest(input)
    if (this.legacyPtcRow()) throw new Error('This row still uses the legacy lean-ptc section. Migrate it to ops-ptc before changing pinned host tools.')
    if (this.pending && this.pending.expires <= this.now()) this.pending = undefined
    if (this.running || this.pending) throw new Error('another catalog operation is in progress')
    const current = this.pinsView()
    if (current.revision !== request.revision) throw new Error('Pinned tools or the catalog changed. Reopen the whitelist.')
    const allowed = new Set([...current.entries.map(entry => entry.target), ...current.pinned])
    if (request.pinned.some(name => !allowed.has(name))) throw new Error('Only cataloged or currently pinned host tools can be pinned')
    const pinned = [...request.pinned].sort()
    if (pinned.length && !current.configured) throw new Error('Set toolIndexFile before pinning host tools')
    const settings = this.settings()
    if (settings === undefined) throw new Error('The host settings service is unavailable, so the pinned list was not saved')
    this.running = true
    try {
      await settings.update('dsh-ops', { 'ops-ptc': { pinnedHostTools: pinned } })
      return this.pinsView(pinned)
    } finally { this.running = false }
  }
  /** Whether the stored row still declares the retired lean-ptc section. */
  private legacyPtcRow(): boolean {
    const raw = this.options.config?.()
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.hasOwn(raw, 'lean-ptc')) return true
    const editor = this.options.context.get?.('configEditor') as {
      entries?: () => readonly { options?: { id?: string; config?: unknown } }[]
    } | undefined
    const stored = editor?.entries?.()?.find?.(row => row.options?.id === 'dsh-ops')?.options?.config
    return stored !== null && typeof stored === 'object' && !Array.isArray(stored) && Object.hasOwn(stored, 'lean-ptc')
  }
  /** Build the pin view from the same validated row and catalog the session reads. */
  private pinsView(pinnedOverride?: string[]): WizardPinsView {
    const state = this.targetState()
    if (state.error !== undefined) throw new Error(state.error)
    const target = resolveCatalogTarget(state.configured ?? WIZARD_CATALOG_FILE, this.home())
    if ('reason' in target) throw new Error(target.reason)
    const merged = resolveMergedConfig(this.options.config?.())
    const row = merged['ops-ptc']
    const cfg = resolveModeConfig(effectiveMode(row, merged.global, false), 'ops-ptc')
    const raw = readExisting(target.absolute, this.home())
    const entries = raw === undefined ? [] : parseToolIndex(JSON.parse(raw), 'existing catalog', 'user')
    const reserved = new Set(loadToolIndex().entries.map(entry => entry.id))
    if (entries.some(entry => reserved.has(entry.id))) throw new Error('The user catalog shadows a bundled tool ID')
    const hosts: WizardPinsView['entries'] = []
    const known = new Set<string>()
    for (const entry of entries) {
      if (entry.kind !== 'host' || known.has(entry.executor)) continue
      known.add(entry.executor)
      hosts.push({ id: entry.id, name: entry.name, target: entry.executor })
    }
    const pinned = [...new Set(pinnedOverride ?? cfg.pinnedHostTools ?? [])].sort()
    const active = row.enabled && cfg.toolIndexFile !== undefined && cfg.dynamicTools === true && cfg.residentTools !== false
    const revision = createHash('sha256').update(JSON.stringify([
      target.relative, state.configured, raw, pinned, row.enabled, cfg.dynamicTools, cfg.residentTools,
    ])).digest('hex')
    return { file: target.relative, configured: state.configured !== undefined, entries: hosts, pinned,
      orphan: pinned.filter(name => !known.has(name)), active, revision }
  }
  private inventory(pending: Candidate[]): WizardTarget {
    const state = this.targetState()
    if (state.error !== undefined) throw new Error(state.error)
    const target = resolveCatalogTarget(state.configured ?? WIZARD_CATALOG_FILE, this.home())
    if ('reason' in target) throw new Error(target.reason)
    const result: WizardTarget = { file: target.relative, configured: state.configured !== undefined,
      reservedIds: loadToolIndex().entries.map(entry => entry.id) }
    // A failed check must never look like an empty catalog. Manual maintenance
    // remains available on older hosts and for invalid documents.
    try {
      const merged = resolveMergedConfig(this.options.config?.())
      const row = merged['ops-ptc']
      if (!row.enabled || !resolveModeConfig(effectiveMode(row, merged.global, false), 'ops-ptc').dynamicTools) return result
      const registry = this.registry()
      if (!registry) return result
      const raw = readExisting(target.absolute, this.home())
      const entries = raw === undefined ? [] : parseToolIndex(JSON.parse(raw), 'existing catalog', 'user')
      if (entries.some(entry => result.reservedIds.includes(entry.id))) return result
      const known = new Set(entries.filter(entry => entry.kind === 'host').map(entry => entry.executor))
      const excluded = new Set([...LOCK_ALWAYS_VISIBLE, ...LOCK_CORE_OFFICIAL_TOOLS])
      const registeredTools = toolCatalog(registry)
      const live = registeredTools.filter(tool => !excluded.has(tool.name))
      const conditional = []
      if (service(this.options.context, 'agentTeams') && service(this.options.context, 'subagents')) {
        for (const action of ['create', 'list', 'get', 'update']) conditional.push({
          name: 'team_task_' + action, description: action + ' tasks on the shared Team board (Team mode required)',
        })
      }
      // MCP registers its resource tools with the first provider. The service alone is insufficient.
      const definitions = new Map([...conditional, ...live].map(tool => [tool.name, tool]))
      const available = enumerableHostTools([...definitions.values()]).map(tool => candidate(tool, definitions.get(tool.name)!))
      // Staleness is a fact about the registry, not about what the organizer may
      // offer: locked and conditional tools never enter `available`, and pruning
      // one would delete a binding the host still lists.
      const registered = new Set([...registeredTools.map(tool => tool.name), ...CONDITIONAL_HOST_TOOLS])
      const stamps = raw && JSON.parse(raw).opsToolRevisions
      for (const tool of available) {
        const stamp = stamps?.[tool.name]
        if (!known.has(tool.name) || (typeof stamp === 'string' && stamp !== tool.fingerprint)) pending.push(tool)
      }
      const slots = MAX_ENTRIES - entries.length
      const groups = nextBatch(pending, known, slots)
      result.sources = groups.map(group => ({ source: group[0]!.source, inferred: group[0]!.inferred, count: group.length }))
      result.collected = [...known]
      result.notListed = result.collected.filter(name => !registered.has(name))
      if (raw && this.lastCheck?.path === target.absolute && this.lastCheck.digest === catalogDigest(raw)) {
        result.lastCheck = this.lastCheck.counts
      }
      result.batchSize = groups.flat().length
      result.updates = pending.filter(t => known.has(t.name)).length
      result.capacity = { used: entries.length, limit: MAX_ENTRIES, available: slots,
        overflow: Math.max(0, pending.length - result.updates - slots) }
      result.pending = pending.map(tool => tool.name + ': ' + tool.description)
      result.revision = createHash('sha256').update(JSON.stringify([target.relative, state.configured, raw, available, [...registered].sort()])).digest('hex')
    } catch { /* Incomplete registry or unreadable file: do not suggest a write. */ }
    return result
  }
  /** The configured catalog path, when the row names one and parses. */
  target(): string | undefined { return this.targetState().configured }
  /** The route the operator used last, when one is remembered. */
  remembered(): WizardChoice | undefined {
    try {
      const raw = readCatalog(path.join(this.home(), MEMORY))
      if (raw === undefined) return undefined
      const value = JSON.parse(raw) as { provider?: unknown; model?: unknown }
      return typeof value.provider === 'string' && typeof value.model === 'string'
        ? { provider: value.provider, model: value.model } : undefined
    } catch { return undefined }
  }
  /**
   * A promise that only ever rejects, used to bound one model call.
   *
   * `AbortSignal.timeout` is a request, not a guarantee: an AsyncIterable that never
   * returns and never observes the signal would keep the operator's click pending
   * forever. Racing the iteration with this is what makes the deadline real.
   * @param ms - the wall-clock budget.
   * @returns a promise that rejects once the budget expires.
   */
  private deadline(ms: number): { promise: Promise<undefined>; cancel: () => void } {
    let timer: NodeJS.Timeout | undefined
    const promise = new Promise<undefined>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('the model call timed out after ' + ms + 'ms; nothing was written')), ms)
    })
    // The timer stays referenced while it can still decide the race, and is cleared as
    // soon as the race settles: an unref'd timer would let a hanging stream end the
    // process instead of failing the call.
    return { promise, cancel: () => { if (timer !== undefined) clearTimeout(timer) } }
  }
  /**
   * The routes the host will actually serve right now.
   *
   * `run` cannot trust the dropdown: a remote caller can name any provider and model it
   * likes, and spending the operator's quota on a route the host does not offer — or one
   * a row deliberately hid — is exactly the kind of request this check refuses before
   * the first byte is streamed.
   * @returns the offered routes and, when nothing is offered, why.
   */
  private async offered(): Promise<{ models: WizardModel[]; failures: string[] }> {
    const llm = this.llm()
    const models: WizardModel[] = []
    const failures: string[] = []
    if (llm === undefined) return { models, failures }
    let providers: readonly { id: string; name?: string }[] = []
    try { providers = llm.listProviders() } catch (error) { failures.push(text(error)) }
    for (const provider of providers.slice(0, MAX_PROVIDERS)) {
      try {
        const listed = await llm.listModels(provider.id)
        for (const model of listed.slice(0, MAX_MODELS)) {
          models.push({ key: wizardKey(provider.id, model.id), provider: provider.id, model: model.id,
            label: provider.id + ' · ' + (model.name ?? model.id) })
        }
      } catch (error) { failures.push(provider.id + ': ' + text(error)) }
    }
    return { models, failures }
  }
  /**
   * List every route the host offers, plus this row's catalog path.
   * @returns the dropdown contents; an empty list carries the reason.
   */
  async models(): Promise<WizardCatalog> {
    const state = this.targetState()
    const target = state.configured
    const problem = state.error
    const llm = this.llm()
    if (llm === undefined) {
      return { status: 'unavailable', models: [], note: 'the host model service is unavailable',
        ...(target === undefined ? {} : { target }), ...(problem === undefined ? {} : { problem }) }
    }
    const { models, failures } = await this.offered()
    const last = this.remembered()
    const note = models.length === 0
      ? (failures.length === 0 ? 'no configured provider offers a model' : failures.join('; '))
      : last === undefined ? undefined : 'last used ' + last.provider + ' · ' + last.model
    return { status: models.length === 0 ? 'unavailable' : 'completed', models,
      ...(note === undefined ? {} : { note }), ...(target === undefined ? {} : { target }),
      ...(last === undefined ? {} : { selected: wizardKey(last.provider, last.model) }),
      // The error travels with the list: without it the page cannot tell "unset" (one
      // click fixes it) from "invalid" (the row refuses to mount until it is fixed).
      ...(problem === undefined ? {} : { problem }) }
  }
  /**
   * Generate a proposal and request a decision before changing an existing catalog.
   * @param choice - the route the operator picked.
   * @returns what was written, or why nothing was.
   */
  async run(choice: WizardChoice): Promise<WizardResult> {
    // One run at a time: two cards, two tabs or a double click would otherwise race on
    // the same document, and the loser would silently overwrite the winner's catalog.
    if (this.running) return { status: 'failed', message: 'a catalog run is already in progress' }
    this.pending = undefined
    this.running = true
    try { return await this.executeRun(choice) } finally { this.running = false }
  }
  /**
   * The body of one run, serialized by {@link run}.
   * @param choice - the route the operator picked.
   * @returns what was written, or why nothing was.
   */
  private async executeRun(choice: WizardChoice): Promise<WizardResult> {
    const home = this.home()
    const state = this.targetState()
    if (state.error !== undefined) {
      return { status: 'failed', message: 'the row configuration must be fixed before a catalog can be written: ' + state.error }
    }
    // An unconfigured row uses the default path. Bind it only after a verified save.
    const resolved = resolveCatalogTarget(state.configured ?? WIZARD_CATALOG_FILE, home)
    if ('reason' in resolved) return { status: 'failed', message: resolved.reason }
    let previous: string | undefined
    try {
      if (path.relative(resolved.absolute, path.join(home, MEMORY)) === '') throw new Error('the catalog cannot be the wizard memory file')
      previous = readExisting(resolved.absolute, home)
      if (previous !== undefined) parseToolIndex(JSON.parse(previous), 'existing catalog', 'user')
    } catch (error) { return { status: 'failed', message: 'cannot use the existing catalog: ' + text(error) } }
    const llm = this.llm()
    if (llm === undefined) return { status: 'unavailable', message: 'the host model service is unavailable' }
    // The dropdown is a convenience, not the permission: check the route against the
    // host's live list before spending anything on it.
    const { models: offered } = await this.offered()
    if (!offered.some(model => model.provider === choice.provider && model.model === choice.model)) {
      return { status: 'failed', message: 'the host does not offer ' + choice.provider + ' · ' + choice.model + ' right now; reopen the list and pick again' }
    }
    const registry = this.registry()
    if (registry === undefined) return { status: 'unavailable', message: 'the host tool registry is unavailable' }
    // A host without a catalog reader is unavailable; a reader that throws is a
    // failed enumeration the operator must see as a failure, not as a missing service.
    let definitions: WizardDefinitions
    try { definitions = toolCatalog(registry) }
    catch (error) {
      if (isMissingToolReader(error)) return { status: 'unavailable', message: 'the host tool registry cannot list tools' }
      return { status: 'failed', message: 'the host tool registry could not list its tools' }
    }
    const tools = enumerableHostTools(definitions)
    if (tools.length === 0) return { status: 'failed', message: 'this profile publishes no tool a catalog could describe' }
    // Do not spend quota on a legacy prompt that would silently omit host tools.
    if (tools.length > 20) return { status: 'unavailable', answerProblem: 'batch',
      message: 'Use Organize tools for more than 20 tools. No model request was sent.' }
    let answer = '', capped = false
    try {
      const budget = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const signal = AbortSignal.timeout(budget)
      // The signal only asks the adapter to stop; an adapter that ignores it, or a
      // transport that never ends the stream, would otherwise hold the card forever.
      // The deadline races the iteration itself, so the call is bounded regardless.
      const chunks = llm.stream({
        provider: choice.provider, model: choice.model,
        system: WIZARD_SYSTEM,
        messages: [{ role: 'user', content: [{ type: 'text', text: wizardUserMessage(tools) }] }],
        // OpenCode Go requires a routing id on every call; DSH maps sessionId to
        // its x-opencode-session header. Providers that do not use it ignore it.
        maxTokens: 128_000, reasoningEffort: 'low', sessionId: randomUUID(), signal,
      })
      const pump = (async (): Promise<string | undefined> => {
        for await (const chunk of chunks) {
          if (chunk.type === 'text-delta' && typeof chunk.text === 'string') answer += chunk.text
          else if (chunk.type === 'finish') {
            // The host's own vocabulary: stop and max-tokens both leave usable text (a
            // truncated answer is caught by the parser, which says so), while tool-calls
            // means the model ignored the instruction and aborted/error carry a failure.
            const kind = chunk.reason?.kind
            capped = kind === 'max-tokens'
            if (kind === 'tool-calls') return 'the model asked for tools instead of writing catalog entries'
            if (kind === 'aborted' || kind === 'error') return 'the model call ended as ' + kind
          }
        }
        return undefined
      })()
      const deadline = this.deadline(budget)
      let ended: string | undefined
      try { ended = await Promise.race([pump, deadline.promise]) } finally { deadline.cancel() }
      if (ended !== undefined) return { status: 'failed', message: ended }
    } catch (error) { return { status: 'failed', message: 'the model call failed: ' + text(error) } }
    const parsed = parseWizardAnswer(answer, CATALOG_EXECUTORS)
    if (!parsed.ok) {
      const answerProblem = capped ? 'budget' : !answer.trim() ? 'empty' : 'format'
      const message = capped ? 'Output token limit reached before a usable catalog arrived.'
        : !answer.trim() ? 'The model returned no visible answer.' : 'The answer was unusable: ' + parsed.reason
      return { status: 'failed', answerProblem, message }
    }
    const discarded = [...parsed.discarded]
    let plan: CatalogPlan | undefined
    try { plan = planCatalog(previous, parsed.tools, new Set(tools.map(item => item.name)), discarded) }
    catch (error) { return { status: 'failed', message: 'cannot merge this catalog: ' + text(error), discarded } }
    if (!plan) return { status: 'failed', message: 'every proposed entry was refused, so nothing was written', discarded }
    const pending = { target: resolved, configured: state.configured, previous, choice, plan, expires: this.now() + 600_000 }
    const { preview } = plan
    if (previous !== undefined && (preview.added.length || preview.omitted.length || preview.changed.length)) {
      this.pending = pending
      return { status: 'preview', file: resolved.relative, message: 'review the proposed catalog changes', preview, discarded }
    }
    return this.save(pending, 'merge')
  }

  /** Apply exactly the reviewed answer. A stale tab cannot overwrite a later run. */
  async apply(decision: WizardDecision): Promise<WizardResult> {
    const pending = this.pending
    if (this.running || !pending || pending.plan.preview.id !== decision.id || pending.expires <= this.now()) {
      return { status: 'failed', message: 'this preview is no longer current. Generate a new preview.' }
    }
    this.pending = undefined
    if (decision.mode === 'cancel') return { status: 'cancelled', message: 'no changes were made' }
    this.running = true
    try { return await this.save(pending, decision.mode) } finally { this.running = false }
  }

  /** A single visible, explicitly submitted request. No agent or executable tools. */
  async maintain(input: MaintenanceRequest, signal: AbortSignal): Promise<MaintenanceReport> {
    const request = parseMaintenance(input)
    if (this.pending && this.pending.expires <= this.now()) this.pending = undefined
    if (this.running || this.pending) throw new Error('another catalog operation is in progress')
    const pending: Candidate[] = []
    const current = this.inventory(pending)
    if (!current.pending || current.revision !== request.revision) throw new Error('Catalog changed. Reopen maintenance.')
    // Pruning carries no retry list, so read the batch-only field through one narrowed value.
    const retried = request.prune === true ? undefined : request.retry
    if (retried?.some(name => !this.failures.has(name))) throw new Error('Only failed targets can be retried')
    const target = resolveCatalogTarget(current.file, this.home())
    if ('reason' in target) throw new Error(target.reason)
    if (target.absolute === path.join(this.home(), MEMORY)) throw new Error('Invalid catalog location')
    const previous = readExisting(target.absolute, this.home())
    const entries = previous === undefined ? [] : parseToolIndex(JSON.parse(previous), 'existing catalog', 'user')
    const used = new Set([...current.reservedIds, ...entries.map(entry => entry.id)])
    const existing = new Map(entries.filter(item => item.kind === 'host').map(item => [item.executor, item]))
    const eligible = pending.filter(tool => !retried || retried.includes(tool.name))
    const slots = MAX_ENTRIES - entries.length
    const batch = nextBatch(eligible, existing, slots).flat()
    const report: MaintenanceReport = { success: [], failed: [], unverified: [], remaining: pending.length, saved: false }
    if (request.prune) {
      const stale = new Set(current.notListed ?? [])
      if (!stale.size) throw new Error('No unlisted tools to remove')
      const raw = JSON.parse(previous ?? 'null') as Record<string, unknown>
      const kept = entries.filter(item => !(item.kind === 'host' && stale.has(item.executor)))
        .map(item => item.kind === 'host'
          ? { id: item.id, name: item.name, description: item.description, kind: 'host' as const, target: item.executor }
          : { id: item.id, name: item.name, description: item.description, kind: 'executor' as const, executor: item.executor })
      const metadata: Record<string, unknown> = { ...raw }
      const revisions = raw.opsToolRevisions
      if (revisions !== null && typeof revisions === 'object' && !Array.isArray(revisions)) {
        const remaining = Object.fromEntries(Object.entries(revisions as Record<string, unknown>)
          .filter(([name]) => !stale.has(name)))
        if (Object.keys(remaining).length) metadata.opsToolRevisions = remaining
        else delete metadata.opsToolRevisions
      }
      const document = catalogDocument(kept, metadata)
      if (Buffer.byteLength(document) > MAX_FILE_BYTES) throw new Error('Catalog too large')
      parseToolIndex(JSON.parse(document), 'maintenance prune', 'user')
      const plan: CatalogPlan = {
        preview: { id: randomUUID(), added: [], changed: [], omitted: [] },
        merged: document, replacement: document, discarded: [],
      }
      this.running = true
      try {
        const saved = await this.save({ target, configured: current.configured ? current.file : undefined, previous, plan, expires: 0 }, 'merge')
        if (saved.status !== 'written' && saved.status !== 'unchanged') throw new Error(saved.message)
        if (readExisting(target.absolute, this.home()) !== document) throw new Error('Catalog changed after saving')
        report.saved = true
        report.removed = [...stale]
        this.failures = new Set([...this.failures].filter(name => !stale.has(name)))
        this.lastCheck = undefined
        return report
      } catch (error) {
        report.problem = text(error)
        return report
      } finally {
        this.running = false
      }
    }
    let checkedDocument = previous
    const hosts = new Set(batch.map(tool => tool.name))
    const retry = new Set(request.retry)
    const check = entries.filter(item => item.kind === 'host' && retry.has(item.executor) && !hosts.has(item.executor))
    if (!batch.length && !check.length) {
      if (!slots && eligible.length) throw new Error('Catalog is full. Free up space before adding tools.')
      throw new Error('No pending tools')
    }
    // Configuring an unset row can dispose this context. Verify first on both
    // save and retry, then ensure the catalog did not change during the probe.
    const verify = async (document: string | undefined) => {
      await verifyBindings(this.options.context, check, report)
      if (readExisting(target.absolute, this.home()) !== document) throw new Error('Catalog changed after saving')
    }
    this.running = true
    try {
      if (batch.length) {
        const llm = this.llm()
        const { provider, model } = request.route
        if (!llm || !(await this.offered()).models.some(m => m.provider === provider && m.model === model)) throw new Error('Model unavailable')
        signal.throwIfAborted()
        if (this.maintenanceTarget().revision !== request.revision) throw new Error('Inventory changed')
        const budget = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
        const limit = this.deadline(budget)
        const stop = AbortSignal.any([signal, AbortSignal.timeout(budget)])
        const reply = await Promise.race([propose(llm, request, batch, stop), limit.promise]).finally(limit.cancel)
        stop.throwIfAborted()
        if (!reply || this.maintenanceTarget().revision !== request.revision) throw new Error('Catalog or tools changed')
        const tools = batch.flatMap(({ name: dest }, index) => {
          const labels = reply.get(index)
          if (!labels) return []
          const prior = existing.get(dest)
          if (prior) return [{ id: prior.id, name: prior.name, description: labels.description, kind: 'host' as const, target: dest }]
          let id = dest.toLowerCase()
          if (used.has(id) || !/^[a-z]/u.test(id)) id = 'host.' + createHash('sha256').update(dest).digest('hex').slice(0, 24)
          used.add(id)
          return [{ id, ...labels, kind: 'host' as const, target: dest }]
        })
        const plan = planCatalog(previous, tools, hosts, [])
        if (!plan || !tools.length || Buffer.byteLength(plan.merged) > MAX_FILE_BYTES) throw new Error('No valid proposal fits the catalog')
        const doc = JSON.parse(plan.merged)
        const accepted = new Map(tools.map(item => [item.target, item]))
        const stamps = new Map(Object.entries(doc.opsToolRevisions ?? {}))
        for (const tool of batch) if (accepted.has(tool.name)) stamps.set(tool.name, tool.fingerprint)
        doc.opsToolRevisions = Object.fromEntries(stamps)
        for (const item of doc.tools) {
          const proposal = accepted.get(item.target)
          if (proposal && item.id === proposal.id) item.description = proposal.description
        }
        plan.merged = JSON.stringify(doc, null, 2) + '\n'
        if (Buffer.byteLength(plan.merged) > MAX_FILE_BYTES) throw new Error('Catalog too large')
        parseToolIndex(doc, 'maintenance proposal', 'user')
        const saved = await this.save({ target, configured: current.configured ? current.file : undefined, previous, plan, expires: 0 },
          'merge', async actual => {
            for (const name of hosts) {
              const item = actual.find(entry => entry.kind === 'host' && entry.executor === name)
              if (item && accepted.has(name)) { check.push(item); report.remaining-- }
              else report.failed.push(name)
            }
            await verify(plan.merged)
          })
        if (saved.status !== 'written' && saved.status !== 'unchanged') throw new Error(saved.message)
        report.saved = true
        if (readExisting(target.absolute, this.home()) !== plan.merged) throw new Error('Catalog changed after saving')
        checkedDocument = plan.merged
      } else {
        await verify(previous)
        if (!current.configured) {
          const problem = await this.configureRow()
          if (problem) throw new Error(problem)
          this.options.context.emit?.('dsh-ops/catalog-saved', catalogEventPath(target.absolute))
        }
      }
      if (checkedDocument !== undefined) this.lastCheck = { path: target.absolute, digest: catalogDigest(checkedDocument), counts: {
        success: report.success.length, failed: report.failed.length, unverified: report.unverified.length,
      } }
    } catch (error) {
      // A successful probe cannot certify a catalog the host failed to activate.
      report.problem = [report.problem, text(error)].filter(Boolean).join('; ')
      report.success = []
      report.unverified = []
      report.failed = [...hosts, ...retry].filter((name, i, list) => list.indexOf(name) === i)
    } finally { this.running = false }
    this.failures = new Set(report.failed)
    return report
  }

  private async save(pending: PendingCatalog, mode: 'merge' | 'replace',
    beforeConfigure?: (entries: ReturnType<typeof parseToolIndex>) => Promise<void>): Promise<WizardResult> {
    const { previous, configured, choice, target, plan } = pending
    const { absolute, relative: file } = target
    const state = this.targetState(), home = this.home()
    const current = resolveCatalogTarget(state.configured ?? WIZARD_CATALOG_FILE, home)
    if (state.error || state.configured !== configured || 'reason' in current || current.absolute !== absolute) {
      return { status: 'failed', message: 'the catalog path changed. Generate a new preview.' }
    }
    const document = mode === 'replace' ? plan.replacement : plan.merged
    const changed = previous !== document
    let backup: string | undefined
    let kept: number
    try {
      if (readExisting(absolute, home) !== previous) throw new Error('the catalog changed. Generate a new preview.')
      if (changed) {
        if ((mode === 'replace' || !choice) && previous !== undefined) {
          const suffix = '.bak-wizard-' + plan.preview.id
          writeCatalogAtomic(absolute + suffix, previous, home, { previous: undefined })
          if (readExisting(absolute + suffix, home) !== previous) throw new Error('the backup could not be verified')
          backup = file + suffix
        }
        writeCatalogAtomic(absolute, document, home, { previous })
      }
      const actual = readExisting(absolute, home)
      if (actual !== document) throw new Error('the saved catalog does not match the preview')
      const entries = parseToolIndex(JSON.parse(actual), 'wizard catalog', 'user')
      kept = entries.length
      if (beforeConfigure) await beforeConfigure(entries)
    } catch (error) {
      return { status: 'failed', message: 'catalog save or verification failed: ' + text(error), file, ...(backup ? { backup } : {}) }
    }
    // An identical retry must still repair a previous failed settings update or refresh.
    const last = choice === undefined ? undefined : this.remembered()
    const memoryError = choice === undefined || (last?.provider === choice.provider && last.model === choice.model)
      ? undefined : this.writeMemory(choice)
    const configError = await this.configureRow().catch((error: unknown) => text(error))
    const problems = [memoryError, configError].filter((value): value is string => value !== undefined)
    if (!configError) {
      try { this.options.context.emit?.('dsh-ops/catalog-saved', catalogEventPath(absolute)) }
      catch (error) { problems.push('the active directory could not be refreshed: ' + text(error)) }
    }
    const message = (changed ? 'wrote ' : 'kept ') + kept + ' entries in ' + file
    const details = { file, kept, discarded: plan.discarded, ...(backup ? { backup } : {}) }
    return problems.length ? { status: 'failed', message: message + ', but ' + problems.join('; '), ...details }
      : { status: changed ? 'written' : 'unchanged', message, ...details }
  }
  /**
   * Remember one route without calling it.
   * @param choice - the route to store.
   * @returns the refreshed list.
   */
  async remember(choice: WizardChoice): Promise<WizardCatalog> {
    const problems = [this.writeMemory(choice), await this.configureRow().catch((error: unknown) => text(error))]
      .filter((problem): problem is string => problem !== undefined)
    const catalog = await this.models()
    // The route was not stored, so this is not a completed call: the page must not show
    // "remembered" for a write the host refused.
    return problems.length === 0 ? catalog
      : { ...catalog, status: 'unavailable', problem: problems.join('; ') }
  }
  /**
   * Store the route the operator used last.
   * @param choice - the route to store.
   * @returns the failure text, or undefined when it was stored.
   */
  private writeMemory(choice: WizardChoice): string | undefined {
    try {
      writeCatalogAtomic(path.join(this.home(), MEMORY),
        JSON.stringify({ provider: choice.provider, model: choice.model }, null, 2) + '\n', this.home())
      return undefined
    } catch (error) { return 'the route could not be remembered: ' + text(error) }
  }
  /**
   * Point the row at the document the wizard wrote, but only when it names none.
   *
   * Writing the file without this leaves a catalog nothing reads, so the setting is
   * part of the action rather than a separate step the operator has to discover.
   * @returns the failure text, or undefined when the row already reads it or the host
   *   accepted the write.
   */
  private async configureRow(): Promise<string | undefined> {
    if (this.targetState().configured !== undefined) return undefined
    const settings = this.settings()
    if (settings === undefined) return 'the host settings service is unavailable, so the row still reads the bundled catalog'
    try {
      await settings.update('dsh-ops', { 'ops-ptc': { toolIndexFile: WIZARD_CATALOG_FILE } })
      return undefined
    } catch (error) { return 'the row still reads the bundled catalog: ' + text(error) }
  }
}
