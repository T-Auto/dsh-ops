import type { Agent, ToolDefinition } from '../host/types.js'
import { toolLookup, type ToolStepLike } from '../host/tool-registry.js'
import { failure } from '../execution/jobs.js'
import type { Outcome } from '../kernel/outcome.js'
import { resolveGroupMembers, searchToolCatalog, type CatalogMatch, type GroupMember, type HostToolCandidate } from '../ptc/tool-groups.js'
import { isGroupSelectionKey, resolveGroupSelection } from '../ptc/tool-index.js'
import type { IndexedGroup, IndexedTool } from '../ptc/tool-index.js'

/** Everything the group resolver needs to see for one agent at call time. */
export interface CatalogAgentView {
  agent: Agent
  tools: unknown
  entries: readonly IndexedTool[]
  groups: readonly IndexedGroup[]
  pins: ReadonlySet<string>
  ignored?: readonly string[]
  /** Description snapshot of host-visible definitions captured before OPS locks them. */
  hostDefinitions?: ReadonlyMap<string, string>
}

/**
 * Current selectable members of one group for this agent scope.
 *
 * Membership is derived from the host-visible snapshot taken without OPS's
 * own surface restriction: a host-revoked, conditionally hidden and therefore
 * absent name never appears here, and no unscoped lookup can revive it. Pinned
 * targets are excluded a second time here even though the wizard keeps them flat.
 */
export function currentGroupMembers(view: CatalogAgentView, group: IndexedGroup): GroupMember[] {
  const definitions = view.hostDefinitions
  if (!definitions || definitions.size === 0) return []
  const candidates: HostToolCandidate[] = []
  for (const [name, description] of definitions) {
    if (view.pins.has(name)) continue
    candidates.push({ name, description })
  }
  return resolveGroupMembers(group, candidates, view.pins, view.ignored)
}

/** Search flat entries, group entries and live group members through one limit. */
export function searchCatalog(view: CatalogAgentView, query: string, limit: number,
  entryAvailable: (entry: IndexedTool) => boolean): CatalogMatch[] {
  return searchToolCatalog({ entries: view.entries, groups: view.groups, sourceCount: 1 }, query, limit, {
    entryAvailable,
    membersFor: group => currentGroupMembers(view, group),
  })
}

/** Exact host targets held visible by selected synthetic member keys. */
export function selectedMemberTargets(groups: readonly IndexedGroup[], selected: ReadonlySet<string>): string[] {
  const targets: string[] = []
  for (const key of selected) {
    const selection = resolveGroupSelection(groups, key)
    if (selection) targets.push(selection.target)
  }
  return targets
}

/** Team-mode refusal shared by flat host entries and group members. */
export interface HostAdmission {
  teamRefusal(target: string): ReturnType<typeof failure> | undefined
  stepOrSet?: ToolStepLike
  toolAdmitted(target: string): boolean
}

export interface CatalogDiscoveryRuntime extends HostAdmission {
  view: CatalogAgentView
  indexable(entry: IndexedTool): boolean
  selectedIndex: ReadonlySet<string>
  pendingIndex: Set<string>
  hasDefinition(name: string): boolean
  publicName(executor: string): string
}

