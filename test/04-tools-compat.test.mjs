/** DSH 0.4 ToolsService shape: getRegistration, registrations, include, setHosts (#1332). */
import {
  assertToolDialect, buildToolStepSnapshot, is04Tools, isAlpha3Tools, registerConditional,
  toolConditionalDefinitions, toolDefinitions, toolExecutable, toolLookup, toolNameView, toolCatalog,
} from '../lib/adapter/dsh/tools-compat.js'
import { assert, test, report } from './lib/harness.mjs'

class Reference04Tools {
  constructor() {
    this.layers = new WeakMap()
    this.counts = { getRegistration: 0, registrationsGetAll: 0, include: 0, get: 0 }
  }

  declare(scope, parent) {
    const layer = { parent, direct: new Map(), includes: [] }
    this.layers.set(scope, layer)
    return layer
  }

  layer(scope) {
    return scope === undefined || scope === null ? undefined : this.layers.get(scope)
  }

  chain(scope) {
    const chain = []
    for (let current = scope; current !== undefined && current !== null; current = this.layer(current)?.parent) {
      chain.push(current)
    }
    return chain
  }

  visibleEntries(scope) {
    const entries = new Map()
    for (const current of this.chain(scope)) {
      const layer = this.layer(current)
      for (const [name, definition] of layer.direct) entries.set(name, definition)
      for (const source of layer.includes) {
        for (const definition of source.getAll(scope) ?? []) entries.set(definition.name, definition)
      }
    }
    return entries
  }

  registration(name, scope) {
    for (const current of this.chain(scope)) {
      const layer = this.layer(current)
      if (layer.direct.has(name)) return layer.direct.get(name)
      for (const source of layer.includes) {
        const found = source.get?.(name, scope)
        if (found !== undefined) return found
      }
    }
    return undefined
  }

  service(scope) {
    const host = this
    const bound = scope
    return {
      register(definition, ...rest) {
        if (rest.length > 0) throw new Error('DSH 0.4 ToolsService.register accepts one argument')
        host.layer(bound).direct.set(definition.name, definition)
        return () => { host.layer(bound).direct.delete(definition.name) }
      },
      include(source) {
        host.counts.include += 1
        host.layer(bound).includes.push(source)
        return () => {
          const includes = host.layer(bound).includes
          const index = includes.indexOf(source)
          if (index >= 0) includes.splice(index, 1)
        }
      },
      getRegistration(name, viewing) {
        host.counts.getRegistration += 1
        return host.registration(name, viewing ?? bound)
      },
      get(name, viewing) {
        host.counts.get += 1
        return host.registration(name, viewing ?? bound)
      },
      getAll(viewing) {
        return [...host.visibleEntries(viewing ?? bound).values()]
      },
      names(viewing) {
        const names = new Set(host.visibleEntries(viewing ?? bound).keys())
        return { known: names, restrictable: names }
      },
      visible(viewing) {
        return host.visibleEntries(viewing ?? bound)
      },
      setHosts() { return () => {} },
      setRoot() { return () => {} },
      restrict() { return () => {} },
      guard() { return () => {} },
      registrations: {
        get(name, viewing) {
          host.counts.getRegistration += 1
          return host.registration(name, viewing ?? bound)
        },
        getAll(viewing) {
          host.counts.registrationsGetAll += 1
          return [...host.visibleEntries(viewing ?? bound).values()]
        },
      },
    }
  }
}

function definition(name) {
  return {
    name,
    description: name,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: () => [] },
    execute: async () => 'ok',
  }
}

function fixture() {
  const host = new Reference04Tools()
  const parent = {}
  const child = {}
  const sibling = {}
  host.declare(parent)
  host.declare(child, parent)
  host.declare(sibling)
  return {
    host, parent, child, sibling,
    parentTools: host.service(parent),
    childTools: host.service(child),
    siblingTools: host.service(sibling),
  }
}

