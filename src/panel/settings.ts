// Settings tab cards: connection & watchers, outbox & cleanup, reply self-check, test reminders.
import type { PluginStateSnapshot, ReminderLevel } from '../shared/protocol'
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
} from '../outbox/settings-input'
import { LANGUAGE_SETTINGS, type LanguageSetting } from '../i18n'
import { buildTestRequestInput } from './requests'
import { P, el, formatTime, maskOpenId, requestRender, runAction, setState, setTabFeedback, tx, wsBadge, type Feedback } from './core'

let phoneConfirmOpen = false
let botsPickerOpen = false
let outboxFeedback: Feedback | null = null

export function renderGeneralTab(s: PluginStateSnapshot): HTMLElement {
  const wrap = el('div', { class: 'settings-tabpanel' })

  const needsYouCb = el('input', {
    id: 'setting-needs-you',
    type: 'checkbox',
    'data-focus': 'general:needs-you'
  })
  needsYouCb.checked = s.needsYouEnabled
  needsYouCb.disabled = P.busy
  needsYouCb.addEventListener('change', () => {
    const enabled = needsYouCb.checked
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setNeedsYou', { enabled }))
      setTabFeedback('general', { tone: 'success', text: enabled ? tx('conn.autoPushOn') : tx('conn.autoPushOff') })
    })
  })
  wrap.append(
    el(
      'div',
      { class: 'setting-row' },
      el('label', { for: 'setting-needs-you', class: 'setting-row-text' }, tx('conn.autoPush')),
      needsYouCb
    )
  )

  const replyCb = el('input', {
    id: 'setting-reply-enabled',
    type: 'checkbox',
    'data-focus': 'general:reply-enabled'
  })
  replyCb.checked = s.replyEnabled
  replyCb.disabled = P.busy
  replyCb.addEventListener('change', () => {
    const enabled = replyCb.checked
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setReplyEnabled', { enabled }))
      setTabFeedback('general', { tone: 'success', text: enabled ? tx('conn.replyOn') : tx('conn.replyOff') })
    })
  })
  wrap.append(
    el(
      'div',
      { class: 'setting-row' },
      el('label', { for: 'setting-reply-enabled', class: 'setting-row-text' }, tx('general.replyToggle')),
      replyCb
    )
  )

  // Watched bots: compact summary line, expandable picker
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

  const summaryText =
    s.selectedBots.length === 0
      ? tx('general.botsNone')
      : tx('general.botsSummary', { n: s.selectedBots.length, names: s.selectedBots.join(', ') })

  const toggleBotsBtn = el(
    'button',
    {
      type: 'button',
      'aria-expanded': botsPickerOpen ? 'true' : 'false',
      'data-focus': 'general:bots-toggle'
    },
    botsPickerOpen ? tx('general.botsDone') : tx('general.botsSelect')
  )
  toggleBotsBtn.addEventListener('click', () => {
    botsPickerOpen = !botsPickerOpen
    requestRender()
  })

  wrap.append(
    el(
      'div',
      { class: 'setting-row' },
      el(
        'div',
        { class: 'setting-row-text' },
        el('span', {}, tx('general.watchedBots')),
        el('span', { class: 'muted' }, summaryText)
      ),
      toggleBotsBtn
    )
  )

  if (botsPickerOpen) {
    const refreshBotsBtn = el('button', { type: 'button', 'data-focus': 'general:bots-refresh' }, tx('conn.refreshBots'))
    refreshBotsBtn.disabled = P.busy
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
        const cb = el('input', { type: 'checkbox', 'data-focus': `general:bot:${botName.toLowerCase()}` })
        cb.checked = checked
        cb.disabled = P.busy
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
    wrap.append(el('div', { class: 'bot-picker-body' }, botListEl, el('div', { class: 'row' }, refreshBotsBtn)))
  }

  if (s.needsYouLastError) {
    wrap.append(
      el('div', { class: 'banner warning panel-feedback' }, tx('conn.needsYouError', { error: s.needsYouLastError }))
    )
  }

  const languageSelect = el('select', {
    id: 'setting-language',
    'aria-label': tx('conn.language'),
    'data-focus': 'general:language'
  })
  for (const option of LANGUAGE_SETTINGS) {
    languageSelect.append(el('option', { value: option }, tx(`lang.${option}`)))
  }
  languageSelect.value = s.language
  languageSelect.disabled = P.busy
  languageSelect.addEventListener('change', () => {
    const language = languageSelect.value as LanguageSetting
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setLanguage', { language }))
    })
  })
  wrap.append(
    el(
      'div',
      { class: 'setting-row' },
      el('label', { for: 'setting-language', class: 'setting-row-text' }, tx('conn.language')),
      languageSelect
    )
  )

  // Test reminders
  const triggerTest = (level: ReminderLevel, confirmed?: boolean) => {
    void runAction(async () => {
      phoneConfirmOpen = false
      const { record } = await orca.plugin.request(
        'notify.test',
        buildTestRequestInput(level, confirmed)
      )
      const levelText = tx(`level.${level}`)
      if (record.status === 'sent') {
        setTabFeedback('general', { tone: 'success', text: tx('test.sent', { level: levelText }) })
      } else if (record.status === 'partial') {
        setTabFeedback('general', { tone: 'warning', text: record.error ?? tx('test.partial', { level: levelText }) })
      } else {
        setTabFeedback('general', { tone: 'error', text: record.error ?? tx('test.failed', { level: levelText }) })
      }
      setState(await orca.plugin.request('state.get'))
    })
  }

  const normalBtn = el('button', { type: 'button', 'data-focus': 'general:test-normal' }, tx('level.normal'))
  normalBtn.disabled = P.busy || !s.configured
  normalBtn.addEventListener('click', () => triggerTest('normal'))

  const urgentBtn = el('button', { type: 'button', class: 'warning', 'data-focus': 'general:test-urgent' }, tx('level.urgent'))
  urgentBtn.disabled = P.busy || !s.configured
  urgentBtn.addEventListener('click', () => triggerTest('urgent'))

  const phoneBtn = el('button', { type: 'button', class: 'danger', 'data-focus': 'general:test-phone' }, tx('level.phone'))
  phoneBtn.disabled = P.busy || !s.configured
  phoneBtn.addEventListener('click', () => {
    phoneConfirmOpen = true
    requestRender()
  })

  wrap.append(
    el('h3', { class: 'section-heading' }, tx('test.title')),
    el('div', { class: 'row' }, normalBtn, urgentBtn, phoneBtn)
  )

  if (phoneConfirmOpen) {
    const confirmBtn = el('button', { type: 'button', class: 'danger', 'data-focus': 'general:test-phone-confirm' }, tx('test.confirmPhone'))
    confirmBtn.disabled = P.busy
    confirmBtn.addEventListener('click', () => triggerTest('phone', true))

    const cancelConfirmBtn = el('button', { type: 'button', 'data-focus': 'general:test-phone-cancel' }, tx('common.cancel'))
    cancelConfirmBtn.addEventListener('click', () => {
      phoneConfirmOpen = false
      requestRender()
    })

    wrap.append(
      el(
        'div',
        { class: 'confirm-box' },
        el('div', {}, tx('test.phoneWarning')),
        el('div', { class: 'row' }, confirmBtn, cancelConfirmBtn)
      )
    )
  }

  return wrap
}

