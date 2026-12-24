/** CLI contract and target-safety refusals for the offline Niubash candidate entry. */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, test, report, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import {
  checkNiubashCandidateTarball, stageNiubashCandidate, verifyNiubashCandidateTree,
} from '../scripts/lib/build/niubash-candidate.mjs'

const script = path.join(PACKAGE_ROOT, 'scripts/lib/build/niubash-candidate.mjs')
const run = (...args) => spawnSync(process.execPath, [script, ...args], {
  cwd: PACKAGE_ROOT, encoding: 'utf8', windowsHide: true,
})
const missingArchive = path.join(PACKAGE_ROOT, 'no-such-candidate-archive.tar.gz')
const missingLauncher = path.join(PACKAGE_ROOT, 'no-such-candidate-launcher.exe')

await test('--help states explicit offline inputs and the release boundary', () => {
  const result = run('--help')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /--archive/u)
  assert.match(result.stdout, /--launcher/u)
  assert.match(result.stdout, /--target/u)
  assert.match(result.stdout, /not a release build/u)
  assert.match(result.stdout, /never overwritten/u)
  assert.match(result.stdout, /nothing is deleted/u)
  assert.match(result.stdout, /not wired into the default build/u)
})

await test('missing, unknown, incomplete and duplicate options are refused', () => {
  let result = run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /missing command/u)

  result = run('unknown')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /unknown command: unknown/u)

  result = run('--help', 'stage')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /--help must be used alone/u)

  result = run('stage', '--archive', 'only-one-value', '--launcher')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /every option needs a value/u)

  result = run('stage', '--archive', 'a', '--launcher', 'b')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /missing required option\(s\): --target/u)

  result = run('stage', '--archive', 'a', '--archive', 'b', '--launcher', 'c', '--target', 'd')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /duplicate option: --archive/u)

  result = run('verify-tree', '--archive', 'a')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /unknown option: --archive/u)

  result = run('verify-tree', '--tree', '--launcher', 'b')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /missing value for --tree|every option needs a value/u)
})

await test('an existing target is refused unchanged by both the API and the CLI', () =>
  withTempDir('niubash-candidate-existing', dir => {
    const target = path.join(dir, 'target')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'sentinel.txt'), 'keep')

    assert.throws(() => stageNiubashCandidate({
      archive: missingArchive, launcher: missingLauncher, target,
    }), /already exists/u)
    assert.deepEqual(fs.readdirSync(target), ['sentinel.txt'])

    const result = run('stage', '--archive', missingArchive, '--launcher', missingLauncher, '--target', target)
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stderr, /already exists/u)
    assert.deepEqual(fs.readdirSync(target), ['sentinel.txt'])
  }))

await test('linked target paths and formal outputs are refused without any write', () =>
  withTempDir('niubash-candidate-links', dir => {
    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    const link = path.join(dir, 'link')
    fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir')

    assert.throws(() => stageNiubashCandidate({
      archive: missingArchive, launcher: missingLauncher, target: link,
    }), /is a link/u)
    assert.throws(() => stageNiubashCandidate({
      archive: missingArchive, launcher: missingLauncher, target: path.join(link, 'candidate'),
    }), /is a link/u)
    assert.deepEqual(fs.readdirSync(real), [])

    const formalStage = path.join(PACKAGE_ROOT, 'dist', 'stage', 'niubash-candidate-test')
    const formalRuntime = path.join(PACKAGE_ROOT, 'runtime', 'win32-x64', 'niubash', 'candidate-test')
    assert.throws(() => stageNiubashCandidate({
      archive: missingArchive, launcher: missingLauncher, target: formalStage,
    }), /formal build output/u)
    assert.throws(() => stageNiubashCandidate({
      archive: missingArchive, launcher: missingLauncher, target: formalRuntime,
    }), /formal build output/u)
    assert.equal(fs.existsSync(formalStage), false)
    assert.equal(fs.existsSync(formalRuntime), false)

    const rootTarget = path.parse(dir).root
    assert.throws(() => stageNiubashCandidate({
      archive: missingArchive, launcher: missingLauncher, target: rootTarget,
    }), /filesystem root|already exists|parent is missing/u)
  }))

await test('verification commands fail closed on missing inputs', () => withTempDir('niubash-candidate-missing', dir => {
  assert.throws(() => verifyNiubashCandidateTree(path.join(dir, 'absent')), /missing/u)
  assert.throws(() => checkNiubashCandidateTarball(path.join(dir, 'absent.tgz')), /ENOENT|no such file/iu)
  let result = run('verify-tree', '--tree', path.join(dir, 'absent'))
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stderr, /missing/u)
  result = run('verify-tarball', '--tarball', path.join(dir, 'absent.tgz'))
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stderr, /ENOENT|no such file/iu)
}))

report('niubash-candidate-entry')
