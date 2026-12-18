// Talks to the local `orca` CLI for Needs you: lists bots and Needs you items, reads an item's
// unanswered asks, and writes an answer back (`orca orchestration send --type handoff`).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { defaultTranslate, type Translate } from '../i18n'
import type { OrcaBotSummary } from '../shared/protocol'

const execFileAsync = promisify(execFile)

/**
 * Button payload kind on Needs you cards. Persisted inside cards already sent to Feishu, so it
 * must never be renamed or old cards stop working.
 */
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
  /** Raw item events from `orca bot item show`, used to extract owner answers. */
  events?: readonly unknown[]
  /** Id of the latest status event that moved the item into Needs you (starts a round). */
  needsYouEventId?: string
  /** The bot's latest comment in the current Needs you round, for cards without a question. */
  needsYouComment?: string
}

export type ExecOrcaFn = (args: readonly string[]) => Promise<string>

export async function defaultExecOrca(args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('orca', [...args], {
    timeout: 15_000,
    maxBuffer: 2 * 1024 * 1024
  })
  return stdout
}

/** Why an `orca` CLI call failed, without the command line (which holds temp file paths). */
export interface OrcaCliFailure {
  /** `session_caller_not_live`, `ENOENT`, `timeout`, ... when known. */
  code?: string
  message: string
}

export function describeOrcaFailure(err: unknown): OrcaCliFailure {
  const e = (err ?? {}) as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown; message?: unknown }
  if (e.code === 'ENOENT') return { code: 'ENOENT', message: 'orca command not found' }
  if (e.killed === true || e.code === 'ETIMEDOUT') return { code: 'timeout', message: 'orca command timed out' }
  const text = [e.stderr, e.message, typeof err === 'string' ? err : '']
    .filter((v): v is string => typeof v === 'string')
    .join('\n')
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^error:/i.test(l))
  const body = (line ?? text.split('\n').find((l) => l.trim() && !l.startsWith('Command failed:')) ?? '')
    .replace(/^error:\s*/i, '')
    .replace(/\s*Orchestration mutation request ID:.*$/i, '')
    .trim()
  const match = /^([a-z][a-z0-9_]*):\s*(.*)$/.exec(body)
  if (match) return { code: match[1], message: match[2] || match[1] }
  return { message: body || 'unknown error' }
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

function isLeavingNeedsYou(ev: Record<string, unknown>): boolean {
  if (ev.kind !== 'status' || !isRecord(ev.data)) return false
  return isNeedsYouStatus(String(ev.data.from ?? '')) && !isNeedsYouStatus(String(ev.data.to ?? ''))
}

function isEnteringNeedsYou(ev: Record<string, unknown>): boolean {
  if (ev.kind !== 'status' || !isRecord(ev.data)) return false
  return isNeedsYouStatus(String(ev.data.to ?? ''))
}

function isItemNotFoundCode(code: string | undefined): boolean {
  return code === 'not_found' || code === 'item_not_found'
}

function isItemNotFoundError(err: unknown): boolean {
  if (isItemNotFoundCode(describeOrcaFailure(err).code)) return true
  const stdout = (err as { stdout?: unknown } | null)?.stdout
  if (typeof stdout === 'string' && stdout.trim()) {
    try {
      const parsed = JSON.parse(stdout) as { ok?: boolean; error?: { code?: string } }
      if (parsed.ok === false && isItemNotFoundCode(parsed.error?.code)) return true
    } catch {
      // Non-JSON stdout
    }
  }
  return false
}

/**
 * Index of the first event of the current Needs you round: everything after the last status
 * change that left Needs you. Questions asked before that were closed by the move, answered or not.
 */
function currentRoundStart(events: readonly unknown[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (isRecord(ev) && isLeavingNeedsYou(ev)) return i + 1
  }
  return 0
}

/**
 * Extracts the unanswered questions of the current Needs you round from
 * `orca bot item show <n> --json` events, as Orca shows them:
 * - only events after the last status change that left Needs you count;
 * - a newer set of questions replaces any earlier one (Orca keeps one set open at a time),
 *   so only the latest ask event is used;
 * - it is dropped once a later event has `data.answers === askEventId`.
 */
