// Watches the outbox folder (top level only) and turns file-system events into debounced,
// strictly serial outbox scans. A periodic fallback scan calls ensureWatching() so a watch
// that died (for example because the folder was deleted) is rebuilt.
import { watch as fsWatch } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import type { OutboxScanResult } from './scan'

export interface WatcherLike {
  close(): void
  on(event: 'error', listener: (err: Error) => void): unknown
}

export type WatchFn = (
  dir: string,
  listener: (eventType: string, filename: string | null) => void
) => WatcherLike

/** Non-recursive watch of a single directory. */
export const defaultWatchFn: WatchFn = (dir, listener) =>
  fsWatch(dir, { persistent: false, recursive: false }, (eventType, filename) => {
    listener(eventType, filename == null ? null : String(filename))
  })

export interface OutboxWatcherOptions {
  scan: () => Promise<OutboxScanResult>
  /** Delay (ms) used to coalesce bursts of watch events into one scan. */
  debounceMs?: number
  /** Delay (ms) before rescanning when a scan left half-written files in place. */
  pendingRetryMs?: number
  watchFn?: WatchFn
  log?: (message: string) => void
}

const EMPTY_RESULT: OutboxScanResult = { processed: 0, pending: 0 }

/** True when a watch event could concern a top-level reminder file. */
function isRelevantEvent(filename: string | null): boolean {
  if (filename === null || filename === '') return true
  const first = filename.split(/[\\/]/)[0] ?? ''
  if (first === 'sent' || first === 'failed') return false
  if (filename.includes('/') || filename.includes('\\')) return false
  return !filename.startsWith('.')
}

export class OutboxWatcher {
  private readonly scanFn: () => Promise<OutboxScanResult>
  private readonly debounceMs: number
  private readonly pendingRetryMs: number
  private readonly watchFn: WatchFn
  private readonly log: (message: string) => void

  private watcher: WatcherLike | null = null
  private watchedIno: number | null = null
  private targetDir = ''
  private opChain: Promise<void> = Promise.resolve()

  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<OutboxScanResult> | null = null
  private dirty = false
  private closed = false

  constructor(options: OutboxWatcherOptions) {
    this.scanFn = options.scan
    this.debounceMs = options.debounceMs ?? 400
    this.pendingRetryMs = options.pendingRetryMs ?? 2000
    this.watchFn = options.watchFn ?? defaultWatchFn
    this.log = options.log ?? (() => {})
  }

  get isWatching(): boolean {
    return this.watcher !== null
  }

  get directory(): string {
    return this.targetDir
  }

  /** Watch `dir` (already home-expanded). Switches away from any previous folder. */
  watch(dir: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed) return
      if (dir === this.targetDir && this.watcher) return
      this.targetDir = dir
      await this.rebuild()
    })
  }

  /** Rebuild the watch if it died, or if the folder was removed or replaced. */
  ensureWatching(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed || !this.targetDir) return
      if (this.watcher) {
        try {
          const st = await stat(this.targetDir)
          if (st.ino === this.watchedIno) return
          this.log(`[outbox] Outbox folder was replaced; re-watching ${this.targetDir}`)
        } catch {
          this.log(`[outbox] Outbox folder is missing; recreating and re-watching ${this.targetDir}`)
        }
      }
      await this.rebuild()
    })
  }

  /** Debounced scan request (used for watch events). */
  requestScan(): void {
    if (this.closed) return
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.scanNow()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  /**
   * Run a scan now. Scans never overlap: a request that arrives mid-scan marks the run dirty
   * and joins it, and exactly one follow-up scan runs after the current one finishes.
   */
  scanNow(): Promise<OutboxScanResult> {
    if (this.closed) return Promise.resolve({ ...EMPTY_RESULT })
    if (this.running) {
      this.dirty = true
      return this.running
    }
    this.running = this.runLoop().finally(() => {
      this.running = null
    })
    return this.running
  }

  /** Resolves once the scan in progress (if any) has finished. */
  async idle(): Promise<void> {
    await this.running?.catch(() => undefined)
  }

  close(): void {
    this.closed = true
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.debounceTimer = null
    this.retryTimer = null
    this.closeWatcher()
  }

  private async runLoop(): Promise<OutboxScanResult> {
    let processed = 0
    let last: OutboxScanResult = { ...EMPTY_RESULT }
    do {
      this.dirty = false
      try {
        last = await this.scanFn()
      } catch (err) {
        this.log(`[outbox] Scan failed: ${err instanceof Error ? err.message : String(err)}`)
        last = { ...EMPTY_RESULT }
      }
      processed += last.processed
    } while (this.dirty && !this.closed)

    if (last.pending > 0 && !this.closed) {
      if (this.retryTimer) clearTimeout(this.retryTimer)
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        this.requestScan()
      }, this.pendingRetryMs)
      this.retryTimer.unref?.()
    }
    return { processed, pending: last.pending }
  }

  private enqueue(op: () => Promise<void>): Promise<void> {
    const next = this.opChain.then(op).catch((err) => {
      this.log(`[outbox] Watch setup failed: ${err instanceof Error ? err.message : String(err)}`)
    })
    this.opChain = next
    return next
  }

  private closeWatcher(): void {
    const w = this.watcher
    this.watcher = null
    this.watchedIno = null
    if (w) {
      try {
        w.close()
      } catch {
        // Already closed
      }
    }
  }

  private async rebuild(): Promise<void> {
    // Always close the old watch first so at most one watch exists at any time.
    this.closeWatcher()
    const dir = this.targetDir
    await mkdir(dir, { recursive: true })
    const st = await stat(dir)
    if (this.closed || dir !== this.targetDir) return

    let created: WatcherLike
    try {
      created = this.watchFn(dir, (_eventType, filename) => {
        if (this.watcher !== created || !isRelevantEvent(filename)) return
        this.requestScan()
      })
    } catch (err) {
      this.log(`[outbox] Cannot watch ${dir}: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    created.on('error', (err) => {
      this.log(`[outbox] Watch error on ${dir}: ${err?.message ?? String(err)}; will retry on next fallback scan`)
      if (this.watcher === created) {
        this.closeWatcher()
      } else {
        try {
          created.close()
        } catch {
          // Already closed
        }
      }
    })
    this.watcher = created
    this.watchedIno = st.ino
    this.log(`[outbox] Watching outbox folder ${dir}`)
    // Pick up anything written while the folder was not being watched.
    this.requestScan()
  }
}
