/**
 * The installed DSH tool-executor/registry packages.
 *
 * DSH 0.3 renamed `dsh-tool-executor-native`/`-ptc` to
 * `dsh-tool-registry-native`/`-ptc` and replaced the executor classes with
 * registries. Hosts before that split ship the executor packages instead. The
 * helpers below accept either generation so the fixtures and benchmarks keep
 * running against both declared dependency lines.
 *
 * @module dsh-ops/test/executor-packages
 */

/**
 * Import the successor package, or its predecessor when the successor is the
 * package that is absent. A failure inside a present package stays visible.
 * @param {string} current - package name used by DSH 0.3 and later.
 * @param {string} legacy - package name used before DSH 0.3.
 * @returns {Promise<object>} the package namespace.
 */
async function importExecutorPackage(current, legacy) {
  try {
    return await import(current)
  } catch (error) {
    const absent = error?.code === 'ERR_MODULE_NOT_FOUND' && String(error?.message).includes(current)
    if (!absent) throw error
    return import(legacy)
  }
}

/** Native executor (pre-0.3) or native registry (0.3) plugin module. */
export const nativeTools = await importExecutorPackage(
  '@deepseek-ai/dsh-tool-registry-native',
  '@deepseek-ai/dsh-tool-executor-native',
)

/** PTC executor (pre-0.3) or PTC registry (0.3) plugin module. */
export const ptcTools = await importExecutorPackage(
  '@deepseek-ai/dsh-tool-registry-ptc',
  '@deepseek-ai/dsh-tool-executor-ptc',
)

/** JSON-schema to TypeScript conversion shared by both PTC packages. */
export const { jsonSchemaToTs, renderToolsSdk } = ptcTools
