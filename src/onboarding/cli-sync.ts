// Keeps a copy of the reminder CLI (bin/notify.ts) in a fixed folder, ~/.feishu-notify/bin
// (%USERPROFILE%\.feishu-notify\bin on Windows). An installed plugin lives in a folder named
// after its content hash, which changes with every update and is removed later, so the agent
// skill points at this copy instead. The worker refreshes it on every start. notify.ts only
// imports Node built-ins; the package.json next to it marks the folder as ES modules, so Node
// runs it the same way whatever package.json sits in a parent folder.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-write'

export const CLI_FILE = 'notify.ts'
const CLI_PACKAGE_JSON = `${JSON.stringify(
  { name: 'feishu-notify-cli', private: true, type: 'module', description: 'Copied by the Feishu Notify Orca plugin. Replaced on every plugin start.' },
  null,
  2
)}\n`

/** The fixed folder that holds the CLI copy. */
export function cliDir(homeDir: string): string {
  return join(homeDir, '.feishu-notify', 'bin')
}

/** Absolute path of the CLI copy; this is what the installed skill runs. */
export function cliPath(homeDir: string): string {
  return join(cliDir(homeDir), CLI_FILE)
}

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * Copies bin/notify.ts (and its package.json) from the plugin folder into the fixed folder.
 * Files whose content is already the same are not rewritten. Returns the names written.
 */
export async function syncCli(pluginDir: string, homeDir: string): Promise<string[]> {
  const source = await readFile(join(pluginDir, 'bin', CLI_FILE), 'utf8')
  const dir = cliDir(homeDir)
  const wanted: [string, string, number][] = [
    [CLI_FILE, source, 0o755],
    ['package.json', CLI_PACKAGE_JSON, 0o644]
  ]
  const written: string[] = []
  for (const [name, content, mode] of wanted) {
    const target = join(dir, name)
    if ((await readOrNull(target)) === content) continue
    await writeFileAtomic(target, content, mode)
    written.push(name)
  }
  return written
}
