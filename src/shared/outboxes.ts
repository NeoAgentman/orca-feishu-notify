// Per-sender outbox configuration and permission policy helpers.
// The worker identifies the sender by which outbox folder a reminder file came from (never by
// the `from` field in the JSON). Pure helpers shared by the worker, panel and tests.
import type { DmMode, OutboxConfig, ReminderCategory, ReminderLevel, ReminderPayload, RouteConfig } from './protocol'
import { isValidRouteName, normalizeRouteName } from './routes'
import type { MessageKey, MessageParams } from '../i18n'

export const MAX_OUTBOXES = 20
export const MAX_OUTBOX_ID_LENGTH = 32
export const MAX_OUTBOX_LABEL_LENGTH = 64
export const MAX_OUTBOX_DIR_LENGTH = 1024

export const REMINDER_CATEGORIES: readonly ReminderCategory[] = ['fault', 'notice', 'general']
export const DM_MODES: readonly DmMode[] = ['none', 'categories', 'all']
export const REMINDER_LEVELS: readonly ReminderLevel[] = ['normal', 'urgent', 'phone']

const OUTBOX_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const LEVEL_RANK: Record<ReminderLevel, number> = { normal: 0, urgent: 1, phone: 2 }
const VALID_CATEGORIES = new Set<string>(REMINDER_CATEGORIES)
const VALID_DM_MODES = new Set<string>(DM_MODES)
const VALID_LEVELS = new Set<string>(REMINDER_LEVELS)

export function normalizeOutboxId(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

export function isValidOutboxId(id: string): boolean {
  return id.length > 0 && id.length <= MAX_OUTBOX_ID_LENGTH && OUTBOX_ID_RE.test(id)
}

export function isValidReminderCategory(value: unknown): value is ReminderCategory {
  return typeof value === 'string' && VALID_CATEGORIES.has(value)
}

export function isValidDmMode(value: unknown): value is DmMode {
  return typeof value === 'string' && VALID_DM_MODES.has(value)
}

export function isValidReminderLevel(value: unknown): value is ReminderLevel {
  return typeof value === 'string' && VALID_LEVELS.has(value)
}

export function normalizeCategories(raw: unknown): ReminderCategory[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<ReminderCategory>()
  for (const item of raw) {
    if (isValidReminderCategory(item)) seen.add(item)
  }
  return REMINDER_CATEGORIES.filter((c) => seen.has(c))
}

export function normalizeAllowedRoutes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out = new Set<string>()
  for (const item of raw) {
    const name = normalizeRouteName(item)
    if (isValidRouteName(name)) out.add(name)
  }
  return [...out].sort((a, b) => a.localeCompare(b))
}

/** Reads stored outboxes, dropping malformed or duplicate-id entries. */
export function parseOutboxes(raw: unknown): OutboxConfig[] {
  if (!Array.isArray(raw)) return []
  const out: OutboxConfig[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    const id = normalizeOutboxId(o.id)
    const dir = typeof o.dir === 'string' ? o.dir.trim() : ''
    if (!isValidOutboxId(id) || !dir || dir.length > MAX_OUTBOX_DIR_LENGTH) continue
    if (out.some((x) => x.id === id)) continue
    const label = typeof o.label === 'string' ? o.label.trim().slice(0, MAX_OUTBOX_LABEL_LENGTH) : ''
    const dmMode: DmMode = isValidDmMode(o.dmMode) ? o.dmMode : 'none'
    const maxLevel: ReminderLevel = isValidReminderLevel(o.maxLevel) ? o.maxLevel : 'normal'
    out.push({
      id,
      label: label || id,
      dir,
      enabled: o.enabled !== false,
      dmMode,
      dmCategories: normalizeCategories(o.dmCategories),
      allowedRoutes: normalizeAllowedRoutes(o.allowedRoutes),
      maxLevel
    })
  }
  return out.slice(0, MAX_OUTBOXES)
}

export function upsertOutbox(list: readonly OutboxConfig[], entry: OutboxConfig): OutboxConfig[] {
  return [...list.filter((o) => o.id !== entry.id), entry].sort((a, b) => a.id.localeCompare(b.id))
}

