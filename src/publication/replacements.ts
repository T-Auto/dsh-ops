/** Scoped replacement controller. Missing counterparts always leave official tools available. */
import type { Agent, AssembleContext, Context, PromptPresentation, ToolActivationContext, ToolDefinition } from '../adapter/dsh/types.js'
import type {} from '../adapter/dsh/types.js'
import { executionToolStep } from '../adapter/dsh/tools-compat.js'
import { onToolChange, withToolChange } from './changes.js'
import { publicationError, publicationLeaseState, publicationOwnerLive, publicationRegistration } from './reentry.js'
import { publicationAdmission, publishedDefinition } from './registrar.js'
import { visibleNames } from './surface.js'
import { loadScopes } from '../adapter/dsh/host.js'
import { RAW_OFFICIAL_REPLACEMENTS } from '../capabilities/replacements.js'
import type { ApiName } from '../ptc/config.js'
import type { PtcServability } from './ptc.js'
import type { PublicationGate } from './types.js'
import { getTools, isAlpha3Tools, isPtcScopeSync, noteMaskedNames, toolExecutable, toolLookup } from '../adapter/dsh/tools-compat.js'
import { attachHostMask } from './host-mask.js'

/** Bash preparation stages that no retry of the same call can repair; each lifts the official fallback (#962). */
const UNRECOVERABLE_BASH_STAGES = new Set(['bash-runtime-missing', 'bash-ipc-mismatch', 'bash-lifecycle-lock-busy', 'bash-cache-unusable'])

/**
 * Whether one settled replacement-counterpart value reports a runtime failure that
 * retrying the same call cannot repair (#962). Only Bash preparation stages without a
 * retry remedy qualify: a staging interruption is repaired by the next call, and lifting
 * the shadow for it would flap between two tool sets. The stage is the stable second
 * segment of the model-facing EXECUTOR_UNAVAILABLE text (src/bash-runtime-failure.ts);
 * bash-runtime-incompatible keeps its own complete message without that prefix, so its
 * stage name inside the message is its identifier. PTC Outcome failures carry a structured
 * error object, never this text, so they never classify.
 * @param value - one settled tool-call value.
 * @returns whether the official fallback must be restored for the calling agent.
 */
export function unrecoverableCounterpartRuntime(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  const error = (value as { error?: unknown }).error
  if (typeof error !== 'string') return false
  const stage = /^EXECUTOR_UNAVAILABLE:\s*([a-z-]+):/.exec(error)
  if (stage !== null) return UNRECOVERABLE_BASH_STAGES.has(stage[1]!)
  return error.includes('bash-runtime-incompatible')
}

interface Shadow { source: ToolDefinition; definition: ToolDefinition; dispose(): void }
interface Entry {
  shadows: Map<string, Shadow>
  probe?: object
  restrictDispose?: () => void
  denyKey: string
  hostMask?: { dispose: () => void; leaseState: () => ReturnType<typeof publicationLeaseState> }
  admittedCounterparts?: Set<string>
}

/** Product-independent mapping; publication and replacement remain separate choices. */
export interface ReplacementPublication {
  id: string
  targets: ReadonlyMap<string, string>
  gate: PublicationGate
  keepOfficial(): boolean
  /** PTC projection reachability; absent for native consumers, which keep the old path. */
  ptc?: PtcServability
}

