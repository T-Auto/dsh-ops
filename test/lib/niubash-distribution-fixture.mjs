/** Real frozen distribution and its import closure for release/IPC fixtures only. */
import fs from 'node:fs'
import path from 'node:path'
import { PACKAGE_ROOT } from './harness.mjs'
import { NIUBASH_GENERATED_FACES, NIUBASH_PACKAGE_PATH, NIUBASH_PIN, niubashBundledArchivePath, stageNiubashArchive, stageNiubashPackageArchive, verifyNiubashPackageDir, verifyNiubashTree } from '../../lib/cli/niubash-payload.js'
import { NIUBASH_WINUXCMD } from '../../lib/niubash/faces.js'

export const NIUBASH_MODULES = ['niubash/runtime.js', 'niubash/extract-worker.js', 'niubash/faces.js', 'niubash/prepared-cache.js',
  'niubash/seal.js', 'paths.js', 'cli/niubash-payload.js', 'cli/niubash-payload-manifest.json']

export function copyFixtureModules(root, files = NIUBASH_MODULES) {
  for (const file of files) {
    const target = path.join(root, 'lib', file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(PACKAGE_ROOT, 'lib', file), target)
  }
}

/** A tree with the pinned layout and sizes but sparse zero bytes: what metadata-only checks accept. */
export function syntheticNiubashTree(target) {
  for (const name of NIUBASH_PIN.directories) fs.mkdirSync(path.join(target, name), { recursive: true })
  for (const [name, size] of Object.entries(NIUBASH_PIN.sizes)) {
    const file = path.join(target, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
    fs.truncateSync(file, size)
  }
  // A complete installation tree carries the generated argv0 faces beside winuxcmd.exe.
  const winuxcmd = path.join(target, NIUBASH_WINUXCMD)
  for (const name of NIUBASH_GENERATED_FACES) {
    const face = path.join(target, name)
    fs.mkdirSync(path.dirname(face), { recursive: true })
    try { fs.linkSync(winuxcmd, face) } catch { fs.copyFileSync(winuxcmd, face) }
  }
  return target
}

export function stageFixtureNiubash(target) {
  const bundled = niubashBundledArchivePath(path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH))
  if (process.env.DSH_OPS_NIUBASH_ARCHIVE) {
    stageNiubashArchive(process.env.DSH_OPS_NIUBASH_ARCHIVE, target)
  } else if (fs.existsSync(bundled)) {
    stageNiubashArchive(bundled, target)
  } else {
    const source = path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH)
    verifyNiubashTree(source)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.cpSync(source, target, { recursive: true, dereference: false })
  }
  verifyNiubashTree(target)
  return target
}

/** Stage the compact archive package layout for pack/release tests (avoids recompressing 174 MB). */
export function stageFixtureNiubashPackage(target) {
  const bundled = niubashBundledArchivePath(path.join(PACKAGE_ROOT, NIUBASH_PACKAGE_PATH))
  const archive = process.env.DSH_OPS_NIUBASH_ARCHIVE || (fs.existsSync(bundled) ? bundled : undefined)
  if (!archive) throw new Error('stageFixtureNiubashPackage requires DSH_OPS_NIUBASH_ARCHIVE or a staged bundled archive')
  stageNiubashPackageArchive(archive, target)
  verifyNiubashPackageDir(target)
  return target
}
