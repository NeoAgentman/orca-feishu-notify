// Orca trusted-worker entry for Feishu Notify v0.2.
import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  DeliveryRecord,
  DeliverySource,
  FeishuDomain,
  ManualConfigInput,
  OrcaBotSummary,
  OutboxSettingsInput,
  PluginStateSnapshot,
  QrSessionState,
  ReminderLevel,
  ReminderPayload,
  ReplyRecord,
  SaveOutboxOutput,
  SendTestInput,
  SendTestOutput
} from './protocol'
import { FeishuClient, maskAppId, type FeishuCredentials } from './feishu-client'
import { FeishuWsClient, type WebSocketLike } from './feishu-ws'
import { QrAuthManager, type FetchLike } from './qr-auth'
import { DEFAULT_OUTBOX_DIR, expandHomeDir, scanOutboxOnce, type OutboxScanResult } from './outbox'
import { OutboxWatcher, type WatchFn } from './outbox-watcher'
import { cleanupOutboxArchives, normalizeRetentionDays } from './outbox-cleanup'
import {
  normalizeLanguageSetting,
  resolveLang,
  translator,
  type Lang,
  type LanguageSetting,
  type Translate
} from './i18n'
import {
  buildNeedsYouCard,
  buildNeedsYouDedupeKey,
  needsYouTitle,
  defaultExecOrca,
  fetchItemDetail,
  fetchNeedsYouItems,
  fetchOrcaBots,
  type ExecOrcaFn
} from './needs-you'
import { NeedsYouReplyHandler } from './reply-handler'
import {
  OUTBOX_FIELDS,
  RETENTION_DAYS_RANGE,
  SCAN_INTERVAL_RANGE,
  checkOutboxDir,
  checkRetentionDays,
  checkScanInterval,
  type OutboxField,
  type SettingCheck
} from './settings-input'
import {
  SECRET_KEYS,
  STORAGE_KEYS,
  appendHistory,
  appendReplyHistory,
  findTrackedCard,
  isDeduped,
  markDeduped,
  normalizeBotList,
  parseCardMap,
  parseDedupeMap,
  parseHistory,
  parseReplyHistory,
  parseStoredConfig,
  resolveSelectedBots,
  upsertTrackedCard
} from './store'

export interface WorkerTestOverrides {
  fetchFn?: FetchLike
  createWebSocket?: (url: string) => WebSocketLike
  sleepFn?: (ms: number, signal: AbortSignal) => Promise<void>
  nowFn?: () => number
  execOrcaFn?: ExecOrcaFn
  disableTimers?: boolean
  /** Start the outbox file watch even when timers are disabled. */
  enableOutboxWatch?: boolean
  outboxDebounceMs?: number
  outboxWatchFn?: WatchFn
  /** Locale used in place of the machine's when resolving the `auto` language. */
  systemLocale?: string
}

export const DEFAULT_SCAN_INTERVAL_SECONDS = 60
/** A file that still fails JSON parsing after this long is moved to failed/. */
const OUTBOX_PARSE_GRACE_MS = 10_000
const CLEANUP_EVERY_MS = 24 * 60 * 60 * 1000
/** Storage key for the Orca UI locale last reported by the panel (used by the `auto` language). */
const UI_LOCALE_KEY = 'feishu.uiLocale'

