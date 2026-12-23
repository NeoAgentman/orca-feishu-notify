// Runs the legacy shared outbox and any configured per-sender outboxes inside the worker:
// watches each enabled folder (primary path), scans on a fallback timer, cleans up old archives
// once a day, and applies legacy outbox setting changes from either the sidebar or Orca's
// Settings page the same way.
import { resolve } from 'node:path'
import type { OutboxConfig, OutboxSettingsInput, SaveOutboxOutput } from '../shared/protocol'
import { parseOutboxes } from '../shared/outboxes'
import { STORAGE_KEYS } from '../store/store'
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
const LEGACY_KEY = '__legacy__'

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

type ManagedOutbox = {
  key: string
  dir: string
  resolvedDir: string
  outbox?: OutboxConfig
  watcher: OutboxWatcher
  pendingParse: Map<string, number>
  dispatchedNotArchived: Map<string, 'sent' | 'failed'>
}

function normalizeDirKey(dir: string): string {
  const full = resolve(expandHomeDir(dir))
  return process.platform === 'win32' ? full.toLowerCase() : full
}

export type OutboxServiceOptions = {
  /** False in tests that drive scans by hand. */
  enableWatch: boolean
  debounceMs?: number
  watchFn?: WatchFn
}

export class OutboxService {
  private readonly targets = new Map<string, ManagedOutbox>()
  private lastCleanupAt = 0
  private cleanupRunning = false
  private timer: ReturnType<typeof setInterval> | null = null
  private syncChain: Promise<void> = Promise.resolve()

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
  ) {}

  get isSaving(): boolean {
    return this.saving > 0
  }

  async scanNow(): Promise<OutboxScanResult> {
    await this.reconcileTargets(false)
    let processed = 0
    let pending = 0
    const active = [...this.targets.values()]
    for (const target of active) {
      const res = await target.watcher.scanNow()
      processed += res.processed
      pending += res.pending
    }
    return { processed, pending }
  }

  /** Starts (or restarts) the fallback scan; each tick also rebuilds any dead watch and cleans up. */
  restartTimer(intervalSeconds: number): void {
    this.stopTimer()
    this.timer = setInterval(() => {
      void this.reconcileTargets(this.options.enableWatch)
        .then(async () => {
          for (const target of this.targets.values()) await target.watcher.ensureWatching()
        })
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
    if (this.ctx.isDisposed()) return
    await this.reconcileTargets(this.options.enableWatch)
  }

  /** Deletes old files from sent/ and failed/ across all enabled outboxes; at most once a day unless forced. */
  async runCleanupIfDue(force = false): Promise<{ deleted: number }> {
    const { ctx } = this
    if (ctx.isDisposed() || this.cleanupRunning) return { deleted: 0 }
    const now = ctx.nowFn()
    if (!force && this.lastCleanupAt && now - this.lastCleanupAt < CLEANUP_EVERY_MS) return { deleted: 0 }
    this.cleanupRunning = true
    try {
      await this.reconcileTargets(false)
      const { retentionDays } = await ctx.readSettings()
      this.lastCleanupAt = now
      let deleted = 0
      for (const target of this.targets.values()) {
        const res = await cleanupOutboxArchives({
          outboxDir: target.dir,
          retentionDays,
          nowFn: ctx.nowFn,
          log: ctx.log
        })
        deleted += res.deleted
      }
      return { deleted }
    } catch (err) {
      ctx.log(`[cleanup] Failed: ${errorMessage(err)}`)
      return { deleted: 0 }
    } finally {
      this.cleanupRunning = false
    }
  }

  /** Applies legacy outbox setting changes now (one at a time); returns how many expired files were removed. */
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
   * Stops the timer and every watch, then waits for scans in progress. A scan sends no new file
   * once the worker is disposed, but the file it is sending is still archived, so a restart never
   * sends it again.
   */
  async close(): Promise<void> {
    this.stopTimer()
    const active = [...this.targets.values()]
    for (const target of active) target.watcher.close()
    await Promise.all(active.map((target) => target.watcher.idle()))
    this.targets.clear()
  }

  private reconcileTargets(watch: boolean): Promise<void> {
    const next = this.syncChain.then(() => this.reconcileTargetsNow(watch))
    this.syncChain = next.catch(() => undefined)
    return next
  }

  private async reconcileTargetsNow(watch: boolean): Promise<void> {
    if (this.ctx.isDisposed()) return
    const [{ outboxDir }, rawOutboxes, rawLegacyDisabled] = await Promise.all([
      this.ctx.readSettings(),
      this.ctx.orca.storage.get(STORAGE_KEYS.outboxes),
      this.ctx.orca.storage.get(STORAGE_KEYS.legacyOutboxDisabled)
    ])
    if (this.ctx.isDisposed()) return

    const desired: { key: string; dir: string; resolvedDir: string; outbox?: OutboxConfig }[] = []
    const seenDirs = new Set<string>()
    if (rawLegacyDisabled !== true) {
      const resolvedDir = normalizeDirKey(outboxDir)
      seenDirs.add(resolvedDir)
      desired.push({ key: LEGACY_KEY, dir: outboxDir, resolvedDir })
    }
    for (const outbox of parseOutboxes(rawOutboxes)) {
      if (!outbox.enabled) continue
      const resolvedDir = normalizeDirKey(outbox.dir)
      if (seenDirs.has(resolvedDir)) {
        this.ctx.log(`[outbox] Skipping outbox "${outbox.id}": directory duplicates another active outbox`)
        continue
      }
      seenDirs.add(resolvedDir)
      desired.push({ key: `outbox:${outbox.id}`, dir: outbox.dir, resolvedDir, outbox })
    }

    const desiredKeys = new Set(desired.map((d) => d.key))
    for (const [key, existing] of [...this.targets.entries()]) {
      const match = desired.find((d) => d.key === key)
      if (!desiredKeys.has(key) || !match || match.resolvedDir !== existing.resolvedDir) {
        existing.watcher.close()
        this.targets.delete(key)
      }
    }

    for (const item of desired) {
      let target = this.targets.get(item.key)
      if (!target) {
        target = this.createTarget(item)
        this.targets.set(item.key, target)
      } else {
        target.dir = item.dir
        target.outbox = item.outbox
      }
      if (watch) await target.watcher.watch(expandHomeDir(target.dir))
    }
  }

  private createTarget(item: {
    key: string
    dir: string
    resolvedDir: string
    outbox?: OutboxConfig
  }): ManagedOutbox {
    const target: ManagedOutbox = {
      ...item,
      pendingParse: new Map<string, number>(),
      dispatchedNotArchived: new Map<string, 'sent' | 'failed'>(),
      watcher: null as unknown as OutboxWatcher
    }
    target.watcher = new OutboxWatcher({
      scan: () => this.scanTarget(target),
      debounceMs: this.options.debounceMs,
      watchFn: this.options.watchFn,
      log: this.ctx.log
    })
    return target
  }

  private async scanTarget(target: ManagedOutbox): Promise<OutboxScanResult> {
    const { ctx } = this
    if (ctx.isDisposed()) return { processed: 0, pending: 0 }

    let activeOutbox: OutboxConfig | undefined
    if (target.key === LEGACY_KEY) {
      if ((await ctx.orca.storage.get(STORAGE_KEYS.legacyOutboxDisabled)) === true) {
        return { processed: 0, pending: 0 }
      }
    } else {
      const id = target.outbox?.id
      const latest = parseOutboxes(await ctx.orca.storage.get(STORAGE_KEYS.outboxes)).find((o) => o.id === id)
      if (!latest || !latest.enabled || normalizeDirKey(latest.dir) !== target.resolvedDir) {
        return { processed: 0, pending: 0 }
      }
      activeOutbox = latest
      target.outbox = latest
    }

    return scanOutboxOnce({
      outboxDir: target.dir,
      nowFn: ctx.nowFn,
      parseGraceMs: OUTBOX_PARSE_GRACE_MS,
      pendingParse: target.pendingParse,
      dispatched: target.dispatchedNotArchived,
      translate: ctx.t(),
      log: ctx.log,
      shouldStop: ctx.isDisposed,
      dispatch: async (payload) => this.deliveries.dispatchReminder(payload, 'outbox', activeOutbox),
      onInvalidFile: async (filename, error) => this.deliveries.recordInvalidFile(filename, error, activeOutbox)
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
