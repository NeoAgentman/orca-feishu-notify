// Records tab: connection status line, recent Needs you replies and recent deliveries.
// Attention entries (failed/partial/rejected/fallback) stay visible; normal ones fold into one row.
import type { DeliveryRecord, PluginStateSnapshot, ReplyRecord } from '../shared/protocol'
import { deliveryDestination } from '../shared/routes'
import { el, formatTime, levelBadge, replyStatusBadge, statusBadge, tx, wsBadge } from './core'
import {
  deliverySender,
  formatDeliveryTitleForSender,
  partitionDeliveries,
  partitionReplies,
  replySender,
  type RecordSender
} from './view-state'

function senderTag(sender: RecordSender): HTMLElement {
  if (sender.kind === 'bot') {
    return el('span', { class: 'sender-tag sender-bot', title: sender.name }, sender.name)
  }
  if (sender.kind === 'test') {
    const label = tx('sender.test')
    return el('span', { class: 'sender-tag sender-muted', title: label }, label)
  }
  if (sender.kind === 'shared') {
    const label = tx('sender.sharedOutbox')
    return el('span', { class: 'sender-tag sender-muted', title: label }, label)
  }
  const label = tx('sender.unknown')
  return el('span', { class: 'sender-tag sender-unknown', title: label }, label)
}

let replyNormalOpen = false
let historyNormalOpen = false

export function renderCompactStatusStrip(s: PluginStateSnapshot): HTMLElement {
  const connBadge = s.configured
    ? el('span', { class: 'badge badge-success' }, tx('status.connected'))
    : el('span', { class: 'badge badge-warning' }, tx('status.notConnected'))

  return el(
    'div',
    { class: 'status-strip' },
    el('div', { class: 'row' }, connBadge, wsBadge(s.ws)),
    el('span', { class: 'muted' }, s.domain === 'lark' ? tx('domain.lark') : tx('domain.feishu'))
  )
}

function renderReplyRow(item: ReplyRecord): HTMLElement {
  const sender = replySender(item)
  const topRow = el(
    'div',
    { class: 'row-between' },
    el(
      'div',
      { class: 'row' },
      senderTag(sender),
      el('span', { class: 'badge badge-accent' }, `#${item.itemNumber}`),
      replyStatusBadge(item.status),
      el('span', { class: 'muted' }, tx(`reply.source.${item.source}`))
    ),
    el('span', { class: 'muted' }, formatTime(item.timestamp))
  )
  const row = el('div', { class: 'history-item' }, topRow, el('div', {}, item.answer))
  if (item.error) {
    row.append(el('div', { class: 'muted' }, item.error))
  }
  return row
}

function renderNormalFold(
  count: number,
  isOpen: boolean,
  focusKey: string,
  onToggle: (open: boolean) => void,
  list: HTMLElement
): HTMLElement {
  const details = el(
    'details',
    { class: 'records-normal-details' },
    el('summary', { 'data-focus': focusKey }, tx('records.showNormal', { n: count })),
    list
  ) as HTMLDetailsElement
  details.open = isOpen
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return
    onToggle(details.open)
  })
  return details
}

export function renderReplyHistoryCard(s: PluginStateSnapshot): HTMLElement {
  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('replies.title')),
    el('span', { class: 'muted' }, `${s.replyHistory.length} / 10`)
  )

  if (s.replyHistory.length === 0) {
    return el(
      'section',
      { class: 'card' },
      header,
      el('div', { class: 'muted' }, tx('replies.empty'))
    )
  }

  const { attention, normal } = partitionReplies(s.replyHistory)
  const card = el('section', { class: 'card' }, header)

  if (attention.length === 0) {
    card.append(el('div', { class: 'records-clean' }, tx('records.noFailures')))
  } else {
    const list = el('div', { class: 'history-list' })
    for (const item of attention) list.append(renderReplyRow(item))
    card.append(list)
  }

  if (normal.length > 0) {
    const normalList = el('div', { class: 'history-list' })
    for (const item of normal) normalList.append(renderReplyRow(item))
    card.append(
      renderNormalFold(normal.length, replyNormalOpen, 'records:reply-normal', (open) => {
        replyNormalOpen = open
      }, normalList)
    )
  }

  return card
}

