import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { WizardTarget } from '../../settings/wizard-contract.js'
import type { Translator } from './locales.js'
import { Maintenance, BatchSummary } from './maintenance.js'
import type { RuntimeRemote } from '../../settings/runtime-contract.js'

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
  const [opening, setOpening] = useState(0)
  // New Session may retain the same blank before releasing its old main reference.
  // Observe that transition even when React batches the two notifications.
  useEffect(() => {
    const count = () => list.getSnapshot().byId[sessionId]?.retainedBy.mainView ?? 0
    let previous = count()
    return list.subscribe(() => {
      const next = count()
      if (next > previous) setOpening(n => n + 1)
      previous = next
    })
  }, [list, sessionId])
  return active ? <Reminder key={sessionId + ':' + opening} {...props} /> : null
}

function Reminder({ api, t }: Props) {
  const [target, setTarget] = useState<WizardTarget>()
  const [opened, setOpened] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let stale = false
    const show = () => {
      if (stale || document.hidden) return
      document.removeEventListener('visibilitychange', show)
      dialog.current?.showModal()
    }
    void api.wizardTarget().then(result => {
      if (stale || !result.ok || !result.value.pending?.length || !result.value.revision) return
      setTarget(result.value)
      if (document.hidden) document.addEventListener('visibilitychange', show)
      else show()
    }).catch(() => { /* Optional reminder: no interruption if the check fails. */ })
    return () => { stale = true; document.removeEventListener('visibilitychange', show) }
  }, [api])
  function dismiss() {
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
