// Orca HTML sidebar panel for Feishu Notify v0.2 (100% TypeScript; transpiled by Orca).
// Two top-level tabs:
//   1. Records (default when configured): compact status line + Recent Replies (last 10) + Recent Deliveries (last 20)
//   2. Settings (auto-opened when unconfigured): Connection details, Reply Self-Check, App Setup, Test Reminders
/// <reference types="orca/frame" />
import type {
  DeliveryRecord,
  FeishuDomain,
  PluginStateSnapshot,
  QrSessionState,
  ReminderLevel,
  ReplyRecord,
  WsStatusSnapshot
} from './protocol'
import { buildManualConfigInput, buildTestRequestInput } from './panel-requests'
import {
  OUTBOX_FIELDS,
  RETENTION_DAYS_RANGE,
  SCAN_INTERVAL_RANGE,
  checkOutboxDir,
  checkRetentionDays,
  checkScanInterval,
  emptyOutboxDraft,
  syncOutboxDraft,
  type OutboxField,
  type SettingCheck
} from './settings-input'
import {
  LANGUAGE_SETTINGS,
  resolveLang,
  translator,
  type LanguageSetting,
  type MessageKey,
  type MessageParams,
  type Translate
} from './i18n'

const TAB_STORAGE_KEY = 'feishu-notify:main-tab'

const STYLES = `
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--orca-background, #111318);
    color: var(--orca-foreground, #e5e7eb);
    font-family: var(--orca-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 13px;
    line-height: 1.45;
  }
  .container {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    max-width: 640px;
  }
  .main-tabs {
    display: flex;
    gap: 6px;
    border-bottom: 1px solid var(--orca-border, #2a2f3a);
    padding-bottom: 8px;
  }
  .main-tab {
    flex: 1;
    text-align: center;
    padding: 6px 10px;
    font-size: 12.5px;
    font-weight: 600;
    background: transparent;
    border: 1px solid transparent;
    color: var(--orca-muted-foreground, #9ca3af);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    cursor: pointer;
  }
  .main-tab.active {
    background: var(--orca-accent, #262c38);
    color: var(--orca-accent-foreground, var(--orca-foreground, #ffffff));
    border-color: var(--orca-border, #2a2f3a);
  }
  .status-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 10px;
    background: var(--orca-card, #181b22);
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: var(--orca-radius, 8px);
  }
  .card {
    background: var(--orca-card, #181b22);
    color: var(--orca-card-foreground, inherit);
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: var(--orca-radius, 8px);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .card-title {
    font-size: 13px;
    font-weight: 600;
    margin: 0;
  }
  .muted {
    color: var(--orca-muted-foreground, #9ca3af);
    font-size: 12px;
  }
  .mono {
    font-family: var(--orca-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 11.5px;
    word-break: break-all;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .badge-success { background: rgba(34, 197, 94, 0.16); color: #4ade80; border-color: rgba(34, 197, 94, 0.35); }
  .badge-warning { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border-color: rgba(245, 158, 11, 0.35); }
  .badge-danger  { background: rgba(239, 68, 68, 0.16); color: #f87171; border-color: rgba(239, 68, 68, 0.35); }
  .badge-neutral { background: var(--orca-muted, rgba(148, 163, 184, 0.14)); color: var(--orca-muted-foreground, #9ca3af); }
  .badge-accent  { background: rgba(59, 130, 246, 0.16); color: #60a5fa; border-color: rgba(59, 130, 246, 0.35); }

  .kv-grid {
    display: grid;
    grid-template-columns: 92px 1fr;
    gap: 6px 10px;
    align-items: baseline;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .row-between {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  button {
    cursor: pointer;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 6px 10px;
    font-size: 12px;
    font-weight: 500;
    border: 1px solid var(--orca-border, #2a2f3a);
    background: var(--orca-secondary, #232834);
    color: var(--orca-secondary-foreground, var(--orca-foreground, #e5e7eb));
    transition: opacity 0.12s ease;
  }
  button:hover:not(:disabled) { opacity: 0.9; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button.primary {
    background: var(--orca-primary, #3b82f6);
    color: var(--orca-primary-foreground, #ffffff);
    border-color: transparent;
  }
  button.warning {
    background: rgba(245, 158, 11, 0.2);
    color: #fbbf24;
    border-color: rgba(245, 158, 11, 0.45);
  }
  button.danger {
    background: var(--orca-destructive, #dc2626);
    color: var(--orca-destructive-foreground, #ffffff);
    border-color: transparent;
  }
  button.link-btn {
    background: transparent;
    border: none;
    padding: 0;
    color: #60a5fa;
    text-decoration: underline;
    font-size: 12px;
  }
  .tabs {
    display: flex;
    gap: 4px;
    border-bottom: 1px solid var(--orca-border, #2a2f3a);
    padding-bottom: 8px;
  }
  .tab {
    background: transparent;
    border-color: transparent;
    color: var(--orca-muted-foreground, #9ca3af);
    padding: 4px 10px;
  }
  .tab.active {
    background: var(--orca-accent, #262c38);
    color: var(--orca-accent-foreground, var(--orca-foreground, #ffffff));
    border-color: var(--orca-border, #2a2f3a);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field label {
    font-size: 12px;
    font-weight: 500;
  }
  .field-error {
    font-size: 11.5px;
    color: #f87171;
  }
  input.invalid {
    border-color: rgba(239, 68, 68, 0.7);
  }
  .num-input {
    max-width: 120px;
  }
  input, select {
    width: 100%;
    padding: 6px 8px;
    font-size: 12.5px;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    border: 1px solid var(--orca-input, var(--orca-border, #333946));
    background: var(--orca-background, #111318);
    color: var(--orca-foreground, #e5e7eb);
    font-family: inherit;
  }
  input:focus, select:focus {
    outline: 2px solid var(--orca-ring, #3b82f6);
    outline-offset: 1px;
  }
  .qr-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 12px;
    border-radius: var(--orca-radius, 8px);
    background: var(--orca-muted, rgba(148, 163, 184, 0.08));
  }
  .qr-img-wrap {
    background: #ffffff;
    padding: 10px;
    border-radius: 8px;
    display: inline-flex;
  }
  .qr-img {
    width: 210px;
    height: 210px;
    display: block;
    image-rendering: pixelated;
  }
  .banner {
    padding: 8px 10px;
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    font-size: 12px;
    border: 1px solid var(--orca-border, #2a2f3a);
    background: var(--orca-muted, rgba(148, 163, 184, 0.08));
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .banner.error {
    border-color: rgba(239, 68, 68, 0.45);
    background: rgba(239, 68, 68, 0.12);
    color: #fca5a5;
  }
  .banner.warning {
    border-color: rgba(245, 158, 11, 0.45);
    background: rgba(245, 158, 11, 0.12);
    color: #fcd34d;
  }
  .banner.success {
    border-color: rgba(34, 197, 94, 0.45);
    background: rgba(34, 197, 94, 0.12);
    color: #86efac;
  }
  .confirm-box {
    border: 1px solid rgba(239, 68, 68, 0.5);
    background: rgba(239, 68, 68, 0.1);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .history-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .history-item {
    border: 1px solid var(--orca-border, #2a2f3a);
    border-radius: calc(var(--orca-radius, 8px) - 2px);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .switch-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    font-size: 12px;
  }
  .switch-label input { width: auto; }
`

