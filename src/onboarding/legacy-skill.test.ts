import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import { fingerprint } from './fingerprint'
import { isUneditedLegacyInstall, restoreLegacyTemplate } from './legacy-skill'
import { getSkillStatus, syncInstalledSkills } from './skill-install'

let dirs: string[] = []
afterEach(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
  dirs = []
})

// Shaped like the 0.4.1 templates: `<plugin-dir>` in several places, the outbox on its own line.
const OLD_SKILL = 'Fills in `<plugin-dir>`.\n\n```sh\nnode <plugin-dir>/bin/notify.ts \\\n  --level normal\n```\n'
const OLD_RULES =
  '# Rules\n\n- notify.ts: `<plugin-dir>/bin/notify.ts`\n- Outbox / 发件箱: `~/.feishu-notify/outbox`\n\n' +
  "node <plugin-dir>/bin/notify.ts --list-routes --outbox '~/.feishu-notify/outbox'\n"
const HASHES = { 'SKILL.md': [fingerprint(OLD_SKILL)], 'rules.template.md': [fingerprint(OLD_RULES)] }
// Installed plugin folders are named after a content hash and may contain spaces.
const OLD_PLUGIN_DIR = '/opt/Orca Data/plugins/feishu-notify/9f2c41d0'

function oldInstall(pluginDir: string, outbox: string): { skill: string; rules: string } {
  return {
    skill: OLD_SKILL.split('<plugin-dir>').join(pluginDir),
    rules: OLD_RULES.split('<plugin-dir>').join(pluginDir).split('~/.feishu-notify/outbox').join(outbox)
  }
}

describe('legacy skill installs', () => {
  test('undoes the plugin folder and outbox replacements of an old install', () => {
    const { skill, rules } = oldInstall(OLD_PLUGIN_DIR, '/data/my outbox')
    assert.equal(restoreLegacyTemplate('SKILL.md', skill), OLD_SKILL)
    assert.equal(restoreLegacyTemplate('rules.template.md', rules), OLD_RULES)
    assert.equal(restoreLegacyTemplate('SKILL.md', 'no command here'), null)
    assert.equal(restoreLegacyTemplate('rules.template.md', 'node /x/bin/notify.ts\n'), null)
  })

  test('an untouched old install matches a released template; an edited one does not', () => {
    for (const dir of [OLD_PLUGIN_DIR, 'D:\\Orca Data\\plugins\\feishu-notify\\ab12']) {
      const { skill, rules } = oldInstall(dir, '~/.feishu-notify/outbox')
      assert.equal(isUneditedLegacyInstall('SKILL.md', skill, HASHES), true)
      assert.equal(isUneditedLegacyInstall('rules.template.md', rules, HASHES), true)
      assert.equal(isUneditedLegacyInstall('SKILL.md', skill.replace(/\n/g, '\r\n'), HASHES), true)
      assert.equal(isUneditedLegacyInstall('SKILL.md', skill + 'My note\n', HASHES), false)
      assert.equal(isUneditedLegacyInstall('rules.template.md', rules.replace('Rules', 'My rules'), HASHES), false)
    }
    // A hand-copied template where `<plugin-dir>` was never replaced also counts as untouched.
    assert.equal(isUneditedLegacyInstall('SKILL.md', OLD_SKILL, HASHES), true)
  })

  test('the built-in hashes recognise none of the current templates', async () => {
    const root = join(import.meta.dirname, '..', '..', 'skills', 'feishu-notify')
    for (const file of ['SKILL.md', 'rules.template.md'] as const) {
      assert.equal(isUneditedLegacyInstall(file, await readFile(join(root, file), 'utf8')), false)
    }
  })

  test('on start, migrates an untouched old install and only flags an edited one', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fn-legacy-'))
    dirs.push(home)
    const pluginDir = join(home, 'plugin')
    const src = join(pluginDir, 'skills', 'feishu-notify')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'SKILL.md'), 'v2 node ~/.feishu-notify/bin/notify.ts\n')
    await writeFile(join(src, 'rules.template.md'), 'v2 rules ~/.feishu-notify/outbox\n')
    const paths = { homeDir: home, botsRoot: join(home, 'bots'), pluginDir }
    const { skill, rules } = oldInstall(OLD_PLUGIN_DIR, '~/o')
    for (const [slug, id, skillText] of [
      ['clean', 'b1', skill],
      ['edited', 'b2', skill + 'My note\n']
    ] as const) {
      await mkdir(join(home, 'bots', slug, 'skills', 'feishu-notify'), { recursive: true })
      await writeFile(join(home, 'bots', slug, 'bot.json'), JSON.stringify({ id, name: slug }))
      await writeFile(join(home, 'bots', slug, 'skills', 'feishu-notify', 'SKILL.md'), skillText)
      await writeFile(join(home, 'bots', slug, 'skills', 'feishu-notify', 'rules.template.md'), rules)
    }
    // The real hashes do not know these synthetic templates, so swap them in for this test.
    const legacy = await import('./legacy-skill')
    const saved = { ...legacy.LEGACY_TEMPLATE_HASHES }
    Object.assign(legacy.LEGACY_TEMPLATE_HASHES, HASHES)
    try {
      const bots = [
        { id: 'b1', name: 'clean' },
        { id: 'b2', name: 'edited' }
      ]
      const before = await getSkillStatus(paths, bots, '~/o', {})
      assert.deepEqual(before.targets.map((t) => t.status), ['outdated', 'modified'])
      const result = await syncInstalledSkills(paths, '~/o', {}, 5)
      assert.deepEqual(result.changes, [
        { botName: 'clean', updated: ['SKILL.md', 'rules.template.md'], edited: [] },
        { botName: 'edited', updated: ['rules.template.md'], edited: ['SKILL.md'] }
      ])
      const cli = join(home, '.feishu-notify', 'bin', 'notify.ts')
      assert.equal(await readFile(join(home, 'bots', 'clean', 'skills', 'feishu-notify', 'SKILL.md'), 'utf8'), `v2 node ${cli}\n`)
      assert.equal(await readFile(join(home, 'bots', 'edited', 'skills', 'feishu-notify', 'SKILL.md'), 'utf8'), skill + 'My note\n')
      // The edited file is recorded without a fingerprint, so it is never replaced on its own later.
      assert.equal(result.records.b2?.files['SKILL.md'], null)
      const again = await syncInstalledSkills(paths, '~/o', result.records, 6)
      assert.deepEqual(again.changes, [{ botName: 'edited', updated: [], edited: ['SKILL.md'] }])
    } finally {
      Object.assign(legacy.LEGACY_TEMPLATE_HASHES, saved)
    }
  })
})
