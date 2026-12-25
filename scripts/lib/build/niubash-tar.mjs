/** Check the actual npm archive against the frozen payload inventory, not npm's file count. */
import { createHash } from 'node:crypto'
import {
  NIUBASH_GENERATED_FACES, NIUBASH_LAUNCHER_FACES, NIUBASH_PIN, NIUBASH_PACKAGE_PATH, NIUBASH_RECEIPT,
  NIUBASH_EXECUTION_DIRECTORIES, assertLauncherPeBytes,
} from '../../../lib/cli/niubash-payload.js'
import { NIUBASH_WINUXCMD } from '../../../lib/niubash/faces.js'
import { tar } from './tar-modes.js'

export function checkNiubashTarball(file) {
  const prefix = `package/${NIUBASH_PACKAGE_PATH}/`
  const seen = new Set()
  const faces = new Set(NIUBASH_GENERATED_FACES)
  const launcherFaces = new Set(NIUBASH_LAUNCHER_FACES)
  const recordedFaces = new Map()
  let checkedFacePe = false
  let winuxcmdSeen = false
  let receiptLauncher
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
    // Generated argv0 faces are independent regular files carrying the lightweight launcher.
    if (entry.type === 'Link' || entry.type === 'SymbolicLink') {
      throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    }
    if (entry.type !== 'File') throw Error(`Ambiguous packed Niubash member: ${name}`)
    seen.add(name)
    if (name === NIUBASH_RECEIPT) {
      const chunks = []
      entry.on('data', chunk => chunks.push(chunk))
      entry.on('end', () => {
        const record = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const launcher = record.launcher && typeof record.launcher === 'object' ? record.launcher : {}
        if (record.version !== 1 || record.archiveSha256 !== NIUBASH_PIN.archiveSha256
          || record.upstreamVersion !== NIUBASH_PIN.upstreamVersion
          || record.executableSha256 !== NIUBASH_PIN.executableSha256
          || launcher.file !== NIUBASH_PIN.launcher.file
          || launcher.source !== NIUBASH_PIN.launcher.source
          || launcher.sourceSha256 !== NIUBASH_PIN.launcher.sourceSha256
          || launcher.maxBytes !== NIUBASH_PIN.launcher.maxBytes
          || typeof launcher.bytes !== 'number' || !Number.isSafeInteger(launcher.bytes)
          || launcher.bytes <= 0 || launcher.bytes > NIUBASH_PIN.launcher.maxBytes
          || typeof launcher.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(launcher.sha256)
          || JSON.stringify(record.files) !== JSON.stringify(NIUBASH_PIN.files)
          || JSON.stringify(record.sizes) !== JSON.stringify(NIUBASH_PIN.sizes)) throw Error('Invalid packed Niubash provenance')
        receiptLauncher = { bytes: launcher.bytes, sha256: launcher.sha256 }
      })
      return
    }
    const isFace = faces.has(name)
    const isLauncher = launcherFaces.has(name)
    if (!Object.hasOwn(NIUBASH_PIN.files, name) && !isFace) {
      throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    }
    if (isLauncher) {
      if (entry.size <= 0 || entry.size > NIUBASH_PIN.launcher.maxBytes) {
        throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
      }
      const capturePe = !checkedFacePe
      if (capturePe) checkedFacePe = true
      const chunks = capturePe ? [] : undefined
      const hash = createHash('sha256')
      entry.on('data', chunk => {
        hash.update(chunk)
        if (chunks) chunks.push(chunk)
      })
      entry.on('end', () => {
        if (chunks) assertLauncherPeBytes(Buffer.concat(chunks))
        recordedFaces.set(name, { size: entry.size, sha256: hash.digest('hex') })
      })
      return
    }
    if (name === NIUBASH_WINUXCMD) winuxcmdSeen = true
    if (entry.size !== NIUBASH_PIN.sizes[name]) throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    const hash = createHash('sha256')
    entry.on('data', chunk => hash.update(chunk))
    entry.on('end', () => {
      if (hash.digest('hex') !== NIUBASH_PIN.files[name]) throw Error(`Packed Niubash checksum mismatch: ${name}`)
    })
  } })
  if (!receiptLauncher || seen.size !== Object.keys(NIUBASH_PIN.files).length + faces.size + 1) throw Error('Incomplete packed Niubash payload')
  if (!winuxcmdSeen) throw Error('Incomplete packed Niubash payload: winuxcmd.exe missing')
  for (const [name, info] of recordedFaces) {
    if (info.size !== receiptLauncher.bytes || info.sha256 !== receiptLauncher.sha256) {
      throw Error(`Packed Niubash checksum mismatch: ${name}`)
    }
  }
}
