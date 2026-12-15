/** Read-only operator diagnostics for the current scope; no execution or selection side effects. */
import type { Context, Agent, ToolDefinition, ToolRunContext } from '../adapter/dsh/types.js'
import { inspectPresentation } from '../publication/presentation.js'
import { visibleNames } from '../publication/surface.js'
import { resolveWorker } from '../execution/files.js'
import { resolveShells } from '../shells.js'
import { pendingSelection } from '../discovery/observations.js'
import { providers } from '../discovery/providers.js'
import { integrationFor } from '../consumer/registry.js'
import { publicToolName } from '../policy.js'
import { disclosurePlan } from '../ptc/disclosure.js'
import { ownScopes } from '../publication/ownership.js'
import type { PublicationGate } from '../publication/types.js'
import { presetOf } from '../consumer/identity.js'
import { modeOf } from '../presets/detect.js'
import { enabledModes } from '../presets/registry.js'
import { publicationError } from '../publication/reentry.js'
import { acquire } from '../publication/registrar.js'
import type { PublicationLease } from '../publication/registrar.js'
import { runtimeVersion, type RuntimeVersion } from '../adapter/dsh/runtime-version.js'
import { buildToolStepSnapshot, getTools, isAlpha3Tools, toolDefinitions } from '../adapter/dsh/tools-compat.js'
import { loadScopes } from '../adapter/dsh/host.js'
export interface Diagnostic extends RuntimeVersion {
  preset?: string
  state: 'not-selected' | 'disabled' | 'ready' | 'degraded'
  tools: string[]
  issues: { code: string; message: string }[]
  external: { name: string; state: 'disabled' | 'unavailable' | 'active' | 'pending' | 'available' }[]
}
export { observeSelection } from '../discovery/observations.js'
export async function diagnose(ctx: Context, agent: Agent): Promise<Diagnostic> {
  const config = integrationFor(ctx, agent), mode = modeOf(ctx, agent)
  const selected = Boolean(config || mode && enabledModes(ctx).has(mode))
  const issues: Diagnostic['issues'] = []
  let names: string[] = []
  let admitted = new Map<string, import('../adapter/dsh/types.js').ToolDefinition>()
  const issue = (code: string, message: string) => { if (!issues.some(row => row.code === code)) issues.push({ code, message }) }
  try {
    const tools = getTools(ctx)
    if (!tools) throw new Error('Host tools service is unavailable')
    if (isAlpha3Tools(tools)) {
      // Admission on a registry host is the root's entry list for this scope — the
      // exact set `ToolStep.capture()` hands a model step — not the registered view:
      // a conditional registration (a replacement shadow, an unselected discovery
      // capability) is registered while unadmitted, and reading the registered view
      // here reported it as `active` in a scope that cannot call it.
      const snapshot = buildToolStepSnapshot(tools, agent)
      const definitions = snapshot === undefined ? toolDefinitions(tools, agent) : toolDefinitions(tools, agent, snapshot)
      admitted = new Map(definitions.map(definition => [definition.name, definition]))
      names = [...admitted.keys()]
    } else {
      const signal = new AbortController().signal
      const modelSelection = agent.model?.current() ?? { provider: 'diagnostic', model: 'diagnostic' }
      if (typeof tools.resolve !== 'function' || typeof tools.definitions !== 'function') {
        throw new Error('Legacy tools admission API is unavailable')
      }
      const toolSet = await tools.resolve({ agent, modelSelection, signal })
      try {
        const definitions = tools.definitions(agent, toolSet)
        admitted = new Map(definitions.map(definition => [definition.name, definition]))
        names = [...admitted.keys()]
      } finally { toolSet.dispose() }
    }
  } catch (error) { issue('ADMISSION_UNAVAILABLE', `Tool admission failed: ${String(error)}`) }
  if (selected && config?.enabled !== false) {
    for (const service of ['tools', 'systemPrompt']) if (!ctx.get(service as 'tools')) issue('HOST_SERVICE_UNAVAILABLE', `Required host service ${service} is unavailable; enable it and reload the component.`)
    const builtins = Boolean(config ? config.files || config.presentation === 'native' && (config.native.allowedTools.length || config.native.alwaysLoaded.length)
      : mode && enabledModes(ctx).has(mode) && mode !== 'minimal')
    if (builtins) {
      try { resolveWorker(config?.core ?? enabledModes(ctx).get(mode!)!) }
      catch (error) {
        const reason = String((error as Error)?.message ?? error).replace(/\s*\n\s*/gu, ' ')
        issue('RUNTIME_UNAVAILABLE', `Native worker resolution failed: ${reason} Check binaryPath and the packaged runtime; official alternatives remain available.`)
      }
    }
    if (builtins || config?.shell) for (const service of ['sandboxPolicy', 'subprocess']) if (!ctx.get(service as 'tools')) issue('HOST_SERVICE_UNAVAILABLE', `Execution service ${service} is unavailable; enable it and reload.`)
    if (config?.shell) {
      const shell = resolveShells(config.core)
      if (!shell.bash.available) issue('SHELL_UNAVAILABLE', 'Bash is unavailable. Check bashPath or provision the managed Bash payload.')
    }
    if (config) try {
      const assembly = await inspectPresentation(ctx.get('systemPrompt')!, agent, undefined, undefined, ctx.get('tools'))
      const ptc = assembly.tools.length === 1 && assembly.tools[0]?.name === 'run_code'
        && assembly.sections.some(section => section.name === 'tools:ptc-only' && section.text.trim())
      if (config.presentation === 'ptc' && (!ptc || !ctx.get('ptcRuntime'))) issue('PRESENTATION_MISMATCH', 'PTC requires an available runtime and authoritative run_code-only presentation; a preset name or recommendation is insufficient.')
      if (config.presentation === 'native' && ptc) issue('PRESENTATION_MISMATCH', 'Native tools are withdrawn in PTC-only presentation. Choose the typed PTC integration or restore Native presentation.')
    } catch { issue('PRESENTATION_UNAVAILABLE', 'The host could not assemble this scope. Check the host presentation/runtime configuration.') }
    if (config) {
      // D4 (#988): PTC expectations come from the same disclosure plan the
      // publication derives (mountConsumer passes residentTools/discovery as the
      // publication gates), so a selectable-but-unselected API — `result` on the
      // on-demand tier — is never a gap, while a genuinely missing first-round
      // name still is. Native expectations keep the resolved row contract.
      const ptc = config.presentation === 'ptc' && config.files
        ? disclosurePlan(config.ptc, config.residentTools, config.discovery) : undefined
      const expected = [
        ...(config.files && config.residentTools && !ptc ? config.residentNames : []),
        ...(ptc ? [...ptc.firstRound, ...(ptc.loader ? ['load_sdk' as const] : [])] : []),
        ...(config.shell ? ['bash'] : []),
        ...(config.presentation === 'native' && config.native.enabled ? ['discover_tools'] : []),
        ...(config.presentation === 'native' ? config.native.alwaysLoaded : []),
      ].map(publicToolName)
      const missing = expected.filter(name => !names.includes(name))
      if (missing.length) issue('PUBLICATION_UNAVAILABLE', `Configured tools are not visible in this scope: ${missing.join(', ')}. Check component lifecycle and host registration errors; this is not proof of permission denial.`)
    }
  }
  // Readiness is evaluated from the current visible surface, never binary presence alone.
  const pending = pendingSelection(ctx, agent)
  const pool = providers(ctx, agent)
  const external: Diagnostic['external'] = (config?.externalTools ?? []).map(name => {
    const provider = pool.find(row => row.capability.definition.name === name)
    let available = false
    try { available = Boolean(provider?.active && provider.capability.available?.(agent) !== false) } catch { /* unavailable */ }
    return { name, state: config!.externalDisabled.includes(name) ? 'disabled' : !provider || !available ? 'unavailable'
      : admitted.get(name)?.output === provider.capability.definition.output ? 'active' : pending?.has(provider.token) ? 'pending' : 'available' }
  })
  return { preset: presetOf(ctx, agent), state: !selected ? 'not-selected' : config?.enabled === false ? 'disabled' : issues.length ? 'degraded' : 'ready',
    tools: [...names].sort(), issues, external, ...await runtimeVersion(ctx) }
}