/** Execute one ops_discover_tool call against the current catalog view. */
export function executeCatalogDiscovery(runtime: CatalogDiscoveryRuntime, query: { query: string; limit: number }): unknown {
  const { view } = runtime
  const explicitId = query.query.startsWith('id:') ? query.query.slice(3) : undefined
  const exact = explicitId === undefined ? view.entries.find(candidate => candidate.id === query.query) : undefined
  const rawKey = explicitId === undefined && exact === undefined && isGroupSelectionKey(query.query) ? query.query : undefined
  const id = explicitId ?? exact?.id ?? rawKey
  if (!id) {
    const matches = searchCatalog(view, query.query, query.limit, entry => runtime.indexable(entry))
    return { status: 'completed', matches }
  }
  const group = view.groups.find(candidate => candidate.id === id)
  if (group) return failure('INVALID_ARGUMENT', 'Group entries are discovery entries, not tools; search its name or a member tool name and select a member key such as @' + group.id + '/<target>. Nothing was mounted.')
  if (id.startsWith('@')) {
    const selection = resolveGroupSelection(view.groups, id)
    const member = selection ? currentGroupMembers(view, selection.group).find(candidate => candidate.target === selection.target) : undefined
    if (!selection || !member) return failure('POLICY_DENIED', 'That group member is not available in this scope or current policy; no tool was mounted.')
    const refusal = runtime.teamRefusal(member.target)
    if (refusal) return refusal
    if (runtime.selectedIndex.has(id)) return failure('POLICY_DENIED', 'That indexed entry is already selected.')
    runtime.pendingIndex.add(id)
    return { status: 'completed', id, tool: member.target, groupId: selection.group.id, nextTurn: true }
  }
  const item = view.entries.find(candidate => candidate.id === id)
  if (!item || !runtime.indexable(item)) {
    return failure('POLICY_DENIED', 'That indexed tool is not available in this scope or current policy; no tool was mounted.')
  }
  if (item.kind !== 'host' && !runtime.hasDefinition(runtime.publicName(item.executor))) return failure('EXECUTOR_UNAVAILABLE', 'The trusted OPS executor is not mounted.')
  if (item.kind === 'host') {
    const refusal = runtime.teamRefusal(item.executor)
    if (refusal) return refusal
    if (runtime.selectedIndex.has(item.id) && runtime.stepOrSet && !runtime.toolAdmitted(item.executor)) {
      return failure('EXECUTOR_UNAVAILABLE',
        'Selected, but the host did not admit this tool for this step. Check its activation conditions before use. Re-selecting cannot enable it.')
    }
  }
  if (runtime.selectedIndex.has(item.id)) return failure('POLICY_DENIED', 'That indexed entry is already selected.')
  runtime.pendingIndex.add(item.id)
  const tool = item.kind === 'host' ? item.executor : runtime.publicName(item.executor)
  return { status: 'completed', id: item.id, tool, nextTurn: true }
}

export interface CatalogToolInfoRuntime {
  view: CatalogAgentView
  indexable(entry: IndexedTool): boolean
  publicName(executor: string): string
  executorDefinition(name: string): ToolDefinition | undefined
  publishedExecutorDescription(name: string): string | undefined
}

/** Execute one ops_tool_info call for a flat id, group id or member selection key. */
export function executeCatalogToolInfo(runtime: CatalogToolInfoRuntime, id: string): unknown {
  const { view } = runtime
  const group = view.groups.find(candidate => candidate.id === id)
  if (group) {
    return { status: 'completed', kind: 'group', id: group.id, name: group.name, description: group.description,
      prefixes: [...group.prefixes], memberCount: currentGroupMembers(view, group).length }
  }
  if (id.startsWith('@')) {
    const selection = resolveGroupSelection(view.groups, id)
    if (!selection) return failure('NOT_FOUND', 'No indexed group has that member key.')
    const member = currentGroupMembers(view, selection.group).find(candidate => candidate.target === selection.target)
    if (!member) return failure('POLICY_DENIED', 'That group member is not available in this scope or current policy; no description was returned.')
    const live = view.hostDefinitions?.get(selection.target)
    return { status: 'completed', kind: 'group-member', id, name: selection.target, description: live ?? member.description,
      executor: selection.target, groupId: selection.group.id }
  }
  const item = view.entries.find(candidate => candidate.id === id)
  if (!item) return failure('NOT_FOUND', 'No indexed tool has that id.')
  if (!runtime.indexable(item)) return failure('POLICY_DENIED', 'That indexed tool is not available in this scope or current policy; no description was returned.')
  if (item.kind === 'host') {
    const live = view.hostDefinitions?.get(item.executor) ?? (() => { try { return toolLookup(view.tools, item.executor, view.agent)?.description } catch { return undefined } })()
    return { status: 'completed', kind: item.kind, id: item.id, name: item.name, description: live ?? item.description, executor: item.executor }
  }
  const name = runtime.publicName(item.executor)
  const executor = runtime.executorDefinition(name)
  if (!executor) return failure('EXECUTOR_UNAVAILABLE', 'The trusted OPS executor is not mounted.')
  const description = runtime.publishedExecutorDescription(name) ?? executor.description
  return { status: 'completed', kind: item.kind, id: item.id, name: item.name, description, executor: item.executor }
}
