import { readFile } from 'node:fs/promises'
import { assert, describe, test } from 'orca/testing'
import { PLUGIN_VERSION } from './version'

describe('version', () => {
  test('matches orca-plugin.json and package.json', async () => {
    const root = new URL('../../', import.meta.url)
    const manifest = JSON.parse(await readFile(new URL('orca-plugin.json', root), 'utf8')) as { version: string }
    const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8')) as { version: string }
    assert.equal(manifest.version, PLUGIN_VERSION)
    assert.equal(pkg.version, PLUGIN_VERSION)
  })

  test('has a CHANGELOG entry', async () => {
    const changelog = await readFile(new URL('../../CHANGELOG.md', import.meta.url), 'utf8')
    assert.ok(changelog.includes(`## [${PLUGIN_VERSION}]`))
  })
})
