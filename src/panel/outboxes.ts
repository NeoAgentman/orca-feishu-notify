// Settings Bot access tab for per-sender outboxes and their permissions: single-open accordion
// for each sender outbox, collapsible add form, and collapsible legacy shared outbox at the bottom.
import type { DmMode, OutboxConfig, PluginStateSnapshot, ReminderCategory, ReminderLevel } from '../shared/protocol'
import {
  DM_MODES,
  REMINDER_CATEGORIES,
  REMINDER_LEVELS,
  isValidOutboxId,
  normalizeOutboxId
} from '../shared/outboxes'
import { P, el, runAction, setState, setTabFeedback, tx } from './core'
import { hasStaleRoutes } from './view-state'

let draftId = ''
let draftLabel = ''
let draftDir = ''
let expandedOutboxId: string | null = null
let addOutboxOpen = false
let legacyOutboxOpen = false

export function hasOutboxDraftError(): boolean {
  const id = normalizeOutboxId(draftId)
  return draftId.trim() !== '' && !isValidOutboxId(id)
}

function saveOutbox(next: OutboxConfig, message?: string): void {
  void runAction(async () => {
    try {
      setState(await orca.plugin.request('outboxes.save', next))
      setTabFeedback('outboxes', message ? { tone: 'success', text: message } : null)
    } catch (err) {
      setTabFeedback('outboxes', { tone: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  })
}

function dmSummary(outbox: OutboxConfig): string {
  if (outbox.dmMode === 'none') return tx('outboxes.sumDmNone')
  if (outbox.dmMode === 'all') return tx('outboxes.sumDmAll')
  if (outbox.dmCategories.length === 0) return tx('outboxes.sumDmNone')
  return outbox.dmCategories.map((c) => tx(`outboxes.catShort.${c}`)).join(tx('common.listSep'))
}

function outboxSummaryText(outbox: OutboxConfig): string {
  const groups = outbox.allowedRoutes.length > 0 ? outbox.allowedRoutes.join(tx('common.listSep')) : tx('outboxes.sumGroupsNone')
  return tx('outboxes.summary', {
    dm: dmSummary(outbox),
    groups,
    level: tx(`level.${outbox.maxLevel}`)
  })
}

function renderOutboxAccordionItem(outbox: OutboxConfig, s: PluginStateSnapshot, container: HTMLElement): HTMLElement {
  const stale = hasStaleRoutes(outbox, s.routes)
  const titleLine = el(
    'span',
    { class: 'summary-line' },
    el('span', {}, outbox.label || outbox.id),
    outbox.label && outbox.label !== outbox.id ? el('span', { class: 'muted mono' }, outbox.id) : null,
    !outbox.enabled ? el('span', { class: 'badge badge-neutral' }, tx('outboxes.disabledBadge')) : null,
    stale ? el('span', { class: 'badge badge-warning' }, tx('outboxes.routeMissing')) : null
  )
  const summary = el(
    'summary',
    { 'data-focus': `outbox:toggle:${outbox.id}` },
    titleLine,
    el('span', { class: 'summary-sub' }, outboxSummaryText(outbox))
  )

  const dmSelect = el('select', { 'aria-label': tx('outboxes.dmMode'), 'data-focus': `outbox:dm:${outbox.id}` })
  for (const mode of DM_MODES) {
    dmSelect.append(el('option', { value: mode }, tx(`outboxes.dmMode.${mode}`)))
  }
  dmSelect.value = outbox.dmMode
  dmSelect.disabled = P.busy
  dmSelect.addEventListener('change', () => {
    const dmMode = dmSelect.value as DmMode
    const dmCategories: ReminderCategory[] =
      dmMode === 'categories' && outbox.dmCategories.length === 0 ? ['fault'] : outbox.dmCategories
    saveOutbox({ ...outbox, dmMode, dmCategories })
  })

  let categoryRow: HTMLElement | null = null
  if (outbox.dmMode === 'categories') {
    const row = el('div', { class: 'row' })
    for (const cat of REMINDER_CATEGORIES) {
      const cb = el('input', { type: 'checkbox', 'data-focus': `outbox:cat:${outbox.id}:${cat}` })
      cb.checked = outbox.dmCategories.includes(cat)
      cb.disabled = P.busy
      cb.addEventListener('change', () => {
        const nextCats = cb.checked
          ? REMINDER_CATEGORIES.filter((c) => c === cat || outbox.dmCategories.includes(c))
          : outbox.dmCategories.filter((c) => c !== cat)
        saveOutbox({ ...outbox, dmCategories: nextCats })
      })
      row.append(el('label', { class: 'switch-label' }, cb, tx(`outboxes.cat.${cat}`)))
    }
    categoryRow = row
  }

  // Show all configured routes, plus any stale route names saved in this outbox so they can be unticked.
  const routeNames = new Map<string, { label: string; missing: boolean }>()
  for (const r of s.routes) {
    routeNames.set(r.name, { label: r.chatName ? `${r.name} · ${r.chatName}` : r.name, missing: false })
  }
  for (const name of outbox.allowedRoutes) {
    if (!routeNames.has(name)) routeNames.set(name, { label: name, missing: true })
  }
  const routesBox = el('div', { class: 'row' })
  if (routeNames.size === 0) {
    routesBox.append(el('span', { class: 'muted' }, tx('outboxes.noRoutes')))
  } else {
    for (const [name, info] of routeNames) {
      const cb = el('input', { type: 'checkbox', 'data-focus': `outbox:route:${outbox.id}:${name}` })
      cb.checked = outbox.allowedRoutes.includes(name)
      cb.disabled = P.busy
      cb.addEventListener('change', () => {
        const nextRoutes = cb.checked
          ? [...new Set([...outbox.allowedRoutes, name])]
          : outbox.allowedRoutes.filter((r) => r !== name)
        saveOutbox({ ...outbox, allowedRoutes: nextRoutes })
      })
      routesBox.append(
        el(
          'label',
          { class: 'switch-label' },
          cb,
          el('span', { class: 'mono' }, info.label),
          info.missing ? el('span', { class: 'badge badge-warning' }, tx('outboxes.routeMissing')) : null
        )
      )
    }
  }

  const levelSelect = el('select', { 'aria-label': tx('outboxes.maxLevel'), 'data-focus': `outbox:level:${outbox.id}` })
  for (const level of REMINDER_LEVELS) {
    levelSelect.append(el('option', { value: level }, tx(`level.${level}`)))
  }
  levelSelect.value = outbox.maxLevel
  levelSelect.disabled = P.busy
  levelSelect.addEventListener('change', () => {
    saveOutbox({ ...outbox, maxLevel: levelSelect.value as ReminderLevel })
  })

  const toggleBtn = el(
    'button',
    { type: 'button', 'data-focus': `outbox:enabled:${outbox.id}` },
    outbox.enabled ? tx('outboxes.disable') : tx('outboxes.enable')
  )
  toggleBtn.disabled = P.busy
  toggleBtn.addEventListener('click', () => {
    saveOutbox({ ...outbox, enabled: !outbox.enabled })
  })

  const deleteBtn = el('button', { type: 'button', class: 'danger', 'data-focus': `outbox:del:${outbox.id}` }, tx('outboxes.delete'))
  deleteBtn.disabled = P.busy
  deleteBtn.addEventListener('click', () => {
    void runAction(async () => {
      try {
        setState(await orca.plugin.request('outboxes.delete', { id: outbox.id }))
        if (expandedOutboxId === outbox.id) expandedOutboxId = null
        setTabFeedback('outboxes', null)
      } catch (err) {
        setTabFeedback('outboxes', { tone: 'error', text: err instanceof Error ? err.message : String(err) })
      }
    })
  })

  const body = el(
    'div',
    { class: 'details-body' },
    el('div', { class: 'muted mono' }, outbox.dir),
    el('div', { class: 'field' }, el('label', {}, tx('outboxes.dmMode')), dmSelect, categoryRow),
    el('div', { class: 'field' }, el('label', {}, tx('outboxes.allowedRoutes')), routesBox),
    el('div', { class: 'field' }, el('label', {}, tx('outboxes.maxLevel')), levelSelect),
    el('div', { class: 'row' }, toggleBtn, deleteBtn)
  )

  const cls = ['panel-details']
  if (!outbox.enabled) cls.push('is-disabled')
  const details = el('details', { class: cls.join(' '), 'data-outbox-id': outbox.id }, summary, body) as HTMLDetailsElement
  details.open = expandedOutboxId === outbox.id
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return
    if (details.open) {
      expandedOutboxId = outbox.id
      for (const other of Array.from(container.querySelectorAll<HTMLDetailsElement>('details[data-outbox-id]'))) {
        if (other !== details && other.open) other.open = false
      }
    } else if (expandedOutboxId === outbox.id) {
      expandedOutboxId = null
    }
  })
  return details
}

export function renderOutboxesTab(s: PluginStateSnapshot): HTMLElement {
  const wrap = el('div', { class: 'settings-tabpanel' })

  // Keep key security/behavior limits visible in shortened form.
  wrap.append(el('div', { class: 'compact-note' }, tx('outboxes.shortDesc')))

  if (expandedOutboxId && !s.outboxes.some((o) => o.id === expandedOutboxId)) {
    expandedOutboxId = null
  }

  if (s.outboxes.length === 0) {
    wrap.append(el('div', { class: 'setting-row muted' }, tx('outboxes.empty')))
  } else {
    for (const outbox of s.outboxes) {
      wrap.append(renderOutboxAccordionItem(outbox, s, wrap))
    }
  }

  // Add a new per-sender outbox (default collapsed, deny-by-default).
  const idInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    class: 'mono',
    'data-draft': 'outboxId',
    placeholder: 'bot-a',
    'aria-label': tx('outboxes.id')
  })
  idInput.value = draftId
  idInput.disabled = P.busy

  const labelInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    'data-draft': 'outboxLabel',
    placeholder: 'Bot A',
    'aria-label': tx('outboxes.label')
  })
  labelInput.value = draftLabel
  labelInput.disabled = P.busy

  const dirInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    class: 'mono',
    'data-draft': 'outboxDirNew',
    placeholder: '~/.feishu-notify/outboxes/bot-a',
    'aria-label': tx('outboxes.dir')
  })
  dirInput.value = draftDir
  dirInput.disabled = P.busy

  const idError = el('div', { class: 'field-error', role: 'alert' })
  const addBtn = el('button', { type: 'button', class: 'primary', 'data-focus': 'outboxes:add-submit' }, tx('outboxes.addShort'))

  const refreshControls = (): void => {
    const id = normalizeOutboxId(draftId)
    const badId = draftId.trim() !== '' && !isValidOutboxId(id)
    idError.textContent = badId ? tx('outboxes.err.id') : ''
    idError.hidden = !badId
    idInput.classList.toggle('invalid', badId)
    addBtn.disabled = P.busy || !isValidOutboxId(id) || !draftDir.trim()
  }

  const syncDraftDot = (): void => {
    const bad = hasOutboxDraftError()
    const sumBadge = document.getElementById('outboxes-add-error-badge')
    if (sumBadge) sumBadge.hidden = !bad
    const tabBtn = document.getElementById('settings-tab-outboxes')
    if (tabBtn) {
      const hasPersistent = s.outboxes.some((o) => hasStaleRoutes(o, s.routes))
      const shouldDot = bad || hasPersistent
      const dot = tabBtn.querySelector('.tab-dot')
      const sr = tabBtn.querySelector('.sr-only')
      if (shouldDot && !dot) {
        tabBtn.append(
          el('span', { class: 'tab-dot', 'aria-hidden': 'true' }),
          el('span', { class: 'sr-only' }, tx('settingsTab.issueAria'))
        )
      } else if (!shouldDot && dot) {
        dot.remove()
        sr?.remove()
      }
    }
  }

  idInput.addEventListener('input', () => {
    draftId = idInput.value
    refreshControls()
    syncDraftDot()
  })
  labelInput.addEventListener('input', () => {
    draftLabel = labelInput.value
  })
  dirInput.addEventListener('input', () => {
    draftDir = dirInput.value
    refreshControls()
  })
  addBtn.addEventListener('click', () => {
    const id = normalizeOutboxId(draftId)
    const dir = draftDir.trim()
    const label = draftLabel.trim() || id
    if (!isValidOutboxId(id) || !dir) return
    void runAction(async () => {
      try {
        setState(
          await orca.plugin.request('outboxes.save', {
            id,
            label,
            dir,
            enabled: true,
            dmMode: 'none',
            dmCategories: ['fault'],
            allowedRoutes: [],
            maxLevel: 'normal'
          })
        )
        draftId = ''
        draftLabel = ''
        draftDir = ''
        addOutboxOpen = false
        expandedOutboxId = id
        setTabFeedback('outboxes', { tone: 'success', text: tx('outboxes.added', { outbox: label }) })
      } catch (err) {
        setTabFeedback('outboxes', { tone: 'error', text: err instanceof Error ? err.message : String(err) })
      }
    })
  })

  const addErrBadge = el(
    'span',
    { id: 'outboxes-add-error-badge', class: 'badge badge-danger' },
    tx('settings.sectionHasError')
  )
  addErrBadge.hidden = !hasOutboxDraftError()
  const addDetails = el(
    'details',
    { class: 'panel-details' },
    el('summary', { 'data-focus': 'outboxes:add-toggle' }, el('span', { class: 'summary-line' }, tx('outboxes.addToggle'), addErrBadge)),
    el(
      'div',
      { class: 'details-body' },
      idInput,
      idError,
      labelInput,
      dirInput,
      el('div', { class: 'row' }, addBtn),
      el('div', { class: 'muted' }, tx('outboxes.addHint'))
    )
  ) as HTMLDetailsElement
  addDetails.open = addOutboxOpen
  addDetails.addEventListener('toggle', () => {
    if (!addDetails.isConnected) return
    addOutboxOpen = addDetails.open
  })
  wrap.append(addDetails)
  refreshControls()

  // Legacy shared outbox (at the bottom, default collapsed)
  const legacyCb = el('input', { type: 'checkbox', 'data-focus': 'outboxes:legacy-toggle' })
  legacyCb.checked = s.legacyOutboxEnabled
  legacyCb.disabled = P.busy
  legacyCb.addEventListener('change', () => {
    const enabled = legacyCb.checked
    void runAction(async () => {
      try {
        setState(await orca.plugin.request('outboxes.setLegacyEnabled', { enabled }))
        setTabFeedback('outboxes', {
          tone: enabled ? 'warning' : 'success',
          text: enabled ? tx('outboxes.legacyOn') : tx('outboxes.legacyOff')
        })
      } catch (err) {
        setTabFeedback('outboxes', { tone: 'error', text: err instanceof Error ? err.message : String(err) })
      }
    })
  })

  const legacyDetails = el(
    'details',
    { class: 'panel-details' },
    el(
      'summary',
      { 'data-focus': 'outboxes:legacy-details' },
      el('span', { class: 'summary-line' }, tx('outboxes.legacyTitle')),
      el('span', { class: 'summary-sub' }, s.legacyOutboxEnabled ? tx('outboxes.legacyStatusOn') : tx('outboxes.legacyStatusOff'))
    ),
    el(
      'div',
      { class: 'details-body' },
      el('label', { class: 'switch-label' }, legacyCb, tx('outboxes.legacyAllowShort')),
      el('div', { class: 'muted mono' }, s.outboxDir),
      el('div', { class: 'muted' }, tx('outboxes.legacyHint'))
    )
  ) as HTMLDetailsElement
  legacyDetails.open = legacyOutboxOpen
  legacyDetails.addEventListener('toggle', () => {
    if (!legacyDetails.isConnected) return
    legacyOutboxOpen = legacyDetails.open
  })
  wrap.append(legacyDetails)

  return wrap
}
