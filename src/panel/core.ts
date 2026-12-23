// Shared panel state and helpers: translation, DOM builder, badges, formatting, and the
// busy/feedback wrapper used by every action button.
import type { DeliveryRecord, PluginStateSnapshot, ReminderLevel, ReplyRecord, WsStatusSnapshot } from '../shared/protocol'
import { emptyOutboxDraft, syncOutboxDraft, type OutboxDraft } from '../outbox/settings-input'
import { resolveLang, translator, type MessageKey, type MessageParams, type Translate } from '../i18n'
import { isSettingsTab, type SettingsTab } from './view-state'

export type MainTab = 'records' | 'settings'
export type Feedback = { tone: 'success' | 'warning' | 'error'; text: string }

const TAB_STORAGE_KEY = 'feishu-notify:main-tab'
const SETTINGS_TAB_STORAGE_KEY = 'feishu-notify:settings-tab'

/** Mutable panel state shared by the view modules. */
export const P: {
  state: PluginStateSnapshot | null
  mainTab: MainTab
  settingsTab: SettingsTab
  busy: boolean
  /** Shared feedback used by the setup guide and top-level load errors. */
  feedback: Feedback | null
  /** Per-tab feedback so an action's result stays on the Settings tab where it ran. */
  tabFeedback: Partial<Record<SettingsTab, Feedback | null>>
  /** Sidebar copy of the outbox settings; fields being edited survive state broadcasts. */
  outboxDraft: OutboxDraft
} = {
  state: null,
  mainTab: 'records',
  settingsTab: 'general',
  busy: false,
  feedback: null,
  tabFeedback: {},
  outboxDraft: emptyOutboxDraft()
}

let renderFn: () => void = () => {}

/** index.ts registers the top-level render; views call requestRender() after changing state. */
export function setRenderer(fn: () => void): void {
  renderFn = fn
}

export function requestRender(): void {
  renderFn()
}

export function orcaLocale(): string {
  try {
    return orca.locale ?? ''
  } catch {
    return ''
  }
}

// Until the worker's snapshot arrives, follow Orca's UI language (then the browser's).
let ui: Translate = translator(resolveLang('auto', orcaLocale(), navigator.language))

export function tx(key: MessageKey, params?: MessageParams): string {
  return ui(key, params)
}

export function setState(next: PluginStateSnapshot): void {
  P.state = next
  P.outboxDraft = syncOutboxDraft(P.outboxDraft, next)
  ui = translator(next.lang === 'zh' ? 'zh' : 'en')
}

export function el<K extends keyof HTMLElementTagNameMap>(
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

export function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(P.state?.lang === 'zh' ? 'zh-CN' : undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: P.state?.lang === 'zh' ? false : undefined
    })
  } catch {
    return new Date(ts).toISOString()
  }
}

/** Shortens an open_id for display (it identifies you to this app; no need to show all of it). */
export function maskOpenId(openId: string): string {
  const v = openId.trim()
  return v.length > 14 ? `${v.slice(0, 7)}…${v.slice(-4)}` : v
}

export function formatRemaining(expiresAt?: number): string {
  if (!expiresAt) return ''
  const secs = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function wsBadge(ws: WsStatusSnapshot): HTMLElement {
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

export function levelBadge(level: ReminderLevel): HTMLElement {
  const cls =
    level === 'phone' ? 'badge badge-danger' : level === 'urgent' ? 'badge badge-warning' : 'badge badge-accent'
  return el('span', { class: cls }, tx(`level.${level}`))
}

export function statusBadge(status: DeliveryRecord['status']): HTMLElement {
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

export function replyStatusBadge(status: ReplyRecord['status']): HTMLElement {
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

export function openExternalUrl(url: string): void {
  if (orca.shell?.openExternal) {
    void orca.shell.openExternal(url)
  } else {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

export function loadSavedTab(): MainTab | null {
  try {
    const v = localStorage.getItem(TAB_STORAGE_KEY)
    return v === 'records' || v === 'settings' ? v : null
  } catch {
    return null
  }
}

export function saveTab(tab: MainTab): void {
  try {
    localStorage.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // Ignore storage errors in restricted frames
  }
}

export function loadSavedSettingsTab(): SettingsTab | null {
  try {
    const v = localStorage.getItem(SETTINGS_TAB_STORAGE_KEY)
    return isSettingsTab(v) ? v : null
  } catch {
    return null
  }
}

export function saveSettingsTab(tab: SettingsTab): void {
  try {
    localStorage.setItem(SETTINGS_TAB_STORAGE_KEY, tab)
  } catch {
    // Ignore storage errors in restricted frames
  }
}

export function setTabFeedback(tab: SettingsTab, feedback: Feedback | null): void {
  P.tabFeedback[tab] = feedback
}

export function renderFeedbackBanner(feedback: Feedback | null | undefined): HTMLElement | null {
  if (!feedback) return null
  return el('div', { class: `banner panel-feedback ${feedback.tone}`, role: 'status' }, feedback.text)
}

export function syncSettingsTabDot(tab: SettingsTab, hasIssue: boolean): void {
  const tabBtn = document.getElementById(`settings-tab-${tab}`)
  if (!tabBtn) return
  const dot = tabBtn.querySelector('.tab-dot')
  const sr = tabBtn.querySelector('.sr-only')
  if (hasIssue && !dot) {
    tabBtn.append(
      el('span', { class: 'tab-dot', 'aria-hidden': 'true' }),
      el('span', { class: 'sr-only' }, tx('settingsTab.issueAria'))
    )
  } else if (!hasIssue && dot) {
    dot.remove()
    sr?.remove()
  }
}

export async function runAction(fn: () => Promise<void>): Promise<void> {
  const originInGuide = P.state?.onboarding.record.status === 'active'
  const originMainTab = P.mainTab
  const originSettingsTab = P.settingsTab
  P.busy = true
  requestRender()
  try {
    await fn()
  } catch (err) {
    const fb: Feedback = {
      tone: 'error',
      text: err instanceof Error ? err.message : String(err)
    }
    if (originInGuide || originMainTab !== 'settings') {
      P.feedback = fb
    } else {
      P.tabFeedback[originSettingsTab] = fb
    }
  } finally {
    P.busy = false
    requestRender()
  }
}
