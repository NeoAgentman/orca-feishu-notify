import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import {
  classifySkillFile,
  displayPath,
  findBotHome,
  findPluginDir,
  fingerprint,
  getSkillDiff,
  getSkillStatus,
  installSkill,
  parseSkillInstalls,
  syncInstalledSkills,
  type SkillInstallRecords,
  type SkillPaths
} from './skill-install'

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

    const record = await installSkill(paths, bot('bot-1', 'Alpha'), '~/custom/outbox', false, {}, 1000)
    const target = join(paths.botsRoot, 'alpha', 'skills', 'feishu-notify')
    const skill = await readFile(join(target, 'SKILL.md'), 'utf8')
    const cli = join(paths.homeDir, '.feishu-notify', 'bin', 'notify.ts')
    assert.equal(skill, `run node ${cli}\n`)
    assert.ok(!skill.includes(paths.pluginDir!))
    const rules = await readFile(join(target, 'rules.template.md'), 'utf8')
    assert.equal(rules, `notify: ${cli}\noutbox: ~/custom/outbox\n`)

    assert.deepEqual(record, {
      botName: 'Alpha',
      files: { 'SKILL.md': fingerprint(skill), 'rules.template.md': fingerprint(rules) },
      updatedAt: 1000
    })
    const after = await getSkillStatus(paths, [bot('bot-1', 'Alpha')], '~/custom/outbox', { 'bot-1': record })
    assert.equal(after.targets[0]?.status, 'current')
  })

  test('does not overwrite an edited copy unless asked, and keeps other files', async () => {
    const paths = await fixture()
    const target = join(paths.botsRoot, 'beta', 'skills', 'feishu-notify')
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'SKILL.md'), 'my own edits')
    await writeFile(join(target, 'rules.md'), 'personal rules')

    const status = await getSkillStatus(paths, [bot('bot-2', 'Beta')], '~/.feishu-notify/outbox')
    assert.equal(status.targets[0]?.status, 'modified')
    await assert.rejects(installSkill(paths, bot('bot-2', 'Beta'), '~/.feishu-notify/outbox', false, {}, 1), /was edited/)
    assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'my own edits')

    await installSkill(paths, bot('bot-2', 'Beta'), '~/.feishu-notify/outbox', true, {}, 1)
    assert.notEqual(await readFile(join(target, 'SKILL.md'), 'utf8'), 'my own edits')
    assert.equal(await readFile(join(target, 'rules.md'), 'utf8'), 'personal rules')
  })

  test('classifies a file by its content and the recorded fingerprint', () => {
    const old = 'old version\n'
    assert.equal(classifySkillFile(null, 'new', fingerprint(old)), 'missing')
    assert.equal(classifySkillFile('new', 'new', undefined), 'current')
    assert.equal(classifySkillFile(old, 'new', fingerprint(old)), 'unmodified')
    // An editor that switched to CRLF line endings did not edit the file.
    assert.equal(classifySkillFile('old version\r\n', 'new', fingerprint(old)), 'unmodified')
    assert.equal(classifySkillFile('old version, edited\n', 'new', fingerprint(old)), 'modified')
    assert.equal(classifySkillFile(old, 'new', null), 'modified')
    assert.equal(classifySkillFile(old, 'new', undefined), 'modified')
  })

  test('on start, updates files nobody edited and keeps edited ones', async () => {
    const paths = await fixture()
    const skillSrc = join(paths.pluginDir!, 'skills', 'feishu-notify', 'SKILL.md')
    const rulesSrc = join(paths.pluginDir!, 'skills', 'feishu-notify', 'rules.template.md')
    let records: SkillInstallRecords = {}
    for (const [id, name] of [['bot-1', 'alpha'], ['bot-2', 'beta']] as const) {
      records = { ...records, [id]: await installSkill(paths, bot(id, name), '~/o', false, records, 1) }
    }
    const alpha = join(paths.botsRoot, 'alpha', 'skills', 'feishu-notify')
    const beta = join(paths.botsRoot, 'beta', 'skills', 'feishu-notify')
    await writeFile(join(alpha, 'notes.md'), 'mine')
    await writeFile(join(beta, 'SKILL.md'), 'beta edited this')

    // A plugin update ships new skill files.
    await writeFile(skillSrc, 'v2 node ~/.feishu-notify/bin/notify.ts\n')
    await writeFile(rulesSrc, 'v2 rules\n')
    const status = await getSkillStatus(paths, [bot('bot-1', 'alpha'), bot('bot-2', 'beta')], '~/o', records)
    assert.deepEqual(status.targets.map((t) => t.status), ['outdated', 'modified'])

    const result = await syncInstalledSkills(paths, '~/o', records, 2)
    assert.deepEqual(result.changes, [
      { botName: 'alpha', updated: ['SKILL.md', 'rules.template.md'], edited: [] },
      { botName: 'beta', updated: ['rules.template.md'], edited: ['SKILL.md'] }
    ])
    const cli = join(paths.homeDir, '.feishu-notify', 'bin', 'notify.ts')
    assert.equal(await readFile(join(alpha, 'SKILL.md'), 'utf8'), `v2 node ${cli}\n`)
    assert.equal(await readFile(join(alpha, 'notes.md'), 'utf8'), 'mine')
    assert.equal(await readFile(join(beta, 'SKILL.md'), 'utf8'), 'beta edited this')
    assert.equal(await readFile(join(beta, 'rules.template.md'), 'utf8'), 'v2 rules\n')
    // The edited file keeps its old fingerprint, so it stays "edited" until overwritten.
    assert.equal(result.records['bot-2']?.files['SKILL.md'], records['bot-2']?.files['SKILL.md'])
    assert.equal(result.records['bot-2']?.files['rules.template.md'], fingerprint('v2 rules\n'))

    const again = await syncInstalledSkills(paths, '~/o', result.records, 3)
    assert.deepEqual(again.changes, [{ botName: 'beta', updated: [], edited: ['SKILL.md'] }])
    assert.equal(again.records, result.records)
    const after = await getSkillStatus(paths, [bot('bot-1', 'alpha'), bot('bot-2', 'beta')], '~/o', again.records)
    assert.deepEqual(after.targets.map((t) => t.status), ['current', 'modified'])
  })

  test('on start, does not recreate missing files or a removed skill', async () => {
    const paths = await fixture()
    let records: SkillInstallRecords = {}
    records = { 'bot-1': await installSkill(paths, bot('bot-1', 'alpha'), '~/o', false, records, 1) }
    records = { ...records, 'bot-2': await installSkill(paths, bot('bot-2', 'beta'), '~/o', false, records, 1) }
    const alpha = join(paths.botsRoot, 'alpha', 'skills', 'feishu-notify')
    const beta = join(paths.botsRoot, 'beta', 'skills', 'feishu-notify')
    await rm(join(alpha, 'rules.template.md'))
    await rm(beta, { recursive: true })
    await writeFile(join(paths.pluginDir!, 'skills', 'feishu-notify', 'SKILL.md'), 'v2\n')

    const result = await syncInstalledSkills(paths, '~/o', records, 2)
    assert.deepEqual(result.changes, [{ botName: 'alpha', updated: ['SKILL.md'], edited: [] }])
    await assert.rejects(readFile(join(alpha, 'rules.template.md'), 'utf8'))
    await assert.rejects(readFile(join(beta, 'SKILL.md'), 'utf8'))
    assert.equal(result.records['bot-2'], undefined)
    assert.deepEqual(Object.keys(parseSkillInstalls(JSON.parse(JSON.stringify(result.records)))), ['bot-1'])
  })

  test('shows how an edited copy differs from the new version', async () => {
    const paths = await fixture()
    const target = join(paths.botsRoot, 'beta', 'skills', 'feishu-notify')
    await installSkill(paths, bot('bot-2', 'Beta'), '~/o', false, {}, 1)
    await writeFile(join(target, 'SKILL.md'), 'my line\n')
    await rm(join(target, 'rules.template.md'))
    const diff = await getSkillDiff(paths, 'bot-2', '~/o')
    const cli = join(paths.homeDir, '.feishu-notify', 'bin', 'notify.ts')
    assert.equal(diff.botId, 'bot-2')
    assert.deepEqual(diff.files[0], {
      file: 'SKILL.md',
      hunks: [{ skipped: 0, lines: [{ kind: 'removed', text: 'my line' }, { kind: 'added', text: `run node ${cli}` }] }]
    })
    assert.equal(diff.files[1]?.file, 'rules.template.md')
    assert.equal(diff.files[1]?.missing, true)
    await assert.rejects(getSkillDiff(paths, 'bot-9', '~/o'), /not found/)
  })

  test('parses stored fingerprints defensively', () => {
    assert.deepEqual(parseSkillInstalls(null), {})
    assert.deepEqual(parseSkillInstalls([1]), {})
    assert.deepEqual(parseSkillInstalls({ b: { botName: 'B', files: { 'SKILL.md': 'abc', other: 'x' } }, c: 3 }), {
      b: { botName: 'B', files: { 'SKILL.md': 'abc', 'rules.template.md': null }, updatedAt: 0 }
    })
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
    await assert.rejects(installSkill({ ...paths, pluginDir: null }, bot('bot-1', 'Alpha'), '~/o', false, {}, 1), /not found/)
    await assert.rejects(installSkill(paths, bot('bot-9', 'Nine'), '~/o', false, {}, 1), /not found/)
  })

  test('locates the plugin folder from a module URL and shortens home paths', () => {
    const dir = findPluginDir(import.meta.url)
    assert.ok(dir !== null)
    assert.equal(displayPath('/home/me/x/y', '/home/me'), '~/x/y')
    assert.equal(displayPath('/elsewhere', '/home/me'), '/elsewhere')
  })
})