/**
 * The one published shape of `ops_status`.
 *
 * Every row acquires this exact object because the publication registrar only
 * reuses an existing lease while the canonical definition is reference-identical;
 * a copy would be a conflicting publication, not a handoff (#1098).
 */
const STATUS_CANONICAL: Omit<ToolDefinition, 'name' | 'execute'> = {
  description: 'Read current OPS scope publication diagnostics; performs no tool action or activation.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
}
/** No agent scope survives to be diagnosed: refuse instead of guessing. */
const STATUS_DENIED = { status: 'rejected' as const, error: { code: 'POLICY_DENIED', effectState: 'none' as const, retry: 'never' as const,
  message: 'The OPS status publication has no live scope to diagnose.' } }
/**
 * The dispatch every row grants for `ops_status`.
 *
 * The diagnosis is a property of the agent's own scope — its preset, its visible
 * tools, its host services — and not of the plugin row that happened to mount it.
 * One row-independent function is therefore both the honest answer and a
 * requirement: the registrar refuses an invocation whose eligible grants disagree
 * on dispatch, so per-row closures would deny calls during a handoff.
 * @param _args - no arguments are read; the tool accepts none.
 * @param exec - the invocation context carrying the calling agent.
 * @returns the diagnostic payload, or a rejected outcome for an agent without a scope.
 */
