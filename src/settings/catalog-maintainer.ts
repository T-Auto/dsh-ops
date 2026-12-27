/** Background catalog maintainer: event-driven reconcile, automatic extend/refresh/rebuild and status. */
import path from 'node:path'
import type { Context } from '../host/types.js'
import { isMissingToolReader, toolDefinitions } from '../host/tool-registry.js'
import { dshHome } from '../paths.js'
import { resolveModeConfig } from '../presets/config.js'
import { LOCK_ALWAYS_VISIBLE, LOCK_CORE_OFFICIAL_TOOLS } from '../ptc/surface-lock.js'
import { catalogEventPath, DEFAULT_CATALOG_FILE, MAX_ENTRIES, matchesHostPrefix, parseCatalog, type IndexedTool } from '../ptc/tool-index.js'
import { CatalogStore, type CatalogCommitResult, type CatalogHistoryView } from './catalog-store.js'
import { readAutoMaintenance, writeAutoMaintenance } from './catalog-policy.js'
import type { CatalogProgressView } from './catalog-contract.js'
import type {
  CatalogMaintainerOptions, CatalogSettings, CatalogToolRegistry, CatalogMaintenanceStatus, CatalogOperationResult,
  CatalogModelOption, CatalogModelsView, HostModelCatalog, HostModelCatalogFailure, HostModelCatalogGroup, HostModelCatalogModel,
  HostModelCatalogService, ResolvedCatalog, Snapshot,
} from './catalog-maintainer-types.js'
import { CATALOG_CHANGED, CatalogEnumerationError, catalogRevision, errorText, hasProposal, isPermanent, mergeProposals, modelKey, uncoveredTools } from './catalog-maintainer-utils.js'
export type { CatalogToolRegistry, CatalogSettings, CatalogMaintainerOptions, CatalogFailure, CatalogMaintenanceStatus, CatalogModelOption, CatalogModelsView, CatalogOperationResult } from './catalog-maintainer-types.js'
import { collectSessionUsage } from './session-usage.js'
import { buildUsageInput } from './session-usage.js'
import { deadline, MODEL_TIMEOUT_MS, proposeExtend, proposeFlatBatch, proposeRefresh, type CatalogLlm, type CatalogProposal, type CatalogProposalResult, type FlatLabel, type LiveTool } from './catalog-model.js'
import { proposeCatalogLayout, type LayoutCatalogDocument } from './catalog-layout.js'
import { planExtend, planRebuild, planRefresh, type CatalogPlan, type CatalogPlanContext } from './catalog-plan.js'
import { readLastRoute, writeLastRoute, RETRY_DELAYS_MS, type ModelRoute } from './catalog-route.js'
import { candidate, nextBatch, type Candidate } from './maintenance-batch.js'
import { effectiveMode, resolveMergedConfig } from './merged.js'
import { readExisting, resolveCatalogTarget, type CatalogTarget } from './wizard-file.js'
import { enumerableHostTools } from './wizard-tools.js'
import { verifyBindings, type BindingReport } from './maintenance-verify.js'



/** Owns the automatic maintenance loop; all document writes go through its single CatalogStore. */
export class CatalogMaintainer {
  private readonly options: CatalogMaintainerOptions
  private readonly store: CatalogStore
  private readonly verify: typeof verifyBindings
  private readonly lifetime = new AbortController()
  private readonly failures = new Map<string, string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  private busy?: string
  private progress?: CatalogProgressView
  private paused?: string
  private disposed = false
  private detach?: () => void
  private started = false
  private pendingReconcile = false
  private pendingRebuild = false
  private exclusiveBusy = false
  private autoAbort?: AbortController
  private autoWaiters: (() => void)[] = []

  constructor(options: CatalogMaintainerOptions) {
    this.options = options
    this.verify = options.bindingVerifier ?? verifyBindings
    const home = this.home()
    this.store = new CatalogStore({
      home,
      now: options.now,
      emit: absolute => {
        if (options.emit) options.emit(absolute)
        else options.context.emit?.('dsh-ops/catalog-saved', absolute)
      },
    })
  }

