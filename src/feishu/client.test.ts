import { assert, describe, test } from 'orca/testing'
import {
  FeishuClient,
  MAX_MESSAGE_BYTES,
  buildReminderCard,
  buildReminderPost,
  maskAppId,
  type FeishuCredentials
} from './client'
import type { FetchLike } from './qr-auth'

function jsonResp(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  }
}

const CREDS: FeishuCredentials = {
  appId: 'cli_a1b2c3d4e5f6',
  appSecret: 'sec_top_secret_value',
  recipientOpenId: 'ou_1234567890',
  domain: 'feishu'
}

describe('FeishuClient', () => {
  test('masks appId safely', () => {
    assert.equal(maskAppId('cli_a1b2c3d4e5f6'), 'cli_a1b2...e5f6')
    assert.equal(maskAppId('short'), 'shor...')
    assert.equal(maskAppId(''), '')
  })

  test('builds interactive card with optional URL button', () => {
    const card = buildReminderCard({
      level: 'urgent',
      title: 'Deploy Alert',
      body: 'Build **#42** needs review.',
      url: 'https://example.com/42'
    })
    const header = card.header as { template: string; title: { content: string } }
    assert.equal(header.template, 'orange')
    assert.equal(header.title.content, '[URGENT] Deploy Alert')
    const elements = card.elements as Array<{ tag: string }>
    assert.equal(elements.length, 2)
    assert.equal(elements[0].tag, 'markdown')
    assert.equal(elements[1].tag, 'action')
  })

  test('sends normal card and caches tenant_access_token', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      calls.push({ url, method: init?.method ?? 'GET' })
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 't-abc', expire: 7200 })
      }
      if (url.includes('/open-apis/im/v1/messages')) {
        return jsonResp({ code: 0, data: { message_id: 'om_001' } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const client = new FeishuClient({ fetchFn, nowFn: () => 1_000_000 })
    const r1 = await client.sendReminder(CREDS, { level: 'normal', title: 'One', body: 'Hello' })
    const r2 = await client.sendReminder(CREDS, { level: 'normal', title: 'Two', body: 'Again' })

    assert.equal(r1.status, 'sent')
    assert.equal(r1.messageId, 'om_001')
    assert.equal(r2.status, 'sent')
    // 1 token request + 2 message sends (token cached)
    assert.equal(calls.length, 3)
  })

  test('sends urgent_app and urgent_phone on Lark domain', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      calls.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') })
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 't-lark', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        return jsonResp({ code: 0, data: { message_id: 'om_lark_1' } })
      }
      if (url.includes('/urgent_app') || url.includes('/urgent_phone')) {
        return jsonResp({ code: 0, data: { invalid_user_id_list: [] } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const larkCreds: FeishuCredentials = { ...CREDS, domain: 'lark' }
    const client = new FeishuClient({ fetchFn })

    const rUrgent = await client.sendReminder(larkCreds, {
      level: 'urgent',
      title: 'Urgent',
      body: 'Check now'
    })
    assert.equal(rUrgent.status, 'sent')
    assert.ok(calls.some((c) => c.url.startsWith('https://open.larksuite.com/') && c.url.includes('/urgent_app')))

    const rPhone = await client.sendReminder(larkCreds, {
      level: 'phone',
      title: 'Phone',
      body: 'Call now'
    })
    assert.equal(rPhone.status, 'sent')
    const phoneCall = calls.find((c) => c.url.includes('/urgent_phone'))
    assert.ok(phoneCall)
    assert.equal(phoneCall.method, 'PATCH')
    assert.deepEqual(JSON.parse(phoneCall.body ?? '{}'), { user_id_list: [CREDS.recipientOpenId] })
  })

  test('returns partial without retrying when urgent_phone fails (quota/permission)', async () => {
    let phoneAttempts = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 't-abc', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        return jsonResp({ code: 0, data: { message_id: 'om_card_sent' } })
      }
      if (url.includes('/urgent_phone')) {
        phoneAttempts++
        return jsonResp({ code: 230025, msg: 'phone urgent quota exhausted' }, 400)
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const client = new FeishuClient({ fetchFn })
    const res = await client.sendReminder(CREDS, {
      level: 'phone',
      title: 'Critical',
      body: 'Production down'
    })

    assert.equal(res.status, 'partial')
    assert.equal(res.messageId, 'om_card_sent')
    assert.match(res.error ?? '', /urgent_phone failed.*230025/)
    assert.equal(phoneAttempts, 1)
  })

  test('lists group chats across pages until has_more is false', async () => {
    const urls: string[] = []
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 't-chats', expire: 7200 })
      }
      if (url.includes('/open-apis/im/v1/chats')) {
        urls.push(url)
        if (!url.includes('page_token=')) {
          return jsonResp({
            code: 0,
            data: {
              has_more: true,
              page_token: 'pt_demo_2',
              items: [
                { chat_id: 'oc_demo_a', name: 'Alpha', avatar: 'https://example.com/a.png' },
                { chat_id: '', name: 'Broken' }
              ]
            }
          })
        }
        return jsonResp({
          code: 0,
          data: { has_more: false, items: [{ chat_id: 'oc_demo_b', name: 'Beta' }, { chat_id: 'oc_demo_a', name: 'Alpha' }] }
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const res = await new FeishuClient({ fetchFn }).listChats(CREDS)
    assert.deepEqual(res, {
      ok: true,
      chats: [
        { chatId: 'oc_demo_a', name: 'Alpha', avatar: 'https://example.com/a.png' },
        { chatId: 'oc_demo_b', name: 'Beta' }
      ]
    })
    assert.equal(urls.length, 2)
    assert.ok(urls[0].startsWith('https://open.feishu.cn/open-apis/im/v1/chats?page_size=100'))
    assert.ok(urls[1].includes('page_token=pt_demo_2'))
  })

  test('stops paging when Feishu repeats a page_token', async () => {
    let pages = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 't', expire: 7200 })
      pages++
      return jsonResp({ code: 0, data: { has_more: true, page_token: 'pt_same', items: [] } })
    }
    const res = await new FeishuClient({ fetchFn }).listChats(CREDS)
    assert.equal(res.ok, true)
    assert.equal(pages, 2)
  })

  test('reports a missing im:chat:readonly scope without throwing', async () => {
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 't', expire: 7200 })
      return jsonResp(
        {
          code: 99991672,
          msg: 'Access denied. One of the following scopes is required: [im:chat:readonly, im:chat]'
        },
        400
      )
    }
    const res = await new FeishuClient({ fetchFn }).listChats(CREDS)
    assert.equal(res.ok, false)
    if (res.ok) return
    assert.equal(res.missingScope, true)
    assert.match(res.error, /im:chat:readonly/)
  })

  test('reports other chat list errors as not a scope problem', async () => {
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 't', expire: 7200 })
      return jsonResp({ code: 232025, msg: 'bot ability not activated' })
    }
    const res = await new FeishuClient({ fetchFn }).listChats(CREDS)
    assert.equal(res.ok, false)
    if (res.ok) return
    assert.equal(res.missingScope, false)
    assert.match(res.error, /232025/)
  })

  test('sends to a group chat by chat_id and buzzes only the owner', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      calls.push({ url, body: String(init?.body ?? '') })
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 't', expire: 7200 })
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=chat_id')) {
        return jsonResp({ code: 0, data: { message_id: 'om_group_1' } })
      }
      if (url.includes('/om_group_1/urgent_app?user_id_type=open_id')) {
        return jsonResp({ code: 0, data: { invalid_user_id_list: [] } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const res = await new FeishuClient({ fetchFn }).sendReminder(
      CREDS,
      { level: 'urgent', title: 'Build', body: 'Done' },
      { chatId: 'oc_demo_group' }
    )
    assert.equal(res.status, 'sent')
    assert.equal(res.messageId, 'om_group_1')
    const send = calls.find((c) => c.url.includes('receive_id_type=chat_id'))
    assert.equal(JSON.parse(send?.body ?? '{}').receive_id, 'oc_demo_group')
    const buzz = calls.find((c) => c.url.includes('/urgent_app'))
    assert.deepEqual(JSON.parse(buzz?.body ?? '{}'), { user_id_list: [CREDS.recipientOpenId] })
  })

  test('treats an owner skipped by urgent_app as a partial delivery', async () => {
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 't', expire: 7200 })
      if (url.includes('receive_id_type=chat_id')) return jsonResp({ code: 0, data: { message_id: 'om_group_2' } })
      if (url.includes('/urgent_app')) {
        return jsonResp({ code: 0, data: { invalid_user_id_list: [CREDS.recipientOpenId] } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const res = await new FeishuClient({ fetchFn }).sendReminder(
      CREDS,
      { level: 'urgent', title: 'Build', body: 'Done' },
      { chatId: 'oc_demo_group' }
    )
    assert.equal(res.status, 'partial')
    assert.equal(res.urgentUnreachable, true)
    assert.match(res.error ?? '', /not in that chat/)
  })

  test('marks only "cannot buzz here" errors as unreachable, not quota errors', async () => {
    let code = 230001
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 't', expire: 7200 })
      if (url.includes('receive_id_type=chat_id')) return jsonResp({ code: 0, data: { message_id: 'om_group_3' } })
      return jsonResp({ code, msg: 'x' }, 400)
    }
    const client = new FeishuClient({ fetchFn })
    const send = () =>
      client.sendReminder(CREDS, { level: 'phone', title: 'T', body: 'B' }, { chatId: 'oc_demo_group' })
    assert.equal((await send()).urgentUnreachable, true)
    code = 230052
    assert.equal((await send()).urgentUnreachable, true)
    code = 230024
    const quota = await send()
    assert.equal(quota.status, 'partial')
    assert.equal(quota.urgentUnreachable, undefined)
  })

  test('adds a notice line to the card', () => {
    const card = buildReminderCard({ level: 'normal', title: 'T', body: 'B' }, undefined, 'Meant for route steam')
    const elements = card.elements as Array<{ tag: string; elements?: Array<{ content: string }> }>
    const note = elements.at(-1)
    assert.equal(note?.tag, 'note')
    assert.equal(note?.elements?.[0].content, 'Meant for route steam')
  })

  test('builds a rich text post: title, Markdown paragraph, link paragraph, closing note', () => {
    const post = buildReminderPost(
      { level: 'urgent', title: 'Daily report', body: '## Done\n- **a**', url: 'https://example.com/r', from: 'nightly', format: 'post' },
      undefined,
      'Meant for route steam'
    ) as { zh_cn: { title: string; content: Array<Array<Record<string, string>>> } }
    assert.equal(post.zh_cn.title, '[URGENT] Daily report')
    assert.deepEqual(post.zh_cn.content, [
      [{ tag: 'md', text: '## Done\n- **a**' }],
      [{ tag: 'a', text: 'Open Link', href: 'https://example.com/r' }],
      [{ tag: 'text', text: 'From: nightly\nMeant for route steam' }]
    ])
    const plain = buildReminderPost({ level: 'normal', title: 'T', body: '' }) as {
      zh_cn: { title: string; content: unknown[] }
    }
    assert.equal(plain.zh_cn.title, 'T')
    assert.deepEqual(plain.zh_cn.content, [[{ tag: 'md', text: '(No details)' }]])
  })

  test('sends a post with msg_type post and still buzzes the owner for urgent', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      calls.push({ url, body: String(init?.body ?? '') })
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok', expire: 7200 })
      if (url.includes('/urgent_app')) return jsonResp({ code: 0, data: { invalid_user_id_list: [] } })
      return jsonResp({ code: 0, data: { message_id: 'om_post_1' } })
    }
    const client = new FeishuClient({ fetchFn })
    const res = await client.sendReminder(CREDS, { level: 'urgent', title: 'T', body: 'B', format: 'post' })
    assert.equal(res.status, 'sent')
    const send = JSON.parse(calls[1]!.body) as { msg_type: string; content: string }
    assert.equal(send.msg_type, 'post')
    assert.deepEqual(JSON.parse(send.content).zh_cn.content[0], [{ tag: 'md', text: 'B' }])
    assert.ok(calls[2]!.url.includes('/om_post_1/urgent_app'))
  })

  test('refuses a message over the 30 KB limit with the size in the error, without sending or cutting it', async () => {
    const calls: string[] = []
    const fetchFn: FetchLike = async (input) => {
      calls.push(String(input))
      return jsonResp({ code: 0, tenant_access_token: 'tok', expire: 7200 })
    }
    const client = new FeishuClient({ fetchFn })
    const body = 'x'.repeat(MAX_MESSAGE_BYTES)
    for (const format of ['post', 'card'] as const) {
      const res = await client.sendReminder(CREDS, { level: 'phone', title: 'Big', body, format })
      assert.equal(res.status, 'failed')
      assert.match(res.error ?? '', /is \d+ bytes, over Feishu's limit of 30720 bytes/)
    }
    assert.ok(calls.every((u) => u.includes('tenant_access_token')))
  })
})
