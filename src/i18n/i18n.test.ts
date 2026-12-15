import { assert, describe, test } from 'orca/testing'
import { MESSAGES, format, isChineseLocale, resolveLang, translator } from './index'
import { buildAnsweredCard, buildNeedsYouCard } from '../needs-you/cards'
import { buildReminderCard } from '../feishu/client'
import { validateReminderPayload } from '../outbox/scan'

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()
}

describe('i18n', () => {
  test('Chinese and English tables define exactly the same keys and placeholders', () => {
    const enKeys = Object.keys(MESSAGES.en).sort()
    const zhKeys = Object.keys(MESSAGES.zh).sort()
    assert.deepEqual(zhKeys, enKeys)
    for (const key of enKeys) {
      const k = key as keyof typeof MESSAGES.en
      assert.ok(MESSAGES.en[k].length > 0, `empty en text for ${key}`)
      assert.ok(MESSAGES.zh[k].length > 0, `empty zh text for ${key}`)
      assert.deepEqual(placeholders(MESSAGES.zh[k]), placeholders(MESSAGES.en[k]), `placeholder mismatch for ${key}`)
    }
  })

  test('resolves the language from the setting, then Orca / system locale', () => {
    assert.equal(resolveLang('zh', 'en-US'), 'zh')
    assert.equal(resolveLang('en', 'zh-CN'), 'en')
    assert.equal(resolveLang('auto', 'zh-CN', 'en-US'), 'zh')
    assert.equal(resolveLang('auto', 'zh-Hant-TW'), 'zh')
    assert.equal(resolveLang('auto', undefined, 'zh_CN.UTF-8'), 'zh')
    assert.equal(resolveLang('auto', 'en-GB', 'zh-CN'), 'en')
    assert.equal(resolveLang('auto', 'ja-JP'), 'en')
    assert.equal(resolveLang('auto'), 'en')
    assert.equal(resolveLang('bogus', 'zh'), 'zh')
    assert.equal(isChineseLocale('zhx'), false)
  })

  test('fills placeholders and leaves unknown ones untouched', () => {
    assert.equal(format('#{n} {title} {missing}', { n: 3, title: 'X' }), '#3 X {missing}')
    assert.equal(translator('zh')('reply.notFound', { n: 7 }), '未找到事项 #7。')
    assert.equal(translator('en')('reply.notFound', { n: 7 }), 'Item #7 not found.')
  })

  test('Feishu cards use the chosen language for fixed text only', () => {
    const zh = translator('zh')
    const item = { uid: 'u1', number: 5, title: 'Pick a region', status: 'needs_you' }
    const asks = [
      {
        askEventId: 'ask_1',
        prompt: 'Which region?',
        context: '',
        options: [{ label: 'Tokyo' }, { label: 'Frankfurt' }],
        recommended: 0
      }
    ]
    const card = JSON.stringify(buildNeedsYouCard('Helper', item, asks, zh))
    assert.ok(card.includes('[Helper · 待你处理] #5 Pick a region'))
    assert.ok(card.includes('**问题：** Which region?'))
    assert.ok(card.includes('（推荐）'))
    assert.ok(card.includes('也可以直接引用这张卡片回复文字。'))
    assert.ok(!card.includes('Quote-reply'))

    const answered = JSON.stringify(
      buildAnsweredCard({ botName: 'Helper', itemNumber: 5, title: 'Pick a region', answer: 'Tokyo' }, zh)
    )
    assert.ok(answered.includes('✅ 已回复：#5 Pick a region'))
    const answeredEn = JSON.stringify(
      buildAnsweredCard({ botName: 'Helper', itemNumber: 5, title: 'Pick a region', answer: 'Tokyo' })
    )
    assert.ok(answeredEn.includes('✅ Replied: #5 Pick a region'))

    const reminder = JSON.stringify(buildReminderCard({ level: 'phone', title: 'Disk full', body: '', from: 'cron' }, zh))
    assert.ok(reminder.includes('【电话加急】Disk full'))
    assert.ok(reminder.includes('来自：cron'))

    const invalid = validateReminderPayload({ level: 'x', title: 't', body: 'b' }, zh)
    assert.equal(invalid.ok, false)
    if (!invalid.ok) assert.ok(invalid.error.includes('无效'))
  })
})
