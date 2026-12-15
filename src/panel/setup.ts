// Feishu / Lark app setup: scan-to-create (QR) and manual App ID / Secret entry.
import type { FeishuDomain, PluginStateSnapshot, QrSessionState } from '../shared/protocol'
import { REQUIRED_CALLBACKS, REQUIRED_TENANT_EVENTS, REQUIRED_TENANT_SCOPES } from '../shared/feishu-app'
import { buildManualConfigInput } from './requests'
import { P, el, formatRemaining, requestRender, runAction, setState, tx } from './core'

let setupTab: 'qr' | 'manual' = 'qr'
let selectedQrDomain: FeishuDomain = 'feishu'
let countdownTimer: ReturnType<typeof setInterval> | null = null

export function setQrDomain(domain: FeishuDomain): void {
  selectedQrDomain = domain
}

const manualDraft = {
  appId: '',
  appSecret: '',
  recipientOpenId: '',
  domain: 'feishu' as FeishuDomain,
  initializedFromState: false
}

export function syncCountdownTimer(): void {
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
  const qr = P.state?.qr
  if (qr && (qr.phase === 'ready' || qr.phase === 'domain_switched') && qr.expiresAt) {
    countdownTimer = setInterval(() => {
      const node = document.getElementById('qr-countdown')
      if (!node || !P.state?.qr.expiresAt) return
      node.textContent = tx('qr.expiresIn', { time: formatRemaining(P.state.qr.expiresAt) })
    }, 1000)
  }
}

export function renderQrTab(qr: QrSessionState): HTMLElement {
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
  startBtn.disabled = P.busy
  startBtn.addEventListener('click', () => {
    void runAction(async () => {
      P.feedback = null
      const nextQr = await orca.plugin.request('qr.start', { domain: selectedQrDomain })
      if (P.state) P.state = { ...P.state, qr: nextQr }
    })
  })

  const cancelBtn = el('button', {}, tx('common.cancel'))
  cancelBtn.disabled = P.busy || !isPolling
  cancelBtn.addEventListener('click', () => {
    void runAction(async () => {
      const nextQr = await orca.plugin.request('qr.cancel')
      if (P.state) P.state = { ...P.state, qr: nextQr }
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
        list: [...REQUIRED_TENANT_SCOPES, ...REQUIRED_TENANT_EVENTS, ...REQUIRED_CALLBACKS].join(', ')
      })
    )
  )

  return wrap
}

export function renderManualTab(s: PluginStateSnapshot): HTMLElement {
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
  saveBtn.disabled = P.busy
  saveBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('config.saveManual', buildManualConfigInput(manualDraft)))
      manualDraft.appSecret = ''
      P.feedback = { tone: 'success', text: tx('manual.saved') }
    })
  })

  const clearBtn = el('button', { class: 'danger' }, tx('manual.disconnect'))
  clearBtn.disabled = P.busy || (!s.configured && !s.hasAppSecret)
  clearBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('config.clear'))
      manualDraft.appId = ''
      manualDraft.appSecret = ''
      manualDraft.recipientOpenId = ''
      P.feedback = { tone: 'warning', text: tx('manual.disconnected') }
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

/** Tenant permissions the app needs (same list the QR flow pre-fills). */
export const REQUIRED_SCOPES = REQUIRED_TENANT_SCOPES

/** Feishu / Lark developer console link; `page` is a section of the app (auth, event, version). */
export function consoleUrl(s: PluginStateSnapshot, page: '' | 'auth' | 'event' | 'version'): string {
  const base = s.domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'
  if (!s.appId) return `${base}/app`
  return `${base}/app/${encodeURIComponent(s.appId)}${page ? `/${page}` : ''}`
}

/** QR / manual app setup. `embedded` drops the card chrome for use inside the setup guide. */
export function renderSetupCard(s: PluginStateSnapshot, embedded = false): HTMLElement {
  const qrTabBtn = el('button', { class: setupTab === 'qr' ? 'tab active' : 'tab' }, tx('setup.qrTab'))
  qrTabBtn.addEventListener('click', () => {
    setupTab = 'qr'
    requestRender()
  })

  const manualTabBtn = el('button', { class: setupTab === 'manual' ? 'tab active' : 'tab' }, tx('setup.manualTab'))
  manualTabBtn.addEventListener('click', () => {
    setupTab = 'manual'
    requestRender()
  })

  const tabs = el('div', { class: 'tabs' }, qrTabBtn, manualTabBtn)
  const body = setupTab === 'qr' ? renderQrTab(s.qr) : renderManualTab(s)

  if (embedded) return el('div', { class: 'field' }, tabs, body)
  return el('section', { class: 'card' }, el('h2', { class: 'card-title' }, tx('setup.title')), tabs, body)
}
