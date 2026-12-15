import { randomUUID } from 'node:crypto'
import * as core from '@deepseek-ai/dsh-session'

// Older installations ship the store in core and have neither split package.
const legacy = 'SessionStore' in core
const store = legacy ? core : await import('@deepseek-ai/dsh-session-store')
export const { appendPluginRecord } = store
export const sessionPlugins = []
let arrayData
if (!legacy) {
  const { SessionDataService, ArraySessionData } = await import('@deepseek-ai/dsh-session-data')
  arrayData = (service, header, { seed, inheritedEventCount } = {}) => {
    const log = core.checkSessionLog(header.id, header, seed, inheritedEventCount, 'snapshot')
    return new ArraySessionData(log, service)
  }
  // AgentLoop calls sessionData.create. These hosts own only fresh, in-memory logs.
  class MemorySessionData extends SessionDataService {
    async createData(header, options) {
      return arrayData(this, header, options)
    }
  }
  sessionPlugins.push(MemorySessionData)
}
sessionPlugins.push(store.SessionStore)

export function createSession(ctx, id, options) {
  const sessions = ctx.get('sessions')
  if (legacy) return sessions.create(id, options)
  // Keep synchronous fixture creation and bind detach to the owning fiber, as
  // the original SessionStore.create did. The store installs its projections.
  const header = core.buildSessionHeader(id ?? randomUUID(), options?.meta)
  const data = arrayData(ctx.get('sessionData'), header, options)
  const session = sessions.prepare(data, { mode: 'create' })
  ctx.effect(function* () {
    yield sessions.enter(session)
    sessions.announce(session)
  }, 'sessions.create()')
  return session
}

export function replaySession(ctx, header, seed) {
  if (legacy) return store.Session.create(header.id, seed, header)
  const data = arrayData(ctx.get('sessionData'), header, { seed })
  return store.Session.fromData(data, { mode: 'restore' })
}