export function renderConnectionDetailsCard(s: PluginStateSnapshot): HTMLElement {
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
    el('span', { class: 'mono' }, s.recipientOpenId ? maskOpenId(s.recipientOpenId) : '—'),
    el('span', { class: 'muted' }, tx('conn.outbox')),
    el('span', { class: 'mono' }, s.outboxDir)
  )

  const card = el('section', { class: 'card' }, header, kv, ...renderWatchControls(s))

  if (s.needsYouLastError) {
    card.append(el('div', { class: 'banner warning' }, tx('conn.needsYouError', { error: s.needsYouLastError })))
  }
  return card
}

/**
 * Needs you push, Feishu replies, watched bots and language. Shared by the Settings tab and the
 * setup guide's settings step (which marks the recommended choices).
 */
export function renderWatchControls(s: PluginStateSnapshot, showRecommended = false): HTMLElement[] {
  const recommended = (): HTMLElement | null =>
    showRecommended ? el('span', { class: 'badge badge-accent' }, tx('guide.settings.recommended')) : null
  const languageSelect = el('select', { 'aria-label': tx('conn.language') })
  for (const option of LANGUAGE_SETTINGS) {
    languageSelect.append(el('option', { value: option }, tx(`lang.${option}`)))
  }
  languageSelect.value = s.language
  languageSelect.disabled = P.busy
  languageSelect.addEventListener('change', () => {
    const language = languageSelect.value as LanguageSetting
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setLanguage', { language }))
    })
  })

  const needsYouCheckbox = el('input', { type: 'checkbox' })
  needsYouCheckbox.checked = s.needsYouEnabled
  needsYouCheckbox.disabled = P.busy
  needsYouCheckbox.addEventListener('change', () => {
    const enabled = needsYouCheckbox.checked
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setNeedsYou', { enabled }))
      P.feedback = { tone: 'success', text: enabled ? tx('conn.autoPushOn') : tx('conn.autoPushOff') }
    })
  })

  const replyCheckbox = el('input', { type: 'checkbox' })
  replyCheckbox.checked = s.replyEnabled
  replyCheckbox.disabled = P.busy
  replyCheckbox.addEventListener('change', () => {
    const enabled = replyCheckbox.checked
    void runAction(async () => {
      setState(await orca.plugin.request('settings.setReplyEnabled', { enabled }))
      P.feedback = { tone: 'success', text: enabled ? tx('conn.replyOn') : tx('conn.replyOff') }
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
  refreshBotsBtn.disabled = P.busy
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
      cb.disabled = P.busy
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

  return [
    el('label', { class: 'switch-label' }, needsYouCheckbox, tx('conn.autoPush'), recommended()),
    el('label', { class: 'switch-label' }, replyCheckbox, tx('conn.replyToggle'), recommended()),
    el(
      'div',
      { class: 'field' },
      el('div', { class: 'row-between' }, el('label', {}, tx('conn.watchedBots')), refreshBotsBtn),
      botListEl
    ),
    el('div', { class: 'field' }, el('label', {}, tx('conn.language')), languageSelect)
  ]
}

const OUTBOX_CHECKS: Record<OutboxField, (raw: unknown) => SettingCheck<string | number>> = {
  outboxDir: checkOutboxDir,
  scanIntervalSeconds: checkScanInterval,
  retentionDays: checkRetentionDays
}

function outboxFieldError(field: OutboxField): string | null {
  if (!P.outboxDraft[field].dirty) return null
  const res = OUTBOX_CHECKS[field](P.outboxDraft[field].text)
  return res.ok ? null : tx(res.key, res.params)
}

export function renderOutboxSettingsCard(s: PluginStateSnapshot): HTMLElement {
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
    const anyDirty = OUTBOX_FIELDS.some((f) => P.outboxDraft[f].dirty)
    const anyError = OUTBOX_FIELDS.some((f) => outboxFieldError(f) !== null)
    saveBtn.disabled = P.busy || !anyDirty || anyError
    resetBtn.disabled = P.busy || !anyDirty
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
      if (P.outboxDraft[f].dirty) input[f] = P.outboxDraft[f].text.trim()
    }
    if (Object.keys(input).length === 0) {
      outboxFeedback = { tone: 'warning', text: tx('settings.unchanged') }
      requestRender()
      return
    }
    void runAction(async () => {
      try {
        const res = await orca.plugin.request('settings.saveOutbox', input)
        for (const f of OUTBOX_FIELDS) P.outboxDraft[f] = { ...P.outboxDraft[f], dirty: false }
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
    input.value = P.outboxDraft[field].text
    input.disabled = P.busy
    input.addEventListener('input', () => {
      const savedText = String(s[field])
      P.outboxDraft[field] = { text: input.value, dirty: input.value.trim() !== savedText }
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
    P.outboxDraft = syncOutboxDraft(emptyOutboxDraft(), s)
    outboxFeedback = null
    requestRender()
  })

  const scanBtn = el('button', {}, tx('conn.scanNow'))
  scanBtn.disabled = P.busy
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

/**
 * Long connection status plus entry points back into the setup guide (the full permission and
 * event checklist lives in the guide's checks step).
 */
export function renderSetupGuideCard(s: PluginStateSnapshot): HTMLElement {
  const reconnectBtn = el('button', {}, tx('check.reconnect'))
  reconnectBtn.disabled = P.busy || !s.configured || !s.replyEnabled
  reconnectBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('ws.reconnect'))
      P.feedback = { tone: 'success', text: tx('check.reconnected') }
    })
  })

  const rerunBtn = el('button', { class: 'primary' }, tx('setupGuide.rerun'))
  rerunBtn.disabled = P.busy
  rerunBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('onboarding.restart'))
    })
  })

  const checksBtn = el('button', {}, tx('setupGuide.openChecks'))
  checksBtn.disabled = P.busy || !s.configured
  checksBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('onboarding.go', { step: 'checks' }))
    })
  })

  const card = el(
    'section',
    { class: 'card' },
    el('div', { class: 'card-header' }, el('h2', { class: 'card-title' }, tx('setupGuide.title')), wsBadge(s.ws)),
    el('div', { class: 'muted' }, tx('setupGuide.desc')),
    el(
      'div',
      { class: 'kv-grid' },
      el('span', { class: 'muted' }, tx('check.lastEvent')),
      el('span', {}, s.ws.lastEventAt ? formatTime(s.ws.lastEventAt) : tx('check.never')),
      el('span', { class: 'muted' }, tx('check.connectedAt')),
      el('span', {}, s.ws.lastConnectedAt ? formatTime(s.ws.lastConnectedAt) : '—')
    ),
    el('div', { class: 'row' }, rerunBtn, checksBtn, reconnectBtn)
  )
  if (s.ws.lastError) {
    card.append(el('div', { class: 'banner warning' }, tx('check.lastWsError', { error: s.ws.lastError })))
  }
  return card
}

