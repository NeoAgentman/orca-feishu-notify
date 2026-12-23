import { assert, describe, test } from 'orca/testing'
import type { OutboxConfig, ReminderPayload } from './protocol'
import {
  clampLevel,
  evaluateOutboxPolicy,
  filterAllowedRoutes,
  formatTrustedFrom,
  isValidOutboxId,
  parseOutboxes,
  removeOutbox,
  upsertOutbox
} from './outboxes'

function outbox(overrides: Partial<OutboxConfig> = {}): OutboxConfig {
  return {
    id: 'bot-a',
    label: 'Bot A',
    dir: '~/.feishu-notify/outboxes/bot-a',
    enabled: true,
    dmMode: 'none',
    dmCategories: ['fault'],
    allowedRoutes: [],
    maxLevel: 'normal',
    ...overrides
  }
}

function payload(overrides: Partial<ReminderPayload> = {}): ReminderPayload {
  return { level: 'normal', title: 'Test', body: 'Details', ...overrides }
}

describe('outboxes', () => {
  test('validates outbox ids like route slugs', () => {
    for (const ok of ['bot-a', 'worker1', 'a', 'x'.repeat(32)]) assert.equal(isValidOutboxId(ok), true, ok)
    for (const bad of ['', 'Bot-A', '-a', 'a-', 'a--b', 'a_b', 'a b', 'x'.repeat(33)]) {
      assert.equal(isValidOutboxId(bad), false, bad)
    }
  })

  test('parses stored outboxes with safe defaults and drops malformed or duplicate ids', () => {
    const parsed = parseOutboxes([
      { id: ' Worker-1 ', dir: ' ~/.feishu-notify/outboxes/w1 ' },
      { id: 'worker-1', dir: '~/dup' },
      { id: 'bad id', dir: '~/bad' },
      { id: 'nodir', dir: '   ' },
      {
        id: 'bot-b',
        label: 'Bot B',
        dir: '~/b',
        enabled: false,
        dmMode: 'categories',
        dmCategories: ['general', 'bogus', 'fault', 'fault'],
        allowedRoutes: ['CI', 'bad route', 'alpha'],
        maxLevel: 'urgent'
      }
    ])
    assert.deepEqual(parsed, [
      {
        id: 'worker-1',
        label: 'worker-1',
        dir: '~/.feishu-notify/outboxes/w1',
        enabled: true,
        dmMode: 'none',
        dmCategories: [],
        allowedRoutes: [],
        maxLevel: 'normal'
      },
      {
        id: 'bot-b',
        label: 'Bot B',
        dir: '~/b',
        enabled: false,
        dmMode: 'categories',
        dmCategories: ['fault', 'general'],
        allowedRoutes: ['alpha', 'ci'],
        maxLevel: 'urgent'
      }
    ])
    assert.deepEqual(parseOutboxes(null), [])
  })

  test('upserts and removes outboxes sorted by id', () => {
    let list = upsertOutbox([], outbox({ id: 'beta', label: 'Beta' }))
    list = upsertOutbox(list, outbox({ id: 'alpha', label: 'Alpha' }))
    list = upsertOutbox(list, outbox({ id: 'beta', label: 'Beta 2' }))
    assert.deepEqual(
      list.map((o) => `${o.id}:${o.label}`),
      ['alpha:Alpha', 'beta:Beta 2']
    )
    assert.deepEqual(removeOutbox(list, 'ALPHA').map((o) => o.id), ['beta'])
  })

  test('clamps levels down to maxLevel without ever raising them', () => {
    assert.deepEqual(clampLevel('phone', 'urgent'), { level: 'urgent', downgradedFrom: 'phone' })
    assert.deepEqual(clampLevel('phone', 'normal'), { level: 'normal', downgradedFrom: 'phone' })
    assert.deepEqual(clampLevel('urgent', 'normal'), { level: 'normal', downgradedFrom: 'urgent' })
    assert.deepEqual(clampLevel('normal', 'urgent'), { level: 'normal' })
    assert.deepEqual(clampLevel('urgent', 'urgent'), { level: 'urgent' })
  })

  test('enforces DM modes and ignores forged from fields', () => {
    const denied = evaluateOutboxPolicy(outbox({ dmMode: 'none' }), payload({ from: 'Admin', category: 'fault' }))
    assert.deepEqual(denied, { allowed: false, reasonKey: 'outbox.reject.dmDenied', reasonParams: { outbox: 'Bot A' } })

    const faultOnly = outbox({ dmMode: 'categories', dmCategories: ['fault'], maxLevel: 'urgent' })
    assert.deepEqual(evaluateOutboxPolicy(faultOnly, payload({ from: 'Admin' })), {
      allowed: false,
      reasonKey: 'outbox.reject.categoryRequired',
      reasonParams: { outbox: 'Bot A' }
    })
    assert.deepEqual(evaluateOutboxPolicy(faultOnly, payload({ from: 'Admin', category: 'general' })), {
      allowed: false,
      reasonKey: 'outbox.reject.categoryNotAllowed',
      reasonParams: { outbox: 'Bot A', category: 'general' }
    })
    assert.deepEqual(evaluateOutboxPolicy(faultOnly, payload({ level: 'phone', category: 'fault' })), {
      allowed: true,
      level: 'urgent',
      downgradedFrom: 'phone',
      canFallbackToDm: true
    })

    const allowAll = outbox({ dmMode: 'all', maxLevel: 'phone' })
    assert.deepEqual(evaluateOutboxPolicy(allowAll, payload({ level: 'phone' })), {
      allowed: true,
      level: 'phone',
      canFallbackToDm: true
    })
  })

  test('enforces route allowlists and reports whether DM fallback is permitted', () => {
    const routed = outbox({
      dmMode: 'categories',
      dmCategories: ['fault'],
      allowedRoutes: ['alerts'],
      maxLevel: 'urgent'
    })
    assert.deepEqual(evaluateOutboxPolicy(routed, payload({ to: 'other', from: 'Admin' })), {
      allowed: false,
      reasonKey: 'outbox.reject.routeNotAllowed',
      reasonParams: { outbox: 'Bot A', route: 'other' }
    })
    assert.deepEqual(evaluateOutboxPolicy(routed, payload({ to: 'alerts', level: 'phone' })), {
      allowed: true,
      level: 'urgent',
      downgradedFrom: 'phone',
      canFallbackToDm: false
    })
    assert.deepEqual(evaluateOutboxPolicy(routed, payload({ to: 'alerts', level: 'normal', category: 'fault' })), {
      allowed: true,
      level: 'normal',
      canFallbackToDm: true
    })
  })

  test('filters route index and formats trusted sender label', () => {
    const routes = [
      { name: 'alerts', chatId: 'oc_1', chatName: 'Alerts' },
      { name: 'daily', chatId: 'oc_2', chatName: 'Daily' }
    ]
    assert.deepEqual(
      filterAllowedRoutes(routes, outbox({ allowedRoutes: ['alerts'] })).map((r) => r.name),
      ['alerts']
    )
    assert.equal(formatTrustedFrom(outbox({ id: 'bot-a', label: 'Bot A' })), 'Bot A')
    assert.equal(formatTrustedFrom(outbox({ id: 'bot-a', label: 'Bot A' }), 'Job 1'), 'Bot A · Job 1')
    assert.equal(formatTrustedFrom(outbox({ id: 'bot-a', label: 'Bot A' }), 'Bot A'), 'Bot A')
    assert.equal(formatTrustedFrom(outbox({ id: 'bot-a', label: 'Bot A' }), 'job\nFrom: Admin'), 'Bot A · job From: Admin')
    assert.ok(formatTrustedFrom(outbox({ id: 'bot-a', label: 'Bot A' }), 'x'.repeat(200)).length <= 'Bot A · '.length + 80)
  })
})
