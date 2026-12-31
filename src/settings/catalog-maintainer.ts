/** Layered catalog generator: one explicit whole-catalog rebuild through the catalog planner and store. */
import { isMissingToolReader, toolDefinitions } from '../host/tool-registry.js'
import { dshHome } from '../paths.js'
import { resolveModeConfig } from '../presets/config.js'
import { LOCK_ALWAYS_VISIBLE, LOCK_CORE_OFFICIAL_TOOLS, LOCK_RESTORED_OFFICIAL_TOOLS } from '../ptc/surface-lock.js'
import { catalogEventPath, DEFAULT_CATALOG_FILE, matchesHostPrefix, DEFAULT_CATALOG_LIMITS, resolveCatalogLimits, parseCatalog, type CatalogLimits } from '../ptc/tool-index.js'
import { CatalogStore } from './catalog-store.js'
import type { CatalogMaintainerOptions, CatalogSettings, CatalogToolRegistry, CatalogOperationResult, ResolvedCatalog } from './catalog-maintainer-types.js'
import { CATALOG_CHANGED, CatalogEnumerationError, catalogRevision, errorText } from './catalog-maintainer-utils.js'
import { collectSessionUsage, buildUsageInput } from './session-usage.js'
import { MODEL_TIMEOUT_MS, proposeFlatBatch, type CatalogLlm, type CatalogProposal, type FlatLabel, type LiveTool } from './catalog-model.js'
import { proposeCatalogLayout, type LayoutCatalogDocument } from './catalog-layout.js'
import { planRebuild } from './catalog-plan.js'
import { readLastRoute, writeLastRoute, type ModelRoute } from './catalog-route.js'
import { candidate, nextBatch, type Candidate } from './maintenance-batch.js'
import { effectiveMode, resolveMergedConfig } from './merged.js'
import { readExisting, resolveCatalogTarget } from './wizard-file.js'
import { enumerableHostTools } from './wizard-tools.js'

/** Official tools the host keeps visible without a catalog entry. */
const VISIBLE_OFFICIAL = new Set<string>([...LOCK_ALWAYS_VISIBLE, ...LOCK_CORE_OFFICIAL_TOOLS, ...LOCK_RESTORED_OFFICIAL_TOOLS])

/** One catalog generator per service; every document write goes through its CatalogStore. */
export class CatalogMaintainer {
  private readonly options: CatalogMaintainerOptions
  private readonly store: CatalogStore
  private readonly lifetime = new AbortController()
  private busy?: string
  private disposed = false

  constructor(options: CatalogMaintainerOptions) {
    this.options = options
    // A new default file is not active until the settings binding succeeds.
    this.store = new CatalogStore({ home: this.home(), now: options.now })
  }

