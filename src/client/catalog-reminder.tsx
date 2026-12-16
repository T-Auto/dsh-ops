import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { WizardTarget } from '../settings/wizard-contract.js'
import type { Translator } from './locales.js'
import { Maintenance } from './maintenance.js'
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

// Keep just a short fingerprint in browser storage, not paths or tool names.
function snoozeKey(target: WizardTarget): string {
  let hash = 0
  for (const char of JSON.stringify([target.file, target.configured, target.pending])) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  }
  return 'dsh-ops:catalog:' + hash
}

function Reminder({ api, t }: Props) {
  const [target, setTarget] = useState<WizardTarget>()
  const [opened, setOpened] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let stale = false
    void api.wizardTarget().then(result => {
      if (stale || !result.ok || !result.value.pending?.length || !result.value.revision || document.hidden) return
      try {
        if (Number(window.localStorage.getItem(snoozeKey(result.value))) > Date.now()) return
      } catch { return }
      setTarget(result.value)
      dialog.current?.showModal()
    }).catch(() => { /* Optional reminder: no interruption if the check fails. */ })
    return () => { stale = true }
  }, [api])
  function dismiss() {
    if (target?.pending?.length) {
      try { window.localStorage.setItem(snoozeKey(target), String(Date.now() + 86400000)) } catch { /* private window */ }
    }
    setOpened(false)
    dialog.current?.close()
  }
  return <dialog ref={dialog} className="ops-reminder" aria-label={t('reminderTitle')} onCancel={dismiss}>
    {opened && target ? <Maintenance api={api} t={t} target={target} close={dismiss} /> : <>
    <strong>{t('reminderTitle')}</strong>
    <p>{t('reminderHint')}</p>
    <footer>
      <button type="button" className="ops-small" onClick={dismiss}>{t('reminderLater')}</button>
      <button type="button" className="ops-primary" disabled={!target} onClick={() => setOpened(true)}>{t('reminderOpen')}</button>
    </footer></>}
  </dialog>
}
