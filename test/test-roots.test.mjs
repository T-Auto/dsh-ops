import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import { createRunRoot, isInside, removeRunRoot } from './lib/test-roots.mjs'

/** Options whose every candidate base is the private test directory, never a user path. */
function privateOptions(base) {
  const ambient = path.join(base, 'ambient')
  const localAppData = path.join(base, 'local')
  const home = path.join(base, 'home')
  for (const directory of [ambient, localAppData, home]) fs.mkdirSync(directory, { recursive: true })
  return {
    packageRoot: PACKAGE_ROOT,
    ambient,
    env: { LOCALAPPDATA: localAppData, USERPROFILE: home },
    home,
  }
}

function createPrivateRun(options, base) {
  const created = createRunRoot(options)
  if (!isInside(base, created.root)) {
    removeRunRoot(created.run)
    throw new Error(`the test root escaped its private base: ${created.root}`)
  }
  assert.equal(isInside(PACKAGE_ROOT, created.root), false)
  assert.equal(isInside(PACKAGE_ROOT, created.run), false)
  return created
}

await test('removeRunRoot refuses paths this process did not create', async () => {
  await withTempDir('test-roots-refusal', async base => {
    const victim = path.join(base, 'victim')
    fs.mkdirSync(victim)
    fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep')

    const sharedRoot = path.join(base, 'dsh-ops-test-00000000')
    const foreignRun = path.join(sharedRoot, 'run-foreign')
    fs.mkdirSync(foreignRun, { recursive: true })
    fs.writeFileSync(path.join(foreignRun, 'keep.txt'), 'keep')

    const refused = [victim, sharedRoot, foreignRun, path.join(victim, 'keep.txt'),
      '', 'run-foreign', null, undefined, 42, { path: victim }]
    for (const target of refused) {
      assert.equal(removeRunRoot(target), false, `refused ${String(target)}`)
    }
    assert.equal(fs.readFileSync(path.join(victim, 'keep.txt'), 'utf8'), 'keep')
    assert.equal(fs.readFileSync(path.join(foreignRun, 'keep.txt'), 'utf8'), 'keep')
    assert.equal(fs.existsSync(sharedRoot), true)
  })
})

await test('createRunRoot owns one fixed root and removeRunRoot deletes only its own run', async () => {
  await withTempDir('test-roots-lifecycle', async base => {
    const options = privateOptions(base)
    const first = createPrivateRun(options, base)
    const second = createPrivateRun(options, base)
    try {
      assert.equal(first.root, second.root, 'the fixed root is reused')
      assert.equal(isInside(first.root, first.run), true)
      assert.equal(path.dirname(first.run), first.root)
      assert.match(path.basename(first.root), /^dsh-ops-test-[0-9a-f]{8}$/)
      assert.match(path.basename(first.run), /^run-/)
      assert.notEqual(first.run, second.run)
      assert.equal(fs.existsSync(second.run), true)

      assert.equal(removeRunRoot(first.root), false, 'the shared fixed root is never removed')
      assert.equal(fs.existsSync(first.root), true)
      assert.equal(removeRunRoot(first.run), true)
      assert.equal(fs.existsSync(first.run), false)
      assert.equal(fs.existsSync(second.run), true, 'a sibling run directory is untouched')
      assert.equal(fs.existsSync(first.root), true, 'the shared fixed root stays in place')
      assert.equal(removeRunRoot(second.run), true)
      assert.equal(fs.existsSync(second.run), false)
    } finally {
      removeRunRoot(first.run)
      removeRunRoot(second.run)
    }
  })
})

await test('removeRunRoot refuses a created run replaced by a link to another directory', async () => {
  await withTempDir('test-roots-link', async base => {
    const options = privateOptions(base)
    const created = createPrivateRun(options, base)
    const victim = path.join(base, 'victim')
    fs.mkdirSync(victim)
    fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep')
    fs.rmSync(created.run, { recursive: true, force: true })
    try {
      fs.symlinkSync(victim, created.run, process.platform === 'win32' ? 'junction' : 'dir')
      assert.equal(fs.lstatSync(created.run).isSymbolicLink(), true)
      assert.equal(removeRunRoot(created.run), false)
      assert.equal(fs.readFileSync(path.join(victim, 'keep.txt'), 'utf8'), 'keep')
    } finally {
      fs.rmSync(created.run, { recursive: true, force: true })
      removeRunRoot(created.run)
    }
  })
})

report('test-roots')
