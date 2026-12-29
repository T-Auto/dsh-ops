/** Native file worker bridge. The host owns path resolution and DSH authority. */
import type { Context } from '../host/types.js'
import type { SubprocessRuntime } from '../host/types.js'
import type { SandboxPolicyService } from '../host/types.js'
import type { ToolRunContext } from '../host/types.js'
import type { FileSystem, FsTarget, FsInfo, FsObservation } from '../host/types.js'
import type { SandboxExecutionPolicy } from '../host/types.js'
import type { EffectState } from '../kernel/outcome.js'
import type { WorkerInvokeConfig } from './boundary.js'
import { record, errorText } from './boundary.js'
import { indexCacheRequest, workerEnvelope } from './protocol.js'
import path from 'node:path'
import { credentialPath, credentialRefusal, credentialRoots } from '../credential-policy.js'
import { ensureSessionTemp, sessionTempDir } from '../session-temp.js'
import { denied, authorityChanged, normalizeNativeDenial, credentialDenied } from '../permissions.js'
import { inside, anchoredPath, sessionAnchors, sameAuthority, fileWriteRoots } from '../authority-paths.js'
import { exchangePooled } from './worker-pool.js'
import { resolveWorker } from './runtime.js'
import { FILE_MUTATIONS } from '../policy.js'
import { normalizeArguments, resolveContinuation } from '../capabilities/arguments.js'
import { resolveReadFiles } from './read-files.js'
import { withCallBudget, CallBudgetError } from '../kernel/call-budget.js'
import { InvocationDeadlineError } from '../lifecycle/invocations.js'
import { withResultSession } from '../kernel/result-lifecycle.js'
import { resultStorage } from '../kernel/result-storage.js'
import { resolveSessionDirectory } from '../host/service.js'
import { tryWslRead } from './wsl-worker.js'
import { rootOf } from '../host/service.js'

export { resolveWorker }

export function failure(code: string, message: string, phase = 'preflight', effectState: EffectState = 'none') {
  return { status: code === 'POLICY_DENIED' ? 'rejected' : 'error', phase,
    changed: 0, matched: 0, skipped: 0, failed: 0, complete: false, omitted: 0,
    error: { code, phase, retryable: false, effectState,
      nextAction: effectState === 'none' ? 'Correct the request or restore host authority.' : 'Inspect the result; do not blindly retry after an unknown effect.', message } }
}

function absoluteTarget(raw: unknown, cwd: string): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.includes('\0')) return undefined
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(cwd, raw)
}
type Observation = { target: FsTarget; info: FsInfo | undefined }

/** Host `fs` service, when the deployment has one; observation is skipped without it. */
function hostFs(ctx: Context): FileSystem | undefined {
  try {
    const service = ctx.get('fs')
    return typeof service?.resolve === 'function' && typeof service?.stat === 'function' ? service : undefined
  } catch { return undefined }
}

/** Resolve and stat one path through the host provider, as host read does before reading. */
async function hostObservation(fsService: FileSystem | undefined, file: string, cwd: string, signal: AbortSignal): Promise<Observation | undefined> {
  if (!fsService) return undefined
  try {
    const target = await fsService.resolve(file, { cwd, signal })
    return { target, info: await fsService.stat(target, signal) }
  } catch { return undefined }
}

/** Record an observation in the host's read-before-edit table; best effort, never fails the call. */
function emitObserved(ctx: Context, observed: Observation | undefined, exec: ToolRunContext): void {
  if (!observed) return
  const { target, info } = observed
  const observation: FsObservation | undefined = info === undefined ? { kind: 'absent' }
    : info.type === 'file' && info.version ? { kind: 'present', version: info.version } : undefined
  if (!observation) return
  try { ctx.emit('fs/observed', target, observation, exec) } catch { /* the completed effect stands */ }
}

/** Refresh host observations for files a completed replace wrote (#17). */
async function observeReplaced(ctx: Context, fsService: FileSystem | undefined, value: Record<string, unknown>, cwd: string, exec: ToolRunContext, signal: AbortSignal): Promise<void> {
  if (!fsService || value?.status !== 'completed' || value.dryRun || !(Number(value.changed) > 0) || !Array.isArray(value.items)) return
  for (const item of value.items) {
    if (!record(item) || typeof item.path !== 'string') continue
    const observed = await hostObservation(fsService, item.path, cwd, signal)
    // A size mismatch means another writer landed after our publish; leave the host to report stale.
    if ((item.removed && observed && observed.info === undefined) || (observed?.info?.type === 'file' && observed.info.size === item.bytesAfter)) emitObserved(ctx, observed, exec)
  }
}

