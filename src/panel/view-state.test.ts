import { assert, describe, test } from 'orca/testing'
import type { DeliveryRecord, OutboxConfig, PluginStateSnapshot, ReplyRecord, RouteConfig } from '../shared/protocol'
import {
  computeSettingsTabIssues,
  deliverySender,
  formatDeliveryTitleForSender,
  getStaleRouteNames,
  hasStaleRoutes,
  isDeliveryAttention,
  isReplyAttention,
  isRouteMissingGroup,
  isSettingsTab,
  nextSettingsTabIndex,
  partitionDeliveries,
  partitionReplies,
  replySender
} from './view-state'

function delivery(overrides: Partial<DeliveryRecord>): DeliveryRecord {
  return {
    id: 'd1',
    timestamp: 1000,
    level: 'normal',
    title: 'Test',
    source: 'outbox',
    status: 'sent',
    ...overrides
  }
}

function reply(overrides: Partial<ReplyRecord>): ReplyRecord {
  return {
    id: 'r1',
    timestamp: 1000,
    itemNumber: 1,
    answer: 'Yes',
    source: 'button',
    status: 'replied',
    ...overrides
  }
}

function baseState(
  overrides: Partial<
    Pick<
      PluginStateSnapshot,
      | 'configured'
      | 'needsYouEnabled'
      | 'replyEnabled'
      | 'ws'
      | 'needsYouLastError'
      | 'chatList'
      | 'routes'
      | 'outboxes'
    >
  > = {}
) {
  return {
    configured: true,
    needsYouEnabled: true,
    replyEnabled: true,
    ws: { phase: 'connected' as const, reconnectAttempt: 0 },
    needsYouLastError: undefined,
    chatList: { chats: [{ chatId: 'oc_1', name: 'Ops' }], loadedAt: 1000 },
    routes: [{ name: 'ops', chatId: 'oc_1', chatName: 'Ops' }],
    outboxes: [] as OutboxConfig[],
    ...overrides
  }
}

