// Outbox folder scanner: validates *.json reminder files, dispatches them,
// and moves processed files to sent/ or failed/ with error details.
import { mkdir, readdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import type { DeliveryRecord, ReminderCategory, ReminderFormat, ReminderLevel, ReminderPayload } from '../shared/protocol'
import { isValidHttpUrl } from '../feishu/client'
import { defaultTranslate, type Translate } from '../i18n'

export const DEFAULT_OUTBOX_DIR = '~/.feishu-notify/outbox'

const VALID_LEVELS: ReadonlySet<string> = new Set<ReminderLevel>(['normal', 'urgent', 'phone'])
const VALID_FORMATS: ReadonlySet<string> = new Set<ReminderFormat>(['card', 'post'])
const VALID_CATEGORIES: ReadonlySet<string> = new Set<ReminderCategory>(['fault', 'notice', 'general'])

export function expandHomeDir(inputPath: string): string {
  const trimmed = inputPath.trim()
  if (!trimmed) return expandHomeDir(DEFAULT_OUTBOX_DIR)
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

export type PayloadValidationResult =
  | { ok: true; payload: ReminderPayload }
  | { ok: false; error: string }

export function validateReminderPayload(
  raw: unknown,
  t: Translate = defaultTranslate,
  options: { strictCategory?: boolean } = {}
): PayloadValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: t('outbox.notObject') }
  }

  const obj = raw as Record<string, unknown>

  if (typeof obj.level !== 'string' || !VALID_LEVELS.has(obj.level)) {
    return { ok: false, error: t('outbox.badLevel') }
  }

  if (typeof obj.title !== 'string' || !obj.title.trim()) {
    return { ok: false, error: t('outbox.badTitle') }
  }

  if (typeof obj.body !== 'string') {
    return { ok: false, error: t('outbox.badBody') }
  }

  let url: string | undefined
  if (obj.url !== undefined && obj.url !== null && obj.url !== '') {
    if (typeof obj.url !== 'string' || !isValidHttpUrl(obj.url.trim())) {
      return { ok: false, error: t('outbox.badUrl') }
    }
    url = obj.url.trim()
  }

  let dedupeKey: string | undefined
  if (obj.dedupeKey !== undefined && obj.dedupeKey !== null && obj.dedupeKey !== '') {
    if (typeof obj.dedupeKey !== 'string' || !obj.dedupeKey.trim()) {
      return { ok: false, error: t('outbox.badDedupeKey') }
    }
    dedupeKey = obj.dedupeKey.trim()
  }

  let from: string | undefined
  if (obj.from !== undefined && obj.from !== null && obj.from !== '') {
    if (typeof obj.from !== 'string' || !obj.from.trim()) {
      return { ok: false, error: t('outbox.badFrom') }
    }
    from = obj.from.trim()
  }

  let to: string | undefined
  if (obj.to !== undefined && obj.to !== null && obj.to !== '') {
    if (typeof obj.to !== 'string') {
      return { ok: false, error: t('outbox.badTo') }
    }
    // Unknown or malformed names are not rejected: the reminder falls back to the direct chat.
    // Capped so a mistaken long value is not copied into logs, records and the card note.
    to = obj.to.trim().toLowerCase().slice(0, 64) || undefined
  }

  let format: ReminderFormat | undefined
  if (obj.format !== undefined && obj.format !== null && obj.format !== '') {
    if (typeof obj.format !== 'string' || !VALID_FORMATS.has(obj.format)) {
      return { ok: false, error: t('outbox.badFormat') }
    }
    format = obj.format as ReminderFormat
  }

  let category: ReminderCategory | undefined
  if (obj.category !== undefined && obj.category !== null && obj.category !== '') {
    if (typeof obj.category !== 'string' || !VALID_CATEGORIES.has(obj.category)) {
      if (options.strictCategory) {
        return { ok: false, error: t('outbox.badCategory') }
      }
    } else {
      category = obj.category as ReminderCategory
    }
  }

  return {
    ok: true,
    payload: {
      level: obj.level as ReminderLevel,
      title: obj.title.trim(),
      body: obj.body,
      ...(url ? { url } : {}),
      ...(dedupeKey ? { dedupeKey } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(format === 'post' ? { format } : {}),
      ...(category ? { category } : {})
    }
  }
}

