// Feishu Notify trusted-worker entry. Builds the shared worker context, wires the services
// (deliveries, outbox, Needs you push and replies, QR app registration, Feishu long connection)
// and registers the panel request handlers. Runs on Node inside Orca; agent status events start
// it in the background, so the panel need not be opened.
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  ChatListState,
  OrcaBotSummary,
  PluginStateSnapshot,
  QrSessionState,
  WsStatusSnapshot
} from './shared/protocol'
import { filterAllowedRoutes, parseOutboxes } from './shared/outboxes'
import { parseRoutes, refreshRouteChatNames } from './shared/routes'
import { PLUGIN_VERSION } from './shared/version'
import { FeishuClient, maskAppId } from './feishu/client'
import { FeishuWsClient, type WebSocketLike } from './feishu/ws'
import { QrAuthManager, type FetchLike } from './feishu/qr-auth'
import { resolveLang, translator, type Lang, type Translate } from './i18n'
import { defaultExecOrca, fetchOrcaBots, type ExecOrcaFn } from './needs-you/orca-cli'
import { NeedsYouPoller } from './needs-you/poller'
import { createPresenceProbe, unknownPresence, type PresenceProbe } from './needs-you/presence'
import { NeedsYouReplyHandler } from './needs-you/reply-handler'
import { OnboardingService } from './onboarding/service'
import { defaultSkillPaths, type SkillPaths } from './onboarding/skill-install'
import { canonicalDirKey, isSameOrNestedDir } from './outbox/dir-key'
import { OutboxService } from './outbox/service'
import { buildRouteIndex, writeRouteIndex } from './outbox/route-index'
import type { WatchFn } from './outbox/watcher'
import {
  SECRET_KEYS,
  STORAGE_KEYS,
  findTrackedCard,
  markCardClosed,
  parseCardMap,
  parseHistory,
  parseReplyHistory,
  parseStoredConfig,
  resolveSelectedBots
} from './store/store'
import { errorMessage, type WorkerContext } from './worker/context'
import { DeliveryService } from './worker/deliveries'
import { registerPanelHandlers } from './worker/panel-handlers'
import { buildCredentialInfo, normalizeSettings, systemLocale } from './worker/settings'

export type WorkerTestOverrides = {
  fetchFn?: FetchLike
  createWebSocket?: (url: string) => WebSocketLike
  sleepFn?: (ms: number, signal: AbortSignal) => Promise<void>
  nowFn?: () => number
  execOrcaFn?: ExecOrcaFn
  /** Replaces the check for whether the owner is active at the computer (holds Needs you cards). */
  presenceProbe?: PresenceProbe
  disableTimers?: boolean
  /** Start the outbox file watch even when timers are disabled. */
  enableOutboxWatch?: boolean
  outboxDebounceMs?: number
  outboxWatchFn?: WatchFn
  /** Locale used in place of the machine's when resolving the `auto` language. */
  systemLocale?: string
  /** Replaces the QR code image (the screenshot demo shows a placeholder, not a real code). */
  renderQr?: (url: string) => string
  /** Run the Feishu long connection even when timers are disabled (screenshot demo). */
  startLongConnection?: boolean
  /** Write the route index (`<outbox>/.routes.json`) even when timers are disabled. */
  publishRouteIndex?: boolean
  /** Where the skill installer looks for bot homes and the plugin folder. */
  skillPaths?: Partial<SkillPaths>
  /** Copy the CLI into `<homeDir>/.feishu-notify/bin` on start even when timers are disabled. */
  syncHomeFiles?: boolean
  /** Scan the outbox once on start even when timers are disabled (sends reminders left waiting). */
  scanOnStart?: boolean
  /** Longest time `deactivate` waits for a send in progress; defaults to SHUTDOWN_WAIT_MS. */
  shutdownWaitMs?: number
}

/** Storage key for the Orca UI locale last reported by the panel (used by the `auto` language). */
const UI_LOCALE_KEY = 'feishu.uiLocale'

/**
 * How long `deactivate` waits for an outbox send or Needs you card in progress to finish and be
 * recorded, so the next start does not send it again. Bounded because Orca stops the worker anyway.
 */
const SHUTDOWN_WAIT_MS = 10_000

/** How long `deactivate` spends sending Needs you cards held while the owner was active. */
const FLUSH_HELD_WAIT_MS = 1_500

