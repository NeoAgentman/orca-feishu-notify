// Storage helpers for history (last 20 records), reply history (last 10),
// tracked Needs-you card map (max 200), and 24-hour deduplication. Routes (`feishu.routes`)
// are parsed by shared/routes.ts.
import type { DeliveryRecord, FeishuDomain, ReplyRecord } from '../shared/protocol'

export const MAX_HISTORY = 20
export const MAX_REPLY_HISTORY = 10
export const MAX_CARD_MAP = 200
export const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000

export const STORAGE_KEYS = {
  config: 'feishu.config',
  history: 'feishu.history',
  replyHistory: 'feishu.replyHistory',
  cardMap: 'feishu.cardMap',
  selectedBots: 'feishu.selectedBots',
  selectedBotSince: 'feishu.selectedBotSince',
  dedupe: 'feishu.dedupe',
  /** Separate 24-hour dedupe namespace for per-sender outboxes (cannot collide with legacy keys). */
  outboxDedupe: 'feishu.outboxDedupe',
  routes: 'feishu.routes',
  needsYouTarget: 'feishu.needsYouTarget',
  groupCards: 'feishu.needsYouGroupCards',
  groupCheckRetry: 'feishu.needsYouGroupCheckRetry',
  outboxes: 'feishu.outboxes',
  legacyOutboxDisabled: 'feishu.legacyOutboxDisabled',
  /** Fingerprints of the skill files installed per bot (onboarding/skill-install.ts). */
  skillInstalls: 'feishu.skillInstalls'
} as const

export const SECRET_KEYS = {
  appId: 'feishu.appId',
  appSecret: 'feishu.appSecret'
} as const

export type StoredConfig = {
  domain: FeishuDomain
  recipientOpenId: string
}

export type CardClosedReason =
  | 'replied'
  | 'handled_in_orca'
  | 'superseded'
  | 'not_found'
  | 'expired'
  | 'update_failed'

const VALID_CLOSED_REASONS = new Set<string>([
  'replied',
  'handled_in_orca',
  'superseded',
  'not_found',
  'expired',
  'update_failed'
])

export type TrackedNeedsYouCard = {
  messageId: string
  itemNumber: number
  botName: string
  title: string
  askEventIds: string[]
  createdAt: number
  /** Status event id that started this Needs you round (absent on legacy records). */
  needsYouEventId?: string
  /** Timestamp when this card was finalized and no longer needs polling. */
  closedAt?: number
  /** Why this card was finalized (absent while still open or on legacy records). */
  closedReason?: CardClosedReason
  /** Consecutive Feishu updateCard failures while trying to finalize this card. */
  updateFailures?: number
}

export type DedupeMap = Record<string, number>

export function parseStoredConfig(raw: unknown): StoredConfig {
  if (!raw || typeof raw !== 'object') {
    return { domain: 'feishu', recipientOpenId: '' }
  }
  const obj = raw as Record<string, unknown>
  const domain: FeishuDomain = obj.domain === 'lark' ? 'lark' : 'feishu'
  const recipientOpenId =
    typeof obj.recipientOpenId === 'string' ? obj.recipientOpenId.trim() : ''
  return { domain, recipientOpenId }
}

export function parseHistory(raw: unknown): DeliveryRecord[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is DeliveryRecord => {
      if (!item || typeof item !== 'object') return false
      const r = item as Record<string, unknown>
      return (
        typeof r.id === 'string' &&
        typeof r.timestamp === 'number' &&
        typeof r.level === 'string' &&
        typeof r.title === 'string' &&
        typeof r.status === 'string'
      )
    })
    .slice(0, MAX_HISTORY)
}

export function appendHistory(
  history: readonly DeliveryRecord[],
  record: DeliveryRecord
): DeliveryRecord[] {
  return [record, ...history].slice(0, MAX_HISTORY)
}

export function parseReplyHistory(raw: unknown): ReplyRecord[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is ReplyRecord => {
      if (!item || typeof item !== 'object') return false
      const r = item as Record<string, unknown>
      return (
        typeof r.id === 'string' &&
        typeof r.timestamp === 'number' &&
        typeof r.itemNumber === 'number' &&
        typeof r.answer === 'string' &&
        typeof r.status === 'string'
      )
    })
    .slice(0, MAX_REPLY_HISTORY)
}

export function appendReplyHistory(
  history: readonly ReplyRecord[],
  record: ReplyRecord
): ReplyRecord[] {
  return [record, ...history].slice(0, MAX_REPLY_HISTORY)
}

