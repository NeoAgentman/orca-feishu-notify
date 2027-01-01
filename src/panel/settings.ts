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
import { P, el, formatTime, maskOpenId, requestRender, runAction, setState, setTabFeedback, syncSettingsTabDot, tx, type Feedback } from './core'
import { computeSettingsTabIssues } from './view-state'
import { renderSetupCard } from './setup'

let phoneConfirmOpen = false
let botsPickerOpen = false
let appInfoOpen = false
let appInfoUserToggled = false
let outboxSettingsOpen = false
let outboxFeedback: Feedback | null = null

// Keep the confirmation tied to the actual chat even across live panel refreshes.
let pendingGroup: { route: string; chatId: string } | null = null

function renderNeedsYouTarget(s: PluginStateSnapshot): HTMLElement {
  const current = s.needsYouGroup
  const field = el('div', { class: 'field' })
  const select = el('select', { id: 'needs-target', 'data-focus': 'general:target' })
  select.append(el('option', { value: '' }, tx('group.direct')))
  if (current?.paused) select.append(el('option', { value: '!' }, tx('group.invalid', { route: current.route })))
  for (const route of s.routes) {
    select.append(el('option', { value: route.name }, `${route.chatName || tx('routes.unnamedGroup')} · ${route.name}`))
  }
  const pending = s.routes.find(r => r.name === pendingGroup?.route && r.chatId === pendingGroup.chatId)
  if (!pending) pendingGroup = null
  select.value = pending?.name ?? (current?.paused ? '!' : current?.route ?? '')
  select.disabled = P.busy
  select.addEventListener('change', () => {
    const route = s.routes.find(r => r.name === select.value)
    pendingGroup = route ? { route: route.name, chatId: route.chatId } : null
    if (!select.value && current) {
      void runAction(async () => {
        setState(await orca.plugin.request('settings.setNeedsYouTarget', { mode: 'direct' }))
      })
    } else requestRender()
  })
  field.append(el('label', { for: 'needs-target' }, tx('group.target')), select,
    el('span', { class: 'muted' }, tx('group.hint')))
  if (pending) {
    const confirm = el('button', { type: 'button', class: 'primary' }, tx('group.confirm'))
    const cancel = el('button', { type: 'button' }, tx('group.cancel'))
    confirm.disabled = cancel.disabled = P.busy
    confirm.addEventListener('click', () => {
      void runAction(async () => {
        const next = await orca.plugin.request('settings.setNeedsYouTarget', {
          mode: 'group', route: pending.name, chatId: pending.chatId, confirmed: true
        })
        pendingGroup = null
        setState(next)
      })
    })
    cancel.addEventListener('click', () => {
      pendingGroup = null
      requestRender()
    })
    field.append(el('div', { class: 'banner warning' }, tx('group.warning', {
      group: pending.chatName || pending.name, id: pending.chatId
    })), el('div', { class: 'row' }, confirm, cancel))
  }
  return field
}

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

  wrap.append(renderNeedsYouTarget(s))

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

/**
 * Needs you push, Feishu replies, watched bots and language. Used by the setup guide's settings
 * step (which marks the recommended choices).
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

export function hasOutboxSettingsError(): boolean {
  return OUTBOX_FIELDS.some((f) => outboxFieldError(f) !== null) || outboxFeedback?.tone === 'error'
}

function buildOutboxSettingsForm(s: PluginStateSnapshot, inTab: boolean): HTMLElement[] {
  const fieldNodes: HTMLElement[] = []
  const inputs: Partial<Record<OutboxField, HTMLInputElement>> = {}
  const errorNodes: Partial<Record<OutboxField, HTMLElement>> = {}
  const saveBtn = el('button', { type: 'button', class: 'primary', 'data-focus': 'outbox:save' }, tx('settings.save'))
  const resetBtn = el('button', { type: 'button', 'data-focus': 'outbox:reset' }, tx('settings.reset'))

  const syncConnectionDot = (): void => {
    if (!inTab) return
    const hasErr = hasOutboxSettingsError()
    const sumBadge = document.getElementById('conn-outbox-error-badge')
    if (sumBadge) sumBadge.hidden = !hasErr
    syncSettingsTabDot('connection', computeSettingsTabIssues(s, { outboxSettingsError: hasErr }).connection)
  }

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
    syncConnectionDot()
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

  const scanBtn = el('button', { type: 'button', 'data-focus': 'outbox:scan' }, tx('conn.scanNow'))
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

  const nodes: HTMLElement[] = [
    ...fieldNodes,
    el('div', { class: 'row-between' }, el('div', { class: 'row' }, saveBtn, resetBtn), scanBtn),
    summary
  ]
  if (outboxFeedback) {
    nodes.push(el('div', { class: `banner ${outboxFeedback.tone}` }, outboxFeedback.text))
  }
  refreshControls()
  return nodes
}

/** Card layout kept for the setup guide's Settings step. */
export function renderOutboxSettingsCard(s: PluginStateSnapshot): HTMLElement {
  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('settings.outboxTitle'))
  )
  return el('section', { class: 'card' }, header, ...buildOutboxSettingsForm(s, false))
}

