/** One tool contract: the JS catalogue is the 20-item source, the Rust enum mirrors it. */
import fs from 'node:fs'
import path from 'node:path'
import { CAPABILITIES, capability } from '../lib/capabilities/registry.js'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'

const read = name => fs.readFileSync(path.join(PACKAGE_ROOT, name), 'utf8')
const TOOL_RS = 'native/crates/ops-protocol/src/tool.rs'
const toolSource = read(TOOL_RS)

/** Extract the brace-balanced body of the first block whose text starts with `needle`, comments removed. */
function block(source, needle) {
  const start = source.indexOf(needle)
  assert.notEqual(start, -1, `missing block: ${needle}`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index).replace(/\/\/[^\n]*/gu, '')
    }
  }
  throw new Error(`unbalanced block: ${needle}`)
}

/** Extract the bracketed body of the `pub const ALL` array literal. */
function catalogueArray() {
  const start = toolSource.indexOf('pub const ALL')
  assert.notEqual(start, -1, 'missing pub const ALL')
  const open = toolSource.indexOf('[', toolSource.indexOf('=', start))
  const close = toolSource.indexOf(']', open)
  assert.ok(open !== -1 && close !== -1, 'pub const ALL must be an array literal')
  return toolSource.slice(open + 1, close).replace(/\/\/[^\n]*/gu, '')
}

/** `Tool::Variant => "wire"` arms from the raw-name match. */
function wireNames() {
  const arms = [...block(toolSource, 'pub const fn raw_name').matchAll(/Tool::([A-Za-z0-9_]+)\s*=>\s*"([a-z0-9_]+)"/gu)]
  return new Map(arms.map(([, variant, wire]) => [variant, wire]))
}

/** `Tool::Variant | ... => bool` arms from a match method on the enum. */
function matchLeaves(method) {
  const body = block(toolSource, method)
  const leaves = new Map()
  const arms = body.split('=>')
  for (let index = 0; index + 1 < arms.length; index += 1) {
    const pattern = arms[index].replace(/^[\s\S]*?\bTool::/u, 'Tool::')
    const leaf = arms[index + 1].trim().split(/[,\s]/u)[0]
    for (const [, variant] of pattern.matchAll(/Tool::([A-Za-z0-9_]+)/gu)) leaves.set(variant, leaf)
  }
  return leaves
}

await test('the JS catalogue defines exactly twenty tool contracts with unique names', () => {
  assert.equal(CAPABILITIES.length, 20)
  assert.equal(new Set(CAPABILITIES.map(entry => entry.rawName)).size, 20)
  for (const name of ['inspect_local_file', 'read_files', 'glob', 'grep', 'read_table', 'read_docx', 'read_pdf', 'result', 'batch', 'load_sdk', 'discover_tools', 'bash']) {
    assert.equal(capability(name)?.rawName, name)
  }
})

await test('the Rust enum variants and wire names mirror the JS catalogue exactly', () => {
  const variants = block(toolSource, 'pub enum Tool').split(',').map(part => part.replace(/[^A-Za-z0-9_]/gu, '')).filter(Boolean)
  assert.equal(variants.length, 21, 'twenty capabilities plus the worker-only discover_tool selector')
  const wire = wireNames()
  assert.equal(wire.size, 21)
  assert.deepEqual(variants.map(variant => wire.get(variant)).sort(),
    [...CAPABILITIES.map(entry => entry.rawName), 'discover_tool'].sort())
  // The declared catalogue order is the published JS registration order.
  const order = [...catalogueArray().matchAll(/Tool::([A-Za-z0-9_]+)/gu)].map(([, variant]) => variant)
  assert.deepEqual(order.map(variant => wire.get(variant)), CAPABILITIES.map(entry => entry.rawName))
})

await test('mutation classification comes from the same enum and agrees with the catalogue flags', () => {
  const wire = wireNames()
  const mutable = [...matchLeaves('pub const fn mutates')].filter(([, leaf]) => leaf === 'true').map(([variant]) => wire.get(variant)).sort()
  assert.deepEqual(mutable, CAPABILITIES.filter(entry => entry.mutates).map(entry => entry.rawName).sort())
  const discoverable = [...matchLeaves('pub const fn is_discoverable')].filter(([, leaf]) => leaf === 'true').map(([variant]) => wire.get(variant)).sort()
  assert.deepEqual(discoverable, CAPABILITIES.filter(entry => entry.rawName !== 'bash' && entry.rawName !== 'load_sdk' && entry.rawName !== 'discover_tools').map(entry => entry.rawName).sort())
})

await test('the worker sources carry no hand-written capability name lists', () => {
  for (const file of ['native/src/lib.rs', 'native/src/main.rs']) {
    const source = read(file)
    for (const entry of CAPABILITIES) {
      assert.equal(source.includes(`"${entry.rawName}"`), false, `${file} hand-writes capability literal ${entry.rawName}`)
    }
  }
  assert.match(read('native/src/lib.rs'), /Tool::from_request/)
  assert.doesNotMatch(read('native/src/lib.rs'), /ALLOWED/)
  assert.match(read('native/src/main.rs'), /Tool::parse/)
})

report('tool-contract')