/** Best-effort system locale: POSIX env vars, then the JS runtime's default locale. */
function systemLocale(): string {
  const env = typeof process !== 'undefined' ? process.env : {}
  const fromEnv = env.LC_ALL || env.LC_MESSAGES || env.LANG
  if (fromEnv && fromEnv !== 'C' && fromEnv !== 'POSIX') return fromEnv
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return ''
  }
}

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
  const fetchFn = testOverrides.fetchFn
  const createWebSocket = testOverrides.createWebSocket
  const sleepFn = testOverrides.sleepFn
  const nowFn = testOverrides.nowFn ?? Date.now
  const execOrcaFn = testOverrides.execOrcaFn ?? defaultExecOrca
  const disableTimers = testOverrides.disableTimers ?? false
  const enableOutboxWatch = !disableTimers || testOverrides.enableOutboxWatch === true

  // Current UI language for worker-produced text; refreshed from settings and the panel locale.
  let lang: Lang = 'en'
  let t: Translate = translator(lang)
  const getTranslate = (): Translate => t

  const feishu = new FeishuClient({ fetchFn, nowFn, getTranslate })

  let outboxTimer: ReturnType<typeof setInterval> | null = null
  let needsYouTimer: ReturnType<typeof setInterval> | null = null
  const pendingParse = new Map<string, number>()
  const dispatchedNotArchived = new Map<string, 'sent' | 'failed'>()
  let pendingParseDir = ''
  let lastCleanupAt = 0
  let cleanupRunning = false
  let needsYouPolling = false
  let needsYouLastError: string | undefined
  let availableBots: OrcaBotSummary[] = []
  let activeWsKey = ''
  let disposed = false

  async function readCredentials(): Promise<{
    creds: FeishuCredentials | null
    appId: string
    hasAppSecret: boolean
    domain: FeishuDomain
    recipientOpenId: string
  }> {
    const [rawConfig, appIdRaw, appSecretRaw] = await Promise.all([
      orca.storage.get(STORAGE_KEYS.config),
      orca.secrets.get(SECRET_KEYS.appId),
      orca.secrets.get(SECRET_KEYS.appSecret)
    ])
    const stored = parseStoredConfig(rawConfig)
    const appId = (appIdRaw ?? '').trim()
    const appSecret = (appSecretRaw ?? '').trim()
    const hasAppSecret = appSecret.length > 0

    const creds =
      appId && hasAppSecret && stored.recipientOpenId
        ? {
            appId,
            appSecret,
            recipientOpenId: stored.recipientOpenId,
            domain: stored.domain
          }
        : null

    return {
      creds,
      appId,
      hasAppSecret,
      domain: stored.domain,
      recipientOpenId: stored.recipientOpenId
    }
  }

  async function readSettings(): Promise<{
    outboxDir: string
    scanIntervalSeconds: number
    retentionDays: number
    needsYouEnabled: boolean
    needsYouBotName: string
    needsYouIntervalSeconds: number
    replyEnabled: boolean
    language: LanguageSetting
  }> {
    const all = await orca.settings.get()
    const language = normalizeLanguageSetting(all.language)
    const outboxDir =
      typeof all.outboxDir === 'string' && all.outboxDir.trim()
        ? all.outboxDir.trim()
        : DEFAULT_OUTBOX_DIR
    const scanIntervalSeconds =
      typeof all.scanIntervalSeconds === 'number' && all.scanIntervalSeconds >= SCAN_INTERVAL_RANGE.min
        ? Math.min(SCAN_INTERVAL_RANGE.max, Math.floor(all.scanIntervalSeconds))
        : DEFAULT_SCAN_INTERVAL_SECONDS
    const retentionDays = normalizeRetentionDays(all.retentionDays)
    const needsYouEnabled = all.needsYouEnabled === true
    const needsYouBotName =
      typeof all.needsYouBotName === 'string' && all.needsYouBotName.trim()
        ? all.needsYouBotName.trim()
        : ''
    const needsYouIntervalSeconds =
      typeof all.needsYouIntervalSeconds === 'number' && all.needsYouIntervalSeconds >= 10
        ? Math.floor(all.needsYouIntervalSeconds)
        : 30
    const replyEnabled = all.replyEnabled !== false

    return {
      outboxDir,
      scanIntervalSeconds,
      retentionDays,
      needsYouEnabled,
      needsYouBotName,
      needsYouIntervalSeconds,
      replyEnabled,
      language
    }
  }

  async function refreshLang(): Promise<Lang> {
    const [{ language }, uiLocale] = await Promise.all([readSettings(), orca.storage.get(UI_LOCALE_KEY)])
    const next = resolveLang(
      language,
      typeof uiLocale === 'string' ? uiLocale : undefined,
      testOverrides.systemLocale ?? systemLocale()
    )
    if (next !== lang) {
      lang = next
      t = translator(lang)
    }
    return lang
  }

  async function readSelectedBots(): Promise<string[]> {
    const [storedRaw, settings] = await Promise.all([
      orca.storage.get(STORAGE_KEYS.selectedBots),
      readSettings()
    ])
    const resolved = resolveSelectedBots(storedRaw, settings.needsYouBotName)
    // Persist one-time migration from legacy `needsYouBotName` setting into `feishu.selectedBots`
    if (!Array.isArray(storedRaw)) {
      await orca.storage.set(STORAGE_KEYS.selectedBots, resolved)
    }
    return resolved
  }

  async function refreshAvailableBots(): Promise<void> {
    if (disableTimers && !testOverrides.execOrcaFn) return
    try {
      availableBots = await fetchOrcaBots(execOrcaFn)
    } catch (err) {
      orca.log(`[bots] Failed to list Orca bots: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function buildSnapshot(): Promise<PluginStateSnapshot> {
    await refreshLang()
    const [credInfo, settings, selectedBots, rawHistory, rawReplyHistory] = await Promise.all([
      readCredentials(),
      readSettings(),
      readSelectedBots(),
      orca.storage.get(STORAGE_KEYS.history),
      orca.storage.get(STORAGE_KEYS.replyHistory)
    ])
    return {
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
      needsYouBotName: settings.needsYouBotName,
      selectedBots,
      availableBots: [...availableBots],
      ...(needsYouLastError ? { needsYouLastError } : {}),
      replyEnabled: settings.replyEnabled,
      ws: wsClient.getStatus(),
      qr: qrManager.getState(),
      history: parseHistory(rawHistory),
      replyHistory: parseReplyHistory(rawReplyHistory)
    }
  }

  async function broadcastState(): Promise<PluginStateSnapshot> {
    const snapshot = await buildSnapshot()
    if (!disposed) {
      orca.panels.post('state.changed', snapshot)
    }
    return snapshot
  }

  async function appendRecord(record: DeliveryRecord): Promise<void> {
    const current = parseHistory(await orca.storage.get(STORAGE_KEYS.history))
    const updated = appendHistory(current, record)
    await orca.storage.set(STORAGE_KEYS.history, updated)
  }

  async function appendReply(record: ReplyRecord): Promise<void> {
    const current = parseReplyHistory(await orca.storage.get(STORAGE_KEYS.replyHistory))
    const updated = appendReplyHistory(current, record)
    await orca.storage.set(STORAGE_KEYS.replyHistory, updated)
    await broadcastState()
  }

  async function notifyDesktop(body: string): Promise<void> {
    try {
      await orca.host.call('notifications.show', {
        title: 'Feishu Notify',
        body
      })
    } catch {
      // Notifications are best-effort and must never break delivery flow
    }
  }

  const replyHandler = new NeedsYouReplyHandler({
    getRecipientOpenId: async () => (await readCredentials()).recipientOpenId,
    getSelectedBots: readSelectedBots,
    findTrackedCard: async (messageId) => {
      const map = parseCardMap(await orca.storage.get(STORAGE_KEYS.cardMap))
      return findTrackedCard(map, messageId)
    },
    updateCard: async (messageId, card) => {
      const { creds } = await readCredentials()
      if (!creds) return { ok: false, error: 'Not configured' }
      return feishu.updateCard(creds, messageId, card)
    },
    recordReply: appendReply,
    execOrca: execOrcaFn,
    getTranslate,
    nowFn,
    log: (msg) => orca.log(msg)
  })

  const wsClient = new FeishuWsClient({
    fetchFn,
    createWebSocket,
    nowFn,
    log: (msg) => orca.log(msg),
    onEvent: async (envelope) => replyHandler.handleEvent(envelope),
    onStatusChange: () => {
      void broadcastState()
    }
  })

  async function syncWsConnection(forceRestart = false): Promise<void> {
    if (disposed || disableTimers) return
    const [settings, credInfo] = await Promise.all([readSettings(), readCredentials()])
    if (!settings.replyEnabled) {
      activeWsKey = ''
      wsClient.stop('disabled')
      return
    }
    if (!credInfo.creds) {
      activeWsKey = ''
      wsClient.stop('disconnected')
      return
    }
    const nextKey = `${credInfo.creds.domain}:${credInfo.creds.appId}:${credInfo.creds.appSecret}`
    if (!forceRestart && nextKey === activeWsKey) {
      return
    }
    activeWsKey = nextKey
    wsClient.start({
      appId: credInfo.creds.appId,
      appSecret: credInfo.creds.appSecret,
      domain: credInfo.creds.domain
    })
  }

  async function dispatchReminder(
    payload: ReminderPayload,
    source: DeliverySource
  ): Promise<DeliveryRecord> {
    const now = nowFn()
    const id = randomUUID()

    if (payload.dedupeKey) {
      const dedupeMap = parseDedupeMap(await orca.storage.get(STORAGE_KEYS.dedupe))
      if (isDeduped(dedupeMap, payload.dedupeKey, now)) {
        const record: DeliveryRecord = {
          id,
          timestamp: now,
          level: payload.level,
          title: payload.title,
          source,
          status: 'deduped',
          dedupeKey: payload.dedupeKey,
          error: t('worker.deduped')
        }
        await appendRecord(record)
        await broadcastState()
        return record
      }
    }

    const { creds } = await readCredentials()
    if (!creds) {
      const record: DeliveryRecord = {
        id,
        timestamp: now,
        level: payload.level,
        title: payload.title,
        source,
        status: 'failed',
        error: t('worker.notConfigured'),
        ...(payload.dedupeKey ? { dedupeKey: payload.dedupeKey } : {})
      }
      await appendRecord(record)
      await broadcastState()
      return record
    }

    const result = await feishu.sendReminder(creds, payload)
    const record: DeliveryRecord = {
      id,
      timestamp: now,
      level: payload.level,
      title: payload.title,
      source,
      status: result.status,
      ...(result.messageId ? { messageId: result.messageId } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(payload.dedupeKey ? { dedupeKey: payload.dedupeKey } : {})
    }

    if (payload.dedupeKey && (result.status === 'sent' || result.status === 'partial')) {
      const dedupeMap = parseDedupeMap(await orca.storage.get(STORAGE_KEYS.dedupe))
      await orca.storage.set(STORAGE_KEYS.dedupe, markDeduped(dedupeMap, payload.dedupeKey, now))
    }

    await appendRecord(record)
    await broadcastState()

    if (result.status === 'partial' || result.status === 'failed') {
      orca.log(`[${source}] ${payload.level} "${payload.title}" -> ${result.status}: ${result.error ?? ''}`)
      await notifyDesktop(result.error ?? t('worker.reminderFailed', { title: payload.title }))
    } else {
      orca.log(`[${source}] ${payload.level} "${payload.title}" -> sent (${result.messageId ?? ''})`)
    }

    return record
  }

  const qrManager = new QrAuthManager({
    fetchFn,
    getTranslate,
    sleepFn,
    nowFn,
    log: (msg) => orca.log(msg),
    onStateChange: (qrState: QrSessionState) => {
      if (!disposed) {
        orca.panels.post('qr.changed', qrState)
      }
    },
    onSuccess: async (result) => {
      await orca.secrets.set(SECRET_KEYS.appId, result.appId)
      await orca.secrets.set(SECRET_KEYS.appSecret, result.appSecret)

      const existing = parseStoredConfig(await orca.storage.get(STORAGE_KEYS.config))
      await orca.storage.set(STORAGE_KEYS.config, {
        domain: result.domain,
        recipientOpenId: result.recipientOpenId ?? existing.recipientOpenId
      })
      feishu.clearTokenCache()
      await syncWsConnection(true)
      await broadcastState()
      await notifyDesktop(t('worker.qrConnected'))
    }
  })

  async function scanOutboxSerial(): Promise<OutboxScanResult> {
    if (disposed) return { processed: 0, pending: 0 }
    const { outboxDir } = await readSettings()
    const resolvedDir = expandHomeDir(outboxDir)
    if (resolvedDir !== pendingParseDir) {
      pendingParse.clear()
      dispatchedNotArchived.clear()
      pendingParseDir = resolvedDir
    }
    return scanOutboxOnce({
      outboxDir,
      nowFn,
      parseGraceMs: OUTBOX_PARSE_GRACE_MS,
      pendingParse,
      dispatched: dispatchedNotArchived,
      translate: t,
      log: (msg) => orca.log(msg),
      dispatch: async (payload) => dispatchReminder(payload, 'outbox'),
      onInvalidFile: async (filename, error) => {
        const record: DeliveryRecord = {
          id: randomUUID(),
          timestamp: nowFn(),
          level: 'normal',
          title: t('worker.invalidFile', { file: filename }),
          source: 'outbox',
          status: 'failed',
          error
        }
        await appendRecord(record)
        await broadcastState()
        orca.log(`[outbox] Invalid file ${filename}: ${error}`)
      }
    })
  }

  // All outbox scans (watch events, fallback timer, panel button) go through this watcher,
  // which debounces events and guarantees scans never run concurrently.
  const outboxWatcher = new OutboxWatcher({
    scan: scanOutboxSerial,
    debounceMs: testOverrides.outboxDebounceMs,
    watchFn: testOverrides.outboxWatchFn,
    log: (msg) => orca.log(msg)
  })

  function runOutboxScan(): Promise<OutboxScanResult> {
    return outboxWatcher.scanNow()
  }

  /** Deletes old files from sent/ and failed/; runs at most once a day unless forced. */
  async function runCleanupIfDue(force = false): Promise<{ deleted: number }> {
    if (disposed || cleanupRunning) return { deleted: 0 }
    const now = nowFn()
    if (!force && lastCleanupAt && now - lastCleanupAt < CLEANUP_EVERY_MS) return { deleted: 0 }
    cleanupRunning = true
    try {
      const { outboxDir, retentionDays } = await readSettings()
      lastCleanupAt = now
      return await cleanupOutboxArchives({ outboxDir, retentionDays, nowFn, log: (msg) => orca.log(msg) })
    } catch (err) {
      orca.log(`[cleanup] Failed: ${err instanceof Error ? err.message : String(err)}`)
      return { deleted: 0 }
    } finally {
      cleanupRunning = false
    }
  }

  async function syncOutboxWatch(): Promise<void> {
    if (disposed || !enableOutboxWatch) return
    const { outboxDir } = await readSettings()
    await outboxWatcher.watch(expandHomeDir(outboxDir))
  }

  async function runNeedsYouPoll(): Promise<void> {
    if (needsYouPolling || disposed) return
    needsYouPolling = true
    try {
      const [{ needsYouEnabled }, selectedBots, { creds }] = await Promise.all([
        readSettings(),
        readSelectedBots(),
        readCredentials()
      ])
      if (!needsYouEnabled || selectedBots.length === 0 || !creds) return

      needsYouLastError = undefined
      for (const botName of selectedBots) {
        let items
        try {
          items = await fetchNeedsYouItems(botName, execOrcaFn)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          needsYouLastError = `${botName}: ${msg}`
          orca.log(`[needs-you] Poll error for ${botName}: ${msg}`)
          await broadcastState()
          continue
        }

        for (const listItem of items) {
          let detail = null
          if (typeof listItem.number === 'number' && listItem.number > 0) {
            try {
              detail = await fetchItemDetail(listItem.number, execOrcaFn)
            } catch (err) {
              orca.log(
                `[needs-you] item show #${listItem.number} failed: ${err instanceof Error ? err.message : String(err)}`
              )
            }
          }
          const item = detail?.item ?? listItem
          const pendingAsks = detail?.pendingAsks ?? []
          const dedupeKey = buildNeedsYouDedupeKey(botName, item, pendingAsks)

          const dedupeMap = parseDedupeMap(await orca.storage.get(STORAGE_KEYS.dedupe))
          if (isDeduped(dedupeMap, dedupeKey, nowFn())) continue

          const card = buildNeedsYouCard(botName, item, pendingAsks, t)
          const title = needsYouTitle(botName, item, t)
          const result = await feishu.sendCard(creds, card)
          const now = nowFn()

          const record: DeliveryRecord = {
            id: randomUUID(),
            timestamp: now,
            level: 'normal',
            title,
            source: 'needs-you',
            status: result.status,
            ...(result.messageId ? { messageId: result.messageId } : {}),
            ...(result.error ? { error: result.error } : {}),
            dedupeKey
          }

          if (result.status === 'sent' && result.messageId) {
            await orca.storage.set(STORAGE_KEYS.dedupe, markDeduped(dedupeMap, dedupeKey, now))
            if (typeof item.number === 'number' && item.number > 0) {
              const existingMap = parseCardMap(await orca.storage.get(STORAGE_KEYS.cardMap))
              await orca.storage.set(
                STORAGE_KEYS.cardMap,
                upsertTrackedCard(existingMap, {
                  messageId: result.messageId,
                  itemNumber: item.number,
                  botName,
                  title: item.title,
                  askEventIds: pendingAsks.map((a) => a.askEventId),
                  createdAt: now
                })
              )
            }
            orca.log(`[needs-you] Sent interactive card for ${botName} #${item.number ?? '?'} (${result.messageId})`)
          } else {
            orca.log(`[needs-you] Failed to send card for ${botName} #${item.number ?? '?'}: ${result.error ?? ''}`)
          }

          await appendRecord(record)
          await broadcastState()
        }
      }
    } catch (err) {
      needsYouLastError = err instanceof Error ? err.message : String(err)
      orca.log(`[needs-you] Poll error: ${needsYouLastError}`)
      await broadcastState()
    } finally {
      needsYouPolling = false
    }
  }

  async function refreshTimers(): Promise<void> {
    if (outboxTimer) {
      clearInterval(outboxTimer)
      outboxTimer = null
    }
    if (needsYouTimer) {
      clearInterval(needsYouTimer)
      needsYouTimer = null
    }
    if (disableTimers || disposed) return

    const settings = await readSettings()
    // Fallback scan: the file watch is the primary path. Each tick also rebuilds a dead watch.
    outboxTimer = setInterval(() => {
      void outboxWatcher
        .ensureWatching()
        .then(() => runOutboxScan())
        .then(() => runCleanupIfDue())
    }, settings.scanIntervalSeconds * 1000)
    outboxTimer.unref?.()

    if (settings.needsYouEnabled) {
      needsYouTimer = setInterval(() => {
        void runNeedsYouPoll()
      }, settings.needsYouIntervalSeconds * 1000)
      needsYouTimer.unref?.()
    }
  }

  const FIELD_LABEL_KEYS = {
    outboxDir: 'settings.outboxDir',
    scanIntervalSeconds: 'settings.scanInterval',
    retentionDays: 'settings.retentionDays'
  } as const
  const FIELD_CHECKS: Record<OutboxField, (raw: unknown) => SettingCheck<string | number>> = {
    outboxDir: checkOutboxDir,
    scanIntervalSeconds: checkScanInterval,
    retentionDays: checkRetentionDays
  }

  // Last applied outbox settings, so changes from the sidebar and from Orca's Settings page
  // take effect the same way (re-watch, re-time, clean up now).
  let appliedOutbox: { outboxDir: string; scanIntervalSeconds: number; retentionDays: number } | null = null

  let outboxSaving = 0
  let applyChain: Promise<unknown> = Promise.resolve()

  /** Applies outbox setting changes now (one at a time); returns how many expired files were removed. */
  function applyOutboxSettings(): Promise<{ changed: OutboxField[]; deleted: number }> {
    const run = applyChain.then(applyOutboxSettingsNow, applyOutboxSettingsNow)
    applyChain = run.catch(() => undefined)
    return run
  }

  async function applyOutboxSettingsNow(): Promise<{ changed: OutboxField[]; deleted: number }> {
    if (disposed) return { changed: [], deleted: 0 }
    const { outboxDir, scanIntervalSeconds, retentionDays } = await readSettings()
    const next = { outboxDir, scanIntervalSeconds, retentionDays }
    const prev = appliedOutbox
    appliedOutbox = next
    if (!prev) return { changed: [], deleted: 0 }
    const changed = OUTBOX_FIELDS.filter((f) => prev[f] !== next[f])
    if (changed.length === 0) return { changed, deleted: 0 }
    if (changed.includes('scanIntervalSeconds')) await refreshTimers()
    if (changed.includes('outboxDir')) {
      await syncOutboxWatch()
      void runOutboxScan()
    }
    let deleted = 0
    if (changed.includes('outboxDir') || changed.includes('retentionDays')) {
      deleted = (await runCleanupIfDue(true)).deleted
    }
    return { changed, deleted }
  }

  /** Validates every given field first (nothing is saved if one is invalid), then saves and applies. */
  async function saveOutboxSettings(input: OutboxSettingsInput): Promise<SaveOutboxOutput> {
    await refreshLang()
    if (!appliedOutbox) await applyOutboxSettings()
    const updates: [OutboxField, string | number][] = []
    for (const field of OUTBOX_FIELDS) {
      if (!(field in input)) continue
      const res = FIELD_CHECKS[field](input[field])
      if (!res.ok) {
        const error = t(res.key, res.params)
        throw new Error(
          field === 'outboxDir' && res.key === 'worker.outboxRequired'
            ? error
            : t('settings.err.field', {
                field: t(FIELD_LABEL_KEYS[field], field === 'outboxDir' ? undefined : rangeOf(field)),
                error
              })
        )
      }
      updates.push([field, res.value])
    }
    // While saving, the settings listener leaves applying to this call so the result it
    // reports (what changed, how many files were cleaned up) is complete.
    outboxSaving++
    try {
      const current = await orca.settings.get()
      for (const [field, value] of updates) {
        if (current[field] !== value) await orca.settings.set(field, value)
      }
      const { changed, deleted } = await applyOutboxSettings()
      return { state: await broadcastState(), changed, deleted }
    } finally {
      outboxSaving--
    }
  }

  function rangeOf(field: 'scanIntervalSeconds' | 'retentionDays'): { min: number; max: number } {
    return field === 'scanIntervalSeconds' ? { ...SCAN_INTERVAL_RANGE } : { ...RETENTION_DAYS_RANGE }
  }

  // Register panel <-> worker RPC handlers
  orca.panels.handle('state.get', async () => buildSnapshot())

  orca.panels.handle('qr.start', async (input) => {
    const domain: FeishuDomain = input?.domain === 'lark' ? 'lark' : 'feishu'
    return qrManager.start(domain)
  })

  orca.panels.handle('qr.cancel', async () => qrManager.cancel())

  orca.panels.handle('config.saveManual', async (input: ManualConfigInput) => {
    const appId = typeof input?.appId === 'string' ? input.appId.trim() : ''
    const appSecretInput = typeof input?.appSecret === 'string' ? input.appSecret.trim() : ''
    const recipientOpenId =
      typeof input?.recipientOpenId === 'string' ? input.recipientOpenId.trim() : ''
    const domain: FeishuDomain = input?.domain === 'lark' ? 'lark' : 'feishu'

    await refreshLang()
    if (!appId) throw new Error(t('worker.appIdRequired'))
    if (!recipientOpenId) throw new Error(t('worker.openIdRequired'))

    const existingSecret = (await orca.secrets.get(SECRET_KEYS.appSecret)) ?? ''
    if (!appSecretInput && !existingSecret) {
      throw new Error(t('worker.secretRequired'))
    }

    await orca.secrets.set(SECRET_KEYS.appId, appId)
    if (appSecretInput) {
      await orca.secrets.set(SECRET_KEYS.appSecret, appSecretInput)
    }
    await orca.storage.set(STORAGE_KEYS.config, {
      domain,
      recipientOpenId
    })
    feishu.clearTokenCache()
    await syncWsConnection(true)
    return broadcastState()
  })

  orca.panels.handle('config.clear', async () => {
    qrManager.cancel()
    activeWsKey = ''
    wsClient.stop('disconnected')
    await orca.secrets.delete(SECRET_KEYS.appId)
    await orca.secrets.delete(SECRET_KEYS.appSecret)
    await orca.storage.set(STORAGE_KEYS.config, {
      domain: 'feishu',
      recipientOpenId: ''
    })
    feishu.clearTokenCache()
    return broadcastState()
  })

  orca.panels.handle('settings.setNeedsYou', async (input) => {
    const enabled = Boolean(input?.enabled)
    await orca.settings.set('needsYouEnabled', enabled)
    needsYouLastError = undefined
    await refreshTimers()
    if (enabled && !disableTimers) {
      void runNeedsYouPoll()
    }
    return broadcastState()
  })

  orca.panels.handle('settings.setSelectedBots', async (input) => {
    const next = normalizeBotList(input?.bots)
    await orca.storage.set(STORAGE_KEYS.selectedBots, next)
    return broadcastState()
  })

  orca.panels.handle('settings.setOutboxDir', async (input) => {
    const { state } = await saveOutboxSettings({ outboxDir: input?.outboxDir ?? '' })
    return state
  })

  orca.panels.handle('settings.saveOutbox', async (input: OutboxSettingsInput) => saveOutboxSettings(input ?? {}))

  orca.panels.handle('bots.refresh', async () => {
    await refreshAvailableBots()
    return broadcastState()
  })

  orca.panels.handle('settings.setReplyEnabled', async (input) => {
    const enabled = Boolean(input?.enabled)
    await orca.settings.set('replyEnabled', enabled)
    await syncWsConnection(false)
    return broadcastState()
  })

  orca.panels.handle('ws.reconnect', async () => {
    await syncWsConnection(true)
    return broadcastState()
  })

  orca.panels.handle('notify.test', async (input: SendTestInput): Promise<SendTestOutput> => {
    const level: ReminderLevel =
      input?.level === 'urgent' || input?.level === 'phone' ? input.level : 'normal'
    await refreshLang()
    if (level === 'phone' && input?.confirmed !== true) {
      throw new Error(t('worker.phoneConfirm'))
    }

    const record = await dispatchReminder(
      {
        level,
        title: t(`worker.testTitle.${level}`),
        body: t('worker.testBody', { time: new Date(nowFn()).toISOString(), level })
      },
      'panel'
    )
    return { record }
  })

  orca.panels.handle('outbox.scanNow', async () => runOutboxScan())

  orca.panels.handle('outbox.cleanupNow', async () => runCleanupIfDue(true))

  orca.panels.handle('settings.setLanguage', async (input) => {
    const language = normalizeLanguageSetting(input?.language)
    await orca.settings.set('language', language)
    return broadcastState()
  })

  // The panel reports Orca's UI language so `auto` can follow it (the worker cannot read it).
  orca.panels.handle('ui.reportLocale', async (input) => {
    const locale = typeof input?.locale === 'string' ? input.locale.trim().slice(0, 35) : ''
    if (locale && locale !== (await orca.storage.get(UI_LOCALE_KEY))) {
      await orca.storage.set(UI_LOCALE_KEY, locale)
    }
    return broadcastState()
  })

  orca.panels.handle('panel.selectTab', async (input) => {
    const tab = input?.tab === 'settings' ? 'settings' : 'records'
    if (!disposed) {
      orca.panels.post('panel.tab', { tab })
    }
    return { ok: true }
  })

  orca.log('Feishu Notify worker activated (v0.2.0)')

  void refreshLang()
  void applyOutboxSettings()

  // Fires for edits on Orca's Settings page as well as our own writes; applyOutboxSettings only
  // acts on values that differ from what was last applied, so the sidebar's save is not repeated.
  const settingsSub = orca.settings.onDidChange(() => {
    void Promise.all([
      refreshTimers(),
      syncWsConnection(false),
      syncOutboxWatch(),
      refreshLang(),
      outboxSaving > 0 ? undefined : applyOutboxSettings()
    ]).then(() => broadcastState())
  })

  if (!disableTimers) {
    void Promise.all([
      refreshTimers(),
      syncWsConnection(false),
      refreshAvailableBots(),
      syncOutboxWatch()
    ]).then(async () => {
      await runOutboxScan()
      await runCleanupIfDue(true)
    })
  } else if (enableOutboxWatch) {
    void syncOutboxWatch()
  }

  activeDeactivate = () => {
    disposed = true
    if (outboxTimer) {
      clearInterval(outboxTimer)
      outboxTimer = null
    }
    if (needsYouTimer) {
      clearInterval(needsYouTimer)
      needsYouTimer = null
    }
    outboxWatcher.close()
    wsClient.stop('disconnected')
    qrManager.dispose()
    settingsSub.dispose()
  }
}

export async function deactivate(): Promise<void> {
  if (activeDeactivate) {
    const fn = activeDeactivate
    activeDeactivate = null
    await fn()
  }
}
