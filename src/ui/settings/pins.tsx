import { useEffect, useState } from 'react'
import type { WizardPinsView } from '../../settings/wizard-contract.js'
import type { RuntimeRemote } from '../../settings/runtime-contract.js'
import type { Translator } from './locales.js'

/** Lazy, model-free editor for the host tools pinned always visible. */
export function PinEditor({ api, t }: { api: RuntimeRemote; t: Translator }) {
  const [view, setView] = useState<WizardPinsView>()
  const [draft, setDraft] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [saved, setSaved] = useState<string>()
  useEffect(() => {
    let stale = false
    setBusy(true); setError(undefined); setSaved(undefined)
    void api.wizardPins().then(answer => {
      if (stale) return
      if (!answer.ok) throw new Error(answer.error.message)
      setView(answer.value); setDraft(new Set(answer.value.pinned))
    }).catch((reason: unknown) => {
      if (!stale) setError(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { if (!stale) setBusy(false) })
    return () => { stale = true }
  }, [api])
  const dirty = !!view && (draft.size !== view.pinned.length || view.pinned.some(name => !draft.has(name)))
  function toggle(target: string) {
    if (!view?.configured || saving) return
    setSaved(undefined); setError(undefined)
    setDraft(previous => {
      const next = new Set(previous)
      if (next.has(target)) next.delete(target); else next.add(target)
      return next
    })
  }
  async function save() {
    if (!view || saving || !dirty || !view.configured) return
    setSaving(true); setError(undefined); setSaved(undefined)
    try {
      const answer = await api.wizardSetPins({ revision: view.revision, pinned: [...draft] })
      if (!answer.ok) throw new Error(answer.error.message)
      setView(answer.value); setDraft(new Set(answer.value.pinned))
      setSaved(t('pinSaved', { count: answer.value.pinned.length }))
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }
  return <section className="ops-settings" aria-label={t('pinTitle')} aria-busy={busy || saving}>
    <strong>{t('pinTitle')}</strong>
    <p className="ops-field-hint">{t('pinHint')}</p>
    {busy && !view && <div role="status">{t('pinLoading')}</div>}
    {error && <div role="alert">{error}</div>}
    {view && !view.configured && <p className="ops-note">{t('pinNoIndex')}</p>}
    {view?.configured && !view.active && <p className="ops-note">{t('pinInactive')}</p>}
    {view && view.entries.length === 0 && view.orphan.length === 0 && <p>{t('pinEmpty')}</p>}
    {view && (view.entries.length > 0 || view.orphan.length > 0) && <ul>
      {view.entries.map(entry => <li key={entry.target}>
        <label><input type="checkbox" checked={draft.has(entry.target)} disabled={!view.configured || saving}
          onChange={() => toggle(entry.target)} />{' '}{entry.name} <code>{entry.target}</code></label>
      </li>)}
      {view.orphan.map(target => <li key={target}>
        <label><input type="checkbox" checked={draft.has(target)} disabled={!view.configured || saving}
          onChange={() => toggle(target)} />{' '}{target} · {t('pinOrphan')}</label>
      </li>)}
    </ul>}
    {view && <div>{t('pinCount', { count: draft.size })}</div>}
    {saved && <p className="ops-note" role="status">{saved}</p>}
    {view && <button type="button" className="ops-primary" disabled={saving || !dirty || !view.configured} onClick={() => void save()}>
      {saving ? t('pinSaving') : t('pinSave')}</button>}
  </section>
}