export type RenameFn = (from: string, to: string) => Promise<void>

// Windows can briefly refuse a rename while another process (writer, antivirus, indexer)
// still has the file open. These errors are worth a short retry.
const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_RETRY_DELAYS_MS = [50, 100, 200, 400, 800]

export async function renameWithRetry(
  from: string,
  to: string,
  renameFn: RenameFn = rename,
  delaysMs: readonly number[] = RENAME_RETRY_DELAYS_MS
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await renameFn(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? ''
      if (!TRANSIENT_RENAME_CODES.has(code) || attempt >= delaysMs.length) throw err
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]))
    }
  }
}

async function moveFileSafely(
  srcPath: string,
  targetDir: string,
  nowFn: () => number,
  renameFn?: RenameFn
): Promise<string> {
  await mkdir(targetDir, { recursive: true })
  const originalName = basename(srcPath)
  let destPath = join(targetDir, originalName)

  try {
    await stat(destPath)
    // Collision: append timestamp before extension
    const ext = extname(originalName)
    const stem = originalName.slice(0, originalName.length - ext.length)
    destPath = join(targetDir, `${stem}-${nowFn()}${ext}`)
  } catch {
    // Does not exist; safe to use original name
  }

  await renameWithRetry(srcPath, destPath, renameFn)
  // Stamp the archive time so retention cleanup counts from when the file was processed.
  try {
    const t = new Date()
    await utimes(destPath, t, t)
  } catch {
    // Best effort only
  }
  return destPath
}

export interface OutboxScanOptions {
  outboxDir: string
  dispatch: (payload: ReminderPayload, filename: string) => Promise<DeliveryRecord | null>
  onInvalidFile?: (filename: string, error: string) => Promise<void> | void
  nowFn?: () => number
  log?: (message: string) => void
  /**
   * How long (ms) a file that fails JSON parsing is retried before being moved to failed/.
   * A writer may still be filling the file when a watch event fires, so a parse failure is
   * not final until the file has stayed malformed for this long. Defaults to 0 (fail at once).
   */
  parseGraceMs?: number
  /** First time (ms) each still-malformed file was seen; kept by the caller across scans. */
  pendingParse?: Map<string, number>
  /**
   * Files already dispatched whose move out of the outbox failed (for example a Windows file
   * lock). Kept by the caller so a later scan only retries the move and never re-sends.
   */
  dispatched?: Map<string, 'sent' | 'failed'>
  /** Translator for error messages; defaults to English. */
  translate?: Translate
  /** Test hook for the rename used to archive files. */
  renameFn?: RenameFn
  /**
   * Checked before each new file is sent. Once it returns true the scan stops and leaves the
   * remaining files for the next scan, so a worker that is shutting down finishes (and archives)
   * the file it is sending but starts no new one.
   */
  shouldStop?: () => boolean
  /** When true, unknown/invalid `category` values fail validation; false ignores them (legacy). */
  strictCategory?: boolean
}

export interface OutboxScanResult {
  processed: number
  /**
   * Files left in place to retry soon: not parseable yet (still within the grace period), or
   * delivered but not yet archived.
   */
  pending: number
}