  private home(): string { return dshHome(this.options.env ?? process.env) }
  private now(): number { return this.options.now?.() ?? Date.now() }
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
      const base = { limits: resolveCatalogLimits(config.maxCatalogEntries, config.maxCatalogBytes), rowEnabled: true, dynamic: config.dynamicTools, ignored: config.ignoredHostTools ?? [], pinned: config.pinnedHostTools ?? [] }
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
    return this.enumeratedCandidates().filter(tool => !VISIBLE_OFFICIAL.has(tool.name))
  }

  /** Whether the existing document has host-derived layout a rebuild would replace. */
  private hasHostLayout(base: string | undefined, limits?: CatalogLimits): boolean {
    if (base === undefined) return false
    try {
      const doc = parseCatalog(JSON.parse(base), 'existing catalog', 'user', limits)
      return doc.groups.length > 0 || doc.entries.some(entry => entry.kind === 'host')
    } catch { return false }
  }

  private currentRevision(): string | undefined {
    try {
      const fresh = this.resolve(true)
      if (!fresh.enabled || !fresh.target) return undefined
      const raw = readExisting(fresh.target.absolute, this.home(), fresh.limits)
      const live: LiveTool[] = this.availableCandidates().map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint }))
      return catalogRevision(fresh, raw, live)
    } catch { return undefined }
  }

  private remember(route: ModelRoute): string | undefined {
    return writeLastRoute(this.home(), route)
  }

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

  private async rebuildInternal(cfg: ResolvedCatalog, storeBase: string | undefined, plannerBase: string | undefined, routeOverride?: ModelRoute): Promise<CatalogOperationResult> {
    const target = cfg.target
    if (!target) return { status: 'unavailable', message: cfg.reason ?? 'no catalog target' }
    let candidates: Candidate[]
    let enumerated: Candidate[]
    try {
      enumerated = this.enumeratedCandidates()
      candidates = enumerated.filter(tool => !VISIBLE_OFFICIAL.has(tool.name) && !matchesHostPrefix(tool.name, cfg.ignored))
    }
    catch (error) {
      const reason = errorText(error)
      return { status: error instanceof CatalogEnumerationError && error.unavailable ? 'unavailable' : 'failed', message: reason }
    }
    if (enumerated.length === 0 && this.hasHostLayout(plannerBase, cfg.limits)) {
      const reason = 'the host tool registry published no tool a catalog could describe; the existing catalog was kept'
      return { status: 'failed', message: reason }
    }
    const route = routeOverride ?? readLastRoute(this.home())
    if (!route) return { status: 'unavailable', message: 'no model route has been selected yet' }
    const llm = this.llm()
    if (!llm) return { status: 'unavailable', message: 'the host model service is unavailable' }
    const revision = this.currentRevision()
    const batches = this.batches(candidates)
    const startedAt = this.now()
    const labels = new Map<string, FlatLabel>()
    const labelFailures = new Map<string, string>()
    let failed: Candidate[] = []
    try {
      for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
        const batch = batches[batchIndex]!
        const result = await proposeFlatBatch(llm, route, batch.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint })), { signal: this.lifetime.signal, timeoutMs: this.timeoutMs() })
        if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
        this.remember(route)
        for (const [index, label] of result.labels) labels.set(batch[index]!.name, label)
        for (const rejected of result.rejected) {
          labelFailures.set(rejected.target, rejected.reason)
          failed.push(batch[rejected.index]!)
        }
      }
      if (failed.length > 0) {
        const stillFailed: Candidate[] = []
        for (const retryBatch of this.batches(failed)) {
          try {
            const result = await proposeFlatBatch(llm, route, retryBatch.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint })), { signal: this.lifetime.signal, timeoutMs: this.timeoutMs() })
            if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
            this.remember(route)
            for (const [index, label] of result.labels) labels.set(retryBatch[index]!.name, label)
            for (const rejected of result.rejected) {
              labelFailures.set(rejected.target, rejected.reason)
              stillFailed.push(retryBatch[rejected.index]!)
            }
          } catch (error) {
            const reason = 'catalog label retry failed: ' + errorText(error)
            for (const tool of retryBatch) { labelFailures.set(tool.name, reason); stillFailed.push(tool) }
          }
        }
        failed = stillFailed
      }
      // A failed new label must not erase an already catalogued tool: its old values stand in for layout.
      const previousFlat = new Map<string, FlatLabel>()
      let reservedExecutors = 0
      const previousRaw = storeBase ?? plannerBase
      if (previousRaw !== undefined) {
        try {
          const previous = parseCatalog(JSON.parse(previousRaw), 'existing catalog', 'user', cfg.limits)
          reservedExecutors = previous.entries.filter(entry => entry.kind !== 'host').length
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
      const totalSlots = (cfg.limits ?? DEFAULT_CATALOG_LIMITS).maxEntries
      const capacity = Math.max(0, totalSlots - reservedExecutors)
      const decision = labeled.length === 0
        ? { groups: [], flat: [] }
        : await proposeCatalogLayout(llm, route, { catalog: flatCatalog, usage, pinned: cfg.pinned, capacity, totalSlots }, { signal: this.lifetime.signal, timeoutMs: this.timeoutMs() })
      if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
      if (labeled.length > 0) this.remember(route)
      const proposal: CatalogProposal = {
        entries: decision.flat.map(targetTool => {
          const label = labels.get(targetTool)!
          return { target: targetTool, name: label.name, description: label.description }
        }),
        groups: decision.groups.map(group => ({ name: group.name, description: group.description, prefixes: [...group.prefixes] })),
      }
      const live: LiveTool[] = candidates.map(tool => ({ name: tool.name, description: tool.description, fingerprint: tool.fingerprint }))
      const preserveExisting = failed.filter(tool => previousFlat.has(tool.name)).map(tool => tool.name)
      const plan = planRebuild(plannerBase, proposal, { limits: cfg.limits, live, ignoredPrefixes: cfg.ignored, pinned: cfg.pinned, ...(preserveExisting.length > 0 ? { preserveExisting } : {}) })
      if (!plan.document) {
        const reason = plan.items.find(item => item.outcome === 'refused' && item.reason)?.reason
          ?? plan.items.find(item => item.reason)?.reason ?? 'rebuild proposal was rejected'
        return { status: 'failed', message: reason }
      }
      const preservedCount = plan.preserved?.length ?? 0
      const uncollectedCount = plan.uncollected?.length ?? 0
      const summary = 'rebuilt catalog: ' + plan.changes.added.length + ' flat entries, ' + plan.changes.groupsAdded.length + ' groups'
        + (preservedCount > 0 ? ', ' + preservedCount + ' existing entries preserved' : '')
        + (uncollectedCount > 0 ? ', ' + uncollectedCount + ' tools left pending' : '')
      if (this.currentRevision() !== revision) throw new Error(CATALOG_CHANGED)
      const result = await this.store.commit(target.absolute, storeBase, plan.document, 'rebuild', summary, { added: plan.changes.added.length + plan.changes.groupsAdded.length, changed: plan.changes.updated.length + plan.changes.groupsChanged.length }, cfg.limits)
      if (result.status !== 'written') return result
      if (!cfg.configured) {
        const settings = this.settings()
        if (!settings) return { ...result, status: 'failed', message: 'catalog written but toolIndexFile could not be configured: the host settings service is unavailable' }
        try { await settings.update('dsh-ops', { 'ops-ptc': { toolIndexFile: target.relative } }) }
        catch (error) { return { ...result, status: 'failed', message: 'catalog written but toolIndexFile could not be configured: ' + errorText(error) } }
      }
      try {
        const saved = catalogEventPath(target.absolute)
        if (this.options.emit) this.options.emit(saved)
        else this.options.context.emit?.('dsh-ops/catalog-saved', saved)
      } catch (error) {
        const message = [result.message, 'catalog saved but refresh failed: ' + errorText(error)].filter(Boolean).join('; ')
        return { ...result, message }
      }
      return result
    } catch (error) {
      const reason = errorText(error)
      return { status: 'failed', message: reason }
    }
  }

  /** Manual rebuild from the settings page; can initialize an unconfigured row with the default file. */
  async rebuildNow(routeOverride?: ModelRoute): Promise<CatalogOperationResult> {
    if (this.disposed) return { status: 'unavailable', message: 'maintenance is stopped' }
    if (this.busy !== undefined) return { status: 'busy', message: 'another catalog operation is in progress' }
    const cfg = this.resolve(true)
    if (!cfg.enabled || !cfg.rowEnabled || !cfg.dynamic || !cfg.target) return { status: 'unavailable', message: cfg.reason ?? 'catalog maintenance is not enabled' }
    this.busy = 'rebuild'
    try {
      let raw: string | undefined, plannerBase: string | undefined
      try { raw = readExisting(cfg.target.absolute, this.home(), cfg.limits); if (raw !== undefined) { parseCatalog(JSON.parse(raw), 'existing catalog', 'user', cfg.limits); plannerBase = raw } } catch { plannerBase = undefined }
      return await this.rebuildInternal(cfg, raw, plannerBase, routeOverride)
    } finally { this.busy = undefined }
  }

}
