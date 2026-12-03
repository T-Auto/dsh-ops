/**
 * Count the tool-registry view reads a plugin performs.
 *
 * `definitions()` is a shared-service prototype method, so patching the
 * prototype is the only probe every scoped accessor sees: Cordis hands each
 * caller a proxy whose lookups still land on that prototype. The probe is
 * process-wide, therefore a suite must restore it before any other check.
 *
 * @param {object} tools - the tool registry instance returned by the host.
 * @returns {{scopes: () => unknown[], count: () => number, reset: () => void, restore: () => void}}
 *   the recorded view scopes and their controls.
 */
export function probeDefinitions(tools) {
  const proto = Object.getPrototypeOf(tools)
  const original = proto.definitions
  const scopes = []
  proto.definitions = function (scope, toolSet) {
    scopes.push(scope)
    return original.call(this, scope, toolSet)
  }
  return {
    scopes: () => [...scopes],
    count: () => scopes.length,
    reset: () => { scopes.length = 0 },
    restore: () => { proto.definitions = original },
  }
}