export function removeOutbox(list: readonly OutboxConfig[], id: string): OutboxConfig[] {
  const key = normalizeOutboxId(id)
  return list.filter((o) => o.id !== key)
}

/** Clamps a requested level down to `maxLevel`; never raises it. */
export function clampLevel(
  requested: ReminderLevel,
  maxLevel: ReminderLevel
): { level: ReminderLevel; downgradedFrom?: ReminderLevel } {
  if (LEVEL_RANK[requested] > LEVEL_RANK[maxLevel]) {
    return { level: maxLevel, downgradedFrom: requested }
  }
  return { level: requested }
}

/** Filters configured routes down to those an outbox is allowed to use. */
export function filterAllowedRoutes(routes: readonly RouteConfig[], outbox: OutboxConfig): RouteConfig[] {
  const allowed = new Set(outbox.allowedRoutes)
  return routes.filter((r) => allowed.has(r.name))
}

/**
 * Formats the sender label shown on the card/post using the trusted outbox identity.
 * An optional payload `from` is appended as extra detail (for example a job name), never used
 * in place of the outbox's identity.
 */
export function formatTrustedFrom(outbox: Pick<OutboxConfig, 'id' | 'label'>, payloadFrom?: string): string {
  const trusted = (outbox.label.trim() || outbox.id).replace(/\s+/g, ' ')
  const detail = (payloadFrom ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!detail || detail === trusted) return trusted
  return `${trusted} · ${detail}`
}

export type OutboxPolicyDecision =
  | {
      allowed: true
      level: ReminderLevel
      downgradedFrom?: ReminderLevel
      /** True when this outbox is also allowed to send the same message as a direct chat. */
      canFallbackToDm: boolean
    }
  | {
      allowed: false
      reasonKey: MessageKey
      reasonParams?: MessageParams
    }

function evaluateDmPermission(
  outbox: OutboxConfig,
  category: ReminderCategory | undefined
): { allowed: true } | { allowed: false; reasonKey: MessageKey; reasonParams?: MessageParams } {
  const name = outbox.label.trim() || outbox.id
  if (outbox.dmMode === 'none') {
    return { allowed: false, reasonKey: 'outbox.reject.dmDenied', reasonParams: { outbox: name } }
  }
  if (outbox.dmMode === 'all') {
    return { allowed: true }
  }
  if (!category) {
    return { allowed: false, reasonKey: 'outbox.reject.categoryRequired', reasonParams: { outbox: name } }
  }
  if (!outbox.dmCategories.includes(category)) {
    return {
      allowed: false,
      reasonKey: 'outbox.reject.categoryNotAllowed',
      reasonParams: { outbox: name, category }
    }
  }
  return { allowed: true }
}

/**
 * Decides whether a reminder read from `outbox` may be sent, and clamps its level to `maxLevel`.
 * The sender-supplied `payload.from` field is intentionally ignored.
 */
export function evaluateOutboxPolicy(outbox: OutboxConfig, payload: ReminderPayload): OutboxPolicyDecision {
  const name = outbox.label.trim() || outbox.id
  const dm = evaluateDmPermission(outbox, payload.category)

  if (payload.to) {
    const route = normalizeRouteName(payload.to)
    if (!route || !outbox.allowedRoutes.includes(route)) {
      return {
        allowed: false,
        reasonKey: 'outbox.reject.routeNotAllowed',
        reasonParams: { outbox: name, route: payload.to }
      }
    }
    const { level, downgradedFrom } = clampLevel(payload.level, outbox.maxLevel)
    return {
      allowed: true,
      level,
      ...(downgradedFrom ? { downgradedFrom } : {}),
      canFallbackToDm: dm.allowed
    }
  }

  if (!dm.allowed) return dm

  const { level, downgradedFrom } = clampLevel(payload.level, outbox.maxLevel)
  return {
    allowed: true,
    level,
    ...(downgradedFrom ? { downgradedFrom } : {}),
    canFallbackToDm: true
  }
}