export async function invoke(ctx: Context, file: string, tool: string, args: unknown, exec: ToolRunContext, signal?: AbortSignal, config?: WorkerInvokeConfig): Promise<unknown> {
  try {
    const session = exec?.agent?.session
    if (!session?.id) return failure('EXECUTOR_UNAVAILABLE', 'An authoritative session identity is required.')
    return await withResultSession(ctx, session, signal, currentSignal =>
      withCallBudget(rootOf(ctx), String(session.id), currentSignal,
        async () => {
          const basis = await resolveSessionDirectory(ctx, exec.agent, currentSignal)
          const value = await invokeTrusted(ctx, file, tool, args, exec, currentSignal, basis.cwd, config)
          // Credential refusals deliberately disclose no absolute path, including ancestors.
          if (record(value) && record(value.error) && value.error.code === 'CREDENTIAL_DENIED') return value
          return { ...value as Record<string, unknown>, resolvedFrom: basis.cwd, cwdSource: basis.source }
        }))
  }
  catch (error) {
    if (error instanceof CallBudgetError) {
      const value = failure(error.code, error.message)
      value.error.nextAction = error.message
      return value
    }
    return failure('EXECUTOR_UNAVAILABLE', 'DSH file authority or preparation is unavailable; no unrestricted fallback was attempted.')
  }
}
async function invokeTrusted(ctx: Context, file: string, tool: string, args: unknown, exec: ToolRunContext, signal: AbortSignal, cwd: string, config?: WorkerInvokeConfig): Promise<unknown> {
  const session = exec?.agent?.session
  if (!session?.id || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return failure('EXECUTOR_UNAVAILABLE', 'An authoritative session identity and cwd are required.')
  const policyService: SandboxPolicyService | undefined = ctx.get('sandboxPolicy')
  const subprocess: SubprocessRuntime | undefined = ctx.get('subprocess')
  if (!policyService?.resolve || !subprocess?.spawn) return failure('EXECUTOR_UNAVAILABLE', 'DSH policy and subprocess services are required.')
  let policy: SandboxExecutionPolicy
  try { policy = policyService.resolve({ session }) } catch { return failure('EXECUTOR_UNAVAILABLE', 'DSH policy resolution failed.') }
  if (!['read-only', 'workspace-write', 'danger-full-access'].includes(policy?.mode)
    || typeof policy.workspaceRoot !== 'string' || !path.isAbsolute(policy.workspaceRoot)) return failure('EXECUTOR_UNAVAILABLE', 'Invalid authoritative DSH policy.')

  const resolvedContinuation = resolveContinuation(tool, args)
  if (resolvedContinuation.error) return failure('INVALID_ARGUMENT', resolvedContinuation.error)
  args = normalizeArguments(tool, resolvedContinuation.args)
  if (!record(args)) return failure('INVALID_ARGUMENT', 'Arguments must be an object.')
  const mutates = (FILE_MUTATIONS as readonly string[]).includes(tool)
  const reads = tool === 'read_files' ? resolveReadFiles(args, cwd) : undefined
  if (reads && 'error' in reads) return failure('INVALID_ARGUMENT', reads.error)
  const operationPath = absoluteTarget(args?.path ?? '.', cwd)
  if (!operationPath) return failure('INVALID_ARGUMENT', 'path must be a non-empty path.')
  // Credential locations are refused before the worker is spawned, so no read of one ever reaches a
  // result. On by default; a row can turn the fence off for itself (report: credential fence).
  if ((config?.denyCredentialReads ?? true) !== false) {
    for (const target of reads ? reads.files.map(file => file.path) : [operationPath]) {
      const verdict = credentialPath(target)
      if (verdict.denied) {
        const refusal = credentialRefusal(target, verdict.matched)
        return credentialDenied(refusal.message)
      }
    }
  }
  const destination = ['copy', 'move'].includes(tool) ? absoluteTarget(args?.to, cwd) : undefined
  if (['copy', 'move'].includes(tool) && !destination) return failure('INVALID_ARGUMENT', 'to must be a non-empty path.')
  if (destination && (config?.denyCredentialReads ?? true) !== false) {
    const verdict = credentialPath(destination)
    if (verdict.denied) {
      const refusal = credentialRefusal(destination, verdict.matched)
      return credentialDenied(refusal.message)
    }
  }
  // The temporary root is the session's OWN directory, not the shared system temp: the host sandbox
  // grants `/tmp` to workspace-write on Linux, so endorsing the whole directory here would let one
  // session replace another session's temporary files. The kernel still allows more than this fence
  // does; the fence is deliberately the narrower of the two.
  const privateTemp = sessionTempDir(session.id)
  const anchors = sessionAnchors(policy, cwd)
  const trustedPath = (value: string): string => anchoredPath(value, anchors)
  const writeRoots = fileWriteRoots(policy, privateTemp, cwd)
  const writeTargets = tool === 'copy' && destination ? [destination] : [operationPath, ...(destination ? [destination] : [])]
  const requiredMode = (current: SandboxExecutionPolicy): 'workspace-write' | 'danger-full-access' => {
    const roots = fileWriteRoots(current, privateTemp, cwd)
    return writeTargets.every(target => roots.some(root => inside(root, anchoredPath(target, sessionAnchors(current, cwd)))))
      ? 'workspace-write' : 'danger-full-access'
  }
  if (mutates && policy.mode === 'read-only') return denied(policy, tool, requiredMode(policy), 'The user selected read-only; no files were changed.')
  if (mutates && policy.mode === 'workspace-write') {
    for (const target of writeTargets) {
      const identity = trustedPath(target)
      if (!writeRoots.some(root => inside(root, identity))) {
        return denied(policy, `${tool} outside the workspace, explicit writable roots or this session's temporary directory`, 'danger-full-access', 'The user authorized workspace writes only; no files were changed.')
      }
      if (inside(writeRoots[1], identity)) {
        const created = ensureSessionTemp(writeRoots[1])
        if (!created.ok) return failure('EXECUTOR_UNAVAILABLE', created.message)
      }
    }
  }

  // Do NOT realpath the caller's parents here: that would erase a symlink/junction before
  // the no-follow native traversal could reject it (especially on create-only writes).
  const workerArgs = reads
    ? { ...args, files: reads.files.map(file => ({ ...file, path: trustedPath(file.path) })) }
    : { ...args, path: trustedPath(operationPath), ...(destination ? { to: trustedPath(destination) } : {}) }
  // Traversals skip credential directories by identity, so a glob or grep cannot even name a private
  // key that sits below one.
  const denyRoots = (config?.denyCredentialReads ?? true) !== false ? credentialRoots() : []
  const storage = await resultStorage(ctx, session, exec.agent, file, tool, policy, denyRoots,
    (config?.denyCredentialReads ?? true) !== false, signal).catch(() => undefined)
  const envelope = workerEnvelope('file', { root: trustedPath(cwd), scope: String(session.id), tool, args: workerArgs, read_only: policy.mode === 'read-only', deny_roots: denyRoots, deny_credential_names: (config?.denyCredentialReads ?? true) !== false, ...(policy.mode === 'workspace-write' ? { write_roots: writeRoots } : {}), ...indexCacheRequest({ enabled: config?.indexCache === true }) }, config?.toolCallTimeoutMs, storage)
  const input = JSON.stringify(envelope)
  if (Buffer.byteLength(input) > 2 * 1024 * 1024) return failure('OUTPUT_LIMIT', tool === 'write_file'
    ? 'write_file content makes the request exceed the 2 MiB byte budget; split it into smaller writes.'
    : 'Request exceeds the 2 MiB byte budget.')
  let spawned = false
  try {
    // Trusted, fixed file operations follow DSH fs-sandbox's policy fence,
    // not an arbitrary-code runner. The worker accepts data, never shell/code.
    // This is the only file execution path, not a sandbox-failure fallback.
    const argv = [file]
    signal?.throwIfAborted?.()
    const fsService = hostFs(ctx)
    // Stat before reading, like host read: a concurrent change records the older version and fails stale later.
    const readObservation = ['inspect_local_file', 'stat'].includes(tool) ? await hostObservation(fsService, operationPath, cwd, signal) : undefined
    const readObservations = reads ? await Promise.all(reads.files.map(file => hostObservation(fsService, file.path, cwd, signal))) : []
    signal?.throwIfAborted?.()
    const current = policyService.resolve({ session })
    if (!sameAuthority(current, policy)) {
      if (!['read-only', 'workspace-write', 'danger-full-access'].includes(current?.mode) || !path.isAbsolute(current?.workspaceRoot ?? '')) return failure('EXECUTOR_UNAVAILABLE', 'Invalid authoritative DSH policy after preparation.')
      const required = mutates ? requiredMode(current) : undefined
      if (mutates && (current.mode === 'read-only' || (current.mode === 'workspace-write' && required === 'danger-full-access'))) return denied(current, tool, required, 'Authority changed during preparation; no files were changed.')
      return authorityChanged(current, tool)
    }
    const delegated = await tryWslRead(subprocess, file, envelope, cwd, signal, () => {
      const latest = policyService.resolve({ session })
      return sameAuthority(latest, policy)
    }, config)
    let transportInput = input
    if (signal.aborted) return failure('CANCELLED', 'The file call was cancelled before backend admission or result publication.')
    const latest = policyService.resolve({ session })
    if (!sameAuthority(latest, policy)) {
      if (!['read-only', 'workspace-write', 'danger-full-access'].includes(latest?.mode) || !path.isAbsolute(latest?.workspaceRoot ?? '')) return failure('EXECUTOR_UNAVAILABLE', 'Invalid authoritative DSH policy after WSL preparation.')
      const required = mutates ? requiredMode(latest) : undefined
      if (mutates && (latest.mode === 'read-only' || (latest.mode === 'workspace-write' && required === 'danger-full-access'))) return denied(latest, tool, required, 'Authority changed during preparation; no files were changed.')
      return authorityChanged(latest, tool)
    }
    if (!delegated.handled) {
      if (signal.aborted || delegated.remainingMs < 1) return failure('TIMEOUT', 'The original call budget expired during WSL preparation; no replay was attempted.')
      transportInput = JSON.stringify({ ...envelope, budget: { ...envelope.budget, timeoutMs: delegated.remainingMs } })
    }
    const result = delegated.handled ? { readers: true, interrupted: false, lossy: false, exitCode: 0, stderr: '', value: delegated.value, invalid: undefined }
      : await exchangePooled(ctx, subprocess, file, cwd, transportInput, envelope.budget.maxBytes, delegated.remainingMs, signal, () => { spawned = true })
    if (!result.readers) return failure('RESULT_UNKNOWN', mutates ? 'Worker output readers are unavailable; inspect postconditions.' : 'Read-only worker output readers are unavailable; no files were changed.', 'verify', mutates ? 'unknown' : 'none')
    if (result.interrupted) {
      const code = mutates ? 'RESULT_UNKNOWN' : signal.reason instanceof InvocationDeadlineError ? 'TIMEOUT' : signal.aborted ? 'ABORTED' : 'RESULT_UNKNOWN'
      const message = mutates ? 'Worker interrupted; inspect postconditions.' : code === 'TIMEOUT' ? 'Read-only worker deadline expired; no files were changed.'
        : code === 'ABORTED' ? 'Read-only worker was cancelled; no files were changed.' : 'Read-only worker was interrupted; no files were changed.'
      return failure(code, message, 'execute', mutates ? 'unknown' : 'none')
    }
    if (result.lossy) return failure('OUTPUT_LIMIT', mutates ? 'Worker output exceeded the byte budget; operation facts may have changed.' : 'Read-only worker output exceeded the byte budget; no files were changed.', 'verify', mutates ? 'unknown' : 'none')
    if (result.exitCode !== 0) return failure(mutates ? 'RESULT_UNKNOWN' : 'EXECUTOR_UNAVAILABLE', `Worker did not return a settled result: ${result.stderr.slice(0, 500)}${mutates ? '' : '; no files were changed.'}`, 'execute', mutates ? 'unknown' : 'none')
    if (result.invalid === 'json') return failure('RESULT_UNKNOWN', mutates ? 'Worker returned invalid JSON; inspect postconditions.' : 'Read-only worker returned invalid JSON; no files were changed.', 'verify', mutates ? 'unknown' : 'none')
    if (!result.value) return failure('RESULT_UNKNOWN', mutates ? 'Worker returned a non-object result; inspect postconditions.' : 'Read-only worker returned a non-object result; no files were changed.', 'verify', mutates ? 'unknown' : 'none')
    const value = result.value
    // Report reads/writes to the host's read-before-edit table, exactly like host read/edit. (#17)
    if (['inspect_local_file', 'stat'].includes(tool) && value?.status === 'completed') emitObserved(ctx, readObservation, exec)
    if (reads && Array.isArray(value?.items)) {
      for (const [index, item] of value.items.entries()) {
        if (record(item) && item.status === 'completed') emitObserved(ctx, readObservations[index], exec)
      }
    }
    if (mutates) await observeReplaced(ctx, fsService, value, cwd, exec, signal)
    const normalized = normalizeNativeDenial(value, policy, tool, mutates ? requiredMode(policy) : 'workspace-write')
    return { ...normalized, sandbox: { mode: policy.mode, enforcement: 'policy', boundary: 'trusted-native-file-operations' } }
  } catch (error) {
    return failure(spawned && mutates ? 'RESULT_UNKNOWN' : 'EXECUTOR_UNAVAILABLE', `DSH trusted file executor failed; this is not a user authorization denial. ${errorText(error)}`, 'execute', spawned && mutates ? 'unknown' : 'none')
  }
}
