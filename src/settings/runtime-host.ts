/** Mount only package-owned descriptors; the host gateway supplies operator admission. */
import path from 'node:path'
import type { Context } from '../adapter/dsh/types.js'
import type {} from '../adapter/dsh/types.js'
import type { SubprocessRuntime } from '../adapter/dsh/types.js'
import { dshHome, PACKAGE_ROOT } from '../paths.js'
import { RuntimeActions } from './runtime-actions.js'
import type { RuntimeProcessRunner } from './runtime-actions.js'
import { RUNTIME_DESCRIPTORS } from './runtime-contract.js'
import { WizardActions } from './wizard-actions.js'
import type { DefaultPresetResult } from './runtime-contract.js'

declare module '@deepseek-ai/cordis' { interface Context { opsSettings: RuntimeActions } }
export function runtimeProcessRunner(subprocess: Pick<SubprocessRuntime, 'spawn'>, env: NodeJS.ProcessEnv = process.env): RuntimeProcessRunner {
  return async (argv, signal, temp) => {
    let started = false
    try {
      signal.throwIfAborted()
      if (!path.isAbsolute(argv[0] ?? '')) throw new Error('Runtime action requires an absolute executable')
      const child = subprocess.spawn({ argv, cwd: PACKAGE_ROOT, signal, graceMs: 2000,
        stdio: { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' }, env: { DSH_HOME: dshHome(env),
          ...(temp ? { TEMP: temp, TMP: temp, TMPDIR: temp } : {}) } })
      started = true
      const result = await child.done
      return { started, exitCode: result.exitCode, signal: result.signal }
    } catch (error) { return { started, exitCode: null, signal: signal.aborted ? 'aborted' : null,
      error: error instanceof Error ? error.message : String(error) } }
  }
}
/** Reset only the owning row. The profile editor removes an override equal to its inherited config. */
async function restoreRow(owner: Context | undefined, revision: number): Promise<boolean> {
  const entry = owner?.fiber?.entry
  if (!owner || entry?.options.id !== 'dsh-ops' || !Number.isSafeInteger(revision) || revision < 0) return false
  try {
    const editor = owner.get('configEditor'), settings = owner.get('settings')
    if (!editor || !settings) return false
    await editor.edit(entry, (_current, inherited) => {
      const row = settings.describe().find((item: { ns: string }) => item.ns === 'dsh-ops')
      if (!inherited || owner.fiber.entry !== entry || row?.revision !== revision) throw new Error('OPS configuration changed')
      return inherited
    })
    return true
  } catch { return false }
}

export function mountRuntimeSettings(root: Context, options: { owner?: Context; config?: () => unknown;
  applyDefaultPreset?: () => Promise<DefaultPresetResult> } = {}): void {
  root.inject(['typert', 'subprocess'], ctx => {
    // The wizard needs the live context (model, tool and settings services) plus the
    // composed row config, so it is built here rather than inside the shell actions.
    const wizard = new WizardActions({ context: ctx, ...(options.config === undefined ? {} : { config: options.config }) })
    const service = new RuntimeActions({ run: runtimeProcessRunner(ctx.subprocess), wizard,
      config: options.config, applyDefaultPreset: options.applyDefaultPreset, restore: revision => restoreRow(options.owner, revision) })
    ctx.provide('opsSettings', service)
    ctx.typert.register({ package: 'dsh-ops', face: 'host', schemas: [], model: { services: [], events: [], objects: [] }, invocations: RUNTIME_DESCRIPTORS })
    ctx.effect(() => () => service.dispose(), 'dsh-ops: runtime settings actions')
  })
}
