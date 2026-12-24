#!/usr/bin/env node
/** Offline MSVC build for the Niubash argv0 launcher. The entry is relocatable: no installation
 * or payload directory is passed to the compiler and nothing is staged into the Niubash payload. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  LAUNCHER_FILE, MAX_LAUNCHER_BYTES, assertLauncherArtifact, createLauncherProvenance,
  niubashLauncherBuildBatch, publishLauncherArtifacts, sha256, sha256File,
} from './lib/niubash-launcher-build.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUTPUT = path.join(ROOT, 'runtime', 'win32-x64', 'niubash-launcher')
const HELP = `Usage: node bin/build-niubash-launcher.mjs [--out <directory>] [--vcvars <vcvars64.bat>]

Builds launcher.exe offline with the installed MSVC x64 toolchain and Windows SDK. No package
installation, download, network or payload stage is used. The same bytes are relocatable: at run
time the entry reads its own actual image path with GetModuleFileNameW and starts the fixed sibling
winuxcmd.exe in that directory. No module root, installation directory or target path is an input
to this build, and no such path is embedded in the executable.

Outputs launcher.exe and provenance.json into --out. The default is
runtime/win32-x64/niubash-launcher (ignored build output, never commit it). A relative --out
resolves from this repository root. --vcvars overrides DSH_OPS_VCVARS64; without either, vswhere
looks for the latest installed x64 MSVC build tools.

The built file is a template for an argv0 face: copying it to true.exe, cat.exe, ... and keeping
winuxcmd.exe in the same directory is the supported layout. Running it under its template name
launcher.exe forwards that name as argv[0]; install it under the face name winuxcmd should dispatch.
`

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function isInsideOrEqual(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function resolveVcvars(requested) {
  const selected = requested ?? process.env.DSH_OPS_VCVARS64
  if (selected) {
    const file = path.resolve(selected)
    if (!isFile(file)) throw new Error(`vcvars64.bat not found: ${file}; set --vcvars or DSH_OPS_VCVARS64`)
    return file
  }
  const programFiles = process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)'
  const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  if (!isFile(vswhere)) {
    throw new Error(`vswhere.exe not found at ${vswhere}; set --vcvars or DSH_OPS_VCVARS64 to vcvars64.bat`)
  }
  const discovered = spawnSync(vswhere, [
    '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property', 'installationPath',
  ], { encoding: 'utf8', windowsHide: true })
  if (discovered.error) throw discovered.error
  if (discovered.status !== 0) throw new Error(`vswhere.exe failed with exit code ${discovered.status}`)
  const installation = discovered.stdout.trim()
  if (installation === '') throw new Error('vswhere.exe found no x64 MSVC build tools; set --vcvars or DSH_OPS_VCVARS64')
  const vcvars = path.join(installation, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
  if (!isFile(vcvars)) throw new Error(`vcvars64.bat not found at ${vcvars}; set --vcvars or DSH_OPS_VCVARS64`)
  return vcvars
}

function build(outputDirectory, vcvars) {
  const source = path.join(ROOT, 'native', 'niubash-launcher', 'launcher.cpp')
  const sources = {
    'native/niubash-launcher/launcher.cpp': sha256File(source),
    'bin/build-niubash-launcher.mjs': sha256File(fileURLToPath(import.meta.url)),
    'bin/lib/niubash-launcher-build.mjs': sha256File(path.join(ROOT, 'bin', 'lib', 'niubash-launcher-build.mjs')),
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-niubash-launcher-'))
  try {
    const batch = niubashLauncherBuildBatch({
      vcvars, scratch, source, output: path.join(scratch, LAUNCHER_FILE),
    })
    const batchFile = path.join(scratch, 'build.cmd')
    fs.writeFileSync(batchFile, batch.text, 'ascii')
    const compilation = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', batchFile], {
      stdio: 'inherit', windowsHide: true, env: { ...process.env, ...batch.env },
    })
    if (compilation.error) throw compilation.error
    if (compilation.status !== 0) {
      throw new Error(`Niubash launcher build failed: ${compilation.status ?? 'no exit status'}`)
    }
    const artifactBytes = fs.readFileSync(path.join(scratch, LAUNCHER_FILE))
    const pe = assertLauncherArtifact(artifactBytes)
    const provenance = createLauncherProvenance({ sources, artifactBytes })
    const published = publishLauncherArtifacts({ outputDirectory, artifactBytes, provenance })
    console.log(`Built ${LAUNCHER_FILE}: ${artifactBytes.length} bytes (limit ${MAX_LAUNCHER_BYTES}), ${pe.format}/${pe.machine}`)
    console.log(`sha256 ${sha256(artifactBytes)}`)
    console.log(`Staged ${published.file} and ${published.receipt}`)
    console.log('Local receipt only; not a release pin. Target resolution is the runtime sibling winuxcmd.exe.')
  } finally {
    try {
      fs.rmSync(scratch, { recursive: true, force: true })
    } catch (error) {
      console.error(`launcher build scratch cleanup failed for ${scratch}: ${error.message}`)
    }
  }
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      vcvars: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(HELP)
    return
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Build the Niubash launcher on Windows x64 with MSVC')
  }
  const outputDirectory = path.resolve(ROOT, values.out ?? DEFAULT_OUTPUT)
  if (path.parse(outputDirectory).root === outputDirectory) {
    throw new Error('--out must not be a drive or filesystem root')
  }
  const runtimeRoot = path.join(ROOT, 'runtime')
  const distRoot = path.join(ROOT, 'dist')
  if (isInsideOrEqual(ROOT, outputDirectory)
    && !isInsideOrEqual(runtimeRoot, outputDirectory) && !isInsideOrEqual(distRoot, outputDirectory)) {
    throw new Error('--out inside this repository must be under runtime/ or dist/ so the binary is not committed')
  }
  build(outputDirectory, resolveVcvars(values.vcvars))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`build:niubash-launcher: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
