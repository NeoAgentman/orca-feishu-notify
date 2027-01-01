// Polls the selected Orca bots for Needs you items, sends one interactive card per new item
// (deduplicated per item and set of unanswered asks), and updates open tracked cards in place
// once their item is handled in Orca, replaced by a newer question, or deleted. While the owner is
// active at the computer (see presence.ts), a new card is held back until they step away or the longest hold ends.
import { randomUUID } from 'node:crypto'
import type { FeishuClient, FeishuCredentials } from '../feishu/client'
import type { DeliveryRecord, ReplyRecord } from '../shared/protocol'
import {
  STORAGE_KEYS,
  findTrackedCard,
  isCardClosed,
  isDeduped,
  markCardClosed,
  markDeduped,
  parseCardMap,
  parseDedupeMap,
  parseReplyHistory,
  recordCardUpdateFailure,
  upsertTrackedCard,
  type TrackedNeedsYouCard
} from '../store/store'
import type { WorkerContext } from '../worker/context'
import { errorMessage } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import {
  buildClosedNeedsYouCard,
  buildNeedsYouCard,
  buildNeedsYouDedupeKey,
  needsYouTitle,
  type ClosedCardParams
} from './cards'
import {
  extractOwnerAnswer,
  fetchItemDetail,
  fetchNeedsYouItems,
  groupRound,
  isNeedsYouStatus,
  type ExecOrcaFn,
  type OrcaItemDetail
} from './orca-cli'
import { unknownPresence, type Presence, type PresenceProbe } from './presence'
import { NeedsYouGroups } from './group-cards'
import { roundTime } from './target'

/** Tracked cards older than 30 days stop being checked and are closed without updating Feishu. */
export const TRACKED_CARD_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** Consecutive Feishu updateCard failures before giving up on a tracked card. */
export const MAX_CARD_UPDATE_FAILURES = 5

type ItemShowResult =
  | { status: 'ok'; detail: OrcaItemDetail }
  | { status: 'not_found' }
  | { status: 'error'; error: string }

function wasRepliedInHistory(
  card: TrackedNeedsYouCard,
  allCards: readonly TrackedNeedsYouCard[],
  replyHistory: readonly ReplyRecord[]
): boolean {
  const repliedForItem = replyHistory.filter(
    (r) => r.status === 'replied' && r.itemNumber === card.itemNumber
  )
  if (repliedForItem.length === 0) return false

  if (card.askEventIds.length > 0) {
    return repliedForItem.some(
      (r) => typeof r.askEventId === 'string' && card.askEventIds.includes(r.askEventId)
    )
  }

  if (card.createdAt <= 0) return false
  let nextCreatedAt = Number.POSITIVE_INFINITY
  for (const other of allCards) {
    if (other.messageId === card.messageId || other.itemNumber !== card.itemNumber) continue
    if (other.createdAt > card.createdAt && other.createdAt < nextCreatedAt) {
      nextCreatedAt = other.createdAt
    }
  }
  return repliedForItem.some((r) => r.timestamp >= card.createdAt && r.timestamp < nextCreatedAt)
}

function evaluateTrackedCard(
  card: TrackedNeedsYouCard,
  result: ItemShowResult
): ClosedCardParams | null {
  if (result.status === 'error') return null
  if (result.status === 'not_found') {
    return {
      reason: 'not_found',
      botName: card.botName,
      itemNumber: card.itemNumber,
      title: card.title
    }
  }
  const { detail } = result
  const title = detail.item.title || card.title
  if (!isNeedsYouStatus(detail.item.status)) {
    const answer = extractOwnerAnswer(detail.events, card.askEventIds, card.needsYouEventId)
    return {
      reason: 'handled_in_orca',
      botName: card.botName,
      itemNumber: card.itemNumber,
      title,
      status: detail.item.status,
      ...(answer ? { answer } : {})
    }
  }

  if (card.askEventIds.length > 0) {
    const stillOpen = detail.pendingAsks.some((a) => card.askEventIds.includes(a.askEventId))
    if (stillOpen) return null
    const answer = extractOwnerAnswer(detail.events, card.askEventIds, card.needsYouEventId)
    return {
      reason: 'superseded',
      botName: card.botName,
      itemNumber: card.itemNumber,
      title,
      ...(answer ? { answer } : {})
    }
  }

  if (card.needsYouEventId && detail.needsYouEventId && card.needsYouEventId !== detail.needsYouEventId) {
    const answer = extractOwnerAnswer(detail.events, card.askEventIds, card.needsYouEventId)
    return {
      reason: 'superseded',
      botName: card.botName,
      itemNumber: card.itemNumber,
      title,
      ...(answer ? { answer } : {})
    }
  }

  return null
}