export function extractPendingAsks(events: unknown): OrcaPendingAsk[] {
  if (!Array.isArray(events)) return []
  const round = events.slice(currentRoundStart(events))
  let latest: OrcaPendingAsk | null = null
  for (const raw of round) {
    if (!isRecord(raw)) continue
    latest = parseAskEvent(raw) ?? latest
  }
  if (!latest) return []
  const askId = latest.askEventId
  const answered = round.some(
    (raw) => isRecord(raw) && isRecord(raw.data) && typeof raw.data.answers === 'string' && raw.data.answers.trim() === askId
  )
  return answered ? [] : [latest]
}

/** Text of the bot's latest comment in the current Needs you round (owner comments are skipped). */
export function extractNeedsYouComment(events: unknown): string | undefined {
  if (!Array.isArray(events)) return undefined
  const round = events.slice(currentRoundStart(events))
  for (let i = round.length - 1; i >= 0; i--) {
    const ev = round[i]
    if (!isRecord(ev) || ev.kind !== 'commented' || !isRecord(ev.data)) continue
    if (isRecord(ev.actor) && ev.actor.kind === 'owner') continue
    const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : ''
    if (text) return text
  }
  return undefined
}

/** Id of the latest status event that moved the item into Needs you, if any. */
export function findNeedsYouEventId(events: unknown): string | undefined {
  if (!Array.isArray(events)) return undefined
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (!isRecord(ev) || ev.kind !== 'status' || !isRecord(ev.data)) continue
    if (isNeedsYouStatus(String(ev.data.to ?? '')) && typeof ev.id === 'string' && ev.id.trim()) {
      return ev.id.trim()
    }
  }
  return undefined
}

/**
 * Extracts the owner's answer from `orca bot item show` events for a previously sent card:
 * 1. Latest event explicitly answering one of `askEventIds` (`data.answers`) with non-empty text.
 * 2. Otherwise, the latest owner comment (`actor.kind === 'owner'`) after the card's anchor event
 *    (latest ask in `askEventIds`, or `needsYouEventId`, or the latest move into Needs you) and
 *    before the next Needs you round or newer ask.
 */
export function extractOwnerAnswer(
  events: unknown,
  askEventIds: readonly string[],
  needsYouEventId?: string
): string | undefined {
  if (!Array.isArray(events) || events.length === 0) return undefined

  const askSet = new Set(askEventIds.map((id) => id.trim()).filter(Boolean))
  if (askSet.size > 0) {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (!isRecord(ev) || !isRecord(ev.data)) continue
      if (isRecord(ev.actor) && typeof ev.actor.kind === 'string' && ev.actor.kind !== 'owner') continue
      const answers = typeof ev.data.answers === 'string' ? ev.data.answers.trim() : ''
      if (!answers || !askSet.has(answers)) continue
      const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : ''
      if (text) return text
    }
  }

  let anchorIdx = -1
  if (askSet.size > 0) {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (isRecord(ev) && typeof ev.id === 'string' && askSet.has(ev.id.trim())) {
        anchorIdx = i
        break
      }
    }
  }
  if (anchorIdx < 0 && needsYouEventId) {
    const target = needsYouEventId.trim()
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (isRecord(ev) && typeof ev.id === 'string' && ev.id.trim() === target) {
        anchorIdx = i
        break
      }
    }
  }
  if (anchorIdx < 0 && askSet.size === 0) {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (isRecord(ev) && isEnteringNeedsYou(ev)) {
        anchorIdx = i
        break
      }
    }
  }
  if (anchorIdx < 0) return undefined

  let endIdx = events.length
  let sawLeave = false
  const anchor = events[anchorIdx]
  const anchorIsEnter = isRecord(anchor) && isEnteringNeedsYou(anchor)
  for (let i = anchorIdx + 1; i < events.length; i++) {
    const ev = events[i]
    if (!isRecord(ev)) continue
    if (isLeavingNeedsYou(ev)) {
      sawLeave = true
      continue
    }
    if ((sawLeave || anchorIsEnter) && isEnteringNeedsYou(ev)) {
      endIdx = i
      break
    }
    if (askSet.size > 0 && parseAskEvent(ev) !== null) {
      endIdx = i
      break
    }
  }

  for (let i = endIdx - 1; i > anchorIdx; i--) {
    const ev = events[i]
    if (!isRecord(ev) || ev.kind !== 'commented' || !isRecord(ev.data)) continue
    if (!isRecord(ev.actor) || ev.actor.kind !== 'owner') continue
    const text = typeof ev.data.text === 'string' ? ev.data.text.trim() : ''
    if (text) return text
  }
  return undefined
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
  let stdout: string
  try {
    stdout = await execOrca(['bot', 'item', 'show', String(itemNumber), '--json'])
  } catch (err) {
    if (isItemNotFoundError(err)) return null
    throw err
  }
  const parsed = JSON.parse(stdout) as {
    ok?: boolean
    error?: { message?: string; code?: string }
    result?: { item?: unknown; events?: unknown }
  }
  if (!parsed.ok) {
    if (isItemNotFoundCode(parsed.error?.code)) return null
    throw new Error(parsed.error?.message || parsed.error?.code || `orca bot item show ${itemNumber} failed`)
  }
  if (!isRecord(parsed.result) || !isRecord(parsed.result.item)) return null
  const item = parsed.result.item as unknown as OrcaBotItem
  const events = parsed.result.events
  const needsYouEventId = findNeedsYouEventId(events)
  const needsYouComment = extractNeedsYouComment(events)
  return {
    item,
    pendingAsks: extractPendingAsks(events),
    ...(Array.isArray(events) ? { events } : {}),
    ...(needsYouEventId ? { needsYouEventId } : {}),
    ...(needsYouComment ? { needsYouComment } : {})
  }
}

