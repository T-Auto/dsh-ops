import { useEffect, useRef, useState } from 'react'
import type { RuntimeRemote } from '../settings/runtime-contract.js'
import { LegacyWizard } from './legacy-wizard.js'
import type { Translator } from './locales.js'

export interface Workspace {
  startSession(id: undefined, options: { agentPreset: 'ptc'; prompt: string; whenDraftExists: 'append' }): void
}

/** Only prepare a draft. Sending it and reviewing changes remain operator actions. */
export function WizardCard({ api, t, workspace }: { api: RuntimeRemote; t: Translator; workspace: () => Workspace | undefined }) {
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [legacy, setLegacy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const run = async (): Promise<void> => {
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      const answer = await api.wizardTarget()
      if (!mounted.current) return
      if (!answer.ok) { setError(answer.error.message); return }
      const navigation = workspace()
      if (!navigation?.startSession) { setError(t('wizardUnavailable')); return }
      const { file, configured, reservedIds } = answer.value
      const prompt = [
        t('wizardTask'),
        t(configured ? 'wizardConfigured' : 'wizardUnset') + ' ' + JSON.stringify(file),
        t('wizardInventory'), t('wizardFormat'),
        t('wizardReserved') + ' ' + reservedIds.join(', '),
        t('wizardSave'), t('wizardVerify'),
      ].join('\n\n')
      navigation.startSession(undefined, { agentPreset: 'ptc', prompt, whenDraftExists: 'append' })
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
      <button type="button" className="ops-small" disabled={busy} onClick={() => { void run() }}>
        {busy ? t('wizardBusy') : t('wizardRun')}</button>
      {error && <p className="ops-field-error" role="status">{error}</p>}
    </div>
    {legacy ? <LegacyWizard api={api} t={t} /> :
      <button type="button" className="ops-small" disabled={busy} onClick={() => setLegacy(true)}>
        {t('legacyWizardTitle')}</button>}
  </section>
}
