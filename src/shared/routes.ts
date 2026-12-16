// Reminder routes: a short name (e.g. `steam`) that an agent passes as `--to`, mapped to one
// Feishu group chat. Pure helpers shared by the worker (storage, delivery) and the panel (form).
import type { DeliveryRecord, RouteConfig } from './protocol'

export const MAX_ROUTE_NAME_LENGTH = 32
export const MAX_ROUTES = 50

const ROUTE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Trims and lower-cases a route name as typed; does not check it. */
export function normalizeRouteName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

/** Lower-case letters, digits and single hyphens between them, at most 32 characters. */
export function isValidRouteName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_ROUTE_NAME_LENGTH && ROUTE_NAME_RE.test(name)
}

/** Reads the stored route list, dropping malformed entries and duplicate names. */
export function parseRoutes(raw: unknown): RouteConfig[] {
  if (!Array.isArray(raw)) return []
  const out: RouteConfig[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const name = normalizeRouteName(r.name)
    const chatId = typeof r.chatId === 'string' ? r.chatId.trim() : ''
    const chatName = typeof r.chatName === 'string' ? r.chatName.trim() : ''
    if (!isValidRouteName(name) || !chatId || out.some((x) => x.name === name)) continue
    out.push({ name, chatId, chatName })
  }
  return out.slice(0, MAX_ROUTES)
}

/** Adds a route or replaces the one with the same name; the list stays sorted by name. */
export function upsertRoute(list: readonly RouteConfig[], route: RouteConfig): RouteConfig[] {
  return [...list.filter((r) => r.name !== route.name), route].sort((a, b) => a.name.localeCompare(b.name))
}

export function removeRoute(list: readonly RouteConfig[], name: string): RouteConfig[] {
  const key = normalizeRouteName(name)
  return list.filter((r) => r.name !== key)
}

export function findRoute(list: readonly RouteConfig[], name: string | undefined): RouteConfig | undefined {
  const key = normalizeRouteName(name)
  return key ? list.find((r) => r.name === key) : undefined
}

/** Refreshes the stored group name snapshots from a freshly listed set of chats. */
export function refreshRouteChatNames(
  list: readonly RouteConfig[],
  chats: readonly { chatId: string; name: string }[]
): RouteConfig[] {
  return list.map((r) => {
    const chat = chats.find((c) => c.chatId === r.chatId)
    return chat && chat.name && chat.name !== r.chatName ? { ...r, chatName: chat.name } : r
  })
}

/** Where a delivery went, for the Records tab. Records from before routes count as direct. */
export type DeliveryDestination =
  | { kind: 'direct' }
  | { kind: 'group'; route: string; chatName: string; urgentDm: boolean }
  | { kind: 'fallback'; route: string; reason: string }

export function deliveryDestination(record: DeliveryRecord): DeliveryDestination {
  if (!record.route) return { kind: 'direct' }
  if (record.fallback || !record.chatName) {
    return { kind: 'fallback', route: record.route, reason: record.fallback ?? '' }
  }
  return { kind: 'group', route: record.route, chatName: record.chatName, urgentDm: record.urgentDm === true }
}
