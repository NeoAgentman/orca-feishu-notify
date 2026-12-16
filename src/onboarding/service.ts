// Worker side of the first-run setup guide: persists progress, runs the automatic checks
// (credentials, bot capability, long connection, verification card) and installs the skill.
import type { FeishuClient } from '../feishu/client'
import type {
  OnboardingRecord,
  OnboardingSnapshot,
  OnboardingStep,
  OrcaBotSummary,
  SetupCheckId,
  SkillDiff,
  SkillSnapshot,
  WsStatusSnapshot
} from '../shared/protocol'
import type { WorkerContext } from '../worker/context'
import { errorMessage } from '../worker/context'
import type { DeliveryService } from '../worker/deliveries'
import {
  ONBOARDING_STORAGE_KEY,
  computeChecks,
  isOnboardingStep,
  parseOnboarding,
  restartOnboarding,
  setConfirmed,
  type ProbeResults
} from './state'
import { SetupVerifier, buildVerifyCard } from './verifier'
import { STORAGE_KEYS } from '../store/store'
import {
  SkillInstallError,
  displayPath,
  getSkillDiff,
  getSkillStatus,
  installSkill,
  parseSkillInstalls,
  syncInstalledSkills,
  type SkillInstallRecords,
  type SkillPaths
} from './skill-install'
import { cliDir, syncCli } from './cli-sync'

export class OnboardingService {
  private probes: ProbeResults = {}
  // Skill installs and the start-up sync run one at a time so their fingerprint writes never race.
  private skillChain: Promise<unknown> = Promise.resolve()
  readonly verifier: SetupVerifier

  constructor(
    private readonly ctx: WorkerContext,
    private readonly feishu: FeishuClient,
    private readonly deliveries: DeliveryService,
    private readonly skillPaths: SkillPaths,
    private readonly getWsStatus: () => WsStatusSnapshot,
    private readonly getBots: () => readonly OrcaBotSummary[]
  ) {
    this.verifier = new SetupVerifier({
      getRecipientOpenId: async () => (await ctx.readCredentials()).recipientOpenId,
      isListening: async () => (await this.read()).status === 'active',
      onCallbackVerified: () => this.update((r) => ({ ...r, callbackVerifiedAt: ctx.nowFn() })),
      onMessageVerified: () => this.update((r) => ({ ...r, messageVerifiedAt: ctx.nowFn() })),
      getTranslate: ctx.t,
      log: ctx.log
    })
  }

  async read(): Promise<OnboardingRecord> {
    const [raw, { creds }] = await Promise.all([
      this.ctx.orca.storage.get(ONBOARDING_STORAGE_KEY),
      this.ctx.readCredentials()
    ])
    const record = parseOnboarding(raw, Boolean(creds))
    // Persist the first decision so later config changes don't flip an upgraded user into the guide.
    if (raw == null) await this.write(record)
    return record
  }

  async snapshot(configured: boolean, replyEnabled: boolean): Promise<OnboardingSnapshot> {
    const record = await this.read()
    return {
      record,
      checks: computeChecks({ record, probes: this.probes, configured, replyEnabled, ws: this.getWsStatus() })
    }
  }

  async go(step: unknown): Promise<void> {
    if (!isOnboardingStep(step)) return
    await this.update((r) => ({ ...r, status: 'active', step: step as OnboardingStep }))
  }

  async restart(): Promise<void> {
    this.probes = {}
    await this.write(restartOnboarding())
  }

  async skip(): Promise<void> {
    await this.update((r) => ({ ...r, status: 'skipped' }))
  }

  async finish(): Promise<void> {
    await this.update((r) => ({ ...r, status: 'done', step: 'done' }))
  }

  /** After the person disconnects the app, guide them through setup again from step 2. */
  async onConfigCleared(): Promise<void> {
    this.probes = {}
    await this.write({ ...restartOnboarding(), step: 'app' })
  }

  async confirm(id: unknown, value: unknown): Promise<void> {
    if (typeof id !== 'string') return
    await this.update((r) => setConfirmed(r, id as SetupCheckId, value === true))
  }

  /**
   * Runs the network probes: credentials (tenant token), bot capability and the group list
   * (im:chat:readonly). Other permissions are proven by the verification card and events, or,
   * for urgent buzzes, cannot be checked without buzzing the person.
   */
  async runChecks(): Promise<void> {
    const { creds } = await this.ctx.readCredentials()
    if (!creds) {
      this.probes = {}
      return
    }
    this.feishu.clearTokenCache()
    try {
      await this.feishu.getTenantAccessToken(creds)
      this.probes = { credentials: { ok: true } }
    } catch (err) {
      this.probes = { credentials: { ok: false, error: errorMessage(err) } }
      return
    }
    this.probes.bot = await this.feishu.getBotInfo(creds)
    const chats = await this.feishu.listChats(creds)
    this.probes.groups = chats.ok
      ? { ok: true }
      : chats.missingScope
        ? { ok: false, missingScope: true, error: this.ctx.t()('check.groups.missingScope') }
        : { ok: false, error: chats.error }
  }

