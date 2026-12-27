/** Stable, scoped PTC definitions; DSH resolves selection once per model step. */
import type { Agent, Context, Fiber, ToolActivationContext, ToolDefinition, ToolRunContext } from '../host/types.js'
import { loadUserMessage, service } from '../host/service.js'
import { resolvePtcConfig } from '../config.js'
import { acquirePtcFile, acquireSharedFile, isSharedFileApi } from './scope-owner.js'
import { publishedDefinition, type PublicationLease } from './registrar.js'
import type { FileToolName } from '../capabilities/registry.js'
import { capability } from '../capabilities/registry.js'
import { publicToolName } from '../policy.js'
import { definition, PTC_SECTION } from '../projections/ptc/contract.js'
import { requestedApis, sdkDefinition } from '../projections/ptc/loader.js'
import { discoveryDefinition, requestedIndexQuery } from '../projections/ptc/discovery.js'
import { toolInfoDefinition, requestedToolInfoId } from '../projections/ptc/tool-info.js'
import path from 'node:path'
import { dshHome } from '../paths.js'
import { catalogEventPath, DEFAULT_CATALOG_FILE, loadToolIndex, matchesHostPrefix, resolveGroupSelection } from '../ptc/tool-index.js'
import { mountSurfaceLock } from '../ptc/surface-lock.js'
import type { SurfaceLock } from '../ptc/surface-lock.js'
import type { IndexedGroup, IndexedTool } from '../ptc/tool-index.js'
import { currentGroupMembers, executeCatalogDiscovery, executeCatalogToolInfo, selectedMemberTargets, type CatalogAgentView } from './ptc-catalog.js'
import { compactOpsSdk } from '../projections/ptc/compact-sdk.js'
import { renderSdkDirectory } from '../projections/ptc/directory.js'
import type { ApiName } from '../ptc/config.js'
import { PTC_RESIDENT_TOOLS } from '../ptc/config.js'
import { disclosurePlan } from '../ptc/disclosure.js'
import { ownPtcScopes } from '../ptc/ownership.js'
import {
  BATCHING_GUIDANCE_ID, BATCHING_GUIDANCE_REVISION, BATCHING_GUIDANCE_SOURCE_KIND, BATCHING_NOTICE_ID, BATCHING_NOTICE_SOURCE_KIND,
  loadBatchingGuidance, noticeText, opsRules, outputModeFromInstructions, renderBatchingGuidance,
} from '../ptc/teaching.js'
import type { GuidanceSurface } from '../ptc/teaching.js'
import { createProgramLatch } from '../ptc/latch.js'
import type { BatchingCategory } from '../ptc/latch.js'
import { InvocationLifetime, InvocationNotStarted } from '../lifecycle/invocations.js'
import { monitoredInvoke } from '../execution/monitored.js'
import { failure, resolveWorker } from '../execution/jobs.js'
import type { Outcome } from '../kernel/outcome.js'
import { WORKER_TIMEOUT_MS } from '../execution/protocol.js'
import { mountWorkspacePreparation } from '../workspace-preparation.js'
import { mountResultLifecycle } from '../kernel/result-lifecycle.js'
import { activationIsPtc, inspectPresentation, isPresentationProbe } from './presentation.js'
import { visibleNames } from './surface.js'
import { publicationRegistration, publicationReady } from './reentry.js'
import { retired as retiredLegacyRow } from '../settings/legacy-rows.js'
import { emitToolChange, withToolChange } from './changes.js'
import { executionToolStep, getTools, isPtcScopeSync, registerConditional, stepAdmitsDefinition, toolDefinitions, toolExecutable, toolLookup, type ToolStepLike } from '../host/tool-registry.js'
export { resolvePtcConfig } from '../config.js'
export const name = 'dsh-ops-ptc'

/** Check the current model-visible session surface before teaching a resumed agent. */
function hasCommittedBatchingLesson(agent: Agent): boolean {
  const session = agent.session as Agent['session'] & {
    deriveMessages?: () => readonly { source?: { kind?: unknown }; content?: readonly { type?: unknown; text?: unknown }[] }[]
  }
  if (typeof session.deriveMessages !== 'function') return false
  try {
    return session.deriveMessages.call(session).some(message => message.source?.kind === BATCHING_GUIDANCE_SOURCE_KIND
      && message.content?.some(block => block.type === 'text' && typeof block.text === 'string'
        && block.text.startsWith('# Batch tool calls')) === true)
  } catch {
    // A projection that cannot be read must not prevent PTC from attaching.
    return false
  }
}

/**
 * What the PTC projection can serve for one agent.
 *
 * `servable` returns `undefined` until the publisher is attached, and for any
 * agent this consumer does not own: an unknown answer must keep the official
 * tools available rather than hide them. The set contains raw API names the
 * publisher itself would admit for that agent right now.
 */
export interface PtcServability {
  servable(agent: Agent): ReadonlySet<ApiName> | undefined
  /** The publisher's own per-activation presentation predicate. */
  isPtc(activation: ToolActivationContext): Promise<boolean>
  /**
   * The pool definitions this row declared for one agent, before conditional
   * admission.
   *
   * The 0.3 registry publishes an unselected pool API only through a conditional
   * inclusion, so both `tools.registered()` and a captured `ToolStep` hide it
   * until the model selects it. A host that dispatches a declared definition
   * while ignoring `when` (#934 shape) still reaches the projection's own
   * deferred-selection answer, and this read names exactly those definitions.
   * @param agent - the agent whose declarations are read.
   * @returns the declared definitions, empty until the row attached for that agent.
   */
  declared(agent: Agent): readonly ToolDefinition[]
}

interface Entry {
  agent: Agent
  ctx?: Context
  fiber?: Fiber
  ready: Promise<void>
  calls: InvocationLifetime
  selected: Set<ApiName>
  pending: Set<ApiName>
  definitions: Map<string, ToolDefinition>
  disposers: (() => void)[]
  /** Whether the one-time lesson was committed to this agent's durable history. */
  taught: boolean
  nativeGuidanceRevision?: number
  /** Identity of the lesson message awaiting the host's durable commit. */
  lessonId?: string
  /** Render at delivery because the executor and sandbox may change between steps. */
  queuedGuidance: Array<{ category: BatchingCategory; scopedText?: string }>
  /** Host turn the delivery window belongs to; stale notices are dropped. */
  guidanceTurn: number
  files: Map<FileToolName | 'result', { lease: PublicationLease; revoke?: () => void; dispatch: ToolDefinition['execute']; granted?: { entitled: boolean; selected: boolean; config: object } }>
  index?: readonly IndexedTool[]
  groups?: readonly IndexedGroup[]
  pendingIndex: Set<string>
  selectedIndex: Set<string>
  turn?: { id: number; user: boolean; used: Set<string> }
  indexDisposers: Map<string, () => void>
  /** Names observed in this scope before OPS masked them. Never seeded from catalog data. */
  knownHosts?: Set<string>
  inherited?: ReadonlySet<string>
  /** Host-visible definition descriptions captured in the same pre-lock probe. */
  hostDefinitions?: ReadonlyMap<string, string>

