// Settings tab card for per-sender outboxes and their permissions: toggle the legacy shared
// outbox, add/delete per-sender outbox folders, and configure DM mode/categories, allowed routes
// and max level for each outbox.
import type { DmMode, OutboxConfig, PluginStateSnapshot, ReminderCategory, ReminderLevel } from '../shared/protocol'
import {
  DM_MODES,
  REMINDER_CATEGORIES,
  REMINDER_LEVELS,
  isValidOutboxId,
  normalizeOutboxId
} from '../shared/outboxes'
import { P, el, runAction, setState, tx, type Feedback } from './core'

let draftId = ''
let draftLabel = ''
let draftDir = ''
let outboxesFeedback: Feedback | null = null

function saveOutbox(next: OutboxConfig, message?: string): void {
  void runAction(async () => {
    try {
      setState(await orca.plugin.request('outboxes.save', next))
      outboxesFeedback = message ? { tone: 'success', text: message } : null
    } catch (err) {
      outboxesFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
    }
  })
}

function renderOutboxItem(outbox: OutboxConfig, s: PluginStateSnapshot): HTMLElement {
  const enabledCb = el('input', { type: 'checkbox' })
  enabledCb.checked = outbox.enabled
  enabledCb.disabled = P.busy
  enabledCb.addEventListener('change', () => {
    saveOutbox({ ...outbox, enabled: enabledCb.checked })
  })

  const deleteBtn = el('button', { class: 'danger' }, tx('outboxes.delete'))
  deleteBtn.disabled = P.busy
  deleteBtn.addEventListener('click', () => {
    void runAction(async () => {
      try {
        setState(await orca.plugin.request('outboxes.delete', { id: outbox.id }))
        outboxesFeedback = null
      } catch (err) {
        outboxesFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    })
  })

  const header = el(
    'div',
    { class: 'row-between' },
    el(
      'div',
      { class: 'row' },
      el('span', { class: 'badge badge-accent mono' }, outbox.id),
      el('strong', {}, outbox.label || outbox.id)
    ),
    el('div', { class: 'row' }, el('label', { class: 'switch-label' }, enabledCb, tx('outboxes.enabled')), deleteBtn)
  )

  const dmSelect = el('select', { 'aria-label': tx('outboxes.dmMode') })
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
      const cb = el('input', { type: 'checkbox' })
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
      const cb = el('input', { type: 'checkbox' })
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

  const levelSelect = el('select', { 'aria-label': tx('outboxes.maxLevel') })
  for (const level of REMINDER_LEVELS) {
    levelSelect.append(el('option', { value: level }, tx(`level.${level}`)))
  }
  levelSelect.value = outbox.maxLevel
  levelSelect.disabled = P.busy
  levelSelect.addEventListener('change', () => {
    saveOutbox({ ...outbox, maxLevel: levelSelect.value as ReminderLevel })
  })

  return el(
    'div',
    { class: 'history-item' },
    header,
    el('div', { class: 'muted mono' }, outbox.dir),
    el('div', { class: 'field' }, el('label', {}, tx('outboxes.dmMode')), dmSelect, categoryRow),
    el('div', { class: 'field' }, el('label', {}, tx('outboxes.allowedRoutes')), routesBox),
    el(
      'div',
      { class: 'field' },
      el('label', {}, tx('outboxes.maxLevel')),
      levelSelect,
      el('div', { class: 'muted' }, tx('outboxes.maxLevelHint'))
    )
  )
}

export function renderOutboxesCard(s: PluginStateSnapshot): HTMLElement {
  const card = el(
    'section',
    { class: 'card' },
    el('div', { class: 'card-header' }, el('h2', { class: 'card-title' }, tx('outboxes.title'))),
    el('div', { class: 'muted' }, tx('outboxes.desc'))
  )

  const legacyCb = el('input', { type: 'checkbox' })
  legacyCb.checked = s.legacyOutboxEnabled
  legacyCb.disabled = P.busy
  legacyCb.addEventListener('change', () => {
    const enabled = legacyCb.checked
    void runAction(async () => {
      try {
        setState(await orca.plugin.request('outboxes.setLegacyEnabled', { enabled }))
        outboxesFeedback = {
          tone: enabled ? 'warning' : 'success',
          text: enabled ? tx('outboxes.legacyOn') : tx('outboxes.legacyOff')
        }
      } catch (err) {
        outboxesFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    })
  })
  card.append(
    el(
      'div',
      { class: 'history-item' },
      el('label', { class: 'switch-label' }, legacyCb, tx('outboxes.legacyToggle')),
      el('div', { class: 'muted mono' }, s.outboxDir),
      el('div', { class: 'muted' }, tx('outboxes.legacyHint'))
    )
  )

  if (s.outboxes.length === 0) {
    card.append(el('div', { class: 'muted' }, tx('outboxes.empty')))
  } else {
    const list = el('div', { class: 'history-list' })
    for (const outbox of s.outboxes) list.append(renderOutboxItem(outbox, s))
    card.append(list)
  }

  // Add a new per-sender outbox (deny-by-default until the owner ticks permissions).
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
  const addBtn = el('button', { class: 'primary' }, tx('outboxes.add'))

  const refreshControls = (): void => {
    const id = normalizeOutboxId(draftId)
    const badId = draftId.trim() !== '' && !isValidOutboxId(id)
    idError.textContent = badId ? tx('outboxes.err.id') : ''
    idError.hidden = !badId
    idInput.classList.toggle('invalid', badId)
    addBtn.disabled = P.busy || !isValidOutboxId(id) || !draftDir.trim()
  }

  idInput.addEventListener('input', () => {
    draftId = idInput.value
    refreshControls()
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
        outboxesFeedback = { tone: 'success', text: tx('outboxes.added', { outbox: label }) }
      } catch (err) {
        outboxesFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    })
  })

  card.append(
    el(
      'div',
      { class: 'field' },
      el('label', {}, tx('outboxes.addTitle')),
      idInput,
      idError,
      labelInput,
      dirInput,
      el('div', { class: 'row' }, addBtn),
      el('div', { class: 'muted' }, tx('outboxes.addHint'))
    )
  )
  refreshControls()

  if (outboxesFeedback) {
    card.append(el('div', { class: `banner ${outboxesFeedback.tone}` }, outboxesFeedback.text))
  }
  return card
}
