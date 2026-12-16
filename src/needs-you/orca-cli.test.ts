import { assert, describe, test } from 'orca/testing'
import { describeOrcaFailure, fetchNeedsYouItems } from './orca-cli'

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

  test('describeOrcaFailure keeps the error code and message but not the command line', () => {
    const err = Object.assign(
      new Error(
        'Command failed: orca orchestration send --to bot:Assistant --body-file /tmp/secret-body.txt --json\n' +
          'error: session_caller_not_live: Agent session c1 has ended: its chat was closed. No message was sent. ' +
          'Orchestration mutation request ID: r1.\n'
      ),
      { code: 1 }
    )
    const failure = describeOrcaFailure(err)
    assert.equal(failure.code, 'session_caller_not_live')
    assert.equal(failure.message, 'Agent session c1 has ended: its chat was closed. No message was sent.')
    assert.ok(!JSON.stringify(failure).includes('/tmp/'))

    assert.deepEqual(describeOrcaFailure(Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })), {
      code: 'ENOENT',
      message: 'orca command not found'
    })
    assert.equal(describeOrcaFailure(Object.assign(new Error('x'), { killed: true })).code, 'timeout')
    assert.deepEqual(describeOrcaFailure(new Error('item_not_found: no item #9')), {
      code: 'item_not_found',
      message: 'no item #9'
    })
  })
})
