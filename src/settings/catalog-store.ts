/** Serialized catalog writer: version snapshots, timestamped backups and stale-base checks. */
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { catalogEventPath, DEFAULT_CATALOG_LIMITS, type CatalogLimits, loadToolIndex, parseCatalog, validateToolIndexCombination } from '../ptc/tool-index.js'
import { readExisting, writeCatalogAtomic } from './wizard-file.js'
import { CATALOG_VERSIONS_DIR } from './catalog-policy.js'
import type { CatalogOperation } from './catalog-plan.js'

export interface CatalogVersionRecord {
  id: string
  at: number
  kind: 'rebuild' | 'extend' | 'refresh'
  added?: number
  changed?: number
  digest: string
  snapshot: string
}
export interface CatalogBackupNotice {
  id: string
  at: number
  kind: 'rebuild'
  summary: string
  digest: string
  manualEdits: boolean
  backup?: string
}
export interface CatalogCommitCounts { added: number; changed: number }
export interface CatalogCommitResult { status: 'written' | 'stale' | 'failed'; message?: string; version?: CatalogVersionRecord; backup?: string; stateError?: string }
interface CatalogStateEntry {
  path?: string
  lastDigest?: string
  currentVersionId?: string
  versions: CatalogVersionRecord[]
  notices: CatalogBackupNotice[]
}
interface CatalogState { version: 2; catalogs: Record<string, CatalogStateEntry> }

const STATE = path.join('dsh-ops', 'catalog-state.json')
const MAX_VERSIONS = 5
const MAX_NOTICES = 5
const BACKUP_TTL_MS = 14 * 24 * 60 * 60 * 1000
const digest = (text: string): string => createHash('sha256').update(text).digest('hex')
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const isKind = (value: unknown): value is 'rebuild' | 'extend' | 'refresh' => value === 'rebuild' || value === 'extend' || value === 'refresh'
const optionalNumber = (value: unknown): boolean => value === undefined || typeof value === 'number'
const snapshotPrefix = CATALOG_VERSIONS_DIR.replace(/\\/gu, '/') + '/'
const snapshotSafe = (snapshot: string): boolean => {
  const normalized = snapshot.replace(/\\/gu, '/')
  if (!normalized.startsWith(snapshotPrefix)) return false
  const name = normalized.slice(snapshotPrefix.length)
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.json$/u.test(name)
}
const isVersion = (value: unknown): value is CatalogVersionRecord => isRecord(value)
  && typeof value.id === 'string' && typeof value.at === 'number' && isKind(value.kind)
  && typeof value.digest === 'string' && typeof value.snapshot === 'string' && snapshotSafe(value.snapshot)
  && optionalNumber(value.added) && optionalNumber(value.changed)
const isNotice = (value: unknown): value is CatalogBackupNotice => isRecord(value)
  && typeof value.id === 'string' && typeof value.at === 'number' && value.kind === 'rebuild'
  && typeof value.summary === 'string' && typeof value.digest === 'string' && typeof value.manualEdits === 'boolean'
  && (value.backup === undefined || typeof value.backup === 'string')
const backupStamp = (at: number): string => new Date(at).toISOString().replace(/[-:.]/gu, '')