type MainTab = 'records' | 'settings'

let state: PluginStateSnapshot | null = null
let mainTab: MainTab = 'records'
let tabInitialized = false
let setupTab: 'qr' | 'manual' = 'qr'
let selectedQrDomain: FeishuDomain = 'feishu'
let phoneConfirmOpen = false
let busyAction = false
let feedback: { tone: 'success' | 'warning' | 'error'; text: string } | null = null
let countdownTimer: ReturnType<typeof setInterval> | null = null
// Sidebar copy of the outbox settings; fields being edited survive state broadcasts.
let outboxDraft = emptyOutboxDraft()
let outboxFeedback: { tone: 'success' | 'warning' | 'error'; text: string } | null = null

function orcaLocale(): string {
  try {
    return orca.locale ?? ''
  } catch {
    return ''
  }
}

// Until the worker's snapshot arrives, follow Orca's UI language (then the browser's).
let ui: Translate = translator(resolveLang('auto', orcaLocale(), navigator.language))

function tx(key: MessageKey, params?: MessageParams): string {
  return ui(key, params)
}

function setState(next: PluginStateSnapshot): void {
  state = next
  outboxDraft = syncOutboxDraft(outboxDraft, next)
  ui = translator(next.lang === 'zh' ? 'zh' : 'en')
}

const manualDraft = {
  appId: '',
  appSecret: '',
  recipientOpenId: '',
  domain: 'feishu' as FeishuDomain,
  initializedFromState: false
}

function loadSavedTab(): MainTab | null {
  try {
    const v = localStorage.getItem(TAB_STORAGE_KEY)
    return v === 'records' || v === 'settings' ? v : null
  } catch {
    return null
  }
}

function saveTab(tab: MainTab): void {
  try {
    localStorage.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // Ignore storage errors in restricted frames
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v
      else node.setAttribute(k, v)
    }
  }
  for (const child of children) {
    if (child == null) continue
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
  } catch {
    return new Date(ts).toISOString()
  }
}

