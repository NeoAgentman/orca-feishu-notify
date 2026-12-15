// Secure Needs-you reply handler for Feishu card button callbacks (card.action.trigger)
// and quoted DM text replies (im.message.receive_v1).
//
// Security invariants:
// 1. Only accepts events from the configured owner's `recipientOpenId`; all others are ignored & logged without message text.
// 2. Button `value` carries ONLY { kind, itemNumber, askEventId, optionIndex }; answer text is always re-fetched via `orca bot item show`.
// 3. Re-validates item status === needs_you, owner matches configured bot, and askEventId is still unanswered.
// 4. Quoted text replies are accepted ONLY when replying to a tracked Needs-you card message_id (no free-form chat or other commands).
// 5. Synchronous idempotency gate prevents duplicate write-backs on rapid double clicks.
import { randomUUID } from 'node:crypto'
import type { ReplyRecord } from './protocol'
import type { FeishuEventEnvelope } from './feishu-ws'
import {
  CARD_ACTION_KIND,
  buildAnsweredCard,
  fetchItemDetail,
  isNeedsYouStatus,
  sendItemAnswerToOrca,
  type ExecOrcaFn,
  type OrcaPendingAsk
} from './needs-you'
import type { TrackedNeedsYouCard } from './store'

export interface ReplyHandlerDeps {
  getRecipientOpenId: () => Promise<string>
  getSelectedBots: () => Promise<string[]>
  findTrackedCard: (messageId: string) => Promise<TrackedNeedsYouCard | undefined>
  updateCard: (messageId: string, card: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>
  recordReply: (record: ReplyRecord) => Promise<void>
  execOrca: ExecOrcaFn
  nowFn?: () => number
  log?: (message: string) => void
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function parseQuotedTextContent(rawContent: unknown): string {
  if (typeof rawContent !== 'string' || !rawContent.trim()) return ''
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>
    if (typeof parsed.text === 'string') {
      return parsed.text.replace(/@_user_\d+/g, '').trim()
    }
  } catch {
    // Non-JSON content
  }
  return ''
}

export class NeedsYouReplyHandler {
  private readonly inFlight = new Set<string>()
  private readonly answered = new Set<string>()
  private readonly nowFn: () => number

  constructor(private readonly deps: ReplyHandlerDeps) {
    this.nowFn = deps.nowFn ?? Date.now
  }

  async handleEvent(envelope: FeishuEventEnvelope): Promise<Record<string, unknown> | void> {
    const eventType = envelope.header?.event_type
    const event = envelope.event
    if (!event || !isRecord(event)) return

    if (eventType === 'card.action.trigger') {
      return this.handleCardAction(event)
    }
    if (eventType === 'im.message.receive_v1') {
      await this.handleDmMessage(event)
    }
  }

  private async handleCardAction(event: Record<string, unknown>): Promise<Record<string, unknown>> {
    const operator = isRecord(event.operator) ? event.operator : undefined
    const operatorOpenId = typeof operator?.open_id === 'string' ? operator.open_id.trim() : ''
    const recipientOpenId = (await this.deps.getRecipientOpenId()).trim()

    const action = isRecord(event.action) ? event.action : undefined
    const value = isRecord(action?.value) ? action.value : undefined
    if (!value || value.kind !== CARD_ACTION_KIND) {
      return { toast: { type: 'info', content: '忽略非本插件卡片操作。' } }
    }

    if (!recipientOpenId || operatorOpenId !== recipientOpenId) {
      this.deps.log?.('[reply] Ignored card action from unauthorized open_id')
      return { toast: { type: 'error', content: '无权操作此卡片。' } }
    }

    const itemNumber = Number(value.itemNumber)
    const optionIndex = Number(value.optionIndex)
    const askEventId = typeof value.askEventId === 'string' ? value.askEventId.trim() : ''
    const botName = typeof value.botName === 'string' ? value.botName.trim() : ''
    const context = isRecord(event.context) ? event.context : undefined
    const cardMessageId =
      typeof context?.open_message_id === 'string' ? context.open_message_id.trim() : ''

    if (
      !Number.isInteger(itemNumber) ||
      itemNumber <= 0 ||
      !Number.isInteger(optionIndex) ||
      optionIndex < 0 ||
      !askEventId
    ) {
      return { toast: { type: 'error', content: '卡片参数无效。' } }
    }

    return this.executeAnswer({
      source: 'button',
      botName,
      itemNumber,
      askEventId,
      optionIndex,
      cardMessageId
    })
  }

