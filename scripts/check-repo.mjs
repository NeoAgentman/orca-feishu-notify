#!/usr/bin/env node
// Repository checks that need neither Orca nor network access, so they run in CI:
//   - orca-plugin.json, package.json and src/shared/version.ts carry the same version,
//     and CHANGELOG.md has a heading for it
//   - every source/doc file is free of personal data (local home paths, real-looking ids)
//   - the bilingual message tables define the same keys
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const errors = []

const manifest = JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8'))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (manifest.version !== pkg.version) {
  errors.push(`version mismatch: orca-plugin.json ${manifest.version} vs package.json ${pkg.version}`)
}
const versionTs = readFileSync(join(root, 'src/shared/version.ts'), 'utf8')
if (!versionTs.includes(`'${manifest.version}'`)) errors.push('src/shared/version.ts does not match the manifest version')
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
if (!changelog.includes(`## [${manifest.version}]`)) errors.push(`CHANGELOG.md has no "## [${manifest.version}]" heading`)

// Personal data: absolute home paths and ids that look real. Demo and test ids use obvious
// placeholders (cli_demo..., ou_demo..., cli_test..., ou_me, ou_xxx...).
const patterns = [
  [/\/Users\/[A-Za-z0-9._-]+/, 'macOS home path'],
  [/\/home\/(?!me\b)[a-z][a-z0-9_-]+\//, 'Linux home path'],
  [/C:\\\\Users\\\\[A-Za-z]/, 'Windows home path'],
  [/\bcli_[a-f0-9]{16}\b/, 'Feishu App ID'],
  [/\bou_[a-f0-9]{32}\b/, 'Feishu open_id'],
  [/\bom_x?[a-f0-9]{20,}\b/, 'Feishu message id']
]
const skipDirs = new Set(['.git', 'node_modules', '.orca'])
const textExt = /\.(ts|mjs|js|json|md|yml|yaml|txt)$/
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name)) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path)
    else if (textExt.test(name) && name !== 'package-lock.json') {
      const text = readFileSync(path, 'utf8')
      for (const [re, label] of patterns) {
        const m = text.match(re)
        if (m) errors.push(`${relative(root, path)}: looks like a ${label}: ${m[0]}`)
      }
    }
  }
}
walk(root)

const keysOf = (file) => [...readFileSync(join(root, file), 'utf8').matchAll(/^ {2}'([^']+)':/gm)].map((m) => m[1]).sort()
const en = keysOf('src/i18n/en.ts')
const zh = keysOf('src/i18n/zh.ts')
const missing = en.filter((k) => !zh.includes(k))
const extra = zh.filter((k) => !en.includes(k))
if (missing.length || extra.length) errors.push(`i18n keys differ: missing in zh ${missing}; extra in zh ${extra}`)

if (errors.length) {
  console.error(errors.map((e) => `✖ ${e}`).join('\n'))
  process.exit(1)
}
console.log(`✔ repo checks passed (version ${manifest.version}, ${en.length} messages)`)
