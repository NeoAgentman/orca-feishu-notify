// Feishu / Lark scan-to-create app registration (OAuth 2.0 Device Flow).
// Matches official @larksuiteoapi/node-sdk registration flow:
// - POST application/x-www-form-urlencoded to /oauth/v1/app/registration
// - QR URL carries from=sdk&source=node-sdk/orca-feishu-notify&tp=sdk + name/desc/addons
// - Poll sends { action: 'poll', device_code } (no tp=ob_app mismatch)
// - Logs begin/poll diagnostics via `log` with all secrets redacted.
import { randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import type { FeishuDomain, QrSessionState } from '../shared/protocol'
import { renderQrSvgDataUri } from './qrcode'
import { defaultTranslate, type MessageKey, type MessageParams, type Translate } from '../i18n'

export const REGISTRATION_PATH = '/oauth/v1/app/registration'

export const ACCOUNTS_BASE_URLS: Record<FeishuDomain, string> = {
  feishu: 'https://accounts.feishu.cn',
  lark: 'https://accounts.larksuite.com'
}

export const DEFAULT_APP_PRESET = {
  name: 'Feishu Notify',
  desc: 'Send important reminders from Orca to your Feishu / Lark'
} as const

// Verified Feishu Open Platform tenant permission scopes for sending cards, buzzes,
// and receiving DM quoted replies to Needs you cards.
export const REQUIRED_TENANT_SCOPES = [
  'im:message',
  'im:message:send_as_bot',
  'im:message.p2p_msg:readonly',
  'im:message.urgent',
  'im:message.urgent:sms',
  'im:message.urgent:phone'
] as const

export const REQUIRED_TENANT_EVENTS = ['im.message.receive_v1'] as const
export const REQUIRED_CALLBACKS = ['card.action.trigger'] as const

export interface AddonsPayload {
  preset?: boolean
  scopes?: {
    tenant?: readonly string[]
    user?: readonly string[]
  }
  events?: {
    items?: {
      tenant?: readonly string[]
      user?: readonly string[]
    }
  }
  callbacks?: {
    items?: readonly string[]
  }
}

export function encodeAddons(addons: AddonsPayload): string {
  const json = JSON.stringify(addons)
  return gzipSync(Buffer.from(json, 'utf8'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function buildVerificationUrl(
  baseVerificationUri: string,
  options?: {
    appName?: string
    appDesc?: string
    tenantScopes?: readonly string[]
    source?: string
  }
): string {
  const url = new URL(baseVerificationUri)
  // Align with @larksuiteoapi/node-sdk registerApp URL params so Feishu's launcher
  // page binds the created app credentials back to this device_code session.
  url.searchParams.set('from', 'sdk')
  url.searchParams.set('source', options?.source ?? 'node-sdk/orca-feishu-notify')
  url.searchParams.set('tp', 'sdk')
  url.searchParams.set('name', options?.appName ?? DEFAULT_APP_PRESET.name)
  url.searchParams.set('desc', options?.appDesc ?? DEFAULT_APP_PRESET.desc)
  const scopes = options?.tenantScopes ?? REQUIRED_TENANT_SCOPES
  const addons = encodeAddons({
    preset: false,
    scopes: { tenant: [...scopes] },
    events: { items: { tenant: [...REQUIRED_TENANT_EVENTS] } },
    callbacks: { items: [...REQUIRED_CALLBACKS] }
  })
  url.searchParams.set('addons', addons)
  return url.toString()
}

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

export interface QrAuthSuccess {
  appId: string
  appSecret: string
  recipientOpenId?: string
  domain: FeishuDomain
}

export interface QrAuthManagerOptions {
  fetchFn?: FetchLike
  renderQr?: (url: string) => string
  sleepFn?: (ms: number, signal: AbortSignal) => Promise<void>
  nowFn?: () => number
  onStateChange?: (state: QrSessionState) => void
  onSuccess?: (result: QrAuthSuccess) => Promise<void> | void
  log?: (message: string) => void
  /** Returns the translator for status messages; defaults to English. */
  getTranslate?: () => Translate
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function deviceCodePrefix(deviceCode: string): string {
  return deviceCode.slice(0, 6)
}

function summarizeResponseForLog(res: Record<string, unknown>): string {
  const keys = Object.keys(res).sort()
  const parts: string[] = [`keys=[${keys.join(',')}]`]
  if (typeof res.error === 'string' && res.error) {
    parts.push(`error=${res.error}`)
  }
  if (typeof res.code === 'number') {
    parts.push(`code=${res.code}`)
  }
  if (typeof res.error_description === 'string' && res.error_description) {
    parts.push(`desc="${res.error_description.slice(0, 120)}"`)
  }
  if (typeof res.client_id === 'string' && res.client_id) {
    parts.push(`has_client_id=true`)
  }
  if (typeof res.client_secret === 'string' && res.client_secret) {
    parts.push(`has_client_secret=true(redacted)`)
  }
  if (res.user_info && typeof res.user_info === 'object') {
    const ui = res.user_info as Record<string, unknown>
    const brand = typeof ui.tenant_brand === 'string' ? ui.tenant_brand : ''
    const hasOpenId = typeof ui.open_id === 'string' && ui.open_id.length > 0
    parts.push(`user_info={brand:${brand || 'none'},has_open_id:${hasOpenId}}`)
  }
  return parts.join(' ')
}

interface RegistrationHttpResult {
  status: number
  data: Record<string, unknown>
}

async function postRegistrationForm(
  fetchFn: FetchLike,
  domain: FeishuDomain,
  params: Record<string, string>,
  signal: AbortSignal
): Promise<RegistrationHttpResult> {
  const url = `${ACCOUNTS_BASE_URLS[domain]}${REGISTRATION_PATH}`
  const resp = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal
  })
  const text = await resp.text()
  if (!text) {
    if (!resp.ok) {
      throw new Error(`Registration endpoint returned HTTP ${resp.status}`)
    }
    return { status: resp.status, data: {} }
  }
  try {
    return { status: resp.status, data: JSON.parse(text) as Record<string, unknown> }
  } catch {
    throw new Error(`Registration endpoint returned non-JSON response (HTTP ${resp.status})`)
  }
}

export class QrAuthManager {
  private readonly fetchFn: FetchLike
  private readonly renderQr: (url: string) => string
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly nowFn: () => number
  private readonly onStateChange?: (state: QrSessionState) => void
  private readonly onSuccess?: (result: QrAuthSuccess) => Promise<void> | void
  private readonly log?: (message: string) => void

  private controller: AbortController | null = null
  private state: QrSessionState = {
    sessionId: null,
    phase: 'idle',
    domain: 'feishu'
  }

  constructor(options: QrAuthManagerOptions = {}) {
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
    this.renderQr = options.renderQr ?? ((url) => renderQrSvgDataUri(url))
    this.sleepFn = options.sleepFn ?? defaultSleep
    this.nowFn = options.nowFn ?? Date.now
    this.onStateChange = options.onStateChange
    this.onSuccess = options.onSuccess
    this.log = options.log
    this.getTranslate = options.getTranslate ?? (() => defaultTranslate)
  }

  private readonly getTranslate: () => Translate

  private t(key: MessageKey, params?: MessageParams): string {
    return this.getTranslate()(key, params)
  }

  getState(): QrSessionState {
    return { ...this.state }
  }

  private setState(next: QrSessionState): QrSessionState {
    this.state = next
    this.onStateChange?.({ ...next })
    return { ...next }
  }

  cancel(): QrSessionState {
    if (this.controller) {
      this.controller.abort()
      this.controller = null
    }
    this.log?.('[qr] Session cancelled by user')
    return this.setState({
      sessionId: this.state.sessionId,
      phase: 'cancelled',
      domain: this.state.domain,
      message: this.t('qrmsg.cancelled')
    })
  }

  dispose(): void {
    if (this.controller) {
      this.controller.abort()
      this.controller = null
    }
  }

  async start(domain: FeishuDomain = 'feishu'): Promise<QrSessionState> {
    if (this.controller) {
      this.controller.abort()
      this.controller = null
    }

    const sessionId = randomUUID()
    const controller = new AbortController()
    this.controller = controller

    this.log?.(`[qr] Starting registration session=${sessionId.slice(0, 8)} domain=${domain}`)

    this.setState({
      sessionId,
      phase: 'starting',
      domain,
      message: this.t('qrmsg.initializing')
    })

    try {
      const { status: initStatus, data: initRes } = await postRegistrationForm(
        this.fetchFn,
        domain,
        { action: 'init' },
        controller.signal
      )
      const methods = Array.isArray(initRes.supported_auth_methods)
        ? initRes.supported_auth_methods
        : []
      this.log?.(`[qr] init HTTP ${initStatus} methods=[${methods.join(',')}]`)
      if (methods.length > 0 && !methods.includes('client_secret')) {
        throw new Error(
          `Registration environment does not support client_secret auth (supported: ${methods.join(', ')})`
        )
      }

      const { status: beginStatus, data: beginRes } = await postRegistrationForm(
        this.fetchFn,
        domain,
        {
          action: 'begin',
          archetype: 'PersonalAgent',
          auth_method: 'client_secret',
          request_user_info: 'open_id'
        },
        controller.signal
      )

      const deviceCode = typeof beginRes.device_code === 'string' ? beginRes.device_code : ''
      const verificationUri =
        typeof beginRes.verification_uri_complete === 'string'
          ? beginRes.verification_uri_complete
          : ''
      const intervalSec =
        typeof beginRes.interval === 'number' && beginRes.interval > 0 ? beginRes.interval : 5
      // Real Feishu API returns `expires_in` (RFC 8628); fall back to `expire_in` or 600s.
      const expireInSec =
        typeof beginRes.expires_in === 'number' && beginRes.expires_in > 0
          ? beginRes.expires_in
          : typeof beginRes.expire_in === 'number' && beginRes.expire_in > 0
            ? beginRes.expire_in
            : 600
      const userCode = typeof beginRes.user_code === 'string' ? beginRes.user_code : undefined

      this.log?.(
        `[qr] begin HTTP ${beginStatus} device_code=${deviceCode ? `${deviceCodePrefix(deviceCode)}...` : 'missing'} ` +
          `user_code=${userCode ?? 'none'} interval=${intervalSec}s expires_in=${expireInSec}s ` +
          `${summarizeResponseForLog(beginRes)}`
      )

      if (!deviceCode || !verificationUri) {
        const errDesc =
          typeof beginRes.error_description === 'string'
            ? beginRes.error_description
            : typeof beginRes.error === 'string'
              ? beginRes.error
              : 'Missing device_code or verification_uri_complete'
        throw new Error(`Feishu registration begin failed: ${errDesc}`)
      }

      const qrUrl = buildVerificationUrl(verificationUri)
      const qrSvgDataUri = this.renderQr(qrUrl)
      const expiresAt = this.nowFn() + expireInSec * 1000

      const readyState = this.setState({
        sessionId,
        phase: 'ready',
        domain,
        qrSvgDataUri,
        ...(userCode ? { userCode } : {}),
        expiresAt,
        message: this.t('qrmsg.scan')
      })

      void this.pollLoop({
        sessionId,
        deviceCode,
        initialDomain: domain,
        intervalSec,
        expiresAt,
        qrSvgDataUri,
        userCode,
        signal: controller.signal
      })

      return readyState
    } catch (err) {
      if (controller.signal.aborted) {
        return this.getState()
      }
      const message = err instanceof Error ? err.message : String(err)
      this.log?.(`[qr] start failed: ${message}`)
      return this.setState({
        sessionId,
        phase: 'error',
        domain,
        message: this.t('qrmsg.error', { error: message })
      })
    }
  }

  private async pollLoop(ctx: {
    sessionId: string
    deviceCode: string
    initialDomain: FeishuDomain
    intervalSec: number
    expiresAt: number
    qrSvgDataUri: string
    userCode?: string
    signal: AbortSignal
  }): Promise<void> {
    let currentDomain: FeishuDomain = ctx.initialDomain
    let domainSwitched = false
    let intervalMs = Math.max(1, ctx.intervalSec) * 1000
    let pollAttempt = 0
    let immediateNext = false

    while (!ctx.signal.aborted) {
      if (this.nowFn() >= ctx.expiresAt) {
        this.log?.(`[qr] poll ended: local expiry reached after ${pollAttempt} attempts`)
        this.setState({
          sessionId: ctx.sessionId,
          phase: 'expired',
          domain: currentDomain,
          message: this.t('qrmsg.expired')
        })
        return
      }

      if (!immediateNext) {
        try {
          await this.sleepFn(intervalMs, ctx.signal)
        } catch {
          this.log?.(`[qr] poll ended: aborted while sleeping (attempt ${pollAttempt})`)
          return
        }
      }
      immediateNext = false
      if (ctx.signal.aborted) {
        this.log?.(`[qr] poll ended: aborted before request (attempt ${pollAttempt})`)
        return
      }

      pollAttempt++
      let httpStatus: number
      let res: Record<string, unknown>
      try {
        const result = await postRegistrationForm(
          this.fetchFn,
          currentDomain,
          {
            action: 'poll',
            device_code: ctx.deviceCode
          },
          ctx.signal
        )
        httpStatus = result.status
        res = result.data
      } catch (err) {
        if (ctx.signal.aborted) {
          this.log?.(`[qr] poll ended: aborted during request (attempt ${pollAttempt})`)
          return
        }
        this.log?.(
          `[qr] poll #${pollAttempt} domain=${currentDomain} transient error: ${err instanceof Error ? err.message : String(err)}`
        )
        continue
      }

      this.log?.(
        `[qr] poll #${pollAttempt} domain=${currentDomain} HTTP ${httpStatus} ${summarizeResponseForLog(res)}`
      )

      const userInfo =
        res.user_info && typeof res.user_info === 'object'
          ? (res.user_info as Record<string, unknown>)
          : undefined

      if (userInfo?.tenant_brand === 'lark' && !domainSwitched) {
        currentDomain = 'lark'
        domainSwitched = true
        this.log?.('[qr] Detected tenant_brand=lark, switching polling host to accounts.larksuite.com')
        this.setState({
          sessionId: ctx.sessionId,
          phase: 'domain_switched',
          domain: currentDomain,
          qrSvgDataUri: ctx.qrSvgDataUri,
          ...(ctx.userCode ? { userCode: ctx.userCode } : {}),
          expiresAt: ctx.expiresAt,
          message: this.t('qrmsg.larkDetected')
        })
        // If credentials weren't already included in this response, re-poll Lark immediately
        if (!res.client_id || !res.client_secret) {
          immediateNext = true
          continue
        }
      }

      const clientId = typeof res.client_id === 'string' ? res.client_id : ''
      const clientSecret = typeof res.client_secret === 'string' ? res.client_secret : ''
      if (clientId && clientSecret) {
        const recipientOpenId =
          typeof userInfo?.open_id === 'string' && userInfo.open_id.trim()
            ? userInfo.open_id.trim()
            : undefined
        this.log?.(
          `[qr] poll ended: succeeded on attempt #${pollAttempt} domain=${currentDomain} ` +
            `has_open_id=${Boolean(recipientOpenId)}`
        )
        try {
          await this.onSuccess?.({
            appId: clientId,
            appSecret: clientSecret,
            recipientOpenId,
            domain: currentDomain
          })
          this.setState({
            sessionId: ctx.sessionId,
            phase: 'succeeded',
            domain: currentDomain,
            message: recipientOpenId
              ? this.t('qrmsg.successWithOpenId')
              : this.t('qrmsg.successNoOpenId')
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          this.log?.(`[qr] poll ended: onSuccess save failed: ${msg}`)
          this.setState({
            sessionId: ctx.sessionId,
            phase: 'error',
            domain: currentDomain,
            message: this.t('qrmsg.saveFailed', { error: msg })
          })
        }
        return
      }

      const errCode = typeof res.error === 'string' ? res.error : ''
      if (errCode === 'authorization_pending' || errCode === '') {
        continue
      }
      if (errCode === 'slow_down') {
        intervalMs += 5000
        this.log?.(`[qr] slow_down received, increasing poll interval to ${intervalMs / 1000}s`)
        continue
      }
      if (errCode === 'access_denied') {
        this.log?.(`[qr] poll ended: access_denied on attempt #${pollAttempt}`)
        this.setState({
          sessionId: ctx.sessionId,
          phase: 'denied',
          domain: currentDomain,
          message: this.t('qrmsg.declined')
        })
        return
      }
      if (errCode === 'expired_token') {
        this.log?.(`[qr] poll ended: expired_token on attempt #${pollAttempt}`)
        this.setState({
          sessionId: ctx.sessionId,
          phase: 'expired',
          domain: currentDomain,
          message: this.t('qrmsg.expired')
        })
        return
      }

      // Any other error code is terminal (matches @larksuiteoapi/node-sdk) — stop instead of looping silently.
      const errDesc =
        typeof res.error_description === 'string' && res.error_description
          ? `${errCode}: ${res.error_description}`
          : errCode
      this.log?.(`[qr] poll ended: terminal error "${errDesc}" on attempt #${pollAttempt}`)
      this.setState({
        sessionId: ctx.sessionId,
        phase: 'error',
        domain: currentDomain,
        message: this.t('qrmsg.failed', { error: errDesc })
      })
      return
    }

    this.log?.(`[qr] poll ended: aborted (attempt ${pollAttempt})`)
  }
}
