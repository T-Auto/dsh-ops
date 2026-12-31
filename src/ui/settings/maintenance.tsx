import { useEffect, useRef, useState } from 'react'
import type { RuntimeRemote } from '../../settings/runtime-contract.js'
import type { WizardModel, WizardTarget } from '../../settings/wizard-contract.js'
import type { MaintenanceReport } from '../../settings/maintenance-contract.js'
import type { Translator } from './locales.js'

interface Props { api: RuntimeRemote; target: WizardTarget; t: Translator; close(): void }

export function BatchSummary({ target, t }: Pick<Props, 'target' | 't'>) {
  const total = target.pending?.length ?? 0, updated = target.updates ?? 0
  const groups = target.sources ?? []
  const capacity = target.capacity
  if (!total) return null
  return <div>
    <div>{t('catalogNew')} {total - updated} · {t('catalogUpdated')} {updated} · {t('catalogBatch')} {target.batchSize ?? total}{!!target.groups && ` · ${t('catalogGroups')} ${target.groups}`}</div>
    {capacity && <div>{t('catalogCapacity')} {capacity.used}/{capacity.limit} · {t('catalogAvailable')} {capacity.available}
      {capacity.overflow > 0 && <div>{t('catalogOverflow')} {capacity.overflow} · {t('catalogFreeSpace')}</div>}
    </div>}
    <div>{groups.slice(0, 5).map(g => `${g.source}${g.inferred ? ' (' + t('catalogGuess') + ')' : ''} × ${g.count}`).join(' · ')}
      {groups.length > 5 && ` … +${groups.length - 5}`}</div>
  </div>
}

export function Maintenance({ api, target, t, close }: Props) {
  const [draft, setDraft] = useState(t('organizeDraft'))
  const [models, setModels] = useState<WizardModel[]>([])
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<MaintenanceReport>()
  const [error, setError] = useState<string>()
  const [current, setCurrent] = useState<WizardTarget | undefined>(target)
  const revision = current?.revision
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    if (target.batchSize === 0) return
    let stale = false
    void api.wizardModels().then(reply => {
      if (stale) return
      if (!reply.ok) return setError(reply.error.message)
      const { models, selected } = reply.value
      setModels(models)
      setKey(models.find(m => m.key === selected)?.key ?? models[0]?.key ?? '')
      if (!models.length) setError(t('organizeNoModel'))
    }).catch(err => { if (!stale) setError(String(err)) })
    return () => { stale = true; active.current?.abort() }
  }, [api, target.batchSize])
  async function send(retry?: string[]) {
    const model = models.find(m => m.key === key)
    if (!model || !revision || active.current || !draft.trim() || (!retry && current.batchSize === 0)) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true); setError(undefined)
    try {
      const route = { provider: model.provider, model: model.model }
      const answer = await api.maintain({ route, draft, revision, ...(retry ? { retry } : {}) }, controller.signal)
      if (!answer.ok) throw new Error(answer.error.message)
      setReport(answer.value)
      setCurrent(undefined)
      const next = await api.wizardTarget()
      if (!next.ok) throw new Error(next.error.message)
      setCurrent(next.value)
    } catch (err) { setError(String(err)) }
    finally { active.current = null; setBusy(false) }
  }
  const disabled = busy || !revision || !key || !draft.trim()
  const remaining = current?.pending?.length ?? report?.remaining
  const blocked = current?.batchSize === 0 && !report?.failed.length
  return <section className="ops-settings" aria-busy={busy}>
    <strong>{t('organizeTitle')}</strong>
    {current && !report?.failed.length && <BatchSummary t={t} target={current} />}
    {!blocked && <>
      <div>{t('organizeNotice')}</div>
      <select aria-label={t('organizeModel')} className="ops-input" value={key} disabled={busy} onChange={e => setKey(e.currentTarget.value)}>
        {models.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
      </select>
      <textarea aria-label={t('organizeDraft')} rows={4} value={draft} maxLength={2048} disabled={busy} onChange={e => setDraft(e.currentTarget.value)} />
    </>}
    {busy && <div role="status">{t('organizeBusy')}</div>}
    {error && <div role="alert">{error}</div>}
    {report && <div role="status">
      <strong>{report.saved ? t('organizeSaved') : t('organizeResult')}</strong>
      <div>{t('organizeOk')} {report.success.length} · {t('organizeFailed')} {report.failed.length} · {t('organizePending')} {report.unverified.length}</div>
      <div>{t('organizeRemaining')} {remaining}</div>
      {report.problem && <p role="alert">{report.problem}</p>}
      {!!report.failed.length && <div>{t('organizeQuestion')}</div>}
    </div>}
    <footer>
      <button type="button" className="ops-small" onClick={close}>{t('organizeClose')}</button>
      {!!report?.failed.length && <button type="button" className="ops-primary" disabled={disabled} onClick={() => void send(report.failed)}>{t('organizeRetry')}</button>}
      {(!report || (!!remaining && !report.failed.length)) && <button type="button" className="ops-primary" disabled={disabled || blocked} onClick={() => void send()}>{t(report ? 'organizeNext' : 'organizeSend')}</button>}
    </footer>
  </section>
}
