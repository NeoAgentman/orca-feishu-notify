// Screenshot demo entry. `scripts/screenshots/run.mjs` loads a copy of this plugin with this file
// as `main`, so the real plugin's storage, secrets and Feishu app are never touched. Every network
// call and `orca` CLI call is answered with made-up demo data; nothing leaves the machine.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import activateReal, { deactivate as deactivateReal, setWorkerTestOverrides } from '../../src/worker'
import type { FetchLike } from '../../src/feishu/qr-auth'
import type { WebSocketLike } from '../../src/feishu/ws'

const pluginDir = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
// The run script places the copy at <demo home>/plugins/orca-feishu-notify.
const demoHome = dirname(dirname(pluginDir))

const DEMO_BOTS = [
  { id: 'demo-bot-assistant', name: 'Assistant', agent: 'claude', paused: false },
  { id: 'demo-bot-research', name: 'Research', agent: 'codex', paused: false }
]

function json(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) }
}

let messageCounter = 0
const fakeFetch: FetchLike = async (input, init) => {
  const url = String(input)
  if (url.includes('/oauth/v1/app/registration')) {
    const body = String(init?.body ?? '')
    if (body.includes('action=init')) return json({ supported_auth_methods: ['client_secret'] })
    if (body.includes('action=begin')) {
      return json({
        device_code: 'demo-device-code',
        verification_uri_complete: 'https://example.com/feishu-notify-demo',
        user_code: 'DEMO-2026',
        interval: 600,
        expires_in: 600
      })
    }
    return json({ error: 'authorization_pending' })
  }
  if (url.includes('/tenant_access_token/')) return json({ code: 0, tenant_access_token: 't-demo', expire: 7200 })
  if (url.includes('/bot/v3/info')) return json({ code: 0, bot: { activate_status: 2, app_name: 'Feishu Notify' } })
  if (url.includes('/callback/ws/endpoint')) {
    return json({ code: 0, data: { URL: 'wss://example.invalid/ws?service_id=1', ClientConfig: { PingInterval: 3600 } } })
  }
  if (url.includes('/open-apis/im/v1/messages')) {
    messageCounter++
    return json({ code: 0, data: { message_id: `om_demo_${messageCounter}` } })
  }
  throw new Error(`demo: no network (${url})`)
}

function fakeSocket(): WebSocketLike {
  const open: (() => void)[] = []
  const socket = {
    readyState: 1,
    binaryType: 'arraybuffer',
    send() {},
    close() {},
    addEventListener(type: string, listener: () => void) {
      if (type === 'open') open.push(listener)
    }
  } as unknown as WebSocketLike
  setTimeout(() => open.forEach((fn) => fn()), 50)
  return socket
}

setWorkerTestOverrides({
  disableTimers: true,
  startLongConnection: true,
  fetchFn: fakeFetch,
  createWebSocket: () => fakeSocket(),
  // QR polling waits "forever" so the code stays on screen.
  sleepFn: (_ms, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve())),
  execOrcaFn: async (args) => {
    if (args[0] === 'bot' && args[1] === 'list') return JSON.stringify({ ok: true, result: { bots: DEMO_BOTS } })
    if (args[0] === 'bot' && args[1] === 'item') return JSON.stringify({ ok: true, result: { items: [] } })
    throw new Error('demo: orca CLI is not available')
  },
  skillPaths: { homeDir: demoHome, botsRoot: join(demoHome, '.orca', 'bots'), pluginDir }
})

const DEMO_TEXT = {
  en: {
    item: '[Assistant · Needs you] #12 Pick a release date',
    disk: 'Disk usage above 90% on build server',
    backup: 'Nightly backup finished',
    deduped: 'Skipped: duplicate dedupeKey within 24 hours.',
    down: 'Payment service is down',
    a1: 'Ship on Friday',
    a2: 'Use the staging database first'
  },
  zh: {
    item: '[Assistant · 待你处理] #12 选定发布日期',
    disk: '构建服务器磁盘使用率超过 90%',
    backup: '夜间备份已完成',
    deduped: '已跳过：24 小时内 dedupeKey 重复。',
    down: '支付服务不可用',
    a1: '周五发布',
    a2: '先用预发环境的数据库'
  }
}

/** Example Records content (relative to now) so the Records tab is not empty in screenshots. */
async function seedDemoHistory(orca: OrcaWorkerApi, lang: 'en' | 'zh'): Promise<void> {
  const d = DEMO_TEXT[lang]
  const now = Date.now()
  const min = 60_000
  await orca.storage.set('feishu.history', [
    { id: 'd1', timestamp: now - 3 * min, level: 'normal', title: d.item, source: 'needs-you', status: 'sent' },
    { id: 'd2', timestamp: now - 18 * min, level: 'urgent', title: d.disk, source: 'outbox', status: 'sent' },
    { id: 'd3', timestamp: now - 42 * min, level: 'normal', title: d.backup, source: 'outbox', status: 'sent' },
    { id: 'd4', timestamp: now - 65 * min, level: 'normal', title: d.backup, source: 'outbox', status: 'deduped', error: d.deduped },
    { id: 'd5', timestamp: now - 3 * 60 * min, level: 'phone', title: d.down, source: 'outbox', status: 'sent' }
  ])
  await orca.storage.set('feishu.replyHistory', [
    { id: 'r1', timestamp: now - 2 * min, itemNumber: 12, answer: d.a1, source: 'button', status: 'replied' },
    { id: 'r2', timestamp: now - 50 * min, itemNumber: 9, answer: d.a2, source: 'quote', status: 'replied' }
  ])
}

export default function activate(orca: OrcaWorkerApi): void {
  activateReal(orca)
  // Demo only: replace the Records content with example entries in the given language.
  orca.panels.handle('demo.seed', async (input) => {
    const lang = (input as { lang?: string } | undefined)?.lang === 'zh' ? 'zh' : 'en'
    await seedDemoHistory(orca, lang)
    return { ok: true }
  })
}

export async function deactivate(): Promise<void> {
  await deactivateReal()
}
