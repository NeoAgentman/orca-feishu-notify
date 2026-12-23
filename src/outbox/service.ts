// Runs the legacy shared outbox and any configured per-sender outboxes inside the worker:
// watches each enabled folder (primary path), scans on a fallback timer, cleans up old archives
// once a day, and applies legacy outbox setting changes from either the sidebar or Orca's
// Settings page the same way.
import type { OutboxConfig, OutboxSettingsInput, SaveOutboxOutput } from '../shared/protocol'
import { parseOutboxes } from '../shared/outboxes'
import { STORAGE_KEYS } from '../store/store'
import type { WorkerContext } from '../worker/context'
import { errorMessage } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import { cleanupOutboxArchives } from './cleanup'
import { canonicalDirKey, isSameOrNestedDir } from './dir-key'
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
  closed: boolean
  watcher: OutboxWatcher
  pendingParse: Map<string, number>
  dispatchedNotArchived: Map<string, 'sent' | 'failed'>
}

export type OutboxServiceOptions = {
  /** False in tests that drive scans by hand. */
  enableWatch: boolean
  debounceMs?: number
  watchFn?: WatchFn
}

export class OutboxService {
  private readonly targets = new Map<string, ManagedOutbox>()
  // Idle promises of removed/replaced targets so close() and re-created targets wait for them.
  private readonly closing = new Set<Promise<void>>()
  private readonly idleByDir = new Map<string, Promise<void>>()
  // Persist unarchived-delivery markers per canonical directory across off/on cycles.
  private readonly dispatchedByDir = new Map<string, Map<string, 'sent' | 'failed'>>()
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
        .catch((err) => this.ctx.log(`[outbox] Fallback scan error: ${errorMessage(err)}`))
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
    const dirUpdate = updates.find(([f]) => f === 'outboxDir')
    if (dirUpdate) {
      const targetKey = await canonicalDirKey(String(dirUpdate[1]))
      const outboxes = parseOutboxes(await ctx.orca.storage.get(STORAGE_KEYS.outboxes))
      for (const outbox of outboxes) {
        const otherKey = await canonicalDirKey(outbox.dir)
        if (otherKey === targetKey) {
          throw new Error(t('outboxes.err.dirDuplicate', { other: outbox.label || outbox.id }))
        }
        if (isSameOrNestedDir(otherKey, targetKey)) {
          throw new Error(t('outboxes.err.dirNested', { other: outbox.label || outbox.id }))
        }
      }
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
   * Stops the timer and every watch, then waits for scans in progress (including scans of
   * targets removed earlier). A scan sends no new file once the worker is disposed, but the
   * file it is sending is still archived, so a restart never sends it again.
   */
  async close(): Promise<void> {
    this.stopTimer()
    const active = [...this.targets.values()]
    for (const target of active) {
      target.closed = true
      target.watcher.close()
    }
    await Promise.all([...active.map((target) => target.watcher.idle()), ...this.closing])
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

    // Reserve ALL configured per-sender outbox dirs (enabled OR disabled) FIRST so disabling a
    // restricted outbox never hands its folder over to unrestricted legacy (fail closed).
    const desired: { key: string; dir: string; resolvedDir: string; outbox?: OutboxConfig }[] = []
    const reservedDirs: string[] = []
    for (const outbox of parseOutboxes(rawOutboxes)) {
      const resolvedDir = await canonicalDirKey(outbox.dir)
      if (reservedDirs.some((d) => isSameOrNestedDir(d, resolvedDir))) {
        this.ctx.log(`[outbox] Skipping outbox "${outbox.id}": directory duplicates or nests inside another outbox`)
        continue
      }
      reservedDirs.push(resolvedDir)
      if (outbox.enabled) {
        desired.push({ key: `outbox:${outbox.id}`, dir: outbox.dir, resolvedDir, outbox })
      }
    }
    if (rawLegacyDisabled !== true) {
      const resolvedDir = await canonicalDirKey(outboxDir)
      if (reservedDirs.some((d) => isSameOrNestedDir(d, resolvedDir))) {
        this.ctx.log('[outbox] Skipping legacy shared outbox: directory collides or nests with a per-sender outbox')
      } else {
        reservedDirs.push(resolvedDir)
        desired.push({ key: LEGACY_KEY, dir: outboxDir, resolvedDir })
      }
    }

    if (this.ctx.isDisposed()) return

    const desiredKeys = new Set(desired.map((d) => d.key))
    for (const [key, existing] of [...this.targets.entries()]) {
      const match = desired.find((d) => d.key === key)
      if (!desiredKeys.has(key) || !match || match.resolvedDir !== existing.resolvedDir) {
        existing.closed = true
        existing.watcher.close()
        this.targets.delete(key)
        const pendingIdle = existing.watcher.idle().finally(() => {
          this.closing.delete(pendingIdle)
          if (this.idleByDir.get(existing.resolvedDir) === pendingIdle) {
            this.idleByDir.delete(existing.resolvedDir)
          }
        })
        this.closing.add(pendingIdle)
        const prevIdle = this.idleByDir.get(existing.resolvedDir)
        const chainedIdle = prevIdle ? prevIdle.then(() => pendingIdle, () => pendingIdle) : pendingIdle
        this.idleByDir.set(existing.resolvedDir, chainedIdle)
      }
    }

    for (const item of desired) {
      if (this.ctx.isDisposed()) return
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
    let dispatchedNotArchived = this.dispatchedByDir.get(item.resolvedDir)
    if (!dispatchedNotArchived) {
      dispatchedNotArchived = new Map<string, 'sent' | 'failed'>()
      this.dispatchedByDir.set(item.resolvedDir, dispatchedNotArchived)
    }
    const target: ManagedOutbox = {
      ...item,
      closed: false,
      pendingParse: new Map<string, number>(),
      dispatchedNotArchived,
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
    if (ctx.isDisposed() || target.closed) return { processed: 0, pending: 0 }

    const readActiveOutbox = async (): Promise<{ valid: boolean; outbox?: OutboxConfig }> => {
      if (target.closed || ctx.isDisposed()) return { valid: false }
      if (target.key === LEGACY_KEY) {
        if ((await ctx.orca.storage.get(STORAGE_KEYS.legacyOutboxDisabled)) === true) return { valid: false }
        return { valid: true }
      }
      const id = target.outbox?.id
      const latest = parseOutboxes(await ctx.orca.storage.get(STORAGE_KEYS.outboxes)).find((o) => o.id === id)
      if (!latest || !latest.enabled || (await canonicalDirKey(latest.dir)) !== target.resolvedDir) {
        return { valid: false }
      }
      target.outbox = latest
      return { valid: true, outbox: latest }
    }

    // Wait for any retired target watching the same directory to finish archiving before scanning.
    const priorIdle = this.idleByDir.get(target.resolvedDir)
    if (priorIdle) await priorIdle.catch(() => undefined)
    if (ctx.isDisposed() || target.closed) return { processed: 0, pending: 0 }

    const initial = await readActiveOutbox()
    if (!initial.valid) return { processed: 0, pending: 0 }

    let currentOutbox = initial.outbox
    let invalidated = false

    return scanOutboxOnce({
      outboxDir: target.dir,
      nowFn: ctx.nowFn,
      parseGraceMs: OUTBOX_PARSE_GRACE_MS,
      pendingParse: target.pendingParse,
      dispatched: target.dispatchedNotArchived,
      translate: ctx.t(),
      log: ctx.log,
      strictCategory: target.key !== LEGACY_KEY,
      shouldStop: () => ctx.isDisposed() || target.closed || invalidated,
      dispatch: async (payload) => {
        // Re-read the live policy right before dispatching so edits mid-batch apply immediately.
        const fresh = await readActiveOutbox()
        if (!fresh.valid) {
          invalidated = true
          return null
        }
        currentOutbox = fresh.outbox
        return this.deliveries.dispatchReminder(payload, 'outbox', fresh.outbox)
      },
      onInvalidFile: async (filename, error) => this.deliveries.recordInvalidFile(filename, error, currentOutbox)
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
