// Feishu Notify sidebar panel (html). Shows the setup guide while it is active, otherwise two
// top-level tabs: Records (default once configured) and Settings (four sub-tabs).
// View modules render cards and sections; this file owns the top-level layout and worker wiring.
import type { PluginStateSnapshot, QrSessionState } from '../shared/protocol'
import { STYLES } from './styles'
import {
  P,
  el,
  loadSavedSettingsTab,
  loadSavedTab,
  orcaLocale,
  renderFeedbackBanner,
  saveSettingsTab,
  saveTab,
  setRenderer,
  setState,
  tx,
  type MainTab
} from './core'
import { renderCompactStatusStrip, renderHistoryCard, renderReplyHistoryCard } from './records'
import { hasOutboxSettingsError, renderConnectionTab, renderGeneralTab } from './settings'
import { setQrDomain, syncCountdownTimer } from './setup'
import { hasRouteDraftError, maybeAutoLoadChats, renderGroupsTab } from './routes'
import { hasOutboxDraftError, renderOutboxesTab } from './outboxes'
import { renderGuide } from './guide'
import {
  SETTINGS_TABS,
  computeSettingsTabIssues,
  nextSettingsTabIndex,
  type SettingsTab
} from './view-state'

let tabInitialized = false
let pendingFocusSelector: string | null = null
type SavedFocus = {
  kind: 'draft' | 'focus'
  key: string
  selectionStart: number | null
  selectionEnd: number | null
}
let deferredFocus: SavedFocus | null = null

function renderMainTabs(): HTMLElement {
  const recordsBtn = el(
    'button',
    { class: P.mainTab === 'records' ? 'main-tab active' : 'main-tab', 'data-focus': 'main-tab:records' },
    tx('tab.records')
  )
  recordsBtn.addEventListener('click', () => {
    P.mainTab = 'records'
    saveTab('records')
    render()
  })

  const settingsBtn = el(
    'button',
    { class: P.mainTab === 'settings' ? 'main-tab active' : 'main-tab', 'data-focus': 'main-tab:settings' },
    tx('tab.settings')
  )
  settingsBtn.addEventListener('click', () => {
    P.mainTab = 'settings'
    if (P.state && !P.state.configured) {
      P.settingsTab = 'connection'
      saveSettingsTab('connection')
    }
    saveTab('settings')
    render()
  })

  return el('nav', { class: 'main-tabs', 'aria-label': tx('tab.aria') }, recordsBtn, settingsBtn)
}

function selectSettingsTab(tab: SettingsTab, focusTab = false): void {
  P.settingsTab = tab
  saveSettingsTab(tab)
  if (focusTab) pendingFocusSelector = `#settings-tab-${tab}`
  render()
}

function renderSettingsSubTabs(issues: Record<SettingsTab, boolean>): HTMLElement {
  const tablist = el('div', {
    class: 'sub-tabs',
    role: 'tablist',
    'aria-label': tx('settingsTab.aria')
  })

  SETTINGS_TABS.forEach((tab, index) => {
    const active = P.settingsTab === tab
    const hasIssue = issues[tab]
    const btn = el(
      'button',
      {
        id: `settings-tab-${tab}`,
        type: 'button',
        role: 'tab',
        class: active ? 'sub-tab active' : 'sub-tab',
        'aria-selected': active ? 'true' : 'false',
        ...(active ? { 'aria-controls': `settings-panel-${tab}` } : {}),
        tabindex: active ? '0' : '-1',
        'data-focus': `settings-tab:${tab}`
      },
      tx(`settingsTab.${tab}`),
      hasIssue ? el('span', { class: 'tab-dot', 'aria-hidden': 'true' }) : null,
      hasIssue ? el('span', { class: 'sr-only' }, tx('settingsTab.issueAria')) : null
    )
    btn.addEventListener('click', () => {
      selectSettingsTab(tab)
    })
    btn.addEventListener('keydown', (ev) => {
      const nextIndex = nextSettingsTabIndex(index, ev.key)
      if (nextIndex === null) return
      ev.preventDefault()
      selectSettingsTab(SETTINGS_TABS[nextIndex], true)
    })
    tablist.append(btn)
  })

  return tablist
}

function renderSettingsBody(s: PluginStateSnapshot): HTMLElement {
  const tab = P.settingsTab
  const panel = el('div', {
    id: `settings-panel-${tab}`,
    class: 'settings-tabpanel-cards',
    role: 'tabpanel',
    'aria-labelledby': `settings-tab-${tab}`
  })

  if (tab === 'general') {
    panel.append(renderGeneralTab(s))
  } else if (tab === 'groups') {
    panel.append(renderGroupsTab(s))
  } else if (tab === 'outboxes') {
    panel.append(renderOutboxesTab(s))
  } else {
    panel.append(renderConnectionTab(s))
  }
  const fb = renderFeedbackBanner(P.tabFeedback[tab])
  if (fb) panel.append(fb)
  return panel
}