/** Select the official fallback and its counterpart in the same host resolve. */
export function mountReplacements(root: Context, publication: ReplacementPublication): void {
  const { id: mode, targets, gate, keepOfficial, ptc } = publication
  if (targets.size === 0) return
  root.inject(['tools'], async ctx => {
    const tools = ctx.get('tools')
    if (!tools) return
    const alpha3 = isAlpha3Tools(tools)
    const { scopeChainOf, bindScopeParent } = await loadScopes()
    const sources = new WeakSet<ToolDefinition>()
    const entries = new Map<Agent, Entry>()
    // One line per agent, name and state: mixed states on one agent are normal
    // (a resident read is hidden while glob/grep stay official), and a
    // per-activation warning would flood the log.
    const ptcState = new WeakMap<Agent, Map<string, string>>()
    const probeFailures = new WeakSet<Agent>()
    const notePtc = (agent: Agent, name: string, state: string): boolean => {
      let states = ptcState.get(agent)
      if (!states) { states = new Map(); ptcState.set(agent, states) }
      if (states.get(name) === state) return false
      states.set(name, state)
      ctx.logger.info(`dsh-ops: ${mode} PTC official-tool hiding for ${name}: ${state}`)
      return true
    }
    // One presentation probe per activation: the predicate runs once per target
    // name inside the same resolve, and every call assembles the prompt.
    const ptcPresentation = new WeakMap<ToolActivationContext, Promise<boolean>>()
    const ptcNow = (activation: ToolActivationContext): Promise<boolean> => {
      let pending = ptcPresentation.get(activation)
      if (!pending) { pending = ptc!.isPtc(activation); ptcPresentation.set(activation, pending) }
      return pending
    }
    /** The PTC hiding verdict shared by the shadow `when` and the guidance assembly below. */
    const hiddenByPtc = (agent: Agent, official: string, counterpart: string): { hidden: boolean; state: string } => {
      const raw = (RAW_OFFICIAL_REPLACEMENTS as Record<string, ApiName>)[official]
      // A counterpart the publisher registered (even before the model selects it)
      // proves a replacement exists; the value of its admission is not consulted,
      // so loading the SDK cannot change this decision.
      const served = ptc!.servable(agent)
      const published = toolLookup(tools, counterpart, agent) ?? publishedDefinition(ctx, agent, counterpart)
      const candidate = served !== undefined && served.has(raw)
      const hidden = candidate && published !== undefined && publicationAdmission(published) !== undefined
      const state = served === undefined ? 'unattached'
        : !candidate ? 'not-servable'
        : hidden ? 'hidden'
        : 'counterpart-missing'
      return { hidden, state }
    }
    // Disposed agents and agents with unlinked host scopes must not receive shadows.
    const inactive = new WeakSet<Agent>()
    // Agents whose registry scope hook was verified once; the probe is not repeated.
    const linkChecked = new WeakSet<Agent>()
    // Agents whose counterpart reported an unrecoverable runtime failure keep their official tools (#962).
    const broken = new WeakSet<Agent>()
    const counterparts = new Set(targets.values())
    let stopped = false, mutating = false
    let materializing = 0
    /**
     * Run one of this controller's own registry writes.
     *
     * A registry host materializes the replacement condition as a scope
     * restriction, so every decision this controller makes emits the
     * `tools/change` it listens to. Re-deriving from such a self-caused event
     * would evaluate the counterpart admission again and never settle for a
     * condition that alternates. The listener below skips exactly the emission
     * this window covers; a local change from another row (a shell row
     * withdrawing its tool) still re-derives.
     */
    const materialize = <T>(action: () => T): T => {
      materializing += 1
      try { return action() } finally { materializing -= 1 }
    }
    let scheduled: ReturnType<typeof setImmediate> | undefined
    const defer = (): void => {
      if (stopped || scheduled !== undefined) return
      scheduled = setImmediate(() => { scheduled = undefined; reconcile() })
      scheduled.unref?.()
    }
    const lift = (agent: Agent, entry: Entry): void => {
      if (entry.shadows.size === 0 && entry.restrictDispose === undefined && entry.denyKey === '' && entry.hostMask === undefined) return
      materialize(() => withToolChange([agent], () => {
        noteMaskedNames(tools, agent, [])
        for (const shadow of entry.shadows.values()) shadow.dispose()
        entry.shadows.clear()
        if (entry.hostMask) {
          const mask = entry.hostMask
          entry.hostMask = undefined
          mask.dispose()
        }
        if (entry.restrictDispose) {
          const dispose = entry.restrictDispose
          entry.restrictDispose = undefined
          entry.denyKey = ''
          dispose()
        }
      }))
    }
    const warn = (agent: Agent, error: unknown): void => {
      ctx.logger.warn(`dsh-ops: ${mode} replacement publication failed for agent ${agent.id}: ${publicationError(error)}`)
    }
    const retire = (agent: Agent): void => {
      inactive.add(agent)
      const entry = entries.get(agent)
      entries.delete(agent)
      try { if (entry) lift(agent, entry) } catch (error) { warn(agent, error) }
    }
    const isCurrent = (agent: Agent, entry: Entry): boolean => !stopped && !inactive.has(agent)
      && entries.get(agent) === entry && publicationOwnerLive(agent.ctx)
    const refresh = (agent: Agent, action: () => void): void => {
      try {
        if (publicationOwnerLive(agent.ctx)) action()
      } catch (error) {
        if (publicationOwnerLive(agent.ctx)) warn(agent, error)
      }
      // A scoped registry write can synchronously dispose its owner.
      if (agent.ctx.fiber.uid === null) retire(agent)
    }
    /** Skip this controller's ancestor shadows and inspect the actual inherited official source. */
    const sourceFor = (agent: Agent, name: string, baseGet?: (target: string, scope?: object) => ToolDefinition | undefined): ToolDefinition | undefined => {
      for (const scope of [...scopeChainOf(agent).slice(1), undefined]) {
        const source = toolLookup(tools, name, scope)
        if (!source || sources.has(source)) continue
        // The host has no public predicate reader for foreign conditional tools.
        // Leave an official tool with its own unknown condition untouched. A PTC root
        // selected for this scope declares only its program entry, so its executable
        // view answers "no" for every native official; reading admission through it
        // made a hidden official unresolvable and left the replacement undecided
        // (#961). On a PTC-presenting scope the registered identity is the honest
        // source test; on a native scope admission stays the stricter one.
        const ptcScope = isPtcScopeSync(tools, scope) === true
        const callable = ptcScope ? source !== undefined
          : baseGet !== undefined ? baseGet(name, scope) === source
          : toolExecutable(tools, name, scope) === source
        return callable ? source : undefined
      }
      return undefined
    }
    const apply = (agent: Agent, entry: Entry): void => {
      if (alpha3) {
        const useHostMask = isPtcScopeSync(tools, agent) !== true && typeof getTools(agent.ctx)?.setHosts === 'function'
        // A registry host has no shadow to inspect, so the same "did the scope hook
        // actually land?" question is asked of the restriction itself: hide one
        // inherited official, read it back through the registration view, and lift
        // the probe again. A host whose scope binding is broken (the incident shape
        // the legacy probe guards) still answers with the official, and hiding the
        // rest of the surface would then be a silent lie.
        if (!linkChecked.has(agent)) {
          const probeName = [...targets.keys()].find(official => sourceFor(agent, official) !== undefined)
          if (probeName !== undefined) {
            let landed = false
            let refused = false
            let probeLift: (() => void) | undefined
            try {
              probeLift = materialize(() => getTools(agent.ctx)!.restrict!({ deny: [probeName] }))
              landed = toolLookup(tools, probeName, agent) === undefined
            } catch {
              refused = true
            } finally { try { materialize(() => probeLift?.()) } catch { /* the probe is best-effort */ } }
            if (refused) {
              if (!useHostMask) return
            } else if (!landed) {
              inactive.add(agent)
              entries.delete(agent)
              try { lift(agent, entry) } catch (error) { warn(agent, error) }
              ctx.logger.warn(`dsh-ops: ${mode} replacement scope linkage unavailable; keeping official tools for this agent`)
              return
            }
          }
          if (!useHostMask || linkChecked.has(agent) || [...targets.keys()].some(official => sourceFor(agent, official) !== undefined)) {
            linkChecked.add(agent)
          }
        }
        if (useHostMask) {
          if (entry.restrictDispose) {
            const oldDispose = entry.restrictDispose
            entry.restrictDispose = undefined
            entry.denyKey = ''
            materialize(() => oldDispose())
            noteMaskedNames(tools, agent, [])
          }
          const admitted = new Set<string>()
          for (const [official, counterpart] of targets) {
            if (!isCurrent(agent, entry)) return
            if (sourceFor(agent, official) !== undefined && toolExecutable(tools, counterpart, agent) !== undefined) {
              admitted.add(counterpart)
            }
          }
          entry.admittedCounterparts = admitted
          if (admitted.size === 0) {
            if (entry.hostMask) {
              const mask = entry.hostMask
              entry.hostMask = undefined
              mask.dispose()
            }
            return
          }
          const maskState = entry.hostMask?.leaseState()
          if (entry.hostMask && (maskState === 'settled' || maskState === 'pending')) return
          if (entry.hostMask) {
            entry.hostMask.dispose()
            entry.hostMask = undefined
          }
          const mask = attachHostMask(agent, entry, (official, viewer, maskCtx) => {
            const counterpart = targets.get(official)
            if (counterpart === undefined) return false
            if (!isCurrent(agent, entry) || keepOfficial() || broken.has(agent) || !gate.allows(agent)) return false
            if (!entry.admittedCounterparts?.has(counterpart)) return false
            const source = sourceFor(agent, official, maskCtx.baseGet)
            if (!source) return false
            const current = toolLookup(tools, official, viewer)
            if (current !== undefined && current !== source) return false
            return true
          }, materialize)
          if (mask && isCurrent(agent, entry)) entry.hostMask = mask
          else mask?.dispose()
          return
        }
        if (entry.hostMask) {
          const mask = entry.hostMask
          entry.hostMask = undefined
          mask.dispose()
        }
        materialize(() => withToolChange([agent], () => {
          const hiddenNames: string[] = []
          for (const [official, counterpart] of targets) {
            if (!isCurrent(agent, entry)) return
            if (keepOfficial() || broken.has(agent) || !gate.allows(agent)) continue
            const source = sourceFor(agent, official)
            if (!source) continue
            const current = toolLookup(tools, official, agent)
            // Do not shadow or mask a foreign registration in the agent's own scope.
            if (current !== undefined && current !== source) continue
            if (ptc && Object.hasOwn(RAW_OFFICIAL_REPLACEMENTS, official) && isPtcScopeSync(tools, agent) === true) {
              const { hidden, state } = hiddenByPtc(agent, official, counterpart)
              notePtc(agent, official, state)
              if (hidden) hiddenNames.push(official)
              continue
            }
            if (toolExecutable(tools, counterpart, agent) !== undefined) hiddenNames.push(official)
          }
          if (!isCurrent(agent, entry)) return
          hiddenNames.sort()
          const nextKey = hiddenNames.join('\0')
          const lease = entry.restrictDispose ? publicationLeaseState(entry.restrictDispose) : undefined
          if (nextKey === entry.denyKey && (nextKey === '' || lease === 'settled' || lease === 'pending')) return
          if (entry.restrictDispose) {
            const oldDispose = entry.restrictDispose
            entry.restrictDispose = undefined
            entry.denyKey = ''
            oldDispose()
          }
          // Whatever the next decision is, the previous mask no longer applies.
          noteMaskedNames(tools, agent, [])
          if (hiddenNames.length === 0 || !isCurrent(agent, entry)) return
          const dispose = publicationRegistration(agent.ctx, () => {
            if (!isCurrent(agent, entry)) return () => {}
            return getTools(agent.ctx)!.restrict!({ deny: hiddenNames })
          }, agent)
          const newLease = publicationLeaseState(dispose)
          if (!isCurrent(agent, entry) || newLease === 'cancelled' || newLease === 'failed') {
            dispose()
            return
          }
          entry.restrictDispose = dispose
          entry.denyKey = nextKey
          // The mask is this controller's decision, and a step captured before it
          // landed still declares the official: record it so every projection of the
          // scope follows the decision without another registry read (#961).
          noteMaskedNames(tools, agent, hiddenNames)
        }))
        return
      }
      withToolChange([agent], () => {
        for (const [official, counterpart] of targets) {
          if (!isCurrent(agent, entry)) return
          const source = sourceFor(agent, official)
          const old = entry.shadows.get(official)
          const current = tools.get(official, agent)
          // A same-scope foreign registration cannot be shadowed; never replace its policy.
          const canShadow = current !== undefined && entry.probe !== undefined && tools.get(official, entry.probe) !== undefined
            && (sources.has(current) || current === source)
          if (old && old.source === source && canShadow
            && (current === old.definition || publicationLeaseState(old.dispose) === 'pending')) continue
          if (old) { old.dispose(); entry.shadows.delete(official) }
          if (!source || !canShadow) continue
          const definition = { ...source }
          sources.add(definition)
          const dispose = publicationRegistration(agent.ctx, () => {
            if (!isCurrent(agent, entry)) return () => {}
            const unregister = getTools(agent.ctx)!.register(definition, { when: async activation => {
              // Own registrations bypass restrictions in the host view. The empty descendant
              // probe makes our shadow inherited, so even agent-local restrictions still apply.
              if (entry.probe === undefined || tools.get(official, entry.probe) !== definition || sourceFor(activation.agent, official) !== source) return false
              if (keepOfficial() || broken.has(activation.agent) || !gate.allows(activation.agent)) return true
              if (ptc && Object.hasOwn(RAW_OFFICIAL_REPLACEMENTS, official)) {
                let ptcNowValue: boolean
                try { ptcNowValue = await ptcNow(activation) }
                catch (error) {
                  // A probe failure carries no replacement proof. Verified host behaviour:
                  // a rejected `when` fails the whole step resolve, so the documented
                  // fail-open contract must be enforced here. Keep the official tool.
                  notePtc(activation.agent, official, 'probe-failed')
                  if (!probeFailures.has(activation.agent)) {
                    probeFailures.add(activation.agent)
                    ctx.logger.warn(`dsh-ops: ${mode} PTC presentation probe failed for ${official}: ${String(error)}`)
                  }
                  return true
                }
                if (ptcNowValue) {
                  // Explicit implementation faults below must surface, not masquerade as a probe failure.
                  const { hidden, state } = hiddenByPtc(activation.agent, official, counterpart)
                  notePtc(activation.agent, official, state)
                  return !hidden
                }
              }
              const replacement = tools.get(counterpart, activation.agent)
              if (!replacement) return true
              const admission = publicationAdmission(replacement)
              // The legacy branch: callability still comes from the host's executable
              // reader, but only through the adapter, which returns undefined on hosts
              // whose registry has no such reader instead of touching a missing member.
              return admission ? !await admission(activation) : toolExecutable(tools, counterpart, activation.agent) === undefined
            } })
            const probe = entry.probe === undefined ? undefined : tools.get(official, entry.probe)
            if (probe !== undefined && probe !== definition) {
              inactive.add(agent)
              unregister()
              lift(agent, entry)
              entries.delete(agent)
              ctx.logger.warn(`dsh-ops: ${mode} replacement scope linkage unavailable; keeping official tools for this agent`)
            }
            return unregister
          }, agent)
          const lease = publicationLeaseState(dispose)
          // Never cache a lease the host never admitted: a cancelled registration
          // (owner unloading) or a failed one would shadow nothing while the
          // controller believed the official tool was replaced.
          if (!isCurrent(agent, entry) || lease === 'cancelled' || lease === 'failed') { dispose(); return }
          entry.shadows.set(official, { source, definition, dispose })
        }
      })
    }
    const reconcileAgent = (agent: Agent, scopes?: readonly object[]): void => {
      if (stopped || mutating || inactive.has(agent)) return
      mutating = true
      try { refresh(agent, () => {
        if (scopes?.length && !scopes.some(scope => scopeChainOf(agent).includes(scope))) return
        if (!gate.allows(agent)) return
        let entry = entries.get(agent)
        if (!entry) {
          const probe = alpha3 ? undefined : {}
          if (probe) bindScopeParent(probe, agent)
          entry = { shadows: new Map(), probe, restrictDispose: undefined, denyKey: '' }
          entries.set(agent, entry)
        }
        apply(agent, entry)
      }) } finally { mutating = false }
    }
    const reconcile = (scopes?: readonly object[]): void => {
      if (stopped) return
      if (mutating) { defer(); return }
      for (const agent of ctx.get('agents')?.list?.() ?? []) reconcileAgent(agent, scopes)
      for (const [agent, entry] of entries) {
        // A registry controller masks through a scope restriction that depends on
        // the OPS counterpart being published; publication lands asynchronously
        // after the attachment pass, so every registry change must re-derive the
        // mask for attached agents. (The legacy shadow registration needs no
        // second look: it is installed before the counterpart exists.) A scope the
        // gate no longer allows takes the lift branch instead: `reconcileAgent`
        // declines it, and keeping its restriction would leave the official tools
        // hidden after the switch was withdrawn. A gate that fails stays
        // un-decided, so the entry survives for the next refresh.
        mutating = true
        let allowed: boolean | undefined
        try {
          refresh(agent, () => {
            allowed = gate.allows(agent)
            if (allowed) return
            entries.delete(agent)
            lift(agent, entry)
          })
        } finally { mutating = false }
        if (allowed === true && alpha3) reconcileAgent(agent, scopes)
      }
    }
    ctx.on('agent/created', ({ agent }) => { inactive.delete(agent); reconcileAgent(agent) })
    ctx.on('agent/disposed', ({ agent }) => retire(agent))
    // Fail open (#962): a counterpart that settled with an unrecoverable runtime failure
    // stops hiding the official tool from the agent's next model step. The latch is per
    // agent: the payload is shared, but each agent's own accepted call is the evidence
    // that its shadow is a dead end, and one agent's repair never guesses for another.
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      if (decision.kind !== 'accept' || !exec.agent || !counterparts.has(exec.name)) return decision
      const value = (result as { value?: unknown } | undefined)?.value
      if (!unrecoverableCounterpartRuntime(value) || broken.has(exec.agent)) return decision
      broken.add(exec.agent)
      ctx.logger.warn(`dsh-ops: ${mode} replacement counterpart ${exec.name} reported an unrecoverable runtime failure; the official tools stay available for this agent`)
      if (alpha3) reconcile([exec.agent])
      return decision
    })
    /**
     * The official names this assembly replaced with an executable OPS counterpart.
     * PTC keeps its #983 verdict: the projection decides, not this step's admission.
     * Native has no projection to ask, and the host's `view()` returns an agent-scope
     * shadow even for a step that never admits it, so the step's own admitted set is
     * the only honest evidence that a replacement won (#1085). An assembly without
     * that set is a registry inspection rather than a model step: it retires nothing.
     */
    const replacedInAssembly = (result: PromptPresentation, context: AssembleContext): string[] | undefined => {
      const agent = context.scope as Agent | undefined
      if (!agent || keepOfficial() || !gate.allows(agent)) return undefined
      const hidden: string[] = []
      if (ptc) {
        // The publisher's own assembly handler uses the same presentation predicate;
        // sections are evaluated before this waterfall, so this cannot recurse.
        if (!result.sections.some(section => section.name === 'tools:ptc-only' && Boolean(section.text.trim()))) return undefined
        for (const [official, counterpart] of targets) {
          if (!Object.hasOwn(RAW_OFFICIAL_REPLACEMENTS, official)) continue
          if (hiddenByPtc(agent, official, counterpart).hidden) hidden.push(official)
        }
        return hidden
      }
      // Fail open: a lifted shadow (runtime failure) or a retired entry leaves the
      // official tool admitted, which is what the conditions below read.
      const step = executionToolStep(context)
      if (broken.has(agent) || inactive.has(agent) || step === undefined) return undefined
      // A declarations carrier is a model step: it is resolved for exactly one
      // agent and admits only that agent's call, so a step owned by another agent
      // or scope must not retire this scope's guidance with tools it never
      // admitted. A declarations carrier without an owner cannot prove identity,
      // so it retires nothing. The legacy ResolvedToolSet carries no declarations
      // and re-checks the requesting scope itself: `view()` answers for nothing else.
      if ('declarations' in step) {
        const owner = 'agent' in step ? step.agent : undefined
        if (owner === undefined || owner !== agent || owner !== context.scope) return undefined
      }
      const admitted = new Set(visibleNames(tools, agent, step))
      // Only guidance the host actually published can be a dead pointer. A registry
      // host renders the `tool:<name>` section from its live visibility, so hiding
      // the name there empties the section instead of removing it: the model-facing
      // sentence is already gone, and the section object must still be retired (and
      // replaced by the note below) or the empty `tool:` row outlives the admission.
      const rendered = (name: string): boolean => result.sections.some(section => section.name === 'tool:' + name)
      for (const [official, counterpart] of targets) {
        if (!Object.hasOwn(RAW_OFFICIAL_REPLACEMENTS, official)) continue
        if (!admitted.has(official) && admitted.has(counterpart) && rendered(official)) hidden.push(official)
      }
      return hidden
    }
    /** One note for the retired sections: which OPS tool to call, and how to page it. */
    const guidanceNote = (hidden: readonly string[], crossReferences: readonly string[]): string => {
      const head = `Official ${hidden.join(', ')} ${hidden.length === 1 ? 'is' : 'are'} hidden in this scope; call ${hidden.map(name => targets.get(name)!).join(', ')} instead.`
      if (ptc) {
        return `${head} ${crossReferences.join(', ')} ${crossReferences.length === 1 ? 'stays' : 'stay'} callable through the tools:sdk declaration.`
      }
      const parts = [head]
      // The retired host sentence carried the only paging hint; keep that information
      // with the tool that now owns the read.
      const reader = targets.get('read')
      if (reader !== undefined && hidden.includes('read')) parts.push(`${reader} takes offset and limit to read a line range or continue a large file.`)
      if (crossReferences.length) parts.push(`${crossReferences.join(', ')} ${crossReferences.length === 1 ? 'stays' : 'stay'} callable in the tool list.`)
      return parts.join(' ')
    }
    // Guidance written for a hidden name is a dead pointer: the host renders its
    // `tool:<name>` sections from registry visibility, and the shadow keeps the name
    // resolvable, so the text survives hiding. The presentation waterfall is the
    // supported scope extension point: it retires such sections for the assembly at
    // hand, and one note names the executable counterpart for a kept official whose
    // section pointed at a hidden name. Restoring the official entry (row disposed,
    // switch off, probe failure, unreachable projection) restores the text untouched.
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const result = await next()
      if (stopped) return result
      const hidden = replacedInAssembly(result, context)
      if (hidden === undefined || hidden.length === 0) return result
      const drop = new Set(hidden.map(name => 'tool:' + name))
      // A kept official's own section may still teach a hidden name (the pinned host
      // grep text cross-references read). The text belongs to its provider and is not
      // rewritten here; the section retires and the note below supplies the alternative.
      const pointer = new RegExp('\\b(?:' + hidden.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b')
      const crossReferences: string[] = []
      for (const [official] of targets) {
        if (hidden.includes(official) || !Object.hasOwn(RAW_OFFICIAL_REPLACEMENTS, official)) continue
        const section = result.sections.find(candidate => candidate.name === 'tool:' + official)
        if (section && section.text && pointer.test(section.text)) { drop.add('tool:' + official); crossReferences.push(official) }
      }
      // PTC writes the note only for a cross-reference it had to retire; a native
      // retirement always owes one, because the host sentence was the only text
      // naming the file reader that survived hiding (#1085).
      const note = crossReferences.length === 0 && ptc !== undefined ? undefined : guidanceNote(hidden, crossReferences)
      let noted = false
      const sections = result.sections.flatMap(section => {
        if (!drop.has(section.name)) return [section]
        if (noted || note === undefined) return []
        noted = true
        return [{ ...section, name: `dsh-ops:replaced-official:${mode}`, text: note, interpolate: false as const }]
      })
      return { ...result, sections }
    })
    ctx.on('session/event', (_session, event) => { if ((event as { type: string }).type === 'agent-preset/selected') reconcile() })
    if (gate.watch) ctx.effect(() => gate.watch!(() => reconcile()), `dsh-ops: ${mode} replacement observer`)
    // A held step must lose a newly restricted fallback just as it loses an inherited official.
    // The host emits tools/change synchronously after changing its restriction layer.
    onToolChange(ctx, (scopes, origin) => {
      if (stopped) return
      // A registry host materializes the replacement condition as a scope restriction,
      // so every decision this controller makes emits the change it listens to. That
      // self-caused event proves nothing about the condition: re-deriving from it would
      // evaluate the counterpart admission again and (for a condition that alternates)
      // never settle. Only the host's own changes re-derive here; the row's switch
      // arrives through `gate.watch` and the publication through its registration.
      if (alpha3 && origin === 'local') {
        // The `materialize()` window names the emissions this controller caused
        // itself. Any other local change — a shell row withdrawing the counterpart
        // it published, a row switch clearing a layer — is authority the mask
        // depends on, so it re-derives like a host change does.
        if (materializing === 0) reconcile(scopes)
        return
      }
      if (mutating) { defer(); return }
      if (alpha3) { reconcile(scopes); return }
      mutating = true
      try {
        for (const [agent, entry] of entries) refresh(agent, () => {
          if (scopes?.length && !scopes.some(scope => scopeChainOf(agent).includes(scope))) return
          let changed = false
          withToolChange([agent], () => {
            for (const name of targets.keys()) {
              const shadow = entry.shadows.get(name)
              const lease = shadow === undefined ? undefined : publicationLeaseState(shadow.dispose)
              // A deferred registration is not visible yet: wait for its own notification.
              if (lease === 'pending') continue
              // A cancelled or failed lease never became live: drop the cached ghost
              // so the apply below registers again instead of trusting it.
              if (shadow && lease !== 'settled') {
                shadow.dispose()
                entry.shadows.delete(name)
                changed = true
                continue
              }
              const source = sourceFor(agent, name)
              if (!shadow) { if (source && tools.get(name, agent) === source) changed = true; continue }
              if (entry.probe === undefined || tools.get(name, entry.probe) !== shadow.definition || source !== shadow.source) {
                shadow.dispose()
                entry.shadows.delete(name)
                changed = true
              }
            }
            if (changed) apply(agent, entry)
          })
        })
      } finally { mutating = false }
      // Other global layer bursts coalesce; scoped changes only visit their own chains.
      if (scopes?.length) reconcile(scopes)
      else defer()
    })
    ctx.effect(() => () => {
      stopped = true
      if (scheduled !== undefined) clearImmediate(scheduled)
      for (const agent of entries.keys()) retire(agent)
    }, `dsh-ops: ${mode} replacements`)
    reconcile()
  })
}


