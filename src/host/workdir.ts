/** DSH 0.3.0 working-directory boundary. */
import path from 'node:path'
import type { Agent, Context, Session } from './types.js'

export interface DirectoryBasis { readonly cwd: string; readonly source: 'workingDirectory' }

function absolute(cwd: unknown): string {
  if (typeof cwd !== 'string' || cwd.includes('\0') || !path.isAbsolute(cwd)) {
    throw new Error('EXECUTOR_UNAVAILABLE: an authoritative absolute session cwd is required.')
  }
  return cwd
}

export async function resolveSessionDirectory(ctx: Context, agent: Agent | undefined, signal?: AbortSignal): Promise<DirectoryBasis> {
  signal?.throwIfAborted()
  if (!agent) throw new Error('EXECUTOR_UNAVAILABLE: an authoritative agent is required.')
  const cwd = absolute(await ctx.workingDirectory.ensure(agent, signal))
  signal?.throwIfAborted()
  return { cwd, source: 'workingDirectory' }
}

export function currentSessionDirectory(ctx: Context, session: Session): string {
  return absolute(ctx.workingDirectory.get(session))
}
