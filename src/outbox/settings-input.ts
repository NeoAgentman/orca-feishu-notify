// Validation for the outbox settings editable in the sidebar (outbox folder, fallback scan
// interval, retention days). Shared by the panel (inline errors) and the worker (final check),
// so both reject the same input with the same bilingual message. Ranges match orca-plugin.json.
import type { MessageKey, MessageParams } from '../i18n'

export const SCAN_INTERVAL_RANGE = { min: 2, max: 600 } as const
export const RETENTION_DAYS_RANGE = { min: 0, max: 365 } as const

export type SettingCheck<T> =
  | { ok: true; value: T }
  | { ok: false; key: MessageKey; params?: MessageParams }

/** Accepts a number or numeric text; rejects blanks, fractions and out-of-range values. */
function checkInteger(raw: unknown, range: { min: number; max: number }): SettingCheck<number> {
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { ok: false, key: 'settings.err.empty' }
  if (!/^-?\d+$/.test(text)) {
    return { ok: false, key: 'settings.err.notInteger', params: { min: range.min, max: range.max } }
  }
  const value = Number(text)
  if (value < range.min || value > range.max) {
    return { ok: false, key: 'settings.err.range', params: { min: range.min, max: range.max } }
  }
  return { ok: true, value }
}

export function checkScanInterval(raw: unknown): SettingCheck<number> {
  return checkInteger(raw, SCAN_INTERVAL_RANGE)
}

export function checkRetentionDays(raw: unknown): SettingCheck<number> {
  return checkInteger(raw, RETENTION_DAYS_RANGE)
}

export function checkOutboxDir(raw: unknown): SettingCheck<string> {
  const dir = typeof raw === 'string' ? raw.trim() : ''
  if (!dir) return { ok: false, key: 'worker.outboxRequired' }
  if (dir.length > 1024) return { ok: false, key: 'settings.err.tooLong' }
  return { ok: true, value: dir }
}

export type OutboxField = 'outboxDir' | 'scanIntervalSeconds' | 'retentionDays'
export const OUTBOX_FIELDS: readonly OutboxField[] = ['outboxDir', 'scanIntervalSeconds', 'retentionDays']

/** One editable field in the sidebar: what the person typed, and whether it differs from saved. */
export interface DraftField {
  text: string
  dirty: boolean
}
export type OutboxDraft = Record<OutboxField, DraftField>

export function emptyOutboxDraft(): OutboxDraft {
  return {
    outboxDir: { text: '', dirty: false },
    scanIntervalSeconds: { text: '', dirty: false },
    retentionDays: { text: '', dirty: false }
  }
}

/**
 * Brings the sidebar draft up to date with the worker's snapshot (which follows the Orca
 * Settings page). Fields the person is editing keep their text; the rest show the saved value.
 */
export function syncOutboxDraft(
  draft: OutboxDraft,
  saved: { outboxDir: string; scanIntervalSeconds: number; retentionDays: number }
): OutboxDraft {
  const next = { ...draft }
  for (const field of OUTBOX_FIELDS) {
    const savedText = String(saved[field])
    if (!draft[field].dirty) {
      next[field] = { text: savedText, dirty: false }
    } else if (draft[field].text.trim() === savedText) {
      next[field] = { text: savedText, dirty: false }
    }
  }
  return next
}
