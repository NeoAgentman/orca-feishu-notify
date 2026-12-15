import { assert, describe, test } from 'orca/testing'
import { translator } from '../i18n'
import { SetupVerifier, VERIFY_ACTION_KIND, buildVerifyCard } from './verifier'

function setup(listening = true) {
  const calls = { callback: 0, message: 0 }
  const verifier = new SetupVerifier({
    getRecipientOpenId: async () => 'ou_owner',
    isListening: async () => listening,
    onCallbackVerified: async () => {
      calls.callback++
    },
    onMessageVerified: async () => {
      calls.message++
    }
  })
  return { verifier, calls }
}

const click = (openId: string, kind = VERIFY_ACTION_KIND) => ({
  header: { event_type: 'card.action.trigger' },
  event: { operator: { open_id: openId }, action: { value: { kind } } }
})

const dm = (openId: string, chatType = 'p2p') => ({
  header: { event_type: 'im.message.receive_v1' },
  event: { sender: { sender_id: { open_id: openId } }, message: { chat_type: chatType, content: '{"text":"secret"}' } }
})

describe('setup verifier', () => {
  test('a click on the verification card from the owner verifies the callback', async () => {
    const { verifier, calls } = setup()
    const res = await verifier.handleEvent(click('ou_owner'))
    assert.equal((res as { toast: { type: string } }).toast.type, 'success')
    assert.equal(calls.callback, 1)
  })

  test('clicks from anyone else are refused and not recorded', async () => {
    const { verifier, calls } = setup()
    const res = await verifier.handleEvent(click('ou_stranger'))
    assert.equal((res as { toast: { type: string } }).toast.type, 'error')
    assert.equal(calls.callback, 0)
  })

  test('other card actions pass through to the reply handler', async () => {
    const { verifier, calls } = setup()
    assert.equal(await verifier.handleEvent(click('ou_owner', 'feishu_notify_answer')), undefined)
    assert.equal(calls.callback, 0)
  })

  test('a direct message from the owner verifies message events only while the guide listens', async () => {
    const listening = setup(true)
    assert.equal(await listening.verifier.handleEvent(dm('ou_owner')), undefined)
    assert.equal(listening.calls.message, 1)
    await listening.verifier.handleEvent(dm('ou_stranger'))
    await listening.verifier.handleEvent(dm('ou_owner', 'group'))
    assert.equal(listening.calls.message, 1)

    const idle = setup(false)
    await idle.verifier.handleEvent(dm('ou_owner'))
    assert.equal(idle.calls.message, 0)
  })

  test('the verification card carries only the verify kind', () => {
    const card = JSON.stringify(buildVerifyCard(translator('zh')))
    assert.ok(card.includes(VERIFY_ACTION_KIND))
    assert.ok(card.includes('验证'))
  })
})
