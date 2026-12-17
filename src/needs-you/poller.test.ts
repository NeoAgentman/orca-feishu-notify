// Tests for NeedsYouPoller card reconciliation when items are handled in Orca, superseded, or deleted.
import { assert, describe, test } from 'orca/testing'
import type { FeishuClient, FeishuCredentials } from '../feishu/client'
import { translator, type Lang } from '../i18n'
import type { DeliveryRecord, ReplyRecord } from '../shared/protocol'
import { STORAGE_KEYS, parseCardMap, type TrackedNeedsYouCard } from '../store/store'
import type { WorkerContext } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import { buildClosedNeedsYouCard } from './cards'
import type { ExecOrcaFn } from './orca-cli'
import { MAX_CARD_UPDATE_FAILURES, NeedsYouPoller, TRACKED_CARD_MAX_AGE_MS } from './poller'
import type { Presence, PresenceProbe } from './presence'

const DEMO_CREDS: FeishuCredentials = {
  appId: 'cli_demo_poller',
  appSecret: 'secret_demo_poller',
  domain: 'feishu',
  recipientOpenId: 'ou_demo_owner'
}

interface PollerHarness {
  poller: NeedsYouPoller
  storage: Map<string, unknown>
  sentCards: Array<{ messageId: string; card: Record<string, unknown> }>
  updatedCards: Array<{ messageId: string; card: Record<string, unknown> }>
  logs: string[]
  setNow: (ms: number) => void
  setUpdateResult: (fn: (messageId: string) => { ok: boolean; error?: string }) => void
}

function createHarness(opts: {
  execOrca: ExecOrcaFn
  initialCards?: unknown
  initialReplyHistory?: ReplyRecord[]
  selectedBots?: string[]
  lang?: Lang
  now?: number
  settings?: Record<string, unknown>
  presence?: PresenceProbe
}): PollerHarness {
  const storage = new Map<string, unknown>()
  if (opts.initialCards !== undefined) {
    storage.set(STORAGE_KEYS.cardMap, opts.initialCards)
  }
  if (opts.initialReplyHistory !== undefined) {
    storage.set(STORAGE_KEYS.replyHistory, opts.initialReplyHistory)
  }
  const sentCards: Array<{ messageId: string; card: Record<string, unknown> }> = []
  const updatedCards: Array<{ messageId: string; card: Record<string, unknown> }> = []
  const logs: string[] = []
  const records: DeliveryRecord[] = []
  let now = opts.now ?? 1_700_000_000_000
  let sendSeq = 0
  let updateResultFn: (messageId: string) => { ok: boolean; error?: string } = () => ({ ok: true })

  const t = translator(opts.lang ?? 'zh')
  const ctx = {
    orca: {
      storage: {
        get: async (key: string) => storage.get(key),
        set: async (key: string, value: unknown) => {
          storage.set(key, value)
        }
      }
    },
    nowFn: () => now,
    t: () => t,
    log: (msg: string) => logs.push(msg),
    isDisposed: () => false,
    readSettings: async () => ({
      outboxDir: '~/.feishu-notify/outbox',
      scanIntervalSeconds: 60,
      retentionDays: 30,
      needsYouEnabled: true,
      needsYouBotName: '',
      needsYouIntervalSeconds: 30,
      replyEnabled: true,
      language: 'auto' as const,
      ...opts.settings
    }),
    readCredentials: async () => ({
      domain: 'feishu' as const,
      appId: DEMO_CREDS.appId,
      hasAppSecret: true,
      recipientOpenId: DEMO_CREDS.recipientOpenId,
      creds: DEMO_CREDS
    }),
    broadcast: async () => ({}) as never,
    notifyDesktop: async () => {}
  } as unknown as WorkerContext

  const feishu = {
    sendCard: async (_creds: FeishuCredentials, card: Record<string, unknown>) => {
      sendSeq += 1
      const messageId = `om_sent_${sendSeq}`
      sentCards.push({ messageId, card })
      return { status: 'sent' as const, messageId }
    },
    updateCard: async (_creds: FeishuCredentials, messageId: string, card: Record<string, unknown>) => {
      updatedCards.push({ messageId, card })
      return updateResultFn(messageId)
    }
  } as unknown as FeishuClient

  const deliveries = {
    appendRecord: async (record: DeliveryRecord) => {
      records.push(record)
    }
  } as unknown as DeliveryService

  const poller = new NeedsYouPoller(
    ctx,
    feishu,
    deliveries,
    opts.execOrca,
    async () => opts.selectedBots ?? ['Assistant'],
    opts.presence
  )

  return {
    poller,
    storage,
    sentCards,
    updatedCards,
    logs,
    setNow: (ms: number) => {
      now = ms
    },
    setUpdateResult: (fn) => {
      updateResultFn = fn
    }
  }
}