function formatRemaining(expiresAt?: number): string {
  if (!expiresAt) return ''
  const secs = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function syncCountdownTimer(): void {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
  const qr = state?.qr
  if (qr && (qr.phase === 'ready' || qr.phase === 'domain_switched') && qr.expiresAt) {
    countdownTimer = setInterval(() => {
      const node = document.getElementById('qr-countdown')
      if (!node || !state?.qr.expiresAt) return
      node.textContent = tx('qr.expiresIn', { time: formatRemaining(state.qr.expiresAt) })
    }, 1000)
  }
}

function wsBadge(ws: WsStatusSnapshot): HTMLElement {
  const map: Record<WsStatusSnapshot['phase'], { cls: string; label: string }> = {
    connected: { cls: 'badge badge-success', label: tx('ws.connected') },
    connecting: { cls: 'badge badge-accent', label: tx('ws.connecting') },
    reconnecting: { cls: 'badge badge-warning', label: tx('ws.reconnecting', { n: ws.reconnectAttempt }) },
    disabled: { cls: 'badge badge-neutral', label: tx('ws.disabled') },
    disconnected: { cls: 'badge badge-neutral', label: tx('ws.disconnected') },
    error: { cls: 'badge badge-danger', label: tx('ws.error') }
  }
  const info = map[ws.phase] ?? map.disconnected
  return el('span', { class: info.cls }, info.label)
}

function levelBadge(level: ReminderLevel): HTMLElement {
  const cls =
    level === 'phone' ? 'badge badge-danger' : level === 'urgent' ? 'badge badge-warning' : 'badge badge-accent'
  return el('span', { class: cls }, tx(`level.${level}`))
}

function statusBadge(status: DeliveryRecord['status']): HTMLElement {
  const cls =
    status === 'sent'
      ? 'badge badge-success'
      : status === 'partial'
        ? 'badge badge-warning'
        : status === 'deduped'
          ? 'badge badge-neutral'
          : 'badge badge-danger'
  return el('span', { class: cls }, tx(`delivery.${status}`))
}

function replyStatusBadge(status: ReplyRecord['status']): HTMLElement {
  const cls =
    status === 'replied'
      ? 'badge badge-success'
      : status === 'duplicate'
        ? 'badge badge-neutral'
        : status === 'rejected'
          ? 'badge badge-warning'
          : 'badge badge-danger'
  return el('span', { class: cls }, tx(`reply.status.${status}`))
}

function openExternalUrl(url: string): void {
  if (orca.shell?.openExternal) {
    void orca.shell.openExternal(url)
  } else {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

function renderMainTabs(): HTMLElement {
  const recordsBtn = el(
    'button',
    { class: mainTab === 'records' ? 'main-tab active' : 'main-tab' },
    tx('tab.records')
  )
  recordsBtn.addEventListener('click', () => {
    mainTab = 'records'
    saveTab('records')
    render()
  })

  const settingsBtn = el(
    'button',
    { class: mainTab === 'settings' ? 'main-tab active' : 'main-tab' },
    tx('tab.settings')
  )
  settingsBtn.addEventListener('click', () => {
    mainTab = 'settings'
    saveTab('settings')
    render()
  })

  return el('nav', { class: 'main-tabs', 'aria-label': tx('tab.aria') }, recordsBtn, settingsBtn)
}

function renderCompactStatusStrip(s: PluginStateSnapshot): HTMLElement {
  const connBadge = s.configured
    ? el('span', { class: 'badge badge-success' }, tx('status.connected'))
    : el('span', { class: 'badge badge-warning' }, tx('status.notConnected'))

  return el(
    'div',
    { class: 'status-strip' },
    el('div', { class: 'row' }, connBadge, wsBadge(s.ws)),
    el('span', { class: 'muted' }, s.domain === 'lark' ? tx('domain.lark') : tx('domain.feishu'))
  )
}

function renderReplyHistoryCard(s: PluginStateSnapshot): HTMLElement {
  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('replies.title')),
    el('span', { class: 'muted' }, `${s.replyHistory.length} / 10`)
  )

  if (s.replyHistory.length === 0) {
    return el(
      'section',
      { class: 'card' },
      header,
      el('div', { class: 'muted' }, tx('replies.empty'))
    )
  }

  const list = el('div', { class: 'history-list' })
  for (const item of s.replyHistory) {
    const topRow = el(
      'div',
      { class: 'row-between' },
      el(
        'div',
        { class: 'row' },
        el('span', { class: 'badge badge-accent' }, `#${item.itemNumber}`),
        replyStatusBadge(item.status),
        el('span', { class: 'muted' }, tx(`reply.source.${item.source}`))
      ),
      el('span', { class: 'muted' }, formatTime(item.timestamp))
    )
    const row = el('div', { class: 'history-item' }, topRow, el('div', {}, item.answer))
    if (item.error) {
      row.append(el('div', { class: 'muted' }, item.error))
    }
    list.append(row)
  }

  return el('section', { class: 'card' }, header, list)
}

function renderHistoryCard(s: PluginStateSnapshot): HTMLElement {
  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('history.title')),
    el('span', { class: 'muted' }, `${s.history.length} / 20`)
  )

  if (s.history.length === 0) {
    return el(
      'section',
      { class: 'card' },
      header,
      el('div', { class: 'muted' }, tx('history.empty'))
    )
  }

  const list = el('div', { class: 'history-list' })
  for (const item of s.history) {
    const topRow = el(
      'div',
      { class: 'row-between' },
      el('div', { class: 'row' }, levelBadge(item.level), statusBadge(item.status)),
      el('span', { class: 'muted' }, `${formatTime(item.timestamp)} · ${tx(`source.${item.source}`)}`)
    )
    const row = el('div', { class: 'history-item' }, topRow, el('div', {}, item.title))
    if (item.error) {
      row.append(el('div', { class: 'muted' }, item.error))
    }
    list.append(row)
  }

  return el('section', { class: 'card' }, header, list)
}

