/**
 * DSH 0.3.0 PTC root registry boundary.
 *
 * A PTC root is a `PtcToolRegistry` from `@deepseek-ai/dsh-tool-registry-ptc`
 * mounted through `ctx.tools.setRoot()`: the host owns the `run_code` entry and
 * the program allow-loop, and every included tool is a binding instead of a
 * model-direct entry. This module keeps the one construction point the OPS
 * publication layer needs, so no call site builds a bare registry or reads a
 * root through a removed assertion shape. Its program execution follows the
 * 0.3.0 scoped-REPL runtime semantics supplied by the host's PTC runtime; OPS
 * adds no language branch, top-level-return adapter or per-call fallback.
 *
 * @module dsh-ops/ptc/registry
 */
import type { Agent, Context, PtcToolRegistryOptions } from '../host/types.js'
import { isPtcScopeSync, mountPtcRoot } from '../host/tool-registry.js'

/** The model-facing program entry name of a PTC root registry. */
export const PTC_ENTRY_NAME = 'run_code'

/** Options for mounting the PTC root; the entry name defaults to `run_code`. */
export interface PtcRootOptions extends Omit<PtcToolRegistryOptions, 'name'> {
  name?: string
}

/**
 * Select a fresh PTC root registry in `ctx`'s scope.
 *
 * `PtcToolRegistry` reads its call allowance and concurrency limits from the
 * host 0.3.0 registry configuration (`maxSubCallsPerMinute`,
 * `maxParallelSubCalls`); OPS supplies only the entry name and optional runtime.
 * @param ctx - the context whose scope selects the root.
 * @param options - entry overrides passed to the host registry.
 * @returns the disposer that removes the root selection.
 */
export function mountPtcRegistry(ctx: Context, options: PtcRootOptions = {}): () => void {
  return mountPtcRoot(ctx, { ...options, name: options.name ?? PTC_ENTRY_NAME })
}

/**
 * Whether a scope currently selects a PTC root registry.
 * @param tools - the host tools service.
 * @param scope - the agent scope to test.
 * @returns true when the scope's selected root is a PTC registry.
 */
export function ptcRootSelected(tools: unknown, scope?: Agent): boolean {
  return isPtcScopeSync(tools, scope)
}
