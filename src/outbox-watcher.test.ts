import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import { scanOutboxOnce, type OutboxScanResult } from './outbox'
import { OutboxWatcher, type WatchFn, type WatcherLike } from './outbox-watcher'
import type { DeliveryRecord } from './protocol'

let tempDirs: string[] = []
let watchers: OutboxWatcher[] = []

afterEach(async () => {
  for (const w of watchers) w.close()
  watchers = []
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true })
  }
  tempDirs = []
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-notify-watch-'))
  tempDirs.push(dir)
  return dir
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(25)
  }
  throw new Error('Timed out waiting for condition')
}

function track(w: OutboxWatcher): OutboxWatcher {
  watchers.push(w)
  return w
}

interface FakeWatch extends WatcherLike {
  dir: string
  closed: boolean
  emit: (filename: string | null) => void
  fail: (err: Error) => void
}

/** Fake fs.watch that records every instance so tests can count live watches. */
function makeFakeWatchFn(): { watchFn: WatchFn; instances: FakeWatch[]; live: () => number } {
  const instances: FakeWatch[] = []
  const watchFn: WatchFn = (dir, listener) => {
    let errorListener: ((err: Error) => void) | null = null
    const inst: FakeWatch = {
      dir,
      closed: false,
      close() {
        inst.closed = true
      },
      on(_event, l) {
        errorListener = l
        return inst
      },
      emit(filename) {
        if (!inst.closed) listener('rename', filename)
      },
      fail(err) {
        errorListener?.(err)
      }
    }
    instances.push(inst)
    return inst
  }
  return { watchFn, instances, live: () => instances.filter((i) => !i.closed).length }
}

const ok = (): OutboxScanResult => ({ processed: 0, pending: 0 })

