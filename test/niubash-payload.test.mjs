/** Frozen full-payload distribution, independent of the shell execution backend. */
import fs from 'node:fs'
import path from 'node:path'
import { PACKAGE_ROOT, TEST_HOME, assert, report, test, withTempDir } from './lib/harness.mjs'
import { NIUBASH_GENERATED_FACES, NIUBASH_PIN, NIUBASH_PACKAGE_PATH, NIUBASH_HOME_PATH, stageNiubashArchive,
  verifyNiubashTree, safeNiubashMember, readNiubashTar } from '../lib/cli/niubash-payload.js'
import { pinTable } from '../lib/cli/provision-shells.js'
import { describePackages } from '../scripts/lib/build/assemble.js'
import { assembleNiubash } from '../scripts/lib/build/niubash.mjs'

await test('clean installs and default release select full Niubash, never a Git Bash dependency', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  const lock = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package-lock.json'), 'utf8'))
  assert.equal(pkg.optionalDependencies?.['@dsh-ops/bash-win32-x64'], undefined)
  assert.equal(lock.packages['node_modules/@dsh-ops/bash-win32-x64'], undefined)
  assert.deepEqual(describePackages('win32', 'x64', TEST_HOME), [])
  assert.equal(describePackages('win32', 'x64', TEST_HOME, 'git-bash')[0].name, '@dsh-ops/bash-win32-x64')
  assert.equal(pinTable(undefined).some(pin => pin.name === 'bash'), false)
  assert.equal(NIUBASH_PACKAGE_PATH, 'runtime/win32-x64/niubash')
  assert.equal(NIUBASH_HOME_PATH, 'dsh-ops/shells/niubash')
  assert.equal(Object.keys(NIUBASH_PIN.files).length, 164)
  assert.equal(NIUBASH_PIN.directories.length, 35)
  assert.equal(NIUBASH_PIN.upstreamVersion, '1.5.8')
  assert.equal(NIUBASH_PIN.archive, 'niubash-v1.5.8-win-x64.tar.gz')
  assert.equal(NIUBASH_PIN.url, 'https://github.com/unixwin/niubash/releases/download/v1.5.8/niubash-v1.5.8-win-x64.tar.gz')
  assert.equal(NIUBASH_PIN.archiveBytes, 35646887)
  assert.equal(NIUBASH_PIN.archiveSha256, '256bd2f3a3f2ce9c6abfd2fa85f099ec02ac3bc17cfa4bc2ad7a0c50cedbac61')
  assert.equal(NIUBASH_PIN.prefix, 'niubash-v1.5.8-win-x64/')
  assert.equal(NIUBASH_PIN.executableSha256, NIUBASH_PIN.files['niu.exe'])
  assert.equal(NIUBASH_PIN.files['niu.exe'], '47b2766435918cd6fb20fbe588defdb5bd79f6e319b1512850680614a5a4b8e8')
})
await test('Niubash version prompts, checks and source notes follow the loaded pin', async () => {
  const version = NIUBASH_PIN.upstreamVersion
  const escaped = version.replaceAll('.', '\\.')
  const { prepareNiubash } = await import('../lib/niubash/runtime.js')
  await assert.rejects(prepareNiubash('relative/niu.exe', '', new AbortController().signal),
    new RegExp(`Restore the complete pinned v${escaped} portable tree inside the plugin installation`))
  const { resolveShells } = await import('../lib/shells.js')
  await withTempDir('niu-version-missing', async root => {
    const bash = resolveShells({}, { platform: 'win32', arch: 'x64', bundleRoot: root,
      env: { PATH: 'C:\\Windows\\System32', DSH_HOME: path.join(root, 'home') } }).bash
    assert.equal(bash.available, false)
    assert.match(bash.detail, new RegExp(`Pinned complete Niubash v${escaped} is missing`))
  })
  for (const relative of ['src/shells/resolve.ts', 'src/niubash/runtime.ts', 'scripts/lib/build/check.js', 'bin/check-release.mjs']) {
    const source = fs.readFileSync(path.join(PACKAGE_ROOT, relative), 'utf8')
    assert.match(source, /NIUBASH_PIN\.upstreamVersion/u, `${relative} must read the version from the loaded pin`)
    assert.doesNotMatch(source, /Niubash v?\d+\.\d+\.\d+/u, `${relative} must not repeat a literal Niubash version`)
  }
  const notice = fs.readFileSync(path.join(PACKAGE_ROOT, 'NOTICE'), 'utf8')
  assert.match(notice, new RegExp(`releases/tag/v${escaped}`))
  for (const relative of ['README.md', 'README.en.md']) {
    assert.match(fs.readFileSync(path.join(PACKAGE_ROOT, relative), 'utf8'), new RegExp(`Niubash ${escaped}`),
      `${relative} must name Niubash ${version}`)
  }
})
await test('packaged faces keep their archive bytes and generated faces never overwrite them', () => {
  // 1.5.8 packages the env face itself, so it must not also be generated on top.
  assert.equal(NIUBASH_PIN.files['winuxcmd/usr/bin/env.exe'], NIUBASH_PIN.files['winuxcmd/usr/bin/awk.exe'])
  assert.equal(NIUBASH_PIN.sizes['winuxcmd/usr/bin/env.exe'], NIUBASH_PIN.sizes['winuxcmd/usr/bin/awk.exe'])
  assert.equal(NIUBASH_GENERATED_FACES.includes('winuxcmd/usr/bin/env.exe'), false)
  const generated = new Set(NIUBASH_GENERATED_FACES)
  assert.deepEqual(Object.keys(NIUBASH_PIN.files).filter(name => generated.has(name)), [],
    'a generated argv0 face must never overwrite a packaged payload member')
  for (const name of ['env.exe', 'fd.exe', 'gawk.exe', 'git.exe', 'rg.exe']) {
    assert.equal(NIUBASH_PIN.files[`winuxcmd/bin/${name}`], NIUBASH_PIN.files[`winuxcmd/usr/bin/${name}`])
    assert.equal(NIUBASH_PIN.sizes[`winuxcmd/bin/${name}`], NIUBASH_PIN.sizes[`winuxcmd/usr/bin/${name}`])
  }
})
await test('archive traversal, Windows aliases and unsupported links fail before extraction', () => {
  for (const name of ['../x', '/tmp/x', 'C:/x', 'x\\y', 'x/../y', 'x:ads', 'x./y', 'x /y', 'AUX.txt', 'x//y']) {
    assert.throws(() => safeNiubashMember(name), /Unsafe/)
  }
  const header = (name, type = '0') => {
    const block = Buffer.alloc(512)
    block.write(name); block.write('00000000000\0', 124); block.write(type, 156)
    block.fill(32, 148, 156)
    block.write([...block].reduce((a, b) => a + b, 0).toString(8).padStart(6, '0') + '\0 ', 148)
    return Buffer.concat([block, Buffer.alloc(1024)])
  }
  assert.throws(() => readNiubashTar(header('../outside')), /Unsafe/)
  assert.throws(() => readNiubashTar(header('link', '2')), /Unsupported/)
  assert.throws(() => readNiubashTar(Buffer.alloc(1)), /terminator/)
})
await test('missing/offline/tampered archives never download Git Bash or remove the previous target', async () => withTempDir('niu-missing', async root => {
  await assert.rejects(assembleNiubash({ dist: root, offline: true }), /Missing Niubash archive.*no Git Bash fallback/)
  const target = path.join(root, 'target'), archive = path.join(root, 'bad.tar.gz')
  fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'previous'), 'keep')
  fs.writeFileSync(archive, 'untrusted')
  assert.throws(() => stageNiubashArchive(archive, target), /checksum/)
  assert.equal(fs.readFileSync(path.join(target, 'previous'), 'utf8'), 'keep')
  assert.throws(() => verifyNiubashTree(path.join(root, 'absent')), /ENOENT/)
}))
await test('warmupBundledNiubash extracts in background worker and shares lock with prepareNiubash', async () => {
  if (process.platform !== 'win32' || process.arch !== 'x64') return
  const bundledArchive = path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH, NIUBASH_PIN.archive)
  if (!fs.existsSync(bundledArchive)) return
  const { warmupBundledNiubash, prepareNiubash } = await import('../lib/niubash/runtime.js')
  const savedHome = process.env.DSH_HOME
  const savedNoWarmup = process.env.DSH_OPS_NO_WARMUP
  await withTempDir('niu-warmup', async root => {
    process.env.DSH_HOME = root
    delete process.env.DSH_OPS_NO_WARMUP
    try {
      const bundledExe = path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH, 'niu.exe')
      const warmup = warmupBundledNiubash(PACKAGE_ROOT)
      assert.ok(warmup instanceof Promise, 'warmup returns a non-blocking promise on cold archive')
      const prepared = await prepareNiubash(bundledExe, '', new AbortController().signal)
      await warmup
      const target = path.join(root, NIUBASH_HOME_PATH)
      assert.equal(prepared.file, path.join(target, 'niu.exe'))
      verifyNiubashTree(target)
      assert.equal(warmupBundledNiubash(PACKAGE_ROOT), undefined, 'already warm tree skips background extraction')
    } finally {
      if (savedHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = savedHome
      if (savedNoWarmup === undefined) delete process.env.DSH_OPS_NO_WARMUP
      else process.env.DSH_OPS_NO_WARMUP = savedNoWarmup
    }
  })
})

report('niubash-payload')