function readActiveFocus(): SavedFocus | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return null
  const draftKey = active.getAttribute('data-draft')
  if (draftKey && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
    return {
      kind: 'draft',
      key: draftKey,
      selectionStart: active.selectionStart,
      selectionEnd: active.selectionEnd
    }
  }
  const focusKey = active.getAttribute('data-focus')
  if (focusKey) {
    return { kind: 'focus', key: focusKey, selectionStart: null, selectionEnd: null }
  }
  return null
}

/** Re-rendering replaces the DOM; keep focus and caret position across updates and busy states. */
function captureFocus(): () => void {
  const active = document.activeElement
  const current = readActiveFocus()
  if (current) {
    deferredFocus = current
  } else if (active && active !== document.body && active !== document.documentElement) {
    // The person moved focus elsewhere; drop any deferred target.
    deferredFocus = null
  }
  const target = deferredFocus
  return () => {
    if (!target) return
    const selector =
      target.kind === 'draft'
        ? `[data-draft="${CSS.escape(target.key)}"]`
        : `[data-focus="${CSS.escape(target.key)}"]`
    const next = document.querySelector<HTMLElement>(selector)
    if (!next) {
      if (!P.busy) {
        deferredFocus = null
        if (P.mainTab === 'settings') {
          document.getElementById(`settings-tab-${P.settingsTab}`)?.focus({ preventScroll: true })
        }
      }
      return
    }
    if ((next as HTMLButtonElement | HTMLInputElement).disabled) {
      if (!P.busy) {
        deferredFocus = null
        if (P.mainTab === 'settings') {
          document.getElementById(`settings-tab-${P.settingsTab}`)?.focus({ preventScroll: true })
        }
      }
      return
    }
    next.focus({ preventScroll: true })
    if (
      target.kind === 'draft' &&
      (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement) &&
      target.selectionStart !== null &&
      target.selectionEnd !== null
    ) {
      try {
        next.setSelectionRange(target.selectionStart, target.selectionEnd)
      } catch {
        // Some input types do not support selection ranges.
      }
    }
    deferredFocus = null
  }
}

function render(): void {
  const root = document.getElementById('app')
  if (!root) return
  const restoreFocus = captureFocus()
  root.replaceChildren()

  if (!P.state) {
    root.append(el('div', { class: 'container' }, el('div', { class: 'card' }, tx('panel.loading'))))
    return
  }

  if (P.state.onboarding.record.status === 'active') {
    root.append(el('div', { class: 'container' }, renderGuide(P.state)))
    restoreFocus()
    syncCountdownTimer()
    return
  }

  const container = el('div', { class: 'container' }, renderMainTabs())
  if (P.mainTab === 'records') {
    container.append(
      renderCompactStatusStrip(P.state),
      renderReplyHistoryCard(P.state),
      renderHistoryCard(P.state)
    )
    const fb = renderFeedbackBanner(P.feedback)
    if (fb) container.append(fb)
  } else {
    maybeAutoLoadChats(P.state)
    const issues = computeSettingsTabIssues(P.state, {
      routeNameBad: hasRouteDraftError(),
      outboxIdBad: hasOutboxDraftError(),
      outboxSettingsError: hasOutboxSettingsError()
    })
    container.append(renderSettingsSubTabs(issues), renderSettingsBody(P.state))
  }

  root.append(container)

  if (pendingFocusSelector) {
    const target = document.querySelector<HTMLElement>(pendingFocusSelector)
    pendingFocusSelector = null
    deferredFocus = null
    target?.focus({ preventScroll: true })
  } else {
    restoreFocus()
  }
  syncCountdownTimer()
}

function init(): void {
  setRenderer(render)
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
    if (P.state) {
      P.state = { ...P.state, qr }
      render()
    }
  })

  orca.plugin.on('panel.tab', (payload: { tab: MainTab }) => {
    if (payload?.tab === 'records' || payload?.tab === 'settings') {
      P.mainTab = payload.tab
      saveTab(P.mainTab)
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
      setQrDomain(initial.domain)
      if (!tabInitialized) {
        tabInitialized = true
        if (initial.configured) {
          P.mainTab = loadSavedTab() ?? 'records'
          P.settingsTab = loadSavedSettingsTab() ?? 'general'
        } else {
          P.mainTab = 'settings'
          P.settingsTab = 'connection'
        }
      }
      render()
    })
    .catch((err: unknown) => {
      P.feedback = {
        tone: 'error',
        text: tx('panel.workerError', { error: err instanceof Error ? err.message : String(err) })
      }
      render()
    })
}

init()
