import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import { displayPath, findBotHome, findPluginDir, getSkillStatus, installSkill, type SkillPaths } from './skill-install'

let dirs: string[] = []
afterEach(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
  dirs = []
})

async function fixture(): Promise<SkillPaths> {
  const home = await mkdtemp(join(tmpdir(), 'fn-skill-'))
  dirs.push(home)
  const pluginDir = join(home, 'plugins', 'feishu-notify')
  await mkdir(join(pluginDir, 'skills', 'feishu-notify'), { recursive: true })
  await writeFile(join(pluginDir, 'skills', 'feishu-notify', 'SKILL.md'), 'run node ~/.feishu-notify/bin/notify.ts\n')
  await writeFile(
    join(pluginDir, 'skills', 'feishu-notify', 'rules.template.md'),
    'notify: ~/.feishu-notify/bin/notify.ts\noutbox: ~/.feishu-notify/outbox\n'
  )
  for (const [slug, id] of [['alpha', 'bot-1'], ['beta', 'bot-2']]) {
    await mkdir(join(home, '.orca', 'bots', slug), { recursive: true })
    await writeFile(join(home, '.orca', 'bots', slug, 'bot.json'), JSON.stringify({ id, name: slug }))
  }
  await mkdir(join(home, '.orca', 'bots', 'broken'), { recursive: true })
  await writeFile(join(home, '.orca', 'bots', 'broken', 'bot.json'), '{not json')
  return { homeDir: home, botsRoot: join(home, '.orca', 'bots'), pluginDir }
}

const bot = (id: string, name: string) => ({ id, name })

describe('skill install', () => {
  test('finds a bot home by id, skipping unreadable folders', async () => {
    const paths = await fixture()
    assert.equal(await findBotHome(paths.botsRoot, 'bot-2'), join(paths.botsRoot, 'beta'))
    assert.equal(await findBotHome(paths.botsRoot, 'missing'), null)
    assert.equal(await findBotHome(join(paths.botsRoot, 'nope'), 'bot-1'), null)
  })

  test('installs with the fixed CLI path and outbox filled in, then reports it as current', async () => {
    const paths = await fixture()
    const before = await getSkillStatus(paths, [bot('bot-1', 'Alpha'), bot('bot-x', 'Ghost')], '~/custom/outbox')
    assert.equal(before.sourceFound, true)
    assert.deepEqual(before.targets.map((t) => t.status), ['missing', 'noHome'])
    assert.equal(before.targets[0]?.targetDir, '~/.orca/bots/alpha/skills/feishu-notify')
    assert.equal(before.cliPath, '~/.feishu-notify/bin/notify.ts')

    await installSkill(paths, bot('bot-1', 'Alpha'), '~/custom/outbox', false)
    const target = join(paths.botsRoot, 'alpha', 'skills', 'feishu-notify')
    const skill = await readFile(join(target, 'SKILL.md'), 'utf8')
    const cli = join(paths.homeDir, '.feishu-notify', 'bin', 'notify.ts')
    assert.equal(skill, `run node ${cli}\n`)
    assert.ok(!skill.includes(paths.pluginDir!))
    const rules = await readFile(join(target, 'rules.template.md'), 'utf8')
    assert.equal(rules, `notify: ${cli}\noutbox: ~/custom/outbox\n`)

    const after = await getSkillStatus(paths, [bot('bot-1', 'Alpha')], '~/custom/outbox')
    assert.equal(after.targets[0]?.status, 'current')
  })

  test('does not overwrite a modified copy unless asked', async () => {
    const paths = await fixture()
    const target = join(paths.botsRoot, 'beta', 'skills', 'feishu-notify')
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'SKILL.md'), 'my own edits')
    await writeFile(join(target, 'rules.md'), 'personal rules')

    const status = await getSkillStatus(paths, [bot('bot-2', 'Beta')], '~/.feishu-notify/outbox')
    assert.equal(status.targets[0]?.status, 'different')
    await assert.rejects(installSkill(paths, bot('bot-2', 'Beta'), '~/.feishu-notify/outbox', false), /different copy/)
    assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'my own edits')

    await installSkill(paths, bot('bot-2', 'Beta'), '~/.feishu-notify/outbox', true)
    assert.notEqual(await readFile(join(target, 'SKILL.md'), 'utf8'), 'my own edits')
    assert.equal(await readFile(join(target, 'rules.md'), 'utf8'), 'personal rules')
  })

  test('reports how rules.md compares with the template, without touching it', async () => {
    const paths = await fixture()
    await writeFile(join(paths.pluginDir!, 'skills', 'feishu-notify', 'rules.template.md'), '<!-- feishu-notify-rules: 2 -->\n## Paths\n## Routes\n')
    assert.equal((await getSkillStatus(paths, [], '~/o')).rules, undefined)
    await mkdir(join(paths.homeDir, '.feishu-notify'), { recursive: true })
    await writeFile(join(paths.homeDir, '.feishu-notify', 'rules.md'), '## Paths\n')
    const status = await getSkillStatus(paths, [], '~/o')
    assert.deepEqual(status.rules, { version: null, templateVersion: 2, outdated: true, newSections: ['Routes'] })
    assert.equal(await readFile(join(paths.homeDir, '.feishu-notify', 'rules.md'), 'utf8'), '## Paths\n')
  })

  test('reports missing source files and unknown homes', async () => {
    const paths = await fixture()
    const noSource = await getSkillStatus({ ...paths, pluginDir: null }, [bot('bot-1', 'Alpha')], '~/o')
    assert.equal(noSource.sourceFound, false)
    await assert.rejects(installSkill({ ...paths, pluginDir: null }, bot('bot-1', 'Alpha'), '~/o', false), /not found/)
    await assert.rejects(installSkill(paths, bot('bot-9', 'Nine'), '~/o', false), /not found/)
  })

  test('locates the plugin folder from a module URL and shortens home paths', () => {
    const dir = findPluginDir(import.meta.url)
    assert.ok(dir !== null)
    assert.equal(displayPath('/home/me/x/y', '/home/me'), '~/x/y')
    assert.equal(displayPath('/elsewhere', '/home/me'), '/elsewhere')
  })
})
