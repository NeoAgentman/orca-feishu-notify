import { assert, describe, test } from 'orca/testing'
import { buildNeedsYouReminder, fetchNeedsYouItems } from './needs-you'

describe('Needs-you watcher helpers', () => {
  test('formats Needs-you item with question and options into a normal reminder', () => {
    const reminder = buildNeedsYouReminder('Assistant', {
      uid: 'item-uid-1',
      number: 42,
      title: 'Choose deployment region',
      status: 'needs_you',
      question: {
        prompt: 'Which region should we deploy first?',
        options: [
          { label: 'Singapore', description: 'Lowest latency in APAC' },
          { label: 'Tokyo' }
        ]
      }
    })

    assert.equal(reminder.level, 'normal')
    assert.equal(reminder.title, '[Assistant · Needs you] #42 Choose deployment region')
    assert.match(reminder.body, /Which region should we deploy first\?/)
    assert.match(reminder.body, /1\. Singapore — Lowest latency in APAC/)
    assert.match(reminder.body, /2\. Tokyo/)
    assert.ok(reminder.dedupeKey?.startsWith('needs-you:assistant:item-uid-1:'))
  })

  test('parses orca bot item list --status needs_you --json output', async () => {
    let seenArgs: readonly string[] = []
    const items = await fetchNeedsYouItems('Assistant', async (args) => {
      seenArgs = args
      return JSON.stringify({
        ok: true,
        result: {
          items: [
            { uid: 'u1', number: 7, title: 'Approve PR', status: 'needs_you', question: 'Ready to merge?' }
          ]
        }
      })
    })

    assert.deepEqual(seenArgs, ['bot', 'item', 'list', '--bot', 'Assistant', '--status', 'needs_you', '--json'])
    assert.equal(items.length, 1)
    assert.equal(items[0].uid, 'u1')
  })
})
