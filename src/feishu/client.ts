// Feishu / Lark Open API client for sending reminders (interactive cards or rich text posts) and
// urgent/phone buzzes, and for listing the group chats the bot is in.
import type { FeishuChatSummary, FeishuDomain, ReminderLevel, ReminderPayload } from '../shared/protocol'
import type { FetchLike } from './qr-auth'
import { defaultTranslate, type Translate } from '../i18n'

export const OPEN_API_BASE_URLS: Record<FeishuDomain, string> = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com'
}

export interface FeishuCredentials {
  appId: string
  appSecret: string
  recipientOpenId: string
  domain: FeishuDomain
}

/** Where a reminder goes: the owner's direct chat (default) or a group chat by chat_id. */
export type SendReminderOptions = {
  /** Send to this group chat (`receive_id_type=chat_id`) instead of the owner's direct chat. */
  chatId?: string
  /** Extra line shown on the card, e.g. why a routed reminder came to the direct chat instead. */
  notice?: string
}

export interface SendReminderResult {
  status: 'sent' | 'partial' | 'failed'
  messageId?: string
  error?: string
  /**
   * The card was sent but Feishu could not buzz the owner on it: the owner is not in that chat
   * (230001 / skipped id), the group does not let the bot buzz (230052), or it is an external
   * group (230027). Other buzz failures (quota, network) leave this unset.
   */
  urgentUnreachable?: boolean
  /** A group card cannot be retried with the same payload. */
  permanent?: boolean
  retryAfterMs?: number
}

/**
 * Largest request body Feishu accepts for card and rich text (post) messages: "卡片消息、富文本消息
 * 请求体最大不能超过 30 KB" (https://open.feishu.cn/document/server-docs/im-v1/message/create;
 * error 230025 when exceeded). Checked before sending so the record says why, nothing is cut.
 */
export const MAX_MESSAGE_BYTES = 30 * 1024

/** Buzz errors that mean "not possible on this message", as opposed to quota or network errors. */
const URGENT_UNREACHABLE_CODES: ReadonlySet<number> = new Set([230001, 230027, 230052])

export type ListChatsResult =
  | { ok: true; chats: FeishuChatSummary[] }
  /** `missingScope`: the app lacks `im:chat:readonly` (or another chat read scope). */
  | { ok: false; missingScope: boolean; error: string }

/** Feishu's generic "Access denied. One of the following scopes is required" code. */
const MISSING_SCOPE_CODE = 99991672
const INVALID_TENANT_TOKEN = new Set([99991663, 99991665])
const INELIGIBLE_CHAT = new Set([232006, 232010, 232011, 232033])

export class GroupCheckError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Group verification unavailable')
  }
}

type HttpResponse = Awaited<ReturnType<FetchLike>> & { headers?: Pick<Headers, 'get'> }

function httpSuccess(resp: HttpResponse): boolean {
  return resp.ok === true && resp.status >= 200 && resp.status < 300
}

function retryDelay(resp: HttpResponse): number {
  const seconds = Number(resp.headers?.get('x-ogw-ratelimit-reset') ?? resp.headers?.get('retry-after'))
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
}

/** Stops paging after this many pages even if Feishu keeps returning has_more. */
const MAX_CHAT_PAGES = 50

interface CachedToken {
  cacheKey: string
  token: string
  expiresAt: number
}

const LEVEL_HEADER_TEMPLATE: Record<ReminderLevel, 'blue' | 'orange' | 'red'> = {
  normal: 'blue',
  urgent: 'orange',
  phone: 'red'
}

function levelBadge(level: ReminderLevel, t: Translate): string {
  if (level === 'urgent') return t('client.badgeUrgent')
  if (level === 'phone') return t('client.badgePhone')
  return ''
}

export function maskAppId(appId: string): string {
  const trimmed = appId.trim()
  if (!trimmed) return ''
  if (trimmed.length <= 10) return `${trimmed.slice(0, 4)}...`
  return `${trimmed.slice(0, 8)}...${trimmed.slice(-4)}`
}

