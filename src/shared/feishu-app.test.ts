import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { en } from '../i18n/en'
import { zh } from '../i18n/zh'
import { REQUIRED_CALLBACKS, REQUIRED_TENANT_EVENTS, REQUIRED_TENANT_SCOPES } from './feishu-app'

// The QR registration and the guide's manual list read REQUIRED_* directly; these checks keep the
// hand-written places (READMEs, the manual events line) in step with them.
describe('required Feishu app permissions', () => {
  test('both READMEs list every permission, event and callback', async () => {
    for (const file of ['README.md', 'README.zh-CN.md']) {
      const text = await readFile(resolve(file), 'utf8')
      for (const item of [...REQUIRED_TENANT_SCOPES, ...REQUIRED_TENANT_EVENTS, ...REQUIRED_CALLBACKS]) {
        assert.ok(text.includes(`\`${item}\``), `${file} does not mention ${item}`)
      }
    }
  })

  test('the manual setup text names every event and callback, and every scope has a label', () => {
    for (const table of [en, zh] as Record<string, string>[]) {
      for (const item of [...REQUIRED_TENANT_EVENTS, ...REQUIRED_CALLBACKS]) {
        assert.ok(table['guide.app.manual3'].includes(item), `manual3 does not mention ${item}`)
      }
      for (const scope of REQUIRED_TENANT_SCOPES) assert.ok(table[`scope.${scope}`], `missing label for ${scope}`)
    }
  })
})
