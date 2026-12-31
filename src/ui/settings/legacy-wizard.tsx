/**
 * The catalog wizard card.
 *
 * The server owns the proposed document. The card reviews the diff and sends only
 * a one-use preview ID and the operator's decision.
 *
 * @module dsh-ops/client/legacy-wizard
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RuntimeRemote } from '../../settings/runtime-contract.js'
import type { WizardCatalog, WizardDecision, WizardDiscard, WizardPreview, WizardResult } from '../../settings/wizard-contract.js'
import type { ProposedTool } from '../../settings/wizard-parse.js'
import type { Translator } from './locales.js'

/** One sentence per outcome; a failure keeps the host's own words. */
function resultText(value: WizardResult, t: Translator): string {
  const groups = value.groups === undefined ? '' : ` · ${t('catalogGroups')} ${value.groups}`
  if (value.status === 'written') return `${t('wizardWritten')} ${value.file ?? ''}`.trim() + groups
  if (value.status === 'unchanged') return t('wizardUnchanged') + groups
  if (value.status === 'cancelled') return t('wizardCancelled')
  if (value.answerProblem) return t(({ budget: 'wizardBudget', empty: 'wizardEmpty', format: 'wizardFormat', batch: 'wizardBatch' } as const)[value.answerProblem])
  return `${t('wizardFailed')} ${value.message}`
}

function ToolLine({ item }: { item: ProposedTool }) {
  return <><code>{item.id} → {item.kind === 'host' ? item.target : item.executor}</code> · {item.name} — {item.description}</>
}

function CatalogReview({ preview, busy, decide, t }: { preview: WizardPreview; busy: boolean;
  decide: (mode: WizardDecision['mode']) => void; t: Translator }) {
  const [replace, setReplace] = useState(false)
  const { added, changed, omitted } = preview
  const count = (items: unknown[]) => ({ count: String(items.length) })
  return <div className="ops-catalog-review">
    <p className="ops-note" role="status">{t('wizardReview')}</p>
    {added.length > 0 && <details open={added.length <= 5}>
      <summary>{t('wizardAdded', count(added))}</summary>
      <ul>{added.map(item => <li key={item.id}><ToolLine item={item} /></li>)}</ul>
    </details>}
    {changed.length > 0 && <details>
      <summary>{t('wizardChanged', count(changed))}</summary>
      <ul>{changed.map(({ before, after }) => <li key={before.id}>
        <div>{t('wizardBefore')} · <ToolLine item={before} /></div>
        <div>{t('wizardAfter')} · <ToolLine item={after} /></div>
      </li>)}</ul>
    </details>}
    {omitted.length > 0 && <details open>
      <summary>{t('wizardOmitted', count(omitted))}</summary>
      <ul>{omitted.map(item => <li key={item.id}><ToolLine item={item} /></li>)}</ul>
    </details>}
    {(changed.length > 0 || omitted.length > 0) && <label className="ops-choice">
      <input type="checkbox" disabled={busy} checked={replace} onChange={event => setReplace(event.target.checked)} />
      {t('wizardConfirm', count(omitted))}
    </label>}
    <div className="ops-actions">
      <button type="button" className="ops-primary" disabled={busy} onClick={() => decide(replace ? 'replace' : 'merge')}>
        {t(replace ? 'wizardReplace' : added.length ? 'wizardMerge' : 'wizardKeep')}</button>
      <button type="button" className="ops-small" disabled={busy} onClick={() => decide('cancel')}>{t('wizardCancel')}</button>
    </div>
  </div>
}

/** The card itself: list routes, run one, report. */
export function LegacyWizard({ api, t, review }: { api: RuntimeRemote; t: Translator; review?: () => void }) {
  // A run outlives the card whenever the page is left mid-call; a state write after the
  // unmount is at best wasted and at worst a React warning, so every write checks first.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [preview, setPreview] = useState<WizardPreview>()
  const [discarded, setDiscarded] = useState<WizardDiscard[]>([])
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
  const run = async (decision?: WizardDecision): Promise<void> => {
    if (busy || (!decision && preview)) return
    const model = catalog?.models.find(entry => entry.key === choice)
    const perform = decision ? () => api.wizardApply(decision)
      : model && (() => api.wizardRun({ provider: model.provider, model: model.model }))
    if (!perform) return
    setBusy(true); setNote(undefined); setDiscarded([])
    try {
      const answer = await perform()
      if (!mounted.current) return
      if (decision) setPreview(undefined)
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      const value = answer.value
      if (value.answerProblem === 'batch') { setNote({ ok: true, text: t('wizardBatch') }); review?.(); return }
      setPreview(value.preview)
      setDiscarded(value.discarded ?? [])
      if (value.status === 'preview') return
      const refused = value.discarded?.length ?? 0
      setNote({
        ok: value.status === 'written' || value.status === 'unchanged' || value.status === 'cancelled',
        text: [resultText(value, t), value.backup && t('wizardBackup', { file: value.backup }),
          refused ? t('wizardDiscarded', { count: String(refused) }) : ''].filter(Boolean).join(' · '),
      })
      if (value.status !== 'cancelled') {
        void load(() => mounted.current)
        if (value.status === 'written' || value.status === 'unchanged') review?.()
      }
    } catch (error) {
      if (mounted.current && decision) setPreview(undefined)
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
          disabled={busy || !!preview || models.length === 0} onChange={event => setChoice(event.target.value)}>
          {models.length === 0 && <option value="">{t('wizardNoModels')}</option>}
          {models.map(model => <option key={model.key} value={model.key}>{model.label}</option>)}
        </select></label>
      {catalog?.note !== undefined && <p className="ops-field-hint">{catalog.note}</p>}
      {discarded.length > 0 && <details className="ops-catalog-review">
        <summary>{t('wizardRefusals', { count: String(discarded.length) })}</summary>
        <ul>{discarded.map(({ id, reason }, index) => <li key={index}><code>{id}</code> · {reason}</li>)}</ul>
      </details>}
      {preview ? <CatalogReview key={preview.id} preview={preview} busy={busy} t={t}
        decide={mode => { void run({ id: preview.id, mode }) }} /> : <div className="ops-actions">
        <button type="button" className="ops-small" disabled={busy || choice === '' || catalog?.problem !== undefined}
          onClick={() => { void run() }}>
          {busy ? t('legacyWizardBusy') : t('legacyWizardRun')}</button>
      </div>}
      {note !== undefined && <p className={note.ok ? 'ops-note' : 'ops-field-error'} role="status">{note.text}</p>}
    </div>
  </section>
}
