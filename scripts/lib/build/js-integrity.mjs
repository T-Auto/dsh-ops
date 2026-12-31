/**
 * Verify the JS payload of a packed tarball against the tree it was packed from.
 *
 * #1340: a Windows pnpm install of a published tgz unpacked JS files as 0 bytes
 * and the archive carried hard-link members, so the plugin import failed at
 * install time. `SHA256SUMS` proves the published bytes match the packed bytes;
 * nothing else proved the packed bytes match the source. This re-opens the
 * archive after packing and fails closed on any JS member that is a hard link,
 * is not an ordinary file, is 0 bytes, or whose size or sha256 differs from the
 * pre-pack tree, so a corrupted tarball fails here instead of on a user's host.
 *
 * @module dsh-ops/build/lib/js-integrity
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { tar } from './tar-modes.js'

const PREFIX = 'package/'
const JS_MEMBER = /\.(?:js|mjs|cjs)$/u

/**
 * Verify every JS member of a packed tarball against the pre-pack tree.
 * @param {string} file - the packed tarball.
 * @param {string} directory - the pre-pack tree the tarball was packed from.
 * @returns {Promise<number>} how many JS members were verified.
 */
export async function checkPackedJsIntegrity(file, directory) {
  const problems = []
  const seen = new Set()
  let verified = 0
  tar.list({ file, sync: true, strict: true, onentry(entry) {
    const name = entry.path
    const segments = name.split('/')
    if (name.includes('\\') || name.startsWith('/') || segments.some(segment => segment === '..' || segment === '.')) {
      problems.push(`packed tarball carries an unsafe member path: ${name}`)
      return
    }
    // npm pack never emits hard links; their presence means the archive is not
    // the plain file tree npm produced (the #1340 unpacking failure mode).
    if (entry.type === 'Link') { problems.push(`packed tarball carries a hard-link member: ${name}`); return }
    if (!name.startsWith(PREFIX)) return
    if (seen.has(name)) { problems.push(`packed tarball carries a duplicate member: ${name}`); return }
    seen.add(name)
    if (!JS_MEMBER.test(name)) return
    if (entry.type !== 'File') { problems.push(`packed JS member is not an ordinary file: ${name}`); return }
    if (entry.size === 0) { problems.push(`packed JS member is 0 bytes: ${name}`); return }
    const source = path.join(directory, name.slice(PREFIX.length))
    if (!fs.existsSync(source)) { problems.push(`packed JS member has no pre-pack source: ${name}`); return }
    const bytes = fs.readFileSync(source)
    if (entry.size !== bytes.length) {
      problems.push(`packed JS size mismatch: ${name} is ${entry.size} bytes, pre-pack source is ${bytes.length}`)
      return
    }
    const packed = createHash('sha256')
    entry.on('data', chunk => packed.update(chunk))
    entry.on('end', () => {
      if (packed.digest('hex') !== createHash('sha256').update(bytes).digest('hex')) {
        problems.push(`packed JS sha256 mismatch: ${name}`)
      } else {
        verified += 1
      }
    })
  } })
  if (problems.length > 0) throw Error(`Packed JS integrity check failed:\n  - ${problems.join('\n  - ')}`)
  if (verified === 0) throw Error('Packed tarball carries no JS members to verify')
  return verified
}