export function isValidHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function buildReminderCard(
  payload: ReminderPayload,
  t: Translate = defaultTranslate,
  notice?: string
): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [
    {
      tag: 'markdown',
      content: payload.body || t('client.noDetails')
    }
  ]

  if (payload.url && isValidHttpUrl(payload.url)) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: {
            tag: 'plain_text',
            content: t('client.openLink')
          },
          type: 'primary',
          url: payload.url
        }
      ]
    })
  }

  if (payload.from && payload.from.trim()) {
    elements.push({
      tag: 'note',
      elements: [
        {
          tag: 'plain_text',
          content: t('client.fromNote', { from: payload.from.trim() })
        }
      ]
    })
  }

  if (notice && notice.trim()) {
    elements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: notice.trim() }]
    })
  }

  return {
    config: {
      wide_screen_mode: true
    },
    header: {
      template: LEVEL_HEADER_TEMPLATE[payload.level],
      title: {
        tag: 'plain_text',
        content: `${levelBadge(payload.level, t)}${payload.title}`
      }
    },
    elements
  }
}

/**
 * Builds a rich text (post) message: the title, the Markdown body in an `md` paragraph (an `md`
 * element must be alone in its paragraph), an optional link paragraph, and the sender and notice
 * as a closing plain text paragraph. Posts have no header colour; urgent levels keep the title badge.
 */
export function buildReminderPost(
  payload: ReminderPayload,
  t: Translate = defaultTranslate,
  notice?: string
): Record<string, unknown> {
  const content: Record<string, unknown>[][] = [[{ tag: 'md', text: payload.body || t('client.noDetails') }]]
  if (payload.url && isValidHttpUrl(payload.url)) {
    content.push([{ tag: 'a', text: t('client.openLink'), href: payload.url }])
  }
  const notes: string[] = []
  if (payload.from && payload.from.trim()) notes.push(t('client.fromNote', { from: payload.from.trim() }))
  if (notice && notice.trim()) notes.push(notice.trim())
  if (notes.length > 0) content.push([{ tag: 'text', text: notes.join('\n') }])
  // One language is enough: Feishu shows it to every reader.
  return { zh_cn: { title: `${levelBadge(payload.level, t)}${payload.title}`, content } }
}

/** The `msg_type` and `content` Feishu expects for a reminder in its format. */
export function buildReminderMessage(
  payload: ReminderPayload,
  t: Translate = defaultTranslate,
  notice?: string
): { msgType: 'interactive' | 'post'; content: string } {
  return payload.format === 'post'
    ? { msgType: 'post', content: JSON.stringify(buildReminderPost(payload, t, notice)) }
    : { msgType: 'interactive', content: JSON.stringify(buildReminderCard(payload, t, notice)) }
}

export class FeishuClient {
  private readonly fetchFn: FetchLike
  private readonly nowFn: () => number
  private cachedToken: CachedToken | null = null

  private readonly t: () => Translate

  constructor(options: { fetchFn?: FetchLike; nowFn?: () => number; getTranslate?: () => Translate } = {}) {
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
    this.nowFn = options.nowFn ?? Date.now
    this.t = options.getTranslate ?? (() => defaultTranslate)
  }

  clearTokenCache(): void {
    this.cachedToken = null
  }

