import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, assert, describe, test } from 'orca/testing'
import { scanOutboxOnce, validateReminderPayload } from './outbox'
import type { DeliveryRecord, ReminderPayload } from './protocol'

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
})
