#!/usr/bin/env node
// Regenerates docs/images/*.png from a throw-away copy of this plugin that runs on demo data
// (see demo-worker.ts). Your real Feishu Notify plugin, its settings, secrets and storage are not
// touched. Requires the Orca desktop app and its `orca` CLI.
//
//   node scripts/screenshots/run.mjs                     # README shots (en + zh)
//   node scripts/screenshots/run.mjs --review-dir <dir>  # also save 4-tab light/dark/expanded/issue shots
//   node scripts/screenshots/run.mjs --keep              # leave the demo plugin loaded afterwards
import { execFileSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const outDir = join(repo, 'docs', 'images')
const keep = process.argv.includes('--keep')
const reviewFlagIdx = process.argv.indexOf('--review-dir')
const reviewDir = reviewFlagIdx >= 0 ? resolve(process.argv[reviewFlagIdx + 1]) : null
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
const emitUi = (payload) => req('demo.ui', payload)

async function shot(name, { dir = outDir, theme } = {}) {
  if (theme) emitUi({ theme })
  await sleep(600)
  const themeArgs = theme ? ['--theme', theme] : []
  const res = orca(['plugin', 'shot', KEY, '--panel', PANEL, '--width', String(WIDTH), ...themeArgs, '--out', join(dir, `${name}.png`)])
  if (res.result?.errors?.length) console.warn(`  ${name}: panel reported`, res.result.errors)
  console.log(`  ${name}.png${theme ? ` (${theme}, hostApplied=${res.result?.themeApplied})` : ''}`)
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
// Inject a demo-only UI event listener into the temporary copy so production code stays clean.
appendFileSync(
  join(pluginDir, 'src', 'panel', 'index.ts'),
  `\n;(orca.plugin.on as unknown as (e: string, cb: (cmd: { click?: string; tab?: string; theme?: 'light' | 'dark' }) => void) => void)('demo.ui', (cmd) => {\n` +
    `  if (cmd.theme === 'light' || cmd.theme === 'dark') {\n` +
    `    const root = document.documentElement\n` +
    `    root.classList.remove('light', 'dark')\n` +
    `    root.classList.add(cmd.theme)\n` +
    `    const vars = cmd.theme === 'light'\n` +
    `      ? { '--orca-background': '#ffffff', '--orca-foreground': '#171717', '--orca-card': '#ffffff', '--orca-card-foreground': '#171717', '--orca-border': '#e2e8f0', '--orca-input': '#cbd5e1', '--orca-muted': '#f1f5f9', '--orca-muted-foreground': '#64748b', '--orca-accent': '#f1f5f9', '--orca-accent-foreground': '#0f172a', '--orca-secondary': '#f1f5f9', '--orca-secondary-foreground': '#0f172a', '--orca-primary': '#2563eb', '--orca-primary-foreground': '#ffffff', '--orca-destructive': '#dc2626', '--orca-destructive-foreground': '#ffffff' }\n` +
    `      : { '--orca-background': '#111318', '--orca-foreground': '#e5e7eb', '--orca-card': '#181b22', '--orca-card-foreground': '#e5e7eb', '--orca-border': '#2a2f3a', '--orca-input': '#333946', '--orca-muted': 'rgba(148, 163, 184, 0.14)', '--orca-muted-foreground': '#9ca3af', '--orca-accent': '#262c38', '--orca-accent-foreground': '#ffffff', '--orca-secondary': '#232834', '--orca-secondary-foreground': '#e5e7eb', '--orca-primary': '#3b82f6', '--orca-primary-foreground': '#ffffff', '--orca-destructive': '#dc2626', '--orca-destructive-foreground': '#ffffff' }\n` +
    `    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)\n` +
    `  }\n` +
    `  if (cmd.tab) {\n` +
    `    const btn = document.getElementById('settings-tab-' + cmd.tab)\n` +
    `    if (btn) (btn as HTMLButtonElement).click()\n` +
    `  }\n` +
    `  if (cmd.click) {\n` +
    `    const el = document.querySelector<HTMLElement>(cmd.click)\n` +
    `    if (el) el.click()\n` +
    `  }\n` +
    `})\n`
)
for (const [slug, id, name] of [['assistant', 'demo-bot-assistant', 'Assistant'], ['research', 'demo-bot-research', 'Research']]) {
  mkdirSync(join(home, '.orca', 'bots', slug), { recursive: true })
  writeFileSync(join(home, '.orca', 'bots', slug, 'bot.json'), JSON.stringify({ id, name }))
}
mkdirSync(outDir, { recursive: true })
if (reviewDir) mkdirSync(reviewDir, { recursive: true })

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
  req('skill.install', { botId: 'demo-bot-research' })

  for (const lang of ['en', 'zh']) {
    console.log(`[${lang}]`)
    req('settings.setLanguage', { language: lang })
    req('config.clear')
    req('onboarding.restart')
    await shot(`guide-1-welcome-${lang}`)

    req('onboarding.go', { step: 'app' })
    req('qr.start', { domain: 'feishu' })
    await shot(`guide-2-app-${lang}`)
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
    await shot(`guide-3-checks-${lang}`)

    req('settings.setNeedsYou', { enabled: true })
    req('settings.setSelectedBots', { bots: ['Assistant'] })
    req('onboarding.go', { step: 'settings' })
    await shot(`guide-4-settings-${lang}`)

    req('onboarding.go', { step: 'test' })
    req('onboarding.sendTest')
    await shot(`guide-5-test-${lang}`)

    req('onboarding.go', { step: 'skill' })
    await shot(`guide-6-skill-${lang}`)

    req('onboarding.testReceived')
    req('onboarding.go', { step: 'done' })
    await shot(`guide-7-done-${lang}`)

    req('onboarding.finish')
    req('demo.seed', { lang, issues: false })
    req('bots.refresh')
    req('chats.refresh')
    req('panel.selectTab', { tab: 'records' })
    await shot(`records-${lang}`, { theme: 'dark' })

    req('panel.selectTab', { tab: 'settings' })
    emitUi({ tab: 'general' })
    await shot(`settings-${lang}`, { theme: 'dark' })

    if (reviewDir) {
      // Review shots: both themes, all 4 tabs, expanded states, and red-dot issue states.
      req('panel.selectTab', { tab: 'records' })
      await shot(`records-${lang}-dark-folded`, { dir: reviewDir, theme: 'dark' })
      await shot(`records-${lang}-light-folded`, { dir: reviewDir, theme: 'light' })
      emitUi({ click: 'summary[data-focus="records:history-normal"]' })
      await shot(`records-${lang}-dark-expanded`, { dir: reviewDir, theme: 'dark' })
      emitUi({ click: 'summary[data-focus="records:history-normal"]' })

      req('demo.seed', { lang, issues: true })
      req('chats.refresh')
      req('panel.selectTab', { tab: 'settings' })

      for (const tab of ['general', 'groups', 'outboxes', 'connection']) {
        emitUi({ tab })
        await shot(`settings-${tab}-${lang}-dark`, { dir: reviewDir, theme: 'dark' })
        await shot(`settings-${tab}-${lang}-light`, { dir: reviewDir, theme: 'light' })
      }

      // Expanded states
      emitUi({ tab: 'general' })
      emitUi({ click: 'button[data-focus="general:bots-toggle"]' })
      await shot(`settings-general-expanded-${lang}-dark`, { dir: reviewDir, theme: 'dark' })
      emitUi({ click: 'button[data-focus="general:bots-toggle"]' })

      emitUi({ tab: 'groups' })
      emitUi({ click: 'summary[data-focus="groups:add-toggle"]' })
      await shot(`settings-groups-expanded-${lang}-dark`, { dir: reviewDir, theme: 'dark' })
      emitUi({ click: 'summary[data-focus="groups:add-toggle"]' })

      emitUi({ tab: 'outboxes' })
      emitUi({ click: 'summary[data-focus="outbox:toggle:research"]' })
      await shot(`settings-outboxes-expanded-${lang}-dark`, { dir: reviewDir, theme: 'dark' })
      emitUi({ click: 'summary[data-focus="outbox:toggle:research"]' })

      emitUi({ tab: 'connection' })
      emitUi({ click: 'summary[data-focus="conn:app-info-toggle"]' })
      await shot(`settings-connection-expanded-${lang}-dark`, { dir: reviewDir, theme: 'dark' })
      emitUi({ click: 'summary[data-focus="conn:app-info-toggle"]' })
    }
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
console.log(`Screenshots written to ${outDir}${reviewDir ? ` and ${reviewDir}` : ''}`)
