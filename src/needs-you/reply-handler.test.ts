import { readFile } from 'node:fs/promises'
import { assert, describe, test } from 'orca/testing'
import { buildNeedsYouCard, buildNeedsYouDedupeKey } from './cards'
import { CARD_ACTION_KIND, extractNeedsYouComment, extractPendingAsks, findNeedsYouEventId, type OrcaBotItem, type OrcaPendingAsk } from './orca-cli'
import { NeedsYouReplyHandler } from './reply-handler'
import { translator } from '../i18n'
import type { ReplyRecord } from '../shared/protocol'
import type { TrackedNeedsYouCard } from '../store/store'

const SAMPLE_ITEM: OrcaBotItem = {
  uid: 'uid-42',
  number: 42,
  title: 'Choose deploy target',
  status: 'needs_you',
  owner: { botId: 'b1', name: 'Assistant' },
  chat: { id: 'chat-123' }
}

const SAMPLE_ASKS: OrcaPendingAsk[] = [
  {
    askEventId: 'e10',
    context: 'Release v0.2',
    prompt: 'Which region first?',
    options: [
      { label: 'Singapore', detail: 'Lowest latency' },
      { label: 'Tokyo' }
    ],
    recommended: 0
  },
  {
    askEventId: 'e11',
    context: '',
    prompt: 'Any rollout notes?',
    options: [],
    recommended: null
  }
]

