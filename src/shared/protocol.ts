// Shared types for Feishu Notify: the panel <-> worker request/event contract (declared on the
// `orca` module so both sides are typed end to end) and the records kept in plugin storage.
// Storage records are `type` aliases (not interfaces) so they are assignable to Orca's JsonValue.
import type { DiffHunk } from './diff'

export type FeishuDomain = 'feishu' | 'lark'

export type ReminderLevel = 'normal' | 'urgent' | 'phone'

export type DeliveryStatus = 'sent' | 'partial' | 'failed' | 'deduped' | 'rejected'

export type DeliverySource = 'panel' | 'outbox' | 'needs-you'

/**
 * Optional sender-declared category on direct messages, used with per-outbox policies to catch
 * accidental sends. It is not cryptographic authentication.
 */
export type ReminderCategory = 'fault' | 'notice' | 'general'

/** Direct-message rule for a per-sender outbox. */
export type DmMode = 'none' | 'categories' | 'all'

/** Per-sender outbox folder and its permissions, stored locally in plugin storage. */
export type OutboxConfig = {
  id: string
  /** Display name used in Records and on cards (trusted identity from folder ownership). */
  label: string
  /** Outbox folder path (supports `~`). */
  dir: string
  enabled: boolean
  dmMode: DmMode
  /** Allowed direct-message categories when `dmMode` is `categories`. */
  dmCategories: ReminderCategory[]
  /** Route names this outbox may send to; empty forbids all group routes. */
  allowedRoutes: string[]
  /** Highest level sent; higher levels are downgraded to this level instead of dropped. */
  maxLevel: ReminderLevel
}

export type ReminderPayload = {
  level: ReminderLevel
  title: string
  body: string
  url?: string
  dedupeKey?: string
  /** Optional sender name displayed on the reminder card. */
  from?: string
  /** Optional route name; the reminder goes to that route's group instead of the direct chat. */
  to?: string
  /** Message format; absent means `card`. */
  format?: ReminderFormat
  /** Optional sender-declared category (`fault`, `notice`, `general`). */
  category?: ReminderCategory
}

/** `card`: an interactive card (default). `post`: a Feishu rich text message, like a normal chat message. */
export type ReminderFormat = 'card' | 'post'

/** A group chat the bot is in, as listed by GET /open-apis/im/v1/chats. */
export type FeishuChatSummary = {
  chatId: string
  name: string
  avatar?: string
}

/** A named route: reminders sent with `--to <name>` go to this group chat. Stored locally only. */
export type RouteConfig = {
  name: string
  chatId: string
  /** Group name when the route was saved (refreshed whenever the group list is reloaded). */
  chatName: string
}

/** The bot's group chats as last loaded for the panel (kept in worker memory only). */
export type ChatListState = {
  chats: FeishuChatSummary[]
  loadedAt?: number
  error?: string
  /** True when the app lacks `im:chat:readonly`. */
  missingScope?: boolean
}

export type OrcaBotSummary = {
  id: string
  name: string
  agent?: string
  paused?: boolean
}

export type DeliveryRecord = {
  id: string
  timestamp: number
  level: ReminderLevel
  title: string
  source: DeliverySource
  status: DeliveryStatus
  messageId?: string
  error?: string
  dedupeKey?: string
  /** Route the reminder asked for (`to`); absent for direct-chat reminders. */
  route?: string
  /** Group the reminder was posted to; absent when it went to the direct chat. */
  chatName?: string
  /** Why a routed reminder went to the direct chat instead of its group. */
  fallback?: string
  /** True when the group card was posted but the urgent buzz was sent through a direct-chat copy. */
  urgentDm?: boolean
  /** Trusted per-sender outbox id, when the file came from a configured outbox. */
  outboxId?: string
  /** Snapshot of the outbox display label at delivery time. */
  outboxLabel?: string
  /** True when the file came from the legacy shared outbox (distinct from pre-upgrade records). */
  legacyOutbox?: boolean
  /** Bot name for Needs you deliveries (absent on pre-upgrade records). */
  botName?: string
  /** Validated sender-declared category, if present. */
  category?: ReminderCategory
  /** Original requested level when clamped down to the outbox's `maxLevel`. */
  downgradedFrom?: ReminderLevel
  /** True when a route failed or was missing and DM fallback was blocked by outbox policy. */
  fallbackDenied?: boolean
}

export type ReplySource = 'button' | 'quote'
export type ReplyStatus = 'replied' | 'duplicate' | 'rejected' | 'failed'

export type ReplyRecord = {
  id: string
  timestamp: number
  itemNumber: number
  askEventId?: string
  /** Bot name that owns the Needs you item (absent on pre-upgrade records). */
  botName?: string
  answer: string
  source: ReplySource
  status: ReplyStatus
  error?: string
}

export type WsConnectionPhase =
  | 'disabled'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'

