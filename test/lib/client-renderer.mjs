import { strict as assert } from 'node:assert'
import * as slots from '@deepseek-ai/dsh-client-ui-slots'

/** Resolve the renderer's actual slot request, keeping browser registrations out of Node require. */
export function loadRenderer(capture, clientEntry, external) {
  const id = '@deepseek-ai/dsh-client-ui-slots'
  let browserSlots
  const renderer = capture(clientEntry('@deepseek-ai/dsh-client-ui-renderer'))
  return renderer.factory(name => {
    if (name === id) return slots // 0.2 exposes SlotCore at the package root.
    if (name !== `${id}/client`) return external(name)
    // 0.3 requests /client but registers its factory under the bare package id.
    if (!browserSlots) {
      const definition = capture(clientEntry(id))
      assert.equal(definition.id, id)
      browserSlots = definition.factory(external)
      assert.equal(typeof browserSlots.SlotCore, 'function')
    }
    return browserSlots
  })
}
