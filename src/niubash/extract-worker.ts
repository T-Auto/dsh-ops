/** Worker-thread entry that extracts and verifies the bundled Niubash archive off the main thread. */
import { parentPort, workerData } from 'node:worker_threads'
import { stageNiubashArchive } from '../cli/niubash-payload.js'

const data = workerData as { archivePath?: unknown; target?: unknown } | undefined
if (!data || typeof data.archivePath !== 'string' || typeof data.target !== 'string') {
  throw new Error('extract-worker requires string archivePath and target')
}

const executable = stageNiubashArchive(data.archivePath, data.target)
parentPort?.postMessage({ ok: true, executable })
