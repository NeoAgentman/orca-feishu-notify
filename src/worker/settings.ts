// Reads and normalizes the plugin's Orca settings (declared in orca-plugin.json) and its stored
// Feishu credentials. Pure helpers here; the worker passes in what Orca returns.
import type { FeishuDomain } from '../shared/protocol'
import type { FeishuCredentials } from '../feishu/client'
import { normalizeLanguageSetting, type LanguageSetting } from '../i18n'
import { DEFAULT_OUTBOX_DIR } from '../outbox/scan'
import { normalizeRetentionDays } from '../outbox/cleanup'
import { SCAN_INTERVAL_RANGE } from '../outbox/settings-input'
import { parseStoredConfig } from '../store/store'

export const DEFAULT_SCAN_INTERVAL_SECONDS = 60
export const DEFAULT_NEEDS_YOU_INTERVAL_SECONDS = 30
export const MIN_NEEDS_YOU_INTERVAL_SECONDS = 10

export type PluginSettings = {
  outboxDir: string
  scanIntervalSeconds: number
  retentionDays: number
  needsYouEnabled: boolean
  /**
   * Legacy (v0.1) single-bot setting. Only read to migrate it once into the stored bot list
   * (`feishu.selectedBots`); the panel no longer edits it.
   */
  needsYouBotName: string
  needsYouIntervalSeconds: number
  replyEnabled: boolean
  language: LanguageSetting
}

/** Normalizes raw values from `orca.settings.get()`, falling back to the manifest defaults. */
export function normalizeSettings(all: Record<string, unknown>): PluginSettings {
  const outboxDir =
    typeof all.outboxDir === 'string' && all.outboxDir.trim() ? all.outboxDir.trim() : DEFAULT_OUTBOX_DIR
  const scanIntervalSeconds =
    typeof all.scanIntervalSeconds === 'number' && all.scanIntervalSeconds >= SCAN_INTERVAL_RANGE.min
      ? Math.min(SCAN_INTERVAL_RANGE.max, Math.floor(all.scanIntervalSeconds))
      : DEFAULT_SCAN_INTERVAL_SECONDS
  const needsYouBotName =
    typeof all.needsYouBotName === 'string' && all.needsYouBotName.trim() ? all.needsYouBotName.trim() : ''
  const needsYouIntervalSeconds =
    typeof all.needsYouIntervalSeconds === 'number' && all.needsYouIntervalSeconds >= MIN_NEEDS_YOU_INTERVAL_SECONDS
      ? Math.floor(all.needsYouIntervalSeconds)
      : DEFAULT_NEEDS_YOU_INTERVAL_SECONDS
  return {
    outboxDir,
    scanIntervalSeconds,
    retentionDays: normalizeRetentionDays(all.retentionDays),
    needsYouEnabled: all.needsYouEnabled === true,
    needsYouBotName,
    needsYouIntervalSeconds,
    replyEnabled: all.replyEnabled !== false,
    language: normalizeLanguageSetting(all.language)
  }
}

export type CredentialInfo = {
  /** Complete credentials, or null while App ID, App Secret or recipient open_id is missing. */
  creds: FeishuCredentials | null
  appId: string
  hasAppSecret: boolean
  domain: FeishuDomain
  recipientOpenId: string
}

/** Combines the secrets (App ID / Secret) with the stored, non-secret config. */
export function buildCredentialInfo(
  rawConfig: unknown,
  appIdRaw: string | null | undefined,
  appSecretRaw: string | null | undefined
): CredentialInfo {
  const stored = parseStoredConfig(rawConfig)
  const appId = (appIdRaw ?? '').trim()
  const appSecret = (appSecretRaw ?? '').trim()
  const creds =
    appId && appSecret && stored.recipientOpenId
      ? { appId, appSecret, recipientOpenId: stored.recipientOpenId, domain: stored.domain }
      : null
  return {
    creds,
    appId,
    hasAppSecret: appSecret.length > 0,
    domain: stored.domain,
    recipientOpenId: stored.recipientOpenId
  }
}

/** Best-effort system locale: POSIX env vars, then the JS runtime's default locale. */
export function systemLocale(): string {
  const env = typeof process !== 'undefined' ? process.env : {}
  const fromEnv = env.LC_ALL || env.LC_MESSAGES || env.LANG
  if (fromEnv && fromEnv !== 'C' && fromEnv !== 'POSIX') return fromEnv
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return ''
  }
}
