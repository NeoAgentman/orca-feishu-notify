// Sends one reminder (with 24-hour dedupe) to the direct chat or to a route's group, and keeps the
// delivery and reply history that the panel's Records tab shows. Only titles, statuses and route
// names are stored, never message bodies.
import { randomUUID } from 'node:crypto'
import type { FeishuClient, FeishuCredentials, SendReminderResult } from '../feishu/client'
import { findRoute, parseRoutes } from '../shared/routes'
import type { DeliveryRecord, DeliverySource, ReminderPayload, ReplyRecord } from '../shared/protocol'
import {
  STORAGE_KEYS,
  appendHistory,
  appendReplyHistory,
  isDeduped,
  markDeduped,
  parseDedupeMap,
  parseHistory,
  parseReplyHistory
} from '../store/store'
import type { WorkerContext } from './context'

export class DeliveryService {
  constructor(
    private readonly ctx: WorkerContext,
    private readonly feishu: FeishuClient
  ) {}

  async appendRecord(record: DeliveryRecord): Promise<void> {
    const { storage } = this.ctx.orca
    const current = parseHistory(await storage.get(STORAGE_KEYS.history))
    await storage.set(STORAGE_KEYS.history, appendHistory(current, record))
  }

  async appendReply(record: ReplyRecord): Promise<void> {
    const { storage } = this.ctx.orca
    const current = parseReplyHistory(await storage.get(STORAGE_KEYS.replyHistory))
    await storage.set(STORAGE_KEYS.replyHistory, appendReplyHistory(current, record))
    await this.ctx.broadcast()
  }

  /** Records a file in the outbox that could not be turned into a reminder. */
  async recordInvalidFile(filename: string, error: string): Promise<void> {
    await this.appendRecord({
      id: randomUUID(),
      timestamp: this.ctx.nowFn(),
      level: 'normal',
      title: this.ctx.t()('worker.invalidFile', { file: filename }),
      source: 'outbox',
      status: 'failed',
      error
    })
    await this.ctx.broadcast()
    this.ctx.log(`[outbox] Invalid file ${filename}: ${error}`)
  }

  async dispatchReminder(payload: ReminderPayload, source: DeliverySource): Promise<DeliveryRecord> {
    const { ctx } = this
    const t = ctx.t()
    const now = ctx.nowFn()
    const base = {
      id: randomUUID(),
      timestamp: now,
      level: payload.level,
      title: payload.title,
      source,
      ...(payload.dedupeKey ? { dedupeKey: payload.dedupeKey } : {})
    }

    if (payload.dedupeKey) {
      const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(STORAGE_KEYS.dedupe))
      if (isDeduped(dedupeMap, payload.dedupeKey, now)) {
        return this.finish({ ...base, status: 'deduped', error: t('worker.deduped') })
      }
    }

    const { creds } = await ctx.readCredentials()
    if (!creds) {
      return this.finish({ ...base, status: 'failed', error: t('worker.notConfigured') })
    }

    const { result, extra } = await this.send(creds, payload)
    const record: DeliveryRecord = {
      ...base,
      status: result.status,
      ...(result.messageId ? { messageId: result.messageId } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...extra
    }

    if (payload.dedupeKey && (result.status === 'sent' || result.status === 'partial')) {
      const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(STORAGE_KEYS.dedupe))
      await ctx.orca.storage.set(STORAGE_KEYS.dedupe, markDeduped(dedupeMap, payload.dedupeKey, now))
    }

    await this.finish(record)
    const where = record.route
      ? ` [route ${record.route}${record.fallback ? ' -> direct chat fallback' : record.urgentDm ? ' + direct urgent copy' : ''}]`
      : ''
    if (result.status === 'partial' || result.status === 'failed') {
      ctx.log(`[${source}] ${payload.level} "${payload.title}"${where} -> ${result.status}: ${result.error ?? ''}`)
      await ctx.notifyDesktop(result.error ?? t('worker.reminderFailed', { title: payload.title }))
    } else {
      ctx.log(`[${source}] ${payload.level} "${payload.title}"${where} -> sent (${result.messageId ?? ''})`)
      if (record.fallback) await ctx.notifyDesktop(t('route.notice.fallback', { route: record.route ?? '', reason: record.fallback }))
    }
    return record
  }

  /**
   * Delivers to the direct chat, or to the group of `payload.to`. A missing route or a group send
   * failure falls back to the direct chat with a note on the card. When the group card is posted
   * but Feishu cannot buzz the owner on it (not in that group, or the group does not allow it), a
   * direct copy carries the buzz. Buzzes always target only the owner and are never retried.
   */
  private async send(
    creds: FeishuCredentials,
    payload: ReminderPayload
  ): Promise<{ result: SendReminderResult; extra: Partial<DeliveryRecord> }> {
    const t = this.ctx.t()
    if (!payload.to) return { result: await this.feishu.sendReminder(creds, payload), extra: {} }

    const routeName = payload.to
    const route = findRoute(parseRoutes(await this.ctx.orca.storage.get(STORAGE_KEYS.routes)), routeName)
    const fallbackToDm = async (reason: string, firstError?: string) => {
      const notice = t('route.notice.fallback', { route: routeName, reason })
      const dm = await this.feishu.sendReminder(creds, payload, { notice })
      const error = dm.status === 'failed' && firstError ? `${firstError} / ${dm.error ?? ''}` : dm.error
      return {
        result: { ...dm, ...(error ? { error } : {}) },
        extra: { route: routeName, fallback: reason }
      }
    }
    if (!route) return fallbackToDm(t('route.reason.unknown', { route: routeName }))

    const group = await this.feishu.sendReminder(creds, payload, { chatId: route.chatId })
    if (group.status === 'failed') {
      return fallbackToDm(t('route.reason.groupFailed', { error: group.error ?? '' }), group.error)
    }
    const chatName = route.chatName || route.name
    // Buzz failures other than "cannot buzz you on this group message" (quota, network) are not
    // retried through a direct copy: a phone buzz must never be placed twice.
    if (group.status === 'sent' || !group.urgentUnreachable) {
      return { result: group, extra: { route: route.name, chatName } }
    }

    // The group card is posted but Feishu cannot buzz the owner on it: buzz a direct copy.
    const dm = await this.feishu.sendReminder(creds, payload, {
      notice: t('route.notice.urgent', { route: route.name })
    })
    const sent = dm.status === 'sent'
    return {
      result: {
        status: sent ? 'sent' : 'partial',
        ...(group.messageId ? { messageId: group.messageId } : {}),
        error: sent ? t('route.urgentViaDm', { error: group.error ?? '' }) : `${group.error ?? ''} / ${dm.error ?? ''}`
      },
      extra: { route: route.name, chatName, ...(dm.status !== 'failed' ? { urgentDm: true } : {}) }
    }
  }

  private async finish(record: DeliveryRecord): Promise<DeliveryRecord> {
    await this.appendRecord(record)
    await this.ctx.broadcast()
    return record
  }
}
