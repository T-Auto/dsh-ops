/** Serialized catalog writer: version snapshots, failure history and version restore. */
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { catalogEventPath, loadToolIndex, parseCatalog, validateToolIndexCombination } from '../ptc/tool-index.js'
import { readExisting, writeCatalogAtomic } from './wizard-file.js'
import { CATALOG_VERSIONS_DIR } from './catalog-policy.js'
import type { CatalogOperation } from './catalog-plan.js'
import type {
  CatalogHistoryFailureView, CatalogLastSuccessView, CatalogRecordView, CatalogSwitchRecordView, CatalogVersionView,
} from './catalog-contract.js'

export interface CatalogVersionRecord {
  id: string
  at: number
  kind: 'rebuild' | 'extend' | 'refresh'
  added?: number
  changed?: number
  digest: string
  snapshot: string
}
export interface CatalogFailureRecord { id: string; at: number; key: string; reason: string }
export interface CatalogSwitchRecord {
  id: string
  at: number
  fromVersionId?: string
  toVersionId: string
  toAt: number
  toKind: 'rebuild' | 'extend' | 'refresh'
}
export interface CatalogCommitCounts { added: number; changed: number }
export interface CatalogCommitResult { status: 'written' | 'stale' | 'failed'; message?: string; version?: CatalogVersionRecord; stateError?: string }
export interface CatalogHistoryView { records: CatalogRecordView[]; lastSuccess?: CatalogLastSuccessView }
interface CatalogStateEntry {
  path?: string
  lastDigest?: string
  currentVersionId?: string
  versions: CatalogVersionRecord[]
  failures: CatalogFailureRecord[]
  switches: CatalogSwitchRecord[]
}
interface CatalogState { version: 2; catalogs: Record<string, CatalogStateEntry> }

const STATE = path.join('dsh-ops', 'catalog-state.json')
const MAX_VERSIONS = 5
const MAX_FAILURES = 5
const MAX_SWITCHES = 5
const digest = (text: string): string => createHash('sha256').update(text).digest('hex')
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isKind = (value: unknown): value is 'rebuild' | 'extend' | 'refresh' => value === 'rebuild' || value === 'extend' || value === 'refresh'
const optionalNumber = (value: unknown): boolean => value === undefined || typeof value === 'number'
const isVersion = (value: unknown): value is CatalogVersionRecord => isRecord(value)
  && typeof value.id === 'string' && typeof value.at === 'number' && isKind(value.kind)
  && typeof value.digest === 'string' && typeof value.snapshot === 'string'
  && optionalNumber(value.added) && optionalNumber(value.changed)
const isFailure = (value: unknown): value is CatalogFailureRecord => isRecord(value)
  && typeof value.id === 'string' && typeof value.at === 'number' && typeof value.key === 'string' && typeof value.reason === 'string'
const isSwitch = (value: unknown): value is CatalogSwitchRecord => isRecord(value)
  && typeof value.id === 'string' && typeof value.at === 'number' && typeof value.toVersionId === 'string'
  && typeof value.toAt === 'number' && isKind(value.toKind) && (value.fromVersionId === undefined || typeof value.fromVersionId === 'string')

