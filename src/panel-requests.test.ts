import { assert, describe, test } from 'orca/testing'
import { buildManualConfigInput, buildTestRequestInput } from './panel-requests'

function assertNoUndefinedValues(obj: object): void {
  for (const [k, v] of Object.entries(obj)) {
    assert.notEqual(v, undefined, `Property "${k}" must not be undefined`)
  }
}

describe('panel request payload builders', () => {
  test('notify.test omits confirmed for normal and urgent buttons', () => {
    const normalPayload = buildTestRequestInput('normal')
    assert.deepEqual(normalPayload, { level: 'normal' })
    assert.equal('confirmed' in normalPayload, false)
    assertNoUndefinedValues(normalPayload)

    const urgentPayload = buildTestRequestInput('urgent')
    assert.deepEqual(urgentPayload, { level: 'urgent' })
    assert.equal('confirmed' in urgentPayload, false)
    assertNoUndefinedValues(urgentPayload)

    const phoneUnconfirmed = buildTestRequestInput('phone', false)
    assert.deepEqual(phoneUnconfirmed, { level: 'phone' })
    assert.equal('confirmed' in phoneUnconfirmed, false)
    assertNoUndefinedValues(phoneUnconfirmed)

    const phoneConfirmed = buildTestRequestInput('phone', true)
    assert.deepEqual(phoneConfirmed, { level: 'phone', confirmed: true })
    assertNoUndefinedValues(phoneConfirmed)
  })

  test('config.saveManual omits appSecret when blank and includes it when set', () => {
    const keepSecret = buildManualConfigInput({
      appId: ' cli_123 ',
      appSecret: '   ',
      recipientOpenId: ' ou_456 ',
      domain: 'feishu'
    })
    assert.deepEqual(keepSecret, {
      appId: 'cli_123',
      recipientOpenId: 'ou_456',
      domain: 'feishu'
    })
    assert.equal('appSecret' in keepSecret, false)
    assertNoUndefinedValues(keepSecret)

    const withSecret = buildManualConfigInput({
      appId: 'cli_123',
      appSecret: ' sec_789 ',
      recipientOpenId: 'ou_456',
      domain: 'lark'
    })
    assert.deepEqual(withSecret, {
      appId: 'cli_123',
      appSecret: 'sec_789',
      recipientOpenId: 'ou_456',
      domain: 'lark'
    })
    assertNoUndefinedValues(withSecret)
  })
})
