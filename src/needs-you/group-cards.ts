// Durable group sends, owner-only card callbacks and presentation retries. Only the worker
// that claims an answer may hand it off. A lost CLI receipt is never retried automatically.
import { createHash, randomUUID } from 'node:crypto'
import { GroupCheckError, type FeishuClient, type FeishuCredentials } from '../feishu/client'
import type { FeishuEventEnvelope } from '../feishu/ws'
import { translator, type Lang, type MessageKey, type MessageParams } from '../i18n'
import { findRoute, parseRoutes } from '../shared/routes'
import { MAX_CARD_MAP, parseCardMap, STORAGE_KEYS } from '../store/store'
import type { WorkerContext } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import { buildNeedsYouCard, GROUP_ACTION, GROUP_CONFIG, groupField, needsYouTitle } from './cards'
import {
  CARD_ACTION_KIND, fetchItemDetail, groupRound, isNeedsYouStatus, sendItemAnswerToOrca,
  type ExecOrcaFn, type OrcaItemDetail
} from './orca-cli'
import { accountKey, NeedsYouTarget, type GroupBinding } from './target'

const HOUR = 3_600_000
const EDIT_WINDOW = 14 * 24 * HOUR
const MAX_SENDS = 3
const MAX_EDITS = 5

type Display = 'forwarded' | 'uncertain' | 'closed'
type GroupCard = {
  id: string
  binding: string
  account: string
  chatId: string
  itemNumber: number
  uid: string
  botName: string
  botId: string
  round: string
  started: number
  attempts: number
  contentHash: string
  lang: Lang
  roundAt: number
  nextRetry?: number
  nextEdit?: number
  messageId?: string
  status: 'sending' | 'failed' | 'open' | 'accepted' | Display
  pending?: string[]
  displayed?: Display
  roundEnded?: boolean
  failures: number
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

type Round = NonNullable<ReturnType<typeof groupRound>>

/** Rebuild in the sending language so both localized fallbacks and the actual visible prompt match. */
function render(detail: OrcaItemDetail, round: Round, name: string, id: string, lang: Lang) {
  // A legacy question string has no author. Detect changes to it, but never quote it in a group.
  const { question, ...item } = detail.item
  const payload = buildNeedsYouCard(name, item, round.asks, translator(lang), round.comment, id)
  const content: unknown[] = [round.entryId, round.commentId, payload]
  if (typeof question === 'string') content.push(question)
  const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex')
  return { payload, hash }
}

function matchRound(card: GroupCard, detail: OrcaItemDetail | null) {
  if (!detail || detail.item.uid !== card.uid || detail.item.number !== card.itemNumber ||
      !isNeedsYouStatus(detail.item.status) || detail.item.owner?.botId !== card.botId ||
      detail.item.owner?.name !== card.botName) return null
  const round = groupRound(detail)
  if (!round) return round
  if (round.id === card.round && round.at === card.roundAt &&
      render(detail, round, card.botName, card.id, card.lang).hash === card.contentHash) return round
  return null
}

function retryTime(now: number, attempts: number, after = 0): number {
  return now + Math.max(30_000 * 2 ** (attempts - 1), after)
}

export class NeedsYouGroups {
  readonly target: NeedsYouTarget
  private chain: Promise<unknown> = Promise.resolve()
  private readonly active = new Set<string>()

  constructor(
    private readonly ctx: WorkerContext,
    private readonly feishu: FeishuClient,
    private readonly deliveries: DeliveryService,
    private readonly exec: ExecOrcaFn,
    private readonly bots: () => Promise<string[]>
  ) {
    this.target = new NeedsYouTarget(ctx, feishu)
  }

  selectBots(next: string[]) {
    const run = this.chain.then(async () => this.target.selectBots(await this.bots(), next))
    this.chain = run.catch(() => undefined)
    return run
  }

  private async cards(): Promise<GroupCard[]> {
    const raw = await this.ctx.orca.storage.get(STORAGE_KEYS.groupCards)
    if (raw == null) return []
    if (!Array.isArray(raw)) throw new Error(this.ctx.t()('group.paused'))
    return raw as GroupCard[]
  }

  // Serialize only storage transactions. Never hold this lock over the network or the CLI.
  private change(fn: (cards: GroupCard[]) => GroupCard | undefined): Promise<GroupCard | undefined> {
    const run = this.chain.then(async () => {
      const raw = await this.cards()
      const cards = raw.filter(c => this.ctx.nowFn() - c.started < EDIT_WINDOW)
      const changed = fn(cards)
      if (changed || cards.length !== raw.length) await this.ctx.orca.storage.set(STORAGE_KEYS.groupCards, cards)
      return changed
    })
    this.chain = run.catch(() => undefined)
    return run
  }

  private update(id: string, from: GroupCard['status'], fn: (card: GroupCard) => void) {
    return this.change(cards => {
      const card = cards.find(c => c.id === id && c.status === from)
      if (!card) return
      fn(card)
      return card
    })
  }

  private async authorized(card: GroupCard, reply: boolean) {
    const [{ creds }, settings, bots] = await Promise.all([
      this.ctx.readCredentials(), this.ctx.readSettings(), this.bots()
    ])
    if (!creds || this.ctx.isDisposed() || !settings.needsYouEnabled || (reply && !settings.replyEnabled) ||
        !bots.some(b => b.toLowerCase() === card.botName.toLowerCase()) ||
        this.ctx.nowFn() - card.started >= EDIT_WINDOW) return
    const { group, since } = await this.target.read(creds)
    if (group && !group.paused && group.id === card.binding && group.chatId === card.chatId &&
        group.account === card.account && await this.target.allows(card.botName, card.roundAt, since)) {
      return { group, creds }
    }
  }

  async deliver(
    group: GroupBinding, creds: FeishuCredentials, detail: OrcaItemDetail, bot: string,
    hold: () => Promise<boolean>, refresh: () => Promise<OrcaItemDetail | null>
  ) {
    const { ctx } = this
    const { item } = detail
    const name = item.owner?.name
    const round = groupRound(detail)
    if (!round || !isNeedsYouStatus(item.status)) return
    if (!item.uid || !item.number || !name || name.toLowerCase() !== bot.toLowerCase() || !item.owner?.botId) {
      throw new Error(ctx.t()('group.missingIdentity'))
    }
    const now = ctx.nowFn()
    if (now - round.at >= EDIT_WINDOW) return
    const prior = (await this.cards()).find(c => c.uid === item.uid && c.round === round.id)
    if (prior && (prior.status !== 'sending' || prior.binding !== group.id ||
        prior.attempts >= MAX_SENDS || now - prior.started >= HOUR || now < (prior.nextRetry ?? 0))) return
    if (!prior && await hold()) return
    const id = prior?.id ?? randomUUID()
    const lang = prior?.lang ?? ctx.lang?.() ?? 'en'
    const t = ctx.t()
    const { payload, hash } = render(detail, round, name, id, lang)
    if (prior && !matchRound(prior, detail)) {
      await this.update(id, 'sending', c => { c.status = 'failed' })
      return
    }
    // Rate limits on the chat lookup cover every item for this binding, including first sends.
    const retry = await ctx.orca.storage.get(STORAGE_KEYS.groupCheckRetry) as { binding: string; until: number } | undefined
    if (retry?.binding === group.id && now < retry.until) throw new Error(t('group.unreachable'))
    let tenant
    try {
      tenant = await this.feishu.groupTenant(creds, group.chatId)
    } catch (err) {
      const delay = err instanceof GroupCheckError ? err.retryAfterMs : 0
      if (delay) await ctx.orca.storage.set(STORAGE_KEYS.groupCheckRetry, { binding: group.id, until: ctx.nowFn() + delay })
      if (prior) await this.update(id, 'sending', c => {
        c.nextRetry = retryTime(ctx.nowFn(), c.attempts, delay)
        if (c.nextRetry >= c.started + HOUR) c.status = 'failed'
      })
      throw new Error(t('group.unreachable'))
    }
    if (tenant !== group.tenant) {
      await this.target.pause(group.route, undefined, group.id)
      throw new Error(t('group.paused'))
    }
    const candidate: GroupCard = prior ?? {
      id, binding: group.id, account: group.account, chatId: group.chatId,
      itemNumber: item.number, uid: item.uid, botName: name, botId: item.owner.botId,
      round: round.id, roundAt: round.at, lang, started: ctx.nowFn(), attempts: 0, contentHash: hash,
      status: 'sending', failures: 0
    }
    // Checking group eligibility can take seconds. Never send from the preflight snapshot alone.
    const fresh = await refresh()
    if (!fresh || !isNeedsYouStatus(fresh.item.status)) return
    if (!matchRound(candidate, fresh)) throw new Error(t('group.checkOrca', { n: item.number }))
    if (!await this.authorized(candidate, false)) return
    const card = await this.change(cards => {
      const saved = cards.find(c => c.uid === candidate.uid && c.round === candidate.round)
      if (saved && (saved.id !== id || saved.status !== 'sending' || saved.attempts !== candidate.attempts)) return
      if (!saved && cards.length >= MAX_CARD_MAP) {
        // Make room only after the round ended or the binding changed. Keep uncertain sends.
        const done = cards.findIndex(c => c.displayed === 'closed' && (c.roundEnded || c.binding !== group.id))
        if (done < 0) throw new Error(t('group.full'))
        cards.splice(done, 1)
      }
      const started = ctx.nowFn()
      if (saved && (started < (saved.nextRetry ?? 0) || started >= saved.started + HOUR)) return
      if (!saved) {
        candidate.started = started
        cards.push(candidate)
      }
      const claimed = saved ?? candidate
      claimed.attempts++
      claimed.nextRetry = retryTime(started, claimed.attempts)
      return claimed
    })
    if (!card || !await this.authorized(card, false)) return
    const result = await this.feishu.sendCard(creds, payload, {
      chatId: card.chatId, uuid: card.id, deadline: card.started + HOUR
    })
    const sent = result.status === 'sent' && result.messageId
    const nextRetry = retryTime(ctx.nowFn(), card.attempts, result.retryAfterMs)
    const again = !sent && !result.permanent && card.attempts < MAX_SENDS && nextRetry < card.started + HOUR
    await this.update(id, 'sending', c => {
      delete c.nextRetry
      if (sent) {
        c.status = 'open'
        c.messageId = sent
      } else if (again) c.nextRetry = nextRetry
      else c.status = 'failed'
    })
    const route = findRoute(parseRoutes(await ctx.orca.storage.get(STORAGE_KEYS.routes)), group.route)
    await this.deliveries.appendRecord({
      id: randomUUID(), timestamp: ctx.nowFn(), level: 'normal', title: needsYouTitle(name, item, t),
      source: 'needs-you', botName: name, route: group.route, chatName: (route?.chatId === group.chatId && route.chatName) || group.route,
      status: sent ? 'sent' : 'failed',
      ...(sent ? { messageId: sent } : { error: t(again ? 'group.retry' : 'group.failed') })
    })
    await ctx.broadcast()
  }

  async handle(envelope: FeishuEventEnvelope): Promise<Record<string, unknown> | undefined> {
    if (envelope.header?.event_type !== 'card.action.trigger') return
    const event = envelope.event
    const action = object(event?.action)
    const value = object(action.value)
    const toast = (key: MessageKey, type = 'error', params?: MessageParams) =>
      ({ toast: { type, content: this.ctx.t()(key, params) } })
    const refuse = () => toast('group.refused')
    const operator = object(event?.operator)
    const context = object(event?.context)
    if (value.kind !== GROUP_ACTION) {
      // Once a destination was configured, only a registered DM may enter the legacy path.
      const { storage } = this.ctx.orca
      if (value.kind === CARD_ACTION_KIND && await storage.get(STORAGE_KEYS.needsYouTarget)) {
        const dm = parseCardMap(await storage.get(STORAGE_KEYS.cardMap))
          .find(c => c.messageId === context.open_message_id)
        if (!dm || dm.itemNumber !== value.itemNumber || dm.botName !== value.botName ||
            !dm.askEventIds.includes(String(value.askEventId))) return refuse()
      }
      return
    }
    const header = envelope.header
    const deadline = Date.now() + 2300
    const accept = async () => {
      const card = (await this.cards()).find(c => c.id === value.groupCardId)
      if (!card || card.status !== 'open' || !card.messageId || card.messageId !== context.open_message_id ||
          card.chatId !== context.open_chat_id || action.tag !== 'button' || event?.host !== 'im_message') return refuse()
      const auth = await this.authorized(card, true)
      if (!auth || header.app_id !== auth.creds.appId || header.tenant_key !== auth.group.tenant ||
          operator.tenant_key !== auth.group.tenant || operator.open_id !== auth.creds.recipientOpenId) return refuse()
      const detail = await fetchItemDetail(card.itemNumber, this.exec)
      const round = matchRound(card, detail)
      if (!round) return toast('group.checkOrca', 'error', { n: card.itemNumber })
      const { asks } = round
      if (action.input_value !== undefined || action.option !== undefined || action.options !== undefined) return refuse()
      const answers: string[] = []
      if (value.form === true) {
        if (action.name !== 'submit' || Object.keys(value).length !== 3) return refuse()
        const fields = object(action.form_value)
        const count = Math.max(1, asks.length)
        if (Object.keys(fields).length !== count) return refuse()
        for (let i = 0; i < count; i++) {
          const answer = fields[groupField(i, count)]
          if (typeof answer !== 'string' || !answer.trim() || [...answer].length > 1000) return refuse()
          answers.push(answer.trim())
        }
      } else {
        if (asks.length !== 1 || value.question !== 0 || Object.keys(value).length !== 4 ||
            action.name !== undefined || action.form_value !== undefined ||
            typeof value.optionIndex !== 'number' || !Number.isInteger(value.optionIndex)) return refuse()
        const option = asks[0].options[value.optionIndex]
        if (!option) return refuse()
        answers.push(option.label)
      }
      if (!await this.authorized(card, true)) return refuse()
      const accepted = await this.update(card.id, 'open', c => {
        if (Date.now() >= deadline) throw new Error('Expired callback')
        c.status = 'accepted'
        c.pending = answers
      })
      if (!accepted) return refuse()
      // Let the WebSocket send its ACK before starting the handoff.
      setImmediate(() => void this.process(accepted).catch(() => undefined))
      return toast('group.accepted', 'info')
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        accept().catch(refuse),
        new Promise<ReturnType<typeof refuse>>(resolve => {
          timer = setTimeout(() => resolve(toast('group.timeout', 'warning')), 2300)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  private async process(card: GroupCard, read = () => fetchItemDetail(card.itemNumber, this.exec)) {
    if (this.active.has(card.id) || !card.messageId || this.ctx.isDisposed()) return
    this.active.add(card.id)
    try {
      const { creds } = await this.ctx.readCredentials()
      if (!creds || accountKey(creds) !== card.account) return
      const detail = await read()
      let current: GroupCard | undefined = card
      const round = matchRound(card, detail)
      // A malformed activity page proves neither that the card is current nor that it ended.
      if (round === undefined && card.status !== 'closed') return
      if (!detail || !round || !await this.authorized(card, false)) {
        if (card.status !== 'closed') {
          current = await this.update(card.id, card.status, c => {
            c.status = 'closed'
            c.roundEnded = !detail || !isNeedsYouStatus(detail.item.status) || groupRound(detail)?.id !== card.round
            c.failures = 0
            delete c.pending
          })
        }
      } else if (card.status === 'accepted' && card.pending) {
        if (!await this.authorized(card, true)) return
        const { asks } = round
        const answers = card.pending
        if (answers.length !== Math.max(asks.length, 1)) return
        const text = asks.length > 1
          ? answers.map((answer, i) => `${i + 1}. ${asks[i].prompt}\n${answer}`).join('\n\n')
          : answers[0]
        // Claim before invoking the CLI. A crash or timeout from here may mean mail was sent.
        current = await this.update(card.id, 'accepted', c => {
          c.status = 'uncertain'
          delete c.pending
        })
        if (!current) return
        try {
          await sendItemAnswerToOrca({
            botName: card.botName, itemNumber: card.itemNumber, title: detail.item.title,
            askEventId: asks[0]?.askEventId,
            prompt: asks.length > 1 ? undefined : asks[0]?.prompt,
            answer: text, requireReceipt: true
          }, this.exec, this.ctx.t())
          current = await this.update(card.id, 'uncertain', c => { c.status = 'forwarded' })
        } catch {
          // Retry only the display. There is no CLI lookup that proves a lost receipt was unsent.
        }
      }
      if (!current || current.status === current.displayed || current.failures >= MAX_EDITS ||
          this.ctx.nowFn() < (current.nextEdit ?? 0) || this.ctx.nowFn() - card.started >= EDIT_WINDOW) return
      const status = current.status
      if (status !== 'closed' && status !== 'forwarded' && status !== 'uncertain') return
      const result = await this.feishu.updateCard(creds, card.messageId, {
        schema: '2.0', config: GROUP_CONFIG,
        body: { elements: [{ tag: 'markdown', content: this.ctx.t()(`group.${status}`, { n: card.itemNumber }) }] }
      })
      await this.update(card.id, status, c => {
        if (result.ok) {
          c.displayed = status
          c.failures = 0
          delete c.nextEdit
        } else {
          c.failures++
          if (result.retryAfterMs) c.nextEdit = this.ctx.nowFn() + result.retryAfterMs
        }
      })
      if (!result.ok || current.failures > 0 || status === 'uncertain' || status === 'closed') await this.ctx.broadcast()
    } finally {
      this.active.delete(card.id)
    }
  }

  async reconcile(read: (number: number) => Promise<OrcaItemDetail | null | undefined>) {
    const cards = await this.cards()
    if (cards.some(c => this.ctx.nowFn() - c.started >= EDIT_WINDOW)) await this.change(() => undefined)
    for (const card of cards) {
      if (this.ctx.isDisposed()) return
      if (this.ctx.nowFn() - card.started >= EDIT_WINDOW) continue
      if (card.status === 'sending' && (card.attempts >= MAX_SENDS || this.ctx.nowFn() - card.started >= HOUR)) {
        await this.update(card.id, 'sending', c => { c.status = 'failed' })
        await this.ctx.broadcast()
      }
      if (!card.messageId || (card.status === 'closed' && (card.displayed === 'closed' || card.failures >= MAX_EDITS))) continue
      if (card.status === 'accepted') {
        try {
          await this.process(card)
        } catch {
          // A transient recheck failure on one queued card must not block unrelated cards.
          await this.ctx.broadcast()
        }
        continue
      }
      const detail = await read(card.itemNumber)
      if (detail !== undefined) await this.process(card, async () => detail)
    }
  }

  async problem(): Promise<string | undefined> {
    const cards = await this.cards()
    const issue = [...cards].reverse().find(c => this.ctx.nowFn() - c.started < EDIT_WINDOW &&
      (c.failures > 0 || c.status === 'uncertain' || c.status === 'failed'))
    if (issue) return this.ctx.t()(issue.failures ? 'group.editFailed' :
      issue.status === 'uncertain' ? 'group.uncertain' : 'group.failed', { n: issue.itemNumber })
    const queued = cards.find(c => c.status === 'accepted')
    return queued ? this.ctx.t()('group.queued', { n: queued.itemNumber }) : undefined
  }
}
