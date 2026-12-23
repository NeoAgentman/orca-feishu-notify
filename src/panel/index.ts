// Feishu Notify sidebar panel (html). Shows the setup guide while it is active, otherwise two
// tabs: Records (default once configured) and Settings.
// View modules render cards; this file owns the top-level layout and the worker event wiring.
import type { PluginStateSnapshot, QrSessionState } from '../shared/protocol'
import { STYLES } from './styles'
import { P, el, loadSavedTab, orcaLocale, saveTab, setRenderer, setState, tx, type MainTab } from './core'
import { renderCompactStatusStrip, renderHistoryCard, renderReplyHistoryCard } from './records'
import {
  renderConnectionDetailsCard,
  renderOutboxSettingsCard,
  renderSetupGuideCard,
  renderTestCard
} from './settings'
import { renderSetupCard, setQrDomain, syncCountdownTimer } from './setup'
import { renderRoutesCard } from './routes'
import { renderOutboxesCard } from './outboxes'
import { renderGuide } from './guide'

let tabInitialized = false

function renderMainTabs(): HTMLElement {
  const recordsBtn = el(
    'button',
    { class: P.mainTab === 'records' ? 'main-tab active' : 'main-tab' },
    tx('tab.records')
  )
  recordsBtn.addEventListener('click', () => {
    P.mainTab = 'records'
    saveTab('records')
    render()
  })

  const settingsBtn = el(
    'button',
    { class: P.mainTab === 'settings' ? 'main-tab active' : 'main-tab' },
    tx('tab.settings')
  )
  settingsBtn.addEventListener('click', () => {
    P.mainTab = 'settings'
    saveTab('settings')
    render()
  })

  return el('nav', { class: 'main-tabs', 'aria-label': tx('tab.aria') }, recordsBtn, settingsBtn)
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

  if (!P.state) {
    root.append(el('div', { class: 'container' }, el('div', { class: 'card' }, tx('panel.loading'))))
    return
  }

  if (P.state.onboarding.record.status === 'active') {
    root.append(el('div', { class: 'container' }, renderGuide(P.state)))
    restoreFocus?.()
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
  } else {
    container.append(
      renderConnectionDetailsCard(P.state),
      renderSetupGuideCard(P.state),
      renderOutboxSettingsCard(P.state),
      renderRoutesCard(P.state),
      renderOutboxesCard(P.state),
      renderTestCard(P.state),
      renderSetupCard(P.state)
    )
  }

  root.append(container)
  restoreFocus?.()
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
        P.mainTab = initial.configured ? (loadSavedTab() ?? 'records') : 'settings'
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
