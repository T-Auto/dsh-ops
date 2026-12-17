import type { WizardTarget } from '../settings/wizard-contract.js'
import { useEffect, useRef, useState } from 'react'
import type { RuntimeRemote } from '../settings/runtime-contract.js'
import { LegacyWizard } from './legacy-wizard.js'
import { Maintenance } from './maintenance.js'
import type { Translator } from './locales.js'

export function WizardCard({ api, t }: { api: RuntimeRemote; t: Translator }) {
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [legacy, setLegacy] = useState(false)
  const [target, setTarget] = useState<WizardTarget>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const run = async (): Promise<void> => {
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      const answer = await api.wizardTarget()
      if (!mounted.current) return
      if (!answer.ok) { setError(answer.error.message); return }
      if (answer.value.revision) {
        if (answer.value.pending?.length) setTarget(answer.value)
        else setError(t('organizeEmpty'))
        return
      }
      setError(t('wizardUnavailable'))
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  return <section className="ops-detail" aria-label={t('wizardTitle')}>
    <div className="ops-status-card">
      <h3 className="ops-detail-title">{t('wizardTitle')}</h3>
      <p className="ops-field-hint">{t('wizardHint')}</p>
      <button type="button" className="ops-small" disabled={busy || !!target} onClick={() => { void run() }}>
        {busy ? t('wizardBusy') : t('wizardRun')}</button>
      {error && <p className="ops-field-error" role="status">{error}</p>}
    </div>
    {target && <Maintenance api={api} target={target} t={t} close={() => setTarget(undefined)} />}
    {legacy ? <LegacyWizard api={api} t={t} /> :
      <button type="button" className="ops-small" disabled={busy} onClick={() => setLegacy(true)}>
        {t('legacyWizardTitle')}</button>}
  </section>
}
