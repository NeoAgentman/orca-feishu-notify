import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { FetchLike } from './feishu/qr-auth'
import * as workerModule from './worker'
import { resetWorkerTestOverrides, setWorkerTestOverrides } from './worker'
import { buildTestRequestInput } from './panel/requests'
import { SECRET_KEYS } from './store/store'
import type { WatchFn } from './outbox/watcher'

function jsonResp(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  }
}

let activeWorker: TestWorker | undefined
let tempDirs: string[] = []

afterEach(async () => {
  await activeWorker?.deactivate()
  activeWorker = undefined
  resetWorkerTestOverrides()
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true })
  }
  tempDirs = []
})

describe('Feishu Notify worker', () => {
  test('saves manual credentials in secrets and never exposes App Secret to panel', async () => {
    setWorkerTestOverrides({ disableTimers: true })
    activeWorker = await mountWorker(workerModule)

    const initial = await activeWorker.request('state.get')
    assert.equal(initial.configured, false)
    assert.equal(initial.hasAppSecret, false)

    const saved = await activeWorker.request('config.saveManual', {
      appId: 'cli_manual_12345',
      appSecret: 'sec_super_secret',
      recipientOpenId: 'ou_user_999',
      domain: 'feishu'
    })

    assert.equal(saved.configured, true)
    assert.equal(saved.hasAppSecret, true)
    assert.equal(saved.recipientOpenId, 'ou_user_999')
    assert.ok(!JSON.stringify(saved).includes('sec_super_secret'))

    // Updating recipient without re-entering App Secret preserves existing secret
    const updated = await activeWorker.request('config.saveManual', {
      appId: 'cli_manual_12345',
      recipientOpenId: 'ou_user_updated',
      domain: 'lark'
    })
    assert.equal(updated.configured, true)
    assert.equal(updated.domain, 'lark')
    assert.equal(updated.recipientOpenId, 'ou_user_updated')
    assert.equal(activeWorker.host.data().secrets[SECRET_KEYS.appSecret], 'sec_super_secret')
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('enforces phone confirmation and records partial failure without retrying', async () => {
    let phoneCalls = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_1', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        return jsonResp({ code: 0, data: { message_id: 'om_test_1' } })
      }
      if (url.includes('/urgent_phone')) {
        phoneCalls++
        return jsonResp({ code: 230025, msg: 'no phone quota' }, 400)
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 1_700_000_000_000, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_test_app',
        [SECRET_KEYS.appSecret]: 'sec_test_secret'
      },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_me' }
      }
    })
    activeWorker = await mountWorker(workerModule, { host })

    // Phone test without confirmation must reject
    await assert.rejects(
      () => activeWorker!.request('notify.test', { level: 'phone' }),
      /requires explicit confirmation/
    )
    assert.equal(phoneCalls, 0)

    // With confirmed: true, sends card and tries phone buzz once
    const { record } = await activeWorker.request('notify.test', { level: 'phone', confirmed: true })
    assert.equal(record.status, 'partial')
    assert.equal(record.messageId, 'om_test_1')
    assert.equal(phoneCalls, 1)
    assert.equal(activeWorker.host.callsOf('notifications.show').length, 1)
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('accepts normal and urgent notify.test payloads without confirmed key', async () => {
    const calledUrls: string[] = []
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      calledUrls.push(url)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_nu', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        return jsonResp({ code: 0, data: { message_id: 'om_nu_1' } })
      }
      if (url.includes('/urgent_app')) {
        return jsonResp({ code: 0, data: { invalid_user_id_list: [] } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 1_700_000_000_000 })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_test_app',
        [SECRET_KEYS.appSecret]: 'sec_test_secret'
      },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_me' }
      }
    })
    activeWorker = await mountWorker(workerModule, { host })

    const normalRes = await activeWorker.request('notify.test', buildTestRequestInput('normal'))
    assert.equal(normalRes.record.status, 'sent')
    assert.equal(normalRes.record.level, 'normal')

    const urgentRes = await activeWorker.request('notify.test', buildTestRequestInput('urgent'))
    assert.equal(urgentRes.record.status, 'sent')
    assert.equal(urgentRes.record.level, 'urgent')
    assert.ok(calledUrls.some((u) => u.includes('/urgent_app')))
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('scans outbox, sends reminder, and deduplicates within 24 hours', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-outbox-'))
    tempDirs.push(outboxDir)

    let sendCount = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_2', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sendCount++
        return jsonResp({ code: 0, data: { message_id: `om_${sendCount}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    let now = 2_000_000_000_000
    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => now })

    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_outbox_app',
        [SECRET_KEYS.appSecret]: 'sec_outbox_secret'
      },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' }
      },
      settings: {
        outboxDir
      }
    })
    activeWorker = await mountWorker(workerModule, { host })

    await writeFile(
      join(outboxDir, 'a.json'),
      JSON.stringify({ level: 'normal', title: 'Task A', body: 'First', dedupeKey: 'task-a' }),
      'utf8'
    )
    await writeFile(
      join(outboxDir, 'b.json'),
      JSON.stringify({ level: 'normal', title: 'Task A dup', body: 'Second', dedupeKey: 'task-a' }),
      'utf8'
    )

    const scan1 = await activeWorker.request('outbox.scanNow')
    assert.equal(scan1.processed, 2)
    assert.equal(sendCount, 1)

    const sentFiles = (await readdir(join(outboxDir, 'sent'))).sort()
    assert.deepEqual(sentFiles, ['a.json', 'b.json'])

    // After 24h + 1ms, same dedupeKey sends again
    now += 24 * 60 * 60 * 1000 + 1
    await writeFile(
      join(outboxDir, 'c.json'),
      JSON.stringify({ level: 'normal', title: 'Task A next day', body: 'Third', dedupeKey: 'task-a' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    assert.equal(sendCount, 2)
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('watch event sends outbox file promptly; changing folder keeps a single watch; deactivate closes it', async () => {
    const dirA = await mkdtemp(join(tmpdir(), 'feishu-worker-watch-a-'))
    const dirB = await mkdtemp(join(tmpdir(), 'feishu-worker-watch-b-'))
    tempDirs.push(dirA, dirB)

    let sendCount = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_w', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sendCount++
        return jsonResp({ code: 0, data: { message_id: `om_w${sendCount}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const watches: { dir: string; closed: boolean; emit: (f: string) => void }[] = []
    const outboxWatchFn: WatchFn = (dir, listener) => {
      const w = {
        dir,
        closed: false,
        close() {
          w.closed = true
        },
        on() {
          return w
        },
        emit(f: string) {
          if (!w.closed) listener('rename', f)
        }
      }
      watches.push(w)
      return w
    }
    const live = () => watches.filter((w) => !w.closed)
    const waitFor = async (check: () => Promise<boolean> | boolean) => {
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        if (await check()) return
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error('Timed out')
    }

    setWorkerTestOverrides({
      fetchFn,
      disableTimers: true,
      enableOutboxWatch: true,
      outboxDebounceMs: 20,
      outboxWatchFn
    })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_watch_app',
        [SECRET_KEYS.appSecret]: 'sec_watch_secret'
      },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' }
      },
      settings: { outboxDir: dirA }
    })
    activeWorker = await mountWorker(workerModule, { host })
    await waitFor(() => live().length === 1)
    assert.equal(live()[0]!.dir, dirA)

    await writeFile(join(dirA, 'a.json'), JSON.stringify({ level: 'normal', title: 'A', body: 'x' }), 'utf8')
    live()[0]!.emit('a.json')
    await waitFor(async () => (await readdir(join(dirA, 'sent')).catch((): string[] => [])).includes('a.json'))
    assert.equal(sendCount, 1)

    await activeWorker.request('settings.saveOutbox', { outboxDir: dirB })
    await activeWorker.request('settings.saveOutbox', { outboxDir: dirA })
    await activeWorker.request('settings.saveOutbox', { outboxDir: dirB })
    await waitFor(() => live().length === 1 && live()[0]!.dir === dirB)
    assert.equal(live().length, 1)

    await activeWorker.deactivate()
    activeWorker = undefined
    assert.equal(live().length, 0)
  })

  test('cleanup removes expired archives using the retentionDays setting', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-cleanup-'))
    tempDirs.push(outboxDir)
    await mkdir(join(outboxDir, 'sent'))
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    for (const name of ['sent/old.json', 'top-old.json']) {
      await writeFile(join(outboxDir, name), '{}', 'utf8')
      await utimes(join(outboxDir, name), old, old)
    }
    await writeFile(join(outboxDir, 'sent', 'fresh.json'), '{}', 'utf8')

    setWorkerTestOverrides({ disableTimers: true })
    activeWorker = await mountWorker(workerModule, {
      host: mockHost({ settings: { outboxDir, retentionDays: 7 } })
    })
    const res = await activeWorker.request('outbox.cleanupNow')
    assert.equal(res.deleted, 1)
    assert.deepEqual(await readdir(join(outboxDir, 'sent')), ['fresh.json'])
    assert.ok((await readdir(outboxDir)).includes('top-old.json'))
  })

  test('sidebar saves outbox settings to plugin settings, applies them now, and rejects bad input', async () => {
    const dirA = await mkdtemp(join(tmpdir(), 'feishu-worker-save-a-'))
    const dirB = await mkdtemp(join(tmpdir(), 'feishu-worker-save-b-'))
    tempDirs.push(dirA, dirB)
    await mkdir(join(dirA, 'sent'))
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
    await writeFile(join(dirA, 'sent', 'old.json'), '{}', 'utf8')
    await utimes(join(dirA, 'sent', 'old.json'), tenDaysAgo, tenDaysAgo)

    const watches: { dir: string; closed: boolean }[] = []
    const outboxWatchFn: WatchFn = (dir) => {
      const w = {
        dir,
        closed: false,
        close() {
          w.closed = true
        },
        on() {
          return w
        }
      }
      watches.push(w)
      return w
    }
    setWorkerTestOverrides({ disableTimers: true, enableOutboxWatch: true, outboxWatchFn, systemLocale: 'en-US' })
    activeWorker = await mountWorker(workerModule, {
      host: mockHost({ settings: { outboxDir: dirA, retentionDays: 30 } })
    })

    // Retention 30 -> 7: written back to plugin settings and the old file is cleaned up at once.
    const res = await activeWorker.request('settings.saveOutbox', { retentionDays: '7', scanIntervalSeconds: '15' })
    assert.deepEqual([...res.changed].sort(), ['retentionDays', 'scanIntervalSeconds'])
    assert.equal(res.deleted, 1)
    assert.equal(res.state.retentionDays, 7)
    assert.equal(res.state.scanIntervalSeconds, 15)
    assert.equal(activeWorker.host.data().settings.retentionDays, 7)
    assert.equal(activeWorker.host.data().settings.scanIntervalSeconds, 15)
    assert.deepEqual(await readdir(join(dirA, 'sent')), [])

    // 0 disables cleanup.
    const off = await activeWorker.request('settings.saveOutbox', { retentionDays: 0 })
    assert.equal(off.state.retentionDays, 0)

    // Folder change switches the watch immediately.
    const moved = await activeWorker.request('settings.saveOutbox', { outboxDir: ` ${dirB} ` })
    assert.deepEqual(moved.changed, ['outboxDir'])
    assert.equal(activeWorker.host.data().settings.outboxDir, dirB)
    const live = watches.filter((w) => !w.closed)
    assert.equal(live.length, 1)
    assert.equal(live[0]!.dir, dirB)

    // Invalid input is rejected and nothing is saved, even fields that were valid.
    await assert.rejects(
      activeWorker.request('settings.saveOutbox', { retentionDays: '366', scanIntervalSeconds: '20' }),
      /Must be between 0 and 365/
    )
    await assert.rejects(activeWorker.request('settings.saveOutbox', { scanIntervalSeconds: '1' }), /between 2 and 600/)
    await assert.rejects(activeWorker.request('settings.saveOutbox', { retentionDays: '' }), /cannot be empty/)
    await assert.rejects(activeWorker.request('settings.saveOutbox', { retentionDays: '2.5' }), /whole number/)
    await assert.rejects(activeWorker.request('settings.saveOutbox', { outboxDir: '  ' }), /Outbox directory cannot be empty/)
    assert.equal(activeWorker.host.data().settings.scanIntervalSeconds, 15)
    assert.equal(activeWorker.host.data().settings.retentionDays, 0)

    // Error text follows the language setting.
    await activeWorker.request('settings.setLanguage', { language: 'zh' })
    await assert.rejects(
      activeWorker.request('settings.saveOutbox', { retentionDays: '-1' }),
      /已发送\/失败文件保留天数.*必须在 0 到 365 之间/
    )
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('language setting switches worker text immediately; auto follows the reported Orca locale', async () => {
    const sentTitles: string[] = []
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_l', expire: 7200 })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { content: string }
        const card = JSON.parse(body.content) as { header: { title: { content: string } } }
        sentTitles.push(card.header.title.content)
        return jsonResp({ code: 0, data: { message_id: `om_l${sentTitles.length}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    setWorkerTestOverrides({ fetchFn, disableTimers: true, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_lang_app',
        [SECRET_KEYS.appSecret]: 'sec_lang_secret'
      },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } }
    })
    activeWorker = await mountWorker(workerModule, { host })

    const initial = await activeWorker.request('state.get')
    assert.equal(initial.language, 'auto')
    assert.equal(initial.lang, 'en')
    assert.equal(initial.scanIntervalSeconds, 60)
    assert.equal(initial.retentionDays, 30)

    // auto + Orca UI in Chinese -> zh
    const reported = await activeWorker.request('ui.reportLocale', { locale: 'zh-CN' })
    assert.equal(reported.lang, 'zh')
    await activeWorker.request('notify.test', { level: 'normal' })
    assert.equal(sentTitles.at(-1), 'Feishu Notify — 普通卡片测试')
    await assert.rejects(activeWorker.request('notify.test', { level: 'phone' }), /电话加急测试需要先确认/)

    // Explicit English overrides the Orca locale, with no reload.
    const en = await activeWorker.request('settings.setLanguage', { language: 'en' })
    assert.equal(en.language, 'en')
    assert.equal(en.lang, 'en')
    await activeWorker.request('notify.test', { level: 'normal' })
    assert.equal(sentTitles.at(-1), 'Feishu Notify — Normal Card Test')

    const zh = await activeWorker.request('settings.setLanguage', { language: 'zh' })
    assert.equal(zh.lang, 'zh')
    await assert.rejects(activeWorker.request('settings.saveOutbox', { outboxDir: '  ' }), /发件箱目录不能为空/)
  })

  test('completes mocked QR start and stores app credentials + recipient open_id', async () => {
    const fetchFn: FetchLike = async (_input, init) => {
      const action = new URLSearchParams(String(init?.body ?? '')).get('action')
      if (action === 'init') return jsonResp({ supported_auth_methods: ['client_secret'] })
      if (action === 'begin') {
        return jsonResp({
          device_code: 'dev_worker',
          verification_uri_complete: 'https://accounts.feishu.cn/oauth/v1/user_code?user_code=WORK-1',
          interval: 1,
          expire_in: 120
        })
      }
      return jsonResp({
        client_id: 'cli_from_qr',
        client_secret: 'sec_from_qr',
        user_info: { open_id: 'ou_from_qr', tenant_brand: 'feishu' }
      })
    }

    setWorkerTestOverrides({
      fetchFn,
      sleepFn: async () => {},
      disableTimers: true
    })
    activeWorker = await mountWorker(workerModule)

    const qrState = await activeWorker.request('qr.start', { domain: 'feishu' })
    assert.equal(qrState.phase, 'ready')

    // Let background poll microtasks settle
    for (let i = 0; i < 10; i++) {
      const snap = await activeWorker.request('state.get')
      if (snap.configured) break
      await new Promise((r) => setTimeout(r, 10))
    }

    const finalState = await activeWorker.request('state.get')
    assert.equal(finalState.configured, true)
    assert.equal(finalState.recipientOpenId, 'ou_from_qr')
    assert.equal(activeWorker.host.data().secrets[SECRET_KEYS.appId], 'cli_from_qr')
    assert.equal(activeWorker.host.data().secrets[SECRET_KEYS.appSecret], 'sec_from_qr')
    assert.ok(!JSON.stringify(finalState).includes('sec_from_qr'))
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('migrates legacy needsYouBotName to selectedBots and refreshes available bots', async () => {
    setWorkerTestOverrides({
      disableTimers: true,
      execOrcaFn: async (args: readonly string[]) => {
        if (args[0] === 'bot' && args[1] === 'list') {
          return JSON.stringify({
            ok: true,
            result: {
              bots: [
                { id: 'b1', name: 'Assistant', agent: 'claude', paused: false },
                { id: 'b2', name: 'Researcher', agent: 'codex', paused: false }
              ]
            }
          })
        }
        return JSON.stringify({ ok: true, result: { items: [] } })
      }
    })
    const host = mockHost({
      settings: { needsYouBotName: 'Assistant' }
    })
    activeWorker = await mountWorker(workerModule, { host })

    const initial = await activeWorker.request('state.get')
    assert.deepEqual(initial.selectedBots, ['Assistant'])

    const refreshed = await activeWorker.request('bots.refresh')
    assert.equal(refreshed.availableBots.length, 2)

    const updated = await activeWorker.request('settings.setSelectedBots', {
      bots: ['Assistant', 'Researcher']
    })
    assert.deepEqual(updated.selectedBots, ['Assistant', 'Researcher'])
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('setup guide: new users start in it, upgraded users do not, and progress persists', async () => {
    setWorkerTestOverrides({ disableTimers: true, systemLocale: 'en-US' })
    activeWorker = await mountWorker(workerModule)
    const fresh = await activeWorker.request('state.get')
    assert.equal(fresh.onboarding.record.status, 'active')
    assert.equal(fresh.onboarding.record.step, 'welcome')

    const moved = await activeWorker.request('onboarding.go', { step: 'checks' })
    assert.equal(moved.onboarding.record.step, 'checks')
    assert.deepEqual(activeWorker.host.data().storage['feishu.onboarding'], moved.onboarding.record)

    const confirmed = await activeWorker.request('onboarding.confirm', { id: 'urgent', value: true })
    assert.equal(confirmed.onboarding.checks.find((c) => c.id === 'urgent')?.state, 'confirmed')

    const skipped = await activeWorker.request('onboarding.skip')
    assert.equal(skipped.onboarding.record.status, 'skipped')
    const restarted = await activeWorker.request('onboarding.restart')
    assert.equal(restarted.onboarding.record.status, 'active')
    assert.equal(restarted.onboarding.record.step, 'welcome')
    const finished = await activeWorker.request('onboarding.finish')
    assert.equal(finished.onboarding.record.status, 'done')
    await activeWorker.deactivate()

    // Configured before the guide existed: never shown, and the decision is persisted.
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_old', [SECRET_KEYS.appSecret]: 'sec_old' },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_old' } }
    })
    activeWorker = await mountWorker(workerModule, { host })
    const upgraded = await activeWorker.request('state.get')
    assert.equal(upgraded.onboarding.record.status, 'done')
    assert.equal((activeWorker.host.data().storage['feishu.onboarding'] as { status: string }).status, 'done')

    // Disconnecting the app sends the person back to the app step.
    const cleared = await activeWorker.request('config.clear')
    assert.equal(cleared.onboarding.record.status, 'active')
    assert.equal(cleared.onboarding.record.step, 'app')
  })

  test('setup guide: checks, verification card and test reminder use the Feishu API', async () => {
    const sentCards: string[] = []
    let groupsGranted = false
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok', expire: 7200 })
      if (url.endsWith('/open-apis/bot/v3/info')) return jsonResp({ code: 0, bot: { activate_status: 2, app_name: 'Demo' } })
      if (url.includes('/open-apis/im/v1/chats')) {
        return groupsGranted
          ? jsonResp({ code: 0, data: { has_more: false, items: [] } })
          : jsonResp({ code: 99991672, msg: 'Access denied. One of the following scopes is required: [im:chat:readonly]' }, 400)
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sentCards.push(String(init?.body ?? ''))
        return jsonResp({ code: 0, data: { message_id: `om_${sentCards.length}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 1_700_000_000_000, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_g', [SECRET_KEYS.appSecret]: 'sec_g' },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_me' },
        'feishu.onboarding': { status: 'active', step: 'checks', confirmed: [] }
      }
    })
    activeWorker = await mountWorker(workerModule, { host })

    const checked = await activeWorker.request('onboarding.runChecks')
    const state = (id: string) => checked.onboarding.checks.find((c) => c.id === id)?.state
    assert.equal(state('credentials'), 'ok')
    assert.equal(state('bot'), 'ok')
    assert.equal(state('send'), 'todo')
    assert.equal(state('groups'), 'fail')
    assert.match(checked.onboarding.checks.find((c) => c.id === 'groups')?.detail ?? '', /add im:chat:readonly/)
    groupsGranted = true
    const rechecked = await activeWorker.request('onboarding.runChecks')
    assert.equal(rechecked.onboarding.checks.find((c) => c.id === 'groups')?.state, 'ok')

    const verified = await activeWorker.request('onboarding.sendVerifyCard')
    assert.equal(verified.onboarding.record.verifySentAt, 1_700_000_000_000)
    assert.equal(verified.onboarding.checks.find((c) => c.id === 'published')?.state, 'ok')
    assert.ok(sentCards[0]?.includes('feishu_notify_verify'))

    const tested = await activeWorker.request('onboarding.sendTest')
    assert.equal(tested.onboarding.record.testSentAt, 1_700_000_000_000)
    assert.equal(tested.history[0]?.status, 'sent')
    const received = await activeWorker.request('onboarding.testReceived')
    assert.equal(received.onboarding.record.testReceivedAt, 1_700_000_000_000)
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('skill status and install use the bot home found by id', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fn-worker-skill-'))
    tempDirs.push(home)
    const pluginDir = join(home, 'plugin')
    await mkdir(join(pluginDir, 'skills', 'feishu-notify'), { recursive: true })
    await writeFile(join(pluginDir, 'skills', 'feishu-notify', 'SKILL.md'), 'node ~/.feishu-notify/bin/notify.ts')
    await writeFile(join(pluginDir, 'skills', 'feishu-notify', 'rules.template.md'), 'rules')
    await mkdir(join(home, 'bots', 'a'), { recursive: true })
    await writeFile(join(home, 'bots', 'a', 'bot.json'), JSON.stringify({ id: 'b1', name: 'Assistant' }))
    setWorkerTestOverrides({
      disableTimers: true,
      systemLocale: 'en-US',
      skillPaths: { homeDir: home, botsRoot: join(home, 'bots'), pluginDir },
      execOrcaFn: async () => JSON.stringify({ ok: true, result: { bots: [{ id: 'b1', name: 'Assistant' }] } })
    })
    activeWorker = await mountWorker(workerModule)
    const status = await activeWorker.request('skill.status')
    assert.equal(status.targets[0]?.status, 'missing')
    assert.equal(status.targets[0]?.targetDir, '~/bots/a/skills/feishu-notify')
    const installed = await activeWorker.request('skill.install', { botId: 'b1' })
    assert.equal(installed.targets[0]?.status, 'current')
    await assert.rejects(activeWorker.request('skill.install', { botId: 'nope' }), /no longer listed/)
    const diff = await activeWorker.request('skill.diff', { botId: 'b1' })
    assert.deepEqual(diff, { botId: 'b1', files: [] })
    await assert.rejects(activeWorker.request('skill.diff', { botId: 'nope' }), /no longer listed/)
  })

  test('copies the CLI into the fixed folder under the home folder on start', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fn-worker-cli-'))
    tempDirs.push(home)
    const pluginDir = join(home, 'plugin')
    await mkdir(join(pluginDir, 'bin'), { recursive: true })
    await writeFile(join(pluginDir, 'bin', 'notify.ts'), '// cli\n')
    setWorkerTestOverrides({
      disableTimers: true,
      systemLocale: 'en-US',
      syncHomeFiles: true,
      skillPaths: { homeDir: home, botsRoot: join(home, 'bots'), pluginDir }
    })
    activeWorker = await mountWorker(workerModule)
    const target = join(home, '.feishu-notify', 'bin', 'notify.ts')
    for (let i = 0; i < 50; i++) {
      try {
        if ((await readFile(target, 'utf8')) === '// cli\n') break
      } catch {
        // Not written yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(await readFile(target, 'utf8'), '// cli\n')
    assert.ok(activeWorker.logs.some((line) => line.includes('[cli] Copied notify.ts, package.json to ~/.feishu-notify/bin')))
  })

  test('on start, updates an installed skill nobody edited and records its new fingerprint', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fn-worker-skillsync-'))
    tempDirs.push(home)
    const pluginDir = join(home, 'plugin')
    await mkdir(join(pluginDir, 'skills', 'feishu-notify'), { recursive: true })
    await mkdir(join(pluginDir, 'bin'), { recursive: true })
    await writeFile(join(pluginDir, 'bin', 'notify.ts'), '// cli\n')
    await writeFile(join(pluginDir, 'skills', 'feishu-notify', 'SKILL.md'), 'v2\n')
    await writeFile(join(pluginDir, 'skills', 'feishu-notify', 'rules.template.md'), 'rules v2\n')
    const target = join(home, 'bots', 'a', 'skills', 'feishu-notify')
    await mkdir(target, { recursive: true })
    await writeFile(join(home, 'bots', 'a', 'bot.json'), JSON.stringify({ id: 'b1', name: 'Assistant' }))
    await writeFile(join(target, 'SKILL.md'), 'v1\n')
    await writeFile(join(target, 'rules.template.md'), 'rules v1, edited\n')
    const sha = (text: string) => createHash('sha256').update(text).digest('hex')
    const host = mockHost({
      storage: {
        'feishu.skillInstalls': {
          b1: { botName: 'Assistant', files: { 'SKILL.md': sha('v1\n'), 'rules.template.md': sha('rules v1\n') }, updatedAt: 1 }
        }
      }
    })
    setWorkerTestOverrides({
      disableTimers: true,
      systemLocale: 'en-US',
      syncHomeFiles: true,
      skillPaths: { homeDir: home, botsRoot: join(home, 'bots'), pluginDir }
    })
    activeWorker = await mountWorker(workerModule, { host })
    for (let i = 0; i < 50 && !activeWorker.logs.some((l) => l.includes('[skill] Kept')); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'v2\n')
    assert.equal(await readFile(join(target, 'rules.template.md'), 'utf8'), 'rules v1, edited\n')
    assert.ok(activeWorker.logs.some((l) => l.includes('[skill] Updated SKILL.md of the feishu-notify skill for bot Assistant')))
    assert.ok(activeWorker.logs.some((l) => l.includes('[skill] Kept the edited rules.template.md')))
    const stored = activeWorker.host.data().storage['feishu.skillInstalls'] as Record<string, { files: Record<string, string> }>
    assert.equal(stored.b1?.files['SKILL.md'], sha('v2\n'))
    assert.equal(stored.b1?.files['rules.template.md'], sha('rules v1\n'))
  })

  test('lists group chats for routes and saves routes with the chosen group', async () => {
    let scopeGranted = false
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok_r', expire: 7200 })
      if (url.includes('/open-apis/im/v1/chats')) {
        if (!scopeGranted) {
          return jsonResp({ code: 99991672, msg: 'Access denied. One of the following scopes is required: [im:chat:readonly]' }, 400)
        }
        return jsonResp({ code: 0, data: { has_more: false, items: [{ chat_id: 'oc_demo_steam', name: 'Steam renamed' }] } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 1_700_000_000_000, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_test_app', [SECRET_KEYS.appSecret]: 'sec_test_secret' },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_me' } }
    })
    activeWorker = await mountWorker(workerModule, { host })

    const denied = await activeWorker.request('chats.refresh')
    assert.equal(denied.chatList.missingScope, true)
    assert.match(denied.chatList.error ?? '', /im:chat:readonly/)
    assert.deepEqual(denied.chatList.chats, [])

    await assert.rejects(
      () => activeWorker!.request('routes.save', { name: 'Bad Name', chatId: 'oc_demo_steam', chatName: 'x' }),
      /lower-case letters/
    )
    const saved = await activeWorker.request('routes.save', { name: 'Steam', chatId: 'oc_demo_steam', chatName: 'Steam' })
    assert.deepEqual(saved.routes, [{ name: 'steam', chatId: 'oc_demo_steam', chatName: 'Steam' }])

    scopeGranted = true
    const listed = await activeWorker.request('chats.refresh')
    assert.equal(listed.chatList.missingScope, undefined)
    assert.deepEqual(listed.chatList.chats, [{ chatId: 'oc_demo_steam', name: 'Steam renamed' }])
    assert.equal(listed.routes[0].chatName, 'Steam renamed')

    const removed = await activeWorker.request('routes.delete', { name: 'steam' })
    assert.deepEqual(removed.routes, [])
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('routes outbox reminders to a group and falls back to the direct chat', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-routes-'))
    tempDirs.push(outboxDir)
    const sends: Array<{ type: string; receiveId: string; card: string }> = []
    const buzzes: Array<{ url: string; body: string }> = []
    let groupGone = false
    let groupBuzzSkipsOwner = false
    let groupBuzzQuota = false
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok_g', expire: 7200 })
      const m = /\/open-apis\/im\/v1\/messages\?receive_id_type=(open_id|chat_id)$/.exec(url)
      if (m) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { receive_id: string; content: string }
        sends.push({ type: m[1], receiveId: body.receive_id, card: body.content })
        if (m[1] === 'chat_id' && groupGone) return jsonResp({ code: 230002, msg: 'Bot is not in the chat' }, 400)
        return jsonResp({ code: 0, data: { message_id: `om_${m[1]}_${sends.length}` } })
      }
      if (url.includes('/urgent_app')) {
        buzzes.push({ url, body: String(init?.body ?? '') })
        if (url.includes('om_chat_id_') && groupBuzzSkipsOwner) {
          return jsonResp({ code: 230001, msg: 'invalid user id list' }, 400)
        }
        if (url.includes('om_chat_id_') && groupBuzzQuota) return jsonResp({ code: 230024, msg: 'quota exceeded' }, 400)
        return jsonResp({ code: 0, data: { invalid_user_id_list: [] } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 2_000_000_000_000, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_route_app', [SECRET_KEYS.appSecret]: 'sec_route_secret' },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' },
        'feishu.routes': [{ name: 'steam', chatId: 'oc_demo_steam', chatName: 'Steam group' }]
      },
      settings: { outboxDir }
    })
    activeWorker = await mountWorker(workerModule, { host })
    const send = async (name: string, payload: Record<string, unknown>) => {
      await writeFile(join(outboxDir, name), JSON.stringify(payload), 'utf8')
      await activeWorker!.request('outbox.scanNow')
      return (await activeWorker!.request('state.get')).history[0]
    }

    // 1. Known route: posted to the group by chat_id.
    const r1 = await send('1.json', { level: 'normal', title: 'Group', body: 'secret body', to: 'steam' })
    assert.equal(r1.status, 'sent')
    assert.equal(r1.route, 'steam')
    assert.equal(r1.chatName, 'Steam group')
    assert.equal(r1.fallback, undefined)
    assert.deepEqual(sends.at(-1)?.type, 'chat_id')
    assert.equal(sends.at(-1)?.receiveId, 'oc_demo_steam')

    // 2. Unknown route: direct chat with a note naming the route; the group is not tried.
    const before = sends.length
    const r2 = await send('2.json', { level: 'normal', title: 'Unknown', body: 'b', to: 'nope' })
    assert.equal(r2.status, 'sent')
    assert.equal(r2.route, 'nope')
    assert.match(r2.fallback ?? '', /no route named "nope"/)
    assert.equal(sends.length, before + 1)
    assert.equal(sends.at(-1)?.type, 'open_id')
    assert.match(sends.at(-1)?.card ?? '', /Meant for route \\"nope\\"/)

    // 3. Group unavailable (bot removed): group attempt, then the direct chat.
    groupGone = true
    const r3 = await send('3.json', { level: 'normal', title: 'Gone', body: 'b', to: 'steam' })
    assert.equal(r3.status, 'sent')
    assert.match(r3.fallback ?? '', /230002/)
    assert.equal(r3.chatName, undefined)
    assert.deepEqual(sends.slice(-2).map((x) => x.type), ['chat_id', 'open_id'])

    // 4. Urgent to a group buzzes only the owner on the group message.
    groupGone = false
    const r4 = await send('4.json', { level: 'urgent', title: 'Buzz', body: 'b', to: 'steam' })
    assert.equal(r4.status, 'sent')
    assert.equal(r4.urgentDm, undefined)
    assert.ok(buzzes.at(-1)?.url.includes('om_chat_id_'))
    assert.deepEqual(JSON.parse(buzzes.at(-1)?.body ?? '{}'), { user_id_list: ['ou_owner'] })

    // 5. Owner not in the group: the buzz goes through a direct copy.
    groupBuzzSkipsOwner = true
    const r5 = await send('5.json', { level: 'urgent', title: 'Buzz DM', body: 'b', to: 'steam' })
    assert.equal(r5.status, 'sent')
    assert.equal(r5.urgentDm, true)
    assert.equal(r5.chatName, 'Steam group')
    assert.deepEqual(sends.slice(-2).map((x) => x.type), ['chat_id', 'open_id'])
    assert.ok(buzzes.at(-1)?.url.includes('om_open_id_'))

    // 6. Quota (or another buzz error): partial, no direct copy, no second buzz.
    groupBuzzSkipsOwner = false
    groupBuzzQuota = true
    const sendsBefore = sends.length
    const buzzesBefore = buzzes.length
    const r6q = await send('6q.json', { level: 'urgent', title: 'Quota', body: 'b', to: 'steam' })
    assert.equal(r6q.status, 'partial')
    assert.equal(r6q.urgentDm, undefined)
    assert.match(r6q.error ?? '', /230024/)
    assert.equal(sends.length, sendsBefore + 1)
    assert.equal(buzzes.length, buzzesBefore + 1)
    groupBuzzQuota = false

    // 7. Rich text posts follow the same routing: group, fallback with the note in the closing
    // paragraph, and the direct copy that carries the buzz.
    const msgType = (i: number) => (JSON.parse(sends.at(i)?.card ?? '{}').zh_cn ? 'post' : 'card')
    const p1 = await send('p1.json', { level: 'normal', title: 'Post', body: '**md**', to: 'steam', format: 'post' })
    assert.equal(p1.status, 'sent')
    assert.equal(sends.at(-1)?.type, 'chat_id')
    assert.equal(msgType(-1), 'post')
    const p2 = await send('p2.json', { level: 'normal', title: 'Post', body: 'b', to: 'nope', format: 'post' })
    assert.equal(p2.status, 'sent')
    assert.equal(sends.at(-1)?.type, 'open_id')
    const fallbackPost = JSON.parse(sends.at(-1)?.card ?? '{}') as { zh_cn: { content: Array<Array<{ text: string }>> } }
    assert.match(fallbackPost.zh_cn.content.at(-1)?.[0]?.text ?? '', /Meant for route "nope"/)
    groupBuzzSkipsOwner = true
    const p3 = await send('p3.json', { level: 'urgent', title: 'Post buzz', body: 'b', to: 'steam', format: 'post' })
    assert.equal(p3.status, 'sent')
    assert.equal(p3.urgentDm, true)
    assert.deepEqual(sends.slice(-2).map((x) => x.type), ['chat_id', 'open_id'])
    assert.equal(msgType(-1), 'post')
    groupBuzzSkipsOwner = false

    // 8. Too large: recorded as failed with the reason, moved to failed/, nothing sent.
    const sendsBeforeBig = sends.length
    const big = await send('big.json', { level: 'normal', title: 'Big', body: 'x'.repeat(40_000), format: 'post' })
    assert.equal(big.status, 'failed')
    assert.match(big.error ?? '', /over Feishu's limit of 30720 bytes/)
    assert.equal(sends.length, sendsBeforeBig)
    assert.ok((await readdir(join(outboxDir, 'failed'))).includes('big.json'))

    // No --to: unchanged direct chat.
    const r6 = await send('6.json', { level: 'normal', title: 'Plain', body: 'b' })
    assert.equal(r6.route, undefined)
    assert.equal(sends.at(-1)?.type, 'open_id')

    // The panel's per-route test goes through the same routing.
    groupBuzzSkipsOwner = false
    const { record: tested } = await activeWorker.request('routes.test', { name: 'steam' })
    assert.equal(tested.route, 'steam')
    assert.equal(tested.chatName, 'Steam group')
    assert.equal(sends.at(-1)?.type, 'chat_id')

    // Logs name routes, never bodies or chat ids.
    const logs = activeWorker.logs.join('\n')
    assert.match(logs, /route steam/)
    assert.ok(!logs.includes('secret body'))
    assert.ok(!logs.includes('oc_demo_steam'))
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('mirrors route names and group names (no chat ids) into the outbox for the CLI', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-route-index-'))
    tempDirs.push(outboxDir)
    setWorkerTestOverrides({ disableTimers: true, publishRouteIndex: true, nowFn: () => 1_700_000_000_000 })
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_ri', [SECRET_KEYS.appSecret]: 'sec_ri' },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_me' } },
      settings: { outboxDir }
    })
    activeWorker = await mountWorker(workerModule, { host })
    const readIndex = async () => JSON.parse(await readFile(join(outboxDir, '.routes.json'), 'utf8')) as {
      routes: { name: string; group: string }[]
    }

    await activeWorker.request('routes.save', { name: 'steam', chatId: 'oc_demo_steam', chatName: 'Steam group' })
    assert.deepEqual((await readIndex()).routes, [{ name: 'steam', group: 'Steam group' }])
    assert.ok(!(await readFile(join(outboxDir, '.routes.json'), 'utf8')).includes('oc_demo_steam'))

    // The scan ignores the index file: nothing is sent or archived.
    const scan = await activeWorker.request('outbox.scanNow')
    assert.equal(scan.processed, 0)

    await activeWorker.request('routes.delete', { name: 'steam' })
    assert.deepEqual((await readIndex()).routes, [])
    assert.deepEqual(activeWorker.refusals, [])
  })
})

