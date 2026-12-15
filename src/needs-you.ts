// Orca Bot "Needs you" item reader, interactive decision-card builder,
// and Orca write-back helper (`orca orchestration send --type handoff`).
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { OrcaBotSummary, ReminderPayload } from './protocol'
import { defaultTranslate, type Translate } from './i18n'

const execFileAsync = promisify(execFile)

export const CARD_ACTION_KIND = 'feishu_notify_answer'

export interface OrcaBotItem {
  uid: string
  number?: number
  title: string
  description?: string | null
  status: string
  owner?: { botId?: string; name?: string } | null
  chat?: { id?: string; kind?: string; title?: string } | null
  question?: unknown
}

export interface OrcaAskOption {
  label: string
  detail?: string
}

export interface OrcaPendingAsk {
  askEventId: string
  context: string
  prompt: string
  options: OrcaAskOption[]
  recommended: number | null
}

export interface OrcaItemDetail {
  item: OrcaBotItem
  pendingAsks: OrcaPendingAsk[]
}

export type ExecOrcaFn = (args: readonly string[]) => Promise<string>

export async function defaultExecOrca(args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('orca', [...args], {
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024
  })
  return stdout
}

export function normalizeItemStatus(status: string | null | undefined): string {
  return (status ?? '').trim().toLowerCase().replace(/-/g, '_')
}

export function isNeedsYouStatus(status: string | null | undefined): boolean {
  return normalizeItemStatus(status) === 'needs_you'
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function parseAskEvent(ev: Record<string, unknown>): OrcaPendingAsk | null {
  const id = typeof ev.id === 'string' ? ev.id.trim() : ''
  if (!id || !isRecord(ev.data) || !isRecord(ev.data.ask)) return null
  const ask = ev.data.ask
  const questions = Array.isArray(ask.questions)
    ? ask.questions.filter((q): q is Record<string, unknown> => isRecord(q))
    : []
  const firstQ = questions[0]
  if (!firstQ) return null

  const prompt = typeof firstQ.prompt === 'string' ? firstQ.prompt.trim() : ''
  const options: OrcaAskOption[] = Array.isArray(firstQ.options)
    ? firstQ.options.flatMap((raw) => {
        if (!isRecord(raw)) return []
        const label = typeof raw.label === 'string' ? raw.label.trim() : ''
        if (!label) return []
        const detail = typeof raw.detail === 'string' ? raw.detail.trim() : ''
        return [{ label, ...(detail ? { detail } : {}) }]
      })
    : []

  const recRaw = typeof firstQ.recommended === 'number' ? firstQ.recommended : null
  const recommended =
    recRaw !== null && Number.isInteger(recRaw) && recRaw >= 0 && recRaw < options.length
      ? recRaw
      : null

  return {
    askEventId: id,
    context: typeof ask.context === 'string' ? ask.context.trim() : '',
    prompt,
    options,
    recommended
  }
}

/**
 * Extracts ALL unanswered `ask` events from `orca bot item show <n> --json` in chronological order.
 * An ask is considered answered when a later event has `data.answers === askEventId`.
 */
export function extractPendingAsks(events: unknown): OrcaPendingAsk[] {
  if (!Array.isArray(events)) return []
  const answered = new Set<string>()
  for (const raw of events) {
    if (!isRecord(raw) || !isRecord(raw.data)) continue
    if (typeof raw.data.answers === 'string' && raw.data.answers.trim()) {
      answered.add(raw.data.answers.trim())
    }
  }
  const pending: OrcaPendingAsk[] = []
  for (const raw of events) {
    if (!isRecord(raw)) continue
    const ask = parseAskEvent(raw)
    if (ask && !answered.has(ask.askEventId)) {
      pending.push(ask)
    }
  }
  return pending
}

export async function fetchOrcaBots(
  execOrca: ExecOrcaFn = defaultExecOrca
): Promise<OrcaBotSummary[]> {
  const stdout = await execOrca(['bot', 'list', '--json'])
  const parsed = JSON.parse(stdout) as {
    ok?: boolean
    error?: { message?: string; code?: string }
    result?: { bots?: unknown[] }
  }
  if (!parsed.ok) {
    throw new Error(parsed.error?.message || parsed.error?.code || 'orca bot list failed')
  }
  const bots = parsed.result?.bots
  if (!Array.isArray(bots)) return []
  return bots.flatMap((raw) => {
    if (!isRecord(raw)) return []
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!id || !name) return []
    const agent = typeof raw.agent === 'string' && raw.agent.trim() ? raw.agent.trim() : undefined
    const paused = typeof raw.paused === 'boolean' ? raw.paused : undefined
    return [{ id, name, ...(agent ? { agent } : {}), ...(paused !== undefined ? { paused } : {}) }]
  })
}

export async function fetchNeedsYouItems(
  botName: string,
  execOrca: ExecOrcaFn = defaultExecOrca
): Promise<OrcaBotItem[]> {
  const stdout = await execOrca([
    'bot',
    'item',
    'list',
    '--bot',
    botName,
    '--status',
    'needs_you',
    '--json'
  ])
  const parsed = JSON.parse(stdout) as {
    ok?: boolean
    error?: { message?: string; code?: string }
    result?: { items?: unknown[] }
  }
  if (!parsed.ok) {
    throw new Error(parsed.error?.message || parsed.error?.code || 'orca bot item list failed')
  }
  const items = parsed.result?.items
  if (!Array.isArray(items)) return []
  return items.filter(
    (item): item is OrcaBotItem =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as OrcaBotItem).uid === 'string' &&
      typeof (item as OrcaBotItem).title === 'string'
  )
}

