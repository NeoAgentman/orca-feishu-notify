// Tests for plugin storage helpers, including backwards-compatible tracked card parsing.
import { assert, describe, test } from 'orca/testing'
import {
  isCardClosed,
  markCardClosed,
  parseCardMap,
  parseHistory,
  parseReplyHistory,
  recordCardUpdateFailure,
  type TrackedNeedsYouCard
} from './store'

describe('store tracked card map', () => {
  test('reads legacy tracked cards without new fields and preserves valid optional fields', () => {
    const raw = [
      // Legacy record from v0.4.3 (no needsYouEventId, closedAt, closedReason, updateFailures)
      {
        messageId: 'om_legacy_1',
        itemNumber: 12,
        botName: 'Assistant',
        title: 'Legacy item',
        askEventIds: ['e1'],
        createdAt: 1_700_000_000_000
      },
      // Legacy record with missing createdAt and malformed optional fields
      {
        messageId: 'om_legacy_2',
        itemNumber: 13,
        botName: 'Assistant',
        title: 'Legacy without createdAt',
        askEventIds: ['e2', 123],
        closedReason: 'not_a_real_reason',
        updateFailures: -2
      },
      // New record with all fields
      {
        messageId: 'om_new_3',
        itemNumber: 14,
        botName: 'Assistant',
        title: 'Closed item',
        askEventIds: [],
        createdAt: 1_700_000_001_000,
        needsYouEventId: 'e9',
        closedAt: 1_700_000_002_000,
        closedReason: 'handled_in_orca'
      },
      // Invalid entry should be skipped
      { messageId: '', itemNumber: 15, botName: 'Assistant', title: 'Bad', askEventIds: [] }
    ]

    const cards = parseCardMap(raw)
    assert.equal(cards.length, 3)

    assert.deepEqual(cards[0], {
      messageId: 'om_legacy_1',
      itemNumber: 12,
      botName: 'Assistant',
      title: 'Legacy item',
      askEventIds: ['e1'],
      createdAt: 1_700_000_000_000
    })
    assert.equal(isCardClosed(cards[0]), false)

    assert.deepEqual(cards[1], {
      messageId: 'om_legacy_2',
      itemNumber: 13,
      botName: 'Assistant',
      title: 'Legacy without createdAt',
      askEventIds: ['e2'],
      createdAt: 0
    })
    assert.equal(isCardClosed(cards[1]), false)

    assert.deepEqual(cards[2], {
      messageId: 'om_new_3',
      itemNumber: 14,
      botName: 'Assistant',
      title: 'Closed item',
      askEventIds: [],
      createdAt: 1_700_000_001_000,
      needsYouEventId: 'e9',
      closedAt: 1_700_000_002_000,
      closedReason: 'handled_in_orca'
    })
    assert.equal(isCardClosed(cards[2]), true)
  })

  test('markCardClosed sets closedAt and closedReason and clears updateFailures', () => {
    const initial: TrackedNeedsYouCard[] = [
      {
        messageId: 'om_1',
        itemNumber: 1,
        botName: 'Assistant',
        title: 'One',
        askEventIds: ['e1'],
        createdAt: 100,
        updateFailures: 2
      },
      {
        messageId: 'om_2',
        itemNumber: 2,
        botName: 'Assistant',
        title: 'Two',
        askEventIds: ['e2'],
        createdAt: 200
      }
    ]

    const updated = markCardClosed(initial, 'om_1', 'replied', 500)
    assert.equal(updated[0].closedAt, 500)
    assert.equal(updated[0].closedReason, 'replied')
    assert.equal(updated[0].updateFailures, undefined)
    assert.equal(isCardClosed(updated[0]), true)
    assert.equal(isCardClosed(updated[1]), false)
  })

  test('recordCardUpdateFailure counts failures and closes the card once maxFailures is reached', () => {
    let cards: TrackedNeedsYouCard[] = [
      {
        messageId: 'om_1',
        itemNumber: 1,
        botName: 'Assistant',
        title: 'One',
        askEventIds: ['e1'],
        createdAt: 100
      }
    ]

    const r1 = recordCardUpdateFailure(cards, 'om_1', 3, 200)
    assert.equal(r1.failures, 1)
    assert.equal(r1.gaveUp, false)
    assert.equal(isCardClosed(r1.list[0]), false)
    assert.equal(r1.list[0].updateFailures, 1)

    const r2 = recordCardUpdateFailure(r1.list, 'om_1', 3, 300)
    assert.equal(r2.failures, 2)
    assert.equal(r2.gaveUp, false)
    assert.equal(isCardClosed(r2.list[0]), false)
    assert.equal(r2.list[0].updateFailures, 2)

    const r3 = recordCardUpdateFailure(r2.list, 'om_1', 3, 400)
    assert.equal(r3.failures, 3)
    assert.equal(r3.gaveUp, true)
    assert.equal(isCardClosed(r3.list[0]), true)
    assert.equal(r3.list[0].closedReason, 'update_failed')
    assert.equal(r3.list[0].closedAt, 400)
    assert.equal(r3.list[0].updateFailures, undefined)
  })
})

describe('store legacy history compatibility', () => {
  test('reads 0.4.8 delivery and reply records without dropping entries or guessing source', () => {
    const rawDeliveries = [
      { id: 'd1', timestamp: 1, level: 'normal', title: '[Assistant · Needs you] #1 Old', source: 'needs-you', status: 'sent' },
      { id: 'd2', timestamp: 2, level: 'urgent', title: 'Alert', source: 'outbox', status: 'sent' },
      { id: 'd3', timestamp: 3, level: 'normal', title: 'Scoped', source: 'outbox', outboxId: 'bot-a', outboxLabel: 'Bot A', status: 'sent' },
      { id: 'd4', timestamp: 4, level: 'normal', title: 'Test', source: 'panel', status: 'sent' }
    ]
    const deliveries = parseHistory(rawDeliveries)
    assert.equal(deliveries.length, 4)
    assert.equal(deliveries[0].botName, undefined)
    assert.equal(deliveries[1].legacyOutbox, undefined)
    assert.equal(deliveries[2].outboxLabel, 'Bot A')

    const rawReplies = [
      { id: 'r1', timestamp: 1, itemNumber: 5, answer: 'Yes', source: 'button', status: 'replied' },
      { id: 'r2', timestamp: 2, itemNumber: 6, botName: 'Assistant', answer: 'No', source: 'quote', status: 'failed', error: 'timeout' }
    ]
    const replies = parseReplyHistory(rawReplies)
    assert.equal(replies.length, 2)
    assert.equal(replies[0].botName, undefined)
    assert.equal(replies[1].botName, 'Assistant')
  })
})
