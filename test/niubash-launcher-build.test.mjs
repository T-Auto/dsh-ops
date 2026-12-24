/** Build contract for the relocatable Niubash argv0 launcher: no baked install path, same bytes
 * after rename/move, original argv0 forwarded, x64 PE budget and an honest local receipt. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, withTempDir, PACKAGE_ROOT } from './lib/harness.mjs'
import {
  LAUNCHER_FILE, LAUNCHER_COMPILER_FLAGS, LAUNCHER_LINKER_FLAGS, MAX_LAUNCHER_BYTES, PROVENANCE_FILE,
  SIBLING_TARGET, assertLauncherArtifact, createLauncherProvenance, niubashLauncherBuildBatch,
  publishLauncherArtifacts, sha256,
} from '../bin/lib/niubash-launcher-build.mjs'

const launcherSource = fs.readFileSync(path.join(PACKAGE_ROOT, 'native/niubash-launcher/launcher.cpp'), 'utf8')
const buildScript = fs.readFileSync(path.join(PACKAGE_ROOT, 'bin/build-niubash-launcher.mjs'), 'utf8')
const buildHelper = fs.readFileSync(path.join(PACKAGE_ROOT, 'bin/lib/niubash-launcher-build.mjs'), 'utf8')
const compact = text => text.replace(/\s+/gu, ' ')
const codeOnly = launcherSource.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '')
const prose = compact(launcherSource.replace(/\/\/\s?/gu, ' '))
const compactCode = compact(codeOnly)
/** Shell names must stand alone as executable tokens; the allowed winuxcmd.exe suffix never matches. */
const mentionsShell = text => /(?<![A-Za-z0-9_.-])(?:cmd\.exe|powershell(?:\.exe)?)(?![A-Za-z0-9_.-])/iu.test(text)

function peImage({ size = 1024, machine = 0x8664, magic = 0x20b, dll = false } = {}) {
  const bytes = Buffer.alloc(Math.max(size, 0x100))
  bytes.write('MZ', 0, 'latin1')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.write('PE\0\0', 0x80, 'latin1')
  bytes.writeUInt16LE(machine, 0x84)
  bytes.writeUInt16LE(1, 0x86)
  bytes.writeUInt16LE(0xf0, 0x94)
  bytes.writeUInt16LE(0x0002 | (dll ? 0x2000 : 0), 0x96)
  bytes.writeUInt16LE(magic, 0x98)
  return bytes
}

const sourceDigests = {
  'native/niubash-launcher/launcher.cpp': sha256(Buffer.from('launcher source')),
  'bin/build-niubash-launcher.mjs': sha256(Buffer.from('build script')),
  'bin/lib/niubash-launcher-build.mjs': sha256(Buffer.from('build helper')),
}
const vcvars = 'D:\\VS\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat'
const provenanceFor = artifact => createLauncherProvenance({ sources: sourceDigests, artifactBytes: artifact })

