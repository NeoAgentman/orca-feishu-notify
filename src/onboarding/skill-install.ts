// Installs the bundled agent skill (skills/feishu-notify) into an Orca bot's home so the bot's
// agents learn how to send reminders. Orca does not expose a bot's home folder through its CLI,
// so it is located by matching the bot id in `<orca home>/bots/*/bot.json`; when that fails the
// panel shows manual copy instructions instead. Only SKILL.md and rules.template.md are written;
// the person's own rules (~/.feishu-notify/rules.md) are never touched. The skill runs the CLI
// copy in the fixed folder ~/.feishu-notify/bin (see cli-sync.ts), never the plugin's own
// folder, whose name changes with every plugin update.
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaBotSummary, SkillSnapshot, SkillTarget } from '../shared/protocol'
import { cliPath } from './cli-sync'
import { readRulesComparison } from './rules-version'

export const SKILL_NAME = 'feishu-notify'
export const SKILL_FILES = ['SKILL.md', 'rules.template.md'] as const
/** How the bundled skill files spell the CLI path; replaced with the absolute path on install. */
export const CLI_PATH_IN_TEMPLATE = '~/.feishu-notify/bin/notify.ts'
/** The default outbox in the rules template; replaced with the configured outbox folder. */
const OUTBOX_IN_TEMPLATE = '~/.feishu-notify/outbox'

export type SkillPaths = {
  /** The user's home folder (overridable in tests and the screenshot demo). */
  homeDir: string
  /** Folder holding one sub-folder per Orca bot. */
  botsRoot: string
  /** This plugin's folder, or null when it could not be determined. */
  pluginDir: string | null
}

/** Walks up from this module to the folder that holds orca-plugin.json. */
export function findPluginDir(moduleUrl: string): string | null {
  let dir: string
  try {
    dir = dirname(fileURLToPath(moduleUrl))
  } catch {
    return null
  }
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'orca-plugin.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

export function defaultSkillPaths(moduleUrl: string): SkillPaths {
  const home = homedir()
  return { homeDir: home, botsRoot: join(home, '.orca', 'bots'), pluginDir: findPluginDir(moduleUrl) }
}

/** Shortens a path under the home folder to `~/...` for display. */
export function displayPath(path: string, homeDir: string): string {
  if (homeDir && (path === homeDir || path.startsWith(homeDir + sep))) {
    return '~' + path.slice(homeDir.length).split(sep).join('/')
  }
  return path
}

/** Finds the home folder of the bot with this id by reading `<botsRoot>/*\/bot.json`. */
export async function findBotHome(botsRoot: string, botId: string): Promise<string | null> {
  let entries: string[]
  try {
    entries = await readdir(botsRoot)
  } catch {
    return null
  }
  for (const name of entries) {
    if (name.startsWith('.')) continue
    const dir = join(botsRoot, name)
    try {
      const raw = JSON.parse(await readFile(join(dir, 'bot.json'), 'utf8')) as { id?: unknown }
      if (raw && raw.id === botId) return dir
    } catch {
      // Not a bot folder (or unreadable): skip it.
    }
  }
  return null
}

/**
 * Reads the bundled skill files and fills in the absolute path of the CLI copy (a shell or
 * PowerShell does not expand `~` for node) and the configured outbox folder in the rules
 * template, so the installed copy works without hand edits.
 */
export async function readSkillSource(
  paths: SkillPaths,
  outboxDir: string
): Promise<Record<string, string> | null> {
  if (!paths.pluginDir) return null
  const out: Record<string, string> = {}
  for (const file of SKILL_FILES) {
    try {
      let text = await readFile(join(paths.pluginDir, 'skills', SKILL_NAME, file), 'utf8')
      text = text.split(CLI_PATH_IN_TEMPLATE).join(cliPath(paths.homeDir))
      if (file === 'rules.template.md') text = text.split(OUTBOX_IN_TEMPLATE).join(outboxDir)
      out[file] = text
    } catch {
      return null
    }
  }
  return out
}

async function targetStatus(targetDir: string, files: Record<string, string>): Promise<'missing' | 'current' | 'different'> {
  let found = 0
  let same = 0
  for (const file of SKILL_FILES) {
    try {
      const existing = await readFile(join(targetDir, file), 'utf8')
      found++
      if (existing === files[file]) same++
    } catch {
      // Missing file.
    }
  }
  if (found === 0) return 'missing'
  return same === SKILL_FILES.length ? 'current' : 'different'
}

export async function getSkillStatus(
  paths: SkillPaths,
  bots: readonly OrcaBotSummary[],
  outboxDir: string
): Promise<SkillSnapshot> {
  const files = await readSkillSource(paths, outboxDir)
  const rules = paths.pluginDir
    ? await readRulesComparison(paths.homeDir, join(paths.pluginDir, 'skills', SKILL_NAME, 'rules.template.md'))
    : null
  const targets: SkillTarget[] = []
  for (const bot of bots) {
    const home = await findBotHome(paths.botsRoot, bot.id)
    if (!home) {
      targets.push({ botId: bot.id, botName: bot.name, status: 'noHome' })
      continue
    }
    const targetDir = join(home, 'skills', SKILL_NAME)
    targets.push({
      botId: bot.id,
      botName: bot.name,
      targetDir: displayPath(targetDir, paths.homeDir),
      status: files ? await targetStatus(targetDir, files) : 'missing'
    })
  }
  return {
    sourceFound: files !== null,
    cliPath: displayPath(cliPath(paths.homeDir), paths.homeDir),
    ...(paths.pluginDir ? { sourceDir: displayPath(join(paths.pluginDir, 'skills', SKILL_NAME), paths.homeDir) } : {}),
    targets,
    ...(rules
      ? {
          rules: {
            version: rules.rulesVersion,
            templateVersion: rules.templateVersion,
            outdated: rules.outdated,
            newSections: rules.newSections
          }
        }
      : {})
  }
}

export class SkillInstallError extends Error {
  constructor(
    readonly code: 'noSource' | 'noHome' | 'exists',
    message: string
  ) {
    super(message)
  }
}

/** Writes the skill into the bot's home. Refuses to replace a modified copy unless `overwrite`. */
export async function installSkill(
  paths: SkillPaths,
  bot: OrcaBotSummary,
  outboxDir: string,
  overwrite: boolean
): Promise<void> {
  const files = await readSkillSource(paths, outboxDir)
  if (!files) throw new SkillInstallError('noSource', 'Skill files not found next to the plugin.')
  const home = await findBotHome(paths.botsRoot, bot.id)
  if (!home) throw new SkillInstallError('noHome', `Home folder of bot "${bot.name}" not found.`)
  const targetDir = join(home, 'skills', SKILL_NAME)
  const status = await targetStatus(targetDir, files)
  if (status === 'different' && !overwrite) {
    throw new SkillInstallError('exists', 'A different copy of the skill is already installed.')
  }
  await mkdir(targetDir, { recursive: true })
  for (const file of SKILL_FILES) {
    await writeFile(join(targetDir, file), files[file] ?? '', 'utf8')
  }
}
