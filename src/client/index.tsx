import { CatalogReminder, type SessionList } from './catalog-reminder.js'
import type { Context, PluginDetailProps } from '../adapter/dsh/types.js'
import type {} from '../adapter/dsh/types.js'
import { useSyncExternalStore } from 'react'
import { RUNTIME_REMOTE } from '../settings/runtime-contract.js'
import type { BashSource, RuntimeAction, RuntimeRemote } from '../settings/runtime-contract.js'
import { en, zh } from './locales.js'
import type { Translator } from './locales.js'
import { RowSettings } from './row-settings.js'
import { DiagnosticsSection, hasStatus } from './detail.js'
import { WizardCard } from './wizard.js'
import type { PluginInstaller } from './detail.js'
import type { SettingsProps } from './forms.js'
import { ROW_ID } from './row-schema.js'

/** The slice of the host's remote gateway this half needs. */
interface RemoteHost {
  readonly opsSettings?: RuntimeRemote
  $mount(remote: typeof RUNTIME_REMOTE): Promise<unknown>
}

/** Both spellings of an associated Remote service across DSH 0.3 (dot) and 0.4 (colon). */
const REMOTE_OPS_SETTINGS_KEYS = ['remote:opsSettings', 'remote.opsSettings']
const REMOTE_PLUGIN_MANAGER_KEYS = ['remote:pluginManager', 'remote.pluginManager']

/**
 * The Host's access gate, as published on the `remoteAccess` Client service.
 *
 * A local subset: this bundle only keeps effects installed while one endpoint
 * is allowed, and the Host still enforces every Remote call of its own accord.
 * A Host that publishes no such service has no per-call permission surface.
 */
interface RemoteAccessGate {
  /**
   * Keep the callback's effects installed while the peer may call `action`.
   * @param action - a `pluginManager/*` endpoint of the Host's Remote map.
   * @param callback - creates one disposer for the installed effects, or an iterable of them.
   * @returns an idempotent disposer for the controller and its effects.
   */
  whenAccess(action: string, callback: () => (() => void) | Iterable<() => void>): () => void
}

