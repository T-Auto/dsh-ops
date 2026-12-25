/** DSH 0.3.0 working-directory boundary. */
import path from 'node:path'
import type { Agent, Context, Session } from './types.js'

export interface DirectoryBasis { readonly cwd: string; readonly source: 'workingDirectory' }

interface DirectoryService {
  ensure(agent: Agent, signal?: AbortSignal): Promise<string>
  get(session: Session): string
}

/**
 * Resolve the host's live directory service through the service lookup.
 *
 * A plugin that did not declare the directory injection (and a plain host
 * fixture) must still be able to resolve the authoritative cwd: `ctx.get`
 * binds the caller's scope while leaving injection to the mounting row. The
 * shell and file bridges therefore never depend on the caller's inject list.
 */
function directory(ctx: Context): DirectoryService {
  const service = ctx.get('workingDirectory') as DirectoryService | undefined
  if (service === undefined || service === null) {
    throw new Error('EXECUTOR_UNAVAILABLE: the DSH workingDirectory service is required.')
  }
  return service
}

function absolute(cwd: unknown): string {
  if (typeof cwd !== 'string' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
    throw new Error('EXECUTOR_UNAVAILABLE: an authoritative absolute session cwd is required.')
  }
  return cwd
}

export async function resolveSessionDirectory(ctx: Context, agent: Agent | undefined, signal?: AbortSignal): Promise<DirectoryBasis> {
  signal?.throwIfAborted()
  if (!agent) throw new Error('EXECUTOR_UNAVAILABLE: an authoritative agent is required.')
  const cwd = absolute(await directory(ctx).ensure(agent, signal))
  signal?.throwIfAborted()
  return { cwd, source: 'workingDirectory' }
}

export function currentSessionDirectory(ctx: Context, session: Session): string {
  return absolute(directory(ctx).get(session))
}
