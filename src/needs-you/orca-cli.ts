// Talks to the local `orca` CLI for Needs you: lists bots and Needs you items, reads an item's
// unanswered asks, and writes an answer back (`orca orchestration send --type handoff`).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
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
  waitingAsk?: unknown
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
  /** Show can report questions still open from an older ask, independently of item.question. */
  openAsk?: unknown
  inconsistentPages?: true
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

function parseAskEvent(ev: Record<string, unknown>, index = 0): OrcaPendingAsk | null {
  const id = typeof ev.id === 'string' ? ev.id.trim() : ''
  if (!id || !isRecord(ev.data) || !isRecord(ev.data.ask)) return null
  const ask = ev.data.ask
  const questions = Array.isArray(ask.questions)
    ? ask.questions.filter((q): q is Record<string, unknown> => isRecord(q))
    : []
  const firstQ = questions[index]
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
    context: index === 0 ? (typeof ask.context === 'string' ? ask.context.trim() : '') : '',
    prompt,
    options,
    recommended
  }
}

type GroupAnchor = { id: string; at: number }
type GroupActivity = GroupAnchor & (
  | { kind: 'enter' | 'leave' | 'move' }
  | { kind: 'comment'; text: string; actor: unknown }
  | { kind: 'ask'; asks: OrcaPendingAsk[]; actor: unknown; text: unknown; source: Record<string, unknown> }
  | { kind: 'owner'; answers?: string }
)

const OTHER_ACTIVITY = new Set(['made', 'edited', 'linked', 'reassigned', 'snoozed', 'unsnoozed', 'wait_ended'])
const ITEM_STATUSES = new Set(['planned', 'working', 'in_progress', 'waiting', 'needs_you', 'done', 'canceled'])

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

/**
 * The item CLI prints BotItemEvent, including its actor. Only a verified bot comment may
 * supply group text. null means known unrelated activity, undefined means an unsafe read.
 */
function groupActivity(raw: unknown): GroupActivity | null | undefined {
  if (!isRecord(raw) || !isRecord(raw.data) || !nonBlank(raw.kind)) return
  const { kind, data, actor, id, at } = raw
  // Older hosts included recorded choices under decisions. Newer ones can quote the answered text.
  const reply = 'answers' in data || 'decisions' in data || 'answeredText' in data || 'skipped' in data
  if (kind !== 'commented' && (reply || 'text' in data || 'ask' in data || 'plain' in data)) return
  if (kind !== 'made' && 'status' in data) return
  if (data.cause === 'answer' && (kind !== 'status' || !isLeavingNeedsYou(raw))) return
  // Reassignments also have from/to, but they name assignees rather than statuses.
  if (kind !== 'status' && ('from' in data || 'to' in data) &&
      (kind !== 'reassigned' || !isRecord(data.to) || ('from' in data && !isRecord(data.from)))) return
  if (OTHER_ACTIVITY.has(kind)) return null

  if (!nonBlank(id) || typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || !isRecord(actor)) return
  if (actor.kind === 'bot') {
    if (!nonBlank(actor.botId) || !nonBlank(actor.chatId)) return
  } else if (actor.kind !== 'owner' && !(actor.kind === 'orca' && nonBlank(actor.why))) return

  if (kind === 'status') {
    if (!nonBlank(data.from) || !nonBlank(data.to) || !ITEM_STATUSES.has(normalizeItemStatus(data.from)) ||
        !ITEM_STATUSES.has(normalizeItemStatus(data.to))) return
    if (isNeedsYouStatus(data.to)) return { id, at, kind: 'enter' }
    return { id, at, kind: isNeedsYouStatus(data.from) ? 'leave' : 'move' }
  }
  if (kind !== 'commented' || ('text' in data && typeof data.text !== 'string')) return
  if (actor.kind === 'owner') {
    if ('ask' in data || ('plain' in data && typeof data.plain !== 'boolean')) return
    if (reply) {
      if (!nonBlank(data.answers) || data.plain === true) return
      return { id, at, kind: 'owner', answers: data.answers }
    }
    // An explicitly plain owner comment leaves a structured ask open.
    return data.plain === true ? null : { id, at, kind: 'owner' }
  }
  if (reply || 'plain' in data) return
  if (actor.kind === 'orca') return 'ask' in data ? undefined : null
  if (!('ask' in data)) {
    if (typeof data.text !== 'string') return
    return { id, at, kind: 'comment', text: data.text, actor }
  }

  if (!isRecord(data.ask) || ('context' in data.ask && typeof data.ask.context !== 'string')) return
  const questions = data.ask.questions
  if (!Array.isArray(questions) || !questions.length) return
  const asks: OrcaPendingAsk[] = []
  for (const [index, q] of questions.entries()) {
    const ask = parseAskEvent(raw, index)
    if (!isRecord(q) || !ask?.prompt || !Array.isArray(q.options) || ask.options.length !== q.options.length ||
        q.options.some(o => !isRecord(o) || ('detail' in o && typeof o.detail !== 'string')) ||
        ('recommended' in q && ask.recommended === null) || ('multi' in q && typeof q.multi !== 'boolean')) return
    asks.push(ask)
  }
  return { id, at, kind: 'ask', asks, actor, text: data.text, source: data.ask }
}