function cardHasButtons(card: Record<string, unknown>): boolean {
  const elements = (card.elements ?? []) as Array<{ tag?: string }>
  return elements.some((el) => el.tag === 'action')
}

function cardText(card: Record<string, unknown>): string {
  const header = (card.header as { title?: { content?: string } } | undefined)?.title?.content ?? ''
  const elements = (card.elements ?? []) as Array<{ tag?: string; content?: string }>
  const body = elements
    .filter((el) => el.tag === 'markdown' && typeof el.content === 'string')
    .map((el) => el.content)
    .join('\n')
  return `${header}\n${body}`
}

describe('NeedsYouPoller tracked card reconciliation', () => {
  test('updates card to handled-in-Orca with owner answer when item leaves Needs you, and only closes once', async () => {
    const showCalls: string[] = []
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_card_42',
          itemNumber: 42,
          botName: 'Assistant',
          title: 'Choose deploy target',
          askEventIds: ['e10'],
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        if (args[1] === 'item' && args[2] === 'show') {
          showCalls.push(args[3])
          return JSON.stringify({
            ok: true,
            result: {
              item: { uid: 'u42', number: 42, title: 'Choose deploy target', status: 'in_progress' },
              events: [
                {
                  id: 'e10',
                  kind: 'commented',
                  actor: { kind: 'bot' },
                  data: { ask: { context: '', questions: [{ prompt: 'Region?', options: [{ label: 'Singapore' }] }] } }
                },
                { id: 'e11', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'Singapore', answers: 'e10' } },
                { id: 'e12', kind: 'status', data: { from: 'needs_you', to: 'in_progress' } }
              ]
            }
          })
        }
        return JSON.stringify({ ok: true })
      }
    })

    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(harness.updatedCards[0].messageId, 'om_card_42')
    assert.equal(cardHasButtons(harness.updatedCards[0].card), false)
    const text = cardText(harness.updatedCards[0].card)
    assert.ok(text.includes('已在 Orca 处理：#42 Choose deploy target'))
    assert.ok(text.includes('进行中'))
    assert.ok(text.includes('Singapore'))

    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'handled_in_orca')
    assert.ok(typeof stored[0].closedAt === 'number')

    // Second poll must not query item show or update the card again
    await harness.poller.poll()
    assert.deepEqual(showCalls, ['42'])
    assert.equal(harness.updatedCards.length, 1)
  })

  test('omits answer line when item leaves Needs you without an owner answer (e.g. cancelled)', async () => {
    const harness = createHarness({
      lang: 'en',
      initialCards: [
        {
          messageId: 'om_card_50',
          itemNumber: 50,
          botName: 'Assistant',
          title: 'Old task',
          askEventIds: ['e1'],
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        return JSON.stringify({
          ok: true,
          result: {
            item: { uid: 'u50', number: 50, title: 'Old task', status: 'cancelled' },
            events: [
              { id: 'e1', kind: 'commented', actor: { kind: 'bot' }, data: { ask: { context: '', questions: [{ prompt: 'Proceed?', options: [{ label: 'Yes' }] }] } } },
              { id: 'e2', kind: 'status', data: { from: 'needs_you', to: 'cancelled' } }
            ]
          }
        })
      }
    })

    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(cardHasButtons(harness.updatedCards[0].card), false)
    const text = cardText(harness.updatedCards[0].card)
    assert.ok(text.includes('Handled in Orca: #50 Old task'))
    assert.ok(text.includes('Cancelled'))
    assert.ok(!text.includes('Your answer'))
  })

  test('updates superseded card when a new question replaces it, sends new card, and calls item show only once', async () => {
    const showCalls: string[] = []
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_old_q',
          itemNumber: 42,
          botName: 'Assistant',
          title: 'Choose deploy target',
          askEventIds: ['e10'],
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({
            ok: true,
            result: {
              items: [{ uid: 'u42', number: 42, title: 'Choose deploy target', status: 'needs_you' }]
            }
          })
        }
        if (args[1] === 'item' && args[2] === 'show') {
          showCalls.push(args[3])
          return JSON.stringify({
            ok: true,
            result: {
              item: { uid: 'u42', number: 42, title: 'Choose deploy target', status: 'needs_you' },
              events: [
                { id: 'e10', kind: 'commented', data: { ask: { context: '', questions: [{ prompt: 'Old Q', options: [{ label: 'A' }] }] } } },
                { id: 'e11', kind: 'commented', data: { ask: { context: '', questions: [{ prompt: 'New Q', options: [{ label: 'B' }] }] } } }
              ]
            }
          })
        }
        return JSON.stringify({ ok: true })
      }
    })

    await harness.poller.poll()

    // Only one `orca bot item show 42` for the entire poll (shared between sending new card and reconciling old card)
    assert.deepEqual(showCalls, ['42'])
    // New card sent for e11
    assert.equal(harness.sentCards.length, 1)
    assert.equal(cardHasButtons(harness.sentCards[0].card), true)
    // Old card updated to superseded without buttons
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(harness.updatedCards[0].messageId, 'om_old_q')
    assert.equal(cardHasButtons(harness.updatedCards[0].card), false)
    const text = cardText(harness.updatedCards[0].card)
    assert.ok(text.includes('问题已更新：#42 Choose deploy target'))
    assert.ok(text.includes('这个问题已在 Orca 回答或已被新问题替换'))

    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    const oldCard = stored.find((c) => c.messageId === 'om_old_q')
    const newCard = stored.find((c) => c.messageId === harness.sentCards[0].messageId)
    assert.equal(oldCard?.closedReason, 'superseded')
    assert.equal(newCard?.closedReason, undefined)
  })

  test('updates card when item is deleted (not_found)', async () => {
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_deleted',
          itemNumber: 77,
          botName: 'Assistant',
          title: 'Vanished item',
          askEventIds: ['e1'],
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        return JSON.stringify({ ok: false, error: { code: 'not_found', message: 'No item 77' } })
      }
    })

    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(harness.updatedCards[0].messageId, 'om_deleted')
    assert.equal(cardHasButtons(harness.updatedCards[0].card), false)
    const text = cardText(harness.updatedCards[0].card)
    assert.ok(text.includes('事项已不存在：#77 Vanished item'))
    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'not_found')
  })

  test('comment-only card stays open during Needs you and updates once item leaves Needs you', async () => {
    let status = 'needs_you'
    let events: unknown[] = [
      { id: 'e1', kind: 'commented', actor: { kind: 'bot' }, data: { text: 'Please check the preview.' } },
      { id: 'e2', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } }
    ]

    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_comment_only',
          itemNumber: 15,
          botName: 'Assistant',
          title: 'Review preview',
          askEventIds: [],
          needsYouEventId: 'e2',
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        return JSON.stringify({
          ok: true,
          result: {
            item: { uid: 'u15', number: 15, title: 'Review preview', status },
            events
          }
        })
      }
    })

    // Still in Needs you (same round) -> no update
    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, 0)

    // Owner replies in Orca and item moves to done -> card updated
    status = 'done'
    events = [
      ...events,
      { id: 'e3', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'Looks good' } },
      { id: 'e4', kind: 'status', data: { from: 'needs_you', to: 'done' } }
    ]
    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(harness.updatedCards[0].messageId, 'om_comment_only')
    const text = cardText(harness.updatedCards[0].card)
    assert.ok(text.includes('已在 Orca 处理：#15 Review preview'))
    assert.ok(text.includes('已完成'))
    assert.ok(text.includes('Looks good'))
  })

  test('never overwrites or queries cards already replied to from Feishu', async () => {
    const showCalls: string[] = []
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_replied',
          itemNumber: 88,
          botName: 'Assistant',
          title: 'Already replied in Feishu',
          askEventIds: ['e10'],
          createdAt: 1_700_000_000_000,
          closedAt: 1_700_000_010_000,
          closedReason: 'replied'
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        if (args[1] === 'item' && args[2] === 'show') {
          showCalls.push(args[3])
        }
        return JSON.stringify({
          ok: true,
          result: {
            item: { uid: 'u88', number: 88, title: 'Already replied in Feishu', status: 'done' },
            events: []
          }
        })
      }
    })

    await harness.poller.poll()
    assert.equal(showCalls.length, 0)
    assert.equal(harness.updatedCards.length, 0)
    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'replied')
  })

  test('reconciles legacy tracked cards stored without new fields', async () => {
    const legacyRaw = [
      {
        messageId: 'om_legacy_card',
        itemNumber: 21,
        botName: 'Assistant',
        title: 'Legacy Needs you',
        askEventIds: ['e1'],
        createdAt: 1_700_000_000_000
      }
    ]
    const harness = createHarness({
      initialCards: legacyRaw,
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        return JSON.stringify({
          ok: true,
          result: {
            item: { uid: 'u21', number: 21, title: 'Legacy Needs you', status: 'done' },
            events: []
          }
        })
      }
    })

    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(harness.updatedCards[0].messageId, 'om_legacy_card')
    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'handled_in_orca')
  })

  test('stops tracking cards older than 30 days without querying Orca or updating Feishu', async () => {
    const showCalls: string[] = []
    const now = 1_700_000_000_000 + TRACKED_CARD_MAX_AGE_MS + 1000
    const harness = createHarness({
      now,
      initialCards: [
        {
          messageId: 'om_ancient',
          itemNumber: 5,
          botName: 'Assistant',
          title: 'Very old item',
          askEventIds: ['e1'],
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        if (args[1] === 'item' && args[2] === 'show') {
          showCalls.push(args[3])
        }
        return JSON.stringify({ ok: true })
      }
    })

    await harness.poller.poll()
    assert.equal(showCalls.length, 0)
    assert.equal(harness.updatedCards.length, 0)
    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'expired')
  })

  test('logs card update failures, retries on next polls, and gives up after consecutive failures', async () => {
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_flaky',
          itemNumber: 33,
          botName: 'Assistant',
          title: 'Flaky update',
          askEventIds: ['e1'],
          createdAt: 1_700_000_000_000
        } satisfies TrackedNeedsYouCard
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        return JSON.stringify({
          ok: true,
          result: {
            item: { uid: 'u33', number: 33, title: 'Flaky update', status: 'done' },
            events: []
          }
        })
      }
    })
    harness.setUpdateResult(() => ({ ok: false, error: 'HTTP 500' }))

    for (let i = 0; i < MAX_CARD_UPDATE_FAILURES; i++) {
      await harness.poller.poll()
    }
    assert.equal(harness.updatedCards.length, MAX_CARD_UPDATE_FAILURES)
    assert.ok(harness.logs.some((line) => line.includes('Gave up updating card')))

    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'update_failed')

    // Subsequent poll must not retry anymore
    await harness.poller.poll()
    assert.equal(harness.updatedCards.length, MAX_CARD_UPDATE_FAILURES)
  })

  test('treats a pre-upgrade card with askEventIds as replied when reply history matches', async () => {
    const showCalls: string[] = []
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_pre_upgrade_ask',
          itemNumber: 61,
          botName: 'Assistant',
          title: 'Pre-upgrade ask',
          askEventIds: ['e61'],
          createdAt: 1_700_000_000_000
        }
      ],
      initialReplyHistory: [
        {
          id: 'r1',
          timestamp: 1_700_000_005_000,
          itemNumber: 61,
          askEventId: 'e61',
          answer: 'Yes',
          source: 'button',
          status: 'replied'
        }
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        if (args[1] === 'item' && args[2] === 'show') {
          showCalls.push(args[3])
        }
        return JSON.stringify({
          ok: true,
          result: { item: { uid: 'u61', number: 61, title: 'Pre-upgrade ask', status: 'done' }, events: [] }
        })
      }
    })

    await harness.poller.poll()
    assert.equal(showCalls.length, 0)
    assert.equal(harness.updatedCards.length, 0)
    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored[0].closedReason, 'replied')
    assert.ok(typeof stored[0].closedAt === 'number')
  })

  test('treats a pre-upgrade comment-only card as replied only when reply falls before the next card for the same item', async () => {
    const showCalls: string[] = []
    const harness = createHarness({
      initialCards: [
        {
          messageId: 'om_comment_round1',
          itemNumber: 62,
          botName: 'Assistant',
          title: 'Comment-only item',
          askEventIds: [],
          createdAt: 1_700_000_000_000
        },
        {
          messageId: 'om_comment_round2',
          itemNumber: 62,
          botName: 'Assistant',
          title: 'Comment-only item',
          askEventIds: [],
          createdAt: 1_700_000_010_000
        }
      ],
      initialReplyHistory: [
        {
          id: 'r1',
          timestamp: 1_700_000_005_000,
          itemNumber: 62,
          answer: 'Proceed',
          source: 'quote',
          status: 'replied'
        }
      ],
      execOrca: async (args) => {
        if (args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        if (args[1] === 'item' && args[2] === 'show') {
          showCalls.push(args[3])
        }
        return JSON.stringify({
          ok: true,
          result: { item: { uid: 'u62', number: 62, title: 'Comment-only item', status: 'done' }, events: [] }
        })
      }
    })

    await harness.poller.poll()
    // Round 1 matched the reply at +5s (between round 1 and round 2) -> closed as replied without updating Feishu
    // Round 2 had no reply at/after +10s -> queried and updated as handled_in_orca
    assert.deepEqual(showCalls, ['62'])
    assert.equal(harness.updatedCards.length, 1)
    assert.equal(harness.updatedCards[0].messageId, 'om_comment_round2')

    const stored = parseCardMap(harness.storage.get(STORAGE_KEYS.cardMap))
    assert.equal(stored.find((c) => c.messageId === 'om_comment_round1')?.closedReason, 'replied')
    assert.equal(stored.find((c) => c.messageId === 'om_comment_round2')?.closedReason, 'handled_in_orca')
  })

  test('formats planned status in zh and en and falls back to the raw value for unknown statuses', () => {
    const zhPlanned = buildClosedNeedsYouCard(
      { reason: 'handled_in_orca', botName: 'Assistant', itemNumber: 10, title: 'Roadmap', status: 'planned' },
      translator('zh')
    )
    assert.ok(cardText(zhPlanned).includes('已计划'))

    const enPlanned = buildClosedNeedsYouCard(
      { reason: 'handled_in_orca', botName: 'Assistant', itemNumber: 10, title: 'Roadmap', status: 'planned' },
      translator('en')
    )
    assert.ok(cardText(enPlanned).includes('Planned'))

    const unknownStatus = buildClosedNeedsYouCard(
      { reason: 'handled_in_orca', botName: 'Assistant', itemNumber: 10, title: 'Roadmap', status: 'archived_later' },
      translator('en')
    )
    assert.ok(cardText(unknownStatus).includes('archived_later'))
  })
})

