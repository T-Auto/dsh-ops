/**
 * Aggregate local DSH session tool-call usage for the catalog builder.
 *
 * Only event type, tool name and event time are read from local session logs under
 * `<home>/sessions`. No message body, arguments, results or conversation content
 * leave this module. The catalog layout stage receives aggregated counts only.
 *
 * Defaults are bounded: last 30 days, at most 300 files, at most 16 MiB compressed
 * and 64 MiB decompressed per file, and at most 384 MiB compressed / 1280 MiB
 * decompressed in total.
 *
 * @module dsh-ops/settings/session-usage
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { dshHome } from '../paths.js'
import { isHostToolName } from '../ptc/tool-index.js'

export interface SessionUsageRow { name: string; calls: number; sessions: number; lastUsedAt: string }
export type UsageTruncation = null | 'files' | 'totalCompressedBytes' | 'totalDecompressedBytes'
export interface SessionUsage {
  tools: SessionUsageRow[]
  filesScanned: number
  filesSkipped: number
  /** Compatibility alias for filesSkipped. */
  skippedFiles: number
  filesTruncated: number
  truncatedBy: UsageTruncation
  window: { days: number; from: string; to: string }
}
export interface SessionUsageLimits {
  days?: number
  maxFiles?: number
  maxFileCompressedBytes?: number
  maxFileDecompressedBytes?: number
  maxTotalCompressedBytes?: number
  maxTotalDecompressedBytes?: number
  /** Legacy aliases kept for callers/tests written against the earlier collector. */
  maxFileBytes?: number
  maxDecompressedBytes?: number
  maxTotalBytes?: number
  maxTotalInputBytes?: number
  now?: number
}
export interface CatalogUsageInput {
  schema: 'ops-catalog-usage-input/1'
  generatedAt: string
  window: { days: number; from: string; to: string }
  coverage: {
    catalogTargets: number
    filesScanned: number
    filesSkipped: number
    filesTruncated: number
    truncatedBy: UsageTruncation
    targetsWithUsage: number
  }
  usage: { target: string; calls: number; sessions: number; lastUsedAt: string }[]
}

const MB = 1024 * 1024
const DEFAULTS = {
  days: 30,
  maxFiles: 300,
  maxFileCompressedBytes: 16 * MB,
  maxFileDecompressedBytes: 64 * MB,
  maxTotalCompressedBytes: 384 * MB,
  maxTotalDecompressedBytes: 1280 * MB,
}
const SESSION_FILE = /\.jsonl(?:\.(?:zstd|zst|gz))?$/iu

interface LogFile { path: string; size: number; modified: number; session: string }

function logFiles(root: string, cutoff: number, maxFileCompressedBytes: number): { files: LogFile[]; skipped: number } {
  const found: LogFile[] = []
  let skipped = 0
  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(file, depth + 1); continue }
      if (!entry.isFile() || !SESSION_FILE.test(entry.name)) continue
      try {
        const stat = fs.statSync(file)
        if (stat.mtimeMs < cutoff) continue
        if (stat.size > maxFileCompressedBytes) { skipped++; continue }
        found.push({ path: file, size: stat.size, modified: stat.mtimeMs, session: path.dirname(file) })
      } catch { skipped++ }
    }
  }
  walk(root, 0)
  found.sort((left, right) => right.modified - left.modified || left.path.localeCompare(right.path))
  return { files: found, skipped }
}

type Decoded = { ok: true; text: string; bytes: number } | { ok: false }

function decode(file: string, maxOutputLength: number): Decoded {
  try {
    const bytes = fs.readFileSync(file)
    let output: Buffer
    if (/\.(?:zstd|zst)$/iu.test(file)) output = zlib.zstdDecompressSync(bytes, { maxOutputLength })
    else if (/\.gz$/iu.test(file)) output = zlib.gunzipSync(bytes, { maxOutputLength })
    else {
      if (bytes.length > maxOutputLength) return { ok: false }
      output = bytes
    }
    if (output.length > maxOutputLength) return { ok: false }
    return { ok: true, text: output.toString('utf8'), bytes: output.length }
  } catch { return { ok: false } }
}

/**
 * Scan local session logs under the DSH home and return aggregated host-tool
 * usage. Corrupt, unreadable, oversized or over-budget files are skipped or stop
 * the scan and are counted, never thrown. Missing session roots yield an empty summary.
 */