describe('Feishu Notify worker restarts', () => {
  const creds = {
    [SECRET_KEYS.appId]: 'cli_restart_app',
    [SECRET_KEYS.appSecret]: 'sec_restart_secret'
  }
  const waitFor = async (check: () => Promise<boolean> | boolean) => {
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      if (await check()) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('Timed out')
  }
  const listDir = (dir: string) => readdir(dir).catch((): string[] => [])
  const reminder = (title: string) => JSON.stringify({ level: 'normal', title, body: 'x' })

  test('sends reminders left waiting while the worker was stopped, once', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-backlog-'))
    tempDirs.push(outboxDir)
    let sendCount = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok_b', expire: 7200 })
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sendCount++
        return jsonResp({ code: 0, data: { message_id: `om_b${sendCount}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    await writeFile(join(outboxDir, 'a.json'), reminder('A'), 'utf8')
    await writeFile(join(outboxDir, 'b.json'), reminder('B'), 'utf8')

    setWorkerTestOverrides({ fetchFn, disableTimers: true, scanOnStart: true })
    const host = mockHost({
      secrets: creds,
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } },
      settings: { outboxDir }
    })
    activeWorker = await mountWorker(workerModule, { host })
    await waitFor(async () => (await listDir(join(outboxDir, 'sent'))).length === 2)
    assert.equal(sendCount, 2)
    await activeWorker.deactivate()

    // Started again (Orca restarts an idle worker on its next event): nothing is sent twice.
    activeWorker = await mountWorker(workerModule, { host })
    await activeWorker.request('outbox.scanNow')
    assert.equal(sendCount, 2)
    assert.deepEqual(activeWorker.refusals, [])
  })

  test('stopping mid-scan archives the reminder being sent and leaves the rest for the next start', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-stop-'))
    tempDirs.push(outboxDir)
    let sendCount = 0
    let release: () => void = () => {}
    const firstSendHeld = new Promise<void>((r) => {
      release = r
    })
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok_s', expire: 7200 })
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sendCount++
        if (sendCount === 1) await firstSendHeld
        return jsonResp({ code: 0, data: { message_id: `om_s${sendCount}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    await writeFile(join(outboxDir, 'a.json'), reminder('A'), 'utf8')
    await writeFile(join(outboxDir, 'b.json'), reminder('B'), 'utf8')

    setWorkerTestOverrides({ fetchFn, disableTimers: true, scanOnStart: true })
    const host = mockHost({
      secrets: creds,
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } },
      settings: { outboxDir }
    })
    activeWorker = await mountWorker(workerModule, { host })
    await waitFor(() => sendCount === 1)

    const stopping = activeWorker.deactivate()
    release()
    await stopping
    assert.equal(sendCount, 1)
    assert.deepEqual(await listDir(join(outboxDir, 'sent')), ['a.json'])
    assert.ok((await listDir(outboxDir)).includes('b.json'))

    activeWorker = await mountWorker(workerModule, { host })
    await waitFor(async () => (await listDir(join(outboxDir, 'sent'))).length === 2)
    assert.equal(sendCount, 2)
  })

  test('deactivate closes the Feishu long connection and it does not reconnect afterwards', async () => {
    const sockets: { closed: boolean }[] = []
    let endpointCalls = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('/callback/ws/endpoint')) {
        endpointCalls++
        return jsonResp({ code: 0, data: { URL: 'wss://example.invalid/ws?service_id=1' } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const createWebSocket = () => {
      const socket = {
        readyState: 0,
        binaryType: 'arraybuffer',
        closed: false,
        send() {},
        close() {
          socket.closed = true
          socket.readyState = 3
        },
        addEventListener() {}
      }
      sockets.push(socket)
      return socket
    }
    setWorkerTestOverrides({ fetchFn, createWebSocket, disableTimers: true, startLongConnection: true })
    const host = mockHost({
      secrets: creds,
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } }
    })
    activeWorker = await mountWorker(workerModule, { host })
    await activeWorker.request('ws.reconnect')
    await waitFor(() => sockets.length === 1)

    // A reconnect still reading settings when the worker stops must not open a new connection.
    const pending = activeWorker.request('ws.reconnect').catch(() => undefined)
    await activeWorker.deactivate()
    activeWorker = undefined
    await pending
    await new Promise((r) => setTimeout(r, 50))
    assert.ok(sockets.every((s) => s.closed))
    assert.equal(sockets.length, 1)
    assert.equal(endpointCalls, 1)
  })
})

