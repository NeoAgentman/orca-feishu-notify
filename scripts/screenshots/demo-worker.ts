// Screenshot demo entry. `scripts/screenshots/run.mjs` loads a copy of this plugin with this file
// as `main`, so the real plugin's storage, secrets and Feishu app are never touched. Every network
// call and `orca` CLI call is answered with made-up demo data; nothing leaves the machine, and the
// QR code is a non-scannable placeholder.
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
  if (url.includes('/open-apis/im/v1/chats')) {
    return json({
      code: 0,
      data: {
        has_more: false,
        items: [
          { chat_id: 'oc_demo_ci', name: 'CI' },
          { chat_id: 'oc_demo_ops', name: 'Ops' }
        ]
      }
    })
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

/** A non-scannable stand-in for the QR code, so no real code ever appears in docs images. */
function placeholderQr(): string {
  const cells: string[] = []
  for (let y = 0; y < 21; y++) {
    for (let x = 0; x < 21; x++) {
      const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13)
      if (!finder && (x * 7 + y * 3) % 5 === 0) cells.push(`<rect x="${x + 4}" y="${y + 4}" width="1" height="1" fill="#cbd5e1"/>`)
    }
  }
  const finder = (x: number, y: number) =>
    `<rect x="${x}" y="${y}" width="7" height="7" fill="#94a3b8"/><rect x="${x + 1}" y="${y + 1}" width="5" height="5" fill="#fff"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" fill="#94a3b8"/>`
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges">` +
    `<rect width="29" height="29" fill="#fff"/>${cells.join('')}${finder(4, 4)}${finder(18, 4)}${finder(4, 18)}` +
    `<rect x="8" y="12.5" width="13" height="4" rx="1" fill="#475569"/>` +
    `<text x="14.5" y="15.4" font-size="2.6" font-family="sans-serif" fill="#fff" text-anchor="middle">DEMO</text></svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}

setWorkerTestOverrides({
  disableTimers: true,
  renderQr: placeholderQr,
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
    rejected: 'Rejected: outbox "Research" is not allowed to send to route "ops".',
    fallback: 'group unavailable (bot removed).',
    partial: 'Card sent, but urgent_app failed (code 230001).',
    failed: 'Delivery failed: network timeout.',
    downgradedTitle: 'CI deploy succeeded',
    sharedTitle: 'Legacy script notice',
    testTitle: 'Feishu Notify — Normal Card Test',
    oldTitle: 'Legacy alert before sender tracking',
    a1: 'Ship on Friday',
    a2: 'Use the staging database first',
    a3: 'Approve rollback',
    aFail: 'Write-back failed: Orca timed out.'
  },
  zh: {
    item: '[Assistant · 待你处理] #12 选定发布日期',
    disk: '构建服务器磁盘使用率超过 90%',
    backup: '夜间备份已完成',
    deduped: '已跳过：24 小时内 dedupeKey 重复。',
    down: '支付服务不可用',
    rejected: '已拒绝：发件箱「Research」不允许发往路由「ops」。',
    fallback: '群不可用（机器人不在群）。',
    partial: '卡片已发送，但应用内加急失败（code 230001）。',
    failed: '发送失败：网络超时。',
    downgradedTitle: 'CI 部署已完成',
    sharedTitle: '共享目录脚本提醒',
    testTitle: 'Feishu Notify — 普通卡片测试',
    oldTitle: '旧版本提醒（无来源字段）',
    a1: '周五发布',
    a2: '先用预发环境的数据库',
    a3: '同意回滚',
    aFail: '写回失败：Orca 未及时响应。'
  }
}

/** Example Records, routes and outboxes so screenshots cover multi-bot, folding and issue dots. */
async function seedDemoHistory(orca: OrcaWorkerApi, lang: 'en' | 'zh', withIssues = false): Promise<void> {
  const d = DEMO_TEXT[lang]
  const now = Date.now()
  const min = 60_000
  await orca.storage.set('feishu.history', [
    { id: 'd1', timestamp: now - 2 * min, level: 'urgent', title: d.down, source: 'outbox', outboxId: 'ops', outboxLabel: 'Ops', status: 'failed', error: d.failed },
    { id: 'd2', timestamp: now - 6 * min, level: 'normal', title: d.disk, source: 'outbox', outboxId: 'research', outboxLabel: 'Research', route: 'ops', status: 'rejected', error: d.rejected },
    { id: 'd3', timestamp: now - 11 * min, level: 'normal', title: d.backup, source: 'outbox', outboxId: 'assistant', outboxLabel: 'Assistant', route: 'ci', status: 'sent', fallback: d.fallback },
    { id: 'd4', timestamp: now - 16 * min, level: 'urgent', title: d.disk, source: 'outbox', outboxId: 'ops', outboxLabel: 'Ops', status: 'partial', error: d.partial },
    { id: 'd5', timestamp: now - 24 * min, level: 'normal', title: d.item, source: 'needs-you', botName: 'Assistant', status: 'sent' },
    { id: 'd6', timestamp: now - 38 * min, level: 'normal', downgradedFrom: 'urgent', title: d.downgradedTitle, source: 'outbox', outboxId: 'research', outboxLabel: 'Research', route: 'ci', chatName: 'CI', status: 'sent' },
    { id: 'd7', timestamp: now - 52 * min, level: 'normal', title: d.sharedTitle, source: 'outbox', legacyOutbox: true, status: 'sent' },
    { id: 'd8', timestamp: now - 70 * min, level: 'normal', title: d.testTitle, source: 'panel', status: 'sent' },
    { id: 'd9', timestamp: now - 90 * min, level: 'normal', title: d.backup, source: 'outbox', outboxId: 'ops', outboxLabel: 'Ops', status: 'deduped', error: d.deduped },
    { id: 'd10', timestamp: now - 150 * min, level: 'normal', title: d.oldTitle, source: 'outbox', status: 'sent' }
  ])
  await orca.storage.set('feishu.replyHistory', [
    { id: 'r1', timestamp: now - 4 * min, itemNumber: 15, botName: 'Assistant', answer: d.a3, source: 'button', status: 'failed', error: d.aFail },
    { id: 'r2', timestamp: now - 12 * min, itemNumber: 12, botName: 'Assistant', answer: d.a1, source: 'button', status: 'replied' },
    { id: 'r3', timestamp: now - 50 * min, itemNumber: 9, botName: 'Research', answer: d.a2, source: 'quote', status: 'replied' },
    { id: 'r4', timestamp: now - 180 * min, itemNumber: 7, answer: d.a1, source: 'button', status: 'replied' }
  ])
  await orca.storage.set('feishu.routes', [
    { name: 'ci', chatId: 'oc_demo_ci', chatName: 'CI' },
    { name: 'ops', chatId: 'oc_demo_ops', chatName: 'Ops' },
    ...(withIssues ? [{ name: 'legacy-chat', chatId: 'oc_demo_gone', chatName: lang === 'zh' ? '旧通知群' : 'Old Alerts' }] : [])
  ])
  await orca.storage.set('feishu.outboxes', [
    {
      id: 'assistant',
      label: 'Assistant',
      dir: '~/.feishu-notify/outboxes/assistant',
      enabled: true,
      dmMode: 'all',
      dmCategories: ['fault'],
      allowedRoutes: ['ci'],
      maxLevel: 'phone'
    },
    {
      id: 'research',
      label: 'Research',
      dir: '~/.feishu-notify/outboxes/research',
      enabled: true,
      dmMode: 'categories',
      dmCategories: ['fault', 'notice'],
      allowedRoutes: withIssues ? ['ci', 'removed-route'] : ['ci', 'ops'],
      maxLevel: 'urgent'
    },
    {
      id: 'helper',
      label: 'Helper',
      dir: '~/.feishu-notify/outboxes/helper',
      enabled: false,
      dmMode: 'categories',
      dmCategories: ['fault'],
      allowedRoutes: [],
      maxLevel: 'normal'
    }
  ])
  await orca.storage.set('feishu.legacyOutboxDisabled', true)
}

export default function activate(orca: OrcaWorkerApi): void {
  activateReal(orca)
  // Demo only: replace Records/routes/outboxes content with example entries.
  orca.panels.handle('demo.seed', async (input) => {
    const req = (input as { lang?: string; issues?: boolean } | undefined) ?? {}
    const lang = req.lang === 'zh' ? 'zh' : 'en'
    await seedDemoHistory(orca, lang, Boolean(req.issues))
    return { ok: true }
  })
  // Demo only: forward UI commands (tab switch, click, theme override) to the temp panel copy.
  orca.panels.handle('demo.ui', async (input) => {
    ;(orca.panels.post as unknown as (event: string, payload: unknown) => void)('demo.ui', input ?? {})
    return { ok: true }
  })
}

export async function deactivate(): Promise<void> {
  await deactivateReal()
}
