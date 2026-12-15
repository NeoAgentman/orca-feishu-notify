import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import { cleanupOutboxArchives, normalizeRetentionDays } from './outbox-cleanup'

const DAY = 24 * 60 * 60 * 1000
let tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
  tempDirs = []
})

async function fileAged(path: string, ageDays: number, now: number): Promise<void> {
  await writeFile(path, '{}', 'utf8')
  const t = new Date(now - ageDays * DAY)
  await utimes(path, t, t)
}

async function makeOutbox(now: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-notify-cleanup-'))
  tempDirs.push(dir)
  await mkdir(join(dir, 'sent'))
  await mkdir(join(dir, 'failed'))
  // Top level: unsent reminders, including very old ones, must survive.
  await fileAged(join(dir, 'unsent-old.json'), 400, now)
  await fileAged(join(dir, 'unsent-new.json'), 0, now)
  await fileAged(join(dir, 'sent', 'old.json'), 31, now)
  await fileAged(join(dir, 'sent', 'new.json'), 29, now)
  await fileAged(join(dir, 'failed', 'old.json'), 40, now)
  // Sidecar written slightly later than its file: still removed together with it.
  await fileAged(join(dir, 'failed', 'old.json.error.json'), 10, now)
  await fileAged(join(dir, 'failed', 'new.json'), 1, now)
  await fileAged(join(dir, 'failed', 'new.json.error.json'), 1, now)
  await fileAged(join(dir, 'failed', 'orphan.json.error.json'), 60, now)
  return dir
}

describe('outbox archive cleanup', () => {
  test('normalizes the retention setting', () => {
    assert.equal(normalizeRetentionDays(undefined), 30)
    assert.equal(normalizeRetentionDays(0), 0)
    assert.equal(normalizeRetentionDays(-5), 0)
    assert.equal(normalizeRetentionDays(0.5), 1)
    assert.equal(normalizeRetentionDays(7.9), 7)
    assert.equal(normalizeRetentionDays(9999), 365)
  })

  test('deletes old sent/ and failed/ files with their error sidecars, never the top level', async () => {
    const now = Date.now()
    const dir = await makeOutbox(now)
    const result = await cleanupOutboxArchives({ outboxDir: dir, retentionDays: 30, nowFn: () => now })
    assert.equal(result.deleted, 4)
    assert.deepEqual((await readdir(join(dir, 'sent'))).sort(), ['new.json'])
    assert.deepEqual((await readdir(join(dir, 'failed'))).sort(), ['new.json', 'new.json.error.json'])
    assert.deepEqual((await readdir(dir)).sort(), ['failed', 'sent', 'unsent-new.json', 'unsent-old.json'])
  })

  test('retention 0 disables cleanup and a missing outbox is fine', async () => {
    const now = Date.now()
    const dir = await makeOutbox(now)
    assert.equal((await cleanupOutboxArchives({ outboxDir: dir, retentionDays: 0, nowFn: () => now })).deleted, 0)
    assert.equal((await readdir(join(dir, 'sent'))).length, 2)
    const missing = await cleanupOutboxArchives({ outboxDir: join(dir, 'nope'), retentionDays: 30 })
    assert.equal(missing.deleted, 0)
  })
})
