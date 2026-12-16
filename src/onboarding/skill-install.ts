// Installs the bundled agent skill (skills/feishu-notify) into an Orca bot's home so the bot's
// agents learn how to send reminders. Orca does not expose a bot's home folder through its CLI,
// so it is located by matching the bot id in `<orca home>/bots/*/bot.json`; when that fails the
// panel shows manual copy instructions instead. Only SKILL.md and rules.template.md are written;
// other files in the skill folder and the person's own rules (~/.feishu-notify/rules.md) are
// never touched. The skill runs the CLI copy in the fixed folder ~/.feishu-notify/bin (see
// cli-sync.ts), never the plugin's own folder, whose name changes with every plugin update.
//
// Each install records a fingerprint (SHA-256) of every file it wrote, per bot. On every start
// the worker replaces a file whose content still matches its fingerprint with the new version;
// a file the person edited keeps their content and the guide offers to overwrite it. Copies
// installed before fingerprints existed are checked against the released templates
// (legacy-skill.ts) instead.
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diffHunks, diffLines } from '../shared/diff'
import type { OrcaBotSummary, SkillDiff, SkillSnapshot, SkillTarget, SkillTargetStatus } from '../shared/protocol'
import { writeFileAtomic } from './atomic-write'
import { cliPath } from './cli-sync'
import { fingerprint } from './fingerprint'
import { isUneditedLegacyInstall } from './legacy-skill'
import { readRulesComparison } from './rules-version'

export const SKILL_NAME = 'feishu-notify'
export const SKILL_FILES = ['SKILL.md', 'rules.template.md'] as const
export type SkillFile = (typeof SKILL_FILES)[number]
export type SkillFiles = Record<SkillFile, string>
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

export type BotHome = {
  id: string
  /** The bot's name from bot.json, else its folder name (used in log lines). */
  name: string
  dir: string
}

/** Lists the bot folders under `botsRoot` that have a readable `bot.json` with an id. */
export async function listBotHomes(botsRoot: string): Promise<BotHome[]> {
  let entries: string[]
  try {
    entries = await readdir(botsRoot)
  } catch {
    return []
  }
  const homes: BotHome[] = []
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue
    const dir = join(botsRoot, name)
    try {
      const raw = JSON.parse(await readFile(join(dir, 'bot.json'), 'utf8')) as { id?: unknown; name?: unknown }
      if (raw && typeof raw.id === 'string' && raw.id) {
        homes.push({ id: raw.id, name: typeof raw.name === 'string' && raw.name ? raw.name : name, dir })
      }
    } catch {
      // Not a bot folder (or unreadable): skip it.
    }
  }
  return homes
}

/** Finds the home folder of the bot with this id by reading `<botsRoot>/*\/bot.json`. */
export async function findBotHome(botsRoot: string, botId: string): Promise<string | null> {
  return (await listBotHomes(botsRoot)).find((h) => h.id === botId)?.dir ?? null
}

export function skillDir(botHome: string): string {
  return join(botHome, 'skills', SKILL_NAME)
}

/**
 * Reads the bundled skill files and fills in the absolute path of the CLI copy (a shell or
 * PowerShell does not expand `~` for node) and the configured outbox folder in the rules
 * template, so the installed copy works without hand edits.
 */
