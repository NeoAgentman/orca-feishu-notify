// Settings Groups tab and guide routes card: load the bot's group list, add a route by picking
// a group, send a test reminder through a route, and delete routes.
import type { PluginStateSnapshot } from '../shared/protocol'
import { isValidRouteName, normalizeRouteName } from '../shared/routes'
import { P, el, formatTime, openExternalUrl, runAction, setState, setTabFeedback, tx, type Feedback } from './core'
import { isRouteMissingGroup } from './view-state'
import { consoleUrl } from './setup'

let draftName = ''
let draftChatId = ''
let addRouteOpen = false
let routesFeedback: Feedback | null = null
/** The group list is loaded once per panel session when the view is first shown. */
let autoLoaded = false

export function hasRouteDraftError(): boolean {
  const name = normalizeRouteName(draftName)
  return draftName.trim() !== '' && !isValidRouteName(name)
}

function refreshChats(): void {
  void runAction(async () => {
    setState(await orca.plugin.request('chats.refresh'))
  })
}

function maybeAutoLoad(s: PluginStateSnapshot): void {
  if (!autoLoaded && s.configured && !s.chatList.loadedAt && !s.chatList.error && !P.busy) {
    autoLoaded = true
    queueMicrotask(refreshChats)
  }
}

function renderStatusBanners(s: PluginStateSnapshot): HTMLElement[] {
  const out: HTMLElement[] = []
  const { chats } = s.chatList
  const loaded = Boolean(s.chatList.loadedAt)
  if (s.chatList.missingScope) {
    const openBtn = el('button', { type: 'button', 'data-focus': 'groups:open-perms' }, tx('routes.openPermissions'))
    openBtn.addEventListener('click', () => openExternalUrl(consoleUrl(s, 'auth')))
    out.push(
      el('div', { class: 'banner warning panel-feedback' }, el('div', {}, tx('routes.missingScope')), el('div', { class: 'row' }, openBtn))
    )
  } else if (s.chatList.error) {
    out.push(el('div', { class: 'banner error panel-feedback' }, s.chatList.error))
  } else if (loaded) {
    out.push(
      el(
        'div',
        { class: 'muted' },
        chats.length > 0
          ? tx('routes.loaded', { n: chats.length, time: formatTime(s.chatList.loadedAt ?? 0) })
          : tx('routes.noGroups')
      )
    )
  }
  return out
}

function renderAddRouteForm(s: PluginStateSnapshot, inTab: boolean): HTMLElement {
  const { chats } = s.chatList
  const nameInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    class: 'mono',
    'data-draft': 'routeName',
    placeholder: 'steam',
    'aria-label': tx('routes.name')
  })
  nameInput.value = draftName
  nameInput.disabled = P.busy || !s.configured

  const select = el('select', { 'aria-label': tx('routes.group'), 'data-focus': 'groups:chat-select' })
  select.append(el('option', { value: '' }, chats.length > 0 ? tx('routes.pickGroup') : tx('routes.noGroupsShort')))
  for (const chat of chats) select.append(el('option', { value: chat.chatId }, chat.name || chat.chatId))
  if (!chats.some((c) => c.chatId === draftChatId)) draftChatId = ''
  select.value = draftChatId
  select.disabled = P.busy || chats.length === 0

  const addBtn = el('button', { type: 'button', class: 'primary', 'data-focus': 'groups:add-submit' }, tx('routes.add'))
  const nameError = el('div', { class: 'field-error', role: 'alert' })
  const refreshControls = (): void => {
    const name = normalizeRouteName(draftName)
    const bad = draftName.trim() !== '' && !isValidRouteName(name)
    nameError.textContent = bad ? tx('routes.err.name') : ''
    nameError.hidden = !bad
    nameInput.classList.toggle('invalid', bad)
    addBtn.disabled = P.busy || !isValidRouteName(name) || !draftChatId
    addBtn.textContent = s.routes.some((r) => r.name === name) ? tx('routes.replace') : tx('routes.add')
  }
  nameInput.addEventListener('input', () => {
    draftName = nameInput.value
    refreshControls()
    const tabBtn = document.getElementById('settings-tab-groups')
    if (tabBtn && inTab) {
      const bad = hasRouteDraftError()
      const hasPersistent =
        Boolean(s.chatList.missingScope) ||
        Boolean(s.chatList.error) ||
        s.routes.some((r) => isRouteMissingGroup(s, r))
      const shouldDot = bad || hasPersistent
      let dot = tabBtn.querySelector('.tab-dot')
      let sr = tabBtn.querySelector('.sr-only')
      if (shouldDot && !dot) {
        tabBtn.append(
          el('span', { class: 'tab-dot', 'aria-hidden': 'true' }),
          el('span', { class: 'sr-only' }, tx('settingsTab.issueAria'))
        )
      } else if (!shouldDot && dot) {
        dot.remove()
        sr?.remove()
      }
      const sumBadge = document.getElementById('groups-add-error-badge')
      if (sumBadge) sumBadge.hidden = !bad
    }
  })
  select.addEventListener('change', () => {
    draftChatId = select.value
    refreshControls()
  })
  addBtn.addEventListener('click', () => {
    const name = normalizeRouteName(draftName)
    const chat = chats.find((c) => c.chatId === draftChatId)
    if (!isValidRouteName(name) || !chat) return
    void runAction(async () => {
      setState(await orca.plugin.request('routes.save', { name, chatId: chat.chatId, chatName: chat.name }))
      draftName = ''
      draftChatId = ''
      const fb: Feedback = { tone: 'success', text: tx('routes.saved', { route: name }) }
      if (inTab) setTabFeedback('groups', fb)
      else routesFeedback = fb
    })
  })

  const form = el(
    'div',
    { class: inTab ? 'details-body' : 'field' },
    inTab ? null : el('label', {}, tx('routes.addTitle')),
    el('div', { class: 'row' }, nameInput, select, addBtn),
    nameError,
    el('div', { class: 'muted' }, tx('routes.usage'))
  )
  refreshControls()
  return form
}

