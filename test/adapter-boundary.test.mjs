import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'

const source = path.join(PACKAGE_ROOT, 'src')
const host = path.join(source, 'host')

function sourceFiles(directory) {
  const files = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...sourceFiles(file))
    else if (/\.(?:ts|tsx)$/u.test(entry.name)) files.push(file)
  }
  return files
}

await test('all host-facing DSH imports converge through the project host layer', () => {
  const offenders = []
  const upstream = /^\s*(?:import|export)\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?(['"])(@deepseek-ai\/[^'"]+)\1|^\s*import\s*\(\s*(['"])(@deepseek-ai\/[^'"]+)\3\s*\)/gmu
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) visit(file)
      else if (/\.(?:ts|tsx)$/u.test(entry.name) && !file.startsWith(host + path.sep)) {
        const text = fs.readFileSync(file, 'utf8')
        for (const match of text.matchAll(upstream)) offenders.push(`${path.relative(PACKAGE_ROOT, file)} -> ${match[2]}`)
      }
    }
  }
  visit(source)
  assert.deepEqual(offenders, [], `upstream imports escaped the host layer:\n${offenders.join('\n')}`)
})

await test('the host browser seam exports the native controls and nothing else', () => {
  const text = fs.readFileSync(path.join(host, 'browser.ts'), 'utf8')
  const names = [...text.matchAll(/^export .* from '([^']+)'/gmu)].map(match => match[1])
  assert.deepEqual(names, ['@deepseek-ai/dsh-client-ui-primitives/client'])
})

await test('the host keeps scope and message discovery lazy', () => {
  const text = fs.readFileSync(path.join(host, 'service.ts'), 'utf8')
  assert.match(text, /export function loadScopes\(\): Promise<ScopeHelpers>/u)
  assert.match(text, /import\('@deepseek-ai\/dsh-scope'\)/u)
  assert.match(text, /import\('@deepseek-ai\/dsh-llm'\)/u)
  assert.doesNotMatch(text, /^import .*dsh-scope/m)
  assert.doesNotMatch(text, /^import .*dsh-llm/m)
})

await test('the host layer never probes or reports the running host version', () => {
  assert.equal(fs.existsSync(path.join(host, 'runtime-version.ts')), false)
  const files = [
    path.join(host, 'service.ts'),
    path.join(host, 'types.ts'),
    path.join(source, 'integration', 'diagnostics.ts'),
  ]
  const forbidden = /runtimeVersion|getDshRuntimeVersion|pluginPackages|dsh-app-boot/gu
  const offenders = files.flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(forbidden)].map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[0]}`)
  })
  assert.deepEqual(offenders, [])
  const dynamicAppBoot = sourceFiles(source).flatMap(file => {
    const text = fs.readFileSync(file, 'utf8')
    return [...text.matchAll(/import\(\s*['"]@deepseek-ai\/dsh-app-boot['"]\s*\)/gu)]
      .map(match => `${path.relative(PACKAGE_ROOT, file)} -> ${match[0]}`)
  })
  assert.deepEqual(dynamicAppBoot, [], 'no source may dynamically import app-boot')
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
  const options = {
    noEmit: true,
    strict: true,
    exactOptionalPropertyTypes: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2023,
    jsx: ts.JsxEmit.ReactJSX,
    skipLibCheck: true,
  }
  const program = ts.createProgram([file], options)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  const output = diagnostics.map(diagnostic => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
    if (diagnostic.file === undefined || diagnostic.start === undefined) return message
    const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
    return `${path.relative(root, diagnostic.file.fileName)}(${line + 1},${character + 1}): error TS${diagnostic.code}: ${message}`
  }).join('\n')
  return { status: diagnostics.length === 0 ? 0 : 1, output }
}

await test('the page forwards an optional Switch title under exact optional properties', () => {
  // The scratch tree is a `.tmp-*` child of the checkout (already gitignored) so
  // both the fixture and the built declarations resolve the same node_modules.
  const root = fs.mkdtempSync(path.join(PACKAGE_ROOT, '.tmp-switch-title-'))
  try {
    const browser = path.relative(root, path.join(PACKAGE_ROOT, 'lib/host/browser.js')).replaceAll('\\', '/')
    const rowForm = path.relative(root, path.join(PACKAGE_ROOT, 'lib/ui/settings/row-form.js')).replaceAll('\\', '/')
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