  private async handleDmMessage(event: Record<string, unknown>): Promise<void> {
    const sender = isRecord(event.sender) ? event.sender : undefined
    const senderId = isRecord(sender?.sender_id) ? sender.sender_id : undefined
    const senderOpenId = typeof senderId?.open_id === 'string' ? senderId.open_id.trim() : ''
    const recipientOpenId = (await this.deps.getRecipientOpenId()).trim()

    const message = isRecord(event.message) ? event.message : undefined
    if (!message) return

    // Only p2p DM messages are considered; ignore group chats silently.
    if (message.chat_type !== 'p2p') return

    // Security: strictly allow only the owner's open_id; never log message text.
    if (!recipientOpenId || senderOpenId !== recipientOpenId) {
      this.deps.log?.('[reply] Ignored DM message from unauthorized open_id')
      return
    }

    // Must quote-reply a tracked Needs-you card sent by this plugin; no free-form chat allowed.
    const parentId = typeof message.parent_id === 'string' ? message.parent_id.trim() : ''
    const rootId = typeof message.root_id === 'string' ? message.root_id.trim() : ''
    const tracked =
      (parentId ? await this.deps.findTrackedCard(parentId) : undefined) ??
      (rootId ? await this.deps.findTrackedCard(rootId) : undefined)
    if (!tracked) {
      return
    }

    if (message.message_type !== 'text') {
      this.deps.log?.(`[reply] Ignored non-text quoted reply for item #${tracked.itemNumber}`)
      return
    }

    const rawText = parseQuotedTextContent(message.content)
    if (!rawText) return

    await this.executeAnswer({
      source: 'quote',
      botName: tracked.botName,
      itemNumber: tracked.itemNumber,
      trackedAskIds: tracked.askEventIds,
      rawText,
      cardMessageId: tracked.messageId
    })
  }

