// Panel -> worker request handlers (see `PluginRequests` in shared/protocol.ts).
import type { FeishuClient } from '../feishu/client'
import type { QrAuthManager } from '../feishu/qr-auth'
import { normalizeLanguageSetting } from '../i18n'
import type { NeedsYouPoller } from '../needs-you/poller'
import type { OnboardingService } from '../onboarding/service'
import { canonicalDirKey, isSameOrNestedDir } from '../outbox/dir-key'
import type { OutboxService } from '../outbox/service'
import type {
  FeishuDomain,
  ManualConfigInput,
  OutboxConfig,
  OutboxSettingsInput,
  PluginStateSnapshot,
  ReminderLevel,
  SendTestInput,
  SendTestOutput
} from '../shared/protocol'
import {
  MAX_OUTBOXES,
  MAX_OUTBOX_DIR_LENGTH,
  MAX_OUTBOX_LABEL_LENGTH,
  isValidDmMode,
  isValidOutboxId,
  isValidReminderLevel,
  normalizeAllowedRoutes,
  normalizeCategories,
  normalizeOutboxId,
  parseOutboxes,
  removeOutbox,
  upsertOutbox
} from '../shared/outboxes'
import { MAX_ROUTES, isValidRouteName, normalizeRouteName, parseRoutes, removeRoute, upsertRoute } from '../shared/routes'
import { SECRET_KEYS, STORAGE_KEYS, normalizeBotList } from '../store/store'
import type { WorkerContext } from './context'
import type { DeliveryService } from './deliveries'

export type WorkerServices = {
  ctx: WorkerContext
  buildSnapshot: () => Promise<PluginStateSnapshot>
  feishu: FeishuClient
  deliveries: DeliveryService
  outbox: OutboxService
  poller: NeedsYouPoller
  qrManager: QrAuthManager
  onboarding: OnboardingService
  disableTimers: boolean
  uiLocaleKey: string
  refreshLang: () => Promise<unknown>
  refreshTimers: () => Promise<void>
  refreshAvailableBots: () => Promise<void>
  refreshChats: () => Promise<void>
  /** Rewrites `<outbox>/.routes.json` for `notify.ts --list-routes`. */
  publishRoutes: () => Promise<void>
  syncWsConnection: (forceRestart?: boolean) => Promise<void>
  stopWs: () => void
}