describe('Needs-you interactive cards and secure reply handler', () => {
  test('extractPendingAsks keeps only the latest unanswered ask and skips answered ones', () => {
    const events = [
      {
        id: 'e1',
        data: { ask: { context: 'old', questions: [{ prompt: 'Old Q', options: [{ label: 'Yes' }] }] } }
      },
      { id: 'e2', data: { answers: 'e1' } },
      {
        id: 'e3',
        data: { ask: { context: '', questions: [{ prompt: 'Replaced Q', options: [{ label: 'X' }] }] } }
      },
      {
        id: 'e4',
        data: {
          ask: {
            context: 'ctx1',
            questions: [{ prompt: 'Q1', options: [{ label: 'A' }, { label: 'B' }], recommended: 1 }]
          }
        }
      }
    ]
    const pending = extractPendingAsks(events)
    assert.equal(pending.length, 1)
    assert.equal(pending[0].askEventId, 'e4')
    assert.equal(pending[0].recommended, 1)

    assert.deepEqual(extractPendingAsks([...events, { id: 'e5', data: { answers: 'e4' } }]), [])
  })

  test('extractPendingAsks drops questions closed by leaving Needs you, even if never answered', () => {
    const ask = (id: string, prompt: string) => ({
      id,
      kind: 'commented',
      data: { ask: { context: '', questions: [{ prompt, options: [{ label: 'A' }, { label: 'B' }] }] } }
    })
    const status = (id: string, from: string, to: string) => ({ id, kind: 'status', data: { from, to } })
    const events = [
      ask('e1', 'Unanswered, then dropped by the bot'),
      status('e2', 'waiting', 'needs_you'),
      status('e3', 'needs_you', 'in_progress'),
      ask('e4', 'Answered'),
      status('e5', 'in_progress', 'needs_you'),
      { id: 'e6', kind: 'commented', data: { text: 'A', answers: 'e4' } },
      status('e7', 'needs_you', 'in_progress'),
      { id: 'e8', kind: 'commented', data: { text: 'Comment only, no question' } },
      status('e9', 'in_progress', 'needs_you')
    ]
    // Needs you with only a comment: no question, so no buttons from e1.
    assert.deepEqual(extractPendingAsks(events), [])

    // Staying in Needs you (needs_you -> needs_you) keeps the open question.
    const stay = [ask('e1', 'Q'), status('e2', 'in_progress', 'needs_you'), status('e3', 'needs_you', 'needs_you')]
    assert.deepEqual(
      extractPendingAsks(stay).map((a) => a.askEventId),
      ['e1']
    )
  })

  test('buildNeedsYouCard highlights recommended option and never puts answer text in button value', () => {
    const card = buildNeedsYouCard('Assistant', SAMPLE_ITEM, SAMPLE_ASKS)
    const header = card.header as { title: { content: string } }
    assert.equal(header.title.content, '[Assistant · Needs you] #42 Choose deploy target')

    const elements = card.elements as Array<{ tag: string; actions?: Array<Record<string, unknown>> }>
    const actionBlocks = elements.filter((e) => e.tag === 'action')
    // Only ask #1 has options; ask #2 has no options so no button block
    assert.equal(actionBlocks.length, 1)
    const buttons = actionBlocks[0].actions ?? []
    assert.equal(buttons.length, 2)
    assert.equal(buttons[0].type, 'primary')
    assert.equal(buttons[1].type, 'default')
    assert.deepEqual(buttons[0].value, {
      kind: CARD_ACTION_KIND,
      botName: 'Assistant',
      itemNumber: 42,
      askEventId: 'e10',
      optionIndex: 0
    })
    // Security: answer label must NOT be in button value
    assert.ok(!JSON.stringify(buttons[0].value).includes('Singapore'))

    // Dedupe key includes bot name so different bots never collide
    const keyAssistant = buildNeedsYouDedupeKey('Assistant', SAMPLE_ITEM, SAMPLE_ASKS)
    const keyResearcher = buildNeedsYouDedupeKey('Researcher', SAMPLE_ITEM, SAMPLE_ASKS)
    assert.notEqual(keyAssistant, keyResearcher)
  })

  test('a Needs you without a question shows the bot comment and no buttons', () => {
    const events = [
      { id: 'e1', kind: 'commented', actor: { kind: 'bot' }, data: { text: 'Earlier round' } },
      { id: 'e2', kind: 'status', data: { from: 'needs_you', to: 'in_progress' } },
      { id: 'e3', kind: 'commented', actor: { kind: 'bot' }, data: { text: 'Pick the next step in Orca when ready.' } },
      { id: 'e4', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } }
    ]
    const comment = extractNeedsYouComment(events)
    assert.equal(comment, 'Pick the next step in Orca when ready.')
    assert.equal(
      extractNeedsYouComment([...events, { id: 'e5', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'mine' } }]),
      comment
    )
    assert.equal(extractNeedsYouComment(events.slice(0, 2)), undefined)

    const card = buildNeedsYouCard('Assistant', SAMPLE_ITEM, extractPendingAsks(events), translator('en'), comment)
    const elements = card.elements as Array<{ tag: string; content?: string; elements?: Array<{ content: string }> }>
    assert.equal(elements.filter((e) => e.tag === 'action').length, 0)
    assert.equal(elements[0].content, 'Pick the next step in Orca when ready.')
    assert.equal(elements.at(-1)?.elements?.[0].content, translator('en')('card.quoteHintNoOptions'))
  })

  test('comment-only Needs you gets a new dedupe key each time the item enters Needs you', () => {
    const status = (id: string, from: string, to: string) => ({ id, kind: 'status', data: { from, to } })
    const events = [status('e1', 'in_progress', 'needs_you'), status('e2', 'needs_you', 'in_progress')]
    const first = findNeedsYouEventId(events)
    const second = findNeedsYouEventId([...events, status('e3', 'in_progress', 'needs_you')])
    assert.equal(first, 'e1')
    assert.equal(second, 'e3')
    assert.notEqual(
      buildNeedsYouDedupeKey('Assistant', SAMPLE_ITEM, [], first),
      buildNeedsYouDedupeKey('Assistant', SAMPLE_ITEM, [], second)
    )
    assert.equal(findNeedsYouEventId('not events'), undefined)
  })

  test('button click validates owner open_id, bot allowlist, writes back once (idempotent), and updates card', async () => {
    const orcaCalls: Array<readonly string[]> = []
    const mailBodies: string[] = []
    const cardUpdates: Array<{ messageId: string; card: Record<string, unknown> }> = []
    const markedReplied: string[] = []
    const callOrder: string[] = []
    const replies: ReplyRecord[] = []
    const logs: string[] = []

    const handler = new NeedsYouReplyHandler({
      getRecipientOpenId: async () => 'ou_owner',
      getSelectedBots: async () => ['Assistant'],
      findTrackedCard: async () => undefined,
      markCardReplied: async (messageId) => {
        callOrder.push('markCardReplied')
        markedReplied.push(messageId)
      },
      updateCard: async (messageId, card) => {
        callOrder.push('updateCard')
        cardUpdates.push({ messageId, card })
        return { ok: true }
      },
      recordReply: async (r) => {
        replies.push(r)
      },
      log: (m) => logs.push(m),
      execOrca: async (args) => {
        orcaCalls.push(args)
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
          return JSON.stringify({
            ok: true,
            result: {
              item: SAMPLE_ITEM,
              events: [
                {
                  id: 'e10',
                  data: {
                    ask: {
                      context: 'Release v0.2',
                      questions: [
                        {
                          prompt: 'Which region first?',
                          options: [{ label: 'Singapore' }, { label: 'Tokyo' }],
                          recommended: 0
                        }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
        const bodyIdx = args.indexOf('--body-file')
        if (bodyIdx >= 0 && args[bodyIdx + 1]) {
          mailBodies.push(await readFile(args[bodyIdx + 1], 'utf8'))
        }
        return JSON.stringify({ ok: true, result: { id: 'msg_1' } })
      }
    })

    // 1. Unauthorized open_id is rejected without touching Orca
    const unauth = await handler.handleEvent({
      header: { event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: 'ou_stranger' },
        action: {
          value: { kind: CARD_ACTION_KIND, botName: 'Assistant', itemNumber: 42, askEventId: 'e10', optionIndex: 0 }
        },
        context: { open_message_id: 'om_card_1' }
      }
    })
    assert.equal((unauth as { toast: { type: string } }).toast.type, 'error')
    assert.equal(orcaCalls.length, 0)

    // 2. Unselected bot is rejected without touching Orca
    const wrongBot = await handler.handleEvent({
      header: { event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: 'ou_owner' },
        action: {
          value: { kind: CARD_ACTION_KIND, botName: 'OtherBot', itemNumber: 42, askEventId: 'e10', optionIndex: 0 }
        },
        context: { open_message_id: 'om_card_1' }
      }
    })
    assert.equal((wrongBot as { toast: { type: string } }).toast.type, 'error')
    assert.equal(orcaCalls.length, 0)

    // 3. Valid click writes back, updates card, returns green card + success toast
    const okResp = await handler.handleEvent({
      header: { event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: 'ou_owner' },
        action: {
          value: { kind: CARD_ACTION_KIND, botName: 'Assistant', itemNumber: 42, askEventId: 'e10', optionIndex: 0 }
        },
        context: { open_message_id: 'om_card_1' }
      }
    })
    assert.equal((okResp as { toast: { type: string } }).toast.type, 'success')
    assert.equal(cardUpdates.length, 1)
    assert.equal(cardUpdates[0].messageId, 'om_card_1')
    assert.equal((cardUpdates[0].card.header as { template: string }).template, 'green')
    assert.deepEqual(markedReplied, ['om_card_1'])
    assert.deepEqual(callOrder, ['markCardReplied', 'updateCard'])
    assert.equal(replies.length, 1)
    assert.equal(replies[0].answer, 'Singapore')
    assert.equal(replies[0].status, 'replied')
    const send = orcaCalls.find((a) => a[0] === 'orchestration' && a[1] === 'send') ?? []
    // Mail goes to the chat that owns the item (or the Home Chat once it is closed), never to a fixed chat id.
    assert.equal(send[send.indexOf('--to') + 1], 'bot:Assistant')
    assert.equal(send[send.indexOf('--item') + 1], '42')
    assert.equal(send[send.indexOf('--type') + 1], 'handoff')
    assert.ok(!send.includes('--chat'))
    assert.equal(mailBodies.length, 1)
    assert.ok(mailBodies[0].includes('orca bot item show 42'))
    assert.ok(
      mailBodies[0].includes(
        "orca bot item set 42 --expected-version <Version> --status in-progress --comment 'You said in Feishu: Singapore'"
      )
    )
    assert.ok(mailBodies[0].includes('Move it to in-progress first'))

    // 4. Duplicate click is idempotent (no second orchestration send)
    const sendCountBefore = orcaCalls.filter((a) => a[0] === 'orchestration').length
    const dupResp = await handler.handleEvent({
      header: { event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: 'ou_owner' },
        action: {
          value: { kind: CARD_ACTION_KIND, botName: 'Assistant', itemNumber: 42, askEventId: 'e10', optionIndex: 0 }
        },
        context: { open_message_id: 'om_card_1' }
      }
    })
    assert.equal((dupResp as { toast: { type: string } }).toast.type, 'info')
    assert.equal(orcaCalls.filter((a) => a[0] === 'orchestration').length, sendCountBefore)
  })

  test('quoted DM reply only accepts tracked Needs-you cards from owner and ignores free-form chat', async () => {
    const tracked: TrackedNeedsYouCard = {
      messageId: 'om_tracked_42',
      itemNumber: 42,
      botName: 'Assistant',
      title: 'Choose deploy target',
      askEventIds: ['e10'],
      createdAt: 1000
    }
    const replies: ReplyRecord[] = []
    const logs: string[] = []

    const handler = new NeedsYouReplyHandler({
      getRecipientOpenId: async () => 'ou_owner',
      getSelectedBots: async () => ['Assistant'],
      findTrackedCard: async (id) => (id === tracked.messageId ? tracked : undefined),
      updateCard: async () => ({ ok: true }),
      recordReply: async (r) => {
        replies.push(r)
      },
      log: (m) => logs.push(m),
      execOrca: async (args) => {
        if (args[0] === 'bot') {
          return JSON.stringify({
            ok: true,
            result: {
              item: SAMPLE_ITEM,
              events: [
                {
                  id: 'e10',
                  data: {
                    ask: {
                      context: '',
                      questions: [
                        { prompt: 'Which region?', options: [{ label: 'Singapore' }, { label: 'Tokyo' }] }
                      ]
                    }
                  }
                }
              ]
            }
          })
        }
        return JSON.stringify({ ok: true })
      }
    })

    // Stranger DM -> ignored, message content NOT logged
    await handler.handleEvent({
      header: { event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_id: { open_id: 'ou_stranger' } },
        message: {
          chat_type: 'p2p',
          message_type: 'text',
          parent_id: 'om_tracked_42',
          content: JSON.stringify({ text: 'SECRET_STRANGER_TEXT' })
        }
      }
    })
    assert.equal(replies.length, 0)
    assert.ok(!logs.join('\n').includes('SECRET_STRANGER_TEXT'))

    // Unquoted DM from owner (free-form chat) -> ignored
    await handler.handleEvent({
      header: { event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_id: { open_id: 'ou_owner' } },
        message: {
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: 'hello bot' })
        }
      }
    })
    assert.equal(replies.length, 0)

    // Quoted DM from owner with "2" -> resolves to option #2 ("Tokyo")
    await handler.handleEvent({
      header: { event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_id: { open_id: 'ou_owner' } },
        message: {
          chat_type: 'p2p',
          message_type: 'text',
          parent_id: 'om_tracked_42',
          content: JSON.stringify({ text: '2' })
        }
      }
    })
    assert.equal(replies.length, 1)
    assert.equal(replies[0].answer, 'Tokyo')
    assert.equal(replies[0].source, 'quote')
    assert.equal(replies[0].status, 'replied')
  })

  test('quote replies go to the question their card showed, and comment-only cards are answered per card', async () => {
    const cards: Record<string, TrackedNeedsYouCard> = {
      om_old: { messageId: 'om_old', itemNumber: 42, botName: 'Assistant', title: 'T', askEventIds: ['e1'], createdAt: 1 },
      om_note1: { messageId: 'om_note1', itemNumber: 42, botName: 'Assistant', title: 'T', askEventIds: [], createdAt: 2 },
      om_note2: { messageId: 'om_note2', itemNumber: 42, botName: 'Assistant', title: 'T', askEventIds: [], createdAt: 3 }
    }
    let events: unknown[] = []
    const sends: string[] = []
    const replies: ReplyRecord[] = []
    const handler = new NeedsYouReplyHandler({
      getRecipientOpenId: async () => 'ou_owner',
      getSelectedBots: async () => ['Assistant'],
      findTrackedCard: async (id) => cards[id],
      updateCard: async () => ({ ok: true }),
      recordReply: async (r) => {
        replies.push(r)
      },
      execOrca: async (args) => {
        if (args[0] === 'bot') return JSON.stringify({ ok: true, result: { item: SAMPLE_ITEM, events } })
        sends.push(args.join(' '))
        return JSON.stringify({ ok: true })
      }
    })
    const quote = (parentId: string, text: string) =>
      handler.handleEvent({
        header: { event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_id: { open_id: 'ou_owner' } },
          message: { chat_type: 'p2p', message_type: 'text', parent_id: parentId, content: JSON.stringify({ text }) }
        }
      })

    // An old card's "2" is not mapped onto the newer question e5 it never showed.
    events = [
      { id: 'e5', kind: 'commented', data: { ask: { context: '', questions: [{ prompt: 'New Q', options: [{ label: 'N1' }, { label: 'N2' }] }] } } }
    ]
    await quote('om_old', '2')
    assert.equal(replies.at(-1)?.answer, '2')
    assert.equal(replies.at(-1)?.askEventId, undefined)

    // Two comment-only rounds on the same item: each card's reply is sent.
    events = [{ id: 'e9', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } }]
    await quote('om_note1', 'first answer')
    await quote('om_note2', 'second answer')
    assert.deepEqual(
      replies.slice(-2).map((r) => [r.botName, r.answer, r.status]),
      [
        ['Assistant', 'first answer', 'replied'],
        ['Assistant', 'second answer', 'replied']
      ]
    )
    assert.equal(sends.length, 3)
  })

  test('a failed write-back says why in the toast', async () => {
    const replies: ReplyRecord[] = []
    const cardUpdates: string[] = []
    let sendError: Error = new Error('')
    const handler = new NeedsYouReplyHandler({
      getRecipientOpenId: async () => 'ou_owner',
      getSelectedBots: async () => ['Assistant'],
      findTrackedCard: async () => undefined,
      updateCard: async (messageId) => {
        cardUpdates.push(messageId)
        return { ok: true }
      },
      recordReply: async (r) => {
        replies.push(r)
      },
      getTranslate: () => translator('zh'),
      execOrca: async (args) => {
        if (args[0] === 'bot') {
          return JSON.stringify({
            ok: true,
            result: {
              item: SAMPLE_ITEM,
              events: [
                {
                  id: 'e10',
                  data: { ask: { context: '', questions: [{ prompt: 'Q', options: [{ label: 'Yes' }] }] } }
                }
              ]
            }
          })
        }
        throw sendError
      }
    })
    const click = () =>
      handler.handleEvent({
        header: { event_type: 'card.action.trigger' },
        event: {
          operator: { open_id: 'ou_owner' },
          action: {
            value: { kind: CARD_ACTION_KIND, botName: 'Assistant', itemNumber: 42, askEventId: 'e10', optionIndex: 0 }
          },
          context: { open_message_id: 'om_card_1' }
        }
      }) as Promise<{ toast: { type: string; content: string } }>

    sendError = new Error(
      'Command failed: orca orchestration send --body-file /tmp/body.txt\n' +
        'error: session_caller_not_live: Agent session c1 has ended: its chat was closed. No message was sent.\n'
    )
    const closed = await click()
    assert.equal(closed.toast.type, 'error')
    assert.equal(closed.toast.content, '#42 写回 Orca 失败：要发往的对话已关闭，消息没有发出。可以直接在 Orca 里回答。')
    assert.equal(cardUpdates.length, 0)
    assert.equal(replies[0].status, 'failed')

    sendError = new Error('Command failed: orca orchestration send\nerror: bot_not_found: No bot named Assistant\n')
    const other = await click()
    assert.equal(other.toast.content, '#42 写回 Orca 失败：No bot named Assistant.可以直接在 Orca 里回答。')
  })
})
