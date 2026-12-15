#!/usr/bin/env node
// Regenerates docs/images/*.png from a throw-away copy of this plugin that runs on demo data
// (see demo-worker.ts). Your real Feishu Notify plugin, its settings, secrets and storage are not
// touched. Requires the Orca desktop app and its `orca` CLI.
//
//   node scripts/screenshots/run.mjs            # all shots, English and Chinese
//   node scripts/screenshots/run.mjs --keep     # leave the demo plugin loaded afterwards
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const outDir = join(repo, 'docs', 'images')
const keep = process.argv.includes('--keep')
const KEY = 'local.feishu-notify-demo'
const PANEL = 'feishu-notify'
const WIDTH = 420

function orca(args, { json = true, allowFail = false } = {}) {
  try {
    const out = execFileSync('orca', [...args, ...(json ? ['--json'] : [])], { encoding: 'utf8' })
    return json ? JSON.parse(out) : out
  } catch (err) {
    if (allowFail) return err.stdout ? JSON.parse(err.stdout) : null
    throw new Error(`orca ${args.join(' ')} failed:\n${err.stdout ?? ''}${err.stderr ?? ''}`)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const req = (name, data) => orca(['plugin', 'dev', 'request', KEY, name, ...(data ? ['--data', JSON.stringify(data)] : [])])

async function shot(name, height) {
  await sleep(700)
  const res = orca(['plugin', 'shot', KEY, '--panel', PANEL, '--width', String(WIDTH), '--out', join(outDir, `${name}.png`)])
  if (res.result?.errors?.length) console.warn(`  ${name}: panel reported`, res.result.errors)
  console.log(`  ${name}.png`)
}

// 1. A demo home with the plugin copy and two fake bot folders.
const home = mkdtempSync(join(tmpdir(), 'feishu-notify-demo-'))
const pluginDir = join(home, 'plugins', 'orca-feishu-notify')
for (const part of ['orca-plugin.json', 'src', 'skills', 'bin', 'scripts/screenshots']) {
  cpSync(join(repo, part), join(pluginDir, part), { recursive: true })
}
const manifest = JSON.parse(readFileSync(join(pluginDir, 'orca-plugin.json'), 'utf8'))
manifest.id = 'feishu-notify-demo'
manifest.main = 'scripts/screenshots/demo-worker.ts'
writeFileSync(join(pluginDir, 'orca-plugin.json'), JSON.stringify(manifest, null, 2))
for (const [slug, id, name] of [['assistant', 'demo-bot-assistant', 'Assistant'], ['research', 'demo-bot-research', 'Research']]) {
  mkdirSync(join(home, '.orca', 'bots', slug), { recursive: true })
  writeFileSync(join(home, '.orca', 'bots', slug, 'bot.json'), JSON.stringify({ id, name }))
}
mkdirSync(outDir, { recursive: true })

// 2. Load it (approving our own copy) and open its panel.
let load = orca(['plugin', 'dev', 'load', pluginDir], { allowFail: true })
const fingerprint = load?.error?.data?.approvalFingerprint
if (!load?.ok) {
  if (!fingerprint) throw new Error(`dev load failed: ${JSON.stringify(load)}`)
  load = orca(['plugin', 'dev', 'load', pluginDir, '--approve', fingerprint])
}
orca(['plugin', 'open', KEY, '--panel', PANEL])
await sleep(1500)

try {
  req('bots.refresh')
  req('skill.install', { botId: 'demo-bot-research' }) // one bot already has the skill

  for (const lang of ['en', 'zh']) {
    console.log(`[${lang}]`)
    req('settings.setLanguage', { language: lang })
    req('config.clear')
    req('onboarding.restart')
    await shot(`guide-1-welcome-${lang}`, 760)

    req('onboarding.go', { step: 'app' })
    req('qr.start', { domain: 'feishu' })
    await shot(`guide-2-app-${lang}`, 1000)
    req('qr.cancel')

    req('config.saveManual', {
      appId: 'cli_demo00000000a1b2',
      appSecret: 'demo-app-secret',
      recipientOpenId: 'ou_demo0000000000000000000000c3d4',
      domain: 'feishu'
    })
    req('onboarding.go', { step: 'checks' })
    req('onboarding.runChecks')
    req('onboarding.sendVerifyCard')
    await shot(`guide-3-checks-${lang}`, 1180)

    req('settings.setNeedsYou', { enabled: true })
    req('settings.setSelectedBots', { bots: ['Assistant'] })
    req('onboarding.go', { step: 'settings' })
    await shot(`guide-4-settings-${lang}`, 1000)

    req('onboarding.go', { step: 'test' })
    req('onboarding.sendTest')
    await shot(`guide-5-test-${lang}`, 620)

    req('onboarding.go', { step: 'skill' })
    await shot(`guide-6-skill-${lang}`, 900)

    req('onboarding.testReceived')
    req('onboarding.go', { step: 'done' })
    await shot(`guide-7-done-${lang}`, 640)

    req('onboarding.finish')
    req('demo.seed', { lang })
    req('bots.refresh')
    req('panel.selectTab', { tab: 'records' })
    await shot(`records-${lang}`, 900)
    req('panel.selectTab', { tab: 'settings' })
    await shot(`settings-${lang}`, 1900)
    req('panel.selectTab', { tab: 'records' })
  }
} finally {
  if (!keep) {
    orca(['plugin', 'dev', 'unload', KEY], { allowFail: true })
    rmSync(home, { recursive: true, force: true })
  } else {
    console.log(`Demo plugin left loaded from ${pluginDir}`)
  }
}
console.log(`Screenshots written to ${outDir}`)
