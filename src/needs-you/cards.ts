// Builds the Feishu interactive cards for Needs you items (one button group per unanswered ask)
// and the "replied" card that replaces it after an answer is written back to Orca.
import { createHash } from 'node:crypto'
import { defaultTranslate, type Translate } from '../i18n'
import { CARD_ACTION_KIND, type OrcaBotItem, type OrcaPendingAsk } from './orca-cli'

/** Longest bot comment shown on a card; Orca keeps the full text. */
const MAX_COMMENT_CHARS = 1500

/**
 * One card per open question; without a question, one card per move into Needs you
 * (`needsYouEventId`), so a later comment-only Needs you on the same item is sent too.
 */
export function buildNeedsYouDedupeKey(
  botName: string,
  item: OrcaBotItem,
  pendingAsks: readonly OrcaPendingAsk[],
  needsYouEventId?: string
): string {
  const botKey = botName.trim().toLowerCase() || 'unknown'
  const itemPart = item.uid || String(item.number ?? '0')
  if (pendingAsks.length > 0) {
    const ids = pendingAsks.map((a) => a.askEventId).join(',')
    return `needs-you:${botKey}:${itemPart}:${ids}`
  }
  if (needsYouEventId) {
    return `needs-you:${botKey}:${itemPart}:round-${needsYouEventId}`
  }
  const qStr = typeof item.question === 'string' ? item.question : JSON.stringify(item.question ?? item.title)
  const hash = createHash('sha256').update(qStr).digest('hex').slice(0, 12)
  return `needs-you:${botKey}:${itemPart}:${hash}`
}

/**
 * Builds a Feishu interactive card for a Needs-you item with one button group per unanswered ask.
 * Security: button `value` carries ONLY { kind, itemNumber, askEventId, optionIndex } — never answer text.
 */
/** Card / record title for a Needs-you item; only the fixed prefix is translated. */
export function needsYouTitle(botName: string, item: OrcaBotItem, t: Translate = defaultTranslate): string {
  const num = typeof item.number === 'number' ? `#${item.number} ` : ''
  return t('card.title', { bot: botName, num, title: item.title })
}

export function buildNeedsYouCard(
  botName: string,
  item: OrcaBotItem,
  pendingAsks: readonly OrcaPendingAsk[],
  t: Translate = defaultTranslate,
  /** The bot's comment for this Needs you, shown when there is no open question. */
  comment?: string
): Record<string, unknown> {
  const title = needsYouTitle(botName, item, t)
  const elements: Record<string, unknown>[] = []

  if (pendingAsks.length > 0) {
    for (let aIdx = 0; aIdx < pendingAsks.length; aIdx++) {
      const ask = pendingAsks[aIdx]
      if (aIdx > 0) elements.push({ tag: 'hr' })

      const lines: string[] = []
      if (ask.context) lines.push(ask.context)
      if (ask.prompt) {
        const qLabel = pendingAsks.length > 1 ? t('card.questionN', { n: aIdx + 1 }) : t('card.question')
        lines.push(`${qLabel}${ask.prompt}`)
      }
      if (ask.options.length > 0) {
        const optionLines = ask.options.map((opt, idx) => {
          const star = idx === ask.recommended ? t('card.recommended') : ''
          const detail = opt.detail ? ` — ${opt.detail}` : ''
          return `${idx + 1}. **${opt.label}**${star}${detail}`
        })
        lines.push(optionLines.join('\n'))
      }

      elements.push({
        tag: 'markdown',
        content: lines.join('\n\n') || t('card.waitingConfirm')
      })

      if (ask.options.length > 0 && typeof item.number === 'number') {
        elements.push({
          tag: 'action',
          actions: ask.options.map((opt, optionIndex) => ({
            tag: 'button',
            text: {
              tag: 'plain_text',
              content: optionIndex === ask.recommended ? `★ ${opt.label}` : opt.label
            },
            type: optionIndex === ask.recommended ? 'primary' : 'default',
            value: {
              kind: CARD_ACTION_KIND,
              botName,
              itemNumber: item.number,
              askEventId: ask.askEventId,
              optionIndex
            }
          }))
        })
      }
    }
  } else {
    const trimmedComment = comment?.trim() ?? ''
    const fallbackText = trimmedComment
      ? trimmedComment.length > MAX_COMMENT_CHARS
        ? `${trimmedComment.slice(0, MAX_COMMENT_CHARS - 1)}…`
        : trimmedComment
      : typeof item.question === 'string' && item.question.trim()
        ? `${t('card.question')}${item.question.trim()}`
        : typeof item.description === 'string' && item.description.trim()
          ? item.description.trim()
          : t('card.waitingInput')
    elements.push({ tag: 'markdown', content: fallbackText })
  }

  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: pendingAsks.some((a) => a.options.length > 0) ? t('card.quoteHint') : t('card.quoteHintNoOptions')
      }
    ]
  })

  return {
    config: { wide_screen_mode: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: title }
    },
    elements
  }
}

export function buildAnsweredCard(params: {
  botName: string
  itemNumber: number
  title: string
  answer: string
  prompt?: string
}, t: Translate = defaultTranslate): Record<string, unknown> {
  const lines: string[] = []
  if (params.prompt) lines.push(`${t('card.question')}${params.prompt}`)
  lines.push(t('card.repliedAnswer', { answer: params.answer }))

  return {
    config: { wide_screen_mode: true },
    header: {
      template: 'green',
      title: {
        tag: 'plain_text',
        content: t('card.repliedTitle', { n: params.itemNumber, title: params.title })
      }
    },
    elements: [
      {
        tag: 'markdown',
        content: lines.join('\n\n')
      },
      {
        tag: 'note',
        elements: [
          {
            tag: 'plain_text',
            content: t('card.repliedNote', { bot: params.botName })
          }
        ]
      }
    ]
  }
}