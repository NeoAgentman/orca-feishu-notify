// Writes a text file atomically: a temp file in the same folder, then a rename over the target,
// so a reader (an agent running notify.ts, Orca loading a skill) never sees a half-written file.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { renameWithRetry } from '../outbox/scan'

export async function writeFileAtomic(path: string, content: string, mode?: number): Promise<void> {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.${basename(path)}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    await writeFile(tmp, content, 'utf8')
    if (mode !== undefined && process.platform !== 'win32') await chmod(tmp, mode)
    await renameWithRetry(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
}