export function collectSessionUsage(home: string = dshHome(), limits: SessionUsageLimits = {}): SessionUsage {
  const now = limits.now ?? Date.now()
  const days = limits.days ?? DEFAULTS.days
  const maxFiles = limits.maxFiles ?? DEFAULTS.maxFiles
  const maxFileCompressedBytes = limits.maxFileCompressedBytes ?? limits.maxFileBytes ?? DEFAULTS.maxFileCompressedBytes
  const maxFileDecompressedBytes = limits.maxFileDecompressedBytes ?? limits.maxDecompressedBytes ?? DEFAULTS.maxFileDecompressedBytes
  const maxTotalCompressedBytes = limits.maxTotalCompressedBytes ?? limits.maxTotalInputBytes ?? DEFAULTS.maxTotalCompressedBytes
  const maxTotalDecompressedBytes = limits.maxTotalDecompressedBytes ?? limits.maxTotalBytes ?? DEFAULTS.maxTotalDecompressedBytes
  const cutoff = now - days * 86400000
  const collected = logFiles(path.join(home, 'sessions'), cutoff, maxFileCompressedBytes)
  let filesSkipped = collected.skipped
  let filesScanned = 0
  let filesTruncated = 0
  let truncatedBy: UsageTruncation = null
  let totalCompressed = 0
  let totalDecompressed = 0
  const totals = new Map<string, number>()
  const presence = new Map<string, Set<string>>()
  const latest = new Map<string, number>()
  for (let index = 0; index < collected.files.length; index++) {
    const entry = collected.files[index]!
    if (filesScanned >= maxFiles) { filesTruncated = collected.files.length - index; truncatedBy = 'files'; break }
    if (totalCompressed + entry.size > maxTotalCompressedBytes) { filesTruncated = collected.files.length - index; truncatedBy = 'totalCompressedBytes'; break }
    const decoded = decode(entry.path, maxFileDecompressedBytes)
    if (!decoded.ok) { filesSkipped++; continue }
    if (totalDecompressed + decoded.bytes > maxTotalDecompressedBytes) { filesTruncated = collected.files.length - index; truncatedBy = 'totalDecompressedBytes'; break }
    filesScanned++
    totalCompressed += entry.size
    totalDecompressed += decoded.bytes
    const seen = new Set<string>()
    for (const line of decoded.text.split('\n')) {
      if (!line) continue
      let event: { type?: unknown; time?: unknown; data?: { name?: unknown } }
      try { event = JSON.parse(line) } catch { continue }
      let name: unknown
      if (event.type === 'tool/ptc-dispatch-start') name = event.data?.name
      else if (event.type === 'tool/call') {
        name = event.data?.name
        if (name === 'run_code') continue
      } else continue
      if (typeof name !== 'string' || !isHostToolName(name)) continue
      totals.set(name, (totals.get(name) ?? 0) + 1)
      seen.add(name)
      if (typeof event.time === 'number') {
        const prior = latest.get(name)
        if (prior === undefined || event.time > prior) latest.set(name, event.time)
      }
    }
    for (const name of seen) {
      let sessions = presence.get(name)
      if (sessions === undefined) { sessions = new Set<string>(); presence.set(name, sessions) }
      sessions.add(entry.session)
    }
  }
  const tools = [...totals.entries()].map(([name, calls]) => ({
    name, calls, sessions: presence.get(name)?.size ?? 0,
    lastUsedAt: new Date(latest.get(name) ?? now).toISOString(),
  })).sort((left, right) => right.calls - left.calls || left.name.localeCompare(right.name))
  return {
    tools, filesScanned, filesSkipped, skippedFiles: filesSkipped, filesTruncated, truncatedBy,
    window: { days, from: new Date(cutoff).toISOString(), to: new Date(now).toISOString() },
  }
}

/** Build the LLM-facing usage document: only catalog targets that were observed. */
export function buildUsageInput(usage: SessionUsage, targets: readonly string[], generatedAt: number = Date.now()): CatalogUsageInput {
  const targetSet = new Set(targets)
  const rows = usage.tools.filter(row => targetSet.has(row.name))
  return {
    schema: 'ops-catalog-usage-input/1',
    generatedAt: new Date(generatedAt).toISOString(),
    window: usage.window,
    coverage: {
      catalogTargets: targetSet.size,
      filesScanned: usage.filesScanned,
      filesSkipped: usage.filesSkipped,
      filesTruncated: usage.filesTruncated,
      truncatedBy: usage.truncatedBy,
      targetsWithUsage: rows.length,
    },
    usage: rows.map(row => ({ target: row.name, calls: row.calls, sessions: row.sessions, lastUsedAt: row.lastUsedAt })),
  }
}

/** Render only the offered tools' aggregated counts for the legacy indexed extend prompt. */
export function usageMessage(usage: SessionUsage | undefined, offered: readonly string[]): string[] {
  if (!usage || usage.filesScanned === 0) {
    return ['Local session usage: unavailable (no readable local session logs); classify from the tool list and descriptions only.']
  }
  const offeredSet = new Set(offered)
  const rows = usage.tools.filter(row => offeredSet.has(row.name)).slice(0, 64)
  if (rows.length === 0) {
    return ['Local session usage: no recorded calls for these tools; classify from the tool list and descriptions only.']
  }
  return ['Local session tool-call counts aggregated from local session logs (counts only, no conversation content):',
    ...rows.map(row => '- ' + row.name + ': ' + row.calls + ' calls in ' + row.sessions + ' sessions'),
    'Treat these counts as guidance for common vs long-tail tools, not as the only signal.']
}