describe('outbox watcher', () => {
  test('a real file-system event triggers a scan that sends the file', async () => {
    const dir = await makeTempDir()
    const sent: string[] = []
    const w = track(
      new OutboxWatcher({
        debounceMs: 50,
        scan: () =>
          scanOutboxOnce({
            outboxDir: dir,
            parseGraceMs: 10_000,
            dispatch: async (payload, filename): Promise<DeliveryRecord> => {
              sent.push(filename)
              return { id: filename, timestamp: Date.now(), level: payload.level, title: payload.title, source: 'outbox', status: 'sent' }
            }
          })
      })
    )
    await w.watch(dir)
    assert.equal(w.isWatching, true)
    // Atomic write: temp file (skipped by the scan) renamed into place.
    await writeFile(join(dir, '.tmp-x.json'), JSON.stringify({ level: 'normal', title: 'Hi', body: 'B' }), 'utf8')
    await rename(join(dir, '.tmp-x.json'), join(dir, 'x.json'))

    await waitFor(async () => (await readdir(join(dir, 'sent')).catch((): string[] => [])).includes('x.json'))
    assert.deepEqual(sent, ['x.json'])
  })

  test('debounces a burst of events into a single scan', async () => {
    const dir = await makeTempDir()
    const fake = makeFakeWatchFn()
    let scans = 0
    const w = track(
      new OutboxWatcher({
        debounceMs: 60,
        watchFn: fake.watchFn,
        scan: async () => {
          scans++
          return ok()
        }
      })
    )
    await w.watch(dir)
    await delay(120) // initial scan after the watch is established
    scans = 0
    for (let i = 0; i < 5; i++) {
      fake.instances[0]!.emit(`f${i}.json`)
      await delay(10)
    }
    await delay(150)
    assert.equal(scans, 1)

    // Events from sent/, failed/ and dot-files do not trigger scans.
    fake.instances[0]!.emit('sent')
    fake.instances[0]!.emit('failed/a.json.error.json')
    fake.instances[0]!.emit('.tmp-a.json')
    await delay(150)
    assert.equal(scans, 1)
  })

  test('scans are serial and each file is sent exactly once', async () => {
    const dir = await makeTempDir()
    for (const name of ['a', 'b', 'c']) {
      await writeFile(join(dir, `${name}.json`), JSON.stringify({ level: 'normal', title: name, body: 'x' }), 'utf8')
    }
    const fake = makeFakeWatchFn()
    const sent: string[] = []
    let active = 0
    let maxActive = 0
    let scans = 0
    const w = track(
      new OutboxWatcher({
        debounceMs: 10,
        watchFn: fake.watchFn,
        scan: async () => {
          scans++
          active++
          maxActive = Math.max(maxActive, active)
          try {
            return await scanOutboxOnce({
              outboxDir: dir,
              dispatch: async (payload, filename): Promise<DeliveryRecord> => {
                await delay(40)
                sent.push(filename)
                return { id: filename, timestamp: Date.now(), level: payload.level, title: payload.title, source: 'outbox', status: 'sent' }
              }
            })
          } finally {
            active--
          }
        }
      })
    )
    await w.watch(dir)
    const results = await Promise.all([
      w.scanNow(),
      w.scanNow(),
      (async () => {
        await delay(20)
        fake.instances[0]!.emit('a.json')
        return w.scanNow()
      })()
    ])
    await delay(100)
    await w.scanNow()

    assert.equal(maxActive, 1)
    assert.deepEqual([...sent].sort(), ['a.json', 'b.json', 'c.json'])
    assert.ok(results.every((r) => r.processed === 3))
    // Exactly one follow-up scan for the requests that arrived mid-scan, then it stops.
    assert.ok(scans <= 4, `unexpected scan count ${scans}`)
    assert.deepEqual((await readdir(join(dir, 'sent'))).sort(), ['a.json', 'b.json', 'c.json'])
  })

  test('keeps at most one watch across folder changes and error rebuilds', async () => {
    const dirA = await makeTempDir()
    const dirB = await makeTempDir()
    const fake = makeFakeWatchFn()
    const w = track(new OutboxWatcher({ debounceMs: 10, watchFn: fake.watchFn, scan: async () => ok() }))

    // Concurrent switches are serialized.
    await Promise.all([w.watch(dirA), w.watch(dirB), w.watch(dirA)])
    assert.equal(fake.live(), 1)
    await w.watch(dirA) // same folder: no new watch
    const countAfterSame = fake.instances.length

    for (let i = 0; i < 3; i++) {
      await w.watch(i % 2 === 0 ? dirB : dirA)
      assert.equal(fake.live(), 1)
      const current = fake.instances.find((x) => !x.closed)!
      current.fail(new Error('boom'))
      assert.equal(fake.live(), 0)
      assert.equal(w.isWatching, false)
      await w.ensureWatching()
      assert.equal(fake.live(), 1)
    }
    assert.ok(fake.instances.length > countAfterSame)

    // A removed folder is recreated and re-watched on the next fallback check.
    const dirC = join(await makeTempDir(), 'outbox')
    await w.watch(dirC)
    await rm(dirC, { recursive: true, force: true })
    await w.ensureWatching()
    assert.equal(fake.live(), 1)
    assert.equal(fake.instances.at(-1)!.dir, dirC)
    assert.deepEqual(await readdir(dirC), [])

    w.close()
    assert.equal(fake.live(), 0)
  })

  test('rescans later when a scan left half-written files in place', async () => {
    const fake = makeFakeWatchFn()
    let scans = 0
    const dir = await makeTempDir()
    const w = track(
      new OutboxWatcher({
        debounceMs: 10,
        pendingRetryMs: 50,
        watchFn: fake.watchFn,
        scan: async () => {
          scans++
          return { processed: 0, pending: scans === 1 ? 1 : 0 }
        }
      })
    )
    await w.watch(dir)
    await waitFor(() => scans >= 2, 1000)
    await delay(150)
    assert.equal(scans, 2)
  })
})
