import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, assert, describe, test } from 'orca/testing'
import { cliDir, cliPath, syncCli } from './cli-sync'
import { findPluginDir } from './skill-install'

let dirs: string[] = []
afterEach(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
  dirs = []
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fn-cli-'))
  dirs.push(dir)
  return dir
}

describe('cli sync', () => {
  test('copies notify.ts and a module package.json into ~/.feishu-notify/bin', async () => {
    const home = await tempDir()
    const plugin = await tempDir()
    await mkdir(join(plugin, 'bin'), { recursive: true })
    await writeFile(join(plugin, 'bin', 'notify.ts'), 'console.log(1)\n')

    assert.equal(cliPath(home), join(home, '.feishu-notify', 'bin', 'notify.ts'))
    assert.deepEqual(await syncCli(plugin, home), ['notify.ts', 'package.json'])
    assert.equal(await readFile(cliPath(home), 'utf8'), 'console.log(1)\n')
    const pkg = JSON.parse(await readFile(join(cliDir(home), 'package.json'), 'utf8')) as { type?: string }
    assert.equal(pkg.type, 'module')
    if (process.platform !== 'win32') assert.ok(((await stat(cliPath(home))).mode & 0o100) !== 0)

    // Unchanged files are not rewritten; a new plugin version replaces notify.ts only.
    assert.deepEqual(await syncCli(plugin, home), [])
    await writeFile(join(plugin, 'bin', 'notify.ts'), 'console.log(2)\n')
    assert.deepEqual(await syncCli(plugin, home), ['notify.ts'])
    assert.equal(await readFile(cliPath(home), 'utf8'), 'console.log(2)\n')
  })

  test('leaves other files in the folder alone and fails when the source is missing', async () => {
    const home = await tempDir()
    const plugin = await tempDir()
    await mkdir(cliDir(home), { recursive: true })
    await writeFile(join(cliDir(home), 'mine.sh'), 'echo hi\n')
    await assert.rejects(syncCli(plugin, home))
    await mkdir(join(plugin, 'bin'), { recursive: true })
    await writeFile(join(plugin, 'bin', 'notify.ts'), 'x\n')
    await syncCli(plugin, home)
    assert.equal(await readFile(join(cliDir(home), 'mine.sh'), 'utf8'), 'echo hi\n')
  })

  test('the copied CLI runs on its own, outside the plugin folder', async () => {
    const home = await tempDir()
    const pluginDir = findPluginDir(import.meta.url)
    assert.ok(pluginDir !== null)
    // A CommonJS package.json above the home folder must not change how the copy runs.
    await writeFile(join(home, 'package.json'), '{"type":"commonjs"}\n')
    await syncCli(pluginDir!, home)
    const node = process.versions.electron ? 'node' : process.execPath
    const { stdout } = await promisify(execFile)(node, [cliPath(home), '--help'], { cwd: home })
    assert.ok(stdout.includes('--list-routes'))
  })
})