export type WsStatusSnapshot = {
  phase: WsConnectionPhase
  lastConnectedAt?: number
  lastEventAt?: number
  lastError?: string
  reconnectAttempt: number
}

export type QrSessionPhase =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'domain_switched'
  | 'succeeded'
  | 'expired'
  | 'denied'
  | 'cancelled'
  | 'error'

export type QrSessionState = {
  sessionId: string | null
  phase: QrSessionPhase
  domain: FeishuDomain
  qrSvgDataUri?: string
  userCode?: string
  expiresAt?: number
  message?: string
}

/** Steps of the first-run setup guide, in order. */
export type OnboardingStep = 'welcome' | 'app' | 'checks' | 'settings' | 'test' | 'routes' | 'skill' | 'done'

/** `active`: the guide is shown; `done`: finished (or configured before the guide existed); `skipped`: dismissed. */
export type OnboardingStatus = 'active' | 'done' | 'skipped'

export type SetupCheckId =
  | 'credentials'
  | 'bot'
  | 'published'
  | 'longConnection'
  | 'send'
  | 'groups'
  | 'callback'
  | 'messageEvent'
  | 'urgent'

export type SetupCheck = {
  id: SetupCheckId
  /** ok: detected; confirmed: ticked by the person; todo: not yet; fail: detected a problem; off: feature disabled. */
  state: 'ok' | 'confirmed' | 'todo' | 'fail' | 'off'
  /** True when the plugin can detect this item itself. */
  auto: boolean
  detail?: string
}

/** Persisted guide progress (storage key `feishu.onboarding`). Never contains message text. */
export type OnboardingRecord = {
  status: OnboardingStatus
  step: OnboardingStep
  /** Manual checks the person ticked. */
  confirmed: SetupCheckId[]
  /** When the setup verification card was delivered. */
  verifySentAt?: number
  verifyError?: string
  /** When a click on the verification card's button arrived over the long connection. */
  callbackVerifiedAt?: number
  /** When a direct message from the owner arrived over the long connection. */
  messageVerifiedAt?: number
  testSentAt?: number
  /** When the person confirmed they received the test reminder. */
  testReceivedAt?: number
}

export type OnboardingSnapshot = {
  record: OnboardingRecord
  checks: SetupCheck[]
}

/**
 * - `outdated`: an older version the plugin wrote, not edited since (updated on the next start).
 * - `modified`: the installed copy was edited, so the plugin does not replace it on its own.
 */
export type SkillTargetStatus = 'missing' | 'current' | 'outdated' | 'modified' | 'noHome'

export type SkillTarget = {
  botId: string
  botName: string
  /** Where the skill goes, `~`-shortened for display; absent when the bot's home was not found. */
  targetDir?: string
  status: SkillTargetStatus
}

export type SkillSnapshot = {
  /** False when the skill files could not be found next to the plugin. */
  sourceFound: boolean
  /** The CLI copy the skill runs (`~/.feishu-notify/bin/notify.ts`), `~`-shortened. */
  cliPath: string
  /** Skill source folder, `~`-shortened, for the manual copy instructions. */
  sourceDir?: string
  targets: SkillTarget[]
  /** How ~/.feishu-notify/rules.md compares with the bundled template; absent when it does not exist. */
  rules?: SkillRulesInfo
}

/** How each skill file installed for a bot differs from the new version (only files that differ). */
export type SkillDiff = {
  botId: string
  files: { file: string; hunks: DiffHunk[]; missing?: boolean }[]
}

export type SkillRulesInfo = {
  /** Version marker in rules.md, or null when it has none (written from the first template). */
  version: number | null
  templateVersion: number
  outdated: boolean
  /** Section headings the template has and rules.md lacks. */
  newSections: string[]
}

export type PluginStateSnapshot = {
  /** Plugin version from the manifest. */
  version: string
  configured: boolean
  hasAppSecret: boolean
  appIdMasked: string
  /** Non-secret App ID used to construct Feishu Open Platform console deep links. */
  appId?: string
  domain: FeishuDomain
  recipientOpenId: string
  outboxDir: string
  /** Fallback outbox scan interval; the folder is watched, so new files go out almost at once. */
  scanIntervalSeconds: number
  /** Days to keep files in sent/ and failed/; 0 means never clean up. */
  retentionDays: number
  /** Language setting as stored (`auto` follows Orca / system). */
  language: 'auto' | 'zh' | 'en'
  /** Effective language for all fixed text. */
  lang: 'zh' | 'en'
  needsYouEnabled: boolean
  /** Selected Orca bots for Needs you push & Feishu reply. */
  selectedBots: string[]
  /** Local Orca bots discovered via `orca bot list --json`. */
  availableBots: OrcaBotSummary[]
  needsYouLastError?: string
  needsYouGroup?: { route: string; chatId: string; paused: boolean }
  replyEnabled: boolean
  ws: WsStatusSnapshot
  qr: QrSessionState
  history: DeliveryRecord[]
  replyHistory: ReplyRecord[]
  onboarding: OnboardingSnapshot
  /** Configured reminder routes (`--to <name>` -> group chat). */
  routes: RouteConfig[]
  /** Configured per-sender outboxes and their permissions. */
  outboxes: OutboxConfig[]
  /** Whether the legacy shared `outboxDir` is still watched (default true). */
  legacyOutboxEnabled: boolean
  chatList: ChatListState
}