export async function readSkillSource(
  paths: SkillPaths,
  outboxDir: string
): Promise<SkillFiles | null> {
  if (!paths.pluginDir) return null
  const out = {} as SkillFiles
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


/** What an install wrote for one bot; stored per bot id under `feishu.skillInstalls`. */
export type SkillInstallRecord = {
  botName: string
  /**
   * SHA-256 of each file as the plugin last wrote it. null when the plugin never wrote the
   * content that is there now (a copy that was edited before fingerprints existed).
   */
  files: Record<SkillFile, string | null>
  updatedAt: number
}
export type SkillInstallRecords = Record<string, SkillInstallRecord>

export function parseSkillInstalls(raw: unknown): SkillInstallRecords {
  const out: SkillInstallRecords = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [botId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    const rawFiles = v.files && typeof v.files === 'object' ? (v.files as Record<string, unknown>) : {}
    const files = {} as Record<SkillFile, string | null>
    for (const file of SKILL_FILES) {
      const fp = rawFiles[file]
      files[file] = typeof fp === 'string' ? fp : null
    }
    out[botId] = {
      botName: typeof v.botName === 'string' ? v.botName : '',
      files,
      updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0
    }
  }
  return out
}

export { fingerprint }

/**
 * - `current`: already the latest content.
 * - `unmodified`: an older version the plugin wrote and nobody edited since; safe to replace.
 * - `modified`: content the plugin did not write (edited by hand); never replaced automatically.
 * - `missing`: the file is not there; it is not recreated automatically.
 */
export type SkillFileState = 'missing' | 'current' | 'unmodified' | 'modified'

/**
 * `recorded` is the stored fingerprint, or undefined when this bot has no record yet (installed
 * by 0.4.1 or earlier); then `isLegacy` decides whether the copy is an unedited old install.
 */
export function classifySkillFile(
  installed: string | null,
  latest: string,
  recorded: string | null | undefined,
  isLegacy: (installed: string) => boolean = () => false
): SkillFileState {
  if (installed === null) return 'missing'
  if (installed === latest) return 'current'
  if (recorded && fingerprint(installed) === recorded) return 'unmodified'
  if (recorded === undefined && isLegacy(installed)) return 'unmodified'
  return 'modified'
}

async function readInstalled(dir: string): Promise<Record<SkillFile, string | null>> {
  const out = {} as Record<SkillFile, string | null>
  for (const file of SKILL_FILES) {
    try {
      out[file] = await readFile(join(dir, file), 'utf8')
    } catch {
      out[file] = null
    }
  }
  return out
}

type FileStates = Record<SkillFile, SkillFileState>

function classifyAll(
  installed: Record<SkillFile, string | null>,
  latest: SkillFiles,
  record: SkillInstallRecord | undefined
): FileStates {
  const states = {} as FileStates
  for (const file of SKILL_FILES) {
    states[file] = classifySkillFile(installed[file], latest[file], record?.files[file], (text) =>
      isUneditedLegacyInstall(file, text)
    )
  }
  return states
}

function overallStatus(states: FileStates): Exclude<SkillTargetStatus, 'noHome'> {
  const list = SKILL_FILES.map((f) => states[f])
  if (list.every((s) => s === 'missing')) return 'missing'
  if (list.some((s) => s === 'modified')) return 'modified'
  if (list.every((s) => s === 'current')) return 'current'
  return 'outdated'
}

export async function getSkillStatus(
  paths: SkillPaths,
  bots: readonly OrcaBotSummary[],
  outboxDir: string,
  records: SkillInstallRecords = {}
): Promise<SkillSnapshot> {
  const files = await readSkillSource(paths, outboxDir)
  const rules = paths.pluginDir
    ? await readRulesComparison(paths.homeDir, join(paths.pluginDir, 'skills', SKILL_NAME, 'rules.template.md'))
    : null
  const homes = await listBotHomes(paths.botsRoot)
  const targets: SkillTarget[] = []
  for (const bot of bots) {
    const home = homes.find((h) => h.id === bot.id)
    if (!home) {
      targets.push({ botId: bot.id, botName: bot.name, status: 'noHome' })
      continue
    }
    const targetDir = skillDir(home.dir)
    targets.push({
      botId: bot.id,
      botName: bot.name,
      targetDir: displayPath(targetDir, paths.homeDir),
      status: files ? overallStatus(classifyAll(await readInstalled(targetDir), files, records[bot.id])) : 'missing'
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

/** Writes the given skill files atomically. */
async function writeSkillFiles(dir: string, latest: SkillFiles, which: readonly SkillFile[]): Promise<void> {
  for (const file of which) await writeFileAtomic(join(dir, file), latest[file])
}

/**
 * Writes the skill into the bot's home and returns the fingerprints to store for that bot.
 * Refuses to replace a copy the person edited unless `overwrite`.
 */
export async function installSkill(
  paths: SkillPaths,
  bot: OrcaBotSummary,
  outboxDir: string,
  overwrite: boolean,
  records: SkillInstallRecords,
  now: number
): Promise<SkillInstallRecord> {
  const latest = await readSkillSource(paths, outboxDir)
  if (!latest) throw new SkillInstallError('noSource', 'Skill files not found next to the plugin.')
  const home = await findBotHome(paths.botsRoot, bot.id)
  if (!home) throw new SkillInstallError('noHome', `Home folder of bot "${bot.name}" not found.`)
  const targetDir = skillDir(home)
  const installed = await readInstalled(targetDir)
  const states = classifyAll(installed, latest, records[bot.id])
  if (overallStatus(states) === 'modified' && !overwrite) {
    throw new SkillInstallError('exists', 'The installed copy of the skill was edited.')
  }
  await writeSkillFiles(
    targetDir,
    latest,
    SKILL_FILES.filter((f) => installed[f] !== latest[f])
  )
  const files = {} as Record<SkillFile, string | null>
  for (const file of SKILL_FILES) files[file] = fingerprint(latest[file])
  return { botName: bot.name, files, updatedAt: now }
}

export type SkillSyncChange = {
  botName: string
  /** Files replaced with the new version. */
  updated: SkillFile[]
  /** Files left alone because they were edited by hand (newly found this run or still pending). */
  edited: SkillFile[]
}

/**
 * Runs on every worker start. For each bot home that has the skill installed: files still
 * matching the fingerprint of what the plugin wrote are replaced with the new version; edited
 * files are left alone; missing files are not recreated. Returns the updated records (the same
 * object when nothing changed) and what happened per bot.
 */
export async function syncInstalledSkills(
  paths: SkillPaths,
  outboxDir: string,
  records: SkillInstallRecords,
  now: number
): Promise<{ records: SkillInstallRecords; changes: SkillSyncChange[] }> {
  const latest = await readSkillSource(paths, outboxDir)
  if (!latest) return { records, changes: [] }
  const next: SkillInstallRecords = { ...records }
  let changed = false
  const changes: SkillSyncChange[] = []
  for (const home of await listBotHomes(paths.botsRoot)) {
    const targetDir = skillDir(home.dir)
    const installed = await readInstalled(targetDir)
    const record = records[home.id]
    if (SKILL_FILES.every((f) => installed[f] === null)) {
      // Not installed (or removed by the person): forget it, never reinstall on our own.
      if (record) {
        delete next[home.id]
        changed = true
      }
      continue
    }
    const states = classifyAll(installed, latest, record)
    const updated = SKILL_FILES.filter((f) => states[f] === 'unmodified')
    const edited = SKILL_FILES.filter((f) => states[f] === 'modified')
    await writeSkillFiles(targetDir, latest, updated)
    const files = {} as Record<SkillFile, string | null>
    for (const file of SKILL_FILES) {
      files[file] =
        states[file] === 'current' || states[file] === 'unmodified' ? fingerprint(latest[file]) : (record?.files[file] ?? null)
    }
    const same = record && SKILL_FILES.every((f) => record.files[f] === files[f]) && record.botName === home.name
    if (!same) {
      next[home.id] = { botName: home.name, files, updatedAt: now }
      changed = true
    }
    if (updated.length > 0 || edited.length > 0) changes.push({ botName: home.name, updated, edited })
  }
  return { records: changed ? next : records, changes }
}

/** How the installed copy differs from the new version, for the guide's "View changes". */
export async function getSkillDiff(paths: SkillPaths, botId: string, outboxDir: string): Promise<SkillDiff> {
  const latest = await readSkillSource(paths, outboxDir)
  if (!latest) throw new SkillInstallError('noSource', 'Skill files not found next to the plugin.')
  const home = await findBotHome(paths.botsRoot, botId)
  if (!home) throw new SkillInstallError('noHome', 'Home folder of the bot not found.')
  const installed = await readInstalled(skillDir(home))
  const files: SkillDiff['files'] = []
  for (const file of SKILL_FILES) {
    const text = installed[file]
    if (text === latest[file]) continue
    files.push({ file, hunks: diffHunks(diffLines(text ?? '', latest[file])), ...(text === null ? { missing: true } : {}) })
  }
  return { botId, files }
}