/** Quotes text as a single POSIX shell argument (`'` becomes `'\''`). */
export function quoteShellArg(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`
}

export interface ItemAnswerMailParams {
  itemNumber: number
  title: string
  prompt?: string
  askEventId?: string
  answer: string
}

/** Builds the handoff mail body forwarded to a bot when the owner replies from Feishu. */
export function buildItemAnswerMailBody(
  params: ItemAnswerMailParams,
  t: Translate = defaultTranslate
): string {
  const headerLines = [
    t('mail.itemHeader', { n: params.itemNumber, title: params.title }),
    params.prompt ? t('mail.question', { prompt: params.prompt }) : '',
    t('mail.answer', { answer: params.answer }),
    params.askEventId ? t('mail.askEventId', { id: params.askEventId }) : '',
    t('mail.intro', { n: params.itemNumber })
  ].filter(Boolean)

  const isMultiline = /[\r\n]/.test(params.answer)
  const baseCmd = `orca bot item set ${params.itemNumber} --expected-version <Version> --status in-progress`
  const setCmd = isMultiline
    ? `${baseCmd} --comment-file -`
    : `${baseCmd} --comment ${quoteShellArg(`You said in Feishu: ${params.answer}`)}`

  const instructionLines = [
    t('mail.howToHeading'),
    t('mail.howToStep1', { n: params.itemNumber }),
    t(isMultiline ? 'mail.howToStep2Multiline' : 'mail.howToStep2', { cmd: setCmd }),
    t('mail.howToStatusNote')
  ]

  return `${headerLines.join('\n')}\n\n${instructionLines.join('\n')}`
}

/**
 * Mails the owner's answer to the bot as a handoff about the item. `--item` lands it in the chat
 * that owns the item, or in the bot's Home Chat once that chat is closed; naming the chat with
 * `--chat` instead fails with `session_caller_not_live` when it is closed.
 */
export async function sendItemAnswerToOrca(
  params: ItemAnswerMailParams & { botName: string },
  execOrca: ExecOrcaFn = defaultExecOrca,
  t: Translate = defaultTranslate
): Promise<void> {
  const body = buildItemAnswerMailBody(params, t)

  const bodyFile = join(tmpdir(), `feishu-notify-reply-${process.pid}-${randomUUID()}.txt`)
  await writeFile(bodyFile, body, { encoding: 'utf8', mode: 0o600 })
  try {
    const stdout = await execOrca([
      'orchestration',
      'send',
      '--to',
      `bot:${params.botName}`,
      '--item',
      String(params.itemNumber),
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
