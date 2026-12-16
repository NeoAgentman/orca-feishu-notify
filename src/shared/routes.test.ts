import { assert, describe, test } from 'orca/testing'
import {
  deliveryDestination,
  findRoute,
  isValidRouteName,
  normalizeRouteName,
  parseRoutes,
  refreshRouteChatNames,
  removeRoute,
  upsertRoute
} from './routes'

describe('routes', () => {
  test('accepts lower-case letters, digits and single inner hyphens', () => {
    for (const ok of ['telugu', 'steam', 'ci-2', 'a', 'x'.repeat(32)]) assert.equal(isValidRouteName(ok), true, ok)
    for (const bad of ['', 'Steam', '-a', 'a-', 'a--b', 'a_b', 'a b', 'x'.repeat(33), '群']) {
      assert.equal(isValidRouteName(bad), false, bad)
    }
    assert.equal(normalizeRouteName('  Steam '), 'steam')
    assert.equal(normalizeRouteName(42), '')
  })

  test('parses stored routes and drops malformed or duplicate entries', () => {
    const parsed = parseRoutes([
      { name: 'steam', chatId: 'oc_demo_1', chatName: 'Steam' },
      { name: 'STEAM', chatId: 'oc_demo_2', chatName: 'dup' },
      { name: 'bad name', chatId: 'oc_demo_3' },
      { name: 'nochat', chatId: '' },
      { name: 'telugu', chatId: 'oc_demo_4' },
      'junk'
    ])
    assert.deepEqual(parsed, [
      { name: 'steam', chatId: 'oc_demo_1', chatName: 'Steam' },
      { name: 'telugu', chatId: 'oc_demo_4', chatName: '' }
    ])
    assert.deepEqual(parseRoutes(null), [])
  })

  test('upserts, removes and finds routes by normalised name', () => {
    let list = upsertRoute([], { name: 'steam', chatId: 'oc_demo_1', chatName: 'A' })
    list = upsertRoute(list, { name: 'alpha', chatId: 'oc_demo_2', chatName: 'B' })
    list = upsertRoute(list, { name: 'steam', chatId: 'oc_demo_3', chatName: 'C' })
    assert.deepEqual(
      list.map((r) => `${r.name}:${r.chatId}`),
      ['alpha:oc_demo_2', 'steam:oc_demo_3']
    )
    assert.equal(findRoute(list, ' Steam ')?.chatId, 'oc_demo_3')
    assert.equal(findRoute(list, 'missing'), undefined)
    assert.equal(findRoute(list, undefined), undefined)
    assert.deepEqual(removeRoute(list, 'STEAM').map((r) => r.name), ['alpha'])
  })

  test('refreshes group name snapshots from the chat list', () => {
    const list = [
      { name: 'a', chatId: 'oc_demo_1', chatName: 'Old' },
      { name: 'b', chatId: 'oc_demo_2', chatName: 'Kept' }
    ]
    assert.deepEqual(refreshRouteChatNames(list, [{ chatId: 'oc_demo_1', name: 'New' }]), [
      { name: 'a', chatId: 'oc_demo_1', chatName: 'New' },
      { name: 'b', chatId: 'oc_demo_2', chatName: 'Kept' }
    ])
  })

  test('describes where a delivery went', () => {
    const base = { id: '1', timestamp: 1, level: 'normal' as const, title: 'T', source: 'outbox' as const, status: 'sent' as const }
    assert.deepEqual(deliveryDestination(base), { kind: 'direct' })
    assert.deepEqual(deliveryDestination({ ...base, route: 'steam', chatName: 'Steam' }), {
      kind: 'group',
      route: 'steam',
      chatName: 'Steam',
      urgentDm: false
    })
    assert.deepEqual(deliveryDestination({ ...base, route: 'steam', fallback: 'gone' }), {
      kind: 'fallback',
      route: 'steam',
      reason: 'gone'
    })
  })
})