function wsStatusInline(s: PluginStateSnapshot): HTMLElement {
  const phase = s.ws.phase
  const dotCls =
    phase === 'connected'
      ? 'status-dot ok'
      : phase === 'error'
        ? 'status-dot error'
        : phase === 'connecting' || phase === 'reconnecting'
          ? 'status-dot warn'
          : 'status-dot off'
  const label =
    phase === 'connected'
      ? tx('conn.stateConnected')
      : phase === 'connecting'
        ? tx('conn.stateConnecting')
        : phase === 'reconnecting'
          ? tx('conn.stateReconnecting', { n: s.ws.reconnectAttempt })
          : phase === 'error'
            ? tx('conn.stateError')
            : phase === 'disabled'
              ? tx('conn.stateDisabled')
              : tx('conn.stateDisconnected')
  return el('span', { class: 'status-inline' }, el('span', { class: dotCls, 'aria-hidden': 'true' }), label)
}

export function renderConnectionTab(s: PluginStateSnapshot): HTMLElement {
  const wrap = el('div', { class: 'settings-tabpanel' })

  // 1. Feishu app status
  const appStatus = el(
    'span',
    { class: 'status-inline' },
    el('span', { class: s.configured ? 'status-dot ok' : 'status-dot error', 'aria-hidden': 'true' }),
    s.configured ? tx('status.connected') : tx('status.notConnected')
  )
  wrap.append(
    el('div', { class: 'setting-row' }, el('span', { class: 'setting-row-text' }, tx('conn.appLabel')), appStatus)
  )

  // 2. Long connection status + Reconnect
  const reconnectBtn = el('button', { type: 'button', 'data-focus': 'conn:reconnect' }, tx('conn.reconnectShort'))
  reconnectBtn.disabled = P.busy || !s.configured || !s.replyEnabled
  reconnectBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('ws.reconnect'))
      setTabFeedback('connection', { tone: 'success', text: tx('check.reconnected') })
    })
  })
  wrap.append(
    el(
      'div',
      { class: 'setting-row' },
      el('span', { class: 'setting-row-text' }, tx('conn.wsLabel')),
      el('div', { class: 'setting-row-actions' }, wsStatusInline(s), reconnectBtn)
    )
  )
  if (s.replyEnabled && s.ws.lastError) {
    wrap.append(el('div', { class: 'banner warning panel-feedback' }, tx('check.lastWsError', { error: s.ws.lastError })))
  }

  // 3. Permission checks
  const checksBtn = el('button', { type: 'button', 'data-focus': 'conn:checks' }, tx('setupGuide.openChecks'))
  checksBtn.disabled = P.busy || !s.configured
  checksBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('onboarding.go', { step: 'checks' }))
    })
  })
  wrap.append(
    el('div', { class: 'setting-row' }, el('span', { class: 'setting-row-text' }, tx('conn.checksLabel')), checksBtn)
  )

  // 4. Setup guide
  const rerunBtn = el('button', { type: 'button', 'data-focus': 'conn:guide' }, tx('conn.rerunShort'))
  rerunBtn.disabled = P.busy
  rerunBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('onboarding.restart'))
    })
  })
  wrap.append(
    el('div', { class: 'setting-row' }, el('span', { class: 'setting-row-text' }, tx('conn.guideLabel')), rerunBtn)
  )

  // 5. App info & switch app (collapsed when connected, expanded automatically when disconnected)
  const shouldOpenAppInfo = appInfoUserToggled ? appInfoOpen : !s.configured
  const appInfoKv = el(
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
    el('span', { class: 'muted' }, tx('check.connectedAt')),
    el('span', {}, s.ws.lastConnectedAt ? formatTime(s.ws.lastConnectedAt) : '—'),
    el('span', { class: 'muted' }, tx('check.lastEvent')),
    el('span', {}, s.ws.lastEventAt ? formatTime(s.ws.lastEventAt) : tx('check.never'))
  )
  const appErrBadge = !s.configured
    ? el('span', { class: 'badge badge-danger' }, tx('status.notConnected'))
    : null
  const appInfoDetails = el(
    'details',
    { class: 'panel-details' },
    el(
      'summary',
      { 'data-focus': 'conn:app-info-toggle' },
      el('span', { class: 'summary-line' }, tx('conn.appInfoTitle'), appErrBadge)
    ),
    el('div', { class: 'details-body' }, appInfoKv, renderSetupCard(s, true))
  ) as HTMLDetailsElement
  appInfoDetails.open = shouldOpenAppInfo
  appInfoDetails.addEventListener('toggle', () => {
    if (!appInfoDetails.isConnected) return
    if (appInfoDetails.open === shouldOpenAppInfo && !appInfoUserToggled) return
    appInfoUserToggled = true
    appInfoOpen = appInfoDetails.open
  })
  wrap.append(appInfoDetails)

  // 6. Outbox & cleanup (default collapsed)
  const outboxErrBadge = el(
    'span',
    { id: 'conn-outbox-error-badge', class: 'badge badge-danger' },
    tx('settings.sectionHasError')
  )
  outboxErrBadge.hidden = !hasOutboxSettingsError()
  const outboxDetails = el(
    'details',
    { class: 'panel-details' },
    el(
      'summary',
      { 'data-focus': 'conn:outbox-toggle' },
      el('span', { class: 'summary-line' }, tx('settings.outboxTitle'), outboxErrBadge)
    ),
    el('div', { class: 'details-body' }, ...buildOutboxSettingsForm(s, true))
  ) as HTMLDetailsElement
  outboxDetails.open = outboxSettingsOpen
  outboxDetails.addEventListener('toggle', () => {
    if (!outboxDetails.isConnected) return
    outboxSettingsOpen = outboxDetails.open
  })
  wrap.append(outboxDetails)

  return wrap
}
