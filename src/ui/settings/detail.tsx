/**
 * The detail-page status section: the one card a row's or the bundle's page gets.
 *
 * It reports only what the Host actually answered. The runtime snapshot exists
 * today; per-row tool-suppression facts do not, so a row without runtime facts
 * renders nothing instead of inventing a green status. A disabled bundle or row
 * renders nothing at all, matching the proposal in issue #462.
 */
import type { PluginDetailProps } from '../../host/types.js'
import type { DefaultPresetResult, RuntimeRemote, RuntimeResult, RuntimeSnapshot } from '../../settings/runtime-contract.js'
import { useEffect, useState } from 'react'
import { DownloadProgress, ManualInstall } from './install-progress.js'
import { useRuntime } from './runtime.js'
import { PLAN_KEYS } from './locales.js'
import { ROW_ID } from './row-schema.js'
import type { LocaleKey } from './row-schema.js'
import type { Translator } from './locales.js'

/** This plugin's package name; the detail slot is mounted for every plugin. */
const PACKAGE = 'dsh-ops'
/** The companion plugin this page can install; the only spec it is allowed to pass. */
const PWSH7 = 'dsh-win-pwsh7'

/**
 * The host installer surface this page uses (a subset of `pluginManager`).
 *
 * Upstream exports no type under this name: the Host's contract lives in the
 * generated `@deepseek-ai/dsh-plugin-manager/remote` declarations and in the
 * `PluginManager` implementation, and neither is a browser-safe value this
 * bundle may import. The members below are the endpoints this page calls, in
 * the Host's argument order, so a shape change fails here instead of at
 * runtime. `inspect` is optional because only the version preview uses it.
 */
export interface PluginInstaller {
  listPlugins(): Promise<unknown>
  /** The host requires the options object as a second argument, even when empty. */
  installBundle(spec: string, options?: Record<string, unknown>): Promise<unknown>
  /** Optional: resolve the spec first, so the preview can name the version. */
  inspect?(spec: string, options: { registry?: string }, signal: AbortSignal): Promise<unknown>
}

type CompanionStatus = { state: 'unknown' | 'absent' } | { state: 'present'; version?: string }

/** Read the Host's listPlugins response used by both settings views. */
export function companionStatus(result: unknown): CompanionStatus {
  const reply = result as { ok?: boolean; value?: unknown } | null | undefined
  const rows = Array.isArray(result) ? result : reply?.ok === true ? reply.value : undefined
  if (!Array.isArray(rows)) return { state: 'unknown' }
  let complete = true
  for (const row of rows) {
    // The Loader imports moduleName. Profile authors choose their own entry and patch IDs.
    if (typeof row?.moduleName !== 'string' || row.moduleName === '') { complete = false; continue }
    if (row.moduleName === PWSH7 || row.moduleName.startsWith(PWSH7 + '/')) {
      return { state: 'present', version: typeof row.version === 'string' ? row.version : undefined }
    }
  }
  return { state: complete ? 'absent' : 'unknown' }
}

/** One labelled fact of the status card. */
export interface StatusFact { readonly label: string; readonly value: string }
/** The status card content, derived from a snapshot alone. */
export interface StatusView { readonly summary: string; readonly facts: readonly StatusFact[]; readonly note: string }

const none = (t: Translator): string => t('statusNone')

/** One label for the shell implementation behind a resolved path. */
function engineLabel(engine: string, t: Translator): string {
  if (engine === 'niubash') return t('engineNiubash')
  if (engine === 'msys') return t('engineMsys')
  return none(t)
}

/** One label for where the resolved Bash came from. */
function sourceLabel(source: string, t: Translator): string {
  switch (source) {
    case 'config': return t('sourceConfig')
    case 'provisioned': return t('sourceProvisioned')
    case 'bundled': return t('sourceBundled')
    case 'path': return t('sourcePath')
    case 'well-known': return t('sourceWellKnown')
    default: return none(t)
  }
}

/** The one sentence that states where the running executor came from. */
function summaryFor(engine: string, source: string, t: Translator): string {
  if (engine === 'niubash') {
    if (source === 'bundled') return t('summaryNiubashBundled')
    if (source === 'provisioned') return t('summaryNiubashProvisioned')
    return t('summaryNiubashConfigured')
  }
  if (engine === 'msys') return source === 'config' ? t('summaryGitConfigured') : t('summaryGitSystem')
  return t('summaryMissing')
}