await test('the entry fixes only the sibling winuxcmd.exe name and resolves its absolute path from the running image', () => {
  assert.match(launcherSource, /constexpr wchar_t kWinuxcmdName\[\] = L"winuxcmd\.exe"/u)
  assert.equal(SIBLING_TARGET, 'winuxcmd.exe')
  assert.match(launcherSource, /GetModuleFileNameW\(nullptr, selfPath, kPathCapacity\)/u)
  assert.match(compactCode, /BuildSiblingTarget\(selfPath, selfLength, targetPath, kPathCapacity\)/u)
  assert.match(launcherSource, /target\[prefix \+ index\] = kWinuxcmdName\[index\]/u)
  assert.match(launcherSource, /return IsFullyQualifiedPath\(target\)/u)
  // No build-time path or include, and no lookup through CWD, PATH, argv[0] or the environment.
  assert.equal(launcherSource.includes('niubash-launcher-target.h'), false, 'no generated target header')
  assert.equal(launcherSource.includes('DSH_NIUBASH_WINUXCMD'), false, 'no build-time target define')
  assert.equal(launcherSource.includes('DSH_OPS_'), false, 'no build environment to the entry')
  assert.equal(/[A-Za-z]:\\/u.test(codeOnly), false, 'no literal absolute Windows path in the entry')
  for (const forbidden of ['GetCurrentDirectory', 'SearchPath', 'GetFullPathName', 'GetEnvironmentVariable', 'GetModuleHandle', 'LoadLibrary']) {
    assert.equal(codeOnly.includes(forbidden), false, `${forbidden} must not select the target`)
  }
  // Relocation and rename must not need an extra argument or a module-root option.
  assert.match(codeOnly, /int wmain\(\) \{/u)
  assert.equal(/\bwmain\s*\(\s*int\b|\bwWinMain\b/u.test(codeOnly), false, 'the entry accepts no target argv')
  assert.equal(buildScript.includes('--module-root'), false)
  assert.equal(buildHelper.includes('module-root'), false)
})

await test('renaming or moving the same bytes keeps the raw argv0 and dispatches the sibling master', () => {
  assert.match(codeOnly, /GetCommandLineW\(\)/u)
  assert.match(codeOnly, /CopyMemory\(commandLine, originalCommandLine, commandBytes\)/u)
  assert.match(compactCode, /CreateProcessW\(targetPath, commandLine, nullptr, nullptr, inheritHandles, creationFlags, nullptr, nullptr, &startup\.StartupInfo, &process\)/u)
  // The command line is never rebuilt or shell-escaped, and no other target is substituted.
  for (const forbidden of ['lstrcat', 'wcscat', 'CommandLineToArgvW', 'StringCch', 'ShellExecute', 'CreateProcessA', 'CreateProcessW(nullptr']) {
    assert.equal(codeOnly.includes(forbidden), false, `${forbidden} must not rewrite the invocation`)
  }
  // A bare shell token is forbidden, while the required winuxcmd.exe master carries the same suffix.
  assert.equal(mentionsShell(codeOnly), false, 'cmd.exe or powershell must not rewrite the invocation')
  assert.equal(mentionsShell('L"winuxcmd.exe"'), false, 'the allowed master name must not trip the shell guard')
  assert.equal(mentionsShell('L"cmd.exe" /d /c echo rewritten'), true, 'a reintroduced cmd.exe shell must trip the guard')
  assert.equal(mentionsShell('L"powershell.exe" -Command rewritten'), true, 'a reintroduced powershell shell must trip the guard')
  // 0047's light layout copies this launcher to <face>.exe beside one winuxcmd.exe and invokes
  // each face directly with shell:false. The preserved argv0 is the face name and the target is
  // the sibling, so both that layout and a user's offline tree use the exact same bytes.
  assert.match(prose, /The same bytes therefore work after a rename or move/u)
  assert.match(prose, /Keeping the caller's argv\[0\] is what makes a renamed launcher/u)
  assert.match(launcherSource, /if \(IsSelfTarget\(selfPath, targetPath\)\)/u)
  assert.match(launcherSource, /GetFileInformationByHandle\(file, information\)/u)
  assert.match(launcherSource, /refusing recursive self-start/u)
})

await test('the launcher keeps its lifecycle and compilation safety contracts', () => {
  assert.match(launcherSource, /PROC_THREAD_ATTRIBUTE_HANDLE_LIST/u)
  assert.match(launcherSource, /STARTF_USESTDHANDLES/u)
  assert.match(launcherSource, /WaitForSingleObject\(process\.hProcess, INFINITE\)/u)
  assert.match(launcherSource, /GetExitCodeProcess\(process\.hProcess, &childExitCode\)/u)
  assert.match(launcherSource, /kExitTargetUnavailable = 127/u)
  assert.match(launcherSource, /ERROR_FILE_NOT_FOUND/u)
  assert.match(launcherSource, /ERROR_PATH_NOT_FOUND/u)
  assert.match(launcherSource, /CTRL_C_EVENT/u)
  assert.match(launcherSource, /CTRL_BREAK_EVENT/u)
  assert.match(launcherSource, /CreateJobObjectW/u)
  assert.match(launcherSource, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/u)
  assert.match(launcherSource, /PROC_THREAD_ATTRIBUTE_JOB_LIST/u)
  assert.equal(codeOnly.includes('AssignProcessToJobObject'), false, 'no create-then-bind Job path')
  assert.equal(codeOnly.includes('CREATE_SUSPENDED'), false, 'no suspended create-then-bind path')
  assert.equal(codeOnly.includes('ResumeThread'), false, 'no resume after a late Job bind')
  assert.match(prose, /private kill-on-close Job/u)
  assert.match(prose, /To avoid an orphan when a host cancels by terminating only this launcher/u)
  assert.match(prose, /Nested Jobs are unavailable before Windows 8/u)
  assert.match(prose, /Timeout cancellation remains the host's choice/u)
  assert.match(prose, /disarms kill-on-close before closing the private Job/u)
  assert.match(launcherSource, /normalLimits\.BasicLimitInformation\.LimitFlags = 0/u)
  assert.match(prose, /Pipe EOF is preserved/u)
  assert.match(prose, /on Windows 8\+ jobs nest/u)
  for (const forbidden of ['CREATE_NEW_PROCESS_GROUP', 'DETACHED_PROCESS', 'CREATE_NO_WINDOW',
    'CREATE_BREAKAWAY_FROM_JOB', 'GENERIC_WRITE', 'FILE_WRITE_DATA', 'CREATE_ALWAYS', 'CREATE_NEW',
    'MoveFile', 'CopyFile', 'DeleteFile', 'RegSetValue', 'SetCurrentDirectory', 'SetEnvironmentVariable',
    'system(']) {
    assert.equal(codeOnly.includes(forbidden), false, `${forbidden} must not be used`)
  }
  for (const flag of ['/W4', '/WX', '/O1', '/GS', '/guard:cf', '/sdl', '/MT']) {
    assert.ok(LAUNCHER_COMPILER_FLAGS.includes(flag), flag)
  }
  for (const flag of ['/Brepro', '/MACHINE:X64', '/SUBSYSTEM:CONSOLE', '/DYNAMICBASE', '/NXCOMPAT', '/HIGHENTROPYVA']) {
    assert.ok(LAUNCHER_LINKER_FLAGS.includes(flag), flag)
  }
})

await test('the offline build has no module-root input and keeps paths out of the compile command', () => {
  const batch = niubashLauncherBuildBatch({
    vcvars: 'D:\\VS\\vcvars64.bat', scratch: 'C:\\tmp\\scratch',
    source: 'D:\\src\\launcher.cpp', output: 'C:\\tmp\\scratch\\launcher.exe',
  })
  assert.equal(/^[\x00-\x7f]*$/u.test(batch.text), true, 'batch bytes stay ASCII')
  assert.deepEqual(Object.keys(batch.env).sort(), [
    'DSH_OPS_LAUNCHER_OUTPUT', 'DSH_OPS_LAUNCHER_SCRATCH', 'DSH_OPS_LAUNCHER_SOURCE', 'DSH_OPS_LAUNCHER_VCVARS',
  ])
  for (const value of Object.values(batch.env)) {
    assert.equal(batch.text.includes(value), false, 'paths travel through Unicode environment values, never batch text')
  }
  assert.doesNotMatch(batch.text, /DSH_OPS_LAUNCHER_INCLUDE|\/I"/u)
  assert.match(batch.text, /set "CL="/u)
  assert.match(batch.text, /set "_CL_="/u)
  assert.match(batch.text, /set "LINK="/u)
  assert.match(batch.text, /set "_LINK_="/u)
  for (const flag of [...LAUNCHER_COMPILER_FLAGS, ...LAUNCHER_LINKER_FLAGS]) {
    assert.ok(batch.text.includes(flag), `batch must retain ${flag}`)
  }
  assert.equal(LAUNCHER_COMPILER_FLAGS.some(flag => /^\/DDSH_|winuxcmd|runtime\//iu.test(flag)), false,
    'no installation path or target name is compiled in')
  assert.equal(buildScript.includes('--module-root'), false)
  assert.match(buildScript, /runtime', 'win32-x64', 'niubash-launcher'/u)
  assert.match(buildScript, /must be under runtime\/ or dist\//u)
})

await test('PE validation requires x64 PE32+ executable images and the 192 KiB budget is enforced', () => {
  assert.equal(MAX_LAUNCHER_BYTES, 192 * 1024)
  assert.deepEqual(assertLauncherArtifact(peImage()), { format: 'PE32+', machine: 'x64' })
  assert.throws(() => assertLauncherArtifact(peImage({ machine: 0x14c })), /x64/u)
  assert.throws(() => assertLauncherArtifact(peImage({ magic: 0x10b })), /PE32\+/u)
  assert.throws(() => assertLauncherArtifact(peImage({ dll: true })), /DLL/u)
  assert.throws(() => assertLauncherArtifact(Buffer.alloc(128)), /MZ/u)
  assert.throws(() => assertLauncherArtifact(peImage().subarray(0, 0x60)), /PE header|truncated/u)
  const base = peImage()
  const atLimit = Buffer.concat([base, Buffer.alloc(MAX_LAUNCHER_BYTES - base.length)])
  assert.equal(atLimit.length, MAX_LAUNCHER_BYTES)
  assert.deepEqual(assertLauncherArtifact(atLimit), { format: 'PE32+', machine: 'x64' })
  assert.throws(() => assertLauncherArtifact(Buffer.concat([atLimit, Buffer.alloc(1)])), /192 KiB|196608/u)
})

await test('provenance records actual source and artifact digests and disclaims a release pin', () => {
  const artifact = peImage({ size: 2048 })
  const provenance = provenanceFor(artifact)
  assert.equal(provenance.pinned, false)
  assert.equal(Object.hasOwn(provenance, 'pin'), false)
  assert.equal(provenance.entry.target, SIBLING_TARGET)
  assert.match(provenance.entry.resolution, /GetModuleFileNameW/u)
  assert.match(provenance.entry.relocation, /rename or move/u)
  assert.equal(provenance.artifact.sha256, sha256(artifact))
  assert.equal(provenance.artifact.bytes, artifact.length)
  assert.equal(provenance.artifact.maxBytes, MAX_LAUNCHER_BYTES)
  assert.deepEqual(provenance.artifact.pe, { format: 'PE32+', machine: 'x64' })
  assert.deepEqual(provenance.sources, sourceDigests)
  assert.deepEqual(provenance.build.compilerFlags, [...LAUNCHER_COMPILER_FLAGS])
  assert.deepEqual(provenance.build.linkerFlags, [...LAUNCHER_LINKER_FLAGS])
  assert.equal(Object.hasOwn(provenance, 'moduleRoot'), false, 'no build-machine module root in the receipt')
  assert.equal(Object.hasOwn(provenance.entry, 'path'), false, 'the entry target is resolved at run time')
  assert.equal(/[A-Za-z]:\\/u.test(JSON.stringify(provenance)), false, 'the receipt carries no build-machine absolute path')
  assert.throws(() => createLauncherProvenance({
    sources: sourceDigests, artifactBytes: Buffer.concat([artifact, Buffer.alloc(MAX_LAUNCHER_BYTES)]),
  }), /192 KiB|196608/u)
})

await test('publishing an invalid build never creates or replaces a success receipt', async () => withTempDir('launcher-publish', async root => {
  const output = path.join(root, 'out')
  const artifact = peImage({ size: 2048 })
  const provenance = provenanceFor(artifact)
  const launcher = path.join(output, LAUNCHER_FILE)
  const receipt = path.join(output, PROVENANCE_FILE)

  assert.throws(() => publishLauncherArtifacts({ outputDirectory: output, artifactBytes: Buffer.from('not a PE'), provenance }), /MZ/u)
  assert.equal(fs.existsSync(output), false, 'an invalid artifact leaves no output or receipt')

  const first = publishLauncherArtifacts({ outputDirectory: output, artifactBytes: artifact, provenance })
  assert.equal(first.file, launcher)
  const receiptText = fs.readFileSync(receipt, 'utf8')
  const receiptValue = JSON.parse(receiptText)
  assert.equal(receiptValue.artifact.sha256, sha256(artifact))
  assert.deepEqual(fs.readFileSync(launcher), artifact)
  assert.deepEqual(fs.readdirSync(root), ['out'], 'no staging directory remains after publishing')

  for (const invalid of [Buffer.from('not a PE'), Buffer.concat([artifact, Buffer.alloc(MAX_LAUNCHER_BYTES)])]) {
    assert.throws(() => publishLauncherArtifacts({ outputDirectory: output, artifactBytes: invalid, provenance }))
    assert.equal(fs.readFileSync(receipt, 'utf8'), receiptText, 'a failed build must not replace the old receipt')
    assert.deepEqual(fs.readFileSync(launcher), artifact, 'a failed build must not replace the old executable')
  }
  const wrongReceipt = { ...provenance, artifact: { ...provenance.artifact, sha256: '0'.repeat(64) } }
  assert.throws(() => publishLauncherArtifacts({ outputDirectory: output, artifactBytes: artifact, provenance: wrongReceipt }), /provenance/u)
  assert.equal(fs.readFileSync(receipt, 'utf8'), receiptText)

  const replacement = peImage({ size: 4096 })
  const replacementProvenance = provenanceFor(replacement)
  publishLauncherArtifacts({ outputDirectory: output, artifactBytes: replacement, provenance: replacementProvenance })
  assert.deepEqual(fs.readFileSync(launcher), replacement)
  assert.equal(JSON.parse(fs.readFileSync(receipt, 'utf8')).artifact.sha256, sha256(replacement))
  assert.deepEqual(fs.readdirSync(root), ['out'], 'the previous output is removed after a successful swap')

  fs.writeFileSync(path.join(output, 'operator.txt'), 'keep')
  assert.throws(() => publishLauncherArtifacts({ outputDirectory: output, artifactBytes: artifact, provenance }), /operator\.txt|refusing/u)
  assert.equal(fs.readFileSync(path.join(output, 'operator.txt'), 'utf8'), 'keep')
  assert.equal(JSON.parse(fs.readFileSync(receipt, 'utf8')).artifact.sha256, sha256(replacement))
}))

await test('the build stays offline and does not stage into the Niubash payload', () => {
  for (const text of [buildScript, buildHelper]) {
    assert.equal(/\bfetch\s*\(|https?:\/\/|node:https?|npm\s+install|stageNiubash|NIUBASH_PIN/u.test(text), false)
  }
  assert.equal(buildScript.includes('NIUBASH_PACKAGE_PATH'), false)
  assert.equal(buildScript.includes('--module-root'), false)
})

report('niubash-launcher-build')