let testOverrides: WorkerTestOverrides = {}
let activeDeactivate: (() => Promise<void> | void) | null = null

/** Used by unit tests to inject mocked network, WebSocket, clock, and CLI helpers. */
export function setWorkerTestOverrides(overrides: WorkerTestOverrides): void {
  testOverrides = overrides
}

export function resetWorkerTestOverrides(): void {
  testOverrides = {}
}

export default function activate(orca: OrcaWorkerApi): void {
  // A second activate in the same process must not leave a first set of connections running,
  // and must not scan the outbox before the first one has archived the reminder it was sending.
  let previousStopped: Promise<void> = Promise.resolve()
  if (activeDeactivate) {
    const previous = activeDeactivate
    activeDeactivate = null
    previousStopped = Promise.resolve(previous()).catch(() => undefined)
  }
  const overrides = testOverrides
  const nowFn = overrides.nowFn ?? Date.now
  const execOrcaFn = overrides.execOrcaFn ?? defaultExecOrca
  const disableTimers = overrides.disableTimers ?? false
  const log = (msg: string): void => orca.log(msg)

  // Current UI language for worker-produced text; refreshed from settings and the panel locale.
  let lang: Lang = 'en'
  let t: Translate = translator(lang)
  let disposed = false
  let availableBots: OrcaBotSummary[] = []
  let chatList: ChatListState = { chats: [] }
  let activeWsKey = ''

  const ctx: WorkerContext = {
    orca,
    nowFn,
    t: () => t,
    lang: () => lang,
    log,
    isDisposed: () => disposed,
    readSettings: async () => normalizeSettings(await orca.settings.get()),
    readCredentials: async () => {
      const [rawConfig, appId, appSecret] = await Promise.all([
        orca.storage.get(STORAGE_KEYS.config),
        orca.secrets.get(SECRET_KEYS.appId),
        orca.secrets.get(SECRET_KEYS.appSecret)
      ])
      return buildCredentialInfo(rawConfig, appId, appSecret)
    },
    broadcast: async () => {
      const snapshot = await buildSnapshot()
      if (!disposed) orca.panels.post('state.changed', snapshot)
      return snapshot
    },
    notifyDesktop: async (body) => {
      try {
        await orca.host.call('notifications.show', { title: 'Feishu Notify', body })
      } catch {
        // Notifications are best-effort and must never break delivery flow
      }
    }
  }

  async function refreshLang(): Promise<Lang> {
    const [{ language }, uiLocale] = await Promise.all([ctx.readSettings(), orca.storage.get(UI_LOCALE_KEY)])
    const next = resolveLang(
      language,
      typeof uiLocale === 'string' ? uiLocale : undefined,
      overrides.systemLocale ?? systemLocale()
    )
    if (next !== lang) {
      lang = next
      t = translator(lang)
    }
    return lang
  }

  async function readSelectedBots(): Promise<string[]> {
    const [storedRaw, settings] = await Promise.all([orca.storage.get(STORAGE_KEYS.selectedBots), ctx.readSettings()])
    const resolved = resolveSelectedBots(storedRaw, settings.needsYouBotName)
    // One-time migration of the legacy `needsYouBotName` setting into `feishu.selectedBots`.
    if (!Array.isArray(storedRaw)) await orca.storage.set(STORAGE_KEYS.selectedBots, resolved)
    return resolved
  }

  async function refreshAvailableBots(): Promise<void> {
    if (disableTimers && !overrides.execOrcaFn) return
    try {
      availableBots = await fetchOrcaBots(execOrcaFn)
    } catch (err) {
      log(`[bots] Failed to list Orca bots: ${errorMessage(err)}`)
    }
  }

  /**
   * Mirrors route names and group names (no chat ids) to `<outbox>/.routes.json` for
   * `notify.ts --list-routes`. Off in tests unless asked for, so tests never touch the home folder.
   */
  const routeIndexEnabled = !disableTimers || overrides.publishRouteIndex === true
  // Writes run one at a time, each reading the routes afresh, so an older write never lands last.
  let routeIndexChain: Promise<void> = Promise.resolve()
  function publishRoutes(): Promise<void> {
    if (!routeIndexEnabled) return Promise.resolve()
    routeIndexChain = routeIndexChain.then(async () => {
      if (disposed) return
      try {
        const [{ outboxDir }, rawRoutes, rawOutboxes, rawLegacyDisabled] = await Promise.all([
          ctx.readSettings(),
          orca.storage.get(STORAGE_KEYS.routes),
          orca.storage.get(STORAGE_KEYS.outboxes),
          orca.storage.get(STORAGE_KEYS.legacyOutboxDisabled)
        ])
        const routes = parseRoutes(rawRoutes)
        const now = nowFn()
        const reservedDirs: string[] = []
        for (const outbox of parseOutboxes(rawOutboxes)) {
          const key = await canonicalDirKey(outbox.dir)
          if (reservedDirs.some((d) => isSameOrNestedDir(d, key))) continue
          reservedDirs.push(key)
          if (!outbox.enabled) continue
          try {
            await writeRouteIndex(outbox.dir, buildRouteIndex(filterAllowedRoutes(routes, outbox), now))
          } catch (err) {
            log(`[routes] Cannot write the route list for outbox "${outbox.id}": ${errorMessage(err)}`)
          }
        }
        if (rawLegacyDisabled !== true) {
          const legacyKey = await canonicalDirKey(outboxDir)
          if (!reservedDirs.some((d) => isSameOrNestedDir(d, legacyKey))) {
            try {
              await writeRouteIndex(outboxDir, buildRouteIndex(routes, now))
            } catch (err) {
              log(`[routes] Cannot write the route list for the CLI: ${errorMessage(err)}`)
            }
          }
        }
      } catch (err) {
        log(`[routes] Cannot write the route list for the CLI: ${errorMessage(err)}`)
      }
    })
    return routeIndexChain
  }

  /** Reloads the bot's group chats for the routes card and refreshes stored group names. */
  async function refreshChats(): Promise<void> {
    const { creds } = await ctx.readCredentials()
    if (!creds) {
      chatList = { chats: [], error: t('worker.notConfigured') }
      return
    }
    const res = await feishu.listChats(creds)
    if (!res.ok) {
      chatList = { chats: [], error: res.error, ...(res.missingScope ? { missingScope: true } : {}) }
      log(`[routes] Failed to list group chats${res.missingScope ? ' (missing im:chat:readonly)' : ''}`)
      return
    }
    chatList = { chats: res.chats, loadedAt: nowFn() }
    const routes = parseRoutes(await orca.storage.get(STORAGE_KEYS.routes))
    const refreshed = refreshRouteChatNames(routes, res.chats)
    if (JSON.stringify(refreshed) !== JSON.stringify(routes)) {
      await orca.storage.set(STORAGE_KEYS.routes, refreshed)
      await publishRoutes()
    }
  }

  const feishu = new FeishuClient({ fetchFn: overrides.fetchFn, nowFn, getTranslate: ctx.t })
  const deliveries = new DeliveryService(ctx, feishu)
  // Tests without timers never run the real macOS checks unless they pass their own probe.
  const presenceProbe = overrides.presenceProbe ?? (disableTimers ? unknownPresence : createPresenceProbe())
  const poller = new NeedsYouPoller(ctx, feishu, deliveries, execOrcaFn, readSelectedBots, presenceProbe)
  const outbox = new OutboxService(ctx, deliveries, {
    enableWatch: !disableTimers || overrides.enableOutboxWatch === true,
    debounceMs: overrides.outboxDebounceMs,
    watchFn: overrides.outboxWatchFn
  })

  const replyHandler = new NeedsYouReplyHandler({
    getRecipientOpenId: async () => (await ctx.readCredentials()).recipientOpenId,
    getSelectedBots: readSelectedBots,
    findTrackedCard: async (messageId) =>
      findTrackedCard(parseCardMap(await orca.storage.get(STORAGE_KEYS.cardMap)), messageId),
    markCardReplied: async (messageId) => {
      const existing = parseCardMap(await orca.storage.get(STORAGE_KEYS.cardMap))
      if (!findTrackedCard(existing, messageId)) return
      await orca.storage.set(STORAGE_KEYS.cardMap, markCardClosed(existing, messageId, 'replied', nowFn()))
    },
    updateCard: async (messageId, card) => {
      const { creds } = await ctx.readCredentials()
      if (!creds) return { ok: false, error: 'Not configured' }
      return feishu.updateCard(creds, messageId, card)
    },
    recordReply: (record) => deliveries.appendReply(record),
    execOrca: execOrcaFn,
    getTranslate: ctx.t,
    nowFn,
    log
  })

  const onboarding: OnboardingService = new OnboardingService(
    ctx,
    feishu,
    deliveries,
    { ...defaultSkillPaths(import.meta.url), ...overrides.skillPaths },
    (): WsStatusSnapshot => wsClient.getStatus(),
    () => availableBots
  )

  const wsClient: FeishuWsClient = new FeishuWsClient({
    fetchFn: overrides.fetchFn,
    createWebSocket: overrides.createWebSocket,
    nowFn,
    log,
    // The setup verifier sees events first; it only consumes clicks on its own verification card.
    onEvent: async (envelope) =>
      (await onboarding.verifier.handleEvent(envelope)) ??
      (await poller.groups.handle(envelope)) ?? replyHandler.handleEvent(envelope),
    onStatusChange: () => {
      void ctx.broadcast()
    }
  })

  /** Starts, restarts or stops the Feishu long connection to match settings and credentials. */
  async function syncWsConnection(forceRestart = false): Promise<void> {
    if (disposed || (disableTimers && !overrides.startLongConnection)) return
    const [settings, { creds }] = await Promise.all([ctx.readSettings(), ctx.readCredentials()])
    // The worker may have been stopped while settings were read; never reconnect after that.
    if (disposed) return
    if (!settings.replyEnabled || !creds) {
      activeWsKey = ''
      wsClient.stop(settings.replyEnabled ? 'disconnected' : 'disabled')
      return
    }
    const nextKey = `${creds.domain}:${creds.appId}:${creds.appSecret}`
    if (!forceRestart && nextKey === activeWsKey) return
    activeWsKey = nextKey
    wsClient.start({ appId: creds.appId, appSecret: creds.appSecret, domain: creds.domain })
  }

  const qrManager = new QrAuthManager({
    fetchFn: overrides.fetchFn,
    renderQr: overrides.renderQr,
    getTranslate: ctx.t,
    sleepFn: overrides.sleepFn,
    nowFn,
    log,
    onStateChange: (qrState: QrSessionState) => {
      if (!disposed) orca.panels.post('qr.changed', qrState)
    },
    onSuccess: async (result) => {
      await poller.groups.target.pause()
      await orca.secrets.set(SECRET_KEYS.appId, result.appId)
      await orca.secrets.set(SECRET_KEYS.appSecret, result.appSecret)
      const existing = parseStoredConfig(await orca.storage.get(STORAGE_KEYS.config))
      await orca.storage.set(STORAGE_KEYS.config, {
        domain: result.domain,
        recipientOpenId: result.recipientOpenId ?? existing.recipientOpenId
      })
      feishu.clearTokenCache()
      await syncWsConnection(true)
      await ctx.broadcast()
      await ctx.notifyDesktop(t('worker.qrConnected'))
    }
  })

  async function buildSnapshot(): Promise<PluginStateSnapshot> {
    await refreshLang()
    const [credInfo, settings, selectedBots, rawHistory, rawReplyHistory, rawRoutes, rawOutboxes, rawLegacyDisabled] =
      await Promise.all([
        ctx.readCredentials(),
        ctx.readSettings(),
        readSelectedBots(),
        orca.storage.get(STORAGE_KEYS.history),
        orca.storage.get(STORAGE_KEYS.replyHistory),
        orca.storage.get(STORAGE_KEYS.routes),
        orca.storage.get(STORAGE_KEYS.outboxes),
        orca.storage.get(STORAGE_KEYS.legacyOutboxDisabled)
      ])
    const { group } = await poller.groups.target.read(credInfo.creds)
    const problem = group?.paused ? t('group.paused') : poller.lastError ?? await poller.groups.problem()
    return {
      version: PLUGIN_VERSION,
      configured: Boolean(credInfo.creds),
      hasAppSecret: credInfo.hasAppSecret,
      appIdMasked: maskAppId(credInfo.appId),
      ...(credInfo.appId ? { appId: credInfo.appId } : {}),
      domain: credInfo.domain,
      recipientOpenId: credInfo.recipientOpenId,
      outboxDir: settings.outboxDir,
      scanIntervalSeconds: settings.scanIntervalSeconds,
      retentionDays: settings.retentionDays,
      language: settings.language,
      lang,
      needsYouEnabled: settings.needsYouEnabled,
      selectedBots,
      availableBots: [...availableBots],
      ...(group ? { needsYouGroup: { route: group.route, chatId: group.chatId, paused: group.paused } } : {}),
      ...(problem ? { needsYouLastError: problem } : {}),
      replyEnabled: settings.replyEnabled,
      ws: wsClient.getStatus(),
      qr: qrManager.getState(),
      history: parseHistory(rawHistory),
      replyHistory: parseReplyHistory(rawReplyHistory),
      onboarding: await onboarding.snapshot(Boolean(credInfo.creds), settings.replyEnabled),
      routes: parseRoutes(rawRoutes),
      outboxes: parseOutboxes(rawOutboxes),
      legacyOutboxEnabled: rawLegacyDisabled !== true,
      chatList: { ...chatList, chats: [...chatList.chats] }
    }
  }

  /** Re-reads timer settings: fallback outbox scan and Needs you polling. */
  async function refreshTimers(): Promise<void> {
    outbox.stopTimer()
    poller.stopTimer()
    if (disableTimers || disposed) return
    const settings = await ctx.readSettings()
    if (disposed) return
    outbox.restartTimer(settings.scanIntervalSeconds)
    if (settings.needsYouEnabled) poller.restartTimer(settings.needsYouIntervalSeconds)
  }

  registerPanelHandlers({
    ctx,
    buildSnapshot,
    feishu,
    deliveries,
    outbox,
    poller,
    qrManager,
    onboarding,
    disableTimers,
    uiLocaleKey: UI_LOCALE_KEY,
    refreshLang,
    refreshTimers,
    refreshAvailableBots,
    refreshChats,
    publishRoutes,
    syncWsConnection,
    stopWs: () => {
      activeWsKey = ''
      wsClient.stop('disconnected')
    }
  })

  log(`Feishu Notify worker activated (v${PLUGIN_VERSION})`)

  void refreshLang()
  void outbox.applySettings()
  void publishRoutes()
  // Off in tests unless asked for, so tests never write into the real home folder.
  if (!disableTimers || overrides.syncHomeFiles === true) void onboarding.syncOnStart()

  // Orca starts a plugin worker only for a command, a subscribed event or a panel request, and
  // stops it again when idle. This subscription exists only so that agent activity starts the
  // worker (outbox, Feishu long connection, Needs you polling) without the panel being opened.
  // The event itself is ignored: it is not read, logged or stored.
  const wakeSub = orca.events.on('agent.status.changed', () => {})

  // Fires for edits on Orca's Settings page as well as our own writes; applySettings only acts on
  // values that differ from what was last applied, so the sidebar's save is not repeated.
  const settingsSub = orca.settings.onDidChange(() => {
    void Promise.all([
      refreshTimers(),
      syncWsConnection(false),
      outbox.syncWatch(),
      refreshLang(),
      publishRoutes(),
      outbox.isSaving ? undefined : outbox.applySettings()
    ]).then(() => ctx.broadcast())
  })

  void previousStopped.then(async () => {
    if (disposed) return
    if (!disableTimers) {
      await Promise.all([refreshTimers(), syncWsConnection(false), refreshAvailableBots(), outbox.syncWatch()])
      await outbox.scanNow()
      await outbox.runCleanupIfDue(true)
    } else {
      await outbox.syncWatch()
      if (overrides.scanOnStart) await outbox.scanNow()
    }
  })

  const shutdownWaitMs = overrides.shutdownWaitMs ?? SHUTDOWN_WAIT_MS
  activeDeactivate = async () => {
    // Orca gives deactivate about 2 seconds: send held Needs you cards first, within part of it.
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      poller.flushHeld().catch(() => {}),
      new Promise<void>((resolve) => {
        flushTimer = setTimeout(resolve, FLUSH_HELD_WAIT_MS)
        flushTimer.unref?.()
      })
    ])
    clearTimeout(flushTimer)
    disposed = true
    poller.stopTimer()
    wsClient.stop('disconnected')
    qrManager.dispose()
    settingsSub.dispose()
    wakeSub.dispose()
    // Let a send in progress finish and be archived or recorded; nothing new starts now.
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, shutdownWaitMs)
      timer.unref?.()
    })
    await Promise.race([Promise.all([outbox.close(), poller.idle()]), timeout])
    clearTimeout(timer)
  }
}

export async function deactivate(): Promise<void> {
  if (activeDeactivate) {
    const fn = activeDeactivate
    activeDeactivate = null
    await fn()
  }
}
