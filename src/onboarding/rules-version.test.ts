import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test } from 'orca/testing'
import { compareRules, parseRulesVersion, readRulesComparison, rulesSections } from './rules-version'

let dirs: string[] = []
afterEach(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
  dirs = []
})

const TEMPLATE = '<!-- feishu-notify-rules: 2 -->\n# Rules\n\n## Paths / 路径\n\n## Routes to groups / 发到群（路由）\n\n## Dedupe / 去重\n'

describe('rules version', () => {
  test('reads the marker, with or without extra spaces', () => {
    assert.equal(parseRulesVersion(TEMPLATE), 2)
    assert.equal(parseRulesVersion('# x\n<!--feishu-notify-rules:12-->\n'), 12)
    assert.equal(parseRulesVersion('# Feishu reminder rules\n'), null)
    assert.deepEqual(rulesSections('## A\r\n### not this\n##B\n## C \n'), ['A', 'C'])
  })

  test('a rules file without a marker counts as version 1 and lists the sections it lacks', () => {
    const old = '# Rules\n\n## Paths / 路径\n\n## Dedupe / 去重\n\n## My own / 我的\n'
    assert.deepEqual(compareRules(old, TEMPLATE), {
      rulesVersion: null,
      templateVersion: 2,
      outdated: true,
      newSections: ['Routes to groups / 发到群（路由）']
    })
  })

  test('a rules file at or above the template version is not outdated', () => {
    const same = compareRules(TEMPLATE, TEMPLATE)
    assert.equal(same.outdated, false)
    assert.deepEqual(same.newSections, [])
    assert.equal(compareRules('<!-- feishu-notify-rules: 3 -->\n', TEMPLATE).outdated, false)
    assert.equal(compareRules('<!-- feishu-notify-rules: 1 -->\n', TEMPLATE).outdated, true)
    // A template without a marker is version 1, so an unmarked rules file is current.
    assert.equal(compareRules('# Rules\n', '# Template\n').outdated, false)
  })

  test('reads rules.md from the home folder, or reports nothing when it does not exist', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fn-rules-'))
    dirs.push(home)
    const template = join(home, 'rules.template.md')
    await writeFile(template, TEMPLATE)
    assert.equal(await readRulesComparison(home, template), null)
    await mkdir(join(home, '.feishu-notify'), { recursive: true })
    await writeFile(join(home, '.feishu-notify', 'rules.md'), '# Rules\n')
    assert.equal((await readRulesComparison(home, template))?.outdated, true)
  })
})
