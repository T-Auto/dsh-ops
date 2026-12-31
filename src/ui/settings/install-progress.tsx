import { useEffect, useState } from 'react'
import type { InstallProgress, RuntimeRemote } from '../../settings/runtime-contract.js'
import type { Translator } from './locales.js'

/** No byte estimate until the CLI has actually written the pinned archive. */
export function DownloadProgress({ api, id, t }: { api: RuntimeRemote; id: string; t: Translator }) {
  const [sample, setSample] = useState<InstallProgress | null | undefined>(null)
  useEffect(() => {
    let stale = false, timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      try {
        const answer = await api.installProgress(id)
        if (stale) return
        if (!answer.ok) { setSample(undefined); return }
        setSample(answer.value)
        timer = setTimeout(poll, 500)
      } catch { if (!stale) setSample(undefined) }
    }
    void poll()
    return () => { stale = true; clearTimeout(timer) }
  }, [api, id])
  return <label className="ops-note">
    {sample ? t('archiveProgress', { bytes: sample.bytes, total: sample.total }) : t(sample === null ? 'archiveWaiting' : 'archiveUnavailable')}
    <progress value={sample?.bytes} max={sample?.total} />
  </label>
}

/** Release the socket behind an error response without letting disposal failures mask the UI error. */
async function discardBody(response: Response) {
  try {
    if (response.body != null && typeof response.body.cancel === 'function') await response.body.cancel()
    else if (typeof response.text === 'function') await response.text()
  } catch { /* failure state is already reported below */ }
}

/** Reuse the Host's owner-only launch route; no new open-path remote or shell. */
export function ManualInstall({ home, t }: { home: string; t: Translator }) {
  const [opening, setOpening] = useState(false), [failed, setFailed] = useState(false)
  async function open() {
    setOpening(true); setFailed(false)
    try {
      const response = await fetch('open-in-app/open', {
        method: 'POST', mode: 'same-origin', redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app: 'explorer', path: home }),
      })
      if (!response.ok) { await discardBody(response); setFailed(true) }
      else if ((await response.json()).ok !== true) setFailed(true)
    } catch { setFailed(true) }
    finally { setOpening(false) }
  }
  return <details className="ops-catalog-review">
    <summary>{t('manualInstall')}</summary>
    <p>{t('manualSteps')}</p>
    <code>{home}</code>
    <button type="button" className="ops-link ops-row-action" disabled={opening} onClick={() => void open()}>{t('openHome')}</button>
    {failed && <p className="ops-note" role="status">{t('openHomeFailed')}</p>}
    <p><code>dsh-ops bash-runtime install</code></p>
  </details>
}
