// Outbox folder scanner: validates *.json reminder files, dispatches them,
// and moves processed files to sent/ or failed/ with error details.
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import type { DeliveryRecord, ReminderLevel, ReminderPayload } from './protocol'
import { isValidHttpUrl } from './feishu-client'

export const DEFAULT_OUTBOX_DIR = '~/.feishu-notify/outbox'

const VALID_LEVELS: ReadonlySet<string> = new Set<ReminderLevel>(['normal', 'urgent', 'phone'])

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

export function validateReminderPayload(raw: unknown): PayloadValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Reminder JSON must be an object.' }
  }

  const obj = raw as Record<string, unknown>

  if (typeof obj.level !== 'string' || !VALID_LEVELS.has(obj.level)) {
    return {
      ok: false,
      error: `Invalid "level": expected "normal", "urgent", or "phone".`
    }
  }

  if (typeof obj.title !== 'string' || !obj.title.trim()) {
    return { ok: false, error: 'Missing or empty "title" string.' }
  }

  if (typeof obj.body !== 'string') {
    return { ok: false, error: 'Missing "body" string.' }
  }

  let url: string | undefined
  if (obj.url !== undefined && obj.url !== null && obj.url !== '') {
    if (typeof obj.url !== 'string' || !isValidHttpUrl(obj.url.trim())) {
      return { ok: false, error: 'Invalid "url": must be an http:// or https:// URL.' }
    }
    url = obj.url.trim()
  }

  let dedupeKey: string | undefined
  if (obj.dedupeKey !== undefined && obj.dedupeKey !== null && obj.dedupeKey !== '') {
    if (typeof obj.dedupeKey !== 'string' || !obj.dedupeKey.trim()) {
      return { ok: false, error: 'Invalid "dedupeKey": must be a non-empty string.' }
    }
    dedupeKey = obj.dedupeKey.trim()
  }

  let from: string | undefined
  if (obj.from !== undefined && obj.from !== null && obj.from !== '') {
    if (typeof obj.from !== 'string' || !obj.from.trim()) {
      return { ok: false, error: 'Invalid "from": must be a non-empty string.' }
    }
    from = obj.from.trim()
  }

  return {
    ok: true,
    payload: {
      level: obj.level as ReminderLevel,
      title: obj.title.trim(),
      body: obj.body,
      ...(url ? { url } : {}),
      ...(dedupeKey ? { dedupeKey } : {}),
      ...(from ? { from } : {})
    }
  }
}

async function moveFileSafely(srcPath: string, targetDir: string, nowFn: () => number): Promise<string> {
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

  await rename(srcPath, destPath)
  return destPath
}

export interface OutboxScanOptions {
  outboxDir: string
  dispatch: (payload: ReminderPayload, filename: string) => Promise<DeliveryRecord>
  onInvalidFile?: (filename: string, error: string) => Promise<void> | void
  nowFn?: () => number
  log?: (message: string) => void
}

export async function scanOutboxOnce(options: OutboxScanOptions): Promise<{ processed: number }> {
  const dir = expandHomeDir(options.outboxDir)
  const nowFn = options.nowFn ?? Date.now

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
      return { processed: 0 }
    }
    options.log?.(`Outbox scan error (${dir}): ${err instanceof Error ? err.message : String(err)}`)
    return { processed: 0 }
  }

  const sentDir = join(dir, 'sent')
  const failedDir = join(dir, 'failed')
  let processed = 0

  for (const filename of entries) {
    const filePath = join(dir, filename)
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
    } catch (err) {
      const errorMsg = `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`
      const movedPath = await moveFileSafely(filePath, failedDir, nowFn)
      await writeFile(
        `${movedPath}.error.json`,
        JSON.stringify({ file: filename, failedAt: new Date(nowFn()).toISOString(), error: errorMsg }, null, 2),
        'utf8'
      )
      await options.onInvalidFile?.(filename, errorMsg)
      processed++
      continue
    }

    const validation = validateReminderPayload(parsed)
    if (!validation.ok) {
      const movedPath = await moveFileSafely(filePath, failedDir, nowFn)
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
    if (record.status === 'sent' || record.status === 'deduped') {
      await moveFileSafely(filePath, sentDir, nowFn)
    } else {
      const movedPath = await moveFileSafely(filePath, failedDir, nowFn)
      await writeFile(
        `${movedPath}.error.json`,
        JSON.stringify(
          {
            file: filename,
            failedAt: new Date(nowFn()).toISOString(),
            status: record.status,
            ...(record.messageId ? { messageId: record.messageId } : {}),
            error: record.error ?? 'Delivery failed'
          },
          null,
          2
        ),
        'utf8'
      )
    }
    processed++
  }

  return { processed }
}