async function dispatchStatus(_args: unknown, exec: ToolRunContext): Promise<unknown> {
  const agent = exec.agent
  if (!agent?.ctx) return STATUS_DENIED
  return diagnose(agent.ctx, agent)
}
/** A real Desktop-accessible tool, not an offline binary-presence probe. */
export function mountDiagnostics(root: Context, gate: PublicationGate): void {
  // The inject callback stays synchronous on purpose. Cordis runs injected callbacks
  // in registration order and awaits each one, so resolving the scope module here
  // delayed every later injected callback of the same row: on a slow loader the
  // consumer's registrations then missed `agent/created` and the first step resolved
  // an empty tool surface (#1129). The scope join is lazy now and awaited only by the
  // handlers that need it, never by the mount.
  root.inject(['tools'], ctx => {
    /** One agent's share of this row: the shared lease plus this row's own grant. */
    interface Entry { lease?: PublicationLease; revoke?: () => void }
    type ScopeApi = Awaited<ReturnType<typeof loadScopes>>
    type Scopes = Pick<ScopeApi, 'scopeOf' | 'scopeChainOf'> & { ownership: Awaited<ReturnType<typeof ownScopes>> }
    const entries = new Map<Agent, Entry>()
    let stopped = false
    let ownership: Scopes['ownership'] | undefined
    let kick: () => void = () => {}
    let joined: Promise<Scopes> | undefined
    /** The host scope helpers plus this row's ownership join, loaded once on first use. */
    const scopes = (): Promise<Scopes> => joined ??= (async () => {
      const ready = loadScopes()
      const owned = await ownScopes(ctx, 'diagnostics', () => kick(), gate.allows)
      const { scopeOf, scopeChainOf } = await ready
      ownership = owned
      return { scopeOf, scopeChainOf, ownership: owned }
    })()
    /**
     * Whether an already served agent stands above this agent's scope.
     *
     * `acquire` routes a descendant's publication to the nearest ancestor that
     * already publishes the same canonical name and shares its single definition
     * ("Descendant leases share the ancestor source owner and its single
     * definition"). A grant always rotates that definition outside step
     * preparation, so admitting a descendant would invalidate every step its
     * ancestor admitted earlier: that step keeps a retired definition and loses
     * `ops_status` until the next preparation (#1098 regression). One publication
     * therefore serves the outermost covered agent of a scope chain: a descendant
     * scope inherits that one registration instead of acquiring a lease on it and
     * carries no separate status tool of its own. Nothing here registers the name
     * twice, and no descendant can retire a definition an ancestor already holds.
     */
    const servedByAncestor = (agent: Agent, view: Scopes): boolean => {
      if (!agent.ctx) return false
      const scope = view.scopeOf(agent.ctx)
      if (!scope) return false
      const ancestors = new Set(view.scopeChainOf(scope).slice(1))
      for (const other of entries.keys()) {
        if (other === agent || !other.ctx) continue
        if (ancestors.has(view.scopeOf(other.ctx) as object)) return true
      }
      return false
    }
    /** Whether this row still wants `agent`: mounted, gate-open, and the nearest owning row. */
    const cover = (agent: Agent): boolean => !stopped && gate.allows(agent) && (ownership?.owns(agent) ?? false)
    /**
     * Drop this row's share of the agent.
     *
     * The grant is revoked before the lease is released so the shared registration
     * is already reusable-or-withdrawn when the next row acquires it; disposing the
     * lease alone would leave this row's dispatch grantable onto a later caller.
     */
    const detach = (agent: Agent): void => {
      const entry = entries.get(agent)
      if (!entry) return
      entries.delete(agent)
      try { entry.revoke?.() } catch (error) { ctx.logger.warn(`dsh-ops: diagnostics grant withdrawal failed: ${publicationError(error)}`) }
      try { entry.lease?.dispose() } catch (error) { ctx.logger.warn(`dsh-ops: diagnostics publication release failed: ${publicationError(error)}`) }
    }
    const attach = async (agent: Agent): Promise<void> => {
      if (stopped || entries.has(agent) || !agent.ctx) return
      const view = await scopes()
      if (stopped || entries.has(agent) || !cover(agent) || servedByAncestor(agent, view)) return
      // Install the entry before the first await. The old shape read the dispose
      // handle back out of this map from inside the registration callback, which
      // cannot see an entry written after the fiber was created — so its cleanup
      // was never reachable and the next row hit the duplicate-name check (#1098).
      const entry: Entry = {}
      entries.set(agent, entry)
      try {
        const lease = await acquire(agent.ctx, agent, publicToolName('status'), STATUS_CANONICAL)
        // Re-check after every await: a detach may have run while the lease was
        // resolving, and a lease nobody owns must never publish a tool.
        if (stopped || entries.get(agent) !== entry || !cover(agent)) { lease.dispose(); return }
        entry.lease = lease
        entry.revoke = lease.grant({ consumer: entry, agent, token: {}, entitled: true,
          dispatch: dispatchStatus,
          present: activation => activation.agent === agent && cover(agent) })
        await lease.ready()
      } catch (error) {
        if (entries.get(agent) === entry) detach(agent)
        ctx.logger.warn(`dsh-ops: diagnostics publication failed: ${publicationError(error)}`)
      }
    }
    const reconcile = async (): Promise<void> => {
      if (stopped) return
      await scopes()
      if (stopped) return
      for (const agent of [...entries.keys()]) if (!cover(agent)) detach(agent)
      for (const agent of ctx.get('agents')?.list?.() ?? []) await attach(agent)
    }
    ctx.on('agent/created', async ({ agent }) => { await attach(agent); return undefined })
    ctx.on('agent/disposed', async ({ agent }) => { detach(agent) })
    kick = () => { void reconcile() }
    ctx.on('session/event', (_session, event) => { if ((event as { type: string }).type === 'agent-preset/selected') kick() })
    if (gate.watch) ctx.effect(() => gate.watch!(() => kick()), 'dsh-ops: diagnostics observer')
    ctx.effect(() => async () => {
      stopped = true
      for (const agent of [...entries.keys()]) detach(agent)
      try { (await joined)?.ownership.dispose() } catch { /* the join already failed: nothing owns scopes */ }
    }, 'dsh-ops: diagnostics lifecycle')
    // Kick the first pass without blocking the inject callback: mounting must not wait
    // for the scope join, or it delays every later injected callback of this row (#1129).
    kick()
  })
}