/** Direct chat, a route's group, a direct-chat fallback, or a rejected route. */
function destinationBadge(item: DeliveryRecord): HTMLElement | null {
  if ((item.source === 'needs-you' && !item.route) || item.status === 'deduped') return null
  if (item.status === 'rejected') {
    return item.route
      ? el('span', { class: 'badge badge-danger dest-badge' }, tx('dest.routeRejected', { route: item.route }))
      : el('span', { class: 'badge badge-neutral dest-badge' }, tx('dest.direct'))
  }
  if (item.fallbackDenied && item.route) {
    return el('span', { class: 'badge badge-danger dest-badge' }, tx('dest.routeNoFallback', { route: item.route }))
  }
  const d = deliveryDestination(item)
  if (d.kind === 'direct') return el('span', { class: 'badge badge-neutral dest-badge' }, tx('dest.direct'))
  if (d.kind === 'group') {
    return el(
      'span',
      { class: 'badge badge-accent dest-badge' },
      tx(d.urgentDm ? 'dest.groupUrgentDm' : 'dest.group', { route: d.route, group: d.chatName })
    )
  }
  return el('span', { class: 'badge badge-warning dest-badge' }, tx('dest.fallback', { route: d.route }))
}

function renderDeliveryRow(item: DeliveryRecord): HTMLElement {
  const sender = deliverySender(item)
  const title = item.source === 'needs-you' ? formatDeliveryTitleForSender(item.title, sender) : item.title
  const topRow = el(
    'div',
    { class: 'row-between' },
    el('div', { class: 'row' }, senderTag(sender), levelBadge(item.level), statusBadge(item.status), destinationBadge(item)),
    el('span', { class: 'muted' }, `${formatTime(item.timestamp)} · ${tx(`source.${item.source}`)}`)
  )
  const row = el('div', { class: 'history-item' }, topRow, el('div', {}, title))
  if (item.downgradedFrom) {
    row.append(
      el(
        'div',
        { class: 'muted' },
        tx('history.downgraded', { from: tx(`level.${item.downgradedFrom}`), to: tx(`level.${item.level}`) })
      )
    )
  }
  if (item.fallback) {
    row.append(el('div', { class: 'muted' }, tx('dest.fallbackReason', { reason: item.fallback })))
  }
  if (item.error) {
    row.append(el('div', { class: 'muted' }, item.error))
  }
  return row
}

export function renderHistoryCard(s: PluginStateSnapshot): HTMLElement {
  const header = el(
    'div',
    { class: 'card-header' },
    el('h2', { class: 'card-title' }, tx('history.title')),
    el('span', { class: 'muted' }, `${s.history.length} / 20`)
  )

  if (s.history.length === 0) {
    return el(
      'section',
      { class: 'card' },
      header,
      el('div', { class: 'muted' }, tx('history.empty'))
    )
  }

  const { attention, normal } = partitionDeliveries(s.history)
  const card = el('section', { class: 'card' }, header)

  if (attention.length === 0) {
    card.append(el('div', { class: 'records-clean' }, tx('records.noFailures')))
  } else {
    const list = el('div', { class: 'history-list' })
    for (const item of attention) list.append(renderDeliveryRow(item))
    card.append(list)
  }

  if (normal.length > 0) {
    const normalList = el('div', { class: 'history-list' })
    for (const item of normal) normalList.append(renderDeliveryRow(item))
    card.append(
      renderNormalFold(normal.length, historyNormalOpen, 'records:history-normal', (open) => {
        historyNormalOpen = open
      }, normalList)
    )
  }

  return card
}