export async function fetchItemDetail(
  itemNumber: number,
  execOrca: ExecOrcaFn = defaultExecOrca
): Promise<OrcaItemDetail | null> {
  if (!Number.isInteger(itemNumber) || itemNumber <= 0) return null
  const stdout = await execOrca(['bot', 'item', 'show', String(itemNumber), '--json'])
  const parsed = JSON.parse(stdout) as {
    ok?: boolean
    error?: { message?: string; code?: string }
    result?: { item?: unknown; events?: unknown }
  }
  if (!parsed.ok) {
    throw new Error(parsed.error?.message || parsed.error?.code || `orca bot item show ${itemNumber} failed`)
  }
  if (!isRecord(parsed.result) || !isRecord(parsed.result.item)) return null
  const item = parsed.result.item as unknown as OrcaBotItem
  return {
    item,
    pendingAsks: extractPendingAsks(parsed.result.events)
  }
}

export function buildNeedsYouDedupeKey(
  botName: string,
  item: OrcaBotItem,
  pendingAsks: readonly OrcaPendingAsk[]
): string {
  const botKey = botName.trim().toLowerCase() || 'unknown'
  const itemPart = item.uid || String(item.number ?? '0')
  if (pendingAsks.length > 0) {
    const ids = pendingAsks.map((a) => a.askEventId).join(',')
    return `needs-you:${botKey}:${itemPart}:${ids}`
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
  t: Translate = defaultTranslate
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
    const fallbackText =
      typeof item.question === 'string' && item.question.trim()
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
        content: t('card.quoteHint')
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

export async function sendItemAnswerToOrca(
  params: {
    botName: string
    chatId?: string
    itemNumber: number
    title: string
    prompt?: string
    askEventId?: string
    answer: string
  },
  execOrca: ExecOrcaFn = defaultExecOrca
): Promise<void> {
  const bodyLines = [
    `事项 #${params.itemNumber}「${params.title}」`,
    params.prompt ? `问题：${params.prompt}` : '',
    `答复：${params.answer}`,
    params.askEventId ? `askEventId：${params.askEventId}` : '',
    `这是 Owner 从飞书回复的 Needs you 事项答复，请作为本人对事项 #${params.itemNumber} 的回答记录并继续推进。`
  ].filter(Boolean)

  const bodyFile = join(tmpdir(), `feishu-notify-reply-${process.pid}-${randomUUID()}.txt`)
  await writeFile(bodyFile, bodyLines.join('\n'), { encoding: 'utf8', mode: 0o600 })
  try {
    const stdout = await execOrca([
      'orchestration',
      'send',
      '--to',
      `bot:${params.botName}`,
      '--chat',
      params.chatId || 'new',
      '--type',
      'handoff',
      '--subject',
      `Owner answered item #${params.itemNumber}`,
      '--from',
      'plugin:feishu-notify',
      '--body-file',
      bodyFile,
      '--json'
    ])
    const parsed = JSON.parse(stdout) as { ok?: boolean; error?: { message?: string; code?: string } }
    if (parsed.ok === false) {
      throw new Error(parsed.error?.message || parsed.error?.code || 'orca orchestration send failed')
    }
  } finally {
    await unlink(bodyFile).catch(() => {})
  }
}

/** Legacy plain ReminderPayload formatter kept for backwards-compatible callers/tests. */
export function buildNeedsYouReminder(
  botName: string,
  item: OrcaBotItem,
  t: Translate = defaultTranslate
): ReminderPayload {
  const title = needsYouTitle(botName, item, t)
  const q = item.question
  const parts: string[] = []
  if (typeof q === 'string' && q.trim()) {
    parts.push(q.trim())
  } else if (isRecord(q)) {
    const prompt =
      typeof q.prompt === 'string'
        ? q.prompt
        : typeof q.text === 'string'
          ? q.text
          : typeof q.question === 'string'
            ? q.question
            : ''
    if (prompt.trim()) parts.push(`${t('card.question')}${prompt.trim()}`)
    const opts = Array.isArray(q.options) ? q.options : []
    if (opts.length > 0) {
      parts.push(
        '',
        t('card.options'),
        ...opts.map((o, i) => {
          if (typeof o === 'string') return `${i + 1}. ${o}`
          if (isRecord(o)) {
            const label = String(o.label ?? o.title ?? o.value ?? '')
            const desc = typeof o.description === 'string' && o.description.trim() ? ` — ${o.description.trim()}` : ''
            return `${i + 1}. ${label}${desc}`
          }
          return `${i + 1}. ${String(o)}`
        })
      )
    }
  }
  if (typeof item.description === 'string' && item.description.trim()) {
    parts.push(parts.length > 0 ? `\n${t('card.context')} ${item.description.trim()}` : item.description.trim())
  }
  if (parts.length === 0) parts.push(t('card.waitingInput'))

  return {
    level: 'normal',
    title,
    body: parts.join('\n'),
    dedupeKey: buildNeedsYouDedupeKey(botName, item, [])
  }
}
