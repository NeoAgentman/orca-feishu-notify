import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { ROUTE_INDEX_FILE, buildRouteIndex, writeRouteIndex } from './route-index'

describe('route index', () => {
  test('lists route and group names but never chat ids', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fn-route-index-'))
    try {
      const index = buildRouteIndex([{ name: 'steam', chatId: 'oc_demo_steam', chatName: 'Steam group' }], 0)
      assert.deepEqual(index, {
        version: 1,
        updatedAt: '1970-01-01T00:00:00.000Z',
        routes: [{ name: 'steam', group: 'Steam group' }]
      })
      await writeRouteIndex(join(dir, 'outbox'), index)
      const text = await readFile(join(dir, 'outbox', ROUTE_INDEX_FILE), 'utf8')
      assert.ok(!text.includes('oc_demo_steam'))
      assert.deepEqual(JSON.parse(text), index)
      assert.deepEqual(await readdir(join(dir, 'outbox')), [ROUTE_INDEX_FILE])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
