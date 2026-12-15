import { assert, describe, test } from 'orca/testing'
import { fetchNeedsYouItems } from './orca-cli'

describe('Needs-you watcher helpers', () => {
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