/**
 * Map a runtime snapshot onto the facts an operator can verify.
 *
 * The summary is derived from what the Host actually resolves per mode, never from
 * an inventory list: a payload shipped inside the package is a working executor
 * even though nothing was installed into `<DSH_HOME>`.
 * @param snapshot - the Host answer, or undefined before the first one.
 * @param t - the row's locale.
 * @returns the fact list and the footnote.
 */
export function statusView(snapshot: RuntimeSnapshot | undefined, t: Translator): StatusView {
  const note = t('runtimeHelp')
  if (snapshot === undefined) return { summary: t('summaryNone'), facts: [], note }
  const running = snapshot.modes.filter(mode => mode.enabled && mode.publishesBash)
  const uniform = snapshot.bash
  const summary = snapshot.modes.length > 0 && running.length === 0 ? t('summaryNoShell')
    : running.length === 0 ? t('summaryMissing')
      : uniform === undefined ? t('summaryMixed')
        : !uniform.available ? t('summaryMissing')
          : summaryFor(uniform.engine, uniform.source, t)
  const executor = uniform !== undefined
    ? `${engineLabel(uniform.engine, t)}（${sourceLabel(uniform.source, t)}）`
    : running.length === 0 ? none(t) : running.map(mode => `${mode.id}=${engineLabel(mode.engine, t)}`).join(', ')
  const facts: StatusFact[] = [
    { label: t('statusPlatform'), value: snapshot.platform },
    { label: t('statusExecutor'), value: executor },
    { label: t('statusBashPath'), value: uniform?.file ?? none(t) },
    { label: t('statusGit'), value: snapshot.git.length === 0 ? none(t) : snapshot.git.join(', ') },
    // `supported` is about the WinGet install/upgrade action, not the host pwsh itself.
    { label: t('statusPwsh'), value: snapshot.powerShell.version === undefined
      ? planLine(snapshot.powerShell.unavailable ?? none(t), t)
      : `${t('statusPwshReady')}（${snapshot.powerShell.version}）` },
  ]
  return { summary, facts, note }
}


/** Translate the host's invariant plan lines, keeping any line this page cannot parse. */
export function planLine(line: string, t: Translator): string {
  const download = /^Download (\S+)$/.exec(line)
  if (download !== null) return t('planDownload', { url: download[1] })
  const version = /^Version: ([\w.]+); bytes: (\d+); SHA-256: ([0-9a-f]+)$/i.exec(line)
  if (version !== null) return t('planVersion', { version: version[1], bytes: version[2], sha: version[3] })
  const directory = /^Install into (.+)$/.exec(line)
  if (directory !== null) return t('planInstallInto', { directory: directory[1] })
  if (line.startsWith('The pinned archive and executable are verified')) return t('planVerified')
  if (line.startsWith('Stop running Bash jobs before removal')) return t('planStopJobs')
  if (line.startsWith('Unowned directories exist')) return t('planUnowned')
  if (line.startsWith('Niubash installation is available only')) return t('planUnsupported')
  if (line.startsWith('No receipt-owned managed Bash')) return t('planNothing')
  if (line.startsWith('Keep unowned directory: ')) return t('planKeep', { directory: line.slice('Keep unowned directory: '.length) })
  if (line.startsWith('Old managed version may be replaced: ')) return t('planReplace', { directory: line.slice('Old managed version may be replaced: '.length) })
  if (line.startsWith('This action is Windows-only.')) return t('pwshUnsupported')
  if (line.startsWith('WinGet is unavailable.')) return t('pwshMissing')
  return line
}

function receipt(result: RuntimeResult, t: Translator): string {
  const { status, message } = result
  switch (status) {
    case 'busy': return t('resultBusy')
    case 'cancelled': return t('resultCancelled')
    case 'stale': return t('resultStale')
    case 'no-update': return t('resultNone')
    case 'unavailable': return t('resultUnavailable')
    case 'completed':
      if (message.startsWith('Managed Bash installation completed.')) return t('resultInstalled')
      if (message.startsWith('Removed the reviewed managed Bash directories.')) return t('resultRemoved')
      return t('resultApplied')
    case 'failed': {
      const suffix = ' Inspect managed Bash status; diagnostic details remain on the host.'
      if (!message.endsWith(suffix)) return t('resultFailed') + message
      const detail = message.slice(0, -suffix.length)
      return detail === 'Installer failed.' ? t('resultInstallFailed') : `${t('resultInstallFailed')} ${detail}`
    }
  }
}

