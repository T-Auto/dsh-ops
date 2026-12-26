/** DSH 0.3.0 sandbox-policy boundary: resolve per-session policy and register writable roots. */
import type { Context, SandboxExecutionPolicy, Session } from './types.js'

export function resolveSessionPolicy(ctx: Context, session: Session): SandboxExecutionPolicy {
  return ctx.sandboxPolicy.resolve({ session })
}

export function registerWritableRoot(ctx: Context, session: Session, directory: string): () => void {
  return ctx.sandboxPolicy.registerWritableRoot(session, directory)
}
