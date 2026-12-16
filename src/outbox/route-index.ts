// Publishes the configured routes (route name and group name, never the chat id) to a dot-file in
// the outbox folder, so `bin/notify.ts --list-routes` can show them: the CLI runs outside Orca
// and cannot read plugin storage. The outbox scan ignores dot-files, so this is never sent.
import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RouteConfig } from '../shared/protocol'
import { expandHomeDir } from './scan'

export const ROUTE_INDEX_FILE = '.routes.json'

export type RouteIndex = {
  version: 1
  updatedAt: string
  routes: { name: string; group: string }[]
}

export function buildRouteIndex(routes: readonly RouteConfig[], now: number): RouteIndex {
  return {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    routes: routes.map((r) => ({ name: r.name, group: r.chatName }))
  }
}

/** Writes the index atomically (temp dot-file, then rename) into the outbox folder. */
export async function writeRouteIndex(outboxDir: string, index: RouteIndex): Promise<string> {
  const dir = expandHomeDir(outboxDir)
  await mkdir(dir, { recursive: true })
  const target = join(dir, ROUTE_INDEX_FILE)
  const tmp = join(dir, `${ROUTE_INDEX_FILE}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    await writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
    await rename(tmp, target)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
  return target
}
