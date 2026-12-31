/**
 * The catalog wizard card.
 *
 * The server owns the generated document. The card lists routes, runs the
 * selected one, and reports what happened.
 *
 * @module dsh-ops/client/legacy-wizard
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RuntimeRemote } from '../../settings/runtime-contract.js'
import type { WizardCatalog, WizardResult } from '../../settings/wizard-contract.js'
import type { Translator } from './locales.js'

/** One sentence per outcome; a failure keeps the host's own words. */
function resultText(value: WizardResult, t: Translator): string {
  const groups = value.groups === undefined ? '' : ` · ${t('catalogGroups')} ${value.groups}`
  if (value.status === 'written') return `${t('wizardWritten')} ${value.file ?? ''}`.trim() + groups
  if (value.status === 'unchanged') return t('wizardUnchanged') + groups
  return `${t('wizardFailed')} ${value.message}`
}

/** The card itself: list routes, run one, report. */
export function LegacyWizard({ api, t, review }: { api: RuntimeRemote; t: Translator; review?: () => void }) {
  // A run outlives the card whenever the page is left mid-call; a state write after the
  // unmount is at best wasted and at worst a React warning, so every write checks first.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [catalog, setCatalog] = useState<WizardCatalog>()
  const [choice, setChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  // One read of the host's state, reused by the mount and by every finished run: after a
  // run the row may have been configured for the first time, so the snapshot the card
  // renders must come from the host again rather than from its own optimism.
  const load = useCallback(async (live: () => boolean): Promise<void> => {
    try {
      const answer = await api.wizardModels()
      if (!live()) return
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      setCatalog(answer.value)
      const { models, selected } = answer.value
      setChoice(current => [current, selected].find(key => models.some(item => item.key === key)) ?? models[0]?.key ?? '')
    } catch (error) {
      if (live()) setNote({ ok: false, text: error instanceof Error ? error.message : String(error) })
    }
  }, [api])
  useEffect(() => {
    let live = true
    void load(() => live)
    return () => { live = false }
  }, [load])
  const run = async (): Promise<void> => {
    if (busy) return
    const model = catalog?.models.find(entry => entry.key === choice)
    if (!model) return
    setBusy(true); setNote(undefined)
    try {
      const answer = await api.wizardRun({ provider: model.provider, model: model.model })
      if (!mounted.current) return
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      const value = answer.value
      setNote({
        ok: value.status === 'written' || value.status === 'unchanged',
        text: [resultText(value, t), value.backup && t('wizardBackup', { file: value.backup })].filter(Boolean).join(' · '),
      })
      void load(() => mounted.current)
      if (value.status === 'written' || value.status === 'unchanged') review?.()
    } catch (error) {
      if (mounted.current) setNote({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  const models = catalog?.models ?? []
  return <section className="ops-detail" aria-label={t('legacyWizardTitle')}>
    <div className="ops-status-card">
      <div className="ops-detail-head"><h3 className="ops-detail-title">{t('legacyWizardTitle')}</h3>
        {catalog?.target !== undefined && <span className="ops-detail-metric">{catalog.target}</span>}</div>
      <p className="ops-field-hint">{t('legacyWizardHint')}</p>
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
          {busy ? t('legacyWizardBusy') : t('legacyWizardRun')}</button>
      </div>
      {note !== undefined && <p className={note.ok ? 'ops-note' : 'ops-field-error'} role="status">{note.text}</p>}
    </div>
  </section>
}
