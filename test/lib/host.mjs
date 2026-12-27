/**
 * A real host for the plugin.
 *
 * Cordis, tools, the system-prompt assembler and registration scopes are real.
 * The prompt service receives a minimal session-projection handle because most
 * fixtures test publication rather than committed session-history folding; suites
 * that test session behavior install the real session/projection providers.
 *
 * @module dsh-ops/test/host
 */

import { Context } from '@deepseek-ai/cordis'
import { TOOL_PREFIX } from '../../lib/policy.js'
import { applyComponent } from './retired-rows.mjs'
import { nativeTools as NativeTools, ptcTools as PtcTools } from './executor-packages.mjs'

/**
 * The directory service rc.5's `run_code` asks for, over a session's committed cwd.
 * @param {string} fallback - the directory a session without a committed cwd reports.
 * @returns {object} the provided service shape.
 */
export const workingDirectoryOver = fallback => ({
  get: (session) => session?.header?.cwd ?? fallback,
  ensure: async (agent) => agent?.session?.header?.cwd ?? fallback,
  set: async (_agent, target) => target ?? fallback,
})

/**
 * Boot a context with the real prompt and tool services installed.
 * @param {object} [options] - boot inputs.
 * @param {boolean} [options.withTools] - install the tool registry (default true).
 * @param {boolean} [options.withSystemPrompt] - install the prompt registry (default true).
 * @param {boolean} [options.keepLogger] - keep Cordis's console logging (default false).
 * @param {'native'|'ptc'} [options.toolsMode] - deployment presentation mode (default native).
 * @param {boolean} [options.withWorkingDirectory] - provide the required live directory service (default true).
 * @returns {Promise<{ctx: Context, tools: any, prompt: any}>} the host.
 */
export async function bootHost({ withTools = true, withSystemPrompt = true, keepLogger = false, toolsMode = 'native', withWorkingDirectory = true } = {}) {
  const ctx = new Context()
  if (!keepLogger) {
    // Cordis logs service and plugin activity at info level; a gate that prints
    // it buries the assertions. Failures are asserted, not scrolled past.
    ctx.logger.level = 0
  }
  if (withSystemPrompt) {
    // Generic fixtures exercise publication, not session-log folding; satisfy alpha.2's
    // prompt dependency without subscribing the projection driver to synthetic events.
    ctx.provide('sessionProjections', {
      async register() { return { stateOf: () => ({ sections: [], complete: false, needsRebuild: false }), dispose() {} } },
    })
    const SystemPrompt = (await import('@deepseek-ai/dsh-system-prompt')).default
    await ctx.plugin(SystemPrompt, {})
  }
  if (withTools) {
    const ToolRuntime = (await import('@deepseek-ai/dsh-tools')).default
    await ctx.plugin(ToolRuntime, {})
    const executor = toolsMode === 'ptc' ? PtcTools : NativeTools
    await ctx.plugin(executor, {})
  }
  // Each fixture supplies an explicit live-directory provider; missing-service tests opt out.
  if (withWorkingDirectory) ctx.provide('workingDirectory', workingDirectoryOver(process.cwd()))
  return { ctx, tools: ctx.get('tools'), prompt: ctx.get('systemPrompt') }
}

/**
 * Select an execution-host registry above the scope's root.
 *
 * Mirrors DSH 0.3's `ExecHostToolRegistry` contract: the registry owns no
 * tools, keeps one included roots view, exposes only `get`/`getAll`, and
 * offers derived copies whose `origin` names the root definition (explicit
 * and independent entries stay unchanged). Step identity follows the offered
 * copy, while ownership still follows the origin chain.
 * @param {object} ctx - scoped context carrying the tools service.
 * @param {() => object | undefined} [target] - execution target the call binds.
 * @returns {() => void} disposer that removes the host selection.
 */
export function mountExecutionHost(ctx, target = () => undefined) {
  const offered = new WeakMap()
  let roots
  const wrap = definition => {
    if (definition.host === 'explicit' || definition.host === 'independent') return definition
    let copy = offered.get(definition)
    if (copy !== undefined) return copy
    copy = Object.create(Object.getPrototypeOf(definition), Object.getOwnPropertyDescriptors(definition))
    Object.defineProperties(copy, {
      origin: { value: definition, enumerable: true, configurable: true, writable: false },
      resolveHost: { value: () => target(), enumerable: true, configurable: true, writable: false },
    })
    offered.set(definition, copy)
    return copy
  }
  const registry = {
    register() { throw new Error('an execution-host registry has no tools of its own') },
    include(view) {
      roots = view
      return () => { if (roots === view) roots = undefined }
    },
    get(name, scope) {
      const definition = roots?.get(name, scope)
      return definition === undefined ? undefined : wrap(definition)
    },
    getAll(scope) { return roots?.getAll(scope).map(wrap) ?? [] },
  }
  return ctx.tools.setHosts(registry)
}