function renderConnectionDetailsCard(s: PluginStateSnapshot): HTMLElement {
  const connBadge = s.configured
    ? el('span', { class: 'badge badge-success' }, tx('status.connected'))
    : el('span', { class: 'badge badge-warning' }, tx('status.notConnected'))

  const header = el('div', { class: 'card-header' }, el('h2', { class: 'card-title' }, tx('conn.title')), connBadge)

  const kv = el(
    'div',
    { class: 'kv-grid' },
    el('span', { class: 'muted' }, tx('conn.domain')),
    el('span', {}, s.domain === 'lark' ? tx('conn.domainLark') : tx('conn.domainFeishu')),
    el('span', { class: 'muted' }, tx('conn.appId')),
    el('span', { class: 'mono' }, s.appIdMasked || '—'),
    el('span', { class: 'muted' }, tx('conn.appSecret')),
    el('span', { class: 'muted' }, s.hasAppSecret ? tx('conn.secretStored') : tx('conn.notSet')),
    el('span', { class: 'muted' }, tx('conn.recipient')),
    el('span', { class: 'mono' }, s.recipientOpenId || '—'),
    el('span', { class: 'muted' }, tx('conn.outbox')),
    el('span', { class: 'mono' }, s.outboxDir)
  )

  const languageSelect = el('select', { 'aria-label': tx('conn.language') })
  for (const option of LANGUAGE_SETTINGS) {
    languageSelect.append(el('option', { value: option }, tx(`lang.${option}`)))
  }
  languageSelect.value = s.language
  languageSelect.disabled = busyAction
  languageSelect.addEventListener('change', () => {
    const language = languageSelect.value as LanguageSetting
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setLanguage', { language }))
    })
  })

  const needsYouCheckbox = el('input', { type: 'checkbox' })
  needsYouCheckbox.checked = s.needsYouEnabled
  needsYouCheckbox.disabled = busyAction
  needsYouCheckbox.addEventListener('change', () => {
    const enabled = needsYouCheckbox.checked
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setNeedsYou', { enabled }))
      feedback = { tone: 'success', text: enabled ? tx('conn.autoPushOn') : tx('conn.autoPushOff') }
    })
  })

  const replyCheckbox = el('input', { type: 'checkbox' })
  replyCheckbox.checked = s.replyEnabled
  replyCheckbox.disabled = busyAction
  replyCheckbox.addEventListener('change', () => {
    const enabled = replyCheckbox.checked
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setReplyEnabled', { enabled }))
      feedback = { tone: 'success', text: enabled ? tx('conn.replyOn') : tx('conn.replyOff') }
    })
  })

  // Multi-bot checkboxes (discovered via `orca bot list --json`, unioned with selectedBots)
  const botNames: string[] = []
  const seenBots = new Set<string>()
  for (const b of s.availableBots) {
    const key = b.name.toLowerCase()
    if (!seenBots.has(key)) {
      seenBots.add(key)
      botNames.push(b.name)
    }
  }
  for (const name of s.selectedBots) {
    const key = name.toLowerCase()
    if (!seenBots.has(key)) {
      seenBots.add(key)
      botNames.push(name)
    }
  }

  const refreshBotsBtn = el('button', {}, tx('conn.refreshBots'))
  refreshBotsBtn.disabled = busyAction
  refreshBotsBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('bots.refresh'))
    })
  })

  const botListEl = el('div', { class: 'row' })
  if (botNames.length === 0) {
    botListEl.append(el('span', { class: 'muted' }, tx('conn.noBots')))
  } else {
    for (const botName of botNames) {
      const checked = s.selectedBots.some((b) => b.toLowerCase() === botName.toLowerCase())
      const cb = el('input', { type: 'checkbox' })
      cb.checked = checked
      cb.disabled = busyAction
      cb.addEventListener('change', () => {
        const next = cb.checked
          ? [...s.selectedBots.filter((b) => b.toLowerCase() !== botName.toLowerCase()), botName]
          : s.selectedBots.filter((b) => b.toLowerCase() !== botName.toLowerCase())
        void runAction(async () => {
          setState(await orca.plugin.request('settings.setSelectedBots', { bots: next }))
        })
      })
      botListEl.append(el('label', { class: 'switch-label' }, cb, botName))
    }
  }

  const card = el(
    'section',
    { class: 'card' },
    header,
    kv,
    el('label', { class: 'switch-label' }, needsYouCheckbox, tx('conn.autoPush')),
    el('label', { class: 'switch-label' }, replyCheckbox, tx('conn.replyToggle')),
    el(
      'div',
      { class: 'field' },
      el('div', { class: 'row-between' }, el('label', {}, tx('conn.watchedBots')), refreshBotsBtn),
      botListEl
    ),
    el('div', { class: 'field' }, el('label', {}, tx('conn.language')), languageSelect)
  )

  if (s.needsYouLastError) {
    card.append(el('div', { class: 'banner warning' }, tx('conn.needsYouError', { error: s.needsYouLastError })))
  }
  return card
}

const OUTBOX_CHECKS: Record<OutboxField, (raw: unknown) => SettingCheck<string | number>> = {
  outboxDir: checkOutboxDir,
  scanIntervalSeconds: checkScanInterval,
  retentionDays: checkRetentionDays
}