export function parseCardMap(raw: unknown): TrackedNeedsYouCard[] {
  if (!Array.isArray(raw)) return []
  const out: TrackedNeedsYouCard[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const c = item as Record<string, unknown>
    if (
      typeof c.messageId !== 'string' ||
      c.messageId.length === 0 ||
      typeof c.itemNumber !== 'number' ||
      !Number.isInteger(c.itemNumber) ||
      c.itemNumber <= 0 ||
      typeof c.botName !== 'string' ||
      typeof c.title !== 'string' ||
      !Array.isArray(c.askEventIds)
    ) {
      continue
    }
    const entry: TrackedNeedsYouCard = {
      messageId: c.messageId,
      itemNumber: c.itemNumber,
      botName: c.botName,
      title: c.title,
      askEventIds: c.askEventIds.filter((id): id is string => typeof id === 'string'),
      createdAt: typeof c.createdAt === 'number' && Number.isFinite(c.createdAt) ? c.createdAt : 0
    }
    if (typeof c.needsYouEventId === 'string' && c.needsYouEventId.trim()) {
      entry.needsYouEventId = c.needsYouEventId.trim()
    }
    if (typeof c.closedAt === 'number' && Number.isFinite(c.closedAt)) {
      entry.closedAt = c.closedAt
    }
    if (typeof c.closedReason === 'string' && VALID_CLOSED_REASONS.has(c.closedReason)) {
      entry.closedReason = c.closedReason as CardClosedReason
    }
    if (typeof c.updateFailures === 'number' && Number.isInteger(c.updateFailures) && c.updateFailures > 0) {
      entry.updateFailures = c.updateFailures
    }
    out.push(entry)
  }
  return out.slice(-MAX_CARD_MAP)
}

export function isCardClosed(card: TrackedNeedsYouCard): boolean {
  return card.closedAt !== undefined || card.closedReason !== undefined
}

export function markCardClosed(
  list: readonly TrackedNeedsYouCard[],
  messageId: string,
  reason: CardClosedReason,
  now: number
): TrackedNeedsYouCard[] {
  return list.map((card) => {
    if (card.messageId !== messageId) return card
    const next: TrackedNeedsYouCard = {
      ...card,
      closedAt: now,
      closedReason: reason
    }
    delete next.updateFailures
    return next
  })
}

export function recordCardUpdateFailure(
  list: readonly TrackedNeedsYouCard[],
  messageId: string,
  maxFailures: number,
  now: number
): { list: TrackedNeedsYouCard[]; failures: number; gaveUp: boolean } {
  let failures = 0
  let gaveUp = false
  const next = list.map((card) => {
    if (card.messageId !== messageId) return card
    failures = (card.updateFailures ?? 0) + 1
    if (failures >= maxFailures) {
      gaveUp = true
      const closed: TrackedNeedsYouCard = {
        ...card,
        closedAt: now,
        closedReason: 'update_failed'
      }
      delete closed.updateFailures
      return closed
    }
    return {
      ...card,
      updateFailures: failures
    }
  })
  return { list: next, failures, gaveUp }
}

export function upsertTrackedCard(
  list: readonly TrackedNeedsYouCard[],
  entry: TrackedNeedsYouCard
): TrackedNeedsYouCard[] {
  const filtered = list.filter((c) => c.messageId !== entry.messageId)
  filtered.push(entry)
  return filtered.slice(-MAX_CARD_MAP)
}

export function findTrackedCard(
  list: readonly TrackedNeedsYouCard[],
  messageId: string
): TrackedNeedsYouCard | undefined {
  return list.find((c) => c.messageId === messageId)
}

export function normalizeBotList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    const key = trimmed.toLowerCase()
    if (!trimmed || seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

export function resolveSelectedBots(storedRaw: unknown, legacyBotName: string): string[] {
  if (Array.isArray(storedRaw)) {
    return normalizeBotList(storedRaw)
  }
  const fallback = legacyBotName.trim()
  if (!fallback) return []
  return normalizeBotList(fallback.split(','))
}

export function parseDedupeMap(raw: unknown): DedupeMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: DedupeMap = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v
    }
  }
  return out
}

export function pruneDedupeMap(map: DedupeMap, now: number): DedupeMap {
  const cutoff = now - DEDUPE_WINDOW_MS
  const pruned: DedupeMap = {}
  for (const [key, ts] of Object.entries(map)) {
    if (ts > cutoff) {
      pruned[key] = ts
    }
  }
  return pruned
}

export function isDeduped(map: DedupeMap, dedupeKey: string | undefined, now: number): boolean {
  if (!dedupeKey) return false
  const lastSent = map[dedupeKey]
  if (typeof lastSent !== 'number') return false
  return now - lastSent < DEDUPE_WINDOW_MS
}

export function markDeduped(map: DedupeMap, dedupeKey: string | undefined, now: number): DedupeMap {
  const pruned = pruneDedupeMap(map, now)
  if (!dedupeKey) return pruned
  pruned[dedupeKey] = now
  return pruned
}