/** One store per process owns all writes; every mutation is enqueued and compares its base first. */
export class CatalogStore {
  private readonly home: string
  private readonly emit: (absolute: string) => void
  private readonly now: () => number
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: { home: string; emit: (absolute: string) => void; now?: () => number }) {
    this.home = options.home
    this.emit = options.emit
    this.now = options.now ?? Date.now
  }

  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  private statePath(): string { return path.join(this.home, STATE) }
  private snapshotPath(snapshot: string): string { return path.join(this.home, snapshot) }

  private loadState(): CatalogState {
    try {
      const value = JSON.parse(fs.readFileSync(this.statePath(), 'utf8')) as unknown
      if (!isRecord(value) || value.version !== 2 || !isRecord(value.catalogs)) return { version: 2, catalogs: {} }
      const catalogs: Record<string, CatalogStateEntry> = {}
      for (const [key, raw] of Object.entries(value.catalogs)) {
        if (!isRecord(raw)) continue
        catalogs[key] = {
          ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
          ...(typeof raw.lastDigest === 'string' ? { lastDigest: raw.lastDigest } : {}),
          ...(typeof raw.currentVersionId === 'string' ? { currentVersionId: raw.currentVersionId } : {}),
          versions: Array.isArray(raw.versions) ? raw.versions.filter(isVersion) : [],
          failures: Array.isArray(raw.failures) ? raw.failures.filter(isFailure) : [],
          switches: Array.isArray(raw.switches) ? raw.switches.filter(isSwitch) : [],
        }
      }
      return { version: 2, catalogs }
    } catch { return { version: 2, catalogs: {} } }
  }

  private saveState(state: CatalogState): void {
    writeCatalogAtomic(this.statePath(), JSON.stringify(state, null, 2) + '\n', this.home)
  }

  /** Stable state key for a catalog path: resolve symlinks and normalize case on Windows. */
  private key(absolute: string): string {
    const resolved = path.resolve(absolute)
    let canonical = resolved
    try { canonical = fs.realpathSync.native(resolved) }
    catch {
      try { canonical = path.join(fs.realpathSync.native(path.dirname(resolved)), path.basename(resolved)) } catch { canonical = resolved }
    }
    return process.platform === 'win32' ? canonical.toLowerCase() : canonical
  }

  private entry(state: CatalogState, absolute: string): CatalogStateEntry {
    const key = this.key(absolute)
    return state.catalogs[key] ?? (state.catalogs[key] = { versions: [], failures: [], switches: [] })
  }

  private validated(next: string): void {
    const parsed = parseCatalog(JSON.parse(next), 'catalog write', 'user')
    const bundled = loadToolIndex()
    const reserved = new Set([...bundled.entries.map(entry => entry.id), ...bundled.groups.map(group => group.id)])
    for (const item of [...parsed.entries, ...parsed.groups]) if (reserved.has(item.id)) throw new Error('catalog write shadows bundled id ' + item.id)
    validateToolIndexCombination([...bundled.entries, ...parsed.entries], [...bundled.groups, ...parsed.groups], 'catalog write')
  }

  private snapshotValid(record: CatalogVersionRecord): boolean {
    try {
      const text = readExisting(this.snapshotPath(record.snapshot), this.home)
      return text !== undefined && digest(text) === record.digest
    } catch { return false }
  }

  private writeVersionSnapshot(record: CatalogVersionRecord, text: string): void {
    const absolute = this.snapshotPath(record.snapshot)
    writeCatalogAtomic(absolute, text, this.home, { previous: undefined })
    if (readExisting(absolute, this.home) !== text) throw new Error('the version snapshot could not be verified')
  }

  private removeSnapshot(record: CatalogVersionRecord): void {
    try { fs.rmSync(this.snapshotPath(record.snapshot), { force: true }) } catch { /* best effort */ }
  }

  private trimVersions(entry: CatalogStateEntry): void {
    if (entry.versions.length <= MAX_VERSIONS) return
    const removed = entry.versions.slice(0, entry.versions.length - MAX_VERSIONS)
    entry.versions = entry.versions.slice(-MAX_VERSIONS)
    for (const version of removed) this.removeSnapshot(version)
  }

  /** Commit one validated document if the file is still exactly the base the planner saw. */
  commit(absolute: string, base: string | undefined, next: string, operation: CatalogOperation, _summary?: string, counts?: CatalogCommitCounts): Promise<CatalogCommitResult> {
    return this.enqueue(() => {
      const key = path.resolve(absolute)
      let snapshotRecord: CatalogVersionRecord | undefined
      let committed = false
      try {
        const current = readExisting(key, this.home)
        if (current !== base) return { status: 'stale', message: 'the catalog changed; recompute before writing' }
        this.validated(next)
        const state = this.loadState()
        const entry = this.entry(state, key)
        entry.path = key
        const at = this.now()
        const record: CatalogVersionRecord = {
          id: randomUUID(), at, kind: operation, digest: digest(next), snapshot: path.join(CATALOG_VERSIONS_DIR, randomUUID() + '.json'),
          ...(counts ? { added: counts.added, changed: counts.changed } : {}),
        }
        snapshotRecord = record
        this.writeVersionSnapshot(record, next)
        writeCatalogAtomic(key, next, this.home, { previous: base })
        if (readExisting(key, this.home) !== next) throw new Error('the saved catalog does not match the planned document')
        committed = true
        entry.lastDigest = record.digest
        entry.currentVersionId = record.id
        entry.versions.push(record)
        this.trimVersions(entry)
        this.saveState(state)
        let message: string | undefined
        try { this.emit(catalogEventPath(key)) } catch (error) { message = 'catalog saved but refresh failed: ' + errorText(error) }
        return { status: 'written', version: record, ...(message ? { message } : {}) }
      } catch (error) {
        if (!committed) {
          if (snapshotRecord) this.removeSnapshot(snapshotRecord)
          return { status: 'failed', message: errorText(error) }
        }
        let message = 'catalog saved but maintenance state could not be recorded: ' + errorText(error)
        try { this.emit(catalogEventPath(absolute)) } catch (emitError) { message += '; refresh failed: ' + errorText(emitError) }
        return { status: 'written', message, stateError: errorText(error) }
      }
    })
  }

  /** Restore the catalog to a kept successful version and record the switch. */
  restoreVersion(absolute: string, versionId: string): Promise<CatalogCommitResult> {
    return this.enqueue(() => {
      const key = path.resolve(absolute)
      let committed = false
      try {
        const state = this.loadState()
        const entry = state.catalogs[this.key(absolute)]
        if (!entry) return { status: 'failed', message: 'the version history is unavailable' }
        const version = entry.versions.find(item => item.id === versionId)
        if (!version) return { status: 'failed', message: 'this version is no longer available' }
        if (entry.currentVersionId === versionId) return { status: 'failed', message: 'this version is already current' }
        if (!this.snapshotValid(version)) return { status: 'failed', message: 'the version snapshot is missing or damaged' }
        const current = readExisting(key, this.home)
        if (current === undefined || entry.lastDigest === undefined || digest(current) !== entry.lastDigest) {
          return { status: 'failed', message: 'the catalog changed outside maintenance; restore was not applied' }
        }
        const saved = readExisting(this.snapshotPath(version.snapshot), this.home)
        if (saved === undefined) return { status: 'failed', message: 'the version snapshot is missing or damaged' }
        this.validated(saved)
        writeCatalogAtomic(key, saved, this.home, { previous: current })
        if (readExisting(key, this.home) !== saved) throw new Error('the restored catalog could not be verified')
        committed = true
        const at = this.now()
        const from = entry.currentVersionId
        entry.lastDigest = digest(saved)
        entry.currentVersionId = version.id
        const record: CatalogSwitchRecord = {
          id: randomUUID(), at, ...(from ? { fromVersionId: from } : {}), toVersionId: version.id, toAt: version.at, toKind: version.kind,
        }
        entry.switches.push(record)
        if (entry.switches.length > MAX_SWITCHES) entry.switches = entry.switches.slice(-MAX_SWITCHES)
        this.saveState(state)
        let message: string | undefined
        try { this.emit(catalogEventPath(key)) } catch (error) { message = 'catalog restored but refresh failed: ' + errorText(error) }
        return { status: 'written', ...(message ? { message } : {}) }
      } catch (error) {
        if (!committed) return { status: 'failed', message: errorText(error) }
        let message = 'catalog restored but maintenance state could not be recorded: ' + errorText(error)
        try { this.emit(catalogEventPath(absolute)) } catch (emitError) { message += '; refresh failed: ' + errorText(emitError) }
        return { status: 'written', message, stateError: errorText(error) }
      }
    })
  }

  /** Persist one failure record, deduplicated and capped at five. */
  recordFailure(absolute: string, input: { key: string; reason: string }): Promise<CatalogFailureRecord> {
    return this.enqueue(() => {
      const state = this.loadState()
      const entry = this.entry(state, absolute)
      const existing = entry.failures.find(item => item.key === input.key && item.reason === input.reason)
      if (existing) return existing
      const record: CatalogFailureRecord = { id: randomUUID(), at: this.now(), key: input.key, reason: input.reason }
      entry.failures.push(record)
      if (entry.failures.length > MAX_FAILURES) entry.failures = entry.failures.slice(-MAX_FAILURES)
      this.saveState(state)
      return record
    })
  }

  /** Chronological history plus the maintenance info of the currently active version. */
  historyView(absolute: string): CatalogHistoryView {
    const state = this.loadState()
    const entry = state.catalogs[this.key(absolute)]
    if (!entry) return { records: [] }
    const currentId = entry.currentVersionId
    const versions: CatalogVersionView[] = entry.versions.map(version => ({
      type: 'version', id: version.id, at: version.at, kind: version.kind,
      ...(version.added !== undefined && version.changed !== undefined ? { added: version.added, changed: version.changed } : {}),
      current: version.id === currentId,
      restorable: version.id !== currentId && this.snapshotValid(version),
    }))
    const failures: CatalogHistoryFailureView[] = entry.failures.map(failure => ({ type: 'failure', ...failure }))
    const switches: CatalogSwitchRecordView[] = entry.switches.map(record => ({ type: 'switch', ...record }))
    const records: CatalogRecordView[] = [...versions, ...failures, ...switches].sort((left, right) => right.at - left.at)
    const current = entry.versions.find(version => version.id === currentId)
    const lastSuccess: CatalogLastSuccessView | undefined = current
      ? { at: current.at, kind: current.kind, ...(current.added !== undefined && current.changed !== undefined ? { added: current.added, changed: current.changed } : {}) }
      : undefined
    return { records, ...(lastSuccess ? { lastSuccess } : {}) }
  }

  lastDigest(absolute: string): string | undefined {
    return this.loadState().catalogs[this.key(absolute)]?.lastDigest
  }
}