export class NeedsYouPoller {
  readonly groups: NeedsYouGroups
  private polling: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  /** Last poll error, shown in the panel until the next successful poll. */
  lastError: string | undefined
  /** When each held card (by dedupe key) was first seen; in memory only. */
  private readonly heldSince = new Map<string, number>()
  /** Set by `flushHeld`: send held cards now, whatever the presence check says. */
  private ignoreHold = false

  constructor(
    private readonly ctx: WorkerContext,
    private readonly feishu: FeishuClient,
    private readonly deliveries: DeliveryService,
    private readonly execOrca: ExecOrcaFn,
    private readonly readSelectedBots: () => Promise<string[]>,
    private readonly presence: PresenceProbe = unknownPresence
  ) {
    this.groups = new NeedsYouGroups(ctx, feishu, deliveries, execOrca, readSelectedBots)
  }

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

  /**
   * Sends the cards being held, ignoring the presence check. Called before the worker stops: once
   * stopped nothing polls until Orca starts it again, so a held card would otherwise wait too long.
   */
  async flushHeld(): Promise<void> {
    if (this.heldSince.size === 0) return
    await this.polling
    if (this.ctx.isDisposed() || this.heldSince.size === 0) return
    this.ignoreHold = true
    try {
      await this.poll()
    } finally {
      this.ignoreHold = false
    }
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
      const [settings, selectedBots, { creds }] = await Promise.all([
        ctx.readSettings(),
        this.readSelectedBots(),
        ctx.readCredentials()
      ])
      if (!settings.needsYouEnabled || !creds) return
      const holdEnabled = settings.needsYouHoldWhenActive === true && !this.ignoreHold
      const holdMaxMs = (settings.needsYouHoldMaxMinutes ?? 0) * 60_000
      const idleThresholdSeconds = (settings.needsYouActiveIdleMinutes ?? 0) * 60
      let presence: Presence | null = null
      const readPresence = async (): Promise<Presence> => {
        presence ??= await this.presence(idleThresholdSeconds)
        return presence
      }
      const seenKeys = new Set<string>()
      let allBotsListed = true

      const previousError = this.lastError
      this.lastError = undefined
      const itemDetailCache = new Map<number, ItemShowResult>()
      const sentThisPoll = new Set<string>()

      const loadItemDetail = async (itemNumber: number): Promise<ItemShowResult> => {
        const cached = itemDetailCache.get(itemNumber)
        if (cached) return cached
        try {
          const detail = await fetchItemDetail(itemNumber, this.execOrca)
          const res: ItemShowResult = detail ? { status: 'ok', detail } : { status: 'not_found' }
          itemDetailCache.set(itemNumber, res)
          return res
        } catch (err) {
          const msg = errorMessage(err)
          ctx.log(`[needs-you] item show #${itemNumber} failed: ${msg}`)
          const res: ItemShowResult = { status: 'error', error: msg }
          itemDetailCache.set(itemNumber, res)
          return res
        }
      }

      for (const botName of selectedBots) {
        let items
        try {
          items = await fetchNeedsYouItems(botName, this.execOrca)
        } catch (err) {
          const msg = errorMessage(err)
          allBotsListed = false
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
            const shown = await loadItemDetail(listItem.number)
            if (shown.status === 'ok') detail = shown.detail
          }
          const target = await this.groups.target.read(creds)
          const round = target.group && detail ? groupRound(detail) : undefined
          if (target.group) {
            if (target.group.paused) continue
            if (!detail || typeof listItem.number !== 'number' || !Number.isSafeInteger(listItem.number) || !listItem.uid.trim() ||
                detail.item.uid !== listItem.uid || detail.item.number !== listItem.number) {
              this.lastError = ctx.t()('group.missingIdentity')
              continue
            }
            if (!round) this.lastError = ctx.t()('group.checkOrca', { n: listItem.number })
            if (!round || !await this.groups.target.allows(botName, round.at, target.since)) continue
          } else if (target.since) {
            if (!detail || !roundTime(detail)) {
              this.lastError = ctx.t()('group.missingRound')
              continue
            }
            if (roundTime(detail) <= target.since || !isNeedsYouStatus(detail.item.status)) continue
          }
          const item = detail?.item ?? listItem
          const pendingAsks = round?.asks ?? detail?.pendingAsks ?? []
          const dedupeKey = buildNeedsYouDedupeKey(botName, item, pendingAsks, round ? round.entryId : detail?.needsYouEventId)

          const dedupeMap = parseDedupeMap(await ctx.orca.storage.get(STORAGE_KEYS.dedupe))
          if (isDeduped(dedupeMap, dedupeKey, ctx.nowFn())) continue
          seenKeys.add(dedupeKey)

          const hold = async () => {
            if (!holdEnabled) return false
            const seenAt = ctx.nowFn()
            const firstSeen = this.heldSince.get(dedupeKey) ?? seenAt
            if (seenAt - firstSeen < holdMaxMs && (await readPresence()).status === 'present') {
              if (!this.heldSince.has(dedupeKey)) {
                this.heldSince.set(dedupeKey, firstSeen)
                ctx.log(`[needs-you] Holding card for ${botName} #${item.number ?? '?'}: owner is active`)
              }
              return true
            }
            return false
          }

          if (target.group && detail && typeof detail.item.number === 'number') {
            const number = detail.item.number
            try {
              await this.groups.deliver(target.group, creds, detail, botName, hold, async () => {
                itemDetailCache.delete(number)
                const fresh = await loadItemDetail(number)
                if (fresh.status !== 'ok') return null
                this.heldSince.delete(dedupeKey)
                return fresh.detail
              })
            } catch (err) {
              this.lastError = errorMessage(err)
              await ctx.broadcast()
            }
            continue
          }
          if (await hold()) continue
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
            botName,
            status: result.status,
            ...(result.messageId ? { messageId: result.messageId } : {}),
            ...(result.error ? { error: result.error } : {}),
            dedupeKey
          }

          if (result.status === 'sent' && result.messageId) {
            this.heldSince.delete(dedupeKey)
            sentThisPoll.add(result.messageId)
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
                  createdAt: now,
                  ...(detail?.needsYouEventId ? { needsYouEventId: detail.needsYouEventId } : {})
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

      // Forget held cards whose item left Needs you (or got a new question) before being sent.
      if (allBotsListed) {
        for (const key of this.heldSince.keys()) {
          if (!seenKeys.has(key)) this.heldSince.delete(key)
        }
      }

      if (!ctx.isDisposed()) {
        await this.groups.reconcile(async number => {
          const result = await loadItemDetail(number)
          return result.status === 'ok' ? result.detail : result.status === 'not_found' ? null : undefined
        })
        await this.reconcileTrackedCards(creds, loadItemDetail, sentThisPoll)
        if (this.lastError !== previousError) await ctx.broadcast()
      }
    } catch (err) {
      this.lastError = errorMessage(err)
      ctx.log(`[needs-you] Poll error: ${this.lastError}`)
      await ctx.broadcast()
    }
  }