function outboxFieldError(field: OutboxField): string | null {
  if (!outboxDraft[field].dirty) return null
  const res = OUTBOX_CHECKS[field](outboxDraft[field].text)
  return res.ok ? null : tx(res.key, res.params)
}

function renderOutboxSettingsCard(s: PluginStateSnapshot): HTMLElement {
  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('settings.outboxTitle'))
  )

  const fieldNodes: HTMLElement[] = []
  const inputs: Partial<Record<OutboxField, HTMLInputElement>> = {}
  const errorNodes: Partial<Record<OutboxField, HTMLElement>> = {}
  const saveBtn = el('button', { class: 'primary' }, tx('settings.save'))
  const resetBtn = el('button', {}, tx('settings.reset'))

  const refreshControls = (): void => {
    const anyDirty = OUTBOX_FIELDS.some((f) => outboxDraft[f].dirty)
    const anyError = OUTBOX_FIELDS.some((f) => outboxFieldError(f) !== null)
    saveBtn.disabled = busyAction || !anyDirty || anyError
    resetBtn.disabled = busyAction || !anyDirty
    for (const f of OUTBOX_FIELDS) {
      const err = outboxFieldError(f)
      inputs[f]?.classList.toggle('invalid', err !== null)
      const node = errorNodes[f]
      if (node) {
        node.textContent = err ?? ''
        node.hidden = err === null
      }
    }
  }

  const save = (): void => {
    if (OUTBOX_FIELDS.some((f) => outboxFieldError(f) !== null)) return
    const input: Record<string, string> = {}
    for (const f of OUTBOX_FIELDS) {
      if (outboxDraft[f].dirty) input[f] = outboxDraft[f].text.trim()
    }
    if (Object.keys(input).length === 0) {
      outboxFeedback = { tone: 'warning', text: tx('settings.unchanged') }
      render()
      return
    }
    void runAction(async () => {
      try {
        const res = await orca.plugin.request('settings.saveOutbox', input)
        for (const f of OUTBOX_FIELDS) outboxDraft[f] = { ...outboxDraft[f], dirty: false }
        setState(res.state)
        const parts = [
          res.changed.includes('outboxDir')
            ? tx('settings.savedDir', { dir: res.state.outboxDir })
            : tx('settings.saved')
        ]
        if (res.deleted > 0) parts.push(tx('settings.cleaned', { n: res.deleted }))
        outboxFeedback = { tone: res.changed.includes('outboxDir') ? 'warning' : 'success', text: parts.join(' ') }
      } catch (err) {
        outboxFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    })
  }

  const addField = (field: OutboxField, label: string, numeric: boolean, hint?: string): void => {
    const input = el('input', {
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      'data-draft': field,
      'aria-label': label,
      ...(numeric ? { inputmode: 'numeric', class: 'num-input mono' } : { class: 'mono' })
    })
    input.value = outboxDraft[field].text
    input.disabled = busyAction
    input.addEventListener('input', () => {
      const savedText = String(s[field])
      outboxDraft[field] = { text: input.value, dirty: input.value.trim() !== savedText }
      outboxFeedback = null
      refreshControls()
    })
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') save()
    })
    inputs[field] = input
    const error = el('div', { class: 'field-error', role: 'alert' })
    errorNodes[field] = error
    fieldNodes.push(
      el(
        'div',
        { class: 'field' },
        el('label', {}, label),
        input,
        error,
        hint ? el('div', { class: 'muted' }, hint) : null
      )
    )
  }

  addField('outboxDir', tx('settings.outboxDir'), false, tx('settings.outboxDirHint'))
  addField('scanIntervalSeconds', tx('settings.scanInterval', { ...SCAN_INTERVAL_RANGE }), true)
  addField('retentionDays', tx('settings.retentionDays', { ...RETENTION_DAYS_RANGE }), true)

  saveBtn.addEventListener('click', save)
  resetBtn.addEventListener('click', () => {
    outboxDraft = syncOutboxDraft(emptyOutboxDraft(), s)
    outboxFeedback = null
    render()
  })

  const scanBtn = el('button', {}, tx('conn.scanNow'))
  scanBtn.disabled = busyAction
  scanBtn.addEventListener('click', () => {
    void runAction(async () => {
      const res = await orca.plugin.request('outbox.scanNow')
      outboxFeedback = {
        tone: 'success',
        text: res.processed > 0 ? tx('conn.scanProcessed', { n: res.processed }) : tx('conn.scanEmpty')
      }
    })
  })

  const summary = el(
    'div',
    { class: 'muted' },
    tx('conn.outboxHint', {
      n: s.scanIntervalSeconds,
      days: s.retentionDays > 0 ? tx('conn.keepDays', { n: s.retentionDays }) : tx('conn.keepForever')
    })
  )

  const card = el(
    'section',
    { class: 'card' },
    header,
    ...fieldNodes,
    el('div', { class: 'row-between' }, el('div', { class: 'row' }, saveBtn, resetBtn), scanBtn),
    summary
  )
  if (outboxFeedback) {
    card.append(el('div', { class: `banner ${outboxFeedback.tone}` }, outboxFeedback.text))
  }
  refreshControls()
  return card
}

