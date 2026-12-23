import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, assert, describe, test } from 'orca/testing'
import { homedir } from 'node:os'
import { expandHomeDir, renameWithRetry, scanOutboxOnce, validateReminderPayload } from './scan'
import type { DeliveryRecord, ReminderPayload } from '../shared/protocol'

const execFileAsync = promisify(execFile)

let tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true })
  }
  tempDirs = []
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-notify-outbox-'))
  tempDirs.push(dir)
  return dir
}

describe('outbox scanner and CLI helper', () => {
  test('validates reminder payloads strictly', () => {
    assert.equal(validateReminderPayload({ level: 'normal', title: 'Hi', body: 'World' }).ok, true)
    assert.equal(
      validateReminderPayload({
        level: 'phone',
        title: 'Alert',
        body: 'Now',
        url: 'https://example.com',
        dedupeKey: 'k1'
      }).ok,
      true
    )
    assert.equal(validateReminderPayload({ level: 'sms', title: 'Hi', body: 'x' }).ok, false)
    assert.equal(validateReminderPayload({ level: 'normal', title: '   ', body: 'x' }).ok, false)
    assert.equal(validateReminderPayload({ level: 'normal', title: 'Hi', body: 'x', url: 'javascript:alert(1)' }).ok, false)
    const routed = validateReminderPayload({ level: 'normal', title: 'Hi', body: 'x', to: ' Steam ' })
    assert.equal(routed.ok && routed.payload.to, 'steam')
    const blankTo = validateReminderPayload({ level: 'normal', title: 'Hi', body: 'x', to: '  ' })
    assert.equal(blankTo.ok && blankTo.payload.to, undefined)
    assert.equal(validateReminderPayload({ level: 'normal', title: 'Hi', body: 'x', to: 7 }).ok, false)
  })

  test('moves valid files to sent/ and invalid or failed files to failed/ with error sidecar', async () => {
    const dir = await makeTempDir()
    await writeFile(
      join(dir, '01-ok.json'),
      JSON.stringify({ level: 'normal', title: 'Hello', body: 'Body' }),
      'utf8'
    )
    await writeFile(join(dir, '02-bad-json.json'), '{ not valid json', 'utf8')
    await writeFile(
      join(dir, '03-bad-schema.json'),
      JSON.stringify({ level: 'invalid', title: 'Oops', body: 'x' }),
      'utf8'
    )
    await writeFile(
      join(dir, '04-partial.json'),
      JSON.stringify({ level: 'phone', title: 'Call', body: 'Urgent' }),
      'utf8'
    )
    // Dotfiles and non-json files are ignored
    await writeFile(join(dir, '.tmp-ignore.json'), '{}', 'utf8')
    await writeFile(join(dir, 'readme.txt'), 'ignore', 'utf8')

    const dispatched: ReminderPayload[] = []
    const invalidFiles: string[] = []

    const res = await scanOutboxOnce({
      outboxDir: dir,
      dispatch: async (payload): Promise<DeliveryRecord> => {
        dispatched.push(payload)
        if (payload.level === 'phone') {
          return {
            id: 'r-partial',
            timestamp: 1000,
            level: 'phone',
            title: payload.title,
            source: 'outbox',
            status: 'partial',
            messageId: 'om_1',
            error: 'quota exhausted'
          }
        }
        return {
          id: 'r-ok',
          timestamp: 1000,
          level: payload.level,
          title: payload.title,
          source: 'outbox',
          status: 'sent',
          messageId: 'om_2'
        }
      },
      onInvalidFile: (filename) => {
        invalidFiles.push(filename)
      }
    })

    assert.equal(res.processed, 4)
    assert.equal(dispatched.length, 2)
    assert.deepEqual(invalidFiles, ['02-bad-json.json', '03-bad-schema.json'])

    const sentFiles = (await readdir(join(dir, 'sent'))).sort()
    assert.deepEqual(sentFiles, ['01-ok.json'])

    const failedFiles = (await readdir(join(dir, 'failed'))).sort()
    assert.deepEqual(failedFiles, [
      '02-bad-json.json',
      '02-bad-json.json.error.json',
      '03-bad-schema.json',
      '03-bad-schema.json.error.json',
      '04-partial.json',
      '04-partial.json.error.json'
    ])

    const partialErr = JSON.parse(await readFile(join(dir, 'failed', '04-partial.json.error.json'), 'utf8')) as {
      status: string
      error: string
    }
    assert.equal(partialErr.status, 'partial')
    assert.equal(partialErr.error, 'quota exhausted')
  })

  test('bin/notify.ts writes a valid JSON file into the specified outbox', async () => {
    const dir = await makeTempDir()
    const cliPath = resolve('bin/notify.ts')
    const { stdout } = await execFileAsync(process.execPath, [
      cliPath,
      '--level',
      'urgent',
      '--title',
      'Cron Alert',
      '--body',
      'Job **nightly** finished.',
      '--url',
      'https://example.com/job/1',
      '--dedupe-key',
      'nightly-1',
      '--from',
      'Assistant',
      '--outbox',
      dir
    ])

    const writtenPath = stdout.trim()
    assert.ok(writtenPath.startsWith(dir))
    assert.ok(writtenPath.endsWith('.json'))

    const parsed = JSON.parse(await readFile(writtenPath, 'utf8')) as Record<string, string>
    assert.deepEqual(parsed, {
      level: 'urgent',
      title: 'Cron Alert',
      body: 'Job **nightly** finished.',
      url: 'https://example.com/job/1',
      dedupeKey: 'nightly-1',
      from: 'Assistant'
    })
  })

  test('bin/notify.ts --format post writes the format; card stays the default and is not written', async () => {
    const dir = await makeTempDir()
    const cliPath = resolve('bin/notify.ts')
    const run = async (...extra: string[]) => {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, '--title', 'T', '--body', 'B', '--outbox', dir, ...extra])
      return JSON.parse(await readFile(stdout.trim(), 'utf8')) as Record<string, string>
    }
    assert.equal((await run('--format', 'post', '--to', 'ci')).format, 'post')
    assert.equal((await run('--format', 'card')).format, undefined)
    assert.equal((await run()).format, undefined)
    await assert.rejects(() => run('--format', 'html'), /Invalid --format "html"/)
  })

  test('bin/notify.ts --category writes valid categories and rejects invalid ones', async () => {
    const dir = await makeTempDir()
    const cliPath = resolve('bin/notify.ts')
    const run = async (...extra: string[]) => {
      const { stdout } = await execFileAsync(process.execPath, [cliPath, '--title', 'T', '--body', 'B', '--outbox', dir, ...extra])
      return JSON.parse(await readFile(stdout.trim(), 'utf8')) as Record<string, string>
    }
    assert.equal((await run('--category', 'fault')).category, 'fault')
    assert.equal((await run('--category', 'notice')).category, 'notice')
    assert.equal((await run('--category', 'general')).category, 'general')
    assert.equal((await run()).category, undefined)
    await assert.rejects(() => run('--category', 'spam'), /Invalid --category "spam"/)
  })

  test('bin/notify.ts refuses a message over the 30 KB limit and writes nothing', async () => {
    const dir = await makeTempDir()
    const cliPath = resolve('bin/notify.ts')
    for (const format of ['post', 'card']) {
      await assert.rejects(
        () =>
          execFileAsync(process.execPath, [cliPath, '--title', 'Big', '--body', 'x'.repeat(31_000), '--format', format, '--outbox', dir]),
        /about \d+ bytes, over the limit of 30720 bytes/
      )
    }
    assert.deepEqual(await readdir(dir), [])
  })

  test('bin/notify.ts --list-routes prints the route list from the outbox', async () => {
    const dir = await makeTempDir()
    const cliPath = resolve('bin/notify.ts')
    await assert.rejects(() => execFileAsync(process.execPath, [cliPath, '--list-routes', '--outbox', dir]), /No route list/)
    await writeFile(
      join(dir, '.routes.json'),
      JSON.stringify({
        version: 1,
        updatedAt: '2026-12-16T00:00:00.000Z',
        routes: [
          { name: 'ci', group: 'Build alerts' },
          { name: 'steam', group: 'Steam group' }
        ]
      })
    )
    const { stdout } = await execFileAsync(process.execPath, [cliPath, '--list-routes', '--outbox', dir])
    assert.match(stdout, /^Routes \(updated 2026-12-16T00:00:00.000Z\):/)
    assert.match(stdout, /\n  ci     Build alerts\n  steam  Steam group\n$/)
    const json = await execFileAsync(process.execPath, [cliPath, '--list-routes', '--json', '--outbox', dir])
    assert.deepEqual(JSON.parse(json.stdout), [
      { name: 'ci', group: 'Build alerts' },
      { name: 'steam', group: 'Steam group' }
    ])
    await writeFile(join(dir, '.routes.json'), JSON.stringify({ version: 1, routes: [] }))
    const empty = await execFileAsync(process.execPath, [cliPath, '--list-routes', '--outbox', dir])
    assert.match(empty.stdout, /No routes set up/)
  })

  test('bin/notify.ts writes --to as a route name and rejects malformed names', async () => {
    const dir = await makeTempDir()
    const cliPath = resolve('bin/notify.ts')
    const base = [cliPath, '--title', 'Build done', '--body', 'ok', '--outbox', dir]
    const { stdout } = await execFileAsync(process.execPath, [...base, '--to', 'Steam'])
    const parsed = JSON.parse(await readFile(stdout.trim(), 'utf8')) as Record<string, string>
    assert.equal(parsed.to, 'steam')
    await assert.rejects(() => execFileAsync(process.execPath, [...base, '--to', 'not a route']), /--to must be a route name/)
  })

  test('half-written JSON is retried instead of being moved to failed/ at once', async () => {
    const dir = await makeTempDir()
    let now = 1_000_000
    const pendingParse = new Map<string, number>()
    const sent: string[] = []
    const invalid: string[] = []
    const scan = () =>
      scanOutboxOnce({
        outboxDir: dir,
        nowFn: () => now,
        parseGraceMs: 10_000,
        pendingParse,
        onInvalidFile: (filename) => {
          invalid.push(filename)
        },
        dispatch: async (payload, filename): Promise<DeliveryRecord> => {
          sent.push(filename)
          return { id: filename, timestamp: now, level: payload.level, title: payload.title, source: 'outbox', status: 'sent' }
        }
      })

    await writeFile(join(dir, 'slow.json'), '{"level":"normal","tit', 'utf8')
    await writeFile(join(dir, 'empty.json'), '', 'utf8')
    const first = await scan()
    assert.deepEqual(first, { processed: 0, pending: 2 })
    assert.deepEqual((await readdir(dir)).sort(), ['empty.json', 'slow.json'])

    // Writer finishes one file; the next scan sends it.
    now += 3_000
    await writeFile(join(dir, 'slow.json'), JSON.stringify({ level: 'normal', title: 'Done', body: 'x' }), 'utf8')
    const second = await scan()
    assert.deepEqual(second, { processed: 1, pending: 1 })
    assert.deepEqual(sent, ['slow.json'])
    assert.deepEqual(invalid, [])

    // Still malformed after the grace period: moved to failed/ with an error sidecar.
    now += 7_500
    const third = await scan()
    assert.deepEqual(third, { processed: 1, pending: 0 })
    assert.deepEqual(invalid, ['empty.json'])
    assert.deepEqual((await readdir(join(dir, 'failed'))).sort(), ['empty.json', 'empty.json.error.json'])
    assert.equal(pendingParse.size, 0)
  })

  test('expands ~ with either slash style', () => {
    assert.equal(expandHomeDir('~'), homedir())
    assert.equal(expandHomeDir('~/a/b'), join(homedir(), 'a/b'))
    assert.equal(expandHomeDir('~\\a\\b'), join(homedir(), 'a\\b'))
    assert.ok(expandHomeDir('  ').startsWith(homedir()))
  })

  test('retries transient rename errors (Windows file locks) and gives up on others', async () => {
    let calls = 0
    await renameWithRetry('a', 'b', async () => {
      calls++
      if (calls < 3) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    }, [1, 1, 1])
    assert.equal(calls, 3)

    calls = 0
    await assert.rejects(
      renameWithRetry('a', 'b', async () => {
        calls++
        throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      }, [1, 1, 1])
    )
    assert.equal(calls, 1)

    calls = 0
    await assert.rejects(
      renameWithRetry('a', 'b', async () => {
        calls++
        throw Object.assign(new Error('denied'), { code: 'EPERM' })
      }, [1, 1])
    )
    assert.equal(calls, 3)
  })

  test('a delivered file that cannot be archived is not sent again on the next scan', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'x.json'), JSON.stringify({ level: 'normal', title: 'X', body: 'b' }), 'utf8')
    const dispatched = new Map<string, 'sent' | 'failed'>()
    let sends = 0
    let locked = true
    const { rename } = await import('node:fs/promises')
    const scan = () =>
      scanOutboxOnce({
        outboxDir: dir,
        dispatched,
        renameFn: async (from, to) => {
          if (locked) throw Object.assign(new Error('nope'), { code: 'EXDEV' })
          await rename(from, to)
        },
        dispatch: async (payload, filename): Promise<DeliveryRecord> => {
          sends++
          return { id: filename, timestamp: 0, level: payload.level, title: payload.title, source: 'outbox', status: 'sent' }
        }
      })

    const first = await scan()
    assert.equal(first.pending, 1)
    assert.equal(sends, 1)
    assert.ok((await readdir(dir)).includes('x.json'))
    await scan()
    assert.equal(sends, 1)
    locked = false
    const third = await scan()
    assert.deepEqual(third, { processed: 1, pending: 0 })
    assert.equal(sends, 1)
    assert.deepEqual(await readdir(join(dir, 'sent')), ['x.json'])
    assert.equal(dispatched.size, 0)
  })

  test('accepts an optional format: post is kept, card is the default, anything else is invalid', () => {
    const post = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', format: 'post' })
    assert.ok(post.ok && post.payload.format === 'post')
    const card = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', format: 'card' })
    assert.ok(card.ok && card.payload.format === undefined)
    const bad = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', format: 'html' })
    assert.ok(!bad.ok && /format/.test(bad.error))
  })

  test('accepts an optional category; rejects invalid values only in strict mode', () => {
    for (const category of ['fault', 'notice', 'general']) {
      const res = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', category }, undefined, { strictCategory: true })
      assert.ok(res.ok && res.payload.category === category)
    }
    const omitted = validateReminderPayload({ level: 'normal', title: 'T', body: 'B' })
    assert.ok(omitted.ok && omitted.payload.category === undefined)
    const blank = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', category: '' })
    assert.ok(blank.ok && blank.payload.category === undefined)
    // Legacy mode ignores unknown categories just like before.
    const legacyIgnored = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', category: 'deploy' })
    assert.ok(legacyIgnored.ok && legacyIgnored.payload.category === undefined)
    // Per-sender outbox (strict mode) rejects unknown categories.
    const bad = validateReminderPayload({ level: 'normal', title: 'T', body: 'B', category: 'promo' }, undefined, { strictCategory: true })
    assert.ok(!bad.ok && /category/.test(bad.error))
  })

  test('leaves files untouched and stops when dispatch returns null', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, '01-stay.json'), JSON.stringify({ level: 'normal', title: 'Stay', body: 'x' }), 'utf8')
    await writeFile(join(dir, '02-also.json'), JSON.stringify({ level: 'normal', title: 'Also', body: 'x' }), 'utf8')
    let calls = 0
    const res = await scanOutboxOnce({
      outboxDir: dir,
      dispatch: async () => {
        calls++
        return null
      }
    })
    assert.deepEqual(res, { processed: 0, pending: 0 })
    assert.equal(calls, 1)
    assert.deepEqual((await readdir(dir)).sort(), ['01-stay.json', '02-also.json'])
  })
})