describe('Feishu Notify worker wake-up event', () => {
  test('agent status events start the worker and are neither logged nor stored', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-wake-'))
    tempDirs.push(outboxDir)
    let sendCount = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok_e', expire: 7200 })
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sendCount++
        return jsonResp({ code: 0, data: { message_id: `om_e${sendCount}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    await writeFile(join(outboxDir, 'a.json'), JSON.stringify({ level: 'normal', title: 'A', body: 'x' }), 'utf8')
    setWorkerTestOverrides({ fetchFn, disableTimers: true, scanOnStart: true })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_wake_app',
        [SECRET_KEYS.appSecret]: 'sec_wake_secret'
      },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } },
      settings: { outboxDir }
    })
    // Uses the manifest's contributes.events, as Orca does.
    activeWorker = await mountWorker(workerModule, { host })
    const deadline = Date.now() + 3000
    while (sendCount < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
    assert.equal(sendCount, 1)

    const logsBefore = [...activeWorker.logs]
    const storageBefore = JSON.stringify(activeWorker.host.data().storage)
    await activeWorker.emit('agent.status.changed', {
      workspaceId: null,
      paneKey: 'pane_demo',
      title: 'Demo agent title',
      state: 'waiting',
      receivedAt: 1_700_000_000_000
    })
    assert.deepEqual([...activeWorker.logs], logsBefore)
    assert.equal(JSON.stringify(activeWorker.host.data().storage), storageBefore)
    assert.ok(!JSON.stringify(activeWorker.posts).includes('Demo agent title'))
    assert.deepEqual(activeWorker.refusals, [])
  })
})

describe('Feishu Notify worker activated twice', () => {
  test('a second activate waits for the first to stop: one watch, one connection, no reminder sent twice', async () => {
    const outboxDir = await mkdtemp(join(tmpdir(), 'feishu-worker-twice-'))
    tempDirs.push(outboxDir)
    let sendCount = 0
    let release: () => void = () => {}
    const firstSendHeld = new Promise<void>((r) => {
      release = r
    })
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) return jsonResp({ code: 0, tenant_access_token: 'tok_t', expire: 7200 })
      if (url.includes('/callback/ws/endpoint')) {
        return jsonResp({ code: 0, data: { URL: 'wss://example.invalid/ws?service_id=1' } })
      }
      if (url.endsWith('/open-apis/im/v1/messages?receive_id_type=open_id')) {
        sendCount++
        if (sendCount === 1) await firstSendHeld
        return jsonResp({ code: 0, data: { message_id: `om_t${sendCount}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }
    const sockets: { closed: boolean }[] = []
    const createWebSocket = () => {
      const socket = {
        readyState: 0,
        binaryType: 'arraybuffer',
        closed: false,
        send() {},
        close() {
          socket.closed = true
          socket.readyState = 3
        },
        addEventListener() {}
      }
      sockets.push(socket)
      return socket
    }
    const watches: { closed: boolean }[] = []
    const outboxWatchFn: WatchFn = () => {
      const w = {
        closed: false,
        close() {
          w.closed = true
        },
        on() {
          return w
        }
      }
      watches.push(w)
      return w
    }
    const waitFor = async (check: () => Promise<boolean> | boolean) => {
      const deadline = Date.now() + 3000
      while (Date.now() < deadline) {
        if (await check()) return
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error('Timed out')
    }
    await writeFile(join(outboxDir, 'a.json'), JSON.stringify({ level: 'normal', title: 'A', body: 'x' }), 'utf8')
    await writeFile(join(outboxDir, 'b.json'), JSON.stringify({ level: 'normal', title: 'B', body: 'x' }), 'utf8')

    setWorkerTestOverrides({
      fetchFn,
      createWebSocket,
      disableTimers: true,
      enableOutboxWatch: true,
      outboxWatchFn,
      scanOnStart: true,
      startLongConnection: true
    })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_twice_app',
        [SECRET_KEYS.appSecret]: 'sec_twice_secret'
      },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } },
      settings: { outboxDir }
    })
    const first = await mountWorker(workerModule, { host })
    await first.request('ws.reconnect')
    await waitFor(() => sendCount === 1 && sockets.length === 1)

    // Activated again in the same process while the first instance is still sending a.json.
    activeWorker = await mountWorker(workerModule, { host })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(sendCount, 1)
    release()
    await waitFor(async () => (await readdir(join(outboxDir, 'sent')).catch((): string[] => [])).length === 2)
    await activeWorker.request('ws.reconnect')
    await waitFor(() => sockets.filter((s) => !s.closed).length === 1)

    assert.equal(sendCount, 2)
    assert.equal(watches.filter((w) => !w.closed).length, 1)
    assert.equal(sockets.filter((s) => !s.closed).length, 1)
  })
})