  surface?: SurfaceLock
}
/** Consumer routing controls; invocation authority always remains host-owned. */
export interface PtcGate {
  guidance?: boolean
  resident?: boolean
  dynamic?: boolean
  /** Replace the SDK loader with the JSON tool directory and exact-name discovery. */
  directory?: boolean
  /** Deliver the one-time lesson and program-shape notices as user messages. */
  batching?: boolean
  /** Emit one structured line per delivered notice; observation only, never context. */
  telemetry?: boolean
  allows(agent: Agent): boolean
  watch?(notify: () => void): () => void
}
export function apply(root: Context, rawConfig: unknown, gate: PtcGate = { allows: () => true }): void {
  if (!retiredLegacyRow(root, 'ptc')) mountPtc(root, rawConfig, gate)
}
export function mountPtc(root: Context, rawConfig: unknown, gate: PtcGate = { allows: () => true }): PtcServability {
  const config = resolvePtcConfig(rawConfig)
  // The accessor is synchronous while attachment is asynchronous; every answer
  // before the publisher owns the agent is "unknown", which keeps official tools.
  let servable: ((agent: Agent) => ReadonlySet<ApiName> | undefined) | undefined
  let presentation: ((activation: ToolActivationContext) => Promise<boolean>) | undefined
  let declared: ((agent: Agent) => readonly ToolDefinition[]) | undefined
  let file: string
  try { file = resolveWorker(config) } catch (error) {
    if (config.required) throw error
    root.logger.warn(`dsh-ops: ${String(error)}`)
    return { servable: () => undefined, isPtc: async () => false, declared: () => [] }
  }
  mountWorkspacePreparation(root)
  root.inject(['tools', 'systemPrompt', 'sandboxPolicy', 'subprocess'], async ctx => {
    const tools = ctx.get('tools')!, prompt = ctx.get('systemPrompt')!
    mountResultLifecycle(ctx)
    const entries = new Map<Agent, Entry>(), retired = new WeakSet<Agent>()
    let stopped = false
    let presentationRevision = 0
    ctx.on('system-prompt/change', () => { ++presentationRevision }, { global: true })
    let ownership: Awaited<ReturnType<typeof ownPtcScopes>> | undefined
    // D3 (#987, #979 §2): an explicit full tier carries the whole permitted
    // allowedTools pool — plus `result`, the D1 sign-off item 1 decision, so a ref
    // spilled this step never dead-ends (#979 §3; the unified acceptance rule
    // also needs it: on-demand can always load `result`) — in the first round,
    // with no loader. The bundle gate has already pressed an incompatible row
    // back to on-demand (effectiveMode, sign-off item 2); the row-level
    // dynamicTools keeps its loader-only meaning, so a full row that also turns
    // the loader off keeps its explicit tier. D4 (#988) moved this derivation into
    // src/ptc/disclosure.ts so the diagnostics read the same plan instead of
    // guessing expected names.
    const plan = disclosurePlan(config, gate.resident !== false, gate.dynamic !== false)
    // The bundled directory describes OPS executors, not inherited host bindings.
    // Leave profile tools to the host unless a custom directory was explicitly set.
    // Check the configured path, not the parsed contents: an unreadable or malformed
    // custom catalog must not accidentally expose previously restricted tools.
    const catalog = gate.directory === true && gate.dynamic !== false
    let lockProfile = catalog && config.toolIndexFile !== undefined
    const full = plan.full
    // OPS PTC has a stable SDK baseline even when its optional directory is off.
    // Explicit residentTools:false retains the directory-only contract.
    const baseline = gate.directory === true && gate.resident !== false
    const extras = new Set<ApiName>(['grep', 'glob', 'read_files', 'edit_file', 'write_file', 'stat', 'remove'])
    const resident = new Set<ApiName>(catalog ? [] : plan.firstRound)
    if (baseline) {
      for (const api of [...PTC_RESIDENT_TOOLS, ...config.alwaysLoaded, 'result' as const]) resident.add(api)
      for (const api of config.allowedTools) if (full || extras.has(api)) resident.add(api)
    }
    const pool = new Set<ApiName>(catalog
      ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, 'result', ...resident]
      : baseline ? resident : plan.pool)
    // A user catalog is untrusted disk input. Before this fallback existed, a
    // malformed, oversized or symlinked user catalog threw here: the host still
    // resolved the mount but published no tools at all, so the whole ops-ptc row
    // vanished with no visible error (measured: zero tools, empty guidance).
    // Degrading to the bundled catalog keeps PTC usable and records the cause once
    // per mount; only the user document can degrade — a broken package still throws.
    const toolIndex = catalog ? loadToolIndex({ userFile: config.toolIndexFile,
      onUserError: reason => ctx.logger.warn('dsh-ops: user tool catalog ignored (' + reason + '); using the bundled catalog') }) : undefined
    // Keep bundled IDs reserved at parse time, but never advertise or re-mount
    // a binding that is already resident, including a user alias for it.
    // Pin by exact target, not the catalog alias: editing a JSON id must not transfer visibility.
    const pins = new Set(gate.resident === false ? [] : config.pinnedHostTools)
    const pinned = (item: IndexedTool) => item.kind === 'host' && pins.has(item.executor)
    const ignored = config.ignoredHostTools ?? []
    const isIgnored = (target: string): boolean => matchesHostPrefix(target, ignored)
    const pinnedListed = (item: IndexedTool): boolean => pinned(item) && !isIgnored(item.executor)
    let pinnedEntries = toolIndex?.entries.filter(pinnedListed)
    const extra = (item: IndexedTool) => item.kind === 'host' ? !pinned(item) && !isIgnored(item.executor) : !resident.has(item.executor as ApiName)
    let directoryEntries = toolIndex?.entries.filter(extra)
    let directoryGroups: readonly IndexedGroup[] = toolIndex?.groups ?? []
    const owns = (agent: Agent): boolean => !stopped && gate.allows(agent) && Boolean(ownership?.owns(agent))
    // One predicate for "may this agent call it": the guidance surface and the tool
    // registration must never disagree about a read-only policy.
    const reachable = (mode: string | undefined, api: ApiName): boolean =>
      mode !== 'read-only' || !capability(api)?.mutates
    const permitted = (agent: Agent, api: ApiName | 'load_sdk' | 'discover_tool' | 'tool_info'): boolean => {
      if (!owns(agent) || !ctx.get('ptcRuntime') || !ctx.get('subprocess')) return false
      const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
      return policy !== undefined && ['read-only', 'workspace-write', 'danger-full-access'].includes(policy.mode)
        && (api === 'load_sdk' || api === 'discover_tool' || api === 'tool_info' || api === 'result' || reachable(policy.mode, api))
    }
    /**
     * One admission predicate for the JSON directory.
     *
     * An indexed entry is listable only when its executor is in this scope's pool
     * and the current sandbox authority permits it. Discovery search results,
     * exact-id selection, index mounting and the system-prompt directory used to
     * compute this separately, which let a read-only prompt advertise write/remove:
     * the model would select one and lose a whole round trip to POLICY_DENIED.
     * Keeping one predicate means those four surfaces cannot disagree again.
     */
    const indexable = (agent: Agent, item: IndexedTool): boolean => item.kind === 'host' ? !isIgnored(item.executor) &&
      // The snapshot is the host-visible view before OPS's own lock: a host-revoked
      // or conditionally hidden tool is absent here even when it was known earlier.
      entries.get(agent)?.hostDefinitions?.has(item.executor) === true
      : pool.has(item.executor as ApiName) && permitted(agent, item.executor as ApiName)
    const loadable = catalog ? [...pool] : plan.loadable
    const allowedApis = (agent: Agent): ApiName[] => gate.dynamic === false ? [] : loadable.filter(api => permitted(agent, api))
    const selected = (entry: Entry, api: ApiName | 'load_sdk' | 'discover_tool' | 'tool_info'): boolean => api === 'discover_tool' || api === 'tool_info'
      ? catalog && gate.dynamic !== false : api === 'load_sdk' ? plan.loader && !catalog : resident.has(api) || entry.selected.has(api)
    const catalogView = (entry: Entry): CatalogAgentView => ({ agent: entry.agent, tools,
      entries: entry.index ?? [], groups: entry.groups ?? [], pins, ignored, hostDefinitions: entry.hostDefinitions })
    const groupMembers = (entry: Entry, group: IndexedGroup) => currentGroupMembers(catalogView(entry), group)
    const pinnedTargets = (agent: Agent): string[] => {
      const entry = entries.get(agent)
      const flat = new Set((pinnedEntries ?? []).map(item => item.executor))
      return [...pins].filter(target => !isIgnored(target) && (flat.has(target)
          || (entry?.groups ?? []).some(group => group.prefixes.some(prefix => target.startsWith(prefix))))
        && entry?.hostDefinitions?.has(target) === true)
    }
    const mountIndexEntry = (entry: Entry, id: string): void => {
      const item = entry.index?.find(candidate => candidate.id === id)
      if (!item && id.startsWith('@')) {
        const selection = resolveGroupSelection(entry.groups ?? [], id)
        const member = selection ? groupMembers(entry, selection.group).find(candidate => candidate.target === selection.target) : undefined
        if (!selection || !member || !entry.ctx || !owns(entry.agent)) return
        entry.indexDisposers.set(id, () => {
          entry.selectedIndex.delete(id)
          entry.surface?.refresh()
        })
        entry.surface?.refresh()
        return
      }
      if (!item || !entry.ctx || !owns(entry.agent) || !indexable(entry.agent, item)) return
      if (item.kind === 'host') {
        // The host tool already exists in the scope; mounting it means lifting the
        // surface lock for its name so the next model step publishes its real
        // schema. Nothing is accumulated here: the keep list is derived from the
        // committed selections, so two ids that name the same target cannot cancel
        // each other out when one of them is withdrawn.
        entry.indexDisposers.set(item.id, () => {
          entry.selectedIndex.delete(item.id)
          entry.surface?.refresh()
        })
        entry.surface?.refresh()
        return
      }
      const executor = entry.definitions.get(publicToolName(item.executor))
      if (!executor) return
      entry.selected.add(item.executor as ApiName)
      entry.indexDisposers.set(item.id, () => {
        entry.selectedIndex.delete(item.id)
        // An executor may also be selected through another surviving alias.
        if (entry.index?.some(other => other.kind === 'executor' && other.executor === item.executor && entry.selectedIndex.has(other.id))) return
        entry.selected.delete(item.executor as ApiName)
        rotateFiles(entry)
      })
      rotateFiles(entry)
    }
    const syncIndexTools = (entry: Entry): void => {
      for (const [id, dispose] of entry.indexDisposers) if (!entry.selectedIndex.has(id)) { dispose(); entry.indexDisposers.delete(id) }
      for (const id of entry.selectedIndex) if (!entry.indexDisposers.has(id)) mountIndexEntry(entry, id)
    }
    const isPtc = async (agent: Agent, signal?: AbortSignal): Promise<boolean> => {
      const assembly = await inspectPresentation(prompt, agent, signal, undefined, tools)
      return assembly.tools.length === 1 && assembly.tools[0]?.name === 'run_code'
        && assembly.sections.some(section => section.name === 'tools:ptc-only' && Boolean(section.text.trim()))
    }
    // Answer from the publisher's own pool instead of a host-side lookup: the
    // official file APIs this projection replaces are SDK bindings, so a host
    // `tools.get` cannot prove reachability. `selected` is deliberately absent:
    // hiding must not depend on whether the model already loaded the SDK.
    servable = (agent: Agent): ReadonlySet<ApiName> | undefined => {
      if (!owns(agent)) return undefined
      const names = new Set<ApiName>()
      const allowed = new Set(allowedApis(agent))
      for (const api of pool) {
        if (permitted(agent, api) && (resident.has(api) || allowed.has(api))) names.add(api)
      }
      return names
    }
    presentation = activation => activationIsPtc(prompt, activation, tools)
    declared = (agent: Agent): readonly ToolDefinition[] => {
      const entry = entries.get(agent)
      return entry === undefined ? [] : [...entry.definitions.values()]
    }
    // One latch for the program-shape trigger. It observes the root run_code program,
    // which is the only place the whole step is visible.
    // What this scope publishes decides which guidance text is truthful, and the answer
    // is per agent: a read-only policy removes the mutating calls even when the row names
    // them. Ownership and runtime availability are checked separately, so teaching never
    // depends on mount order.
    const surfaceFor = (agent: Agent): GuidanceSurface => {
      const mode = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })?.mode
      return {
        loader: plan.loader && !catalog,
        resident: [
          ...[...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api)),
          ...(catalog ? [publicToolName('discover_tool'), publicToolName('tool_info')] : []),
        ],
        loadable: catalog ? [] : allowedApis(agent).map(api => publicToolName(api)),
        sandbox: mode,
        outputMode: outputModeFromInstructions(ctx.get('ptcRuntime')?.executionInstructions ?? ''),
      }
    }
    const scopedRules = gate.directory === true && gate.batching === true && gate.guidance !== false
    const shapeLatch = createProgramLatch(surfaceFor, scopedRules)

    /** Point a declared-but-unselected pool API at the loader; undefined when loading cannot help (#968). */
    const deferredRejection = (entry: Entry, api: ApiName): Outcome<never> | undefined => {
      if (gate.dynamic === false || !loadable.includes(api) || !permitted(entry.agent, api) || selected(entry, api)) return undefined
      return { status: 'error', error: {
        code: 'SDK_NOT_LOADED', effectState: 'none', retry: 'never',
        message: `API '${api}' is in this scope's allowed pool but is not loaded into the typed SDK yet; no action was executed. Call ${publicToolName('load_sdk')} with tools:["${api}"] and use it on the next model step.`,
        nextAction: `Call ${publicToolName('load_sdk')} with tools:["${api}"] and use the API on the next model step; retrying this call without loading fails the same way.`,
      } }
    }
    const execute = (entry: Entry, api: ApiName | 'load_sdk' | 'discover_tool' | 'tool_info'): ToolDefinition['execute'] => async (args, exec) => {
      // The public assembly may finish after its executor sections changed.
      // Refuse that stale verdict rather than dispatching under the old text.
      const revision = presentationRevision
      const stepOrSet = executionToolStep(exec)
      const current = () => entries.get(entry.agent) === entry && exec.agent === entry.agent && !exec.signal.aborted
        && revision === presentationRevision && permitted(entry.agent, api) && selected(entry, api)
        && (capability(api)?.component === 'file'
          || stepAdmitsDefinition(tools, publicToolName(api), entry.agent, stepOrSet, entry.definitions.get(publicToolName(api))))
      // P5 (#997): a refusal is one of four verdicts — usable never lands here;
      // loadable points at the loader only when one exists; permission-forbidden
      // never suggests loading; and an admission that existed and was withdrawn
      // answers as revoked, distinct from all of the above.
      const refusal = (ptc: boolean): ReturnType<typeof failure> | Outcome<never> => {
        if (entries.get(entry.agent) !== entry) {
          return failure('POLICY_DENIED', 'This PTC scope has been withdrawn; the retained admission is revoked. No action executed.')
        }
        if (exec.agent !== entry.agent || exec.signal.aborted
          || (capability(api)?.component !== 'file'
            && !stepAdmitsDefinition(tools, publicToolName(api), entry.agent, stepOrSet, entry.definitions.get(publicToolName(api))))) {
          return failure('POLICY_DENIED', 'This API must be admitted for the calling PTC scope; no action executed.')
        }
        if (!ptc || revision !== presentationRevision) {
          return failure('POLICY_DENIED', 'The PTC presentation of this scope has been withdrawn; the retained admission is revoked. No action executed.')
        }
        if (!permitted(entry.agent, api)) {
          const wasUsable = api !== 'load_sdk' && api !== 'discover_tool' && api !== 'tool_info' && (resident.has(api) || entry.selected.has(api))
          return failure('POLICY_DENIED', wasUsable
            ? 'This API was admitted for the calling PTC scope, but the sandbox policy has since withdrawn its permission; the admission is revoked. No action executed.'
            : 'The current sandbox policy does not permit this API for the calling PTC scope; no action executed.')
        }
        if (!selected(entry, api)) {
          // A declared-but-unselected pool API points at the loader with an executable
          // next step (#968); every other admission failure keeps the P5 refusal text.
          const deferred = api === 'load_sdk' || api === 'discover_tool' || api === 'tool_info' || full || catalog ? undefined : deferredRejection(entry, api)
          if (deferred !== undefined) return deferred
          return api !== 'load_sdk' && api !== 'discover_tool' && api !== 'tool_info' && gate.dynamic !== false && !full && !catalog
            ? failure('SDK_NOT_LOADED', `This API (${String(api)}) is not loaded for the current step. Call tools.${publicToolName('load_sdk')} with its raw name; the selection takes effect on the next model step.`)
            : failure('POLICY_DENIED', 'This API is not admitted for the current step and no loader can select it; no action executed.')
        }
        return failure('POLICY_DENIED', 'This API must be admitted for the calling PTC scope; no action executed.')
      }
      const ptc = await isPtc(entry.agent, exec.signal).catch(() => false)
      if (!current() || !ptc || !current()) return refusal(ptc)
      if (api === 'discover_tool') {
        if (!catalog || !entry.index) return failure('EXECUTOR_UNAVAILABLE', 'The PTC tool index is unavailable.')
        const query = requestedIndexQuery(args)
        if (!query) return failure('INVALID_ARGUMENT', 'Provide search terms, an exact indexed tool id, a group id, or a @group-id/target member key.')
        const teamRefusal = (target: string) => {
          if (!/^team_task_(create|get|list|update)$/u.test(target)) return undefined
          const teams = service<{ isEnabled(agent: Agent): boolean }>(ctx, 'agentTeams')
          if (!teams) return undefined
          try { return teams.isEnabled(entry.agent) ? undefined : failure('POLICY_DENIED',
            'Team mode is off. Enable Team in the root session before using this task board tool.') }
          catch { return failure('POLICY_DENIED', 'Team access is unavailable in this session.') }
        }
        return executeCatalogDiscovery({
          view: catalogView(entry), indexable: item => indexable(entry.agent, item),
          selectedIndex: entry.selectedIndex, pendingIndex: entry.pendingIndex,
          hasDefinition: name => entry.definitions.has(name), publicName: publicToolName, stepOrSet, teamRefusal,
          toolAdmitted: target => {
            try {
              const definition = toolLookup(tools, target, entry.agent)
              return stepAdmitsDefinition(tools, target, entry.agent, stepOrSet, definition)
            } catch { return false }
          },
        }, query)
      }
      if (api === 'tool_info') {
        if (!catalog || !entry.index) return failure('EXECUTOR_UNAVAILABLE', 'The PTC tool index is unavailable.')
        const id = requestedToolInfoId(args)
        if (id === undefined) return failure('INVALID_ARGUMENT', 'Provide one exact indexed tool id, group id, or @group-id/target member key.')
        return executeCatalogToolInfo({
          view: catalogView(entry), indexable: item => indexable(entry.agent, item), publicName: publicToolName,
          executorDefinition: name => entry.definitions.get(name),
          publishedExecutorDescription: name => (toolLookup(tools, name, entry.agent) ?? publishedDefinition(ctx, entry.agent, name))?.description,
        }, id)
      }
      if (api === 'load_sdk') {
        // Validate against the configured pool, then split permission refusals from
        // pool refusals: a mutating API under read-only is inside its pool yet
        // forbidden, and reloading cannot change that permission (#997).
        const requested = requestedApis(args, gate.dynamic === false ? [] : loadable)
        if (typeof requested === 'string') return failure('INVALID_ARGUMENT', requested)
        const forbidden = requested.filter(name => !permitted(entry.agent, name))
        if (forbidden.length) return failure('POLICY_DENIED',
          'The current sandbox policy does not permit ' + forbidden.join(', ') + ' for the calling PTC scope; no action executed.')
        for (const name of requested) entry.pending.add(name)
        return { status: 'completed', tools: requested, nextTurn: true }
      }
      try {
        const result = await entry.calls.run(exec.signal, (_signal, controller) => monitoredInvoke(ctx, file, api, args, exec as ToolRunContext, controller, config), undefined, WORKER_TIMEOUT_MS)
        // Shared file APIs are monitored by the wrapped dispatch the lease
        // grants; this publication branch only sees non-shared APIs.

        return result
      } catch (error) {
        if (error instanceof InvocationNotStarted) return failure('ABORTED', error.message)
        return failure('RESULT_UNKNOWN', 'Invocation did not settle; inspect postconditions before retrying.', 'unknown')
      }
    }
    const rotateFiles = (entry: Entry): void => {
      for (const [api, file] of entry.files) {
        const selection = selected(entry, api), entitled = permitted(entry.agent, api) && selection
        if (file.granted?.entitled === entitled && file.granted.selected === selection && file.granted.config === config) continue
        const revoke = file.revoke
        file.revoke = undefined; file.granted = undefined
        revoke?.()
        file.revoke = file.lease.grant({ consumer: entry, agent: entry.agent, token: {},
          entitled,
          presentSync: activationScope => activationScope === entry.agent && permitted(entry.agent, api)
            && selected(entry, api) && isPtcScopeSync(tools, activationScope) === true,
          dispatch: file.dispatch,
          deferred: () => catalog ? undefined : deferredRejection(entry, api),
        })
        file.granted = { entitled, selected: selection, config }
      }
    }
    // The settings service and the PTC row are sibling plugins on this Cordis root.
    // Re-read through the mounting validator, never from an event-supplied document.
    if (catalog) ctx.on('dsh-ops/catalog-saved', absolute => {
      const userFile = config.toolIndexFile ?? DEFAULT_CATALOG_FILE
      if (stopped || catalogEventPath(path.resolve(dshHome(), userFile)) !== absolute) return
      const loaded = loadToolIndex({ userFile })
      const items = loaded.entries
      const next = items.filter(extra)
      const nextGroups = loaded.groups
      const byId = new Map(next.map(item => [item.id, item]))
      const stable = new Set(directoryEntries?.filter(item => {
        const current = byId.get(item.id)
        return current?.kind === item.kind && current.executor === item.executor
      }).map(item => item.id))
      // Publish the snapshot to future and current agents before refreshing any
      // restriction. A restriction change can synchronously trigger another lookup.
      lockProfile = true
      pinnedEntries = items.filter(pinnedListed)
      directoryEntries = next
      directoryGroups = nextGroups
      for (const entry of entries.values()) {
        for (const id of entry.pendingIndex) if (!id.startsWith('@') && !stable.has(id)) entry.pendingIndex.delete(id)
        for (const id of entry.selectedIndex) if (!id.startsWith('@') && !stable.has(id)) entry.selectedIndex.delete(id)
        const view: CatalogAgentView = { ...catalogView(entry), entries: next, groups: nextGroups }
        for (const id of [...entry.pendingIndex, ...entry.selectedIndex]) {
          if (!id.startsWith('@')) continue
          const selection = resolveGroupSelection(nextGroups, id)
          const available = selection !== undefined && currentGroupMembers(view, selection.group).some(member => member.target === selection.target)
          if (!available) { entry.pendingIndex.delete(id); entry.selectedIndex.delete(id) }
        }
        entry.groups = nextGroups
        entry.index = next
      }
      for (const entry of entries.values()) {
        syncIndexTools(entry)
        entry.surface?.refresh()
      }
      if (entries.size) withToolChange([...entries.keys()], () => emitToolChange(ctx))
    })
    const clear = (entry: Entry): void => {
      const errors: unknown[] = []
      const attempt = (action: () => void) => { try { action() } catch (error) { errors.push(error) } }
      entry.pending.clear(); entry.selected.clear(); entry.pendingIndex.clear(); entry.selectedIndex.clear()
      attempt(() => entry.surface?.dispose())
      attempt(() => entry.calls.cancel('PTC ownership withdrawn'))
      for (const dispose of entry.indexDisposers.values()) attempt(dispose)
      entry.indexDisposers.clear()
      for (const dispose of entry.disposers.splice(0)) attempt(dispose)
      for (const file of entry.files.values()) attempt(() => file.lease.dispose())
      entry.files.clear()
      entry.definitions.clear()
      if (errors.length) throw new AggregateError(errors, 'PTC entry cleanup failed')
    }
    // A late MCP registration is visible through the old mask only until this refresh.
    // Remember it even if the operator will catalog it in a later batch. Inherited
    // names include host-denied tools: only the scoped view can establish visibility.
    const trackHosts = (entry: Entry, inherited: ReadonlySet<string>, probe: boolean): void => {
      const previous = entry.inherited
      const known = entry.knownHosts ??= new Set<string>()
      if (previous) {
        const removed = new Set([...previous].filter(name => !inherited.has(name)))
        if (removed.size) {
          for (const name of removed) known.delete(name)
          // Neither pending nor active selections transfer to a replacement registration.
          for (const item of entry.index ?? []) if (item.kind === 'host' && removed.has(item.executor)) {
            entry.pendingIndex.delete(item.id)
            entry.selectedIndex.delete(item.id)
            entry.indexDisposers.delete(item.id)
          }
          for (const id of [...entry.pendingIndex, ...entry.selectedIndex]) {
            if (!id.startsWith('@')) continue
            const selection = resolveGroupSelection(entry.groups ?? [], id)
            if (selection && removed.has(selection.target)) {
              entry.pendingIndex.delete(id); entry.selectedIndex.delete(id); entry.indexDisposers.delete(id)
            }
          }
        }
        if (inherited.size === previous.size - removed.size) {
          if (removed.size) entry.inherited = new Set(inherited)
        } else {
          entry.inherited = new Set(inherited)
          try {
            for (const name of visibleNames(tools, entry.agent)) {
              if (name !== 'run_code' && inherited.has(name) && !previous.has(name)) known.add(name)
            }
          } catch { ctx.logger.warn('dsh-ops: could not verify new profile tools; keeping them locked') }
        }
      } else {
        entry.inherited = new Set(inherited)
        try {
          for (const name of visibleNames(tools, entry.agent)) if (name !== 'run_code') known.add(name)
        } catch { ctx.logger.warn('dsh-ops: could not verify new profile tools; keeping them locked') }
      }
      if (!probe) return
      let definitions: readonly ToolDefinition[]
      try { definitions = toolDefinitions(tools, entry.agent) }
      catch { ctx.logger.warn('dsh-ops: could not verify profile tools; keeping the previous host snapshot'); return }
      const next = new Map<string, string>()
      for (const definition of definitions) {
        if (definition.name === 'run_code') continue
        next.set(definition.name, typeof definition.description === 'string' ? definition.description : definition.name)
      }
      const visibleRemoved = new Set([...entry.hostDefinitions?.keys() ?? []].filter(name => !next.has(name)))
      entry.hostDefinitions = next
      if (visibleRemoved.size) {
        for (const item of entry.index ?? []) if (item.kind === 'host' && visibleRemoved.has(item.executor)) {
          entry.pendingIndex.delete(item.id)
          entry.selectedIndex.delete(item.id)
          entry.indexDisposers.delete(item.id)
        }
        for (const id of [...entry.pendingIndex, ...entry.selectedIndex]) {
          if (!id.startsWith('@')) continue
          const selection = resolveGroupSelection(entry.groups ?? [], id)
          if (selection && visibleRemoved.has(selection.target)) {
            entry.pendingIndex.delete(id); entry.selectedIndex.delete(id); entry.indexDisposers.delete(id)
          }
        }
      }
    }
    const attach = (agent: Agent): Promise<void> => {
      if (stopped || retired.has(agent) || !agent.ctx || !owns(agent)) return Promise.resolve()
      const existing = entries.get(agent)
      if (existing) return existing.ready
      const entry: Entry = { agent, ready: Promise.resolve(), calls: new InvocationLifetime(), selected: new Set(), pending: new Set(), pendingIndex: new Set(), selectedIndex: new Set(), indexDisposers: new Map(), index: directoryEntries, groups: directoryGroups, definitions: new Map(), disposers: [], taught: gate.batching === true && hasCommittedBatchingLesson(agent), queuedGuidance: [], guidanceTurn: -1, files: new Map() }
      entries.set(agent, entry); ownership?.track(agent)
      entry.ready = Promise.resolve().then(async () => {
        if (!owns(agent) || entries.get(agent) !== entry) return
        entry.fiber = agent.ctx!.plugin({ inject: ['tools'], apply(scoped) { entry.ctx = scoped } })
        await entry.fiber
        if (!owns(agent) || entries.get(agent) !== entry || !entry.ctx) return
        // Count dispatched bindings, including nested PTC calls, never mentions in code.
        entry.disposers.push(agent.ctx!.on('tools/post-execute', async (exec, _result, next) => {
          if (exec.agent === agent) entry.turn?.used.add(exec.name)
          return next()
        }))
        // A new host turn starts a fresh repeated-write window. This listener is
        // agent-scoped and unwinds with the entry's other disposers.
        if (gate.batching === true) {
          // Deliver the one-time lesson and every corrective notice as user-role
          // text on the pre-step batch: `role: 'user'` with no plugin envelope, so
          // the model reads it as the instruction that governs the task. The source
          // kind is the plugin's own, never `user`, so the client files the injection
          // under its producer instead of drawing a user bubble.
          entry.disposers.push(agent.ctx!.on('agent/pre-step', async (payload, next) => {
            if (payload.agent === agent) shapeLatch.noteTurn(agent, payload.turn)
            const decision = await next()
            if (payload.agent !== agent || decision.kind !== 'enter' || payload.signal.aborted) return decision
            if (stopped || entries.get(agent) !== entry || !entry.ctx) return decision
            // A new host turn opens a fresh delivery window: a notice queued by an
            // aborted step must not surface in a later turn.
            if (entry.guidanceTurn !== payload.turn) {
              entry.guidanceTurn = payload.turn
              entry.queuedGuidance.length = 0
            }
            if ((scopedRules || entry.taught) && entry.queuedGuidance.length === 0) return decision
            // Keep notices queued until this turn presents a surface that can use them.
            const revision = presentationRevision
            if (entry.nativeGuidanceRevision === revision) return decision
            const ptc = await isPtc(agent, payload.signal).catch(() => undefined)
            if (payload.signal.aborted || stopped || entries.get(agent) !== entry
              || presentationRevision !== revision) return decision
            if (ptc === false) entry.nativeGuidanceRevision = revision
            if (!ptc) return decision
            const queuedNotices = entry.queuedGuidance.splice(0)
            let lesson: string | undefined
            // Teach once, before the model's first request: the lesson rides the
            // user's own accepted batch, so the model reads it as the instruction
            // that governs the task instead of a tool result it can ignore.
            if (!scopedRules && !entry.taught) {
              try {
                // Match the lesson and its examples to the published tools.
                const rendered = renderBatchingGuidance(loadBatchingGuidance(), surfaceFor(agent))
                if (rendered.length > 0) lesson = rendered
              } catch (error) {
                // A delivery failure is an optimisation loss, never a turn failure.
                ctx.logger.warn('dsh-ops: batching lesson rendering failed: ' + String(error))
              }
            }
            if (lesson === undefined && queuedNotices.length === 0) return decision
            try {
              const createUserMessage = await loadUserMessage()
              if (stopped || entries.get(agent) !== entry) return decision
              const messages = [
                ...(lesson === undefined ? [] : [createUserMessage({
                  source: {
                    kind: BATCHING_GUIDANCE_SOURCE_KIND,
                    contributor: BATCHING_GUIDANCE_ID,
                    revision: BATCHING_GUIDANCE_REVISION,
                    turn: payload.turn,
                    step: payload.step,
                  },
                  content: [{ type: 'text', text: lesson }],
                })]),
                ...queuedNotices.map(({ category, scopedText }) => createUserMessage({
                  source: {
                    kind: BATCHING_NOTICE_SOURCE_KIND,
                    contributor: BATCHING_NOTICE_ID,
                    revision: BATCHING_GUIDANCE_REVISION,
                    turn: payload.turn,
                    step: payload.step,
                  },
                  content: [{ type: 'text', text: scopedText ?? noticeText(category, surfaceFor(agent)) }],
                })),
              ]
              // Count the lesson as taught only once the host commits that exact
              // message: the session/event latch below observes the durable commit, so
              // a rejected or cancelled batch teaches again on the next accepted batch.
              if (lesson !== undefined) entry.lessonId = messages[0]!.id
              return { ...decision, messages: [...decision.messages, ...messages] }
            } catch (error) {
              // A delivery failure is an optimisation loss, never a turn failure.
              ctx.logger.warn('dsh-ops: batching guidance delivery failed: ' + String(error))
              return decision
            }
          }))
          // The program-shape trigger observes the ROOT run_code call: only there is
          // the whole program text visible. Nested tools.ops_* calls carry a parent
          // token, and their arguments say nothing about the shape of the step.
          entry.disposers.push(agent.ctx!.on('tools/post-execute', async (exec, _result, next) => {
            const decision = await next()
            if (decision.kind !== 'accept') return decision
            if (exec.agent !== agent || exec.name !== 'run_code' || exec.parent !== undefined) return decision
            if (exec.signal.aborted) return decision
            const code = (exec.arguments as { code?: unknown } | undefined)?.code
            try {
              // Queue the corrective notice for the next pre-step, where it is
              // delivered as user-role text; the tool result keeps its own value,
              // content and contexts untouched.
              const notice = shapeLatch.observe(agent, code)
              if (notice !== undefined) {
                // OPS-PTC's short reminder names no bindings. Re-render only the policy-dependent variant.
                entry.queuedGuidance.push(scopedRules ? { category: notice.category, scopedText: notice.text } : { category: notice.category })
                // Observation only: one line, no context, no new dependency.
                if (gate.telemetry === true) {
                  const counts = shapeLatch.stats(agent)
                  ctx.logger.info('dsh-ops batching: turn=' + notice.turn + ' category=' + notice.category
                    + ' plan=' + counts.plan + ' bypass=' + counts.bypass + ' shape=' + counts.shape + ' total=' + counts.total)
                }
              }
            } catch (error) {
              // A delivery failure is an optimisation loss, never a tool failure.
              ctx.logger.warn('dsh-ops: batching notice queueing failed: ' + String(error))
            }
            return decision
          }))
        }
        const publish = (api: ApiName | 'load_sdk' | 'discover_tool' | 'tool_info', def: ToolDefinition): void => {
          entry.definitions.set(def.name, def)
          entry.disposers.push(publicationRegistration(entry.ctx!, () => registerConditional(getTools(entry.ctx!) ?? tools, def, {
            whenSync: activationScope => activationScope === agent && permitted(agent, api) && selected(entry, api)
              && isPtcScopeSync(tools, activationScope) === true,
          })))
        }
        for (const api of pool) {
          const def = definition(api, execute(entry, api))
          entry.definitions.set(def.name, def)
          if (isSharedFileApi(api) || capability(api)?.component === 'file') {
            const lease = isSharedFileApi(api)
              ? await acquireSharedFile(agent, api, { workerPath: file, required: true })
              : await acquirePtcFile(agent, api as FileToolName)
            // Ownership may change while the source starts. Never continue into
            // non-file publication using a superseded entry's disposed context.
            if (!owns(agent) || entries.get(agent) !== entry) { lease.dispose(); return }
            entry.files.set(api as FileToolName | 'result', { lease, dispatch: def.execute })
          } else {
            if (!owns(agent) || entries.get(agent) !== entry) return
            publish(api, def)
          }
        }
        if (!owns(agent) || entries.get(agent) !== entry) return
        rotateFiles(entry)
        // Only explicit catalogs restrict third-party tools.
        if (catalog || baseline) {
          entry.surface = mountSurfaceLock(agent, (_inherited, probe) => {
            if (lockProfile || catalog) trackHosts(entry, _inherited, probe)
            return [
              ...entry.definitions.keys(),
              ...pinnedTargets(agent),
              ...(entry.index ?? []).filter(item => item.kind === 'host' && entry.selectedIndex.has(item.id))
                .map(item => item.executor),
              ...selectedMemberTargets(entry.groups ?? [], entry.selectedIndex),
            ]
          }, message => ctx.logger.warn(message), hidden => ctx.logger.info(
            'dsh-ops: surface lock hides ' + hidden.length + ' profile tool(s): ' + hidden.join(', ')), () => lockProfile)
          entry.disposers.push(() => entry.surface?.dispose())
        }
        // An already-running agent can observe discovery as soon as it is registered.
        // Never advertise a directory before its host snapshot and mask are ready.
        if (catalog) {
          publish('discover_tool', discoveryDefinition(execute(entry, 'discover_tool')))
          publish('tool_info', toolInfoDefinition(execute(entry, 'tool_info')))
        }
        // The full tier is loader-less (#979 §2); the legacy tiers keep the loader gate.
        if (plan.loader && !catalog) publish('load_sdk', sdkDefinition(loadable, execute(entry, 'load_sdk')))
        await Promise.all([...entry.disposers.map(publicationReady), ...[...entry.files.values()].map(file => file.lease.ready())])
      }).catch(async error => {
        // Do not await ready here: this is its own rejection path. Preserve the
        // original failure for agent/created while observing teardown failures.
        try { if (entries.get(agent) === entry) await detach(agent) }
        catch { ctx.logger.warn('dsh-ops: PTC attachment cleanup failed') }
        throw error
      })
      return entry.ready
    }
    const detach = async (agent: Agent): Promise<void> => {
      const entry = entries.get(agent)
      if (!entry) return
      const errors: unknown[] = []
      const attempt = async (action: () => unknown) => { try { await action() } catch (error) { errors.push(error) } }
      entries.delete(agent)
      ownership?.forget(agent)
      shapeLatch.forget(agent)
      await attempt(() => clear(entry))
      await attempt(() => entry.calls.stop())
      await attempt(() => entry.fiber?.dispose())
      if (errors.length) throw new AggregateError(errors, 'PTC detach failed')
    }
    const refresh = (): void => {
      for (const [agent] of entries) if (!owns(agent)) void detach(agent).catch(error => ctx.logger.warn(`dsh-ops: ${String(error)}`))
      for (const agent of ctx.get('agents')?.list() ?? []) if (owns(agent)) void attach(agent).catch(error => {
        const category = error instanceof Error && error.message === 'Conflicting shared file runtime configuration'
          ? 'shared file configuration conflict' : 'publication initialization failed'
        ctx.logger.warn(`dsh-ops: background PTC attachment failed: ${category}`)
      })
    }
    // Listen from the start: the ownership join below awaits, and an Agent created
    // inside that window used to be lost — the event had no subscriber yet and the
    // row's own scan only walks `agents.list()`, which a host that announces agents
    // through `agent/created` alone (a fresh composition, a test fixture) never
    // fills. Such an Agent kept an empty first round for the whole step, which is
    // exactly the "PTC publication never becomes visible" timeout.
    const early: Agent[] = []
    ctx.on('agent/created', async ({ agent }) => {
      if (ownership === undefined) { early.push(agent); return }
      await attach(agent)
    })
    ctx.on('agent/disposed', async ({ agent }) => { retired.add(agent); await detach(agent) })
    ownership = await ownPtcScopes(ctx, refresh, gate.allows)
    ownership.refresh()
    while (early.length) {
      const agent = early.shift()!
      if (retired.has(agent)) continue
      await attach(agent).catch(error => {
        const category = error instanceof Error && error.message === 'Conflicting shared file runtime configuration'
          ? 'shared file configuration conflict' : 'publication initialization failed'
        ctx.logger.warn(`dsh-ops: background PTC attachment failed: ${category}`)
      })
    }
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const result = await next()
      const stepOrSet = executionToolStep(context)
      // Sections are evaluated before the public presentation waterfall. Shared
      // file names are callable in both executors, so they cannot select PTC text.
      const ptc = result.sections.some(section => section.name === 'tools:ptc-only' && Boolean(section.text.trim()))
      // A diagnostic assembly carries no step tool set: it reads the registration
      // surface and is never a model request, so it must not consume pending loads
      // or cancel work the way a withdrawn request would (#997).
      if (!isPresentationProbe(context) && stepOrSet) {
        const entry = entries.get(context.scope as Agent)
        if (entry && !ptc) {
          entry.pending.clear(); entry.calls.cancel('PTC presentation withdrawn')
        }
      }
      const name = ownership!.sectionName(PTC_SECTION)
      if (!result.sections.some(section => section.name === name)) return result
      if (!ptc) return { ...result, sections: result.sections.filter(section => section.name !== name) }
      // A text-only inspection cannot reconstruct a provider's captured SDK.
      // Preserve its presentation and identity until an admitted step supplies the set.
      if (!stepOrSet) return result
      const text = renderGuidance(context.scope as Agent, stepOrSet)
      const compact = owns(context.scope as Agent)
      const sections = result.sections.map(section => {
        const nextText = section.name === name ? text
          : compact && section.name === 'tools:sdk' ? compactOpsSdk(section.text) : section.text
        return nextText === section.text ? section : { ...section, text: nextText }
      })
      return sections.every((section, i) => section === result.sections[i]) ? result : { ...result, sections }
    })
    ctx.on('session/event', (session, event) => {
      if ((event as { type: string }).type === 'agent-preset/selected') { refresh(); return }
      for (const [agent, entry] of entries) if (agent.session === session) {
        // The lesson counts as taught only once the host commits the exact message
        // the pre-step delivered: a rejected or cancelled batch commits nothing, so
        // the next accepted batch teaches again instead of going silent forever.
        if (event.type === 'turn/start') {
          entry.turn = { id: event.data.turn, user: false, used: new Set() }
        } else if (event.type === 'turn/end') {
          const turn = entry.turn
          if (!turn || turn.id !== event.data.turn) continue
          entry.turn = undefined
          if (!turn.user || event.data.reason?.kind !== 'completed') continue
          const before = entry.selected.size + entry.selectedIndex.size
          for (const item of entry.index ?? []) {
            const binding = item.kind === 'host' ? item.executor : publicToolName(item.executor)
            if (!turn.used.has(binding)) entry.selectedIndex.delete(item.id)
          }
          for (const id of [...entry.selectedIndex]) {
            if (!id.startsWith('@')) continue
            const selection = resolveGroupSelection(entry.groups ?? [], id)
            if (!selection || !turn.used.has(selection.target)) entry.selectedIndex.delete(id)
          }
          if (!catalog) for (const api of entry.selected) {
            if (!turn.used.has(publicToolName(api))) entry.selected.delete(api)
          }
          if (before === entry.selected.size + entry.selectedIndex.size) continue
          syncIndexTools(entry)
          rotateFiles(entry)
          entry.surface?.refresh()
          withToolChange([agent], () => emitToolChange(ctx))
        } else if (event.type === 'user/message') {
          if (entry.turn && event.data.source?.kind === 'user') entry.turn.user = true
          if (entry.lessonId !== undefined && (event.data as { id?: unknown }).id === entry.lessonId) {
            entry.taught = true
            entry.lessonId = undefined
          }
        } else if (event.type === 'step/end') {
          let added = false
          for (const api of entry.pending) if (permitted(agent, api) && !entry.selected.has(api)) {
            entry.selected.add(api)
            added = true
          }
          entry.pending.clear()
          if (entry.pendingIndex.size) added = true
          for (const id of entry.pendingIndex) entry.selectedIndex.add(id)
          entry.pendingIndex.clear()
          syncIndexTools(entry)
          rotateFiles(entry)
          // A step boundary is when a host tool mounted by the directory has to become
          // visible: the lock is read at step resolution, so refresh before the next one.
          entry.surface?.refresh()
          // The host surfaces also have to learn that the directory changed, or a
          // provider that cached the tool list keeps the pre-step surface.
          if (added) withToolChange([agent], () => emitToolChange(ctx))
        } else if (event.type === 'sandbox/mode') {
          entry.pending.clear(); entry.pendingIndex.clear(); entry.calls.cancel('Sandbox authority changed')
          for (const [id] of entry.indexDisposers) {
            if (id.startsWith('@')) {
              const selection = resolveGroupSelection(entry.groups ?? [], id)
              if (selection && groupMembers(entry, selection.group).some(member => member.target === selection.target)) continue
              entry.indexDisposers.get(id)?.(); entry.indexDisposers.delete(id); entry.selectedIndex.delete(id)
              continue
            }
            const item = entry.index?.find(candidate => candidate.id === id)
            if (!item || !permitted(agent, item.executor as ApiName)) { entry.indexDisposers.get(id)?.(); entry.indexDisposers.delete(id); entry.selectedIndex.delete(id) }
          }
          rotateFiles(entry)
          withToolChange([agent], () => emitToolChange(ctx))
        }
      }
    })
    if (gate.watch) ctx.effect(() => gate.watch!(refresh), 'dsh-ops: PTC consumer observer')
    // Reapply the relevant restriction when late tools register.
    let handlingToolChange = false
    if (catalog || baseline) ctx.effect(() => ctx.on('tools/change', () => {
      // Our own probe release/reinstall emits tools/change synchronously; ignore
      // those nested events so one host change does not cascade through every scope.
      if (handlingToolChange) return
      handlingToolChange = true
      try { for (const [, entry] of entries) entry.surface?.hostChanged() } finally { handlingToolChange = false }
    }), 'dsh-ops: surface lock registry watch')
    const renderGuidance = (agent: Agent, stepOrSet?: ToolStepLike): string => {
      const entry = entries.get(agent)
      if (gate.guidance === false || !entry || !owns(agent)) return ''
      const callable = new Set(visibleNames(tools, agent, stepOrSet))
      const active = [...entry.definitions.keys()].some(name => callable.has(name))
      if (!active) return ''
      const canSelectRead = !entry.selectedIndex.has('read') && !entry.pendingIndex.has('read')
        && entry.index?.some(item => item.id === 'read' && item.kind !== 'host' && item.executor === 'read_files' && indexable(agent, item))
      const rules = scopedRules ? opsRules(surfaceFor(agent), callable, canSelectRead === true) : ''
      if (catalog && callable.has(publicToolName('discover_tool'))) {
        // Every admitted entry is listed — bundled and user-authored alike. The old
        // contract filtered user entries out because a user catalog is data anything
        // able to write the DSH home can influence, and a line in the authoritative
        // "### Available tools" voice on every later step is exactly what an injection
        // wants. The three gates replace that filter instead of removing it: the
        // parser admits only bounded single-line printable name and description text,
        // the values are the parsed ones rather than raw file bytes, and the render is
        // one fixed "- id: name — description" line, so the text stays data and never
        // becomes structure or an instruction. A user entry names an executor the
        // package already ships or a host tool this scope already knew (knownHosts),
        // so listing it can advertise nothing that does not exist.
        // The map is filtered through the same admission predicate as search and
        // selection, so a read-only scope never advertises a call it would refuse;
        // an entry missing from the directory was refused by admission, not by origin.
        const toolLines = entry.index?.filter(item => indexable(agent, item))
          .map(item => `- ${item.id}${item.name === item.id ? '' : ': ' + item.name} — ${item.description}`) ?? []
        const groupLines = (entry.groups ?? []).map(group => `- ${group.id}: ${group.name} — ${group.description}`)
        const directory = [...toolLines, ...groupLines].join('\n')
        return rules + 'Use current SDK bindings directly, including MCP and plugin tools. Search or select extras with tools.' + publicToolName('discover_tool')
          + ' (id:<id>, or the @group-id/target key a member search returns)' + (callable.has(publicToolName('tool_info')) ? ', inspect with tools.' + publicToolName('tool_info') : '')
          + '. Group lines fold host tools by name prefix; search a group or member tool name to reach them. Selection takes effect next step if admitted. Unused selections expire after a completed user turn. Check Outcome status before data.'
          + (directory ? '\n\n### Available tools\n' + directory : '')
      }
      const guidance = 'OPS APIs return typed Outcome values. Inspect status before data; preserve partial coverage and continuation. Process results locally in run_code and expose only needed summaries with the active PTC runtime output API. References do not grant authority.'
      const directory = callable.has(publicToolName('load_sdk')) ? renderSdkDirectory(allowedApis(agent), callable) : ''
      return rules + guidance + (directory ? '\n\n' + directory : '')
    }
    ctx.effect(() => prompt.section({ name: ownership!.sectionName(PTC_SECTION), order: 3252, interpolate: false, text: '' }), 'dsh-ops: progressive PTC guidance')
    ctx.effect(() => async () => {
      stopped = true
      const results = await Promise.allSettled([...entries.keys()].map(detach))
      const errors: unknown[] = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      try { ownership?.dispose() } catch (error) { errors.push(error) }
      if (errors.length) throw new AggregateError(errors, 'PTC lifecycle cleanup failed')
    }, 'dsh-ops: PTC lifecycle')
    await Promise.all((ctx.get('agents')?.list() ?? []).map(attach))
  })
  return {
    servable: (agent: Agent) => servable?.(agent),
    isPtc: (activation: ToolActivationContext) => presentation ? presentation(activation) : Promise.resolve(false),
    declared: (agent: Agent) => declared?.(agent) ?? [],
  }
}
