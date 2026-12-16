// Polls the selected Orca bots for Needs you items and sends one interactive card per new item
// (deduplicated per item and set of unanswered asks). Sent cards are tracked so that button
// clicks and quoted replies from Feishu can be matched back to the item.
import { randomUUID } from 'node:crypto'
import type { FeishuClient } from '../feishu/client'
import type { DeliveryRecord } from '../shared/protocol'
import {
  STORAGE_KEYS,
  isDeduped,
  markDeduped,
  parseCardMap,
  parseDedupeMap,
  upsertTrackedCard
} from '../store/store'
import type { WorkerContext } from '../worker/context'
import { errorMessage } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import { buildNeedsYouCard, buildNeedsYouDedupeKey, needsYouTitle } from './cards'
import { fetchItemDetail, fetchNeedsYouItems, type ExecOrcaFn, type OrcaItemDetail } from './orca-cli'

export class NeedsYouPoller {
  private polling: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  /** Last poll error, shown in the panel until the next successful poll. */
  lastError: string | undefined

  constructor(
    private readonly ctx: WorkerContext,
    private readonly feishu: FeishuClient,
    private readonly deliveries: DeliveryService,
    private readonly execOrca: ExecOrcaFn,
    private readonly readSelectedBots: () => Promise<string[]>
  ) {}

  /** (Re)starts the periodic poll; `intervalSeconds <= 0` only stops it. */
  restartTimer(intervalSeconds: number): void {
    this.stopTimer()
    if (intervalSeconds <= 0) return
    this.timer = setInterval(() => {
      void this.poll()
    }, intervalSeconds * 1000)
    this.timer.unref?.()
  }

  stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Resolves once the poll in progress (if any) has finished. */
  async idle(): Promise<void> {
    await this.polling
  }

  async poll(): Promise<void> {
    if (this.polling || this.ctx.isDisposed()) return
    this.polling = this.pollOnce().finally(() => {
      this.polling = null
    })
    await this.polling
  }

  private async pollOnce(): Promise<void> {
    const { ctx } = this
    try {
      const [{ needsYouEnabled }, selectedBots, { creds }] = await Promise.all([
        ctx.readSettings(),
        this.readSelectedBots(),
        ctx.readCredentials()
      ])
      if (!needsYouEnabled || selectedBots.length === 0 || !creds) return

      this.lastError = undefined
      for (const botName of selectedBots) {
        let items
        try {
          items = await fetchNeedsYouItems(botName, this.execOrca)
        } catch (err) {
          const msg = errorMessage(err)
          this.lastError = `${botName}: ${msg}`
          ctx.log(`[needs-you] Poll error for ${botName}: ${msg}`)
          await ctx.broadcast()
          continue
        }

        for (const listItem of items) {
          // Shutting down: send no new card. The card being sent is still recorded as sent
          // (dedupe and card map) before the worker stops, so a restart does not send it again.
          if (ctx.isDisposed()) return
          let detail: OrcaItemDetail | null = null
          if (typeof listItem.number === 'number' && listItem.number > 0) {
            try {
              detail = await fetchItemDetail(listItem.number, this.execOrca)
            } catch (err) {
              ctx.log(`[needs-you] item show #${listItem.number} failed: ${errorMessage(err)}`)
            }
          }
          const item = detail?.item ?? listItem
          const pendingAsks = detail?.pendingAsks ?? []
          const dedupeKey = buildNeedsYouDedupeKey(botName, item, pendingAsks, detail?.needsYouEventId)

          const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(STORAGE_KEYS.dedupe))
          if (isDeduped(dedupeMap, dedupeKey, ctx.nowFn())) continue

          const t = ctx.t()
          const card = buildNeedsYouCard(botName, item, pendingAsks, t, detail?.needsYouComment)
          const result = await this.feishu.sendCard(creds, card)
          const now = ctx.nowFn()

          const record: DeliveryRecord = {
            id: randomUUID(),
            timestamp: now,
            level: 'normal',
            title: needsYouTitle(botName, item, t),
            source: 'needs-you',
            status: result.status,
            ...(result.messageId ? { messageId: result.messageId } : {}),
            ...(result.error ? { error: result.error } : {}),
            dedupeKey
          }

          if (result.status === 'sent' && result.messageId) {
            await ctx.orca.storage.set(STORAGE_KEYS.dedupe, markDeduped(dedupeMap, dedupeKey, now))
            if (typeof item.number === 'number' && item.number > 0) {
              const existingMap = parseCardMap(await ctx.orca.storage.get(STORAGE_KEYS.cardMap))
              await ctx.orca.storage.set(
                STORAGE_KEYS.cardMap,
                upsertTrackedCard(existingMap, {
                  messageId: result.messageId,
                  itemNumber: item.number,
                  botName,
                  title: item.title,
                  askEventIds: pendingAsks.map((a) => a.askEventId),
                  createdAt: now
                })
              )
            }
            ctx.log(`[needs-you] Sent interactive card for ${botName} #${item.number ?? '?'} (${result.messageId})`)
          } else {
            ctx.log(`[needs-you] Failed to send card for ${botName} #${item.number ?? '?'}: ${result.error ?? ''}`)
          }

          await this.deliveries.appendRecord(record)
          await ctx.broadcast()
        }
      }
    } catch (err) {
      this.lastError = errorMessage(err)
      ctx.log(`[needs-you] Poll error: ${this.lastError}`)
      await ctx.broadcast()
    }
  }
}