export async function scanOutboxOnce(options: OutboxScanOptions): Promise<OutboxScanResult> {
  const dir = expandHomeDir(options.outboxDir)
  const nowFn = options.nowFn ?? Date.now
  const t = options.translate ?? defaultTranslate

  let entries: string[]
  try {
    const dirEntries = await readdir(dir, { withFileTypes: true })
    entries = dirEntries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort()
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return { processed: 0, pending: 0 }
    }
    options.log?.(`Outbox scan error (${dir}): ${err instanceof Error ? err.message : String(err)}`)
    return { processed: 0, pending: 0 }
  }

  const sentDir = join(dir, 'sent')
  const failedDir = join(dir, 'failed')
  const parseGraceMs = Math.max(0, options.parseGraceMs ?? 0)
  const pendingParse = options.pendingParse ?? new Map<string, number>()
  // Forget files that are no longer in the outbox (sent, removed, or renamed by someone else).
  const present = new Set(entries)
  const dispatched = options.dispatched ?? new Map<string, 'sent' | 'failed'>()
  for (const name of [...pendingParse.keys()]) {
    if (!present.has(name)) pendingParse.delete(name)
  }
  for (const name of [...dispatched.keys()]) {
    if (!present.has(name)) dispatched.delete(name)
  }
  let processed = 0
  let pending = 0

  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

  for (const filename of entries) {
    const filePath = join(dir, filename)
    const earlier = dispatched.get(filename)
    if (earlier) {
      // Already delivered (or attempted) on a previous scan; only finish archiving it.
      try {
        await moveFileSafely(filePath, earlier === 'sent' ? sentDir : failedDir, nowFn, options.renameFn)
        dispatched.delete(filename)
        processed++
      } catch (err) {
        options.log?.(`Still cannot archive outbox file ${filename}: ${errorText(err)}`)
        pending++
      }
      continue
    }
    if (options.shouldStop?.()) break
    let rawText: string
    try {
      rawText = await readFile(filePath, 'utf8')
    } catch (err) {
      // File may have been moved or removed concurrently
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue
      options.log?.(`Failed to read outbox file ${filename}: ${err instanceof Error ? err.message : String(err)}`)
      continue
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
      pendingParse.delete(filename)
    } catch (err) {
      if (parseGraceMs > 0) {
        const now = nowFn()
        const firstSeen = pendingParse.get(filename)
        if (firstSeen === undefined) pendingParse.set(filename, now)
        if (firstSeen === undefined || now - firstSeen < parseGraceMs) {
          // Possibly still being written; retry on a later scan.
          pending++
          continue
        }
      }
      pendingParse.delete(filename)
      const errorMsg = t('outbox.malformed', { error: err instanceof Error ? err.message : String(err) })
      const movedPath = await moveFileSafely(filePath, failedDir, nowFn, options.renameFn)
      await writeFile(
        `${movedPath}.error.json`,
        JSON.stringify({ file: filename, failedAt: new Date(nowFn()).toISOString(), error: errorMsg }, null, 2),
        'utf8'
      )
      await options.onInvalidFile?.(filename, errorMsg)
      processed++
      continue
    }

    const validation = validateReminderPayload(parsed, t, { strictCategory: options.strictCategory })
    if (!validation.ok) {
      const movedPath = await moveFileSafely(filePath, failedDir, nowFn, options.renameFn)
      await writeFile(
        `${movedPath}.error.json`,
        JSON.stringify(
          { file: filename, failedAt: new Date(nowFn()).toISOString(), error: validation.error },
          null,
          2
        ),
        'utf8'
      )
      await options.onInvalidFile?.(filename, validation.error)
      processed++
      continue
    }

    const record = await options.dispatch(validation.payload, filename)
    if (record === null) {
      // Target stopped or changed before dispatch; leave this file and the rest untouched.
      break
    }
    const delivered = record.status === 'sent' || record.status === 'deduped'
    dispatched.set(filename, delivered ? 'sent' : 'failed')
    let movedPath: string
    try {
      movedPath = await moveFileSafely(filePath, delivered ? sentDir : failedDir, nowFn, options.renameFn)
      dispatched.delete(filename)
    } catch (err) {
      options.log?.(
        `Cannot archive outbox file ${filename} after delivery; will retry the move without re-sending: ${errorText(err)}`
      )
      processed++
      pending++
      continue
    }
    if (!delivered) {
      await writeFile(
        `${movedPath}.error.json`,
        JSON.stringify(
          {
            file: filename,
            failedAt: new Date(nowFn()).toISOString(),
            status: record.status,
            ...(record.messageId ? { messageId: record.messageId } : {}),
            error: record.error ?? t('outbox.deliveryFailed')
          },
          null,
          2
        ),
        'utf8'
      )
    }
    processed++
  }

  return { processed, pending }
}
