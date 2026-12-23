// Sends one reminder (with 24-hour dedupe) to the direct chat or to a route's group, and keeps the
// delivery and reply history that the panel's Records tab shows. Only titles, statuses and route
// names are stored, never message bodies.
import { randomUUID } from 'node:crypto'
import type { FeishuClient, FeishuCredentials, SendReminderResult } from '../feishu/client'
import { evaluateOutboxPolicy, formatTrustedFrom } from '../shared/outboxes'
import { findRoute, parseRoutes } from '../shared/routes'
import type { DeliveryRecord, DeliverySource, OutboxConfig, ReminderPayload, ReplyRecord } from '../shared/protocol'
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
  // Serializes read-modify-write storage updates across concurrent outbox watchers, panel tests and pollers.
  private storeChain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly ctx: WorkerContext,
    private readonly feishu: FeishuClient
  ) {}

  private withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.storeChain.then(fn, fn)
    this.storeChain = run.catch(() => undefined)
    return run
  }

  async appendRecord(record: DeliveryRecord): Promise<void> {
    await this.withStoreLock(async () => {
      const { storage } = this.ctx.orca
      const current = parseHistory(await storage.get(STORAGE_KEYS.history))
      await storage.set(STORAGE_KEYS.history, appendHistory(current, record))
    })
  }

  async appendReply(record: ReplyRecord): Promise<void> {
    await this.withStoreLock(async () => {
      const { storage } = this.ctx.orca
      const current = parseReplyHistory(await storage.get(STORAGE_KEYS.replyHistory))
      await storage.set(STORAGE_KEYS.replyHistory, appendReplyHistory(current, record))
    })
    await this.ctx.broadcast()
  }

  /** Records a file in the outbox that could not be turned into a reminder. */
  async recordInvalidFile(
    filename: string,
    error: string,
    outbox?: Pick<OutboxConfig, 'id' | 'label'>
  ): Promise<void> {
    const label = outbox ? outbox.label.trim() || outbox.id : undefined
    await this.appendRecord({
      id: randomUUID(),
      timestamp: this.ctx.nowFn(),
      level: 'normal',
      title: this.ctx.t()('worker.invalidFile', { file: filename }),
      source: 'outbox',
      status: 'failed',
      error,
      ...(outbox ? { outboxId: outbox.id, outboxLabel: label } : { legacyOutbox: true })
    })
    await this.ctx.broadcast()
    const tag = outbox ? ` (${outbox.id})` : ''
    this.ctx.log(`[outbox]${tag} Invalid file ${filename}: ${error}`)
  }

  async dispatchReminder(
    payload: ReminderPayload,
    source: DeliverySource,
    outbox?: OutboxConfig
  ): Promise<DeliveryRecord> {
    const { ctx } = this
    const t = ctx.t()
    const now = ctx.nowFn()
    const outboxLabel = outbox ? outbox.label.trim() || outbox.id : undefined
    const identity: Partial<DeliveryRecord> = {
      ...(outbox
        ? { outboxId: outbox.id, outboxLabel }
        : source === 'outbox'
          ? { legacyOutbox: true }
          : {}),
      ...(payload.category ? { category: payload.category } : {})
    }

    let effectivePayload = payload
    let downgradedFrom = undefined as DeliveryRecord['downgradedFrom']
    let canFallbackToDm = true

    if (outbox) {
      const decision = evaluateOutboxPolicy(outbox, payload)
      if (!decision.allowed) {
        const error = t(decision.reasonKey, decision.reasonParams)
        const record: DeliveryRecord = {
          id: randomUUID(),
          timestamp: now,
          level: payload.level,
          title: payload.title,
          source,
          status: 'rejected',
          error,
          ...(payload.dedupeKey ? { dedupeKey: payload.dedupeKey } : {}),
          ...(payload.to ? { route: payload.to } : {}),
          ...identity
        }
        await this.finish(record)
        ctx.log(`[${source}] (${outbox.id}) rejected "${payload.title}": ${error}`)
        await ctx.notifyDesktop(error)
        return record
      }
      downgradedFrom = decision.downgradedFrom
      canFallbackToDm = decision.canFallbackToDm
      effectivePayload = {
        ...payload,
        level: decision.level,
        from: formatTrustedFrom(outbox, payload.from)
      }
    }

    const base = {
      id: randomUUID(),
      timestamp: now,
      level: effectivePayload.level,
      title: effectivePayload.title,
      source,
      ...(effectivePayload.dedupeKey ? { dedupeKey: effectivePayload.dedupeKey } : {}),
      ...identity,
      ...(downgradedFrom ? { downgradedFrom } : {})
    }

    const dedupeStoreKey = outbox ? STORAGE_KEYS.outboxDedupe : STORAGE_KEYS.dedupe
    const storageDedupeKey = effectivePayload.dedupeKey
      ? outbox
        ? `${outbox.id}:${effectivePayload.dedupeKey}`
        : effectivePayload.dedupeKey
      : undefined

    if (storageDedupeKey) {
      const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(dedupeStoreKey))
      if (isDeduped(dedupeMap, storageDedupeKey, now)) {
        return this.finish({ ...base, status: 'deduped', error: t('worker.deduped') })
      }
    }

    const { creds } = await ctx.readCredentials()
    if (!creds) {
      return this.finish({ ...base, status: 'failed', error: t('worker.notConfigured') })
    }

    const downgradeNotice = downgradedFrom
      ? t('outbox.downgradedNotice', { from: t(`level.${downgradedFrom}`), to: t(`level.${effectivePayload.level}`) })
      : undefined
    const { result, extra } = await this.send(creds, effectivePayload, { canFallbackToDm, downgradeNotice })
    const record: DeliveryRecord = {
      ...base,
      status: result.status,
      ...(result.messageId ? { messageId: result.messageId } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...extra
    }

    if (storageDedupeKey && (result.status === 'sent' || result.status === 'partial')) {
      await this.withStoreLock(async () => {
        const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(dedupeStoreKey))
        await ctx.orca.storage.set(dedupeStoreKey, markDeduped(dedupeMap, storageDedupeKey, now))
      })
    }

    await this.finish(record)
    const where = record.route
      ? ` [route ${record.route}${record.fallback ? ' -> direct chat fallback' : record.urgentDm ? ' + direct urgent copy' : ''}]`
      : ''
    const senderTag = outbox ? ` (${outbox.id})` : ''
    const downTag = downgradedFrom ? ` [downgraded from ${downgradedFrom} to ${effectivePayload.level}]` : ''
    if (result.status === 'partial' || result.status === 'failed') {
      ctx.log(`[${source}]${senderTag} ${effectivePayload.level} "${effectivePayload.title}"${where}${downTag} -> ${result.status}: ${result.error ?? ''}`)
      await ctx.notifyDesktop(result.error ?? t('worker.reminderFailed', { title: effectivePayload.title }))
    } else {
      ctx.log(`[${source}]${senderTag} ${effectivePayload.level} "${effectivePayload.title}"${where}${downTag} -> sent (${result.messageId ?? ''})`)
      if (record.fallback) await ctx.notifyDesktop(t('route.notice.fallback', { route: record.route ?? '', reason: record.fallback }))
    }
    return record
  }

  /**
   * Delivers to the direct chat, or to the group of `payload.to`. A missing route or a group send
   * failure falls back to the direct chat with a note on the card, unless `canFallbackToDm` is
   * false for a restricted outbox. When the group card is posted but Feishu cannot buzz the owner
   * on it (not in that group, or the group does not allow it), a direct copy carries the buzz
   * (when `canFallbackToDm` allows it). Buzzes always target only the owner and are never retried.
   */
  private async send(
    creds: FeishuCredentials,
    payload: ReminderPayload,
    policy: { canFallbackToDm: boolean; downgradeNotice?: string }
  ): Promise<{ result: SendReminderResult; extra: Partial<DeliveryRecord> }> {
    const t = this.ctx.t()
    const joinNotice = (...parts: (string | undefined)[]): string | undefined => {
      const text = parts.map((p) => p?.trim() ?? '').filter(Boolean).join('\n')
      return text || undefined
    }
    if (!payload.to) {
      const notice = joinNotice(policy.downgradeNotice)
      return {
        result: await this.feishu.sendReminder(creds, payload, notice ? { notice } : {}),
        extra: {}
      }
    }

    const routeName = payload.to
    const route = findRoute(parseRoutes(await this.ctx.orca.storage.get(STORAGE_KEYS.routes)), routeName)
    const fallbackToDm = async (reason: string, firstError?: string) => {
      if (!policy.canFallbackToDm) {
        const error = t('outbox.reject.fallbackDenied', { route: routeName, reason })
        return {
          result: { status: 'failed' as const, error: firstError ? `${firstError} / ${error}` : error },
          extra: { route: routeName, fallbackDenied: true }
        }
      }
      const notice = joinNotice(t('route.notice.fallback', { route: routeName, reason }), policy.downgradeNotice)
      const dm = await this.feishu.sendReminder(creds, payload, { notice })
      const error = dm.status === 'failed' && firstError ? `${firstError} / ${dm.error ?? ''}` : dm.error
      return {
        result: { ...dm, ...(error ? { error } : {}) },
        extra: { route: routeName, fallback: reason }
      }
    }
    if (!route) return fallbackToDm(t('route.reason.unknown', { route: routeName }))

    const groupNotice = joinNotice(policy.downgradeNotice)
    const group = await this.feishu.sendReminder(creds, payload, {
      chatId: route.chatId,
      ...(groupNotice ? { notice: groupNotice } : {})
    })
    if (group.status === 'failed') {
      return fallbackToDm(t('route.reason.groupFailed', { error: group.error ?? '' }), group.error)
    }
    const chatName = route.chatName || route.name
    // Buzz failures other than "cannot buzz you on this group message" (quota, network) are not
    // retried through a direct copy: a phone buzz must never be placed twice.
    if (group.status === 'sent' || !group.urgentUnreachable) {
      return { result: group, extra: { route: route.name, chatName } }
    }

    if (!policy.canFallbackToDm) {
      return {
        result: {
          status: 'partial',
          ...(group.messageId ? { messageId: group.messageId } : {}),
          error: `${group.error ?? ''} / ${t('outbox.reject.urgentDmDenied')}`
        },
        extra: { route: route.name, chatName }
      }
    }

    // The group card is posted but Feishu cannot buzz the owner on it: buzz a direct copy.
    const dm = await this.feishu.sendReminder(creds, payload, {
      notice: joinNotice(t('route.notice.urgent', { route: route.name }), policy.downgradeNotice)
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
