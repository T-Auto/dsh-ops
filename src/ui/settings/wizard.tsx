import type { WizardTarget } from '../../settings/wizard-contract.js'
import { useEffect, useRef, useState } from 'react'
import type { RuntimeRemote } from '../../settings/runtime-contract.js'
import { LegacyWizard } from './legacy-wizard.js'
import { Maintenance } from './maintenance.js'
import { PinEditor } from './pins.js'
import type { Translator } from './locales.js'

export function WizardCard({ api, t }: { api: RuntimeRemote; t: Translator }) {
  const generation = useRef(0)
  const [legacy, setLegacy] = useState(false)
  const [pinsOpen, setPinsOpen] = useState(false)
  const [target, setTarget] = useState<WizardTarget>()
  const [inventory, setInventory] = useState<WizardTarget>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [empty, setEmpty] = useState(false)
  useEffect(() => {
    setTarget(undefined); setPinsOpen(false)
    void refresh(false)
    return () => { generation.current++ }
  }, [api])
  async function refresh(open: boolean) {
    const request = ++generation.current
    setBusy(true); setError(undefined); setEmpty(false)
    try {
      const answer = await api.wizardTarget()
      if (request !== generation.current) return
      if (!answer.ok) throw new Error(answer.error.message)
      if (!answer.value.revision || !answer.value.pending) throw new Error(t('wizardUnavailable'))
      setInventory(answer.value)
      if (!open) return
      if (answer.value.pending.length || answer.value.notListed?.length) setTarget(answer.value)
      else setEmpty(true)
    } catch (reason) {
      if (request !== generation.current) return
      setInventory(undefined)
      if (open) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }
  const collected = inventory?.collected, last = inventory?.lastCheck, updated = inventory?.updates ?? 0
  return <section className="ops-detail" aria-label={t('wizardTitle')}>
    <div className="ops-status-card">
      <h3 className="ops-detail-title">{t('wizardTitle')}</h3>
      <p className="ops-field-hint">{t('wizardHint')}</p>
      {!target && collected && <div className="ops-catalog-review">
        <details>
          <summary>{t('catalogCollected')} {collected.length}{!!inventory?.groups && ` · ${t('catalogGroups')} ${inventory.groups}`} · {t('catalogNew')} {(inventory?.pending?.length ?? 0) - updated} · {t('catalogUpdated')} {updated}</summary>
          <ul>{collected.map(name => <li key={name}>{name}
            {inventory?.notListed?.includes(name) && ` · ${t('catalogNotListed')}`}</li>)}</ul>
        </details>
        {!inventory?.configured && !!collected.length && <div>{t('catalogInactive')}</div>}
        {last ? <div>{t('catalogLast')} · {t('organizeOk')} {last.success} · {t('organizeFailed')} {last.failed} · {t('organizePending')} {last.unverified}</div>
          : !!collected.length && <div>{t('catalogNoCheck')}</div>}
      </div>}
      <button type="button" className="ops-small" disabled={busy || !!target} onClick={() => { setPinsOpen(false); void refresh(true) }}>
        {busy ? t('wizardBusy') : t('wizardRun')}</button>
      <button type="button" className="ops-small" disabled={busy || !!target} aria-expanded={pinsOpen}
        onClick={() => setPinsOpen(open => !open)}>{pinsOpen ? t('pinClose') : t('pinOpen')}</button>
      {empty && <p className="ops-note" role="status">{t('organizeEmpty')}</p>}
      {error && <p className="ops-field-error" role="status">{error}</p>}
    </div>
    {target && <Maintenance api={api} target={target} t={t} close={() => { setTarget(undefined); void refresh(false) }} />}
    {pinsOpen && !target && <PinEditor api={api} t={t} />}
    {legacy ? <LegacyWizard api={api} t={t} review={() => { void refresh(true) }} /> :
      <button type="button" className="ops-small" disabled={busy} onClick={() => setLegacy(true)}>
        {t('legacyWizardTitle')}</button>}
  </section>
}
