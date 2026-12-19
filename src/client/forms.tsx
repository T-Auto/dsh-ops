import { useEffect, useState } from 'react'
import type { ConfigPageForm, PluginConfigViewProps } from '../adapter/dsh/types.js'
import type { SettingsPathOpView } from '../adapter/dsh/types.js'
import type { Translator } from './locales.js'
export type SettingsProps = PluginConfigViewProps & { t: Translator }
export const errorText = (value: unknown): string => value instanceof Error ? value.message : String(value)
/**
 * A whole-page editor over one row's saved values.
 *
 * `baseline` is the value the draft was read from, not the latest Host value: a
 * Host reload while the page is dirty (another surface saved, the row was
 * re-applied) must not turn an untouched field into a write. Without it, saving
 * one changed switch would also clear a field somebody else had just set.
 */
export function useEditor<T>(form: ConfigPageForm | undefined, read: (value: Record<string, unknown>) => T, t: Translator) {
  const [draft, setDraft] = useState(() => read(form?.state.value ?? {}))
  const [baseline, setBaseline] = useState<Record<string, unknown>>(() => form?.state.value ?? {})
  const [revision, setRevision] = useState(form?.state.revision)
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ key: 'saved' | 'rejected' | 'restored' | 'restoreFailed' } | { text: string }>()
  const message = notice === undefined ? '' : 'key' in notice ? t(notice.key) : notice.text
  // A ready Host document that accepts writes is editable. The Host used to
  // distinguish its own page from another editor's with a `mode` field; that
  // field is gone, so writability is the only gate left.
  const ready = form?.state.status === 'ready' && form.state.writable !== false
  useEffect(() => {
    if (!dirty) { setDraft(read(form?.state.value ?? {})); setBaseline(form?.state.value ?? {}); setRevision(form?.state.revision) }
  }, [form?.state.revision, form?.state.status, read, dirty])
  const edit = (value: T, changed: boolean) => { setDraft(value); setDirty(changed); setNotice(undefined) }
  const reset = () => {
    setDraft(read(form?.state.value ?? {})); setBaseline(form?.state.value ?? {})
    setRevision(form?.state.revision); setDirty(false); setNotice(undefined)
  }
  const save = async (operations: readonly SettingsPathOpView[]) => {
    if (!form || !ready || busy || revision === undefined) return
    setBusy(true); setNotice(undefined)
    try {
      const accepted = await form.mutate(operations, revision)
      setNotice({ key: accepted ? 'saved' : 'rejected' })
      if (accepted) setDirty(false)
    } catch (error) { setNotice({ text: errorText(error) }) }
    finally { setBusy(false) }
  }
  const restored = (ok: boolean) => {
    if (ok) reset()
    setNotice({ key: ok ? 'restored' : 'restoreFailed' })
  }
  return { draft, baseline, revision, edit, dirty, busy, ready, message, reset, save, restored }
}
export function Unavailable({ form, t }: SettingsProps) {
  return <p role="status">{t(form?.state.status === 'loading' ? 'loading' : 'unavailable')}</p>
}
export function FormActions({ busy, dirty, valid = true, reset, message, t }: {
  busy: boolean; dirty: boolean; valid?: boolean; reset(): void; message: string; t: Translator
}) {
  return <><div className="ops-settings-actions">
    <button type="submit" className="ops-settings-primary" disabled={busy || !dirty || !valid}>{t(busy ? 'saving' : 'save')}</button>
    <button type="button" className="ops-reset" onClick={reset} disabled={busy}>{t('reset')}</button>
  </div>{message && <p role="status" className="ops-note">{message}</p>}</>
}
