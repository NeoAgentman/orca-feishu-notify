import { assert, describe, test } from 'orca/testing'
import {
  checkOutboxDir,
  checkRetentionDays,
  checkScanInterval,
  emptyOutboxDraft,
  syncOutboxDraft
} from './settings-input'
import { translator } from '../i18n'

describe('sidebar outbox settings validation', () => {
  test('retention days: 0–365 whole numbers, text or number', () => {
    assert.deepEqual(checkRetentionDays('0'), { ok: true, value: 0 })
    assert.deepEqual(checkRetentionDays(' 365 '), { ok: true, value: 365 })
    assert.deepEqual(checkRetentionDays(7), { ok: true, value: 7 })
    for (const bad of ['366', '-1', 400, -3]) {
      const res = checkRetentionDays(bad)
      assert.equal(res.ok, false)
      if (!res.ok) assert.equal(res.key, 'settings.err.range')
    }
    for (const bad of ['1.5', 'abc', '7d', 2.5]) {
      const res = checkRetentionDays(bad)
      assert.equal(res.ok, false)
      if (!res.ok) assert.equal(res.key, 'settings.err.notInteger')
    }
    for (const empty of ['', '   ', undefined, null]) {
      const res = checkRetentionDays(empty)
      assert.equal(res.ok, false)
      if (!res.ok) assert.equal(res.key, 'settings.err.empty')
    }
  })

  test('scan interval: 2–600 seconds', () => {
    assert.deepEqual(checkScanInterval('2'), { ok: true, value: 2 })
    assert.deepEqual(checkScanInterval('600'), { ok: true, value: 600 })
    assert.equal(checkScanInterval('1').ok, false)
    assert.equal(checkScanInterval('601').ok, false)
    assert.equal(checkScanInterval('').ok, false)
  })

  test('outbox folder: trimmed, not blank', () => {
    assert.deepEqual(checkOutboxDir('  ~/box  '), { ok: true, value: '~/box' })
    const res = checkOutboxDir('   ')
    assert.equal(res.ok, false)
    if (!res.ok) assert.equal(res.key, 'worker.outboxRequired')
    assert.equal(checkOutboxDir('x'.repeat(2000)).ok, false)
  })

  test('error messages are bilingual with the range filled in', () => {
    const res = checkRetentionDays('999')
    assert.equal(res.ok, false)
    if (res.ok) return
    assert.equal(translator('zh')(res.key, res.params), '必须在 0 到 365 之间。')
    assert.equal(translator('en')(res.key, res.params), 'Must be between 0 and 365.')
  })

  test('draft follows saved values (Orca Settings page edits) but keeps fields being edited', () => {
    const saved = { outboxDir: '~/a', scanIntervalSeconds: 60, retentionDays: 30 }
    let draft = syncOutboxDraft(emptyOutboxDraft(), saved)
    assert.deepEqual(draft.retentionDays, { text: '30', dirty: false })

    // Changed on Orca's Settings page -> sidebar shows the new value.
    draft = syncOutboxDraft(draft, { ...saved, retentionDays: 7 })
    assert.deepEqual(draft.retentionDays, { text: '7', dirty: false })

    // Person is typing in the sidebar; an unrelated broadcast must not wipe it.
    draft = { ...draft, outboxDir: { text: '~/b', dirty: true } }
    draft = syncOutboxDraft(draft, { ...saved, retentionDays: 7, scanIntervalSeconds: 30 })
    assert.deepEqual(draft.outboxDir, { text: '~/b', dirty: true })
    assert.deepEqual(draft.scanIntervalSeconds, { text: '30', dirty: false })

    // Once saved, the edit matches and is no longer dirty.
    draft = syncOutboxDraft(draft, { outboxDir: '~/b', scanIntervalSeconds: 30, retentionDays: 7 })
    assert.deepEqual(draft.outboxDir, { text: '~/b', dirty: false })
  })
})