describe('NeedsYouPoller hold while the owner is at Orca', () => {
  const HOLD_SETTINGS = { needsYouHoldWhenActive: true, needsYouActiveIdleMinutes: 5, needsYouHoldMaxMinutes: 10 }

  function needsYouOrca(state: { status: string }): ExecOrcaFn {
    return async (args) => {
      if (args[1] === 'item' && args[2] === 'list') {
        const items = state.status === 'needs_you'
          ? [{ uid: 'u7', number: 7, title: 'Pick a name', status: 'needs_you' }]
          : []
        return JSON.stringify({ ok: true, result: { items } })
      }
      if (args[1] === 'item' && args[2] === 'show') {
        return JSON.stringify({
          ok: true,
          result: {
            item: { uid: 'u7', number: 7, title: 'Pick a name', status: state.status },
            events: [
              { id: 'n1', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } },
              { id: 'q1', kind: 'commented', actor: { kind: 'bot' }, data: { ask: { context: '', questions: [{ prompt: 'Which?', options: [{ label: 'A' }] }] } } }
            ]
          }
        })
      }
      return JSON.stringify({ ok: true })
    }
  }

  function probe(state: { presence: Presence['status'] }, thresholds: number[] = []): PresenceProbe {
    return async (idleThresholdSeconds) => {
      thresholds.push(idleThresholdSeconds)
      return { status: state.presence }
    }
  }

  test('holds the card while present and sends it once the owner steps away', async () => {
    const orca = { status: 'needs_you' }
    const who = { presence: 'present' as Presence['status'] }
    const thresholds: number[] = []
    const harness = createHarness({ execOrca: needsYouOrca(orca), settings: HOLD_SETTINGS, presence: probe(who, thresholds) })

    await harness.poller.poll()
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 0)
    assert.equal(thresholds[0], 300)
    assert.equal(harness.logs.filter((l) => l.includes('Holding card')).length, 1)

    who.presence = 'away'
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 1)
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 1)
  })

  test('sends anyway after the longest hold even while present', async () => {
    const start = 1_700_000_000_000
    const harness = createHarness({
      now: start,
      execOrca: needsYouOrca({ status: 'needs_you' }),
      settings: HOLD_SETTINGS,
      presence: probe({ presence: 'present' })
    })
    await harness.poller.poll()
    harness.setNow(start + 9 * 60_000)
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 0)
    harness.setNow(start + 10 * 60_000)
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 1)
  })

  test('flushHeld sends held cards at once, and does nothing when none are held', async () => {
    const harness = createHarness({
      execOrca: needsYouOrca({ status: 'needs_you' }),
      settings: HOLD_SETTINGS,
      presence: probe({ presence: 'present' })
    })
    await harness.poller.flushHeld()
    assert.equal(harness.sentCards.length, 0)
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 0)
    await harness.poller.flushHeld()
    assert.equal(harness.sentCards.length, 1)
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 1)
  })

  test('never sends a held card whose item was handled in Orca', async () => {
    const orca = { status: 'needs_you' }
    const who = { presence: 'present' as Presence['status'] }
    const harness = createHarness({ execOrca: needsYouOrca(orca), settings: HOLD_SETTINGS, presence: probe(who) })
    await harness.poller.poll()
    orca.status = 'in_progress'
    await harness.poller.poll()
    who.presence = 'away'
    await harness.poller.poll()
    assert.equal(harness.sentCards.length, 0)
  })

  test('sends at once when presence is unknown, locked or the hold is off', async () => {
    for (const [presence, settings] of [
      ['unknown', HOLD_SETTINGS],
      ['locked', HOLD_SETTINGS],
      ['present', { ...HOLD_SETTINGS, needsYouHoldWhenActive: false }]
    ] as const) {
      const harness = createHarness({
        execOrca: needsYouOrca({ status: 'needs_you' }),
        settings,
        presence: probe({ presence })
      })
      await harness.poller.poll()
      assert.equal(harness.sentCards.length, 1, presence)
    }
  })
})