export type ManualConfigInput = {
  appId: string
  /** Optional when updating an existing config; blank keeps the stored secret. */
  appSecret?: string
  recipientOpenId: string
  domain: FeishuDomain
}

export type SendTestInput = {
  level: ReminderLevel
  /** Required to be true for phone urgent tests. */
  confirmed?: boolean
}

export type SendTestOutput = {
  record: DeliveryRecord
}

/** Outbox settings edited in the sidebar; only the fields given are changed. Numbers may arrive as text. */
export type OutboxSettingsInput = {
  outboxDir?: string
  scanIntervalSeconds?: number | string
  retentionDays?: number | string
}

export type SaveOutboxOutput = {
  state: PluginStateSnapshot
  /** Fields whose saved value actually changed. */
  changed: ('outboxDir' | 'scanIntervalSeconds' | 'retentionDays')[]
  /** Files removed by the immediate cleanup run (when the folder or retention changed). */
  deleted: number
}

/** Top-level panel tabs (the setup guide replaces them while it is active). */
export type PanelView = 'records' | 'settings'

declare module 'orca' {
  interface PluginRequests {
    'state.get': { output: PluginStateSnapshot }
    'qr.start': { input: { domain?: FeishuDomain }; output: QrSessionState }
    'qr.cancel': { output: QrSessionState }
    'config.saveManual': { input: ManualConfigInput; output: PluginStateSnapshot }
    'config.clear': { output: PluginStateSnapshot }
    'settings.setNeedsYou': { input: { enabled: boolean }; output: PluginStateSnapshot }
    'settings.setNeedsYouTarget': {
      input: { mode: 'direct' } | { mode: 'group'; route: string; chatId: string; confirmed: true }
      output: PluginStateSnapshot
    }
    'settings.setSelectedBots': { input: { bots: string[] }; output: PluginStateSnapshot }
    'settings.saveOutbox': { input: OutboxSettingsInput; output: SaveOutboxOutput }
    'bots.refresh': { output: PluginStateSnapshot }
    'settings.setReplyEnabled': { input: { enabled: boolean }; output: PluginStateSnapshot }
    'ws.reconnect': { output: PluginStateSnapshot }
    'notify.test': { input: SendTestInput; output: SendTestOutput }
    'outbox.scanNow': { output: { processed: number; pending: number } }
    'outbox.cleanupNow': { output: { deleted: number } }
    'settings.setLanguage': { input: { language: 'auto' | 'zh' | 'en' }; output: PluginStateSnapshot }
    'ui.reportLocale': { input: { locale: string }; output: PluginStateSnapshot }
    'panel.selectTab': { input: { tab: PanelView }; output: { ok: boolean } }
    'onboarding.go': { input: { step: OnboardingStep }; output: PluginStateSnapshot }
    'onboarding.restart': { output: PluginStateSnapshot }
    'onboarding.skip': { output: PluginStateSnapshot }
    'onboarding.finish': { output: PluginStateSnapshot }
    'onboarding.runChecks': { output: PluginStateSnapshot }
    'onboarding.sendVerifyCard': { output: PluginStateSnapshot }
    'onboarding.confirm': { input: { id: SetupCheckId; value: boolean }; output: PluginStateSnapshot }
    'onboarding.sendTest': { output: PluginStateSnapshot }
    'onboarding.testReceived': { output: PluginStateSnapshot }
    'chats.refresh': { output: PluginStateSnapshot }
    'routes.save': { input: RouteConfig; output: PluginStateSnapshot }
    'routes.delete': { input: { name: string }; output: PluginStateSnapshot }
    'routes.test': { input: { name: string }; output: SendTestOutput }
    'outboxes.save': { input: OutboxConfig; output: PluginStateSnapshot }
    'outboxes.delete': { input: { id: string }; output: PluginStateSnapshot }
    'outboxes.setLegacyEnabled': { input: { enabled: boolean }; output: PluginStateSnapshot }
    'skill.status': { output: SkillSnapshot }
    'skill.install': { input: { botId: string; overwrite?: boolean }; output: SkillSnapshot }
    'skill.diff': { input: { botId: string }; output: SkillDiff }
  }

  interface PluginPanelEvents {
    'state.changed': PluginStateSnapshot
    'qr.changed': QrSessionState
    'panel.tab': { tab: PanelView }
  }
}
