// First-run setup guide: which step the person is on and what they have confirmed. Stored in the
// plugin's storage so closing and reopening the panel resumes where they left off. Pure logic.
import type {
  OnboardingRecord,
  OnboardingStep,
  SetupCheck,
  SetupCheckId,
  WsStatusSnapshot
} from '../shared/protocol'

export const ONBOARDING_STORAGE_KEY = 'feishu.onboarding'

export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  'welcome',
  'app',
  'checks',
  'settings',
  'test',
  'routes',
  'skill',
  'done'
]

/** Checks the plugin cannot detect by itself; the person ticks them after doing the step. */
export const MANUAL_CHECKS: readonly SetupCheckId[] = ['urgent', 'callback', 'messageEvent', 'published']

export function isOnboardingStep(value: unknown): value is OnboardingStep {
  return typeof value === 'string' && (ONBOARDING_STEPS as readonly string[]).includes(value)
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Reads the stored record. Without one, a plugin that is already configured (upgraded from an
 * earlier version) counts as done, so existing users never land in the guide.
 */
export function parseOnboarding(raw: unknown, configured: boolean): OnboardingRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return configured ? { status: 'done', step: 'done', confirmed: [] } : { status: 'active', step: 'welcome', confirmed: [] }
  }
  const obj = raw as Record<string, unknown>
  const status = obj.status === 'done' || obj.status === 'skipped' ? obj.status : 'active'
  const step = isOnboardingStep(obj.step) ? obj.step : 'welcome'
  const confirmed = Array.isArray(obj.confirmed)
    ? obj.confirmed.filter((c): c is SetupCheckId => typeof c === 'string' && (MANUAL_CHECKS as readonly string[]).includes(c))
    : []
  const record: OnboardingRecord = { status, step, confirmed: [...new Set(confirmed)] }
  const numbers = ['verifySentAt', 'callbackVerifiedAt', 'messageVerifiedAt', 'testSentAt', 'testReceivedAt'] as const
  for (const key of numbers) {
    const v = optionalNumber(obj[key])
    if (v !== undefined) record[key] = v
  }
  if (typeof obj.verifyError === 'string' && obj.verifyError) record.verifyError = obj.verifyError
  return record
}

export function nextStep(step: OnboardingStep): OnboardingStep {
  const i = ONBOARDING_STEPS.indexOf(step)
  return ONBOARDING_STEPS[Math.min(ONBOARDING_STEPS.length - 1, i + 1)] ?? 'done'
}

export function previousStep(step: OnboardingStep): OnboardingStep {
  const i = ONBOARDING_STEPS.indexOf(step)
  return ONBOARDING_STEPS[Math.max(0, i - 1)] ?? 'welcome'
}

export function restartOnboarding(): OnboardingRecord {
  return { status: 'active', step: 'welcome', confirmed: [] }
}

export function setConfirmed(record: OnboardingRecord, id: SetupCheckId, value: boolean): OnboardingRecord {
  if (!(MANUAL_CHECKS as readonly string[]).includes(id)) return record
  const set = new Set(record.confirmed)
  if (value) set.add(id)
  else set.delete(id)
  return { ...record, confirmed: [...set] }
}

/** Results of the network probes run on demand from the checks step (kept in memory only). */
export type ProbeResults = {
  credentials?: { ok: boolean; error?: string }
  bot?: { ok: boolean; appName?: string; error?: string }
  /** Group list read (needs im:chat:readonly). `missingScope` when that permission is missing. */
  groups?: { ok: boolean; missingScope?: boolean; error?: string }
}

/**
 * Builds the checklist shown in step 3. `ok` means detected automatically, `confirmed` means
 * the person ticked it, `todo` means neither yet, `fail` carries the error the plugin saw.
 */
export function computeChecks(input: {
  record: OnboardingRecord
  probes: ProbeResults
  configured: boolean
  replyEnabled: boolean
  ws: WsStatusSnapshot
}): SetupCheck[] {
  const { record, probes, configured, replyEnabled, ws } = input
  const confirmed = new Set(record.confirmed)
  const manual = (id: SetupCheckId, detectedAt?: number): SetupCheck =>
    detectedAt ? { id, state: 'ok', auto: true } : { id, state: confirmed.has(id) ? 'confirmed' : 'todo', auto: false }

  const credentials: SetupCheck = !configured
    ? { id: 'credentials', state: 'fail', auto: true }
    : probes.credentials
      ? probes.credentials.ok
        ? { id: 'credentials', state: 'ok', auto: true }
        : { id: 'credentials', state: 'fail', auto: true, detail: probes.credentials.error }
      : { id: 'credentials', state: 'todo', auto: true }

  const bot: SetupCheck = probes.bot
    ? probes.bot.ok
      ? { id: 'bot', state: 'ok', auto: true, ...(probes.bot.appName ? { detail: probes.bot.appName } : {}) }
      : { id: 'bot', state: 'fail', auto: true, detail: probes.bot.error }
    : { id: 'bot', state: 'todo', auto: true }

  const longConnection: SetupCheck = !replyEnabled
    ? { id: 'longConnection', state: 'off', auto: true }
    : ws.phase === 'connected'
      ? { id: 'longConnection', state: 'ok', auto: true }
      : ws.phase === 'error' || ws.phase === 'reconnecting'
        ? { id: 'longConnection', state: 'fail', auto: true, ...(ws.lastError ? { detail: ws.lastError } : {}) }
        : { id: 'longConnection', state: 'todo', auto: true }

  const send: SetupCheck = record.verifySentAt
    ? { id: 'send', state: 'ok', auto: true }
    : record.verifyError
      ? { id: 'send', state: 'fail', auto: true, detail: record.verifyError }
      : { id: 'send', state: 'todo', auto: true }

  const groups: SetupCheck = probes.groups
    ? probes.groups.ok
      ? { id: 'groups', state: 'ok', auto: true }
      : { id: 'groups', state: 'fail', auto: true, ...(probes.groups.error ? { detail: probes.groups.error } : {}) }
    : { id: 'groups', state: 'todo', auto: true }

  // A delivered message proves the app version with the bot is published and available to you.
  const published: SetupCheck = record.verifySentAt
    ? { id: 'published', state: 'ok', auto: true }
    : manual('published')

  return [
    credentials,
    bot,
    published,
    longConnection,
    send,
    groups,
    manual('callback', record.callbackVerifiedAt),
    manual('messageEvent', record.messageVerifiedAt),
    manual('urgent')
  ]
}
