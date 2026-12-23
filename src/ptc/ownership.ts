import type { Context, Agent } from '../host/types.js'
import { ownScopes } from '../publication/ownership.js'
export const ownPtcScopes = (ctx: Context, changed: () => void, allows?: (agent: Agent) => boolean) => ownScopes(ctx, 'ptc', changed, allows)
