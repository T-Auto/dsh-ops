/** Check the actual npm archive against the frozen payload inventory, not npm's file count. */
import { createHash } from 'node:crypto'
import { NIUBASH_GENERATED_FACES, NIUBASH_PIN, NIUBASH_PACKAGE_PATH, NIUBASH_RECEIPT, NIUBASH_EXECUTION_DIRECTORIES } from '../../../lib/cli/niubash-payload.js'
import { NIUBASH_WINUXCMD } from '../../../lib/niubash/faces.js'
import { tar } from './tar-modes.js'

export function checkNiubashTarball(file) {
  const prefix = `package/${NIUBASH_PACKAGE_PATH}/`
  const seen = new Set()
  const faces = new Set(NIUBASH_GENERATED_FACES)
  const contentClass = name => name === NIUBASH_WINUXCMD || faces.has(name)
  const winuxcmdSize = NIUBASH_PIN.sizes[NIUBASH_WINUXCMD]
  const winuxcmdSha256 = NIUBASH_PIN.files[NIUBASH_WINUXCMD]
  const links = []
  let contentFiles = 0
  let receipt = false
  tar.list({ file, sync: true, strict: true, onentry(entry) {
    if (!entry.path.startsWith(prefix)) return
    const name = entry.path.slice(prefix.length).replace(/\/$/u, '')
    if (!name && entry.type === 'Directory') return
    // Shell state directories are runtime-created; their contents are not payload.
    if (NIUBASH_EXECUTION_DIRECTORIES.some(directory => name === directory || name.startsWith(`${directory}/`))) return
    if (entry.type === 'Directory') {
      if (!NIUBASH_PIN.directories.includes(name)) throw Error(`Unknown packed Niubash directory: ${name}`)
      return
    }
    if (seen.has(name)) throw Error(`Ambiguous packed Niubash member: ${name}`)
    // npm pack preserves the staging hardlink between winuxcmd.exe and a generated
    // face as a TAR link; a registry tarball carries independent files. Both are
    // valid as long as the link stays inside the same winuxcmd byte class.
    if (entry.type === 'Link') {
      if (!contentClass(name)) throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
      const linkpath = String(entry.linkpath ?? '')
      const target = linkpath.startsWith(prefix) ? linkpath.slice(prefix.length) : linkpath
      if (!contentClass(target)) throw Error(`Invalid packed Niubash hardlink: ${name} -> ${linkpath}`)
      seen.add(name)
      links.push(target)
      return
    }
    if (entry.type !== 'File') throw Error(`Ambiguous packed Niubash member: ${name}`)
    seen.add(name)
    if (name === NIUBASH_RECEIPT) {
      const chunks = []
      entry.on('data', chunk => chunks.push(chunk))
      entry.on('end', () => {
        const record = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (record.version !== 1 || record.archiveSha256 !== NIUBASH_PIN.archiveSha256
          || record.upstreamVersion !== NIUBASH_PIN.upstreamVersion
          || record.executableSha256 !== NIUBASH_PIN.executableSha256
          || JSON.stringify(record.files) !== JSON.stringify(NIUBASH_PIN.files)
          || JSON.stringify(record.sizes) !== JSON.stringify(NIUBASH_PIN.sizes)) throw Error('Invalid packed Niubash provenance')
        receipt = true
      })
      return
    }
    const expectedSize = faces.has(name) ? winuxcmdSize : NIUBASH_PIN.sizes[name]
    const expectedSha256 = faces.has(name) ? winuxcmdSha256 : NIUBASH_PIN.files[name]
    if (!Object.hasOwn(NIUBASH_PIN.files, name) && !faces.has(name)) {
      throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    }
    if (contentClass(name)) contentFiles += 1
    if (entry.size !== expectedSize) throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    const hash = createHash('sha256')
    entry.on('data', chunk => hash.update(chunk))
    entry.on('end', () => {
      if (hash.digest('hex') !== expectedSha256) throw Error(`Packed Niubash checksum mismatch: ${name}`)
    })
  } })
  if (!receipt || seen.size !== Object.keys(NIUBASH_PIN.files).length + faces.size + 1) throw Error('Incomplete packed Niubash payload')
  if (contentFiles === 0 || links.some(target => !seen.has(target))) throw Error('Incomplete packed Niubash hardlinks')
}