  async getTenantAccessToken(creds: FeishuCredentials, signal?: AbortSignal): Promise<string> {
    const cacheKey = `${creds.domain}:${creds.appId}`
    const now = this.nowFn()
    if (
      this.cachedToken &&
      this.cachedToken.cacheKey === cacheKey &&
      this.cachedToken.expiresAt > now + 5 * 60 * 1000
    ) {
      return this.cachedToken.token
    }

    const baseUrl = OPEN_API_BASE_URLS[creds.domain]
    const resp = await this.fetchFn(
      `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: 'POST',
        ...(signal ? { signal } : {}),
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          app_id: creds.appId,
          app_secret: creds.appSecret
        })
      }
    )
    if (signal && !httpSuccess(resp)) throw new GroupCheckError(retryDelay(resp))
    const data = await parseJsonResponse(resp, 'tenant_access_token')
    const code = typeof data.code === 'number' ? data.code : -1
    const token = typeof data.tenant_access_token === 'string' ? data.tenant_access_token : ''
    if (!httpSuccess(resp) || code !== 0 || !token.trim()) {
      if (signal) throw new GroupCheckError(retryDelay(resp))
      const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
      throw new Error(this.t()('client.tokenFailed', { code, msg }))
    }

    const expireSec = typeof data.expire === 'number' && data.expire > 0 ? data.expire : 7200
    this.cachedToken = {
      cacheKey,
      token,
      expiresAt: now + expireSec * 1000
    }
    return token
  }

  /** Only a member of a normal internal group receives the full chat metadata. */
  async groupTenant(creds: FeishuCredentials, chatId: string): Promise<string | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.getTenantAccessToken(creds, AbortSignal.timeout(10_000))
      const resp = await this.fetchFn(
        `${OPEN_API_BASE_URLS[creds.domain]}/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }
      )
      const delay = retryDelay(resp)
      if (resp.status >= 500 || resp.status === 429) throw new GroupCheckError(delay)
      const data = resp.status === 401 ? {} : await parseJsonResponse(resp, 'chat')
      const code = typeof data.code === 'number' ? data.code : -1
      if (INVALID_TENANT_TOKEN.has(code) || resp.status === 401) {
        this.clearTokenCache()
        if (!attempt && !delay) continue
        throw new GroupCheckError(delay)
      }
      if (INELIGIBLE_CHAT.has(code)) return null
      if (!httpSuccess(resp) || code !== 0) throw new GroupCheckError(delay)
      const chat = data.data as Record<string, unknown> | undefined
      if (chat?.external === true || chat?.chat_mode === 'topic' || chat?.chat_mode === 'p2p' ||
          chat?.chat_status === 'dissolved' || chat?.chat_status === 'dissolved_save') return null
      if (chat?.chat_mode !== 'group' || chat.external !== false || chat.chat_status !== 'normal' ||
          typeof chat.tenant_key !== 'string' || !chat.tenant_key.trim()) throw new GroupCheckError(delay)
      return chat.tenant_key.trim()
    }
    throw new GroupCheckError(0)
  }

  async sendCard(
    creds: FeishuCredentials,
    card: Record<string, unknown>,
    group?: { chatId: string; uuid: string; deadline: number }
  ): Promise<SendReminderResult> {
    let token: string
    try {
      token = await this.getTenantAccessToken(creds, group ? AbortSignal.timeout(10_000) : undefined)
    } catch (err) {
      return {
        status: 'failed',
        ...(err instanceof GroupCheckError ? { retryAfterMs: err.retryAfterMs } : {}),
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const baseUrl = OPEN_API_BASE_URLS[creds.domain]
    try {
      const body = JSON.stringify({
        receive_id: group?.chatId ?? creds.recipientOpenId,
        ...(group ? { uuid: group.uuid } : {}),
        msg_type: 'interactive',
        content: JSON.stringify(card)
      })
      const remaining = group ? group.deadline - this.nowFn() : 0
      if (group && (remaining <= 0 || Buffer.byteLength(body) > MAX_MESSAGE_BYTES)) {
        return { status: 'failed', permanent: true }
      }
      const resp = await this.fetchFn(
        `${baseUrl}/open-apis/im/v1/messages?receive_id_type=${group ? 'chat_id' : 'open_id'}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=utf-8'
          },
          body,
          ...(group ? { signal: AbortSignal.timeout(Math.min(15_000, remaining)) } : {})
        }
      )
      if (group && resp.status === 401) this.clearTokenCache()
      if (group && (resp.status >= 500 || resp.status === 429 || resp.status === 401)) {
        return { status: 'failed', retryAfterMs: retryDelay(resp) }
      }
      const data = await parseJsonResponse(resp, 'send card')
      const code = typeof data.code === 'number' ? data.code : -1
      const inner =
        data.data && typeof data.data === 'object'
          ? (data.data as Record<string, unknown>)
          : undefined
      const id = typeof inner?.message_id === 'string' ? inner.message_id : ''
      if (group && INVALID_TENANT_TOKEN.has(code)) this.clearTokenCache()
      if (!httpSuccess(resp) || code !== 0 || !id.trim() || (group && inner?.chat_id !== group.chatId)) {
        const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
        return {
          status: 'failed',
          ...(group ? { retryAfterMs: retryDelay(resp) } : {}),
          ...(group && (code === 230025 || (code === 0 && id && inner?.chat_id !== group.chatId)) ? { permanent: true } : {}),
          error: this.t()('client.sendFailedCode', { code, msg })
        }
      }
      return { status: 'sent', messageId: id }
    } catch (err) {
      return {
        status: 'failed',
        error: this.t()('client.sendFailed', { msg: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  /**
   * Reads the app's bot info (GET /open-apis/bot/v3/info). Succeeds only when the bot
   * capability is enabled; `activate_status` 2 means the bot is active.
   */
  async getBotInfo(creds: FeishuCredentials): Promise<{ ok: boolean; appName?: string; error?: string }> {
    try {
      const token = await this.getTenantAccessToken(creds)
      const resp = await this.fetchFn(`${OPEN_API_BASE_URLS[creds.domain]}/open-apis/bot/v3/info`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      })
      const data = await parseJsonResponse(resp, 'bot info')
      const code = typeof data.code === 'number' ? data.code : -1
      const bot = data.bot && typeof data.bot === 'object' ? (data.bot as Record<string, unknown>) : undefined
      if (code !== 0 || !bot) {
        const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
        return { ok: false, error: this.t()('client.botInfoFailed', { code, msg }) }
      }
      const status = typeof bot.activate_status === 'number' ? bot.activate_status : undefined
      const appName = typeof bot.app_name === 'string' ? bot.app_name : undefined
      if (status !== undefined && status !== 2) {
        return { ok: false, error: this.t()('client.botInactive', { status }) }
      }
      return { ok: true, ...(appName ? { appName } : {}) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Lists the group chats the bot is a member of (GET /open-apis/im/v1/chats), following
   * `page_token` until `has_more` is false. Needs `im:chat:readonly`; a missing scope is reported
   * as `missingScope` instead of throwing.
   */
  async listChats(creds: FeishuCredentials): Promise<ListChatsResult> {
    const t = this.t()
    let token: string
    try {
      token = await this.getTenantAccessToken(creds)
    } catch (err) {
      return { ok: false, missingScope: false, error: err instanceof Error ? err.message : String(err) }
    }
    const baseUrl = OPEN_API_BASE_URLS[creds.domain]
    const chats: FeishuChatSummary[] = []
    const seenTokens = new Set<string>()
    let pageToken = ''
    try {
      for (let page = 0; page < MAX_CHAT_PAGES; page++) {
        const query = new URLSearchParams({ page_size: '100' })
        if (pageToken) query.set('page_token', pageToken)
        const resp = await this.fetchFn(`${baseUrl}/open-apis/im/v1/chats?${query.toString()}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` }
        })
        const data = await parseJsonResponse(resp, 'list chats')
        const code = typeof data.code === 'number' ? data.code : -1
        if (code !== 0) {
          const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
          const missingScope = code === MISSING_SCOPE_CODE || /im:chat/.test(msg)
          return {
            ok: false,
            missingScope,
            error: missingScope ? t('client.chatsMissingScope') : t('client.chatsFailedCode', { code, msg })
          }
        }
        const inner = data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : {}
        const items = Array.isArray(inner.items) ? inner.items : []
        for (const item of items) {
          if (!item || typeof item !== 'object') continue
          const c = item as Record<string, unknown>
          const chatId = typeof c.chat_id === 'string' ? c.chat_id.trim() : ''
          if (!chatId || chats.some((x) => x.chatId === chatId)) continue
          const name = typeof c.name === 'string' ? c.name.trim() : ''
          const avatar = typeof c.avatar === 'string' && isValidHttpUrl(c.avatar) ? c.avatar : ''
          chats.push({ chatId, name, ...(avatar ? { avatar } : {}) })
        }
        const next = typeof inner.page_token === 'string' ? inner.page_token : ''
        if (inner.has_more !== true || !next || seenTokens.has(next)) break
        seenTokens.add(next)
        pageToken = next
      }
    } catch (err) {
      return {
        ok: false,
        missingScope: false,
        error: t('client.chatsFailed', { msg: err instanceof Error ? err.message : String(err) })
      }
    }
    return { ok: true, chats }
  }

  async updateCard(
    creds: FeishuCredentials,
    messageId: string,
    card: Record<string, unknown>
  ): Promise<{ ok: boolean; error?: string; retryAfterMs?: number }> {
    const shared = card.schema === '2.0'
    let token: string
    try {
      token = await this.getTenantAccessToken(creds, shared ? AbortSignal.timeout(10_000) : undefined)
    } catch (err) {
      return {
        ok: false,
        ...(err instanceof GroupCheckError ? { retryAfterMs: err.retryAfterMs } : {}),
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const baseUrl = OPEN_API_BASE_URLS[creds.domain]
    try {
      const resp = await this.fetchFn(
        `${baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
        {
          method: 'PATCH',
          ...(shared ? { signal: AbortSignal.timeout(15_000) } : {}),
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: JSON.stringify({
            content: JSON.stringify(card)
          })
        }
      )
      if (shared && resp.status === 401) this.clearTokenCache()
      if (shared && (resp.status === 401 || resp.status === 429 || resp.status >= 500)) {
        return { ok: false, retryAfterMs: retryDelay(resp) }
      }
      const data = await parseJsonResponse(resp, 'update card')
      const code = typeof data.code === 'number' ? data.code : -1
      if (shared && INVALID_TENANT_TOKEN.has(code)) this.clearTokenCache()
      if (!httpSuccess(resp) || code !== 0) {
        const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
        return {
          ok: false, error: this.t()('client.updateFailedCode', { code, msg }),
          ...(shared ? { retryAfterMs: retryDelay(resp) } : {})
        }
      }
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: this.t()('client.updateFailed', { msg: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  /**
   * Sends a reminder card to the owner, or to a group chat when `options.chatId` is set. Urgent
   * and phone buzzes always target only the owner's open_id, also for group messages (Feishu
   * requires the owner to be in that group and the group to allow the bot to buzz).
   */
  async sendReminder(
    creds: FeishuCredentials,
    payload: ReminderPayload,
    options: SendReminderOptions = {}
  ): Promise<SendReminderResult> {
    let token: string
    try {
      token = await this.getTenantAccessToken(creds)
    } catch (err) {
      return {
        status: 'failed',
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const baseUrl = OPEN_API_BASE_URLS[creds.domain]
    const message = buildReminderMessage(payload, this.t(), options.notice)
    const chatId = options.chatId?.trim() ?? ''
    const receiveIdType = chatId ? 'chat_id' : 'open_id'
    const requestBody = JSON.stringify({
      receive_id: chatId || creds.recipientOpenId,
      msg_type: message.msgType,
      content: message.content
    })
    const bytes = Buffer.byteLength(requestBody, 'utf8')
    if (bytes > MAX_MESSAGE_BYTES) {
      return { status: 'failed', error: this.t()('client.tooLarge', { bytes, limit: MAX_MESSAGE_BYTES }) }
    }

    let messageId: string
    try {
      const resp = await this.fetchFn(
        `${baseUrl}/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: requestBody
        }
      )
      const data = await parseJsonResponse(resp, 'send message')
      const code = typeof data.code === 'number' ? data.code : -1
      const inner =
        data.data && typeof data.data === 'object'
          ? (data.data as Record<string, unknown>)
          : undefined
      const id = typeof inner?.message_id === 'string' ? inner.message_id : ''
      if (code !== 0 || !id) {
        const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
        return {
          status: 'failed',
          error: this.t()('client.sendFailedCode', { code, msg })
        }
      }
      messageId = id
    } catch (err) {
      return {
        status: 'failed',
        error: this.t()('client.sendFailed', { msg: err instanceof Error ? err.message : String(err) })
      }
    }

    if (payload.level === 'normal') {
      return { status: 'sent', messageId }
    }

    // Never retry urgent/phone buzzes on failure to avoid burning enterprise quota.
    const urgentEndpoint = payload.level === 'phone' ? 'urgent_phone' : 'urgent_app'
    try {
      const resp = await this.fetchFn(
        `${baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/${urgentEndpoint}?user_id_type=open_id`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=utf-8'
          },
          body: JSON.stringify({
            user_id_list: [creds.recipientOpenId]
          })
        }
      )
      const data = await parseJsonResponse(resp, urgentEndpoint)
      const code = typeof data.code === 'number' ? data.code : -1
      if (code !== 0) {
        const msg = typeof data.msg === 'string' ? data.msg : `HTTP ${resp.status}`
        return {
          status: 'partial',
          messageId,
          error: this.t()('client.urgentFailedCode', { endpoint: urgentEndpoint, code, msg }),
          ...(URGENT_UNREACHABLE_CODES.has(code) ? { urgentUnreachable: true } : {})
        }
      }
      // Feishu may answer code 0 but list ids it skipped (the owner is the only id sent).
      const inner = data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : undefined
      const invalid = Array.isArray(inner?.invalid_user_id_list) ? inner.invalid_user_id_list : []
      if (invalid.length > 0) {
        return {
          status: 'partial',
          messageId,
          error: this.t()('client.urgentNotInChat', { endpoint: urgentEndpoint }),
          urgentUnreachable: true
        }
      }
      return { status: 'sent', messageId }
    } catch (err) {
      return {
        status: 'partial',
        messageId,
        error: this.t()('client.urgentFailed', {
          endpoint: urgentEndpoint,
          msg: err instanceof Error ? err.message : String(err)
        })
      }
    }
  }
}

async function parseJsonResponse(
  resp: { ok: boolean; status: number; text(): Promise<string> },
  label: string
): Promise<Record<string, unknown>> {
  const text = await resp.text()
  if (!text) {
    throw new Error(`${label} returned empty response (HTTP ${resp.status})`)
  }
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`${label} returned invalid JSON (HTTP ${resp.status})`)
  }
}
