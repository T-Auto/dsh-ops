import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { WizardTarget } from '../settings/wizard-contract.js'
import type { Translator } from './locales.js'
import { Maintenance, BatchSummary } from './maintenance.js'
import type { RuntimeRemote } from '../settings/runtime-contract.js'

// The optional conversation package supplies this slot on Web hosts.
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'conversation.hero.options': { kind: 'list'; scope: 'session' }
  }
}

interface Summary {
  blank: boolean
  retainedBy: { mainView?: number }
  projectionValues?: { agentPreset?: string }
}
export interface SessionList {
  subscribe(listener: () => void): () => void
  getSnapshot(): { byId: Record<string, Summary> }
}
interface Props {
  sessionId: string
  list: SessionList
  api: RuntimeRemote
  t: Translator
}

export function CatalogReminder(props: Props) {
  const { list, sessionId } = props
  const active = useSyncExternalStore(listener => list.subscribe(listener), () => {
    const row = list.getSnapshot().byId[sessionId]
    return row?.blank && (row.retainedBy.mainView ?? 0) > 0 && row.projectionValues?.agentPreset === 'ops-ptc'
  })
  return active ? <Reminder key={sessionId} {...props} /> : null
}

// A dismissal belongs to one conversation, including remounts in this tab.
const skipped = new Set<string>()
function Reminder({ api, t, sessionId }: Props) {
  const key = 'dsh-ops:skip-session:' + sessionId
  const [target, setTarget] = useState<WizardTarget>()
  const [opened, setOpened] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (skipped.has(key)) return
    try { if (window.sessionStorage.getItem(key)) return } catch { /* memory only */ }
    let stale = false
    void api.wizardTarget().then(result => {
      if (stale || !result.ok || !result.value.pending?.length || !result.value.revision || document.hidden) return
      setTarget(result.value)
      dialog.current?.showModal()
    }).catch(() => { /* Optional reminder: no interruption if the check fails. */ })
    return () => { stale = true }
  }, [api, key])
  function dismiss() {
    skipped.add(key)
    try { window.sessionStorage.setItem(key, '1') } catch { /* memory only */ }
    setOpened(false)
    dialog.current?.close()
  }
  return <dialog ref={dialog} className="ops-reminder" aria-label={t('reminderTitle')} onCancel={dismiss}>
    {opened && target ? <Maintenance api={api} t={t} target={target} close={dismiss} /> : <>
    <strong>{t('reminderTitle')}</strong>
    {target && <BatchSummary t={t} target={target} />}
    <p>{t('reminderHint')}</p>
    <footer>
      <button type="button" className="ops-small" onClick={dismiss}>{t('reminderLater')}</button>
      <button type="button" className="ops-primary" disabled={!target} onClick={() => setOpened(true)}>{t('reminderOpen')}</button>
    </footer></>}
  </dialog>
}