function renderRouteActions(route: PluginStateSnapshot['routes'][number], inTab: boolean): HTMLElement {
  const testBtn = el('button', { type: 'button', 'data-focus': `groups:test:${route.name}` }, tx('routes.test'))
  testBtn.disabled = P.busy
  testBtn.addEventListener('click', () => {
    void runAction(async () => {
      const { record } = await orca.plugin.request('routes.test', { name: route.name })
      const fb: Feedback =
        record.status === 'sent' && !record.fallback
          ? { tone: 'success', text: tx('routes.testSent', { route: route.name }) }
          : { tone: record.status === 'failed' ? 'error' : 'warning', text: record.fallback ?? record.error ?? '' }
      if (inTab) setTabFeedback('groups', fb)
      else routesFeedback = fb
      setState(await orca.plugin.request('state.get'))
    })
  })
  const deleteBtn = el('button', { type: 'button', class: 'danger', 'data-focus': `groups:del:${route.name}` }, tx('routes.delete'))
  deleteBtn.disabled = P.busy
  deleteBtn.addEventListener('click', () => {
    void runAction(async () => {
      setState(await orca.plugin.request('routes.delete', { name: route.name }))
      if (inTab) setTabFeedback('groups', null)
      else routesFeedback = null
    })
  })
  return el('div', { class: 'setting-row-actions' }, testBtn, deleteBtn)
}

export function renderGroupsTab(s: PluginStateSnapshot): HTMLElement {
  maybeAutoLoad(s)
  const wrap = el('div', { class: 'settings-tabpanel' })

  const refreshBtn = el('button', { type: 'button', 'data-focus': 'groups:refresh' }, tx('groups.refresh'))
  refreshBtn.disabled = P.busy || !s.configured
  refreshBtn.addEventListener('click', () => {
    setTabFeedback('groups', null)
    refreshChats()
  })

  wrap.append(
    el(
      'div',
      { class: 'setting-row' },
      el('span', { class: 'muted setting-row-text' }, tx('groups.headerHint')),
      refreshBtn
    )
  )

  for (const banner of renderStatusBanners(s)) {
    wrap.append(banner)
  }

  if (s.routes.length === 0) {
    wrap.append(el('div', { class: 'setting-row muted' }, tx('routes.empty')))
  } else {
    for (const route of s.routes) {
      const missing = isRouteMissingGroup(s, route)
      wrap.append(
        el(
          'div',
          { class: 'setting-row' },
          el(
            'div',
            { class: 'setting-row-text' },
            el(
              'span',
              { class: 'setting-row-title' },
              el('span', { class: 'mono' }, route.name),
              missing ? el('span', { class: 'badge badge-warning' }, tx('routes.groupMissing')) : null
            ),
            el('span', { class: 'muted' }, route.chatName || tx('routes.unnamedGroup'))
          ),
          renderRouteActions(route, true)
        )
      )
    }
  }

  const badDraft = hasRouteDraftError()
  const errBadge = el(
    'span',
    { id: 'groups-add-error-badge', class: 'badge badge-danger' },
    tx('settings.sectionHasError')
  )
  errBadge.hidden = !badDraft
  const summary = el(
    'summary',
    { 'data-focus': 'groups:add-toggle' },
    el('span', { class: 'summary-line' }, tx('groups.addToggle'), errBadge)
  )
  const details = el('details', { class: 'panel-details' }, summary, renderAddRouteForm(s, true)) as HTMLDetailsElement
  details.open = addRouteOpen
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return
    addRouteOpen = details.open
  })
  wrap.append(details)

  return wrap
}

/** Card layout kept for the setup guide's Groups step. */
export function renderRoutesCard(s: PluginStateSnapshot): HTMLElement {
  maybeAutoLoad(s)

  const refreshBtn = el('button', { type: 'button' }, tx('routes.refresh'))
  refreshBtn.disabled = P.busy || !s.configured
  refreshBtn.addEventListener('click', () => {
    routesFeedback = null
    refreshChats()
  })

  const card = el(
    'section',
    { class: 'card' },
    el('div', { class: 'card-header' }, el('h2', { class: 'card-title' }, tx('routes.title')), refreshBtn),
    el('div', { class: 'muted' }, tx('routes.desc'))
  )

  for (const banner of renderStatusBanners(s)) card.append(banner)

  if (s.routes.length === 0) {
    card.append(el('div', { class: 'muted' }, tx('routes.empty')))
  } else {
    const list = el('div', { class: 'history-list' })
    for (const route of s.routes) {
      const missing = isRouteMissingGroup(s, route)
      list.append(
        el(
          'div',
          { class: 'history-item' },
          el(
            'div',
            { class: 'row-between' },
            el(
              'div',
              { class: 'row' },
              el('span', { class: 'badge badge-accent mono' }, route.name),
              el('span', {}, route.chatName || tx('routes.unnamedGroup')),
              missing ? el('span', { class: 'badge badge-warning' }, tx('routes.groupMissing')) : null
            ),
            renderRouteActions(route, false)
          )
        )
      )
    }
    card.append(list)
  }

  card.append(renderAddRouteForm(s, false))

  if (routesFeedback) {
    card.append(el('div', { class: `banner ${routesFeedback.tone}` }, routesFeedback.text))
  }
  return card
}