/** The one plugin-manager endpoint the companion controls cannot work without. */
const PLUGIN_LIST = 'pluginManager/listPlugins'
export const name = 'dsh-ops-settings'
export const inject = ['slots', 'locale', 'remote']
export async function apply(ctx: Context): Promise<void> {
  ctx.effect(() => ctx.locale.register('dshOps', { en, zh }), 'dsh-ops: settings dictionaries')
  // Reach the remote through the service object, not through `ctx.remote.*`: the
  // dotted property is traced and only readable from a context that injects that
  // service, which a render callback is not.
  const remote = ctx.get('remote') as unknown as RemoteHost
  // A missing remote must not blank the page: configuration still works, and the
  // status card reports the failure instead of pretending the runtime is fine.
  let mountError: string | undefined
  try { await remote.$mount(RUNTIME_REMOTE) } catch (error) { mountError = error instanceof Error ? error.message : String(error) }
  // Resolve the namespace once, here: `remote.opsSettings` is traced, so it may
  // only be read from this context. A render callback is not this context, and a
  // lazy read there is exactly what used to crash the status card.
  // The client-side service key is `remote:<namespace>` on DSH 0.4 and
  // `remote.<namespace>` on earlier hosts; the namespace is the one the mounted
  // descriptors declare (`RUNTIME_DESCRIPTORS` entries carry
  // `namespace: 'opsSettings'`), not the package name: `RUNTIME_REMOTE.package`
  // is `dsh-ops`, which names the Remote contribution, never a service key. So
  // `remote.opsSettings` is the only key that can answer, the gateway never
  // builds `remote.dsh-ops`, and the former fallback was dead code — removed.
  const safeGet = (context: Context, keys: readonly string[]): unknown => {
    for (const key of keys) {
      try {
        const value = (context as unknown as { get(name: string): unknown }).get(key)
        if (value !== undefined && value !== null) return value
      } catch { /* try the other spelling */ }
    }
    return undefined
  }
  const lookup = (): RuntimeRemote | undefined => safeGet(ctx, REMOTE_OPS_SETTINGS_KEYS) as RuntimeRemote | undefined
  let mounted: RuntimeRemote | undefined
  try { mounted = lookup() } catch { mounted = undefined }
  // The components already treat a thrown call as a reported failure, so the
  // fallback throws rather than inventing a remote error envelope.
  const reason = mounted === undefined
    ? `dsh-ops: the opsSettings remote is unavailable${mountError === undefined ? '' : `: ${mountError}`}`
    : ''
  const miss = async (): Promise<never> => { throw new Error(reason) }
  const api: RuntimeRemote = mounted ?? { snapshot: miss, plan: miss, select: miss, installProgress: miss, execute: miss, applyDefaultPreset: miss, restoreConfig: miss,
    maintain: miss, wizardTarget: miss, wizardModels: miss, wizardRun: miss, wizardApply: miss, wizardRemember: miss }
  // The companion installer is a second Remote namespace that mounts separately
  // from the gateway. Its lifetime only controls the companion controls, so the
  // row and its draft can stay mounted either way.
  let plugins: PluginInstaller | undefined
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const snapshot = () => plugins
  const publish = (installer: PluginInstaller | undefined) => {
    plugins = installer
    for (const listener of listeners) listener()
  }
  /**
   * Subscribe the installer namespace, including its own unmount.
   * @returns the disposer that withdraws the subscription and its published installer.
   */
  const mountInstaller = (): (() => void) => {
    const fiber = ctx.inject(['remote'], inner => {
      if (typeof inner.on !== 'function') return
      let published: PluginInstaller | undefined
      const lookupInstaller = (): PluginInstaller | undefined =>
        safeGet(inner, REMOTE_PLUGIN_MANAGER_KEYS) as PluginInstaller | undefined
      const sync = (): void => {
        const installer = lookupInstaller()
        published = installer
        publish(installer)
      }
      // DSH 0.3 emits `remote.pluginManager`, DSH 0.4 emits the normalized
      // `remote:pluginManager`; watch both instead of injecting one spelling.
      inner.on('internal/service', (serviceName: string) => {
        if (REMOTE_PLUGIN_MANAGER_KEYS.includes(serviceName)) sync()
      })
      inner.effect(() => {
        sync()
        return () => {
          if (published !== undefined && plugins === published) publish(undefined)
          published = undefined
        }
      }, 'dsh-ops: companion installer')
    })
    return () => { void fiber.dispose() }
  }
  // A peer that may not read the Host's plugin list must not be asked to: the
  // installer is subscribed only while `pluginManager/listPlugins` is allowed,
  // so a withdrawn grant publishes nothing and the page sends no call at all.
  // The install action is only reachable behind that read; the Host still
  // enforces `pluginManager/installBundle` itself. A Host without an access gate
  // has no per-call permission surface, so there the installer stays as it was.
  const access = ctx.get('remoteAccess') as RemoteAccessGate | undefined
  if (access === undefined) void mountInstaller()
  else {
    ctx.effect(() => access.whenAccess(PLUGIN_LIST, function* () {
      yield mountInstaller()
    }), 'dsh-ops: companion installer access gate')
  }
  function Configuration(props: SettingsProps) {
    return <RowSettings {...props} plugins={useSyncExternalStore(subscribe, snapshot, snapshot)} api={api} />
  }
  function Diagnostics(props: PluginDetailProps & { t: Translator }) {
    return <DiagnosticsSection {...props} plugins={useSyncExternalStore(subscribe, snapshot, snapshot)} api={api} />
  }
  ctx.slots.inject('conversation.hero.options', function* () {
    const sessions = ctx.get('sessions') as { list?: SessionList } | undefined
    const list = sessions?.list
    if (!list || !mounted) return
    yield ctx.slots.register({ name: 'conversation.hero.options', id: 'dsh-ops.catalog', locale: 'dshOps',
      inject: (id: string) => ({ catalogSessionId: id }) },
      (props: { catalogSessionId: string; t: Translator }) =>
        <CatalogReminder sessionId={props.catalogSessionId} t={props.t} list={list} api={api} />)
  })
  function Wizard(props: PluginDetailProps & { t: Translator }) {
    // The slot is mounted for every plugin's detail page, and a disabled row publishes
    // no directory to fill: the card stays on pages where its write would be read.
    if (!hasStatus(props.subject)) return null
    const enabled = props.subject.kind === 'bundle' ? props.subject.pkg.enabled
      : props.subject.kind === 'row' ? props.subject.row.enabled : false
    return enabled ? <WizardCard t={props.t} api={api} /> : null
  }
  // The page's chrome travels as the bundle's own `meta().stylesheets` record:
  // the Host's renderer installs it with the module record and removes it when
  // the module is disabled or replaced, so nothing here may touch `document.head`.
  // One page for the one row the bundle inserts. The row carries the whole
  // configuration, so a saved row override still opens this page.
  ctx.slots.inject('plugins.row.config', function* () {
    yield ctx.slots.register({ name: 'plugins.row.config', key: `${ROW_ID}#${ROW_ID}`, locale: 'dshOps' },
      (props: SettingsProps) => props.view === 'summary'
        ? <>{props.t('rowSummary')}</>
        : <Configuration {...props} />)
  })
  // The status card reports the Host runtime; a row without runtime facts renders
  // nothing, and a disabled bundle or row renders nothing either. Configuration
  // stays on the row's own page, which is the one native slot that hands a page a
  // writable form for this row; the bundle page only carries this card.
  ctx.slots.inject('plugins.detail.section', function* () {
    yield ctx.slots.register({ name: 'plugins.detail.section', id: 'dsh-ops.diagnostics', order: 50, locale: 'dshOps' },
      Diagnostics)
    yield ctx.slots.register({ name: 'plugins.detail.section', id: 'dsh-ops.wizard', order: 60, locale: 'dshOps' },
      Wizard)
  })
}
