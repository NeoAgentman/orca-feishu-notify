import { assert, describe, test } from 'orca/testing'
import type { WsStatusSnapshot } from '../shared/protocol'
import { computeChecks, nextStep, parseOnboarding, previousStep, setConfirmed } from './state'

const ws = (phase: WsStatusSnapshot['phase']): WsStatusSnapshot => ({ phase, reconnectAttempt: 0 })

describe('onboarding state', () => {
  test('without a stored record, configured users count as done and new users start at welcome', () => {
    assert.deepEqual(parseOnboarding(undefined, true), { status: 'done', step: 'done', confirmed: [] })
    assert.deepEqual(parseOnboarding(null, false), { status: 'active', step: 'welcome', confirmed: [] })
  })

  test('sanitizes stored values', () => {
    const r = parseOnboarding(
      { status: 'weird', step: 'nowhere', confirmed: ['urgent', 'urgent', 'credentials', 42], verifySentAt: 'x', testSentAt: 5 },
      false
    )
    assert.equal(r.status, 'active')
    assert.equal(r.step, 'welcome')
    assert.deepEqual(r.confirmed, ['urgent'])
    assert.equal(r.verifySentAt, undefined)
    assert.equal(r.testSentAt, 5)
    assert.equal(parseOnboarding({ status: 'skipped', step: 'test', confirmed: [] }, false).status, 'skipped')
  })

  test('steps move forward and back within bounds', () => {
    assert.equal(nextStep('welcome'), 'app')
    assert.equal(nextStep('skill'), 'done')
    assert.equal(nextStep('test'), 'routes')
    assert.equal(nextStep('routes'), 'skill')
    assert.equal(nextStep('done'), 'done')
    assert.equal(previousStep('app'), 'welcome')
    assert.equal(previousStep('welcome'), 'welcome')
  })

  test('only manual checks can be confirmed by hand', () => {
    const base = parseOnboarding(null, false)
    assert.deepEqual(setConfirmed(base, 'urgent', true).confirmed, ['urgent'])
    assert.deepEqual(setConfirmed(base, 'credentials', true).confirmed, [])
    assert.deepEqual(setConfirmed(setConfirmed(base, 'callback', true), 'callback', false).confirmed, [])
  })

  test('computes the checklist from probes, verification events and the long connection', () => {
    const record = { ...parseOnboarding(null, false), confirmed: ['urgent' as const] }
    const before = computeChecks({ record, probes: {}, configured: false, replyEnabled: true, ws: ws('disconnected') })
    const byId = (list: typeof before) => Object.fromEntries(list.map((c) => [c.id, c.state]))
    assert.deepEqual(byId(before), {
      credentials: 'fail',
      bot: 'todo',
      published: 'todo',
      longConnection: 'todo',
      send: 'todo',
      groups: 'todo',
      callback: 'todo',
      messageEvent: 'todo',
      urgent: 'confirmed'
    })

    const after = computeChecks({
      record: { ...record, verifySentAt: 1, callbackVerifiedAt: 2, messageVerifiedAt: 3 },
      probes: { credentials: { ok: true }, bot: { ok: false, error: 'bot off' }, groups: { ok: false, missingScope: true, error: 'add it' } },
      configured: true,
      replyEnabled: true,
      ws: ws('connected')
    })
    assert.deepEqual(byId(after), {
      credentials: 'ok',
      bot: 'fail',
      published: 'ok',
      longConnection: 'ok',
      send: 'ok',
      groups: 'fail',
      callback: 'ok',
      messageEvent: 'ok',
      urgent: 'confirmed'
    })
    assert.equal(after.find((c) => c.id === 'bot')?.detail, 'bot off')
    assert.equal(after.find((c) => c.id === 'groups')?.detail, 'add it')

    const replyOff = computeChecks({ record, probes: {}, configured: true, replyEnabled: false, ws: ws('disabled') })
    assert.equal(replyOff.find((c) => c.id === 'longConnection')?.state, 'off')
    const failedSend = computeChecks({ record: { ...record, verifyError: 'no permission' }, probes: {}, configured: true, replyEnabled: true, ws: ws('error') })
    assert.equal(failedSend.find((c) => c.id === 'send')?.state, 'fail')
    assert.equal(failedSend.find((c) => c.id === 'longConnection')?.state, 'fail')
  })
})