/** Asking twice on the first button only disarms it; confirmation is a separate target. */
function CancelAction({ cancel, t }: { cancel(): void; t: Translator }) {
  const [state, setState] = useState<'idle' | 'confirm' | 'requested'>('idle')
  return <div className="ops-actions">
    <button type="button" className="ops-text-button" disabled={state === 'requested'} aria-expanded={state === 'confirm'}
      onClick={() => setState(state === 'confirm' ? 'idle' : 'confirm')}>{t(state === 'requested' ? 'cancelling' : 'cancel')}</button>
    {state === 'confirm' && <button type="button" className="ops-small" onClick={() => { setState('requested'); cancel() }}>
      {t('confirmCancel')}</button>}
  </div>
}

/** Whether this subject has a status section at all. */
export function hasStatus(subject: PluginDetailProps['subject']): boolean {
  if (subject.kind === 'item') return false
  // The section belongs to this plugin only: the slot is mounted for every detail
  // page, so matching on the subject kind alone painted the card on other plugins.
  if (subject.pkg.name !== PACKAGE) return false
  if (subject.kind === 'bundle') return true
  return subject.row.rowId === ROW_ID
}

/**
 * The `plugins.detail.section` contribution.
 * @param props - the page subject, its translator and the runtime remote.
 * @returns the section, or null on a page it has nothing for.
 */
export function DiagnosticsSection(props: PluginDetailProps & { t: Translator; api: RuntimeRemote; plugins?: PluginInstaller }) {
  const { subject, t, api, plugins } = props
  if (!hasStatus(subject)) return null
  const enabled = subject.kind === 'bundle' ? subject.pkg.enabled : subject.kind === 'row' ? subject.row.enabled : false
  if (!enabled) return null
  return <><RuntimeStatus api={api} t={t} plugins={plugins} />
    <DefaultPresetCard api={api} t={t} /></>
}

/** One stable sentence per action status; a failure keeps the host's own words. */
function defaultPresetText(value: DefaultPresetResult, t: Translator): string {
  if (value.status === 'applied') return t('defaultPresetApplied')
  if (value.status === 'no-update') return t('defaultPresetNoUpdate')
  if (value.status === 'unavailable') return t('defaultPresetUnavailable')
  return `${t('defaultPresetFailed')} ${value.message}`
}

/**
 * The default preset is one explicit action, not a switch.
 *
 * An automatic force could not be told apart from the operator's own choice: it
 * reappeared after every restart and undid a switch made on the settings page. A
 * button writes once and reports, so nothing happens while nobody presses it.
 */
function DefaultPresetCard({ api, t }: { api: RuntimeRemote; t: Translator }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string }>()
  const run = async (): Promise<void> => {
    setBusy(true); setNote(undefined)
    try {
      const answer = await api.applyDefaultPreset()
      if (!answer.ok) { setNote({ ok: false, text: answer.error.message }); return }
      const value = answer.value
      setNote({ ok: value.status === 'applied' || value.status === 'no-update', text: defaultPresetText(value, t) })
    } catch (error) { setNote({ ok: false, text: error instanceof Error ? error.message : String(error) }) }
    finally { setBusy(false) }
  }
  return <section className="ops-detail" aria-label={t('defaultPresetTitle')}>
    <div className="ops-status-card">
      <div className="ops-detail-head"><h3 className="ops-detail-title">{t('defaultPresetTitle')}</h3></div>
      <p className="ops-field-hint">{t('defaultPresetHint')}</p>
      <div className="ops-actions">
        <button type="button" className="ops-small" disabled={busy} onClick={() => { void run() }}>
          {busy ? t('defaultPresetBusy') : t('defaultPresetAction')}</button>
      </div>
      {note !== undefined && <p className={note.ok ? 'ops-note' : 'ops-field-error'} role="status">{note.text}</p>}
    </div>
  </section>
}

