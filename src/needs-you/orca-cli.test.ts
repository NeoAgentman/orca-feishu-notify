import { assert, describe, test } from 'orca/testing'
import { describeOrcaFailure, extractOwnerAnswer, fetchItemDetail, fetchNeedsYouItems } from './orca-cli'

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

  test('fetchItemDetail returns null on not_found errors and throws on transient failures', async () => {
    const notFoundJson = await fetchItemDetail(99, async () =>
      JSON.stringify({ ok: false, error: { code: 'not_found', message: 'No item 99' } })
    )
    assert.equal(notFoundJson, null)

    const notFoundExit = await fetchItemDetail(99, async () => {
      throw Object.assign(new Error('Command failed'), {
        code: 1,
        stdout: JSON.stringify({ ok: false, error: { code: 'not_found', message: 'No item 99' } })
      })
    })
    assert.equal(notFoundExit, null)

    let threw = false
    try {
      await fetchItemDetail(99, async () => {
        throw Object.assign(new Error('timed out'), { killed: true })
      })
    } catch {
      threw = true
    }
    assert.equal(threw, true)
  })

  test('extractOwnerAnswer reads explicit ask answers and owner comments without leaking older rounds', () => {
    const events = [
      { id: 'e1', kind: 'commented', actor: { kind: 'bot' }, data: { text: 'Round 1 note' } },
      { id: 'e2', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } },
      { id: 'e3', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'Round 1 answer' } },
      { id: 'e4', kind: 'status', data: { from: 'needs_you', to: 'in_progress' } },
      {
        id: 'e5',
        kind: 'commented',
        actor: { kind: 'bot' },
        data: { ask: { context: '', questions: [{ prompt: 'Ship?', options: [{ label: 'Yes' }] }] } }
      },
      { id: 'e6', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } },
      { id: 'e7', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'Yes', answers: 'e5' } },
      { id: 'e8', kind: 'status', data: { from: 'needs_you', to: 'done' } }
    ]

    assert.equal(extractOwnerAnswer(events, ['e5']), 'Yes')
    assert.equal(extractOwnerAnswer(events, [], 'e2'), 'Round 1 answer')
    // Round 2 comment-only with no owner comment after e9
    const withSilentRound = [
      ...events,
      { id: 'e9', kind: 'status', data: { from: 'in_progress', to: 'needs_you' } },
      { id: 'e10', kind: 'status', data: { from: 'needs_you', to: 'cancelled' } }
    ]
    assert.equal(extractOwnerAnswer(withSilentRound, [], 'e9'), undefined)
    assert.equal(extractOwnerAnswer(withSilentRound, []), undefined)
  })
})
