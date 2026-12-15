// Sends one reminder (with 24-hour dedupe) and keeps the delivery and reply history that the
// panel's Records tab shows. Only titles and statuses are stored, never message bodies.
import { randomUUID } from 'node:crypto'
import type { FeishuClient } from '../feishu/client'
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

    const result = await this.feishu.sendReminder(creds, payload)
    const record: DeliveryRecord = {
      ...base,
      status: result.status,
      ...(result.messageId ? { messageId: result.messageId } : {}),
      ...(result.error ? { error: result.error } : {})
    }

    if (payload.dedupeKey && (result.status === 'sent' || result.status === 'partial')) {
      const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(STORAGE_KEYS.dedupe))
      await ctx.orca.storage.set(STORAGE_KEYS.dedupe, markDeduped(dedupeMap, payload.dedupeKey, now))
    }

    await this.finish(record)
    if (result.status === 'partial' || result.status === 'failed') {
      ctx.log(`[${source}] ${payload.level} "${payload.title}" -> ${result.status}: ${result.error ?? ''}`)
      await ctx.notifyDesktop(result.error ?? t('worker.reminderFailed', { title: payload.title }))
    } else {
      ctx.log(`[${source}] ${payload.level} "${payload.title}" -> sent (${result.messageId ?? ''})`)
    }
    return record
  }

  private async finish(record: DeliveryRecord): Promise<DeliveryRecord> {
    await this.appendRecord(record)
    await this.ctx.broadcast()
    return record
  }
}
