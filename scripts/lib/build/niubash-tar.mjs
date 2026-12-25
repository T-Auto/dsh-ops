/** Check the actual npm archive against the pinned Niubash archive payload. */
import { createHash } from 'node:crypto'
import {
  NIUBASH_PIN, NIUBASH_PACKAGE_PATH, NIUBASH_RECEIPT, assertArchiveProvenanceReceipt,
} from '../../../lib/cli/niubash-payload.js'
import { tar } from './tar-modes.js'

export function checkNiubashTarball(file) {
  const prefix = `package/${NIUBASH_PACKAGE_PATH}/`
  const seen = new Set()
  let archiveOk = false
  let receiptOk = false
  tar.list({ file, sync: true, strict: true, onentry(entry) {
    if (!entry.path.startsWith(prefix)) return
    const name = entry.path.slice(prefix.length).replace(/\/$/u, '')
    if (!name && entry.type === 'Directory') return
    if (entry.type !== 'File') throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    if (seen.has(name)) throw Error(`Ambiguous packed Niubash member: ${name}`)
    seen.add(name)
    if (name === NIUBASH_RECEIPT) {
      const chunks = []
      entry.on('data', chunk => chunks.push(chunk))
      entry.on('end', () => {
        assertArchiveProvenanceReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        receiptOk = true
      })
      return
    }
    if (name !== NIUBASH_PIN.archive) throw Error(`Unexpected or invalid packed Niubash member: ${name}`)
    if (entry.size !== NIUBASH_PIN.archiveBytes) throw Error(`Packed Niubash archive size mismatch: ${name}`)
    const hash = createHash('sha256')
    entry.on('data', chunk => hash.update(chunk))
    entry.on('end', () => {
      if (hash.digest('hex') !== NIUBASH_PIN.archiveSha256) throw Error(`Packed Niubash checksum mismatch: ${name}`)
      archiveOk = true
    })
  } })
  if (!archiveOk || !receiptOk || seen.size !== 2) throw Error('Incomplete packed Niubash payload')
}