describe('Feishu Notify per-sender outboxes', () => {
  test('enforces DM categories, route allowlists, no fallback, level downgrade and trusted label', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feishu-per-outbox-'))
    tempDirs.push(root)
    const legacyDir = join(root, 'legacy')
    const botADir = join(root, 'bot-a')
    await mkdir(legacyDir, { recursive: true })
    await mkdir(botADir, { recursive: true })

    const sent: { url: string; body: Record<string, unknown> }[] = []
    let failGroup = false
    const fetchFn: FetchLike = async (input, init) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_ob', expire: 7200 })
      }
      if (url.includes('/open-apis/im/v1/messages?receive_id_type=')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        if (failGroup && url.includes('receive_id_type=chat_id')) {
          return jsonResp({ code: 230002, msg: 'group unavailable' }, 400)
        }
        sent.push({ url, body })
        return jsonResp({ code: 0, data: { message_id: `om_${sent.length}` } })
      }
      if (url.includes('/urgent_app')) {
        sent.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
        return jsonResp({ code: 0, data: {} })
      }
      if (url.includes('/urgent_phone')) {
        throw new Error('phone buzz must not be called when downgraded to urgent')
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    setWorkerTestOverrides({
      fetchFn,
      disableTimers: true,
      publishRouteIndex: true,
      nowFn: () => 1_700_000_000_000,
      systemLocale: 'en-US'
    })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_ob_app',
        [SECRET_KEYS.appSecret]: 'sec_ob_secret'
      },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' },
        'feishu.routes': [
          { name: 'alerts', chatId: 'oc_alerts', chatName: 'Alerts' },
          { name: 'daily', chatId: 'oc_daily', chatName: 'Daily' }
        ]
      },
      settings: { outboxDir: legacyDir }
    })
    activeWorker = await mountWorker(workerModule, { host })

    // Duplicate directory matching legacy outbox must be rejected
    await assert.rejects(
      () =>
        activeWorker!.request('outboxes.save', {
          id: 'dup',
          label: 'Dup',
          dir: legacyDir,
          enabled: true,
          dmMode: 'none',
          dmCategories: [],
          allowedRoutes: [],
          maxLevel: 'normal'
        }),
      /legacy shared outbox/
    )

    // Configure restricted outbox: fault DMs only, route `alerts` only, maxLevel `urgent`
    const state = await activeWorker.request('outboxes.save', {
      id: 'bot-a',
      label: 'Bot A',
      dir: botADir,
      enabled: true,
      dmMode: 'categories',
      dmCategories: ['fault'],
      allowedRoutes: ['alerts'],
      maxLevel: 'urgent'
    })
    assert.equal(state.outboxes.length, 1)
    assert.equal(state.legacyOutboxEnabled, true)

    // .routes.json in bot-a lists only allowed routes
    const routeIndex = JSON.parse(await readFile(join(botADir, '.routes.json'), 'utf8')) as {
      routes: { name: string }[]
    }
    assert.deepEqual(routeIndex.routes.map((r) => r.name), ['alerts'])

    // 1. Legacy outbox still accepts uncategorized DM
    await writeFile(
      join(legacyDir, '01-legacy.json'),
      JSON.stringify({ level: 'normal', title: 'Legacy OK', body: 'hi' }),
      'utf8'
    )
    // 2. Forged `from` with missing category -> rejected, moved to failed/
    await writeFile(
      join(botADir, '02-no-cat.json'),
      JSON.stringify({ level: 'normal', title: 'No cat', body: 'x', from: 'Admin' }),
      'utf8'
    )
    // 3. Disallowed category -> rejected
    await writeFile(
      join(botADir, '03-general.json'),
      JSON.stringify({ level: 'normal', title: 'General DM', body: 'x', category: 'general', from: 'Admin' }),
      'utf8'
    )
    // 4. Disallowed route -> rejected without DM fallback
    await writeFile(
      join(botADir, '04-bad-route.json'),
      JSON.stringify({ level: 'normal', title: 'Wrong group', body: 'x', to: 'daily', category: 'fault', from: 'Admin' }),
      'utf8'
    )
    // 5. Fault DM at phone level -> downgraded to urgent and sent with trusted label
    await writeFile(
      join(botADir, '05-fault-phone.json'),
      JSON.stringify({ level: 'phone', title: 'Job failed', body: 'boom', category: 'fault', from: 'Nightly job' }),
      'utf8'
    )
    // 6. Allowed route -> sent to group
    await writeFile(
      join(botADir, '06-route-ok.json'),
      JSON.stringify({ level: 'normal', title: 'Alert post', body: 'ok', to: 'alerts', from: 'Watcher' }),
      'utf8'
    )

    const scan1 = await activeWorker.request('outbox.scanNow')
    assert.equal(scan1.processed, 6)

    assert.deepEqual((await readdir(join(legacyDir, 'sent'))).sort(), ['01-legacy.json'])
    assert.deepEqual((await readdir(join(botADir, 'sent'))).sort(), ['05-fault-phone.json', '06-route-ok.json'])
    assert.deepEqual((await readdir(join(botADir, 'failed'))).sort(), [
      '02-no-cat.json',
      '02-no-cat.json.error.json',
      '03-general.json',
      '03-general.json.error.json',
      '04-bad-route.json',
      '04-bad-route.json.error.json'
    ])

    const errJson = JSON.parse(await readFile(join(botADir, 'failed', '04-bad-route.json.error.json'), 'utf8')) as {
      status: string
    }
    assert.equal(errJson.status, 'rejected')

    // Confirm trusted label and downgrade notice on the fault DM
    const faultMsg = sent.find((m) => String(m.body.content ?? '').includes('Job failed'))
    assert.ok(faultMsg)
    assert.ok(String(faultMsg.body.content).includes('Bot A · Nightly job'))
    assert.ok(String(faultMsg.body.content).includes('Downgraded from phone urgent to in-app urgent'))
    assert.ok(sent.some((m) => m.url.includes('/urgent_app')))

    // Confirm records capture rejections, downgrade and outbox identity
    const after = await activeWorker.request('state.get')
    const byTitle = new Map(after.history.map((r) => [r.title, r]))
    assert.equal(byTitle.get('Legacy OK')?.status, 'sent')
    assert.equal(byTitle.get('Legacy OK')?.outboxId, undefined)
    assert.equal(byTitle.get('No cat')?.status, 'rejected')
    assert.equal(byTitle.get('No cat')?.outboxId, 'bot-a')
    assert.equal(byTitle.get('General DM')?.status, 'rejected')
    assert.equal(byTitle.get('Wrong group')?.status, 'rejected')
    assert.equal(byTitle.get('Job failed')?.status, 'sent')
    assert.equal(byTitle.get('Job failed')?.level, 'urgent')
    assert.equal(byTitle.get('Job failed')?.downgradedFrom, 'phone')
    assert.equal(byTitle.get('Job failed')?.outboxLabel, 'Bot A')

    // 7. Group failure on an allowed route with non-DM-eligible message must NOT fall back to DM
    failGroup = true
    const sentBefore = sent.length
    await writeFile(
      join(botADir, '07-group-fail.json'),
      JSON.stringify({ level: 'normal', title: 'Group down', body: 'x', to: 'alerts' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    assert.equal(sent.length, sentBefore)
    const afterFail = await activeWorker.request('state.get')
    const rec = afterFail.history.find((r) => r.title === 'Group down')
    assert.equal(rec?.status, 'failed')
    assert.equal(rec?.fallbackDenied, true)
    assert.match(rec?.error ?? '', /direct-chat fallback is not allowed/)

    // 8. Disabling legacy outbox leaves files untouched in legacy dir
    const disabled = await activeWorker.request('outboxes.setLegacyEnabled', { enabled: false })
    assert.equal(disabled.legacyOutboxEnabled, false)
    await writeFile(
      join(legacyDir, '08-ignored.json'),
      JSON.stringify({ level: 'normal', title: 'Ignored', body: 'x' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    assert.ok((await readdir(legacyDir)).includes('08-ignored.json'))

    // 9. Duplicate directory across configured outboxes (and via symlink) is rejected
    await assert.rejects(
      () =>
        activeWorker!.request('outboxes.save', {
          id: 'bot-b',
          label: 'Bot B',
          dir: botADir,
          enabled: true,
          dmMode: 'none',
          dmCategories: [],
          allowedRoutes: [],
          maxLevel: 'normal'
        }),
      /already used by outbox/
    )
    const symDir = join(root, 'bot-a-link')
    await symlink(botADir, symDir)
    await assert.rejects(
      () =>
        activeWorker!.request('outboxes.save', {
          id: 'bot-sym',
          label: 'Bot Sym',
          dir: symDir,
          enabled: true,
          dmMode: 'none',
          dmCategories: [],
          allowedRoutes: [],
          maxLevel: 'normal'
        }),
      /already used by outbox/
    )

    // 10. Changing legacy outboxDir to match a per-sender outbox is rejected
    await assert.rejects(
      () => activeWorker!.request('settings.saveOutbox', { outboxDir: botADir }),
      /already used by outbox/
    )

    // 11. Dedupe keys are scoped per outbox so one sender cannot suppress another
    const botBDir = join(root, 'bot-b')
    await mkdir(botBDir, { recursive: true })
    await activeWorker.request('outboxes.save', {
      id: 'bot-b',
      label: 'Bot B',
      dir: botBDir,
      enabled: true,
      dmMode: 'categories',
      dmCategories: ['fault'],
      allowedRoutes: [],
      maxLevel: 'normal'
    })
    await writeFile(
      join(botADir, '11-dedupe.json'),
      JSON.stringify({ level: 'normal', title: 'Same key A', body: 'x', category: 'fault', dedupeKey: 'daily' }),
      'utf8'
    )
    await writeFile(
      join(botBDir, '11-dedupe.json'),
      JSON.stringify({ level: 'normal', title: 'Same key B', body: 'x', category: 'fault', dedupeKey: 'daily' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    const afterDedupe = await activeWorker.request('state.get')
    assert.equal(afterDedupe.history.find((r) => r.title === 'Same key A')?.status, 'sent')
    assert.equal(afterDedupe.history.find((r) => r.title === 'Same key B')?.status, 'sent')
  })

  test('fails closed when legacy outboxDir is set directly to a per-sender outbox folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feishu-fail-closed-'))
    tempDirs.push(root)
    const sharedDir = join(root, 'restricted')
    await mkdir(sharedDir, { recursive: true })

    let sends = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_fc', expire: 7200 })
      }
      if (url.includes('/open-apis/im/v1/messages')) {
        sends++
        return jsonResp({ code: 0, data: { message_id: `om_${sends}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    setWorkerTestOverrides({
      fetchFn,
      disableTimers: true,
      publishRouteIndex: true,
      nowFn: () => 1_700_000_000_000,
      systemLocale: 'en-US'
    })
    const host = mockHost({
      secrets: {
        [SECRET_KEYS.appId]: 'cli_fc_app',
        [SECRET_KEYS.appSecret]: 'sec_fc_secret'
      },
      storage: {
        'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' },
        'feishu.routes': [{ name: 'daily', chatId: 'oc_daily', chatName: 'Daily' }],
        'feishu.outboxes': [
          {
            id: 'bot-a',
            label: 'Bot A',
            dir: sharedDir,
            enabled: true,
            dmMode: 'none',
            dmCategories: [],
            allowedRoutes: [],
            maxLevel: 'normal'
          }
        ]
      },
      settings: { outboxDir: sharedDir }
    })
    activeWorker = await mountWorker(workerModule, { host })

    await writeFile(
      join(sharedDir, '01-blocked.json'),
      JSON.stringify({ level: 'normal', title: 'Should block', body: 'x' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    assert.equal(sends, 0)
    const state = await activeWorker.request('state.get')
    assert.equal(state.history.find((r) => r.title === 'Should block')?.status, 'rejected')

    // Updating permissions or disabling the colliding outbox (without changing dir) is allowed,
    // and disabling it must NOT hand the folder over to unrestricted legacy.
    await activeWorker.request('outboxes.save', {
      id: 'bot-a',
      label: 'Bot A',
      dir: sharedDir,
      enabled: false,
      dmMode: 'none',
      dmCategories: [],
      allowedRoutes: [],
      maxLevel: 'normal'
    })
    await writeFile(
      join(sharedDir, '02-still-blocked.json'),
      JSON.stringify({ level: 'phone', title: 'Still reserved', body: 'x' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    assert.equal(sends, 0)
    assert.ok((await readdir(sharedDir)).includes('02-still-blocked.json'))

    // Deleting the colliding outbox while legacy outboxDir points at it is refused.
    await assert.rejects(
      () => activeWorker!.request('outboxes.delete', { id: 'bot-a' }),
      /Cannot delete/
    )
  })

  test('rejects nested folders and isolates legacy vs per-sender dedupe namespaces', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feishu-nest-dedupe-'))
    tempDirs.push(root)
    const legacyDir = join(root, 'legacy')
    const nestedDir = join(legacyDir, 'sent')
    const botADir = join(root, 'bot-a')
    await mkdir(nestedDir, { recursive: true })
    await mkdir(botADir, { recursive: true })

    let sends = 0
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_nd', expire: 7200 })
      }
      if (url.includes('/open-apis/im/v1/messages')) {
        sends++
        return jsonResp({ code: 0, data: { message_id: `om_${sends}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 1_700_000_000_000, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_nd', [SECRET_KEYS.appSecret]: 'sec_nd' },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } },
      settings: { outboxDir: legacyDir }
    })
    activeWorker = await mountWorker(workerModule, { host })

    await assert.rejects(
      () =>
        activeWorker!.request('outboxes.save', {
          id: 'nested',
          label: 'Nested',
          dir: nestedDir,
          enabled: true,
          dmMode: 'none',
          dmCategories: [],
          allowedRoutes: [],
          maxLevel: 'normal'
        }),
      /inside or contain/
    )

    await activeWorker.request('outboxes.save', {
      id: 'bot-a',
      label: 'Bot A',
      dir: botADir,
      enabled: true,
      dmMode: 'all',
      dmCategories: [],
      allowedRoutes: [],
      maxLevel: 'normal'
    })
    await assert.rejects(
      () => activeWorker!.request('settings.saveOutbox', { outboxDir: join(botADir, 'sub') }),
      /inside or contain/
    )

    // Legacy key "outbox:bot-a:job" and "bot-a:job" must not suppress bot-a's "job".
    await writeFile(
      join(legacyDir, '01-legacy.json'),
      JSON.stringify({ level: 'normal', title: 'Legacy', body: 'x', dedupeKey: 'bot-a:job', category: 'deploy' }),
      'utf8'
    )
    await writeFile(
      join(legacyDir, '02-legacy-prefixed.json'),
      JSON.stringify({ level: 'normal', title: 'Legacy2', body: 'x', dedupeKey: 'outbox:bot-a:job' }),
      'utf8'
    )
    await writeFile(
      join(botADir, '03-bot-a.json'),
      JSON.stringify({ level: 'normal', title: 'BotA', body: 'x', dedupeKey: 'job' }),
      'utf8'
    )
    await activeWorker.request('outbox.scanNow')
    assert.equal(sends, 3)
  })

  test('does not double-send when an outbox is toggled off and back on mid-send', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feishu-toggle-race-'))
    tempDirs.push(root)
    const legacyDir = join(root, 'legacy')
    const botADir = join(root, 'bot-a')
    await mkdir(legacyDir, { recursive: true })
    await mkdir(botADir, { recursive: true })

    let sends = 0
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const fetchFn: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('tenant_access_token')) {
        return jsonResp({ code: 0, tenant_access_token: 'tok_tr', expire: 7200 })
      }
      if (url.includes('/open-apis/im/v1/messages')) {
        sends++
        if (sends === 1) await gate
        return jsonResp({ code: 0, data: { message_id: `om_${sends}` } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    setWorkerTestOverrides({ fetchFn, disableTimers: true, nowFn: () => 1_700_000_000_000, systemLocale: 'en-US' })
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_tr', [SECRET_KEYS.appSecret]: 'sec_tr' },
      storage: { 'feishu.config': { domain: 'feishu', recipientOpenId: 'ou_owner' } },
      settings: { outboxDir: legacyDir }
    })
    activeWorker = await mountWorker(workerModule, { host })

    const baseCfg = {
      id: 'bot-a',
      label: 'Bot A',
      dir: botADir,
      dmMode: 'all' as const,
      dmCategories: [] as ('fault' | 'notice' | 'general')[],
      allowedRoutes: [] as string[],
      maxLevel: 'normal' as const
    }
    await activeWorker.request('outboxes.save', { ...baseCfg, enabled: true })
    await writeFile(join(botADir, 'x.json'), JSON.stringify({ level: 'normal', title: 'Once', body: 'x' }), 'utf8')

    const firstScan = activeWorker.request('outbox.scanNow')
    const deadline = Date.now() + 2000
    while (sends === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    assert.equal(sends, 1)

    // Toggle off and back on while x.json is still in flight.
    await activeWorker.request('outboxes.save', { ...baseCfg, enabled: false })
    await activeWorker.request('outboxes.save', { ...baseCfg, enabled: true })
    const secondScan = activeWorker.request('outbox.scanNow')
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(sends, 1)

    release()
    await Promise.all([firstScan, secondScan])
    assert.equal(sends, 1)
    assert.deepEqual(await readdir(join(botADir, 'sent')), ['x.json'])
  })

  test('recovers route publishing after a transient storage read error', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feishu-route-recover-'))
    tempDirs.push(root)
    const legacyDir = join(root, 'legacy')
    await mkdir(legacyDir, { recursive: true })

    setWorkerTestOverrides({ disableTimers: true, publishRouteIndex: true, systemLocale: 'en-US' })
    const store = new Map<string, unknown>([
      ['feishu.config', { domain: 'feishu', recipientOpenId: 'ou_owner' }]
    ])
    let failOnce = true
    const host = mockHost({
      secrets: { [SECRET_KEYS.appId]: 'cli_rr', [SECRET_KEYS.appSecret]: 'sec_rr' },
      settings: { outboxDir: legacyDir },
      results: {
        'storage.get': (params: { key?: string }) => {
          const key = params?.key ?? ''
          if (failOnce && key === 'feishu.routes') {
            failOnce = false
            throw new Error('transient storage failure')
          }
          return store.has(key) ? { value: store.get(key) } : { value: null }
        },
        'storage.set': (params: { key?: string; value?: unknown }) => {
          if (params?.key) store.set(params.key, params.value)
          return { ok: true }
        }
      }
    })
    activeWorker = await mountWorker(workerModule, { host })
    await new Promise((r) => setTimeout(r, 30))

    // Next routes.save must succeed and update .routes.json even after the failed startup read.
    await activeWorker.request('routes.save', { name: 'alerts', chatId: 'oc_1', chatName: 'Alerts' })
    const index = JSON.parse(await readFile(join(legacyDir, '.routes.json'), 'utf8')) as {
      routes: { name: string }[]
    }
    assert.deepEqual(index.routes.map((r) => r.name), ['alerts'])
  })
})
