/** MSVC command batch, PE validation, local provenance and atomic output helpers for the small
 * Niubash Windows x64 argv0 launcher. The launcher has no target path at build time: it resolves
 * its sibling winuxcmd.exe from GetModuleFileNameW(self) at run time, so the same bytes relocate.
 * No network, package manager or payload stage. */
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export const LAUNCHER_FILE = 'launcher.exe'
export const PROVENANCE_FILE = 'provenance.json'
export const MAX_LAUNCHER_BYTES = 192 * 1024
export const SIBLING_TARGET = 'winuxcmd.exe'

/** Fixed compiler/linker switches; the actual paths travel only through Unicode environment values.
 * No /D embeds an installation directory or winuxcmd path in the executable. */
export const LAUNCHER_COMPILER_FLAGS = Object.freeze([
  '/nologo', '/W4', '/WX', '/O1', '/Gy', '/GS', '/guard:cf', '/sdl',
  '/std:c++20', '/EHsc', '/MT', '/utf-8', '/permissive-', '/DUNICODE', '/D_UNICODE',
])
export const LAUNCHER_LINKER_FLAGS = Object.freeze([
  '/Brepro', '/MACHINE:X64', '/SUBSYSTEM:CONSOLE', '/OPT:REF', '/OPT:ICF',
  '/DYNAMICBASE', '/NXCOMPAT', '/HIGHENTROPYVA', '/INCREMENTAL:NO', '/MANIFEST:NO', '/DEBUG:NONE',
  '/guard:cf',
])

/** @param {Uint8Array} bytes */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** @param {string} file */
export function sha256File(file) {
  return sha256(fs.readFileSync(file))
}

/** A strict ASCII batch; every path is quoted through an environment variable by cmd.exe.
 * There is deliberately no module/installation root input: the entry is fully relocatable. */
export function niubashLauncherBuildBatch({ vcvars, scratch, source, output }) {
  const values = { vcvars, scratch, source, output }
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string' || value === '') throw new Error(`missing launcher build path: ${name}`)
  }
  const compiler = [
    ...LAUNCHER_COMPILER_FLAGS,
    '"%DSH_OPS_LAUNCHER_SOURCE%"',
    '/Fe:"%DSH_OPS_LAUNCHER_OUTPUT%"',
    '/link',
    ...LAUNCHER_LINKER_FLAGS,
  ]
  const commands = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'set "CL="',
    'set "_CL_="',
    'set "LINK="',
    'set "_LINK_="',
    'call "%DSH_OPS_LAUNCHER_VCVARS%" >nul',
    'if errorlevel 1 exit /b 1',
    'cd /d "%DSH_OPS_LAUNCHER_SCRATCH%"',
    'if errorlevel 1 exit /b 1',
    `cl.exe ${compiler.join(' ')}`,
    'if errorlevel 1 exit /b 1',
  ]
  return {
    text: `${commands.join('\r\n')}\r\n`,
    env: {
      DSH_OPS_LAUNCHER_VCVARS: vcvars,
      DSH_OPS_LAUNCHER_SCRATCH: scratch,
      DSH_OPS_LAUNCHER_SOURCE: source,
      DSH_OPS_LAUNCHER_OUTPUT: output,
    },
  }
}

/** Require an x64 PE32+ executable image (not a DLL) and return only the verified identity. */
export function inspectPortableExecutable(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('PE input must be bytes')
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buffer.length < 0x40 || buffer[0] !== 0x4d || buffer[1] !== 0x5a) {
    throw new Error('not a PE image: missing MZ header')
  }
  const peOffset = buffer.readUInt32LE(0x3c)
  if (peOffset < 0x40 || peOffset + 24 > buffer.length) {
    throw new Error('truncated PE header: e_lfanew points outside the image')
  }
  if (buffer[peOffset] !== 0x50 || buffer[peOffset + 1] !== 0x45
    || buffer[peOffset + 2] !== 0x00 || buffer[peOffset + 3] !== 0x00) {
    throw new Error('not a PE image: missing PE signature')
  }
  const machine = buffer.readUInt16LE(peOffset + 4)
  if (machine !== 0x8664) {
    throw new Error(`unsupported PE machine 0x${machine.toString(16).padStart(4, '0')}; expected x64 (0x8664)`)
  }
  const optionalSize = buffer.readUInt16LE(peOffset + 20)
  const characteristics = buffer.readUInt16LE(peOffset + 22)
  if ((characteristics & 0x0002) === 0) throw new Error('PE image is not executable')
  if ((characteristics & 0x2000) !== 0) throw new Error('PE image is a DLL; launcher.exe must be an executable')
  const optionalOffset = peOffset + 24
  if (optionalSize < 2 || optionalOffset + 2 > buffer.length) {
    throw new Error('truncated PE optional header')
  }
  const magic = buffer.readUInt16LE(optionalOffset)
  if (magic !== 0x20b) {
    throw new Error(`unsupported PE optional-header magic 0x${magic.toString(16)}; expected PE32+ (0x20b)`)
  }
  return { format: 'PE32+', machine: 'x64' }
}