function renderReplySelfCheckCard(s: PluginStateSnapshot): HTMLElement {
  const consoleBase = s.domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'
  const eventUrl = s.appId ? `${consoleBase}/app/${encodeURIComponent(s.appId)}/event` : `${consoleBase}/app`
  const authUrl = s.appId ? `${consoleBase}/app/${encodeURIComponent(s.appId)}/auth` : `${consoleBase}/app`

  const reconnectBtn = el('button', {}, tx('check.reconnect'))
  reconnectBtn.disabled = busyAction || !s.configured || !s.replyEnabled
  reconnectBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('ws.reconnect'))
      feedback = { tone: 'success', text: tx('check.reconnected') }
    })
  })

  const openEventsBtn = el('button', { class: 'link-btn' }, tx('check.openEvents'))
  openEventsBtn.addEventListener('click', () => openExternalUrl(eventUrl))

  const openAuthBtn = el('button', { class: 'link-btn' }, tx('check.openAuth'))
  openAuthBtn.addEventListener('click', () => openExternalUrl(authUrl))

  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('check.title')),
    wsBadge(s.ws)
  )

  const kv = el(
    'div',
    { class: 'kv-grid' },
    el('span', { class: 'muted' }, tx('check.lastEvent')),
    el('span', {}, s.ws.lastEventAt ? formatTime(s.ws.lastEventAt) : tx('check.never')),
    el('span', { class: 'muted' }, tx('check.connectedAt')),
    el('span', {}, s.ws.lastConnectedAt ? formatTime(s.ws.lastConnectedAt) : '—')
  )

  const checklist = el(
    'div',
    { class: 'banner' },
    el('div', { style: 'font-weight: 600;' }, tx('check.listTitle')),
    el('div', { class: 'muted' }, tx('check.step1')),
    el('div', { class: 'muted' }, tx('check.step2')),
    el('div', { class: 'muted' }, tx('check.step3')),
    el('div', { class: 'muted' }, tx('check.step4')),
    el('div', { class: 'row' }, openAuthBtn, openEventsBtn)
  )

  const card = el('section', { class: 'card' }, header, kv, el('div', { class: 'row' }, reconnectBtn), checklist)
  if (s.ws.lastError) {
    card.append(el('div', { class: 'banner warning' }, tx('check.lastWsError', { error: s.ws.lastError })))
  }
  return card
}

function renderQrTab(qr: QrSessionState): HTMLElement {
  const wrap = el('div', { class: 'field' })

  const domainSelect = el('select', { 'aria-label': tx('qr.domainAria') })
  domainSelect.append(
    el('option', { value: 'feishu' }, tx('qr.optFeishu')),
    el('option', { value: 'lark' }, tx('qr.optLark'))
  )
  domainSelect.value = selectedQrDomain
  domainSelect.addEventListener('change', () => {
    selectedQrDomain = domainSelect.value === 'lark' ? 'lark' : 'feishu'
  })

  const isPolling = qr.phase === 'starting' || qr.phase === 'ready' || qr.phase === 'domain_switched'

  const startBtn = el('button', { class: 'primary' }, isPolling ? tx('qr.regenerate') : tx('qr.generate'))
  startBtn.disabled = busyAction
  startBtn.addEventListener('click', () => {
    void runAction(async () => {
      feedback = null
      const nextQr = await orca.plugin.request('qr.start', { domain: selectedQrDomain })
      if (state) state = { ...state, qr: nextQr }
    })
  })

  const cancelBtn = el('button', {}, tx('common.cancel'))
  cancelBtn.disabled = busyAction || !isPolling
  cancelBtn.addEventListener('click', () => {
    void runAction(async () => {
      const nextQr = await orca.plugin.request('qr.cancel')
      if (state) state = { ...state, qr: nextQr }
    })
  })

  wrap.append(
    el('div', { class: 'field' }, el('label', {}, tx('qr.region')), domainSelect),
    el('div', { class: 'row' }, startBtn, cancelBtn)
  )

  if (qr.qrSvgDataUri && (qr.phase === 'ready' || qr.phase === 'domain_switched')) {
    const img = el('img', {
      class: 'qr-img',
      src: qr.qrSvgDataUri,
      alt: tx('qr.imgAlt')
    })
    const countdown = el('div', { class: 'muted', id: 'qr-countdown' }, tx('qr.expiresIn', { time: formatRemaining(qr.expiresAt) }))
    const qrBox = el(
      'div',
      { class: 'qr-box' },
      el('div', { class: 'qr-img-wrap' }, img),
      countdown,
      qr.userCode ? el('div', { class: 'mono muted' }, tx('qr.code', { code: qr.userCode })) : null
    )
    wrap.append(qrBox)
  }

  if (qr.message) {
    const cls =
      qr.phase === 'succeeded'
        ? 'banner success'
        : qr.phase === 'error' || qr.phase === 'denied' || qr.phase === 'expired'
          ? 'banner error'
          : 'banner'
    wrap.append(el('div', { class: cls }, qr.message))
  }

  wrap.append(
    el(
      'div',
      { class: 'muted' },
      tx('qr.scopes', {
        list: 'im:message, im:message:send_as_bot, im:message.p2p_msg:readonly, im:message.urgent, im:message.urgent:sms, im:message.urgent:phone, im.message.receive_v1, card.action.trigger'
      })
    )
  )

  return wrap
}