/**
 * Load a fresh instance of the retired global file fixture.
 *
 * The package root now publishes a per-preset mode instead of a global surface,
 * so the shared fixtures below keep an explicit test-only root publisher for
 * the kernel semantics they verify: global publication, read dedup and worker
 * lifecycle. The fixture lives only in `test/lib/retired-rows.mjs`.
 * @param {string} [tag] - kept for callers that request a fresh instance.
 * @returns {Promise<{apply: Function, name: string}>} the plugin module.
 */
export async function loadPlugin(_tag) {
  return { name: 'dsh-ops-file-fixture', apply(ctx, config) { applyComponent(ctx, config, 'file') } }
}

/**
 * Mount the legacy file component and wait until its tools appear (or the
 * deadline passes).
 * @param {object} options - mount inputs.
 * @param {Context} options.ctx - the host context.
 * @param {Record<string, unknown>} [options.config] - the plugin row config.
 * @param {number} [options.timeoutMs] - how long to wait for tools.
 * @param {number} [options.expectTools] - how many `ops_` tools to wait for.
 * @returns {Promise<{fiber: any, tools: string[]}>} the plugin fiber and the published tool names.
 */
export async function mountPlugin({ ctx, config = {}, timeoutMs = 10_000, expectTools = 1 }) {
  const plugin = await loadPlugin()
  const fiber = await ctx.plugin(plugin, config)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const names = publicToolNames(ctx)
    if (names.length >= expectTools) return { fiber, tools: names }
    if (Date.now() > deadline) throw new Error(`mount timed out after ${timeoutMs}ms: expected ${expectTools} tools, got ${names.join(', ')}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/**
 * The tool names this plugin publishes, as the registry currently exposes them.
 * @param {Context} ctx - the host context.
 * @returns {string[]} the names, sorted.
 */
export function publicToolNames(ctx) {
  return registryDefinitions(ctx)
    .map((definition) => definition.name)
    .filter((name) => typeof name === 'string' && name.startsWith(TOOL_PREFIX))
    .sort()
}

/**
 * Every registered tool name, sorted — the honest registry view, whatever
 * namespace a definition sits in.
 *
 * DSH 0.3 removed the `schemas()` projection and exposes the same answer as
 * `getAll(scope)`. A service offering neither fails here rather than reading as
 * an empty registry: an empty array would silently satisfy "not registered".
 * @param {Context} ctx - the host context.
 * @returns {string[]} the names, sorted.
 */
export function registryNames(ctx) {
  return registryDefinitions(ctx).map((definition) => definition.name).sort()
}

/**
 * The definitions a registry view exposes, on either host generation.
 *
 * `definitions()`/`schemas()` list the registrations a scope sees and apply that
 * scope's restrictions. DSH 0.3 removed both and split the answer in two:
 * `getAll(scope)` lists the *root* registry's entries — one program entry
 * (`run_code`) under a PTC root — while `registrations.getAll(scope)` still
 * lists every tool registered for the scope after restrictions. Fixtures that
 * ask "what is registered here" mean the second, so prefer it and keep
 * `getAll()` only as a host that exposes nothing else. A service offering none
 * of the three fails here rather than reading as an empty registry: an empty
 * array would silently satisfy "not registered".
 * @param {Context} ctx - the host context.
 * @param {unknown} [scope] - the viewing scope, or omitted for the unscoped view.
 * @returns {readonly object[]} the definitions.
 */
export function registryDefinitions(ctx, scope) {
  const tools = ctx.get('tools')
  // Prefer the dialect the service really speaks: a fixture may install a legacy
  // API substitute for a drift scenario, and DSH 0.3's registry keeps its
  // registrations under `registrations` instead of the removed projections.
  if (typeof tools?.definitions === 'function') return tools.definitions(scope)
  const readRegistration = typeof tools?.getRegistration === 'function' ? tools.getRegistration.bind(tools)
    : typeof tools?.registered === 'function' ? tools.registered.bind(tools) : undefined
  if (readRegistration !== undefined && typeof tools?.registrations?.getAll === 'function') {
    if (scope !== undefined && typeof tools?.names === 'function') {
      const known = tools.names(scope)?.known
      if (known) {
        const defs = []
        for (const name of known) {
          const def = readRegistration(name, scope)
          if (def !== undefined) defs.push(def)
        }
        return defs
      }
    }
    return tools.registrations.getAll(scope)
  }
  if (typeof tools?.schemas === 'function') return tools.schemas(scope)
  if (typeof tools?.getAll === 'function') return tools.getAll(scope)
  throw new Error('The host tools service exposes no registry view (definitions/schemas/registrations/getAll)')
}

/**
 * Whether the shared tool registry carries its own `register` property.
 *
 * `ToolRuntime.register` is a prototype method: an own property on the registry
 * instance can only be an installed override. This is the cheapest way to state
 * "this plugin did not touch the shared registry" as an assertion.
 * @param {Context} ctx - the host context.
 * @returns {boolean} whether an own override is present.
 */
export function registryHasOwnRegister(ctx) {
  return Object.hasOwn(ctx.get('tools'), 'register')
}

/**
 * The tool names visible from one registration scope.
 * @param {Context} ctx - the host context.
 * @param {unknown} scopeKey - the scope identity returned by {@link mountScopedToolPlugin}.
 * @returns {string[]} the names visible in that scope, sorted.
 */
export function scopedToolNames(ctx, scopeKey) {
  return registryDefinitions(ctx, scopeKey).map((definition) => definition.name).sort()
}

/**
 * Mount a plugin that registers one tool through a registration scope of its
 * own — the way an agent-plane plugin does.
 *
 * This is the shape the shipped incident broke: a scope's registration must
 * stay in that scope, and the same name must be registrable in a second scope.
 * Nothing here belongs to dsh-ops, which is exactly the point.
 * @param {Context} ctx - the host context (or a context mounted under it).
 * @param {object} options - the fixture inputs.
 * @param {string} options.scope - a display name for the fixture plugin.
 * @param {string} options.toolName - the tool name to register.
 * @param {string} [options.description] - the tool description.
 * @returns {Promise<{fiber: any, scopeKey: unknown, dispose: () => Promise<void>}>} the mounted fixture.
 */
export async function mountScopedToolPlugin(ctx, { scope, toolName, description }) {
  const { createScope, scopeOf } = await import('@deepseek-ai/dsh-scope')
  const created = createScope(ctx, { scope })
  const plugin = {
    name: `fixture-${scope}`,
    inject: ['tools'],
    apply(inner) {
      inner.tools.register({
        name: toolName,
        description: description ?? `a ${scope} registration for ${toolName}`,
        parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'object' }, render: () => [] },
        execute: async () => ({}),
      })
    },
  }
  const fiber = await created.ctx.plugin(plugin)
  return { fiber, scopeKey: scopeOf(created.ctx), dispose: created.dispose }
}

/**
 * The assembled system prompt, as a name → text map.
 * @param {Context} ctx - the host context.
 * @returns {Promise<Map<string, string>>} the sections.
 */
export async function renderSections(ctx, agent) {
  const assembly = await ctx.get('systemPrompt').assemble({ agent })
  const sections = Array.isArray(assembly.sections) ? assembly.sections : []
  return new Map(sections.map((section) => [section.name, String(section.text ?? '')]))
}

/**
 * Call one registered tool the way the loop does: run the definition's body,
 * then render its canonical value into model-facing content.
 * @param {Context} ctx - the host context.
 * @param {string} name - the tool name.
 * @param {Record<string, unknown>} args - the arguments.
 * @param {AbortSignal} [signal] - the caller's signal.
 * @returns {Promise<{value: unknown, text: string, content: {type: string, text?: string}[]}>} the outcome.
 */
export async function callTool(ctx, name, args, signal = new AbortController().signal, agent) {
  const definition = ctx.get('tools').get(name, agent)
  if (definition === undefined) throw new Error(`tool "${name}" is not registered`)
  const value = await definition.execute(args, { callId: 'test', name, arguments: args, signal, agent: agent ?? { session: { id: 'file-call', header: { cwd: process.cwd() } } } })
  const content = definition.output.render(args, value)
  return {
    value,
    content,
    text: content.filter((block) => block.type === 'text').map((block) => block.text).join('\n'),
  }
}

/**
 * Dispatch one `tools/pre-execute` waterfall exactly as the registry does and
 * report the decision.
 * @param {Context} ctx - the host context.
 * @param {string} toolName - the tool the model called.
 * @returns {Promise<unknown>} the decision, or the value the terminal `next()` produced.
 */
export async function preExecute(ctx, toolName) {
  const exec = { callId: 'test', name: toolName, arguments: {}, signal: new AbortController().signal }
  return ctx.waterfall('tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }))
}

/**
 * Dispose the host and everything mounted under it.
 * @param {Context} ctx - the host context.
 * @returns {Promise<void>} resolves once disposal settles.
 */
export async function shutdown(ctx) {
  await ctx.fiber.dispose()
}