  async sendVerifyCard(): Promise<void> {
    const { creds } = await this.ctx.readCredentials()
    const t = this.ctx.t()
    if (!creds) {
      await this.update((r) => ({ ...omitVerify(r), verifyError: t('worker.notConfigured') }))
      return
    }
    const result = await this.feishu.sendCard(creds, buildVerifyCard(t))
    const now = this.ctx.nowFn()
    await this.update((r) =>
      result.status === 'sent'
        ? { ...omitVerify(r), verifySentAt: now }
        : { ...omitVerify(r), verifyError: result.error ?? t('verify.sendFailed') }
    )
  }

  async sendTest(): Promise<void> {
    const t = this.ctx.t()
    const record = await this.deliveries.dispatchReminder(
      { level: 'normal', title: t('worker.testTitle.normal'), body: t('guide.testBody') },
      'panel'
    )
    if (record.status === 'sent') {
      const now = this.ctx.nowFn()
      await this.update((r) => ({ ...r, testSentAt: now }))
    } else {
      throw new Error(record.error ?? t('test.failed', { level: t('level.normal') }))
    }
  }

  async testReceived(): Promise<void> {
    const now = this.ctx.nowFn()
    await this.update((r) => ({ ...r, testReceivedAt: now }))
  }

  async skillStatus(): Promise<SkillSnapshot> {
    const [{ outboxDir }, records] = await Promise.all([this.ctx.readSettings(), this.readSkillRecords()])
    return getSkillStatus(this.skillPaths, this.getBots(), outboxDir, records)
  }

  async installSkill(botId: unknown, overwrite: boolean): Promise<SkillSnapshot> {
    const bot = this.getBots().find((b) => b.id === botId)
    const t = this.ctx.t()
    if (!bot) throw new Error(t('skill.err.noBot'))
    await this.withSkillLock(async () => {
      const [{ outboxDir }, records] = await Promise.all([this.ctx.readSettings(), this.readSkillRecords()])
      try {
        const record = await installSkill(this.skillPaths, bot, outboxDir, overwrite, records, this.ctx.nowFn())
        await this.ctx.orca.storage.set(STORAGE_KEYS.skillInstalls, { ...records, [bot.id]: record })
      } catch (err) {
        if (err instanceof SkillInstallError) throw new Error(t(`skill.err.${err.code}`))
        throw err
      }
    })
    this.ctx.log(`[skill] Installed the feishu-notify skill for bot ${bot.name}`)
    return this.skillStatus()
  }

  async skillDiff(botId: unknown): Promise<SkillDiff> {
    const t = this.ctx.t()
    if (typeof botId !== 'string' || !this.getBots().some((b) => b.id === botId)) throw new Error(t('skill.err.noBot'))
    const { outboxDir } = await this.ctx.readSettings()
    try {
      return await getSkillDiff(this.skillPaths, botId, outboxDir)
    } catch (err) {
      if (err instanceof SkillInstallError) throw new Error(t(`skill.err.${err.code}`))
      throw err
    }
  }

  private async readSkillRecords(): Promise<SkillInstallRecords> {
    return parseSkillInstalls(await this.ctx.orca.storage.get(STORAGE_KEYS.skillInstalls))
  }

  private withSkillLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.skillChain.then(fn, fn)
    this.skillChain = run.catch(() => undefined)
    return run
  }

  /** Replaces installed skill files nobody edited with the new version; leaves edited ones alone. */
  private async syncSkills(): Promise<void> {
    await this.withSkillLock(async () => {
      const [{ outboxDir }, records] = await Promise.all([this.ctx.readSettings(), this.readSkillRecords()])
      const result = await syncInstalledSkills(this.skillPaths, outboxDir, records, this.ctx.nowFn())
      if (result.records !== records) await this.ctx.orca.storage.set(STORAGE_KEYS.skillInstalls, result.records)
      for (const change of result.changes) {
        if (change.updated.length > 0) {
          this.ctx.log(`[skill] Updated ${change.updated.join(', ')} of the feishu-notify skill for bot ${change.botName}`)
        }
        if (change.edited.length > 0) {
          this.ctx.log(
            `[skill] Kept the edited ${change.edited.join(', ')} of the feishu-notify skill for bot ${change.botName}; the setup guide's Skill step can replace it`
          )
        }
      }
    })
  }

  /**
   * Runs once per worker start: copies the CLI into the fixed folder (~/.feishu-notify/bin) that
   * the installed skill points at, then brings installed skills up to date.
   */
  async syncOnStart(): Promise<void> {
    const { pluginDir, homeDir } = this.skillPaths
    if (!pluginDir) return
    const dir = displayPath(cliDir(homeDir), homeDir)
    try {
      const written = await syncCli(pluginDir, homeDir)
      if (written.length > 0) this.ctx.log(`[cli] Copied ${written.join(', ')} to ${dir}`)
    } catch (err) {
      this.ctx.log(`[cli] Cannot copy notify.ts to ${dir}: ${errorMessage(err)}`)
    }
    try {
      await this.syncSkills()
    } catch (err) {
      this.ctx.log(`[skill] Cannot update installed skills: ${errorMessage(err)}`)
    }
  }

  private async update(fn: (r: OnboardingRecord) => OnboardingRecord): Promise<void> {
    await this.write(fn(await this.read()))
  }

  private async write(record: OnboardingRecord): Promise<void> {
    await this.ctx.orca.storage.set(ONBOARDING_STORAGE_KEY, record)
  }
}

function omitVerify(r: OnboardingRecord): OnboardingRecord {
  const { verifySentAt: _sent, verifyError: _error, ...rest } = r
  return rest
}

