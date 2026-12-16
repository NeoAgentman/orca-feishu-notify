// Settings tab card for reminder routes: load the bot's group list, add a route by picking a
// group, send a test reminder through a route, and delete routes.
import type { PluginStateSnapshot } from '../shared/protocol'
import { isValidRouteName, normalizeRouteName } from '../shared/routes'
import { P, el, formatTime, openExternalUrl, runAction, setState, tx, type Feedback } from './core'
import { consoleUrl } from './setup'

let draftName = ''
let draftChatId = ''
let routesFeedback: Feedback | null = null
/** The group list is loaded once per panel session when the card is first shown. */
let autoLoaded = false

function refreshChats(): void {
  void runAction(async () => {
    setState(await orca.plugin.request('chats.refresh'))
  })
}

export function renderRoutesCard(s: PluginStateSnapshot): HTMLElement {
  if (!autoLoaded && s.configured && !s.chatList.loadedAt && !s.chatList.error && !P.busy) {
    autoLoaded = true
    queueMicrotask(refreshChats)
  }
  const { chats } = s.chatList
  const loaded = Boolean(s.chatList.loadedAt)

  const refreshBtn = el('button', {}, tx('routes.refresh'))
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

  if (s.chatList.missingScope) {
    const openBtn = el('button', {}, tx('routes.openPermissions'))
    openBtn.addEventListener('click', () => openExternalUrl(consoleUrl(s, 'auth')))
    card.append(
      el('div', { class: 'banner warning' }, el('div', {}, tx('routes.missingScope')), el('div', { class: 'row' }, openBtn))
    )
  } else if (s.chatList.error) {
    card.append(el('div', { class: 'banner error' }, s.chatList.error))
  } else if (loaded) {
    card.append(
      el(
        'div',
        { class: 'muted' },
        chats.length > 0
          ? tx('routes.loaded', { n: chats.length, time: formatTime(s.chatList.loadedAt ?? 0) })
          : tx('routes.noGroups')
      )
    )
  }

  // Existing routes
  if (s.routes.length === 0) {
    card.append(el('div', { class: 'muted' }, tx('routes.empty')))
  } else {
    const list = el('div', { class: 'history-list' })
    for (const route of s.routes) {
      const missing = loaded && !chats.some((c) => c.chatId === route.chatId)
      const testBtn = el('button', {}, tx('routes.test'))
      testBtn.disabled = P.busy
      testBtn.addEventListener('click', () => {
        void runAction(async () => {
          const { record } = await orca.plugin.request('routes.test', { name: route.name })
          routesFeedback =
            record.status === 'sent' && !record.fallback
              ? { tone: 'success', text: tx('routes.testSent', { route: route.name }) }
              : { tone: record.status === 'failed' ? 'error' : 'warning', text: record.fallback ?? record.error ?? '' }
          setState(await orca.plugin.request('state.get'))
        })
      })
      const deleteBtn = el('button', { class: 'danger' }, tx('routes.delete'))
      deleteBtn.disabled = P.busy
      deleteBtn.addEventListener('click', () => {
        void runAction(async () => {
          setState(await orca.plugin.request('routes.delete', { name: route.name }))
          routesFeedback = null
        })
      })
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
            el('div', { class: 'row' }, testBtn, deleteBtn)
          )
        )
      )
    }
    card.append(list)
  }

  // Add a route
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

  const select = el('select', { 'aria-label': tx('routes.group') })
  select.append(el('option', { value: '' }, chats.length > 0 ? tx('routes.pickGroup') : tx('routes.noGroupsShort')))
  for (const chat of chats) select.append(el('option', { value: chat.chatId }, chat.name || chat.chatId))
  if (!chats.some((c) => c.chatId === draftChatId)) draftChatId = ''
  select.value = draftChatId
  select.disabled = P.busy || chats.length === 0

  const addBtn = el('button', { class: 'primary' }, tx('routes.add'))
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
      routesFeedback = { tone: 'success', text: tx('routes.saved', { route: name }) }
    })
  })

  card.append(
    el(
      'div',
      { class: 'field' },
      el('label', {}, tx('routes.addTitle')),
      el('div', { class: 'row' }, nameInput, select, addBtn),
      nameError,
      el('div', { class: 'muted' }, tx('routes.usage'))
    )
  )
  refreshControls()

  if (routesFeedback) {
    card.append(el('div', { class: `banner ${routesFeedback.tone}` }, routesFeedback.text))
  }
  return card
}
