import { readFile } from 'node:fs/promises'
import { assert, describe, test } from 'orca/testing'
import { translator } from '../i18n'
import {
  buildItemAnswerMailBody,
  describeOrcaFailure,
  extractOwnerAnswer,
  fetchItemDetail,
  fetchNeedsYouItems,
  quoteShellArg,
  sendItemAnswerToOrca
} from './orca-cli'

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

  test('quoteShellArg escapes single quotes safely for POSIX shells', () => {
    assert.equal(quoteShellArg('You said in Feishu: Singapore'), "'You said in Feishu: Singapore'")
    assert.equal(
      quoteShellArg("You said in Feishu: Don't merge $HOME `id`"),
      "'You said in Feishu: Don'\\''t merge $HOME `id`'"
    )
  })

  test('buildItemAnswerMailBody includes localized handling instructions and escapes single quotes', () => {
    const enBody = buildItemAnswerMailBody(
      {
        itemNumber: 42,
        title: 'Choose deploy target',
        prompt: 'Which region first?',
        askEventId: 'e10',
        answer: "Don't ship yet"
      },
      translator('en')
    )
    assert.ok(enBody.includes('Item #42 "Choose deploy target"'))
    assert.ok(enBody.includes('Question: Which region first?'))
    assert.ok(enBody.includes("Answer: Don't ship yet"))
    assert.ok(enBody.includes('askEventId: e10'))
    assert.ok(enBody.includes('orca bot item show 42'))
    assert.ok(
      enBody.includes(
        "orca bot item set 42 --expected-version <Version> --status in-progress --comment 'You said in Feishu: Don'\\''t ship yet'"
      )
    )
    assert.ok(enBody.includes('Move it to in-progress first'))

    const zhBody = buildItemAnswerMailBody(
      {
        itemNumber: 42,
        title: 'Choose deploy target',
        prompt: 'Which region first?',
        askEventId: 'e10',
        answer: 'Singapore'
      },
      translator('zh')
    )
    assert.ok(zhBody.includes('事项 #42「Choose deploy target」'))
    assert.ok(zhBody.includes('问题：Which region first?'))
    assert.ok(zhBody.includes('答复：Singapore'))
    assert.ok(zhBody.includes('orca bot item show 42'))
    assert.ok(
      zhBody.includes(
        "orca bot item set 42 --expected-version <Version> --status in-progress --comment 'You said in Feishu: Singapore'"
      )
    )
    assert.ok(zhBody.includes('必须先改成 in-progress'))

    const multilineBody = buildItemAnswerMailBody(
      {
        itemNumber: 42,
        title: 'Choose deploy target',
        answer: 'Line 1\nLine 2'
      },
      translator('en')
    )
    assert.ok(multilineBody.includes('orca bot item set 42 --expected-version <Version> --status in-progress --comment-file -'))
    assert.ok(!multilineBody.includes('--comment '))
  })

  test('sendItemAnswerToOrca writes the localized mail body with handling instructions to --body-file', async () => {
    let seenArgs: readonly string[] = []
    let bodyContent = ''
    await sendItemAnswerToOrca(
      {
        botName: 'Assistant',
        itemNumber: 42,
        title: 'Choose deploy target',
        prompt: 'Which region first?',
        askEventId: 'e10',
        answer: 'Singapore'
      },
      async (args) => {
        seenArgs = args
        const fileIdx = args.indexOf('--body-file')
        if (fileIdx >= 0 && args[fileIdx + 1]) {
          bodyContent = await readFile(args[fileIdx + 1], 'utf8')
        }
        return JSON.stringify({ ok: true, result: { id: 'msg_1' } })
      },
      translator('zh')
    )

    assert.equal(seenArgs[seenArgs.indexOf('--subject') + 1], 'Owner answered item #42')
    assert.equal(seenArgs[seenArgs.indexOf('--item') + 1], '42')
    assert.equal(seenArgs[seenArgs.indexOf('--type') + 1], 'handoff')
    assert.ok(bodyContent.includes('事项 #42「Choose deploy target」'))
    assert.ok(bodyContent.includes('orca bot item show 42'))
    assert.ok(
      bodyContent.includes(
        "orca bot item set 42 --expected-version <Version> --status in-progress --comment 'You said in Feishu: Singapore'"
      )
    )
    assert.ok(bodyContent.includes('必须先改成 in-progress'))
  })
})