export function renderTestCard(s: PluginStateSnapshot): HTMLElement {
  const triggerTest = (level: ReminderLevel, confirmed?: boolean) => {
    void runAction(async () => {
      phoneConfirmOpen = false
      const { record } = await orca.plugin.request(
        'notify.test',
        buildTestRequestInput(level, confirmed)
      )
      const levelText = tx(`level.${level}`)
      if (record.status === 'sent') {
        P.feedback = { tone: 'success', text: tx('test.sent', { level: levelText }) }
      } else if (record.status === 'partial') {
        P.feedback = { tone: 'warning', text: record.error ?? tx('test.partial', { level: levelText }) }
      } else {
        P.feedback = { tone: 'error', text: record.error ?? tx('test.failed', { level: levelText }) }
      }
      setState(await orca.plugin.request('state.get'))
    })
  }

  const normalBtn = el('button', { class: 'primary' }, tx('test.normal'))
  normalBtn.disabled = P.busy || !s.configured
  normalBtn.addEventListener('click', () => triggerTest('normal'))

  const urgentBtn = el('button', { class: 'warning' }, tx('test.urgent'))
  urgentBtn.disabled = P.busy || !s.configured
  urgentBtn.addEventListener('click', () => triggerTest('urgent'))

  const phoneBtn = el('button', { class: 'danger' }, tx('test.phone'))
  phoneBtn.disabled = P.busy || !s.configured
  phoneBtn.addEventListener('click', () => {
    phoneConfirmOpen = true
    requestRender()
  })

  const card = el(
    'section',
    { class: 'card' },
    el('h2', { class: 'card-title' }, tx('test.title')),
    el('div', { class: 'row' }, normalBtn, urgentBtn, phoneBtn)
  )

  if (phoneConfirmOpen) {
    const confirmBtn = el('button', { class: 'danger' }, tx('test.confirmPhone'))
    confirmBtn.disabled = P.busy
    confirmBtn.addEventListener('click', () => triggerTest('phone', true))

    const cancelConfirmBtn = el('button', {}, tx('common.cancel'))
    cancelConfirmBtn.addEventListener('click', () => {
      phoneConfirmOpen = false
      requestRender()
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

  if (P.feedback) {
    card.append(el('div', { class: `banner ${P.feedback.tone}` }, P.feedback.text))
  }

  return card
}