  private home(): string { return dshHome(this.options.env ?? process.env) }
  private now(): number { return this.options.now?.() ?? Date.now() }
  private autoEnabled(): boolean { return readAutoMaintenance(this.home()) }
  private autoStopped(): boolean { return this.autoAbort?.signal.aborted === true }
  private signal(): AbortSignal { const auto = this.autoAbort; return auto === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, auto.signal]) }
  private beginAuto(): AbortController | undefined { if (!this.autoEnabled()) return undefined; return this.autoAbort = new AbortController() }
  private endAuto(controller: AbortController | undefined): void { if (controller === undefined || this.autoAbort !== controller) return; this.autoAbort = undefined; for (const wake of this.autoWaiters.splice(0)) wake() }
  private async waitAutoStopped(): Promise<void> { if (this.autoAbort) await new Promise<void>(resolve => this.autoWaiters.push(resolve)) }
  private cancelAutoTimers(): void { for (const key of ['extend', 'refresh', 'rebuild-retry']) { const timer = this.timers.get(key); if (timer !== undefined) { clearTimeout(timer); this.timers.delete(key) } } this.retryAttempts.clear(); this.pendingRebuild = false; this.pendingReconcile = false }
  private llm(): CatalogLlm | undefined { return this.options.llm?.() ?? (this.options.context.get?.('llm') as unknown as CatalogLlm | undefined) }
  private registry(): CatalogToolRegistry | undefined { return this.options.tools?.() ?? (this.options.context.get?.('tools') as unknown as CatalogToolRegistry | undefined) }
  private settings(): CatalogSettings | undefined { return this.options.settings?.() ?? (this.options.context.get?.('settings') as unknown as CatalogSettings | undefined) }
  private timeoutMs(): number { return this.options.timeoutMs ?? MODEL_TIMEOUT_MS }

  private resolve(allowUnconfigured: boolean): ResolvedCatalog {
    try {
      const merged = resolveMergedConfig(this.options.config?.())
      const row = merged['ops-ptc']
      if (!row?.enabled) return { enabled: false, rowEnabled: false, dynamic: false, configured: false, ignored: [], pinned: [], reason: 'ops-ptc is disabled' }
      const config = resolveModeConfig(effectiveMode(row, merged.global, false), 'ops-ptc')
      const base = { rowEnabled: true, dynamic: config.dynamicTools, ignored: config.ignoredHostTools ?? [], pinned: config.pinnedHostTools ?? [] }
      if (!config.dynamicTools) return { ...base, enabled: false, configured: false, reason: 'dynamic tools are off' }
      if (!config.toolIndexFile && !allowUnconfigured) return { ...base, enabled: false, configured: false, reason: 'no toolIndexFile is configured' }
      const target = resolveCatalogTarget(config.toolIndexFile ?? DEFAULT_CATALOG_FILE, this.home())
      if ('reason' in target) return { ...base, enabled: false, configured: false, reason: target.reason }
      return { ...base, enabled: true, configured: config.toolIndexFile !== undefined, target }
    } catch (error) { return { enabled: false, rowEnabled: false, dynamic: false, configured: false, ignored: [], pinned: [], reason: errorText(error) } }
  }

  private enumeratedCandidates(): Candidate[] {
    const registry = this.registry()
    if (!registry) throw new CatalogEnumerationError('the host tool registry is unavailable', true)
    let live: readonly { name: string; description?: string; parameters?: unknown; plugin?: unknown; pluginName?: unknown }[]
    try { live = toolDefinitions(registry) } catch (error) {
      if (isMissingToolReader(error)) throw new CatalogEnumerationError('the host tool registry cannot list tools', true)
      throw new CatalogEnumerationError('the host tool registry could not list its tools: ' + errorText(error), false)
    }
    const definitions = new Map(live.map(tool => [tool.name, tool]))
    return enumerableHostTools([...definitions.values()]).map(tool => candidate(tool, definitions.get(tool.name)!))
  }

  private availableCandidates(): Candidate[] {
    const excluded = new Set<string>([...LOCK_ALWAYS_VISIBLE, ...LOCK_CORE_OFFICIAL_TOOLS])
    return this.enumeratedCandidates().filter(tool => !excluded.has(tool.name))
  }

  /** Whether the existing document has host-derived layout a rebuild would replace. */
  private hasHostLayout(base: string | undefined): boolean {
    if (base === undefined) return false
    try {
      const doc = parseCatalog(JSON.parse(base), 'existing catalog', 'user')
      return doc.groups.length > 0 || doc.entries.some(entry => entry.kind === 'host')
    } catch { return false }
  }

  private snapshot(cfg: ResolvedCatalog): Snapshot {
    if (!cfg.target) throw new Error('no catalog target')
    const raw = readExisting(cfg.target.absolute, this.home())
    const doc = raw === undefined ? { entries: [], groups: [] } : parseCatalog(JSON.parse(raw), 'existing catalog', 'user')
    const liveCandidates = this.availableCandidates()
    const live: LiveTool[] = liveCandidates.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint }))
    const liveMap = new Map(live.map(tool => [tool.name, tool]))
    const flatHost = new Map(doc.entries.filter(entry => entry.kind === 'host').map(entry => [entry.executor, entry]))
    const stampsRaw = raw === undefined ? undefined : (JSON.parse(raw) as { opsToolRevisions?: unknown }).opsToolRevisions
    const stamps = stampsRaw && typeof stampsRaw === 'object' && !Array.isArray(stampsRaw) ? stampsRaw as Record<string, unknown> : {}
    const isIgnored = (name: string): boolean => matchesHostPrefix(name, cfg.ignored)
    const pending = liveCandidates.filter(tool => !isIgnored(tool.name) && !flatHost.has(tool.name)
      && !doc.groups.some(group => matchesHostPrefix(tool.name, group.prefixes)))
    const stale: Snapshot['stale'] = []
    for (const tool of live) {
      const entry = flatHost.get(tool.name)
      if (!entry || isIgnored(tool.name)) continue
      const stamp = stamps[tool.name]
      if (stamp !== tool.fingerprint) stale.push({ target: tool.name, name: entry.name, description: entry.description })
    }
    const orphaned = [...flatHost.keys()].filter(name => !liveMap.has(name))
    return { ...(raw === undefined ? {} : { raw }), revision: catalogRevision(cfg, raw, live), entries: doc.entries, groups: doc.groups, live, pending, stale, orphaned }
  }

  /** Re-read the configuration, catalog file and live tools to detect a stale model reply. */
  private currentRevision(): string | undefined {
    try {
      const fresh = this.resolve(true)
      if (!fresh.enabled || !fresh.target) return undefined
      const raw = readExisting(fresh.target.absolute, this.home())
      const live: LiveTool[] = this.availableCandidates().map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint }))
      return catalogRevision(fresh, raw, live)
    } catch { return undefined }
  }

  private contextFor(cfg: ResolvedCatalog, snapshot: Snapshot): CatalogPlanContext {
    return { live: snapshot.live, ignoredPrefixes: cfg.ignored, pinned: cfg.pinned }
  }

  /** Bound one await by the single model-call budget and the maintainer lifetime. */
  private async bounded<T>(work: Promise<T>, label: string): Promise<T> {
    const budget = this.timeoutMs()
    const limit = deadline(budget, label + ' timed out after ' + budget + 'ms')
    let onAbort: (() => void) | undefined
    const stopped = new Promise<never>((_resolve, reject) => {
      const stop = (): void => reject(new Error('catalog maintenance stopped'))
      if (this.lifetime.signal.aborted) { stop(); return }
      onAbort = stop
      this.lifetime.signal.addEventListener('abort', stop, { once: true })
    })
    try { return await Promise.race([work, limit.promise, stopped]) }
    finally {
      limit.cancel()
      if (onAbort !== undefined) this.lifetime.signal.removeEventListener('abort', onAbort)
    }
  }

  /** Read the host's own model catalog once. Hosts without the shared catalog fall back to the live LLM registry once, under the same single budget. */
  private async hostCatalog(): Promise<HostModelCatalog> {
    const controller = this.options.context.get?.('modelController') as unknown as HostModelCatalogService | undefined
    if (controller !== undefined && typeof controller.catalog === 'function') {
      return await this.bounded(controller.catalog(), 'the host model catalog')
    }
    const llm = this.llm()
    if (!llm) throw new Error('the host model catalog is unavailable')
    const work = (async (): Promise<HostModelCatalog> => {
      const providers = llm.listProviders().slice(0, 20)
      const settled = await Promise.allSettled(providers.map(async provider => ({
        id: provider.id, ...(provider.name === undefined ? {} : { name: provider.name }),
        models: (await llm.listModels(provider.id)).slice(0, 200),
      })))
      const groups: HostModelCatalogGroup[] = []
      const failures: HostModelCatalogFailure[] = []
      for (const [index, result] of settled.entries()) {
        if (result.status === 'fulfilled') { groups.push(result.value); continue }
        const provider = providers[index]!
        failures.push({ id: provider.id, ...(provider.name === undefined ? {} : { name: provider.name }), message: errorText(result.reason) })
      }
      return { groups, failures }
    })()
    return await this.bounded(work, 'the host model catalog')
  }

  private modelsView(catalog: HostModelCatalog, cfg: ResolvedCatalog, selected?: ModelRoute): CatalogModelsView {
    const models: CatalogModelOption[] = []
    for (const group of catalog.groups) for (const model of group.models) {
      models.push({ key: modelKey({ provider: group.id, model: model.id }), provider: group.id, model: model.id, label: group.id + ' · ' + (model.name ?? model.id) })
    }
    const failures = (catalog.failures ?? []).map(failure => (failure.id ? failure.id + ': ' : '') + failure.message)
    const last = selected ?? readLastRoute(this.home())
    const target = cfg.target?.relative
    return {
      status: models.length ? 'completed' : 'unavailable', models,
      ...(models.length === 0 ? { note: failures.length ? failures.join('; ') : 'no configured provider offers a model' } : {}),
      ...(last ? { selected: modelKey(last) } : {}), ...(target ? { target } : {}),
      ...(cfg.reason && !cfg.enabled ? { problem: cfg.reason } : {}),
    }
  }

  /** Explain a route lookup that could not be answered because its provider (or every provider) failed. */
  private catalogFailure(catalog: HostModelCatalog, route?: ModelRoute): string | undefined {
    const failures = catalog.failures ?? []
    if (failures.length === 0) return undefined
    if (route !== undefined) {
      const failed = failures.find(failure => failure.id === route.provider)
      if (failed !== undefined) return (failed.id ? failed.id + ': ' : '') + failed.message
    }
    if (catalog.groups.length === 0) return failures.map(failure => (failure.id ? failure.id + ': ' : '') + failure.message).join('; ')
    return undefined
  }

  private async usableRoute(cfg: ResolvedCatalog): Promise<{ route: ModelRoute; llm: CatalogLlm } | undefined> {
    const route = readLastRoute(this.home())
    if (!route) { this.paused = 'no model route has been selected yet'; return undefined }
    const llm = this.llm()
    if (!llm) { this.paused = 'the host model service is unavailable'; return undefined }
    try {
      const catalog = await this.hostCatalog()
      const unavailable = this.catalogFailure(catalog, route)
      if (unavailable !== undefined) {
        this.paused = 'the host model catalog is unavailable: ' + unavailable
        if (!this.disposed) await this.noticeFailure(cfg, 'route', this.paused)
        return undefined
      }
      if (!catalog.groups.some(group => group.id === route.provider && group.models.some(model => model.id === route.model))) {
        this.paused = 'the remembered model route is not offered by the host model catalog'
        if (!this.disposed) await this.noticeFailure(cfg, 'route', this.paused)
        return undefined
      }
    } catch (error) {
      this.paused = 'the host model catalog is unavailable: ' + errorText(error)
      if (!this.disposed) await this.noticeFailure(cfg, 'route', this.paused)
      return undefined
    }
    this.paused = undefined
    return { route, llm }
  }

  private remember(route: ModelRoute): string | undefined {
    const problem = writeLastRoute(this.home(), route)
    if (problem) this.failures.set('route', problem)
    return problem
  }

  private schedule(key: string, delay: number | undefined, task: () => Promise<void>): void {
    if (this.disposed || delay === undefined) return
    const prior = this.timers.get(key)
    if (prior !== undefined) clearTimeout(prior)
    const timer = setTimeout(() => {
      this.timers.delete(key)
      void task().catch(error => { if (!this.disposed) this.failures.set(key, errorText(error)) })
    }, delay)
    timer.unref?.()
    this.timers.set(key, timer)
  }

  private scheduleRetry(key: string, task: () => Promise<void>, reason: string, timerKey = key): boolean {
    if (this.autoStopped()) return false
    this.failures.set(key, reason)
    if (this.autoAbort === undefined || !this.autoEnabled()) return false
    const attempt = this.retryAttempts.get(key) ?? 0
    const delays = (this.options.retryDelays ?? RETRY_DELAYS_MS).slice(0, 2)
    const delay = attempt < delays.length ? delays[attempt] : undefined
    if (delay === undefined) { this.retryAttempts.delete(key); return false }
    this.retryAttempts.set(key, attempt + 1)
    this.schedule(timerKey, delay, task)
    return true
  }

  private clearRetry(key: string, timerKey = key): void {
    this.retryAttempts.delete(key)
    this.failures.delete(key)
    const timer = this.timers.get(timerKey)
    if (timer !== undefined) { clearTimeout(timer); this.timers.delete(timerKey) }
  }

  /** Persist a structured failure record; the in-memory failure stays authoritative for status. */
  private async noticeFailure(cfg: ResolvedCatalog, key: string, reason: string): Promise<void> {
    if (this.autoStopped()) return
    const target = cfg.target
    if (!target) return
    try { await this.store.recordFailure(target.absolute, { key, reason }) } catch { /* a state write must not mask the failure */ }
  }

  private async recordFailure(cfg: ResolvedCatalog, key: string, reason: string): Promise<void> {
    if (this.autoStopped()) return
    this.failures.set(key, reason)
    await this.noticeFailure(cfg, key, reason)
  }

  /** Surface a warning the store attached to an otherwise successful write. */
  private async reportCommitWarning(cfg: ResolvedCatalog, key: string, result: CatalogCommitResult): Promise<boolean> {
    const detail = result.message, state = result.stateError
    if (detail === undefined && state === undefined) return false
    const warning = detail && state && !detail.includes(state) ? detail + ' (' + state + ')' : (detail ?? state ?? '')
    if (!warning) return false
    await this.recordFailure(cfg, key, warning)
    return true
  }

  /** Full rebuild checks every flat/group binding; an incremental commit checks only accepted entries and new groups. */
  private verificationTargets(cfg: ResolvedCatalog, document: string, plan?: CatalogPlan): string[] {
    const parsed = parseCatalog(JSON.parse(document), 'catalog verification', 'user')
    const targets = new Set(plan === undefined ? parsed.entries.filter(entry => entry.kind === 'host').map(entry => entry.executor) : plan.items.flatMap(item => item.outcome === 'accepted' && item.target !== undefined ? [item.target] : []))
    const groups = new Set(plan === undefined ? parsed.groups.map(group => group.id) : plan.items.flatMap(item => item.outcome === 'accepted' && item.kind === 'group' && item.groupId !== undefined ? [item.groupId] : []))
    if (groups.size > 0) for (const group of parsed.groups) if (groups.has(group.id)) for (const tool of this.availableCandidates()) if (!matchesHostPrefix(tool.name, cfg.ignored) && group.prefixes.some(prefix => tool.name.startsWith(prefix))) targets.add(tool.name)
    return [...targets]
  }

  /** Verify only the supplied full-rebuild, accepted-commit or explicit-retry binding targets. */
  private async verifyCatalogBindings(cfg: ResolvedCatalog, document: string, names: readonly string[]): Promise<void> {
    for (const key of [...this.failures.keys()]) if (key.startsWith('verify:')) this.failures.delete(key)
    const targets = [...new Set(names)]
    if (targets.length === 0) return
    try {
      const parsed = parseCatalog(JSON.parse(document), 'catalog verification', 'user')
      const flat = new Map(parsed.entries.filter(entry => entry.kind === 'host').map(entry => [entry.executor, entry]))
      const items: IndexedTool[] = targets.map(name => flat.get(name) ?? { id: 'verify:' + name, name, description: '', executor: name, kind: 'host', source: 'user' })
      if (items.length === 0) return
      const report: BindingReport = { success: [], failed: [], unverified: [], missing: [] }
      await this.verify(this.options.context, items, report)
      for (const name of new Set(report.failed)) await this.recordFailure(cfg, 'verify:' + name, 'binding verification failed for ' + name)
      if (report.problem !== undefined) await this.recordFailure(cfg, 'verify:catalog', 'binding verification could not run: ' + report.problem)
    } catch (error) {
      await this.recordFailure(cfg, 'verify:catalog', 'binding verification could not run: ' + errorText(error))
    }
  }

  private requestReconcile(): void {
    if (this.disposed) return
    if (this.busy || this.exclusiveBusy) { this.pendingReconcile = true; return }
    void this.reconcile()
  }

  private flushPending(): void {
    if (this.disposed || this.busy || this.exclusiveBusy) return
    if (this.pendingRebuild) { this.pendingRebuild = false; void this.periodicRebuild(); return }
    if (this.pendingReconcile) { this.pendingReconcile = false; void this.reconcile() }
  }

  /** Whether a catalog operation or an exclusive operator action is in flight. */
  get busyNow(): boolean { return this.busy !== undefined || this.exclusiveBusy }

  /** Run an operator action only while no catalog operation is in flight; maintenance is deferred until it settles. */
  async exclusive<T>(task: () => Promise<T>): Promise<{ ran: boolean; value?: T }> {
    if (this.disposed || this.busy !== undefined || this.exclusiveBusy) return { ran: false }
    this.exclusiveBusy = true
    try { return { ran: true, value: await task() } }
    finally { this.exclusiveBusy = false; this.flushPending() }
  }

  /** Event-driven reconcile: local checks always, model work only with auto maintenance enabled. */
  async reconcile(): Promise<void> {
    if (this.disposed) return
    if (this.busy || this.exclusiveBusy) { this.pendingReconcile = true; return }
    this.pendingReconcile = false
    const controller = this.beginAuto()
    try {
      const cfg = this.resolve(false)
      if (!cfg.enabled) return
      this.busy = 'reconcile'
      try {
        if (!controller) { this.localCheck(cfg); return }
        const target = cfg.target!
        let raw: string | undefined
        let parseable = false
        try { raw = readExisting(target.absolute, this.home()); if (raw !== undefined) { parseCatalog(JSON.parse(raw), 'existing catalog', 'user'); parseable = true } } catch { parseable = false }
        const version = parseable && raw !== undefined ? (JSON.parse(raw) as { version?: unknown }).version : undefined
        if (raw === undefined || !parseable || version !== 3) {
          await this.rebuildInternal(cfg, raw, parseable ? raw : undefined, 'initial')
          return
        }
        await this.extendPending(cfg)
        if (this.disposed || this.autoStopped()) return
        const fresh = this.resolve(false)
        if (fresh.enabled) await this.refreshStale(fresh)
      } catch (error) {
        if (!this.disposed) await this.recordFailure(cfg, 'reconcile', errorText(error))
      } finally { this.busy = undefined }
    } finally {
      this.endAuto(controller)
      this.flushPending()
    }
  }

  private localCheck(cfg = this.resolve(false)): void {
    if (!cfg.enabled || !cfg.target) return
    try { this.snapshot(cfg) } catch { /* status reports the failure */ }
  }

  /** Record failed target names without aborting the valid items that were already accepted. */
  private async recordTargetFailures(cfg: ResolvedCatalog, targets: readonly string[], reason: string): Promise<void> {
    if (this.autoStopped()) return
    for (const target of new Set(targets)) {
      this.failures.set(target, reason)
      await this.noticeFailure(cfg, target, reason)
    }
  }

  /** One extend call; a permanent structural error gets one whole-batch repair, and a parsed partial answer retries only its uncovered rows once. */
  private async proposeExtendWithRecovery(cfg: ResolvedCatalog, session: { route: ModelRoute; llm: CatalogLlm }, batch: readonly Candidate[], existingGroups: Snapshot['groups']): Promise<CatalogProposal | undefined> {
    const call = (tools: readonly Candidate[], groups: Snapshot['groups'], repair?: string): Promise<CatalogProposalResult> => proposeExtend(session.llm, session.route,
      tools.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint })), {
        pinned: cfg.pinned, existingGroups: groups, usage: collectSessionUsage(this.home()), signal: this.signal(), timeoutMs: this.timeoutMs(), ...(repair ? { repair } : {}),
      })
    let first: CatalogProposalResult
    try {
      first = await call(batch, existingGroups)
      this.remember(session.route)
    } catch (error) {
      if (this.disposed || this.autoStopped()) return undefined
      if (!isPermanent(error)) {
        if (!this.scheduleRetry('extend', () => this.reconcile(), errorText(error))) await this.noticeFailure(cfg, 'extend', errorText(error))
        return undefined
      }
      try {
        const repaired = await call(batch, existingGroups, errorText(error))
        this.remember(session.route)
        const leftovers = uncoveredTools(batch, repaired.proposal)
        if (leftovers.length > 0) await this.recordTargetFailures(cfg, leftovers.map(tool => tool.name), repaired.rejected[0]?.reason ?? 'tool was not covered by the repaired proposal')
        return hasProposal(repaired.proposal) ? repaired.proposal : undefined
      } catch (second) {
        if (this.disposed || this.autoStopped()) return undefined
        if (isPermanent(second)) await this.recordFailure(cfg, 'extend', errorText(second))
        else if (!this.scheduleRetry('extend', () => this.reconcile(), errorText(second))) await this.noticeFailure(cfg, 'extend', errorText(second))
        return undefined
      }
    }
    let proposal = first.proposal
    const leftovers = uncoveredTools(batch, proposal)
    if (leftovers.length === 0) return proposal
    let remaining = leftovers
    try {
      const knownGroups: Snapshot['groups'] = [...existingGroups, ...proposal.groups.map(group => ({ id: group.name, ...group }))]
      const retry = await call(leftovers, knownGroups)
      this.remember(session.route)
      proposal = mergeProposals(proposal, retry.proposal)
      remaining = uncoveredTools(leftovers, retry.proposal)
      if (remaining.length > 0) await this.recordTargetFailures(cfg, remaining.map(tool => tool.name), retry.rejected[0]?.reason ?? 'tool was not covered by the retry proposal')
    } catch (error) {
      if (this.disposed || this.autoStopped()) return undefined
      await this.recordTargetFailures(cfg, remaining.map(tool => tool.name), 'catalog model retry failed: ' + errorText(error))
    }
    return hasProposal(proposal) ? proposal : undefined
  }

  private async extendPending(cfg: ResolvedCatalog, only?: ReadonlySet<string>): Promise<void> {
    const attempted = new Set<string>()
    for (let round = 0; round < 32 && !this.disposed && !this.autoStopped(); round++) {
      let snap: Snapshot
      try { snap = this.snapshot(cfg) } catch (error) { await this.recordFailure(cfg, 'extend', errorText(error)); return }
      if (snap.pending.length === 0) { this.clearRetry('extend'); return }
      const remaining = snap.pending.filter(tool => !attempted.has(tool.name) && (only === undefined || only.has(tool.name)))
      if (remaining.length === 0) return
      const slots = MAX_ENTRIES - snap.entries.length - snap.groups.length
      if (slots <= 0) { await this.recordFailure(cfg, 'extend', 'catalog is full; free slots or rebuild'); return }
      const batch = nextBatch(remaining, new Set<string>(), slots).flat()
      if (batch.length === 0) return
      for (const tool of batch) attempted.add(tool.name)
      const route = await this.usableRoute(cfg)
      if (this.autoStopped()) return
      if (!route) { this.failures.set('route', this.paused ?? 'no model route'); return }
      const proposal = await this.proposeExtendWithRecovery(cfg, route, batch, snap.groups)
      if (this.autoStopped()) return
      if (!proposal) continue
      if (this.currentRevision() !== snap.revision) {
        if (!this.scheduleRetry('extend', () => this.reconcile(), CATALOG_CHANGED)) await this.noticeFailure(cfg, 'extend', CATALOG_CHANGED)
        return
      }
      let plan: CatalogPlan
      try { plan = planExtend(snap.raw, proposal, this.contextFor(cfg, snap)) }
      catch (error) { await this.recordFailure(cfg, 'extend', errorText(error)); return }
      let accepted = false
      for (const item of plan.items) {
        if (item.outcome === 'refused') {
          const key = item.target ?? item.groupName ?? 'group'
          this.failures.set(key, item.reason ?? 'refused')
          await this.noticeFailure(cfg, key, item.reason ?? 'refused')
        }
        else if (item.outcome === 'accepted') { accepted = true; this.failures.delete(item.target ?? item.groupName ?? 'group') }
      }
      if (!plan.document || !accepted) continue
      if (this.autoStopped()) return
      const result = await this.store.commit(cfg.target!.absolute, snap.raw, plan.document, 'extend', 'extended catalog with ' + plan.changes.added.length + ' flat entries and ' + plan.changes.groupsAdded.length + ' groups', { added: plan.changes.added.length + plan.changes.groupsAdded.length, changed: plan.changes.updated.length + plan.changes.groupsChanged.length })
      if (result.status === 'stale') { continue }
      if (result.status !== 'written') { await this.recordFailure(cfg, 'extend', result.message ?? 'commit failed'); return }
      this.clearRetry('extend')
      await this.verifyCatalogBindings(cfg, plan.document, this.verificationTargets(cfg, plan.document, plan))
      if (await this.reportCommitWarning(cfg, 'extend', result)) return
    }
  }

  /** One refresh call; permanent structural errors repair once, and a parsed partial answer retries only its still-stale targets once. */
  private async proposeRefreshWithRecovery(cfg: ResolvedCatalog, session: { route: ModelRoute; llm: CatalogLlm }, stale: readonly Snapshot['stale'][number][]): Promise<CatalogProposal | undefined> {
    const call = (items: readonly Snapshot['stale'][number][], repair?: string): Promise<CatalogProposalResult> => proposeRefresh(session.llm, session.route, items, {
      pinned: cfg.pinned, signal: this.signal(), timeoutMs: this.timeoutMs(), ...(repair ? { repair } : {}),
    })
    const stillStale = (proposal: CatalogProposal, items: readonly Snapshot['stale'][number][]): Snapshot['stale'][number][] => {
      const updated = new Set(proposal.entries.map(entry => entry.target))
      return items.filter(item => !updated.has(item.target))
    }
    let first: CatalogProposalResult
    try {
      first = await call(stale)
      this.remember(session.route)
    } catch (error) {
      if (this.disposed || this.autoStopped()) return undefined
      if (!isPermanent(error)) {
        if (!this.scheduleRetry('refresh', () => this.reconcile(), errorText(error))) await this.noticeFailure(cfg, 'refresh', errorText(error))
        return undefined
      }
      try {
        const repaired = await call(stale, errorText(error))
        this.remember(session.route)
        const remaining = stillStale(repaired.proposal, stale)
        if (remaining.length > 0) await this.recordTargetFailures(cfg, remaining.map(item => item.target), repaired.rejected[0]?.reason ?? 'entry was not updated by the repaired proposal')
        return hasProposal(repaired.proposal) ? repaired.proposal : undefined
      } catch (second) {
        if (this.disposed || this.autoStopped()) return undefined
        if (isPermanent(second)) await this.recordFailure(cfg, 'refresh', errorText(second))
        else if (!this.scheduleRetry('refresh', () => this.reconcile(), errorText(second))) await this.noticeFailure(cfg, 'refresh', errorText(second))
        return undefined
      }
    }
    let proposal = first.proposal
    const failed = stillStale(proposal, stale)
    if (failed.length === 0) return proposal
    try {
      const retry = await call(failed)
      this.remember(session.route)
      proposal = mergeProposals(proposal, retry.proposal)
      const remaining = stillStale(retry.proposal, failed)
      if (remaining.length > 0) await this.recordTargetFailures(cfg, remaining.map(item => item.target), retry.rejected[0]?.reason ?? 'entry was not updated by the retry proposal')
    } catch (error) {
      if (this.disposed || this.autoStopped()) return undefined
      await this.recordTargetFailures(cfg, failed.map(item => item.target), 'catalog model retry failed: ' + errorText(error))
    }
    return hasProposal(proposal) ? proposal : undefined
  }

  private async refreshStale(cfg: ResolvedCatalog, only?: ReadonlySet<string>, force?: ReadonlySet<string>): Promise<void> {
    const remainingForce = new Set(force ?? [])
    for (let round = 0; round < 8 && !this.disposed && !this.autoStopped(); round++) {
      let snap: Snapshot
      try { snap = this.snapshot(cfg) } catch (error) { await this.recordFailure(cfg, 'refresh', errorText(error)); return }
      const targets = snap.stale.filter(item => only === undefined || only.has(item.target))
      if (remainingForce.size > 0) for (const target of remainingForce) if (!targets.some(item => item.target === target)) {
        const entry = snap.entries.find(entry => entry.kind === 'host' && entry.executor === target)
        if (entry) targets.push({ target, name: entry.name, description: entry.description })
      }
      if (targets.length === 0) { if (only === undefined) this.clearRetry('refresh'); return }
      const route = await this.usableRoute(cfg)
      if (this.autoStopped()) return
      if (!route) { this.failures.set('route', this.paused ?? 'no model route'); return }
      const batch = targets.slice(0, 50)
      const proposal = await this.proposeRefreshWithRecovery(cfg, route, batch)
      if (this.autoStopped()) return
      if (!proposal || snap.raw === undefined) return
      if (this.currentRevision() !== snap.revision) {
        if (!this.scheduleRetry('refresh', () => this.reconcile(), CATALOG_CHANGED)) await this.noticeFailure(cfg, 'refresh', CATALOG_CHANGED)
        return
      }
      let plan: CatalogPlan
      try { plan = planRefresh(snap.raw, proposal, { ...this.contextFor(cfg, snap), ...(remainingForce.size ? { refreshUnchanged: [...remainingForce] } : {}) }) } catch (error) { await this.recordFailure(cfg, 'refresh', errorText(error)); return }
      for (const item of plan.items) {
        const key = item.target ?? 'refresh'
        if (item.outcome === 'refused') {
          this.failures.set(key, item.reason ?? 'refused')
          await this.noticeFailure(cfg, key, item.reason ?? 'refused')
        } else if (item.outcome === 'accepted') { this.failures.delete(key); remainingForce.delete(key) }
      }
      if (!plan.document) return
      if (this.autoStopped()) return
      const result = await this.store.commit(cfg.target!.absolute, snap.raw, plan.document, 'refresh', 'refreshed ' + plan.changes.updated.length + ' flat entries', { added: plan.changes.added.length + plan.changes.groupsAdded.length, changed: plan.changes.updated.length + plan.changes.groupsChanged.length })
      if (result.status === 'stale') continue
      if (result.status !== 'written') { await this.recordFailure(cfg, 'refresh', result.message ?? 'commit failed'); return }
      this.clearRetry('refresh')
      await this.verifyCatalogBindings(cfg, plan.document, this.verificationTargets(cfg, plan.document, plan))
      if (await this.reportCommitWarning(cfg, 'refresh', result)) return
      if (batch.some(item => this.failures.has(item.target))) return
    }
  }

  /** Legacy nextBatch sequence with the intermediate 256 cap removed for the flat stage. */
  private batches(candidates: readonly Candidate[]): Candidate[][] {
    const known = new Set<string>()
    let pending = candidates.slice()
    const batches: Candidate[][] = []
    while (pending.length > 0) {
      const batch = nextBatch(pending, known, Number.MAX_SAFE_INTEGER).flat()
      if (batch.length === 0) break
      batches.push(batch)
      for (const tool of batch) known.add(tool.name)
      pending = pending.filter(tool => !known.has(tool.name))
    }
    return batches
  }

  private async rebuildInternal(cfg: ResolvedCatalog, storeBase: string | undefined, plannerBase: string | undefined, kind: 'initial' | 'periodic' | 'manual'): Promise<CatalogOperationResult> {
    const target = cfg.target
    if (!target) return { status: 'unavailable', message: cfg.reason ?? 'no catalog target' }
    let candidates: Candidate[]
    let enumerated: Candidate[]
    try {
      enumerated = this.enumeratedCandidates()
      const excluded = new Set<string>([...LOCK_ALWAYS_VISIBLE, ...LOCK_CORE_OFFICIAL_TOOLS])
      candidates = enumerated.filter(tool => !excluded.has(tool.name) && !matchesHostPrefix(tool.name, cfg.ignored))
    }
    catch (error) {
      const reason = errorText(error)
      if (!this.disposed) await this.recordFailure(cfg, 'rebuild', reason)
      return { status: error instanceof CatalogEnumerationError && error.unavailable ? 'unavailable' : 'failed', message: reason }
    }
    if (enumerated.length === 0 && this.hasHostLayout(plannerBase)) {
      const reason = 'the host tool registry published no tool a catalog could describe; the existing catalog was kept'
      await this.recordFailure(cfg, 'rebuild', reason)
      return { status: 'failed', message: reason }
    }
    const route = await this.usableRoute(cfg)
    if (!route) { this.failures.set('rebuild', this.paused ?? 'no model route'); return { status: 'unavailable', message: this.paused } }
    const revision = this.currentRevision()
    const batches = this.batches(candidates)
    const startedAt = this.now()
    const progress: CatalogProgressView = { phase: 'rebuild', batchIndex: 0, batchTotal: batches.length, batchSize: 0, processed: 0, total: candidates.length, startedAt }
    this.progress = progress
    const labels = new Map<string, FlatLabel>()
    const labelFailures = new Map<string, string>()
    let failed: Candidate[] = []
    try {
      for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
        const batch = batches[batchIndex]!
        Object.assign(progress, { batchIndex: batchIndex + 1, batchSize: batch.length })
        this.progress = { ...progress }
        const result = await proposeFlatBatch(route.llm, route.route, batch.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint })), { signal: this.signal(), timeoutMs: this.timeoutMs() })
        if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
        this.remember(route.route)
        for (const [index, label] of result.labels) labels.set(batch[index]!.name, label)
        for (const rejected of result.rejected) {
          labelFailures.set(rejected.target, rejected.reason)
          failed.push(batch[rejected.index]!)
        }
        progress.processed += batch.length
        this.progress = { ...progress }
      }
      if (failed.length > 0) {
        const stillFailed: Candidate[] = []
        for (const retryBatch of this.batches(failed)) {
          try {
            const result = await proposeFlatBatch(route.llm, route.route, retryBatch.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint })), { signal: this.signal(), timeoutMs: this.timeoutMs() })
            if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
            this.remember(route.route)
            for (const [index, label] of result.labels) labels.set(retryBatch[index]!.name, label)
            for (const rejected of result.rejected) {
              labelFailures.set(rejected.target, rejected.reason)
              stillFailed.push(retryBatch[rejected.index]!)
            }
          } catch (error) {
            if (this.disposed || this.autoStopped()) throw error
            const reason = 'catalog label retry failed: ' + errorText(error)
            for (const tool of retryBatch) { labelFailures.set(tool.name, reason); stillFailed.push(tool) }
          }
        }
        failed = stillFailed
      }
      // A failed new label must not erase an already catalogued tool: its old values stand in for layout.
      const previousFlat = new Map<string, FlatLabel>()
      const previousRaw = storeBase ?? plannerBase
      if (previousRaw !== undefined) {
        try {
          const previous = parseCatalog(JSON.parse(previousRaw), 'existing catalog', 'user')
          for (const entry of previous.entries) if (entry.kind === 'host') previousFlat.set(entry.executor, { name: entry.name, description: entry.description })
        } catch { /* an unreadable old document has no labels to carry over */ }
      }
      for (const tool of failed) {
        const old = previousFlat.get(tool.name)
        if (old !== undefined) labels.set(tool.name, old)
      }
      const labeled = candidates.filter(tool => labels.has(tool.name))
      if (candidates.length > 0 && labeled.length === 0) {
        const reason = 'No valid catalog labels were produced; the existing catalog was kept'
        await this.recordFailure(cfg, 'rebuild', reason)
        return { status: 'failed', message: reason }
      }
      const flatCatalog: LayoutCatalogDocument = {
        version: 2,
        tools: labeled.map(tool => {
          const label = labels.get(tool.name)!
          return { id: tool.name, name: label.name, description: label.description, kind: 'host', target: tool.name }
        }),
      }
      const usage = buildUsageInput(collectSessionUsage(this.home(), { now: startedAt }), labeled.map(tool => tool.name), this.now())
      if (labeled.length > 0) { progress.phase = 'layout'; this.progress = { ...progress } }
      const decision = labeled.length === 0
        ? { groups: [], flat: [] }
        : await proposeCatalogLayout(route.llm, route.route, { catalog: flatCatalog, usage, pinned: cfg.pinned }, { signal: this.signal(), timeoutMs: this.timeoutMs() })
      if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
      if (labeled.length > 0) this.remember(route.route)
      const proposal: CatalogProposal = {
        entries: decision.flat.map(targetTool => {
          const label = labels.get(targetTool)!
          return { target: targetTool, name: label.name, description: label.description }
        }),
        groups: decision.groups.map(group => ({ name: group.name, description: group.description, prefixes: [...group.prefixes] })),
      }
      const live: LiveTool[] = candidates.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint }))
      const preserveExisting = failed.filter(tool => previousFlat.has(tool.name)).map(tool => tool.name)
      const plan = planRebuild(plannerBase, proposal, { live, ignoredPrefixes: cfg.ignored, pinned: cfg.pinned, ...(preserveExisting.length > 0 ? { preserveExisting } : {}) })
      if (!plan.document) {
        const reason = plan.items.find(item => item.reason)?.reason ?? 'rebuild proposal was rejected'
        await this.recordFailure(cfg, 'rebuild', reason)
        return { status: 'failed', message: reason }
      }
      const preservedCount = plan.preserved?.length ?? 0
      const uncollectedCount = plan.uncollected?.length ?? 0
      const summary = 'rebuilt catalog: ' + plan.changes.added.length + ' flat entries, ' + plan.changes.groupsAdded.length + ' groups'
        + (preservedCount > 0 ? ', ' + preservedCount + ' existing entries preserved' : '')
        + (uncollectedCount > 0 ? ', ' + uncollectedCount + ' tools left pending' : '')
      if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
      if (this.autoStopped()) return { status: 'failed', message: 'automatic maintenance stopped' }
      const result = await this.store.commit(target.absolute, storeBase, plan.document, 'rebuild', summary, { added: plan.changes.added.length + plan.changes.groupsAdded.length, changed: plan.changes.updated.length + plan.changes.groupsChanged.length })
      if (result.status !== 'written') { if (result.status === 'failed') await this.recordFailure(cfg, 'rebuild', result.message ?? 'commit failed'); return result }
      const failureReasons = new Map<string, string>()
      for (const tool of failed) if (previousFlat.has(tool.name)) failureReasons.set(tool.name, labelFailures.get(tool.name) ?? 'label was not accepted')
      for (const name of plan.preserved ?? []) if (!failureReasons.has(name)) failureReasons.set(name, 'existing entry kept because the rebuilt proposal did not cover it')
      for (const name of plan.uncollected ?? []) if (!failureReasons.has(name)) failureReasons.set(name, 'tool was not collected by the rebuilt catalog')
      for (const [name, reason] of failureReasons) {
        this.failures.set(name, reason)
        await this.noticeFailure(cfg, name, reason)
      }
      this.clearRetry('rebuild', 'rebuild-retry')
      await this.verifyCatalogBindings(cfg, plan.document, this.verificationTargets(cfg, plan.document))
      await this.reportCommitWarning(cfg, 'rebuild', result)
      if (!cfg.configured) {
        const settings = this.settings()
        if (!settings) return { ...result, status: 'failed', message: 'catalog written but toolIndexFile could not be configured: the host settings service is unavailable' }
        try { await settings.update('dsh-ops', { 'ops-ptc': { toolIndexFile: target.relative } }) }
        catch (error) { return { ...result, status: 'failed', message: 'catalog written but toolIndexFile could not be configured: ' + errorText(error) } }
        this.requestReconcile()
      }
      return result
    } catch (error) {
      if (this.autoStopped()) return { status: 'failed', message: 'automatic maintenance stopped' }
      const reason = errorText(error)
      if (!this.disposed) {
        if (isPermanent(error)) await this.recordFailure(cfg, 'rebuild', reason)
        else if (!this.scheduleRetry('rebuild', () => this.retryRebuild(), reason, 'rebuild-retry')) await this.noticeFailure(cfg, 'rebuild', reason)
      }
      return { status: 'failed', message: reason }
    } finally {
      this.progress = undefined
    }
  }

  /** Retry one transient rebuild failure with a fresh base; the periodic chain stays on its own timer. */
  private async retryRebuild(): Promise<void> {
    if (this.disposed) return
    if (this.busy || this.exclusiveBusy) { this.pendingRebuild = true; return }
    const controller = this.beginAuto()
    if (!controller) return
    try {
      const cfg = this.resolve(true)
      if (!cfg.enabled || !cfg.rowEnabled || !cfg.dynamic || !cfg.target) return
      this.busy = 'rebuild'
      try {
        let raw: string | undefined, plannerBase: string | undefined
        try { raw = readExisting(cfg.target.absolute, this.home()); if (raw !== undefined) { parseCatalog(JSON.parse(raw), 'existing catalog', 'user'); plannerBase = raw } } catch { plannerBase = undefined }
        await this.rebuildInternal(cfg, raw, plannerBase, 'periodic')
      } catch (error) { if (!this.disposed) await this.recordFailure(cfg, 'rebuild', errorText(error)) }
      finally { this.busy = undefined }
    } finally { this.endAuto(controller); this.flushPending() }
  }

  /** Manual rebuild from the settings page; can initialize an unconfigured row with the default file. */
  async rebuildNow(): Promise<CatalogOperationResult> {
    if (this.disposed) return { status: 'unavailable', message: 'maintenance is stopped' }
    if (this.busy || this.exclusiveBusy) return { status: 'busy', message: 'another catalog operation is in progress' }
    const cfg = this.resolve(true)
    if (!cfg.enabled || !cfg.rowEnabled || !cfg.dynamic || !cfg.target) return { status: 'unavailable', message: cfg.reason ?? 'catalog maintenance is not enabled' }
    this.busy = 'rebuild'
    try {
      let raw: string | undefined, plannerBase: string | undefined
      try { raw = readExisting(cfg.target.absolute, this.home()); if (raw !== undefined) { parseCatalog(JSON.parse(raw), 'existing catalog', 'user'); plannerBase = raw } } catch { plannerBase = undefined }
      return await this.rebuildInternal(cfg, raw, plannerBase, 'manual')
    } finally { this.busy = undefined; this.flushPending() }
  }

  /** One operator-triggered retry of tools still recorded as failed; accepted items are not resent. */
  async retryFailedNow(): Promise<CatalogMaintenanceStatus> {
    if (this.disposed || this.busy || this.exclusiveBusy) return this.status()
    const cfg = this.resolve(false)
    if (!this.autoEnabled() || !cfg.enabled || !cfg.target || this.failures.size === 0) return this.status()
    this.busy = 'retry'
    try {
      for (const key of ['extend', 'refresh', 'rebuild-retry']) { const timer = this.timers.get(key); if (timer !== undefined) { clearTimeout(timer); this.timers.delete(key) } }
      for (const key of ['extend', 'refresh', 'rebuild']) this.retryAttempts.delete(key)
      const snap = this.snapshot(cfg)
      const failed = new Set(this.failures.keys())
      const verifyRetry = [...failed].filter(key => key.startsWith('verify:') && key !== 'verify:catalog').map(key => key.slice(7))
      const pending = new Set(snap.pending.filter(tool => failed.has(tool.name) || failed.has('extend')).map(tool => tool.name))
      const stale = new Set(snap.stale.filter(item => failed.has(item.target) || failed.has('refresh')).map(item => item.target))
      const forced = new Set([...failed].filter(name => !name.startsWith('verify:') && !['extend', 'refresh', 'rebuild', 'route'].includes(name) && snap.entries.some(entry => entry.kind === 'host' && entry.executor === name)))
      for (const target of stale) forced.delete(target)
      if (pending.size > 0) await this.extendPending(cfg, pending)
      if (!this.disposed && (stale.size > 0 || forced.size > 0)) {
        const fresh = this.resolve(false)
        if (fresh.enabled) await this.refreshStale(fresh, new Set([...stale, ...forced]), forced)
      }
      if (!this.disposed && verifyRetry.length > 0) {
        const raw = readExisting(cfg.target.absolute, this.home())
        if (raw !== undefined) await this.verifyCatalogBindings(cfg, raw, verifyRetry)
      }
    } catch (error) { if (!this.disposed) await this.recordFailure(cfg, 'retry', errorText(error)) }
    finally { this.busy = undefined; this.flushPending() }
    return this.status()
  }

  /** Persist the global auto-maintenance permission; turning off aborts background work safely. */
  async setAutoMaintenance(enabled: boolean): Promise<CatalogMaintenanceStatus> {
    if (this.disposed) return this.status()
    const problem = writeAutoMaintenance(this.home(), enabled)
    if (problem) { this.failures.set('policy', problem); return this.status() }
    this.failures.delete('policy')
    if (!enabled) {
      this.paused = undefined
      this.cancelAutoTimers()
      this.autoAbort?.abort(new Error('automatic maintenance stopped'))
      await this.waitAutoStopped()
      return this.status()
    }
    this.paused = readLastRoute(this.home()) ? undefined : 'no model route has been selected yet'
    this.localCheck()
    return this.status()
  }

  /** Restore an explicitly selected historical successful version; manual and unaffected by the auto switch. */
  async restoreVersion(versionId: string): Promise<CatalogOperationResult> {
    if (this.disposed) return { status: 'unavailable', message: 'maintenance is stopped' }
    if (this.busy || this.exclusiveBusy) return { status: 'busy', message: 'another catalog operation is in progress' }
    const cfg = this.resolve(true)
    if (!cfg.target) return { status: 'unavailable', message: cfg.reason ?? 'no catalog target' }
    this.busy = 'restore'
    try { return await this.store.restoreVersion(cfg.target.absolute, versionId) }
    finally { this.busy = undefined; this.flushPending() }
  }

  /** Current derived status and durable history records; never spends model quota. */
  status(): CatalogMaintenanceStatus {
    const cfg = this.resolve(true)
    const busy = this.busy ?? (this.exclusiveBusy ? 'restore' : undefined)
    const auto = this.autoEnabled()
    const history: CatalogHistoryView = cfg.target ? this.store.historyView(cfg.target.absolute) : { records: [] }
    const base: CatalogMaintenanceStatus = {
      pending: [], stale: [], orphaned: [], autoMaintenance: auto, records: history.records,
      failures: [...this.failures.entries()].map(([target, reason]) => ({ target, reason })),
      ...(history.lastSuccess ? { lastSuccess: history.lastSuccess } : {}),
      ...(busy ? { busy } : {}), ...(this.progress ? { progress: { ...this.progress } } : {}),
      ...(auto && this.paused ? { paused: this.paused } : {}),
      ...(readLastRoute(this.home()) ? { route: readLastRoute(this.home())! } : {}),
    }
    if (!cfg.target) return base
    try {
      const snap = this.snapshot(cfg)
      const counts = { tools: snap.entries.filter(entry => entry.kind === 'host').length, groups: snap.groups.length }
      return { ...base, pending: snap.pending.map(tool => tool.name), stale: snap.stale.map(tool => tool.target), orphaned: snap.orphaned, counts }
    } catch (error) {
      return { ...base, failures: [...base.failures, { reason: errorText(error) }] }
    }
  }

  /** Models the operator may select for automatic maintenance. */
  async models(): Promise<CatalogModelsView> {
    const cfg = this.resolve(true)
    try {
      return this.modelsView(await this.hostCatalog(), cfg)
    } catch (error) {
      const target = cfg.target?.relative
      return { status: 'unavailable', models: [], note: errorText(error), ...(target ? { target } : {}), ...(cfg.reason && !cfg.enabled ? { problem: cfg.reason } : {}) }
    }
  }

  /** Remember a selected route for all later automatic calls. */
  async rememberRoute(route: ModelRoute): Promise<CatalogModelsView> {
    const cfg = this.resolve(true)
    let catalog: HostModelCatalog
    try { catalog = await this.hostCatalog() } catch (error) {
      const target = cfg.target?.relative
      return { status: 'unavailable', models: [], note: errorText(error), ...(target ? { target } : {}), ...(cfg.reason && !cfg.enabled ? { problem: cfg.reason } : {}) }
    }
    const unavailable = this.catalogFailure(catalog, route)
    if (unavailable !== undefined) {
      const target = cfg.target?.relative
      return { status: 'unavailable', models: [], note: 'the host model catalog is unavailable: ' + unavailable, ...(target ? { target } : {}), ...(cfg.reason && !cfg.enabled ? { problem: cfg.reason } : {}) }
    }
    if (!catalog.groups.some(group => group.id === route.provider && group.models.some(model => model.id === route.model))) {
      const target = cfg.target?.relative
      return { status: 'unavailable', models: [], note: 'the host does not offer ' + route.provider + ' · ' + route.model + ' right now; choose another model route', ...(target ? { target } : {}), ...(cfg.reason && !cfg.enabled ? { problem: cfg.reason } : {}) }
    }
    const problem = this.remember(route)
    if (problem) {
      const target = cfg.target?.relative
      return { status: 'unavailable', models: [], note: problem, ...(target ? { target } : {}), ...(cfg.reason && !cfg.enabled ? { problem: cfg.reason } : {}) }
    }
    this.paused = undefined
    this.failures.delete('route')
    return this.modelsView(catalog, cfg, route)
  }

  /** Attach listeners/timers and run the initial reconcile. */
  async start(): Promise<void> {
    if (this.started || this.disposed) return
    this.started = true
    const context = this.options.context as unknown as { on?: (name: string, listener: () => void) => unknown }
    if (typeof context.on === 'function') {
      try {
        const off = context.on.call(this.options.context, 'tools/change', () => this.onToolsChange())
        if (typeof off === 'function') this.detach = off as () => void
      } catch { /* hosts without tools/change still use the periodic reconcile */ }
    }
    this.schedule('rebuild', this.rebuildInterval(), () => this.periodicRebuild())
    this.scheduleFallback()
    await this.reconcile()
  }

  private rebuildInterval(): number { return this.options.rebuildMs ?? 7 * 24 * 60 * 60_000 }
  private scheduleFallback(): void {
    this.schedule('fallback', this.options.localCheckMs ?? 12 * 60 * 60_000, () => { this.scheduleFallback(); this.localCheck(); return Promise.resolve() })
  }

  private onToolsChange(): void {
    if (this.disposed) return
    this.schedule('debounce', this.options.debounceMs ?? 2_000, () => this.reconcile())
  }

  private async periodicRebuild(): Promise<void> {
    if (this.disposed) return
    if (this.busy || this.exclusiveBusy) { this.pendingRebuild = true; return }
    const controller = this.beginAuto()
    try {
      if (controller !== undefined) {
        const cfg = this.resolve(false)
        if (cfg.enabled && cfg.target) {
          this.busy = 'rebuild'
          try {
            const raw = readExisting(cfg.target.absolute, this.home())
            await this.rebuildInternal(cfg, raw, raw, 'periodic')
          } catch (error) { if (!this.disposed) await this.recordFailure(cfg, 'rebuild', errorText(error)) }
          finally { this.busy = undefined }
        }
      }
    } finally {
      this.endAuto(controller)
      this.schedule('rebuild', this.rebuildInterval(), () => this.periodicRebuild())
      this.flushPending()
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort(new Error('catalog maintenance stopped'))
    this.autoAbort?.abort(new Error('catalog maintenance stopped'))
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    try { this.detach?.() } catch { /* ignore */ }
    this.detach = undefined
  }
}