/** One store per process owns all writes; every mutation is enqueued and compares its base first. */
export class CatalogStore {
  private readonly home: string
  private readonly emit: ((absolute: string) => void) | undefined
  private readonly now: () => number
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: { home: string; emit?: (absolute: string) => void; now?: () => number }) {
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
          notices: Array.isArray(raw.notices) ? raw.notices.filter(isNotice) : [],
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
    return state.catalogs[key] ?? (state.catalogs[key] = { versions: [], notices: [] })
  }

  private validated(next: string, limits: CatalogLimits): void {
    const parsed = parseCatalog(JSON.parse(next), 'catalog write', 'user', limits)
    const bundled = loadToolIndex()
    const reserved = new Set([...bundled.entries.map(entry => entry.id), ...bundled.groups.map(group => group.id)])
    for (const item of [...parsed.entries, ...parsed.groups]) if (reserved.has(item.id)) throw new Error('catalog write shadows bundled id ' + item.id)
    validateToolIndexCombination([...bundled.entries, ...parsed.entries], [...bundled.groups, ...parsed.groups], 'catalog write')
  }

  private writeVersionSnapshot(record: CatalogVersionRecord, text: string, limits: CatalogLimits): void {
    const absolute = this.snapshotPath(record.snapshot)
    writeCatalogAtomic(absolute, text, this.home, { previous: undefined }, limits)
    if (readExisting(absolute, this.home, limits) !== text) throw new Error('the version snapshot could not be verified')
  }

  private removeSnapshot(record: CatalogVersionRecord): void {
    if (!snapshotSafe(record.snapshot)) return
    try {
      const root = path.join(fs.realpathSync.native(this.home), CATALOG_VERSIONS_DIR)
      const absolute = this.snapshotPath(record.snapshot)
      if (path.relative(root, fs.realpathSync.native(path.dirname(absolute))) !== '') return
      if (fs.lstatSync(absolute).isFile()) fs.rmSync(absolute, { force: true })
    } catch { /* best effort */ }
  }

  private backupFileName(key: string, at: number): string {
    return key + '.bak-' + backupStamp(at) + '-' + randomUUID().slice(0, 8)
  }

  private backupPath(key: string, backup: string | undefined): string | undefined {
    if (backup === undefined || path.isAbsolute(backup) || /^[A-Za-z]:/u.test(backup)) return undefined
    const root = path.resolve(this.home)
    const absolute = path.resolve(root, backup)
    if (absolute !== root && !absolute.startsWith(root + path.sep)) return undefined
    const prefix = path.resolve(key) + '.bak-'
    const candidate = process.platform === 'win32' ? absolute.toLowerCase() : absolute
    const expected = process.platform === 'win32' ? prefix.toLowerCase() : prefix
    if (!candidate.startsWith(expected) || !/^\d{8}T\d{9}Z-[0-9a-f]{8}$/u.test(absolute.slice(prefix.length))) return undefined
    return absolute
  }

  private removeBackup(key: string, backup: string | undefined): void {
    const absolute = this.backupPath(key, backup)
    if (absolute === undefined) return
    try {
      const parent = path.join(fs.realpathSync.native(this.home), path.relative(this.home, path.dirname(absolute)))
      if (path.relative(parent, fs.realpathSync.native(path.dirname(absolute))) !== '') return
      if (fs.lstatSync(absolute).isFile()) fs.rmSync(absolute, { force: true })
    } catch { /* best effort */ }
  }

  private trimNotices(entry: CatalogStateEntry, key: string, at: number): void {
    const kept: CatalogBackupNotice[] = []
    for (const notice of entry.notices) {
      if (at - notice.at > BACKUP_TTL_MS) this.removeBackup(key, notice.backup)
      else kept.push(notice)
    }
    while (kept.length > MAX_NOTICES) this.removeBackup(key, kept.shift()!.backup)
    entry.notices = kept
  }

  private trimVersions(entry: CatalogStateEntry): void {
    if (entry.versions.length <= MAX_VERSIONS) return
    const removed = entry.versions.slice(0, entry.versions.length - MAX_VERSIONS)
    entry.versions = entry.versions.slice(-MAX_VERSIONS)
    for (const version of removed) this.removeSnapshot(version)
  }

  /** Commit one validated document if the file is still exactly the base the planner saw. */
  commit(absolute: string, base: string | undefined, next: string, operation: CatalogOperation, summary?: string, counts?: CatalogCommitCounts, limits: CatalogLimits = DEFAULT_CATALOG_LIMITS): Promise<CatalogCommitResult> {
    return this.enqueue(() => {
      const key = path.resolve(absolute)
      let snapshotRecord: CatalogVersionRecord | undefined
      let backupAbsolute: string | undefined
      let backupRelative: string | undefined
      let notice: CatalogBackupNotice | undefined
      let committed = false
      try {
        const current = readExisting(key, this.home, limits)
        if (current !== base) return { status: 'stale', message: 'the catalog changed; recompute before writing' }
        this.validated(next, limits)
        const state = this.loadState()
        const entry = this.entry(state, key)
        entry.path = key
        const at = this.now()
        const record: CatalogVersionRecord = {
          id: randomUUID(), at, kind: operation, digest: digest(next), snapshot: path.join(CATALOG_VERSIONS_DIR, randomUUID() + '.json'),
          ...(counts ? { added: counts.added, changed: counts.changed } : {}),
        }
        if (operation === 'rebuild') {
          const manualEdits = current !== undefined && (entry.lastDigest === undefined || entry.lastDigest !== digest(current))
          if (current !== undefined) {
            backupAbsolute = this.backupFileName(key, at)
            backupRelative = path.relative(this.home, backupAbsolute)
            writeCatalogAtomic(backupAbsolute, current, this.home, { previous: undefined }, limits)
            if (readExisting(backupAbsolute, this.home, limits) !== current) throw new Error('the rebuild backup could not be verified')
          }
          notice = {
            id: randomUUID(), at, kind: 'rebuild', summary: summary ?? 'rebuilt catalog', digest: record.digest, manualEdits,
            ...(backupRelative !== undefined ? { backup: backupRelative } : {}),
          }
        }
        snapshotRecord = record
        this.writeVersionSnapshot(record, next, limits)
        writeCatalogAtomic(key, next, this.home, { previous: base }, limits)
        if (readExisting(key, this.home, limits) !== next) throw new Error('the saved catalog does not match the planned document')
        committed = true
        entry.lastDigest = record.digest
        entry.currentVersionId = record.id
        entry.versions.push(record)
        this.trimVersions(entry)
        if (notice !== undefined) {
          entry.notices.push(notice)
          this.trimNotices(entry, key, at)
        }
        this.saveState(state)
        let message: string | undefined
        try { this.emit?.(catalogEventPath(key)) } catch (error) { message = 'catalog saved but refresh failed: ' + errorText(error) }
        return { status: 'written', version: record, ...(backupRelative !== undefined ? { backup: backupRelative } : {}), ...(message ? { message } : {}) }
      } catch (error) {
        if (!committed) {
          if (snapshotRecord) this.removeSnapshot(snapshotRecord)
          if (backupAbsolute !== undefined) {
            try { if (readExisting(key, this.home, limits) === base) fs.rmSync(backupAbsolute, { force: true }) } catch { /* keep a backup whose target may have been replaced */ }
          }
          return { status: 'failed', message: errorText(error) }
        }
        let message = 'catalog saved but maintenance state could not be recorded: ' + errorText(error)
        try { this.emit?.(catalogEventPath(absolute)) } catch (emitError) { message += '; refresh failed: ' + errorText(emitError) }
        return { status: 'written', message, ...(backupRelative !== undefined ? { backup: backupRelative } : {}), stateError: errorText(error) }
      }
    })
  }
}