await test('recognizes the 0.4 registry dialect without claiming 0.3 or legacy shapes', () => {
  const { parentTools } = fixture()
  assert.equal(is04Tools(parentTools), true)
  assert.equal(isAlpha3Tools(parentTools), true, '0.4 stays on the registry path')
  const alpha3 = { registered() {}, include() {}, setHosts() {}, registrations: { getAll: () => [] } }
  assert.equal(is04Tools(alpha3), false)
  assert.equal(isAlpha3Tools(alpha3), true)
  const legacy = { definitions: () => [], executable: () => undefined, get: () => undefined }
  assert.equal(is04Tools(legacy), false)
  assert.equal(isAlpha3Tools(legacy), false)
  assert.equal(assertToolDialect(parentTools), parentTools)
})

await test('looks up a 0.4 registration through getRegistration across Native and PTC roots', () => {
  const { host, parent, parentTools } = fixture()
  const direct = definition('direct')
  parentTools.register(direct)
  assert.equal(toolLookup(parentTools, 'direct', parent), direct)
  assert.ok(host.counts.getRegistration > 0, 'toolLookup must use the 0.4 getRegistration reader')
})

await test('keeps conditional registrations registered-but-unadmitted through include and getRegistration', () => {
  const { host, parent, child, sibling, parentTools } = fixture()
  const conditional = definition('conditional')
  const enabled = { flag: true }
  const disabled = { flag: false }
  host.declare(enabled, parent)
  host.declare(disabled, parent)
  const enabledTools = host.service(enabled)
  const disabledTools = host.service(disabled)
  const dispose = registerConditional(parentTools, conditional, {
    whenSync: scope => scope !== disabled,
  })
  assert.ok(host.counts.include > 0, '0.4 must register through include, not register(def, options)')
  assert.equal(toolLookup(parentTools, 'conditional', parent), conditional)
  assert.equal(toolLookup(parentTools, 'conditional', enabled), conditional)
  assert.equal(toolExecutable(parentTools, 'conditional', enabled), conditional)
  assert.equal(toolExecutable(parentTools, 'conditional', disabled), undefined)
  assert.equal(toolDefinitions(parentTools, enabled).some(item => item.name === 'conditional'), true)
  assert.equal(toolDefinitions(parentTools, disabled).some(item => item.name === 'conditional'), true,
    'the registered view still lists an unadmitted conditional')
  assert.equal(toolConditionalDefinitions(parentTools, disabled).some(item => item.name === 'conditional'), true)
  assert.equal(toolConditionalDefinitions(parentTools, sibling).some(item => item.name === 'conditional'), false,
    'a sibling scope must not inherit the conditional')
  assert.equal(toolDefinitions(parentTools, sibling).some(item => item.name === 'conditional'), false)
  assert.equal(toolExecutable(enabledTools, 'conditional', enabled), conditional)
  assert.equal(toolExecutable(disabledTools, 'conditional', disabled), undefined)
  assert.ok(host.counts.registrationsGetAll > 0, 'the registered view reads registrations.getAll')
  assert.equal(toolCatalog(parentTools).some(item => item.name === 'conditional'), true)
  const view = toolNameView(parentTools, enabled)
  assert.equal(view?.known?.has('conditional'), true)

  const step = buildToolStepSnapshot(parentTools, enabled)
  assert.ok(step)
  assert.equal(step.declares(conditional), true)
  assert.equal(toolExecutable(parentTools, 'conditional', enabled, step), conditional)
  const disabledStep = buildToolStepSnapshot(parentTools, disabled)
  assert.equal(disabledStep.declares(conditional), false)
  assert.equal(toolExecutable(parentTools, 'conditional', disabled, disabledStep), undefined)
  assert.equal(toolDefinitions(parentTools, enabled, step).some(item => item.name === 'conditional'), true)

  dispose()
  assert.equal(toolLookup(parentTools, 'conditional', parent), undefined)
  assert.equal(toolDefinitions(parentTools, enabled).some(item => item.name === 'conditional'), false)
  assert.equal(toolCatalog(parentTools).some(item => item.name === 'conditional'), false)
  assert.equal(toolExecutable(parentTools, 'conditional', enabled), undefined)
})

await test('a conditional without whenSync registers unconditionally on 0.4', () => {
  const { parentTools } = fixture()
  const unconditional = definition('unconditional')
  parentTools.register = (item, ...rest) => {
    if (rest.length > 0) throw new Error('expected a single argument')
    return () => item
  }
  const dispose = registerConditional(parentTools, unconditional, { when: async () => false })
  assert.equal(typeof dispose, 'function')
  dispose()
})

report('04-tools-compat')