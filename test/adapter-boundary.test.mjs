import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'

const source = path.join(PACKAGE_ROOT, 'src')
const adapter = path.join(source, 'adapter', 'dsh')
// The adapter's three facets: host types, the lazy host loader, and the browser
// value seam. Nothing else may name a DSH module.
const EXEMPT = new Set(['types.ts', 'host.ts', 'browser.ts'].map(name => path.resolve(path.join(adapter, name))))

await test('all host-facing DSH imports converge through the project adapter', () => {
  const offenders = []
  const upstream = /^\s*(?:import|export)\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?(['"])(@deepseek-ai\/[^'"]+)\1|^\s*import\s*\(\s*(['"])(@deepseek-ai\/[^'"]+)\3\s*\)/gmu
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) visit(file)
      else if (/\.(?:ts|tsx)$/u.test(entry.name) && !EXEMPT.has(path.resolve(file))) {
        const text = fs.readFileSync(file, 'utf8')
        for (const match of text.matchAll(upstream)) offenders.push(`${path.relative(PACKAGE_ROOT, file)} -> ${match[2]}`)
      }
    }
  }
  visit(source)
  assert.deepEqual(offenders, [], `upstream imports escaped the adapter:\n${offenders.join('\n')}`)
})

await test('the browser seam exports the native controls and nothing else', () => {
  const text = fs.readFileSync(path.join(adapter, 'browser.ts'), 'utf8')
  const names = [...text.matchAll(/^export .* from '([^']+)'/gmu)].map(match => match[1])
  assert.deepEqual(names, ['@deepseek-ai/dsh-client-ui-primitives/client'])
})

await test('the adapter keeps scope discovery lazy', () => {
  const text = fs.readFileSync(path.join(adapter, 'host.ts'), 'utf8')
  assert.match(text, /async function loadScopes/u)
  assert.match(text, /import\.meta\.resolve\('@deepseek-ai\/dsh-scope'\)/u)
  assert.match(text, /export function chooseScopeSource/u)
  assert.doesNotMatch(text, /^import .*dsh-scope/m)
})

/**
 * Compile one TypeScript snippet against the built declarations.
 *
 * The snippets run under `exactOptionalPropertyTypes`, the setting that makes
 * `title?: string` and `title?: string | undefined` different types, so a
 * reversion to the narrower declaration fails the positive snippet.
 * @param root - scratch directory holding the fixture.
 * @param name - fixture file name, for the diagnostic.
 * @param body - the snippet source.
 * @returns the compiler's status and combined output.
 */
function compile(root, name, body) {
  const file = path.join(root, name)
  fs.writeFileSync(file, body)
  const compiler = path.join(PACKAGE_ROOT, 'node_modules/typescript/lib/tsc.js')
  // `--ignoreConfig`: the fixture sits below the checkout, whose tsconfig.json must
  // not be loaded — the flags below are the whole point of this compile.
  const result = spawnSync(process.execPath, [compiler, '--ignoreConfig', '--noEmit', '--strict', '--exactOptionalPropertyTypes',
    '--module', 'nodenext', '--moduleResolution', 'nodenext', '--target', 'es2023', '--jsx', 'react-jsx',
    '--skipLibCheck', file], { encoding: 'utf8', cwd: root })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

await test('the page forwards an optional Switch title under exact optional properties', () => {
  // The scratch tree is a `.tmp-*` child of the checkout (already gitignored) so
  // both the fixture and the built declarations resolve the same node_modules.
  const root = fs.mkdtempSync(path.join(PACKAGE_ROOT, '.tmp-switch-title-'))
  try {
    const browser = path.relative(root, path.join(PACKAGE_ROOT, 'lib/adapter/dsh/browser.js')).replaceAll('\\', '/')
    const rowForm = path.relative(root, path.join(PACKAGE_ROOT, 'lib/client/row-form.js')).replaceAll('\\', '/')
    const header = `import { Switch } from '${browser}'\nimport type { SwitchBinding } from '${rowForm}'\ndeclare const title: string | undefined\nconst binding: SwitchBinding = Switch\n`
    const accepted = compile(root, 'accepted.ts', `${header}binding({ checked: true, label: 'x', title, onChange() {} })\n`
      + `Switch({ checked: true, label: 'x', title, onChange() {} })\n`)
    assert.equal(accepted.status, 0, accepted.output)
    // Negative control: the same call with a wrong title type must be refused, so
    // the check above proves the declaration allows `undefined` and not `any`.
    const refused = compile(root, 'refused.ts', `${header}binding({ checked: true, label: 'x', title: 42, onChange() {} })\n`)
    assert.notEqual(refused.status, 0, 'a numeric title must not typecheck')
    assert.match(refused.output, /TS2322/u)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

report('adapter-boundary')