function RuntimeStatus({ api, t, plugins }: { api: RuntimeRemote; t: Translator; plugins?: PluginInstaller }) {
  const runtime = useRuntime(api)
  const view = statusView(runtime.snapshot, t)
  const [install, setInstall] = useState<'idle' | 'planned' | 'running' | 'done' | 'failed'>('idle')
  const [pwshPlan, setPwshPlan] = useState<{ version?: string; reason?: string }>({})
  const [elapsed, setElapsed] = useState(0)
  const [installError, setInstallError] = useState('')
  // installBundle blocks until the host applies it; a ticking line is the only honest
  // progress signal a page has, and it proves the action is not frozen.
  useEffect(() => {
    if (install !== 'running') return
    setElapsed(0)
    const timer = setInterval(() => setElapsed(seconds => seconds + 1), 1000)
    return () => clearInterval(timer)
  }, [install])
  const [workElapsed, setWorkElapsed] = useState(0)
  useEffect(() => {
    if (!runtime.busy) return
    setWorkElapsed(0)
    const timer = setInterval(() => setWorkElapsed(seconds => seconds + 1), 1000)
    return () => clearInterval(timer)
  }, [runtime.busy])
  useEffect(() => {
    if (install !== 'planned') return
    setPwshPlan({})
    if (plugins?.inspect === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    const inspect = async (): Promise<void> => {
      try {
        const answer = await plugins.inspect!(PWSH7, {}, signal) as { status?: string; version?: string; reason?: string }
        if (signal.aborted) return
        setPwshPlan({ ...(typeof answer?.version === 'string' ? { version: answer.version } : {}),
          ...(answer?.status === 'accepted' || answer?.status === undefined ? {} : { reason: answer.reason ?? answer.status }) })
      } catch { if (!signal.aborted) setPwshPlan({ reason: t('pwsh7PlanUnknown') }) }
    }
    void inspect()
    return () => controller.abort()
  }, [install, plugins, t])
  // The companion plugin's own state: the host's plugin list is the only source.
  const [companion, setCompanion] = useState<CompanionStatus>({ state: 'unknown' })
  useEffect(() => {
    setCompanion({ state: 'unknown' })
    if (plugins === undefined) return
    let current = true
    void Promise.resolve().then(() => plugins.listPlugins()).then(result => {
      if (current) setCompanion(companionStatus(result))
    }).catch(() => { if (current) setCompanion({ state: 'unknown' }) })
    return () => { current = false }
  }, [plugins])
  const installPwsh7 = async (): Promise<void> => {
    if (plugins === undefined) return
    setInstall('running')
    try {
      const result = await plugins.installBundle(PWSH7, {}) as {
        application?: string; reason?: unknown; message?: unknown
        error?: { diagnostic?: unknown; code?: unknown; message?: unknown }
      } | undefined
      if (result?.application === 'failed' || result?.application === 'cancelled') {
        const { error } = result
        const detail = [error?.diagnostic, error?.code, result.reason, error?.message, result.message]
          .find((value): value is string => typeof value === 'string' && value.trim() !== '')
        setInstallError(detail ?? '')
        setInstall('failed'); return
      }
      setCompanion({ state: 'present' }); setInstall('done')
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : String(error))
      setInstall('failed')
    }
  }
  const owned = runtime.snapshot?.managed.some(entry => entry.owned) === true
  const win32 = runtime.snapshot?.platform === 'win32'
  // The packaged payload is the executor; a `<DSH_HOME>` copy is an optional extra
  // and only deserves a row when one exists, or when installing is the recovery.
  const managed = runtime.snapshot?.managed ?? []
  const managedRow = managed.length > 0 || runtime.snapshot?.bash?.available !== true
  return <section className="ops-detail" aria-label={t('runtime')}>
    <div className="ops-status-card">
      <div className="ops-detail-head">
        <h3 className="ops-detail-title">{t('runtimeTitle')}</h3>
        {runtime.at !== undefined && <span className="ops-detail-metric">{t('refreshedAt')} {runtime.at}</span>}
        <button type="button" className="ops-small ops-detail-action" disabled={runtime.busy || runtime.refreshing}
          aria-busy={runtime.refreshing} onClick={() => void runtime.refresh()}>
          {runtime.refreshing ? t('redetecting') : t('redetect')}</button>
      </div>
      {runtime.snapshot === undefined
        ? <p className="ops-note" role="status">{runtime.refreshing ? t('redetecting') : runtime.message || t('noRuntime')}</p>
        : <>
          <div className="ops-status-body">
            <p className="ops-status-lead">{view.summary}</p>
            <dl className="ops-facts">
              {view.facts.map(fact => <div key={fact.label}>
                <dt>{fact.label}</dt><dd>{fact.value}</dd>
              </div>)}
              {managedRow && <div><dt>{t('statusManaged')}</dt><dd>{managed.length === 0
                ? <>{t('statusNone')}{win32 && <button type="button" className="ops-link ops-row-action" disabled={runtime.busy}
                  onClick={() => void runtime.preview('install-bash')}>{t('installAction')}</button>}</>
                : <>{managed.map(entry => entry.version).join(', ')}{owned && <button type="button"
                  className="ops-link ops-row-action" disabled={runtime.busy}
                  onClick={() => void runtime.preview('remove-bash')}>{t('removeAction')}</button>}</>}</dd></div>}
              <div><dt>{t('pwsh7Plugin')}</dt><dd>{companion.state === 'present'
                ? `${t('pwsh7Present')}（${companion.version?.trim() || runtime.snapshot.companion?.trim() || t('pwsh7VersionUnavailable')}）`
                : companion.state === 'unknown' ? t('pwsh7Unknown')
                : <>{t('pwsh7Absent')}{plugins !== undefined && <button type="button" className="ops-link ops-row-action"
                  aria-label={t('installPwsh7')} onClick={() => setInstall('planned')}>{t('installAction')}</button>}</>}</dd></div></dl>
            <p className="ops-status-note">{view.note}</p>
          </div>
        </>}
      {install === 'planned' && <div className="ops-preview" role="region" aria-label={t('preview')}>
        <ul>
          <li>{pwshPlan.version === undefined ? t('pwsh7PlanSource') : t('pwsh7PlanVersion', { version: pwshPlan.version })}</li>
          <li>{t('pwsh7PlanRestart')}</li>
        </ul>
        {pwshPlan.reason !== undefined && <p className="ops-note" role="status">{pwshPlan.reason}</p>}
        <div className="ops-actions">
          <button type="button" className="ops-primary" disabled={runtime.busy}
            onClick={() => void installPwsh7()}>{t('execute')}</button>
          <button type="button" className="ops-text-button" onClick={() => setInstall('idle')}>{t('dismiss')}</button>
        </div>
      </div>}
      {install !== 'idle' && install !== 'planned' && <p className="ops-note" role="status">
        {install === 'running' ? t('pwsh7Installing', { seconds: elapsed }) : install === 'done' ? t('pwsh7Installed') : `${t('pwsh7Failed')}${installError === '' ? '' : ` ${installError}`}`}
      </p>}
      {runtime.plan !== undefined && <div className="ops-preview" role="region" aria-label={t('preview')}>
        <p className="ops-status-lead">{t(PLAN_KEYS[runtime.plan.action] ?? PLAN_KEYS['install-bash'])}</p>
        <ul>{runtime.plan.details.map((line, index) => <li key={index}>{planLine(line, t)}</li>)}</ul>
        {runtime.plan.reason !== undefined && <p className="ops-note" role="status">{planLine(runtime.plan.reason, t)}</p>}
        {runtime.plan.action === 'install-bash' && runtime.plan.installHome && runtime.plan.available &&
          <ManualInstall key={runtime.plan.id} home={runtime.plan.installHome} t={t} />}
        <div className="ops-actions">
          <button type="button" className="ops-primary" disabled={!runtime.plan.available || runtime.busy}
            onClick={() => void runtime.execute()}>{t('execute')}</button>
          <button type="button" className="ops-text-button" disabled={runtime.busy}
            onClick={() => runtime.dismiss()}>{t('dismiss')}</button>
        </div>
      </div>}
      {runtime.busy && <p className="ops-note" role="status">{t('busySeconds', { seconds: workElapsed })}</p>}
      {runtime.busy && runtime.plan?.action === 'install-bash' && <DownloadProgress api={api} id={runtime.plan.id} t={t} />}
      {runtime.busy && runtime.plan && <CancelAction key={runtime.plan.id} cancel={runtime.cancel} t={t} />}
      {runtime.result !== undefined && <div className="ops-result" role="status">
        <p>{receipt(runtime.result, t)}</p>
        {runtime.result.exitCode !== undefined && <p>{t('exitCode')}: {runtime.result.exitCode ?? '—'}</p>}
        {runtime.result.effectState === 'unknown' && <p>{t('unknownEffect')}</p>}
      </div>}
      {runtime.message !== '' && runtime.snapshot !== undefined && <p className="ops-field-error" role="status">{runtime.message}</p>}
    </div>
  </section>
}
