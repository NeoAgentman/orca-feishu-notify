// Pure view-state helpers for the panel: record grouping (attention vs normal),
// settings sub-tab issue detection (red dots), and route/outbox health checks.
import type {
  DeliveryRecord,
  OutboxConfig,
  PluginStateSnapshot,
  ReplyRecord,
  RouteConfig
} from '../shared/protocol'

export type SettingsTab = 'general' | 'groups' | 'outboxes' | 'connection'

export const SETTINGS_TABS: readonly SettingsTab[] = ['general', 'groups', 'outboxes', 'connection']

export type SettingsDraftIssues = {
  routeNameBad?: boolean
  outboxIdBad?: boolean
  outboxSettingsError?: boolean
}

export function isSettingsTab(value: unknown): value is SettingsTab {
  return value === 'general' || value === 'groups' || value === 'outboxes' || value === 'connection'
}

/**
 * True when a delivery did not go out as requested and should stay visible on Records:
 * failed, partial, rejected, routed-with-DM-fallback, or blocked fallback.
 * Successful sends (including downgraded-but-delivered) and deduped skips fold away.
 */
export function isDeliveryAttention(record: DeliveryRecord): boolean {
  return (
    record.status === 'failed' ||
    record.status === 'partial' ||
    record.status === 'rejected' ||
    Boolean(record.fallback) ||
    Boolean(record.fallbackDenied)
  )
}

/** True when a reply failed or was rejected and should stay visible on Records. */
export function isReplyAttention(record: ReplyRecord): boolean {
  return record.status === 'failed' || record.status === 'rejected'
}

export function partitionDeliveries(history: readonly DeliveryRecord[]): {
  attention: DeliveryRecord[]
  normal: DeliveryRecord[]
} {
  const attention: DeliveryRecord[] = []
  const normal: DeliveryRecord[] = []
  for (const item of history) {
    if (isDeliveryAttention(item)) attention.push(item)
    else normal.push(item)
  }
  return { attention, normal }
}

export function partitionReplies(replyHistory: readonly ReplyRecord[]): {
  attention: ReplyRecord[]
  normal: ReplyRecord[]
} {
  const attention: ReplyRecord[] = []
  const normal: ReplyRecord[] = []
  for (const item of replyHistory) {
    if (isReplyAttention(item)) attention.push(item)
    else normal.push(item)
  }
  return { attention, normal }
}

/** Route names configured on an outbox that no longer exist in `routes`. */
export function getStaleRouteNames(outbox: OutboxConfig, routes: readonly RouteConfig[]): string[] {
  const existing = new Set(routes.map((r) => r.name))
  return outbox.allowedRoutes.filter((name) => !existing.has(name))
}

export function hasStaleRoutes(outbox: OutboxConfig, routes: readonly RouteConfig[]): boolean {
  return getStaleRouteNames(outbox, routes).length > 0
}

/** True once the group list has loaded and the bot is no longer in the route's chat. */
export function isRouteMissingGroup(s: Pick<PluginStateSnapshot, 'chatList'>, route: RouteConfig): boolean {
  return Boolean(s.chatList.loadedAt) && !s.chatList.chats.some((c) => c.chatId === route.chatId)
}

/**
 * Computes which Settings sub-tabs currently have a problem worth showing a red dot for.
 * Features the owner explicitly turned off (Needs you off, reply off, legacy outbox off,
 * disabled outbox) do not count as problems.
 */
export function computeSettingsTabIssues(
  s: Pick<
    PluginStateSnapshot,
    | 'configured'
    | 'needsYouEnabled'
    | 'replyEnabled'
    | 'ws'
    | 'needsYouLastError'
    | 'chatList'
    | 'routes'
    | 'outboxes'
  >,
  draft: SettingsDraftIssues = {}
): Record<SettingsTab, boolean> {
  const hasGroupIssue =
    Boolean(s.chatList.missingScope) ||
    Boolean(s.chatList.error) ||
    s.routes.some((r) => isRouteMissingGroup(s, r)) ||
    Boolean(draft.routeNameBad)

  const hasOutboxIssue =
    s.outboxes.some((o) => o.enabled && hasStaleRoutes(o, s.routes)) ||
    Boolean(draft.outboxIdBad)

  const hasWsError = s.replyEnabled && (s.ws.phase === 'error' || Boolean(s.ws.lastError))
  const hasConnectionIssue = !s.configured || hasWsError || Boolean(draft.outboxSettingsError)

  return {
    general: s.needsYouEnabled && Boolean(s.needsYouLastError),
    groups: hasGroupIssue,
    outboxes: hasOutboxIssue,
    connection: hasConnectionIssue
  }
}

/** Returns the next Settings tab index for keyboard navigation on the tablist. */
export function nextSettingsTabIndex(currentIndex: number, key: string, count = SETTINGS_TABS.length): number | null {
  if (count <= 0) return null
  if (key === 'ArrowRight') return (currentIndex + 1) % count
  if (key === 'ArrowLeft') return (currentIndex - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

export type RecordSender =
  | { kind: 'bot'; name: string }
  | { kind: 'test' }
  | { kind: 'shared' }
  | { kind: 'unknown' }

/**
 * Resolves the sender label shown at the front of a delivery record.
 * Never guesses from the title or JSON `from`; pre-upgrade records without source metadata
 * show as unknown.
 */
export function deliverySender(item: DeliveryRecord): RecordSender {
  if (item.source === 'panel') return { kind: 'test' }
  if (item.source === 'needs-you') {
    const name = item.botName?.trim()
    return name ? { kind: 'bot', name } : { kind: 'unknown' }
  }
  const outboxName = (item.outboxLabel || item.outboxId || '').trim()
  if (outboxName) return { kind: 'bot', name: outboxName }
  if (item.legacyOutbox) return { kind: 'shared' }
  return { kind: 'unknown' }
}

/** Resolves the sender label shown at the front of a reply record. */
export function replySender(item: ReplyRecord): RecordSender {
  const name = item.botName?.trim()
  return name ? { kind: 'bot', name } : { kind: 'unknown' }
}

/**
 * Removes a leading `<botName> · ` prefix from a bracketed Needs you title when the same bot
 * name is already shown as the sender tag on that row.
 */
export function formatDeliveryTitleForSender(title: string, sender: RecordSender): string {
  if (sender.kind !== 'bot' || !sender.name) return title
  const escaped = sender.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return title.replace(new RegExp(`^\\[${escaped}\\s*·\\s*`, 'i'), '[')
}