function renderManualTab(s: PluginStateSnapshot): HTMLElement {
  if (!manualDraft.initializedFromState) {
    manualDraft.domain = s.domain
    manualDraft.recipientOpenId = s.recipientOpenId
    manualDraft.initializedFromState = true
  }

  const domainSelect = el('select', { 'aria-label': tx('manual.domain') })
  domainSelect.append(
    el('option', { value: 'feishu' }, tx('manual.optFeishu')),
    el('option', { value: 'lark' }, tx('manual.optLark'))
  )
  domainSelect.value = manualDraft.domain
  domainSelect.addEventListener('change', () => {
    manualDraft.domain = domainSelect.value === 'lark' ? 'lark' : 'feishu'
  })

  const appIdInput = el('input', {
    type: 'text',
    placeholder: s.appIdMasked ? tx('manual.currentAppId', { id: s.appIdMasked }) : 'cli_xxxxxxxxxxxxxxxx',
    autocomplete: 'off'
  })
  appIdInput.value = manualDraft.appId
  appIdInput.addEventListener('input', () => {
    manualDraft.appId = appIdInput.value
  })

  const appSecretInput = el('input', {
    type: 'password',
    placeholder: s.hasAppSecret ? tx('manual.secretSaved') : tx('manual.secretEnter'),
    autocomplete: 'new-password'
  })
  appSecretInput.value = manualDraft.appSecret
  appSecretInput.addEventListener('input', () => {
    manualDraft.appSecret = appSecretInput.value
  })

  const recipientInput = el('input', {
    type: 'text',
    placeholder: 'ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    autocomplete: 'off'
  })
  recipientInput.value = manualDraft.recipientOpenId
  recipientInput.addEventListener('input', () => {
    manualDraft.recipientOpenId = recipientInput.value
  })

  const saveBtn = el('button', { class: 'primary' }, tx('manual.save'))
  saveBtn.disabled = busyAction
  saveBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('config.saveManual', buildManualConfigInput(manualDraft)))
      manualDraft.appSecret = ''
      feedback = { tone: 'success', text: tx('manual.saved') }
    })
  })

  const clearBtn = el('button', { class: 'danger' }, tx('manual.disconnect'))
  clearBtn.disabled = busyAction || (!s.configured && !s.hasAppSecret)
  clearBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('config.clear'))
      manualDraft.appId = ''
      manualDraft.appSecret = ''
      manualDraft.recipientOpenId = ''
      feedback = { tone: 'warning', text: tx('manual.disconnected') }
    })
  })

  const openIdGuide = el(
    'div',
    { class: 'banner' },
    el('div', { style: 'font-weight: 600;' }, tx('manual.openIdTitle')),
    el('div', { class: 'muted' }, tx('manual.openId1')),
    el('div', { class: 'muted' }, tx('manual.openId2')),
    el('div', { class: 'muted' }, tx('manual.openId3'))
  )

  return el(
    'div',
    { class: 'field' },
    el('div', { class: 'field' }, el('label', {}, tx('manual.domain')), domainSelect),
    el('div', { class: 'field' }, el('label', {}, tx('manual.appId')), appIdInput),
    el('div', { class: 'field' }, el('label', {}, tx('manual.appSecret')), appSecretInput),
    el('div', { class: 'field' }, el('label', {}, tx('manual.recipient')), recipientInput),
    el('div', { class: 'row' }, saveBtn, clearBtn),
    openIdGuide
  )
}

function renderSetupCard(s: PluginStateSnapshot): HTMLElement {
  const qrTabBtn = el('button', { class: setupTab === 'qr' ? 'tab active' : 'tab' }, tx('setup.qrTab'))
  qrTabBtn.addEventListener('click', () => {
    setupTab = 'qr'
    render()
  })

  const manualTabBtn = el('button', { class: setupTab === 'manual' ? 'tab active' : 'tab' }, tx('setup.manualTab'))
  manualTabBtn.addEventListener('click', () => {
    setupTab = 'manual'
    render()
  })

  const tabs = el('div', { class: 'tabs' }, qrTabBtn, manualTabBtn)
  const body = setupTab === 'qr' ? renderQrTab(s.qr) : renderManualTab(s)

  return el('section', { class: 'card' }, el('h2', { class: 'card-title' }, tx('setup.title')), tabs, body)
}