function asDomain(value: unknown): FeishuDomain {
  return value === 'lark' ? 'lark' : 'feishu'
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function registerPanelHandlers(s: WorkerServices): void {
  const { ctx } = s
  const { orca } = ctx
  const handle = orca.panels.handle.bind(orca.panels)

  handle('state.get', async () => s.buildSnapshot())

  // App setup: QR registration and manual credentials
  handle('qr.start', async (input) => s.qrManager.start(asDomain(input?.domain)))
  handle('qr.cancel', async () => s.qrManager.cancel())

  handle('config.saveManual', async (input: ManualConfigInput) => {
    const appId = trimmed(input?.appId)
    const appSecretInput = trimmed(input?.appSecret)
    const recipientOpenId = trimmed(input?.recipientOpenId)
    await s.refreshLang()
    const t = ctx.t()
    if (!appId) throw new Error(t('worker.appIdRequired'))
    if (!recipientOpenId) throw new Error(t('worker.openIdRequired'))
    const existingSecret = (await orca.secrets.get(SECRET_KEYS.appSecret)) ?? ''
    if (!appSecretInput && !existingSecret) throw new Error(t('worker.secretRequired'))

    const previous = await ctx.readCredentials()
    if (appId !== previous.appId || recipientOpenId !== previous.recipientOpenId ||
        asDomain(input?.domain) !== previous.domain) await s.poller.groups.target.pause()
    await orca.secrets.set(SECRET_KEYS.appId, appId)
    if (appSecretInput) await orca.secrets.set(SECRET_KEYS.appSecret, appSecretInput)
    await orca.storage.set(STORAGE_KEYS.config, { domain: asDomain(input?.domain), recipientOpenId })
    s.feishu.clearTokenCache()
    await s.syncWsConnection(true)
    return ctx.broadcast()
  })

  handle('config.clear', async () => {
    s.qrManager.cancel()
    s.stopWs()
    await s.poller.groups.target.pause()
    await orca.secrets.delete(SECRET_KEYS.appId)
    await orca.secrets.delete(SECRET_KEYS.appSecret)
    await orca.storage.set(STORAGE_KEYS.config, { domain: 'feishu', recipientOpenId: '' })
    s.feishu.clearTokenCache()
    await s.onboarding.onConfigCleared()
    return ctx.broadcast()
  })

  // Needs you and replies
  handle('settings.setNeedsYou', async (input) => {
    const enabled = Boolean(input?.enabled)
    await orca.settings.set('needsYouEnabled', enabled)
    s.poller.lastError = undefined
    await s.refreshTimers()
    if (enabled && !s.disableTimers) void s.poller.poll()
    return ctx.broadcast()
  })

  handle('settings.setNeedsYouTarget', async (input) => {
    await s.poller.groups.target.save(input)
    s.poller.lastError = undefined
    return ctx.broadcast()
  })

  handle('settings.setSelectedBots', async (input) => {
    await s.poller.groups.selectBots(normalizeBotList(input?.bots))
    return ctx.broadcast()
  })

  handle('bots.refresh', async () => {
    await s.refreshAvailableBots()
    return ctx.broadcast()
  })

  handle('settings.setReplyEnabled', async (input) => {
    await orca.settings.set('replyEnabled', Boolean(input?.enabled))
    await s.syncWsConnection(false)
    return ctx.broadcast()
  })

  handle('ws.reconnect', async () => {
    await s.syncWsConnection(true)
    return ctx.broadcast()
  })

  // Outbox
  handle('settings.saveOutbox', async (input: OutboxSettingsInput) => {
    await s.refreshLang()
    const result = await s.outbox.saveSettings(input ?? {})
    return { state: await ctx.broadcast(), ...result }
  })
  handle('outbox.scanNow', async () => s.outbox.scanNow())
  handle('outbox.cleanupNow', async () => s.outbox.runCleanupIfDue(true))

  // Test reminders
  handle('notify.test', async (input: SendTestInput): Promise<SendTestOutput> => {
    const level: ReminderLevel = input?.level === 'urgent' || input?.level === 'phone' ? input.level : 'normal'
    await s.refreshLang()
    const t = ctx.t()
    if (level === 'phone' && input?.confirmed !== true) throw new Error(t('worker.phoneConfirm'))
    const record = await s.deliveries.dispatchReminder(
      {
        level,
        title: t(`worker.testTitle.${level}`),
        body: t('worker.testBody', { time: new Date(ctx.nowFn()).toISOString(), level })
      },
      'panel'
    )
    return { record }
  })

  // Routes: named group chats for `--to`
  handle('chats.refresh', async () => {
    await s.refreshLang()
    await s.refreshChats()
    return ctx.broadcast()
  })

  handle('routes.save', async (input) => {
    await s.refreshLang()
    const t = ctx.t()
    const name = normalizeRouteName(input?.name)
    const chatId = trimmed(input?.chatId)
    if (!isValidRouteName(name)) throw new Error(t('routes.err.name'))
    if (!chatId) throw new Error(t('routes.err.chat'))
    const routes = parseRoutes(await orca.storage.get(STORAGE_KEYS.routes))
    if (!routes.some((r) => r.name === name) && routes.length >= MAX_ROUTES) {
      throw new Error(t('routes.err.tooMany', { n: MAX_ROUTES }))
    }
    const chatName = trimmed(input?.chatName).slice(0, 200)
    await s.poller.groups.target.pause(name, chatId)
    await orca.storage.set(STORAGE_KEYS.routes, upsertRoute(routes, { name, chatId, chatName }))
    await s.publishRoutes()
    return ctx.broadcast()
  })

  handle('routes.delete', async (input) => {
    const routes = parseRoutes(await orca.storage.get(STORAGE_KEYS.routes))
    await s.poller.groups.target.pause(normalizeRouteName(input?.name))
    await orca.storage.set(STORAGE_KEYS.routes, removeRoute(routes, trimmed(input?.name)))
    await s.publishRoutes()
    return ctx.broadcast()
  })

  // Per-sender outboxes and permissions
  handle('outboxes.save', async (input: OutboxConfig) => {
    await s.refreshLang()
    const t = ctx.t()
    const id = normalizeOutboxId(input?.id)
    const dir = trimmed(input?.dir)
    if (!isValidOutboxId(id)) throw new Error(t('outboxes.err.id'))
    if (!dir) throw new Error(t('outboxes.err.dir'))
    if (dir.length > MAX_OUTBOX_DIR_LENGTH) throw new Error(t('settings.err.tooLong'))
    if (!isValidDmMode(input?.dmMode)) throw new Error(t('outboxes.err.dmMode'))
    if (!isValidReminderLevel(input?.maxLevel)) throw new Error(t('outboxes.err.maxLevel'))

    const targetKey = await canonicalDirKey(dir)
    const [{ outboxDir }, rawOutboxes] = await Promise.all([
      ctx.readSettings(),
      orca.storage.get(STORAGE_KEYS.outboxes)
    ])
    const outboxes = parseOutboxes(rawOutboxes)
    const existing = outboxes.find((o) => o.id === id)
    if (!existing && outboxes.length >= MAX_OUTBOXES) {
      throw new Error(t('outboxes.err.tooMany', { n: MAX_OUTBOXES }))
    }

    const legacyKey = await canonicalDirKey(outboxDir)
    const existingDirKey = existing ? await canonicalDirKey(existing.dir) : undefined
    const sameDirAsExisting = existingDirKey === targetKey
    // Allow updating permissions / disabling an existing outbox even if legacy outboxDir collides with it.
    if (!sameDirAsExisting) {
      if (existingDirKey && isSameOrNestedDir(legacyKey, existingDirKey)) {
        throw new Error(t('outboxes.err.deleteCollidesLegacy'))
      }
      if (targetKey === legacyKey) throw new Error(t('outboxes.err.dirSameAsLegacy'))
      if (isSameOrNestedDir(legacyKey, targetKey)) {
        throw new Error(t('outboxes.err.dirNested', { other: t('outboxes.legacyName') }))
      }
      for (const o of outboxes) {
        if (o.id === id) continue
        const otherKey = await canonicalDirKey(o.dir)
        if (otherKey === targetKey) {
          throw new Error(t('outboxes.err.dirDuplicate', { other: o.label || o.id }))
        }
        if (isSameOrNestedDir(otherKey, targetKey)) {
          throw new Error(t('outboxes.err.dirNested', { other: o.label || o.id }))
        }
      }
    }

    const label = trimmed(input?.label).slice(0, MAX_OUTBOX_LABEL_LENGTH) || id
    const entry: OutboxConfig = {
      id,
      label,
      dir,
      enabled: input?.enabled !== false,
      dmMode: input.dmMode,
      dmCategories: normalizeCategories(input?.dmCategories),
      allowedRoutes: normalizeAllowedRoutes(input?.allowedRoutes),
      maxLevel: input.maxLevel
    }
    await orca.storage.set(STORAGE_KEYS.outboxes, upsertOutbox(outboxes, entry))
    await s.outbox.syncWatch()
    await s.publishRoutes()
    if (entry.enabled && !s.disableTimers) void s.outbox.scanNow()
    return ctx.broadcast()
  })

  handle('outboxes.delete', async (input) => {
    await s.refreshLang()
    const t = ctx.t()
    const id = normalizeOutboxId(trimmed(input?.id))
    const [{ outboxDir }, rawOutboxes] = await Promise.all([
      ctx.readSettings(),
      orca.storage.get(STORAGE_KEYS.outboxes)
    ])
    const outboxes = parseOutboxes(rawOutboxes)
    const target = outboxes.find((o) => o.id === id)
    if (target) {
      const legacyKey = await canonicalDirKey(outboxDir)
      const targetKey = await canonicalDirKey(target.dir)
      if (isSameOrNestedDir(legacyKey, targetKey)) {
        throw new Error(t('outboxes.err.deleteCollidesLegacy'))
      }
    }
    await orca.storage.set(STORAGE_KEYS.outboxes, removeOutbox(outboxes, id))
    await s.outbox.syncWatch()
    await s.publishRoutes()
    return ctx.broadcast()
  })

  handle('outboxes.setLegacyEnabled', async (input) => {
    await orca.storage.set(STORAGE_KEYS.legacyOutboxDisabled, input?.enabled !== true)
    await s.outbox.syncWatch()
    await s.publishRoutes()
    return ctx.broadcast()
  })

  handle('routes.test', async (input): Promise<SendTestOutput> => {
    await s.refreshLang()
    const t = ctx.t()
    const name = normalizeRouteName(input?.name)
    const record = await s.deliveries.dispatchReminder(
      {
        level: 'normal',
        title: t('routes.testTitle', { route: name }),
        body: t('routes.testBody', { time: new Date(ctx.nowFn()).toISOString() }),
        to: name
      },
      'panel'
    )
    return { record }
  })

  // Language
  handle('settings.setLanguage', async (input) => {
    await orca.settings.set('language', normalizeLanguageSetting(input?.language))
    return ctx.broadcast()
  })

  // The panel reports Orca's UI language so `auto` can follow it (the worker cannot read it).
  handle('ui.reportLocale', async (input) => {
    const locale = trimmed(input?.locale).slice(0, 35)
    if (locale && locale !== (await orca.storage.get(s.uiLocaleKey))) {
      await orca.storage.set(s.uiLocaleKey, locale)
    }
    return ctx.broadcast()
  })

  // Switches the open panel's tab (used by `orca plugin dev request` for screenshots).
  handle('panel.selectTab', async (input) => {
    const tab = input?.tab === 'settings' ? 'settings' : 'records'
    if (!ctx.isDisposed()) orca.panels.post('panel.tab', { tab })
    return { ok: true }
  })

  // First-run setup guide
  const guide = (fn: () => Promise<void>) => async () => {
    await s.refreshLang()
    await fn()
    return ctx.broadcast()
  }
  handle('onboarding.go', async (input) => guide(() => s.onboarding.go(input?.step))())
  handle('onboarding.restart', guide(() => s.onboarding.restart()))
  handle('onboarding.skip', guide(() => s.onboarding.skip()))
  handle('onboarding.finish', guide(() => s.onboarding.finish()))
  handle('onboarding.runChecks', guide(async () => {
    await s.syncWsConnection(false)
    await s.onboarding.runChecks()
  }))
  handle('onboarding.sendVerifyCard', guide(() => s.onboarding.sendVerifyCard()))
  handle('onboarding.confirm', async (input) => guide(() => s.onboarding.confirm(input?.id, input?.value))())
  handle('onboarding.sendTest', guide(() => s.onboarding.sendTest()))
  handle('onboarding.testReceived', guide(() => s.onboarding.testReceived()))

  // Agent skill install
  handle('skill.status', async () => {
    await s.refreshAvailableBots()
    return s.onboarding.skillStatus()
  })
  handle('skill.install', async (input) => {
    await s.refreshLang()
    return s.onboarding.installSkill(input?.botId, input?.overwrite === true)
  })
  handle('skill.diff', async (input) => {
    await s.refreshLang()
    return s.onboarding.skillDiff(input?.botId)
  })
}
