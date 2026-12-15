import assert from 'node:assert/strict'
import { presetOf } from '../lib/consumer/identity.js'

const view = {}
const session = { header: { agentPreset: 'header' }, readonlyView: () => view }
const agent = { ctx: {}, session }
const calls = []
const registry = { composedPreset(ctx) {
  calls.push('registry')
  return ctx === agent.ctx ? 'composed' : undefined
} }
const legacy = { stateOf(subject, key) {
  calls.push('legacy')
  return subject === session && key === 'agentPreset' ? 'old' : undefined
} }
function data(value, error = false) {
  return { getState(subject, key) {
    calls.push('data')
    if (subject !== view || key !== 'agentPreset' || value === undefined) return undefined
    return { value, meta: { seq: 0, stateVersion: 1, registered: true, error } }
  } }
}
function check(services, expected, reads, subject = agent) {
  calls.length = 0
  assert.equal(presetOf({ get: name => services[name] }, subject), expected)
  assert.deepEqual(calls, reads)
}

const both = { sessionData: data('new'), sessionProjections: legacy }
check({ ...both, agentPresets: registry }, 'composed', ['registry'])
check(both, 'new', ['data'])
check({ sessionData: data('new') }, 'new', ['data'])
check({ sessionProjections: legacy }, 'old', ['legacy'])
check({ ...both, agentPresets: { composedPreset: () => '' } }, 'new', ['data'])
for (const value of [undefined, null, '', 42]) {
  check({ ...both, sessionData: data(value) }, 'old', ['data', 'legacy'])
}
check({ ...both, sessionData: data('stale', true) }, 'old', ['data', 'legacy'])
check({ ...both, sessionData: { getState() { throw new Error('unavailable') } } }, 'old', ['legacy'])
check({ sessionData: data(null), sessionProjections: { stateOf: () => undefined } }, 'header', ['data'])
check({}, 'header', [])
check({}, undefined, [], { ctx: {}, session: {} })