function renderTestCard(s: PluginStateSnapshot): HTMLElement {
  const triggerTest = (level: ReminderLevel, confirmed?: boolean) => {
    void runAction(async () => {
      phoneConfirmOpen = false
      const { record } = await orca.plugin.request(
        'notify.test',
        buildTestRequestInput(level, confirmed)
      )
      const levelText = tx(`level.${level}`)
      if (record.status === 'sent') {
        feedback = { tone: 'success', text: tx('test.sent', { level: levelText }) }
      } else if (record.status === 'partial') {
        feedback = { tone: 'warning', text: record.error ?? tx('test.partial', { level: levelText }) }
      } else {
        feedback = { tone: 'error', text: record.error ?? tx('test.failed', { level: levelText }) }
      }
      setState(await orca.plugin.request('state.get'))
    })
  }

  const normalBtn = el('button', { class: 'primary' }, tx('test.normal'))
  normalBtn.disabled = busyAction || !s.configured
  normalBtn.addEventListener('click', () => triggerTest('normal'))

  const urgentBtn = el('button', { class: 'warning' }, tx('test.urgent'))
  urgentBtn.disabled = busyAction || !s.configured
  urgentBtn.addEventListener('click', () => triggerTest('urgent'))

  const phoneBtn = el('button', { class: 'danger' }, tx('test.phone'))
  phoneBtn.disabled = busyAction || !s.configured
  phoneBtn.addEventListener('click', () => {
    phoneConfirmOpen = true
    render()
  })

  const card = el(
    'section',
    { class: 'card' },
    el('h2', { class: 'card-title' }, tx('test.title')),
    el('div', { class: 'row' }, normalBtn, urgentBtn, phoneBtn)
  )

  if (phoneConfirmOpen) {
    const confirmBtn = el('button', { class: 'danger' }, tx('test.confirmPhone'))
    confirmBtn.disabled = busyAction
    confirmBtn.addEventListener('click', () => triggerTest('phone', true))

    const cancelConfirmBtn = el('button', {}, tx('common.cancel'))
    cancelConfirmBtn.addEventListener('click', () => {
      phoneConfirmOpen = false
      render()
    })

    card.append(
      el(
        'div',
        { class: 'confirm-box' },
        el(
          'div',
          {},
          tx('test.phoneWarning')
        ),
        el('div', { class: 'row' }, confirmBtn, cancelConfirmBtn)
      )
    )
  }

  if (feedback) {
    card.append(el('div', { class: `banner ${feedback.tone}` }, feedback.text))
  }

  return card
}

/** Re-rendering replaces the DOM; keep the caret in a draft field the person is typing in. */
function captureDraftFocus(): (() => void) | null {
  const active = document.activeElement
  if (!(active instanceof HTMLInputElement)) return null
  const key = active.getAttribute('data-draft')
  if (!key) return null
  const { selectionStart, selectionEnd } = active
  return () => {
    const next = document.querySelector<HTMLInputElement>(`input[data-draft="${key}"]`)
    if (!next || next.disabled) return
    next.focus()
    try {
      next.setSelectionRange(selectionStart, selectionEnd)
    } catch {
      // Some input types do not support selection ranges.
    }
  }
}

function render(): void {
  const root = document.getElementById('app')
  if (!root) return
  const restoreFocus = captureDraftFocus()
  root.replaceChildren()

  if (!state) {
    root.append(el('div', { class: 'container' }, el('div', { class: 'card' }, tx('panel.loading'))))
    return
  }

  const container = el('div', { class: 'container' }, renderMainTabs())
  if (mainTab === 'records') {
    container.append(
      renderCompactStatusStrip(state),
      renderReplyHistoryCard(state),
      renderHistoryCard(state)
    )
  } else {
    container.append(
      renderConnectionDetailsCard(state),
      renderOutboxSettingsCard(state),
      renderReplySelfCheckCard(state),
      renderSetupCard(state),
      renderTestCard(state)
    )
  }

  root.append(container)
  restoreFocus?.()
  syncCountdownTimer()
}

async function runAction(fn: () => Promise<void>): Promise<void> {
  busyAction = true
  render()
  try {
    await fn()
  } catch (err) {
    feedback = {
      tone: 'error',
      text: err instanceof Error ? err.message : String(err)
    }
  } finally {
    busyAction = false
    render()
  }
}

function init(): void {
  const style = document.createElement('style')
  style.textContent = STYLES
  document.head.append(style)

  const app = document.createElement('div')
  app.id = 'app'
  document.body.append(app)
  render()

  orca.plugin.on('state.changed', (next: PluginStateSnapshot) => {
    setState(next)
    render()
  })

  orca.plugin.on('qr.changed', (qr: QrSessionState) => {
    if (state) {
      state = { ...state, qr }
      render()
    }
  })

  orca.plugin.on('panel.tab', (payload: { tab: MainTab }) => {
    if (payload?.tab === 'records' || payload?.tab === 'settings') {
      mainTab = payload.tab
      saveTab(mainTab)
      render()
    }
  })

  // Let the worker follow Orca's UI language when the language setting is `auto`.
  const locale = orcaLocale()
  const ready = locale
    ? orca.plugin.request('ui.reportLocale', { locale }).catch(() => undefined)
    : Promise.resolve(undefined)

  void ready
    .then(() => orca.plugin.request('state.get'))
    .then((initial: PluginStateSnapshot) => {
      setState(initial)
      selectedQrDomain = initial.domain
      if (!tabInitialized) {
        tabInitialized = true
        mainTab = initial.configured ? (loadSavedTab() ?? 'records') : 'settings'
      }
      render()
    })
    .catch((err: unknown) => {
      feedback = {
        tone: 'error',
        text: tx('panel.workerError', { error: err instanceof Error ? err.message : String(err) })
      }
      render()
    })
}

init()
