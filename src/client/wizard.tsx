/**
 * The catalog wizard card.
 *
 * One dropdown of routes the host offers, one button that spends the operator's model
 * quota, and one line reporting what happened. Everything it shows comes from the host
 * call: the card never guesses a model id, a path or a result.
 *
 * @module dsh-ops/client/wizard
 */
import { useEffect, useState } from 'react'
import type { RuntimeRemote } from '../settings/runtime-contract.js'
import type { WizardCatalog, WizardResult } from '../settings/wizard-contract.js'
import type { Translator } from './locales.js'

/** One sentence per outcome; a failure keeps the host's own words. */
function resultText(value: WizardResult, t: Translator): string {
  if (value.status === 'written') return `${t('wizardWritten')} ${value.file ?? ''}`.trim()
  if (value.status === 'unchanged') return t('wizardUnchanged')
  if (value.status === 'unavailable') return `${t('wizardFailed')} ${value.message}`
  return `${t('wizardFailed')} ${value.message}`
}

/** The card itself: list routes, run one, report. */
export function WizardCard({ api, t }: { api: RuntimeRemote; t: Translator }) {
  const [catalog, setCatalog] = useState<WizardCatalog>()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  useEffect(() => {
    let live = true
    void api.wizardModels().then(answer => {
      if (!live) return
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      setCatalog(answer.value)
      setChoice(answer.value.selected ?? '')
    }).catch((error: unknown) => {
      if (live) setNote({ ok: false, text: error instanceof Error ? error.message : String(error) })
    })
    return () => { live = false }
  }, [api])
  const run = async (): Promise<void> => {
    const model = catalog?.models.find(entry => entry.key === choice)
    if (model === undefined || busy) return
    setBusy(true); setNote(undefined)
    try {
      const answer = await api.wizardRun({ provider: model.provider, model: model.model })
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      const value = answer.value
      setNote({ ok: value.status === 'written' || value.status === 'unchanged', text: resultText(value, t) })
      if (value.discarded !== undefined && value.discarded.length > 0) {
        setNote({ ok: true, text: resultText(value, t) + ' · ' + t('wizardDiscarded', { count: String(value.discarded.length) }) })
      }
    } catch (error) { setNote({ ok: false, text: error instanceof Error ? error.message : String(error) }) }
    finally { setBusy(false) }
  }
  const models = catalog?.models ?? []
  return <section className="ops-detail" aria-label={t('wizardTitle')}>
    <div className="ops-status-card">
      <div className="ops-detail-head"><h3 className="ops-detail-title">{t('wizardTitle')}</h3>
        {catalog?.target !== undefined && <span className="ops-detail-metric">{catalog.target}</span>}</div>
      <p className="ops-field-hint">{t('wizardHint')}</p>
      {/* Nothing is claimed before the host answers: an unloaded catalog is not an
          unconfigured one, and a broken row reports its own reason instead. */}
      {catalog?.problem !== undefined && <p className="ops-field-error" role="status">{catalog.problem}</p>}
      {catalog !== undefined && catalog.problem === undefined && catalog.target === undefined
        && <p className="ops-note">{t('wizardTargetUnset')}</p>}
      <label className="ops-field"><span className="ops-field-label">{t('wizardModel')}</span>
        <select className="ops-input" aria-label={t('wizardModel')} value={choice}
          disabled={busy || models.length === 0} onChange={event => setChoice(event.target.value)}>
          {models.length === 0 && <option value="">{t('wizardNoModels')}</option>}
          {models.map(model => <option key={model.key} value={model.key}>{model.label}</option>)}
        </select></label>
      {catalog?.note !== undefined && <p className="ops-field-hint">{catalog.note}</p>}
      <div className="ops-actions">
        <button type="button" className="ops-small" disabled={busy || choice === '' || catalog?.problem !== undefined}
          onClick={() => { void run() }}>
          {busy ? t('wizardBusy') : t('wizardRun')}</button>
      </div>
      {note !== undefined && <p className={note.ok ? 'ops-note' : 'ops-field-error'} role="status">{note.text}</p>}
    </div>
  </section>
}
