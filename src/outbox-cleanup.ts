// Deletes old archived reminder files from the outbox's sent/ and failed/ folders.
// Never touches the top level of the outbox, where unsent reminders live.
import { readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { expandHomeDir } from './outbox'

export const DEFAULT_RETENTION_DAYS = 30
export const MAX_RETENTION_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000
const ERROR_SIDECAR_SUFFIX = '.error.json'

export interface OutboxCleanupOptions {
  outboxDir: string
  /** Files older than this many days are deleted; 0 (or less) disables cleanup. */
  retentionDays: number
  nowFn?: () => number
  log?: (message: string) => void
}

/** Normalizes a retention setting: 0 disables, otherwise clamped to 1–365 whole days. */
export function normalizeRetentionDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_RETENTION_DAYS
  if (value <= 0) return 0
  return Math.min(MAX_RETENTION_DAYS, Math.max(1, Math.floor(value)))
}

async function cleanupFolder(
  dir: string,
  cutoff: number,
  pairSidecars: boolean,
  log?: (message: string) => void
): Promise<number> {
  let names: string[]
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    names = entries.filter((e) => e.isFile()).map((e) => e.name)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      log?.(`[cleanup] Cannot read ${dir}: ${err instanceof Error ? err.message : String(err)}`)
    }
    return 0
  }

  const present = new Set(names)
  const toDelete = new Set<string>()
  for (const name of names) {
    try {
      const st = await stat(join(dir, name))
      if (st.mtimeMs >= cutoff) continue
    } catch {
      continue
    }
    toDelete.add(name)
    // A failed reminder's error sidecar goes with it, whatever its own age.
    if (pairSidecars && !name.endsWith(ERROR_SIDECAR_SUFFIX)) {
      const sidecar = `${name}${ERROR_SIDECAR_SUFFIX}`
      if (present.has(sidecar)) toDelete.add(sidecar)
    }
  }

  let deleted = 0
  for (const name of toDelete) {
    try {
      await unlink(join(dir, name))
      deleted++
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        log?.(`[cleanup] Cannot delete ${name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  return deleted
}

export async function cleanupOutboxArchives(options: OutboxCleanupOptions): Promise<{ deleted: number }> {
  const retentionDays = normalizeRetentionDays(options.retentionDays)
  if (retentionDays === 0) return { deleted: 0 }
  const root = expandHomeDir(options.outboxDir)
  const cutoff = (options.nowFn ?? Date.now)() - retentionDays * DAY_MS
  const sent = await cleanupFolder(join(root, 'sent'), cutoff, false, options.log)
  const failed = await cleanupFolder(join(root, 'failed'), cutoff, true, options.log)
  const deleted = sent + failed
  if (deleted > 0) {
    options.log?.(`[cleanup] Deleted ${deleted} archived outbox file(s) older than ${retentionDays} day(s)`)
  }
  return { deleted }
}