  private async reconcileTrackedCards(
    creds: FeishuCredentials,
    loadItemDetail: (itemNumber: number) => Promise<ItemShowResult>,
    sentThisPoll: ReadonlySet<string>
  ): Promise<void> {
    const { ctx } = this
    const [rawCards, rawReplyHistory] = await Promise.all([
      ctx.orca.storage.get(STORAGE_KEYS.cardMap),
      ctx.orca.storage.get(STORAGE_KEYS.replyHistory)
    ])
    const initialCards = parseCardMap(rawCards)
    const openCards = initialCards.filter((card) => !isCardClosed(card) && !sentThisPoll.has(card.messageId))
    if (openCards.length === 0) return
    const replyHistory = parseReplyHistory(rawReplyHistory)

    for (const card of openCards) {
      if (ctx.isDisposed()) return
      const now = ctx.nowFn()
      if (wasRepliedInHistory(card, initialCards, replyHistory)) {
        const latestMap = parseCardMap(await ctx.orca.storage.get(STORAGE_KEYS.cardMap))
        const latest = findTrackedCard(latestMap, card.messageId)
        if (latest && !isCardClosed(latest)) {
          await ctx.orca.storage.set(STORAGE_KEYS.cardMap, markCardClosed(latestMap, card.messageId, 'replied', now))
          ctx.log(`[needs-you] Marked legacy card for #${card.itemNumber} (${card.messageId}) as replied from history`)
        }
        continue
      }
      if (card.createdAt > 0 && now - card.createdAt > TRACKED_CARD_MAX_AGE_MS) {
        const latestMap = parseCardMap(await ctx.orca.storage.get(STORAGE_KEYS.cardMap))
        const latest = findTrackedCard(latestMap, card.messageId)
        if (latest && !isCardClosed(latest)) {
          await ctx.orca.storage.set(STORAGE_KEYS.cardMap, markCardClosed(latestMap, card.messageId, 'expired', now))
          ctx.log(`[needs-you] Stopped tracking expired card for #${card.itemNumber} (${card.messageId})`)
        }
        continue
      }

      const shown = await loadItemDetail(card.itemNumber)
      const closedParams = evaluateTrackedCard(card, shown)
      if (!closedParams) continue

      const preMap = parseCardMap(await ctx.orca.storage.get(STORAGE_KEYS.cardMap))
      const preCard = findTrackedCard(preMap, card.messageId)
      if (!preCard || isCardClosed(preCard)) continue

      const replacement = buildClosedNeedsYouCard(closedParams, ctx.t())
      const upd = await this.feishu.updateCard(creds, card.messageId, replacement)
      const finishNow = ctx.nowFn()

      const postMap = parseCardMap(await ctx.orca.storage.get(STORAGE_KEYS.cardMap))
      const postCard = findTrackedCard(postMap, card.messageId)
      if (!postCard || isCardClosed(postCard)) continue

      if (upd.ok) {
        await ctx.orca.storage.set(
          STORAGE_KEYS.cardMap,
          markCardClosed(postMap, card.messageId, closedParams.reason, finishNow)
        )
        ctx.log(`[needs-you] Updated card for #${card.itemNumber} (${card.messageId}): ${closedParams.reason}`)
      } else {
        const { list, failures, gaveUp } = recordCardUpdateFailure(
          postMap,
          card.messageId,
          MAX_CARD_UPDATE_FAILURES,
          finishNow
        )
        await ctx.orca.storage.set(STORAGE_KEYS.cardMap, list)
        if (gaveUp) {
          ctx.log(
            `[needs-you] Gave up updating card for #${card.itemNumber} (${card.messageId}) after ${failures} failures: ${upd.error ?? ''}`
          )
        } else {
          ctx.log(
            `[needs-you] Failed to update card for #${card.itemNumber} (${card.messageId}) (attempt ${failures}/${MAX_CARD_UPDATE_FAILURES}): ${upd.error ?? ''}`
          )
        }
      }
    }
  }
}