  private async executeAnswer(
    input:
      | {
          source: 'button'
          botName: string
          itemNumber: number
          askEventId: string
          optionIndex: number
          cardMessageId: string
        }
      | {
          source: 'quote'
          botName: string
          itemNumber: number
          trackedAskIds: string[]
          rawText: string
          cardMessageId: string
        }
  ): Promise<Record<string, unknown>> {
    const selectedBots = await this.deps.getSelectedBots()
    const isBotAllowed = (name: string) =>
      selectedBots.some((b) => b.trim().toLowerCase() === name.trim().toLowerCase())

    if (input.botName && !isBotAllowed(input.botName)) {
      this.deps.log?.(
        `[reply] Rejected item #${input.itemNumber}: bot "${input.botName}" is not in selectedBots`
      )
      return { toast: { type: 'error', content: `Bot "${input.botName}" 未在允许回复列表中。` } }
    }

    let detail
    try {
      detail = await fetchItemDetail(input.itemNumber, this.deps.execOrca)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.deps.log?.(`[reply] Failed to inspect item #${input.itemNumber}: ${msg}`)
      await this.deps.recordReply({
        id: randomUUID(),
        timestamp: this.nowFn(),
        itemNumber: input.itemNumber,
        answer: '(unverified)',
        source: input.source,
        status: 'failed',
        error: msg
      })
      return { toast: { type: 'error', content: '读取 Orca 事项失败，请稍后重试。' } }
    }

    if (!detail) {
      return { toast: { type: 'error', content: `未找到事项 #${input.itemNumber}。` } }
    }

    const { item, pendingAsks } = detail
    const ownerName = (item.owner?.name ?? '').trim()
    if (!ownerName || !isBotAllowed(ownerName)) {
      this.deps.log?.(
        `[reply] Rejected item #${input.itemNumber}: owner "${ownerName}" is not in selectedBots`
      )
      return { toast: { type: 'error', content: `事项 #${input.itemNumber} 所属 Bot 未在允许列表中。` } }
    }
    if (input.botName && ownerName.toLowerCase() !== input.botName.toLowerCase()) {
      this.deps.log?.(
        `[reply] Rejected item #${input.itemNumber}: owner "${ownerName}" != card bot "${input.botName}"`
      )
      return { toast: { type: 'error', content: `事项 #${input.itemNumber} 所属 Bot 与卡片不匹配。` } }
    }

    if (!isNeedsYouStatus(item.status)) {
      return { toast: { type: 'info', content: `事项 #${input.itemNumber} 已不是 Needs you 状态。` } }
    }

    let targetAsk: OrcaPendingAsk | undefined
    if (input.source === 'button') {
      targetAsk = pendingAsks.find((a) => a.askEventId === input.askEventId)
      if (!targetAsk) {
        return { toast: { type: 'info', content: '该问题已回答或已更新，无需重复点击。' } }
      }
    } else {
      targetAsk =
        pendingAsks.find((a) => input.trackedAskIds.includes(a.askEventId)) ?? pendingAsks[0]
    }

    const askKey = `${ownerName.toLowerCase()}:${input.itemNumber}:${targetAsk?.askEventId ?? 'card'}`

    let answerText: string
    if (input.source === 'button') {
      const opt = targetAsk?.options[input.optionIndex]
      if (!opt) {
        return { toast: { type: 'error', content: '选项序号无效，请查看最新卡片。' } }
      }
      answerText = opt.label
    } else {
      const cleaned = input.rawText.slice(0, 1500).trim()
      const ordinal = /^[1-9]\d*$/.test(cleaned) ? Number(cleaned) : 0
      if (targetAsk && ordinal > 0 && ordinal <= targetAsk.options.length) {
        answerText = targetAsk.options[ordinal - 1].label
      } else {
        answerText = cleaned
      }
    }

    // Synchronous idempotency gate after all awaits
    if (this.answered.has(askKey)) {
      await this.deps.recordReply({
        id: randomUUID(),
        timestamp: this.nowFn(),
        itemNumber: input.itemNumber,
        ...(targetAsk ? { askEventId: targetAsk.askEventId } : {}),
        answer: answerText,
        source: input.source,
        status: 'duplicate'
      })
      return { toast: { type: 'info', content: `事项 #${input.itemNumber} 已回复，无需重复提交。` } }
    }
    if (this.inFlight.has(askKey)) {
      return { toast: { type: 'info', content: `事项 #${input.itemNumber} 正在提交回复，请稍候。` } }
    }

    this.inFlight.add(askKey)
    try {
      await sendItemAnswerToOrca(
        {
          botName: ownerName,
          chatId: item.chat?.id,
          itemNumber: input.itemNumber,
          title: item.title,
          prompt: targetAsk?.prompt,
          askEventId: targetAsk?.askEventId,
          answer: answerText
        },
        this.deps.execOrca
      )
      this.answered.add(askKey)
      // Bound in-memory answered set
      if (this.answered.size > 200) {
        const oldest = this.answered.values().next()
        if (!oldest.done) this.answered.delete(oldest.value)
      }

      const answeredCard = buildAnsweredCard({
        botName: ownerName,
        itemNumber: input.itemNumber,
        title: item.title,
        answer: answerText,
        prompt: targetAsk?.prompt
      })

      if (input.cardMessageId) {
        const upd = await this.deps.updateCard(input.cardMessageId, answeredCard)
        if (!upd.ok) {
          this.deps.log?.(`[reply] Card update warning for #${input.itemNumber}: ${upd.error ?? ''}`)
        }
      }

      await this.deps.recordReply({
        id: randomUUID(),
        timestamp: this.nowFn(),
        itemNumber: input.itemNumber,
        ...(targetAsk ? { askEventId: targetAsk.askEventId } : {}),
        answer: answerText,
        source: input.source,
        status: 'replied'
      })
      this.deps.log?.(`[reply] Answered item #${input.itemNumber} via ${input.source}`)

      return {
        toast: { type: 'success', content: `已回复 #${input.itemNumber}：${answerText.slice(0, 40)}` },
        card: { type: 'raw', data: answeredCard }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.deps.log?.(`[reply] Write-back failed for #${input.itemNumber}: ${msg}`)
      await this.deps.recordReply({
        id: randomUUID(),
        timestamp: this.nowFn(),
        itemNumber: input.itemNumber,
        ...(targetAsk ? { askEventId: targetAsk.askEventId } : {}),
        answer: answerText,
        source: input.source,
        status: 'failed',
        error: msg
      })
      return { toast: { type: 'error', content: '写回 Orca 失败，请稍后重试。' } }
    } finally {
      this.inFlight.delete(askKey)
    }
  }
}
