/**
 * The catalog wizard card.
 *
 * One dropdown of routes the host offers, one button that spends the operator's model
 * quota, and one line reporting what happened. Everything it shows comes from the host
 * call: the card never guesses a model id, a path or a result.
 *
 * @module dsh-ops/client/wizard
 */
import { useCallback, useEffect, useRef, useState } from 'react'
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
  // A run outlives the card whenever the page is left mid-call; a state write after the
  // unmount is at best wasted and at worst a React warning, so every write checks first.
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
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
      setChoice(current => current === '' ? answer.value.selected ?? '' : current)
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
    const model = catalog?.models.find(entry => entry.key === choice)
    if (model === undefined || busy) return
    setBusy(true); setNote(undefined)
    try {
      const answer = await api.wizardRun({ provider: model.provider, model: model.model })
      if (!mounted.current) return
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      const value = answer.value
      // One sentence, one verdict. A failure that also refused some entries must stay a
      // failure: appending the refusal count must not repaint it as a success.
      const refused = value.discarded?.length ?? 0
      setNote({
        ok: value.status === 'written' || value.status === 'unchanged',
        text: resultText(value, t) + (refused === 0 ? '' : ' · ' + t('wizardDiscarded', { count: String(refused) })),
      })
      void load(() => mounted.current)
    } catch (error) {
      if (mounted.current) setNote({ ok: false, text: error instanceof Error ? error.message : String(error) })
    } finally {
      if (mounted.current) setBusy(false)
    }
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
