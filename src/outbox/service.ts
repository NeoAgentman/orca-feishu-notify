// Runs the outbox inside the worker: watches the folder (primary path), scans it on a fallback
// timer, cleans up old archives once a day, and applies outbox setting changes from either the
// sidebar or Orca's Settings page the same way.
import type { OutboxSettingsInput, SaveOutboxOutput } from '../shared/protocol'
import type { WorkerContext } from '../worker/context'
import { errorMessage } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import { cleanupOutboxArchives } from './cleanup'
import { expandHomeDir, scanOutboxOnce, type OutboxScanResult } from './scan'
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
import { OutboxWatcher, type WatchFn } from './watcher'

/** A file that still fails JSON parsing after this long is moved to failed/. */
const OUTBOX_PARSE_GRACE_MS = 10_000
const CLEANUP_EVERY_MS = 24 * 60 * 60 * 1000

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

type AppliedOutbox = { outboxDir: string; scanIntervalSeconds: number; retentionDays: number }

export type OutboxServiceOptions = {
  /** False in tests that drive scans by hand. */
  enableWatch: boolean
  debounceMs?: number
  watchFn?: WatchFn
}

export class OutboxService {
  private readonly watcher: OutboxWatcher
  private readonly pendingParse = new Map<string, number>()
  private readonly dispatchedNotArchived = new Map<string, 'sent' | 'failed'>()
  private pendingParseDir = ''
  private lastCleanupAt = 0
  private cleanupRunning = false
  private timer: ReturnType<typeof setInterval> | null = null

  // Last applied outbox settings, so changes from the sidebar and from Orca's Settings page
  // take effect the same way (re-watch, re-time, clean up now).
  private applied: AppliedOutbox | null = null
  private applyChain: Promise<unknown> = Promise.resolve()
  /** While > 0, a sidebar save is applying the change itself (see `saveSettings`). */
  private saving = 0

  constructor(
    private readonly ctx: WorkerContext,
    private readonly deliveries: DeliveryService,
    private readonly options: OutboxServiceOptions
  ) {
    // All scans (watch events, fallback timer, panel button) go through the watcher, which
    // debounces events and guarantees scans never run concurrently.
    this.watcher = new OutboxWatcher({
      scan: () => this.scanSerial(),
      debounceMs: options.debounceMs,
      watchFn: options.watchFn,
      log: ctx.log
    })
  }

  get isSaving(): boolean {
    return this.saving > 0
  }

  scanNow(): Promise<OutboxScanResult> {
    return this.watcher.scanNow()
  }

  /** Starts (or restarts) the fallback scan; each tick also rebuilds a dead watch and cleans up. */
  restartTimer(intervalSeconds: number): void {
    this.stopTimer()
    this.timer = setInterval(() => {
      void this.watcher
        .ensureWatching()
        .then(() => this.scanNow())
        .then(() => this.runCleanupIfDue())
    }, intervalSeconds * 1000)
    this.timer.unref?.()
  }

  stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  async syncWatch(): Promise<void> {
    if (this.ctx.isDisposed() || !this.options.enableWatch) return
    const { outboxDir } = await this.ctx.readSettings()
    await this.watcher.watch(expandHomeDir(outboxDir))
  }

  /** Deletes old files from sent/ and failed/; runs at most once a day unless forced. */
  async runCleanupIfDue(force = false): Promise<{ deleted: number }> {
    const { ctx } = this
    if (ctx.isDisposed() || this.cleanupRunning) return { deleted: 0 }
    const now = ctx.nowFn()
    if (!force && this.lastCleanupAt && now - this.lastCleanupAt < CLEANUP_EVERY_MS) return { deleted: 0 }
    this.cleanupRunning = true
    try {
      const { outboxDir, retentionDays } = await ctx.readSettings()
      this.lastCleanupAt = now
      return await cleanupOutboxArchives({ outboxDir, retentionDays, nowFn: ctx.nowFn, log: ctx.log })
    } catch (err) {
      ctx.log(`[cleanup] Failed: ${errorMessage(err)}`)
      return { deleted: 0 }
    } finally {
      this.cleanupRunning = false
    }
  }

  /** Applies outbox setting changes now (one at a time); returns how many expired files were removed. */
  applySettings(): Promise<{ changed: OutboxField[]; deleted: number }> {
    const run = this.applyChain.then(
      () => this.applySettingsNow(),
      () => this.applySettingsNow()
    )
    this.applyChain = run.catch(() => undefined)
    return run
  }

  /** Validates every given field first (nothing is saved if one is invalid), then saves and applies. */
  async saveSettings(input: OutboxSettingsInput): Promise<Omit<SaveOutboxOutput, 'state'>> {
    const { ctx } = this
    const t = ctx.t()
    if (!this.applied) await this.applySettings()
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
    this.saving++
    try {
      const current = await ctx.orca.settings.get()
      for (const [field, value] of updates) {
        if (current[field] !== value) await ctx.orca.settings.set(field, value)
      }
      return await this.applySettings()
    } finally {
      this.saving--
    }
  }

  /**
   * Stops the timer and the watch, then waits for the scan in progress. That scan sends no new
   * file once the worker is disposed, but the file it is sending is still archived, so a restart
   * never sends it again.
   */
  async close(): Promise<void> {
    this.stopTimer()
    this.watcher.close()
    await this.watcher.idle()
  }

  private async scanSerial(): Promise<OutboxScanResult> {
    const { ctx } = this
    if (ctx.isDisposed()) return { processed: 0, pending: 0 }
    const { outboxDir } = await ctx.readSettings()
    const resolvedDir = expandHomeDir(outboxDir)
    if (resolvedDir !== this.pendingParseDir) {
      this.pendingParse.clear()
      this.dispatchedNotArchived.clear()
      this.pendingParseDir = resolvedDir
    }
    return scanOutboxOnce({
      outboxDir,
      nowFn: ctx.nowFn,
      parseGraceMs: OUTBOX_PARSE_GRACE_MS,
      pendingParse: this.pendingParse,
      dispatched: this.dispatchedNotArchived,
      translate: ctx.t(),
      log: ctx.log,
      shouldStop: ctx.isDisposed,
      dispatch: async (payload) => this.deliveries.dispatchReminder(payload, 'outbox'),
      onInvalidFile: async (filename, error) => this.deliveries.recordInvalidFile(filename, error)
    })
  }

  private async applySettingsNow(): Promise<{ changed: OutboxField[]; deleted: number }> {
    if (this.ctx.isDisposed()) return { changed: [], deleted: 0 }
    const { outboxDir, scanIntervalSeconds, retentionDays } = await this.ctx.readSettings()
    const next = { outboxDir, scanIntervalSeconds, retentionDays }
    const prev = this.applied
    this.applied = next
    if (!prev) return { changed: [], deleted: 0 }
    const changed = OUTBOX_FIELDS.filter((f) => prev[f] !== next[f])
    if (changed.length === 0) return { changed, deleted: 0 }
    if (changed.includes('scanIntervalSeconds') && this.timer) this.restartTimer(scanIntervalSeconds)
    if (changed.includes('outboxDir')) {
      await this.syncWatch()
      void this.scanNow()
    }
    let deleted = 0
    if (changed.includes('outboxDir') || changed.includes('retentionDays')) {
      deleted = (await this.runCleanupIfDue(true)).deleted
    }
    return { changed, deleted }
  }
}

function rangeOf(field: 'scanIntervalSeconds' | 'retentionDays'): { min: number; max: number } {
  return field === 'scanIntervalSeconds' ? { ...SCAN_INTERVAL_RANGE } : { ...RETENTION_DAYS_RANGE }
}
