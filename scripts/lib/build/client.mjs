/** Build the host's lazy CommonJS browser entry from already type-checked modules. */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
const external = new Set(['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives/client'])

/** The stylesheet path the renderer reports as `data-path` for this bundle's CSS. */
const STYLES_PATH = 'src/ui/settings/styles.ts'

/**
 * Produce the bundle's deferred module metadata: the CSS text the Host's
 * renderer installs and removes with the module record.
 *
 * The text comes from the compiled `ui/settings/styles.js` module, so the single
 * source of truth stays in TypeScript and the bundle carries no second copy of
 * the CSS authored by hand. A minimal fixture that has no styles module (the
 * bundler's own boundary fixtures) simply publishes no stylesheet.
 * @param root - checkout root holding the compiled `lib/` tree.
 * @returns the metadata expression to append to the registration, or `''`.
 */
async function moduleMeta(root) {
  const compiled = path.join(root, 'lib/ui/settings/styles.js')
  if (!fs.existsSync(compiled)) return ''
  const { SETTINGS_CSS } = await import(pathToFileURL(compiled).href)
  if (typeof SETTINGS_CSS !== 'string' || SETTINGS_CSS === '') {
    throw new Error('build: lib/ui/settings/styles.js must export a non-empty SETTINGS_CSS string')
  }
  return `,meta:()=>({stylesheets:{${JSON.stringify(STYLES_PATH)}:{text:()=>${JSON.stringify(SETTINGS_CSS)}}}})`
}

/**
 * Bundle the browser half into `lib/client.js`.
 *
 * The registration is a lazy CommonJS table: the Host materializes the entry on
 * first use and installs `meta().stylesheets` itself, so a disabled or replaced
 * module takes its styles away with it instead of leaving them in the document.
 * @param root - checkout root whose `lib/ui/settings/index.js` is the entry.
 * @returns the written byte length, or `undefined` when the entry is absent.
 * @throws when the source names an unsupported external or a dynamic import.
 */
export async function bundleClient(root) {
  const output = path.join(root, 'lib'), entry = 'ui/settings/index.js'
  if (!fs.existsSync(path.join(output, entry))) return undefined
  const modules = new Map(), visiting = new Set()
  function collect(id) {
    if (visiting.has(id)) throw new Error(`Browser module cycle: ${id}`)
    if (modules.has(id)) return
    if (id.startsWith('../') || path.posix.isAbsolute(id) || !id.endsWith('.js')) throw new Error(`Invalid browser module: ${id}`)
    visiting.add(id)
    const source = fs.readFileSync(path.join(output, id), 'utf8')
    const compiled = ts.transpileModule(source, { fileName: id, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, allowJs: true,
    } }).outputText
    const tree = ts.createSourceFile(id, compiled, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
    const imports = {}
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0])) throw new Error(`Dynamic browser import in ${id}`)
        const request = node.arguments[0].text
        if (request.startsWith('.')) {
          const target = path.posix.normalize(path.posix.join(path.posix.dirname(id), request))
          imports[request] = target
          collect(target)
        } else if (!external.has(request)) throw new Error(`Unsupported browser external ${request} in ${id}`)
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) throw new Error(`Dynamic browser import in ${id}`)
      ts.forEachChild(node, visit)
    }
    visit(tree)
    visiting.delete(id)
    modules.set(id, { compiled, imports })
  }
  collect(entry)
  const meta = await moduleMeta(root)
  const definitions = [...modules].map(([id, value]) => `${JSON.stringify(id)}:{imports:${JSON.stringify(value.imports)},run(module,exports,require){\n${value.compiled}\n}}`).join(',\n')
  const code = `window.__ModuleLoader__.load({id:"dsh-ops",factory:(require)=>{\nconst modules={${definitions}};\nconst cache=Object.create(null);\nfunction load(id){if(cache[id])return cache[id].exports;const entry=modules[id];if(!entry)throw new Error("Unknown OPS browser module: "+id);const module={exports:{}};cache[id]=module;entry.run(module,module.exports,request=>Object.hasOwn(entry.imports,request)?load(entry.imports[request]):require(request));return module.exports;}\nreturn load(${JSON.stringify(entry)});\n}${meta}});\n`
  fs.writeFileSync(path.join(output, 'client.js'), code)
  console.log(`build: bundled ${modules.size} browser modules (${Buffer.byteLength(code)} bytes)`)
  return Buffer.byteLength(code)
}