/** Enforce the 192 KiB budget before asking whether the bytes are a real x64 executable. */
export function assertLauncherArtifact(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('launcher artifact must be bytes')
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buffer.length === 0) throw new Error('launcher.exe is empty')
  if (buffer.length > MAX_LAUNCHER_BYTES) {
    throw new Error(`launcher.exe is ${buffer.length} bytes; the limit is ${MAX_LAUNCHER_BYTES} bytes (192 KiB)`)
  }
  return inspectPortableExecutable(buffer)
}

/** A local build receipt, not a pinned manifest entry. Every digest names bytes actually read.
 * It records no build-machine installation directory: the executable has no such path either. */
export function createLauncherProvenance({ sources, artifactBytes }) {
  if (sources === null || typeof sources !== 'object' || Array.isArray(sources) || Object.keys(sources).length === 0) {
    throw new Error('provenance needs source digests')
  }
  for (const [name, digest] of Object.entries(sources)) {
    if (typeof name !== 'string' || typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) {
      throw new Error(`invalid source digest: ${name}`)
    }
  }
  const pe = assertLauncherArtifact(artifactBytes)
  return {
    version: 1,
    kind: 'local-niubash-launcher-build',
    platform: 'win32-x64',
    pinned: false,
    scope: 'Local build receipt only; not a release pin or a manifest entry.',
    entry: {
      target: SIBLING_TARGET,
      resolution: 'GetModuleFileNameW(self) directory',
      relocation: 'same bytes after rename or move; no build-time absolute path or extra runtime arguments',
    },
    sources: { ...sources },
    artifact: {
      file: LAUNCHER_FILE,
      sha256: sha256(artifactBytes),
      bytes: artifactBytes.length,
      maxBytes: MAX_LAUNCHER_BYTES,
      pe,
    },
    build: {
      compiler: 'MSVC cl.exe (Windows x64)',
      compilerFlags: [...LAUNCHER_COMPILER_FLAGS],
      linkerFlags: [...LAUNCHER_LINKER_FLAGS],
    },
  }
}

/** Publish a complete pair by swapping a fresh directory. Until the swap succeeds no receipt exists. */
export function publishLauncherArtifacts({ outputDirectory, artifactBytes, provenance }) {
  const pe = assertLauncherArtifact(artifactBytes)
  const artifactHash = sha256(artifactBytes)
  if (provenance === null || typeof provenance !== 'object' || Array.isArray(provenance)) {
    throw new Error('publishing needs a launcher provenance object')
  }
  if (provenance.pinned !== false || Object.hasOwn(provenance, 'pin')) {
    throw new Error('launcher build provenance must not claim a release pin')
  }
  if (provenance.artifact?.file !== LAUNCHER_FILE || provenance.artifact?.sha256 !== artifactHash
    || provenance.artifact?.bytes !== artifactBytes.length
    || provenance.artifact?.pe?.format !== pe.format || provenance.artifact?.pe?.machine !== pe.machine) {
    throw new Error('provenance.json does not describe the launcher bytes')
  }
  if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory)
    || path.parse(outputDirectory).root === outputDirectory) {
    throw new Error('launcher output must be an absolute non-root directory')
  }
  let existing = null
  try {
    existing = fs.lstatSync(outputDirectory)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (existing !== null) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) {
      throw new Error('refusing to replace a non-directory or linked launcher output path')
    }
    for (const name of fs.readdirSync(outputDirectory)) {
      if (name !== LAUNCHER_FILE && name !== PROVENANCE_FILE) {
        throw new Error(`refusing to replace launcher output containing ${name}`)
      }
    }
  }
  fs.mkdirSync(path.dirname(outputDirectory), { recursive: true })
  const staging = fs.mkdtempSync(`${outputDirectory}.stage-`)
  const previous = `${outputDirectory}.previous-${randomUUID()}`
  let moved = false
  let installed = false
  try {
    fs.writeFileSync(path.join(staging, LAUNCHER_FILE), artifactBytes)
    fs.writeFileSync(path.join(staging, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`)
    if (existing !== null) {
      fs.renameSync(outputDirectory, previous)
      moved = true
    }
    try {
      fs.renameSync(staging, outputDirectory)
      installed = true
    } catch (error) {
      if (moved) {
        try {
          fs.renameSync(previous, outputDirectory)
          moved = false
        } catch (restoreError) {
          throw new AggregateError([error, restoreError], 'failed to install the launcher and restore the previous output')
        }
      }
      throw error
    }
  } finally {
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch (error) {
      console.error(`launcher staging cleanup failed for ${staging}: ${error.message}`)
    }
    if (installed && moved) {
      try {
        fs.rmSync(previous, { recursive: true, force: true })
      } catch (error) {
        console.error(`launcher previous-output cleanup failed for ${previous}: ${error.message}`)
      }
    }
  }
  return {
    file: path.join(outputDirectory, LAUNCHER_FILE),
    receipt: path.join(outputDirectory, PROVENANCE_FILE),
    pe,
  }
}