describe('panel view-state helpers', () => {
  test('isSettingsTab validates known tabs only', () => {
    assert.equal(isSettingsTab('general'), true)
    assert.equal(isSettingsTab('groups'), true)
    assert.equal(isSettingsTab('outboxes'), true)
    assert.equal(isSettingsTab('connection'), true)
    assert.equal(isSettingsTab('unknown'), false)
    assert.equal(isSettingsTab(null), false)
  })

  test('partitionDeliveries keeps failed, partial, rejected and fallback visible', () => {
    const items = [
      delivery({ id: 'ok', status: 'sent' }),
      delivery({ id: 'downgraded', status: 'sent', level: 'normal', downgradedFrom: 'urgent' }),
      delivery({ id: 'deduped', status: 'deduped', error: 'dup' }),
      delivery({ id: 'failed', status: 'failed', error: 'boom' }),
      delivery({ id: 'partial', status: 'partial', error: 'urgent failed' }),
      delivery({ id: 'rejected', status: 'rejected', error: 'denied' }),
      delivery({ id: 'fallback', status: 'sent', route: 'ops', fallback: 'group missing' }),
      delivery({ id: 'fallbackDenied', status: 'failed', route: 'ops', fallbackDenied: true })
    ]
    const { attention, normal } = partitionDeliveries(items)
    assert.deepEqual(
      attention.map((i) => i.id),
      ['failed', 'partial', 'rejected', 'fallback', 'fallbackDenied']
    )
    assert.deepEqual(
      normal.map((i) => i.id),
      ['ok', 'downgraded', 'deduped']
    )
    assert.equal(isDeliveryAttention(items[0]), false)
    assert.equal(isDeliveryAttention(items[1]), false)
    assert.equal(isDeliveryAttention(items[2]), false)
    assert.equal(isDeliveryAttention(items[6]), true)
  })

  test('partitionReplies keeps failed and rejected visible', () => {
    const items = [
      reply({ id: 'ok', status: 'replied' }),
      reply({ id: 'dup', status: 'duplicate' }),
      reply({ id: 'rej', status: 'rejected', error: 'forbidden' }),
      reply({ id: 'fail', status: 'failed', error: 'timeout' })
    ]
    const { attention, normal } = partitionReplies(items)
    assert.deepEqual(
      attention.map((i) => i.id),
      ['rej', 'fail']
    )
    assert.deepEqual(
      normal.map((i) => i.id),
      ['ok', 'dup']
    )
    assert.equal(isReplyAttention(items[0]), false)
    assert.equal(isReplyAttention(items[1]), false)
  })

  test('stale route and missing group helpers', () => {
    const routes: RouteConfig[] = [{ name: 'ops', chatId: 'oc_1', chatName: 'Ops' }]
    const outbox: OutboxConfig = {
      id: 'bot-a',
      label: 'Bot A',
      dir: '~/.feishu-notify/outboxes/bot-a',
      enabled: true,
      dmMode: 'none',
      dmCategories: [],
      allowedRoutes: ['ops', 'deleted-route'],
      maxLevel: 'normal'
    }
    assert.deepEqual(getStaleRouteNames(outbox, routes), ['deleted-route'])
    assert.equal(hasStaleRoutes(outbox, routes), true)
    assert.equal(isRouteMissingGroup({ chatList: { chats: [] } }, routes[0]), false)
    assert.equal(isRouteMissingGroup({ chatList: { chats: [], loadedAt: 123 } }, routes[0]), true)
    assert.equal(isRouteMissingGroup({ chatList: { chats: [{ chatId: 'oc_1', name: 'Ops' }], loadedAt: 123 } }, routes[0]), false)
  })

  test('computeSettingsTabIssues ignores features turned off by owner', () => {
    const clean = computeSettingsTabIssues(baseState())
    assert.deepEqual(clean, { general: false, groups: false, outboxes: false, connection: false })

    // Reply intentionally disabled: ws disabled or stale error must not flag Connection
    const replyOff = computeSettingsTabIssues(
      baseState({
        replyEnabled: false,
        ws: { phase: 'disabled', lastError: 'old error', reconnectAttempt: 0 }
      })
    )
    assert.equal(replyOff.connection, false)

    // Needs you intentionally disabled: stale watcher error must not flag General
    const needsYouOff = computeSettingsTabIssues(
      baseState({ needsYouEnabled: false, needsYouLastError: 'old cli error' })
    )
    assert.equal(needsYouOff.general, false)

    // Disabled outbox does not flag Bot Access even if it references a deleted route
    const disabledOutbox: OutboxConfig = {
      id: 'bot-off',
      label: 'Bot Off',
      dir: '~/.feishu-notify/outboxes/bot-off',
      enabled: false,
      dmMode: 'none',
      dmCategories: [],
      allowedRoutes: ['ops', 'deleted-route'],
      maxLevel: 'normal'
    }
    assert.equal(computeSettingsTabIssues(baseState({ outboxes: [disabledOutbox] })).outboxes, false)
    assert.equal(hasStaleRoutes(disabledOutbox, baseState().routes), true)
  })

  test('computeSettingsTabIssues flags real problems per tab', () => {
    assert.equal(computeSettingsTabIssues(baseState({ needsYouLastError: 'cli failed' })).general, true)
    assert.equal(computeSettingsTabIssues(baseState({ chatList: { chats: [], missingScope: true } })).groups, true)
    assert.equal(computeSettingsTabIssues(baseState({ chatList: { chats: [], error: 'network' } })).groups, true)
    assert.equal(
      computeSettingsTabIssues(baseState({ chatList: { chats: [], loadedAt: 1 } })).groups,
      true
    )
    assert.equal(computeSettingsTabIssues(baseState(), { routeNameBad: true }).groups, true)

    const staleOutbox: OutboxConfig = {
      id: 'bot-a',
      label: 'Bot A',
      dir: '~/.feishu-notify/outboxes/bot-a',
      enabled: true,
      dmMode: 'none',
      dmCategories: [],
      allowedRoutes: ['gone'],
      maxLevel: 'normal'
    }
    assert.equal(computeSettingsTabIssues(baseState({ outboxes: [staleOutbox] })).outboxes, true)
    assert.equal(computeSettingsTabIssues(baseState(), { outboxIdBad: true }).outboxes, true)

    assert.equal(computeSettingsTabIssues(baseState({ configured: false })).connection, true)
    assert.equal(
      computeSettingsTabIssues(baseState({ ws: { phase: 'error', reconnectAttempt: 2 } })).connection,
      true
    )
    assert.equal(computeSettingsTabIssues(baseState(), { outboxSettingsError: true }).connection, true)
  })

  test('nextSettingsTabIndex wraps around and supports Home/End', () => {
    assert.equal(nextSettingsTabIndex(0, 'ArrowRight'), 1)
    assert.equal(nextSettingsTabIndex(3, 'ArrowRight'), 0)
    assert.equal(nextSettingsTabIndex(0, 'ArrowLeft'), 3)
    assert.equal(nextSettingsTabIndex(2, 'Home'), 0)
    assert.equal(nextSettingsTabIndex(1, 'End'), 3)
    assert.equal(nextSettingsTabIndex(1, 'Enter'), null)
  })

  test('deliverySender and replySender resolve sources without guessing', () => {
    assert.deepEqual(deliverySender(delivery({ source: 'panel' })), { kind: 'test' })
    assert.deepEqual(
      deliverySender(delivery({ source: 'outbox', outboxId: 'bot-a', outboxLabel: 'Assistant' })),
      { kind: 'bot', name: 'Assistant' }
    )
    assert.deepEqual(
      deliverySender(delivery({ source: 'outbox', outboxId: 'bot-a' })),
      { kind: 'bot', name: 'bot-a' }
    )
    assert.deepEqual(
      deliverySender(delivery({ source: 'outbox', legacyOutbox: true })),
      { kind: 'shared' }
    )
    // Pre-upgrade outbox record has neither outboxId nor legacyOutbox -> unknown
    assert.deepEqual(deliverySender(delivery({ source: 'outbox' })), { kind: 'unknown' })
    // Needs you with botName vs pre-upgrade without botName (do not guess from title)
    assert.deepEqual(
      deliverySender(delivery({ source: 'needs-you', botName: 'Research', title: '[Research · Needs you] #5 Go' })),
      { kind: 'bot', name: 'Research' }
    )
    assert.deepEqual(
      deliverySender(delivery({ source: 'needs-you', title: '[Assistant · Needs you] #1 Old' })),
      { kind: 'unknown' }
    )

    assert.deepEqual(replySender(reply({ botName: 'Assistant' })), { kind: 'bot', name: 'Assistant' })
    assert.deepEqual(replySender(reply({})), { kind: 'unknown' })
  })

  test('formatDeliveryTitleForSender avoids repeating leading bot name', () => {
    assert.equal(
      formatDeliveryTitleForSender('[Assistant · Needs you] #12 Pick date', { kind: 'bot', name: 'Assistant' }),
      '[Needs you] #12 Pick date'
    )
    assert.equal(
      formatDeliveryTitleForSender('[Research · 待你处理] #4 确认', { kind: 'bot', name: 'research' }),
      '[待你处理] #4 确认'
    )
    assert.equal(
      formatDeliveryTitleForSender('[Assistant · Needs you] #1 Old', { kind: 'unknown' }),
      '[Assistant · Needs you] #1 Old'
    )
    assert.equal(
      formatDeliveryTitleForSender('Disk usage above 90%', { kind: 'bot', name: 'Assistant' }),
      'Disk usage above 90%'
    )
  })
})