/** Show only emits openAsk for an ask other than the current question. Never replay it on re-entry. */
function matchesCurrentQuestion(
  detail: OrcaItemDetail,
  selected: Extract<GroupActivity, { kind: 'comment' | 'ask' }> | undefined
): boolean {
  const { question, waitingAsk } = detail.item
  if (detail.openAsk !== undefined) return false
  if (waitingAsk !== undefined && (selected?.kind !== 'ask' || waitingAsk !== selected.id)) return false
  // Older hosts omit waitingAsk and the optional fields of the question view.
  if (question === undefined) return true
  if (question === null || typeof question === 'string') return selected?.kind !== 'ask'
  if (!isRecord(question) || !selected || question.eventId !== selected.id || question.partiallyAnswered ||
      question.text !== selected.text) return false
  if (question.asked !== undefined &&
      !isDeepStrictEqual(question.asked, { actor: selected.actor, at: selected.at })) return false
  if (question.ask !== undefined &&
      (selected.kind !== 'ask' || !isDeepStrictEqual(question.ask, selected.source))) return false
  if (question.decisions !== undefined) {
    const decisions = selected.kind === 'ask' ? selected.asks.map((ask, index) => ({
      question: ask.prompt,
      replies: ask.options.map((option, i) => ({ ...option, recommended: ask.recommended === i })),
      ...(Array.isArray(selected.source.questions) && selected.source.questions[index].multi ? { multi: true } : {})
    })) : []
    if (!isDeepStrictEqual(question.decisions, decisions)) return false
  }
  return true
}

/** An incompatible or answered question closes the card (null). An incomplete read waits (undefined). */
export function groupRound(detail: OrcaItemDetail) {
  const { title, description } = detail.item
  if (detail.inconsistentPages || !nonBlank(title) || (description != null && typeof description !== 'string')) return
  const events = detail.events ?? []
  let entry: GroupAnchor | undefined
  let ask: Extract<GroupActivity, { kind: 'ask' }> | undefined
  let comment: Extract<GroupActivity, { kind: 'comment' }> | undefined
  let ownerAfterAsk = false
  let ownerAfterEntry = false
  for (let i = events.length - 1; i >= 0; i--) {
    const event = groupActivity(events[i])
    if (event === undefined) return
    if (!event) continue
    if (event.kind === 'leave' || event.kind === 'move') {
      // The latest status must agree with the item. Only a departure ends the previous round.
      if (!entry) return
      if (event.kind === 'leave') break
    }
    if (event.kind === 'enter') entry ??= event
    if (event.kind === 'ask') ask ??= event
    if (event.kind === 'comment') comment ??= event
    if (event.kind === 'owner') {
      if (!ask) ownerAfterAsk = true
      if (!entry) ownerAfterEntry = true
      if (event.answers && (event.answers === ask?.id || event.answers === entry?.id)) return
    }
  }
  const anchor = ask ?? entry
  if (!anchor) return
  if ((ask ? ownerAfterAsk : ownerAfterEntry) || !matchesCurrentQuestion(detail, ask ?? comment)) return null
  // A set normally writes the comment before the status, but a reopen writes it after.
  return {
    id: anchor.id, at: anchor.at, entryId: entry?.id, asks: ask?.asks ?? [],
    commentId: ask ? undefined : comment?.id, comment: ask ? undefined : comment?.text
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
    result?: { item?: unknown; events?: unknown; nextCursor?: string; openAsk?: unknown }
  }
  if (!parsed.ok) {
    if (isItemNotFoundCode(parsed.error?.code)) return null
    throw new Error(parsed.error?.message || parsed.error?.code || `orca bot item show ${itemNumber} failed`)
  }
  if (!isRecord(parsed.result) || !isRecord(parsed.result.item)) return null
  const item = parsed.result.item as unknown as OrcaBotItem
  const events = parsed.result.events
  const { openAsk } = parsed.result
  let inconsistentPages = false
  // A stale first page must never authorize a reply to a question replaced on a later page.
  let cursor = parsed.result.nextCursor
  const seen = new Set<string>()
  while (cursor) {
    if (seen.has(cursor) || !Array.isArray(events)) throw new Error('Invalid item event cursor')
    seen.add(cursor)
    const more = await execOrca(['bot', 'item', 'show', String(itemNumber), '--after', cursor, '--json'])
    const page = JSON.parse(more) as typeof parsed
    const result = page.result
    if (!page.ok || !isRecord(result?.item) || result.item.uid !== item.uid ||
        result.item.version !== parsed.result.item.version || !Array.isArray(result.events)) {
      throw new Error('Item changed while reading events')
    }
    // These fields describe the whole item on every page. Keep the legacy DM reader independent.
    if (!result.events.length || !isDeepStrictEqual(openAsk, result.openAsk)) inconsistentPages = true
    // Show paginates by event ID. A repeated or earlier event cannot belong to this page.
    const after = /^e\d+$/.test(cursor) ? Number(cursor.slice(1)) : undefined
    if (after !== undefined && result.events.some(e => isRecord(e) && typeof e.id === 'string' &&
        /^e\d+$/.test(e.id) && Number(e.id.slice(1)) <= after)) inconsistentPages = true
    for (const key of ['number', 'owner', 'status', 'title', 'description', 'lastEventId', 'question', 'waitingAsk']) {
      if (!isDeepStrictEqual(parsed.result.item[key], result.item[key])) inconsistentPages = true
    }
    events.push(...result.events)
    cursor = result.nextCursor
  }
  const needsYouEventId = findNeedsYouEventId(events)
  const needsYouComment = extractNeedsYouComment(events)
  return {
    item,
    ...(openAsk !== undefined ? { openAsk } : {}),
    ...(inconsistentPages ? { inconsistentPages: true } : {}),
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
  params: ItemAnswerMailParams & { botName: string; requireReceipt?: boolean },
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
    if (parsed.ok === false || (params.requireReceipt && parsed.ok !== true)) {
      throw new Error(parsed.error?.message || parsed.error?.code || 'orca orchestration send failed')
    }
  } finally {
    await unlink(bodyFile).catch(() => {})
  }
}
