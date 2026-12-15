import { gunzipSync } from 'node:zlib'
import { assert, describe, test } from 'orca/testing'
import {
  QrAuthManager,
  REQUIRED_TENANT_SCOPES,
  buildVerificationUrl,
  encodeAddons,
  type FetchLike,
  type QrAuthSuccess
} from './qr-auth'
import { encodeQrMatrix, renderQrSvgDataUri } from './qrcode'
import type { QrSessionState } from '../shared/protocol'

function jsonResp(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  }
}

describe('QR encoding and Feishu device-code auth', () => {
  test('encodes SDK URL params and addons with gzip + base64url and pre-filled tenant scopes', () => {
    const url = buildVerificationUrl('https://open.feishu.cn/page/launcher?user_code=ABCD-1234')
    const parsed = new URL(url)
    assert.equal(parsed.searchParams.get('from'), 'sdk')
    assert.equal(parsed.searchParams.get('source'), 'node-sdk/orca-feishu-notify')
    assert.equal(parsed.searchParams.get('tp'), 'sdk')
    assert.equal(parsed.searchParams.get('name'), 'Feishu Notify')
    const addonsParam = parsed.searchParams.get('addons') ?? ''
    assert.ok(addonsParam.length > 0)
    assert.ok(!/[+/=]/.test(addonsParam))

    const b64 = addonsParam.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = JSON.parse(gunzipSync(Buffer.from(b64, 'base64')).toString('utf8')) as {
      preset: boolean
      scopes: { tenant: string[] }
      events: { items: { tenant: string[] } }
      callbacks: { items: string[] }
    }
    assert.equal(decoded.preset, false)
    assert.deepEqual(decoded.scopes.tenant, [...REQUIRED_TENANT_SCOPES])
    assert.ok(decoded.scopes.tenant.includes('im:message.p2p_msg:readonly'))
    assert.deepEqual(decoded.events.items.tenant, ['im.message.receive_v1'])
    assert.deepEqual(decoded.callbacks.items, ['card.action.trigger'])
    assert.equal(
      encodeAddons({
        preset: false,
        scopes: { tenant: [...REQUIRED_TENANT_SCOPES] },
        events: { items: { tenant: ['im.message.receive_v1'] } },
        callbacks: { items: ['card.action.trigger'] }
      }),
      addonsParam
    )
  })

  test('renders valid SVG data URI for full Feishu verification URL', () => {
    const url = buildVerificationUrl('https://open.feishu.cn/page/launcher?user_code=WXYZ-9876')
    const matrix = encodeQrMatrix(url)
    assert.ok(matrix.length >= 21)
    assert.equal(matrix.length, matrix[0].length)

    const uri = renderQrSvgDataUri(url)
    assert.ok(uri.startsWith('data:image/svg+xml;base64,'))
    const svg = Buffer.from(uri.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8')
    assert.ok(svg.startsWith('<svg '))
    assert.ok(svg.includes('<path d="M'))
  })

  test('completes init -> begin -> poll with Lark domain switch, logs redacted diagnostics, and honors expires_in', async () => {
    const pollHosts: string[] = []
    const pollParamsSeen: Array<Record<string, string>> = []
    const logs: string[] = []
    let pollStep = 0

    const fetchFn: FetchLike = async (input, init) => {
      const url = new URL(String(input))
      const params = new URLSearchParams(String(init?.body ?? ''))
      const action = params.get('action')

      if (action === 'init') {
        return jsonResp({ supported_auth_methods: ['client_secret'] })
      }
      if (action === 'begin') {
        assert.equal(params.get('archetype'), 'PersonalAgent')
        assert.equal(params.get('auth_method'), 'client_secret')
        assert.equal(params.get('request_user_info'), 'open_id')
        return jsonResp({
          device_code: 'dev_1234567890_secret_device_code',
          user_code: 'ABCD-1234',
          verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=ABCD-1234',
          interval: 5,
          expires_in: 3600
        })
      }
      if (action === 'poll') {
        pollHosts.push(url.hostname)
        pollParamsSeen.push(Object.fromEntries(params.entries()))
        pollStep++
        if (pollStep === 1) {
          return jsonResp({ error: 'authorization_pending', code: 20094 }, 400)
        }
        if (pollStep === 2) {
          return jsonResp(
            { error: 'slow_down', code: 20095, user_info: { tenant_brand: 'lark' } },
            400
          )
        }
        return jsonResp({
          client_id: 'cli_new_app',
          client_secret: 'sec_new_secret_never_log',
          user_info: { open_id: 'ou_scanned_user', tenant_brand: 'lark' }
        })
      }
      throw new Error(`Unexpected action: ${action}`)
    }

    const states: QrSessionState[] = []
    let successResult: QrAuthSuccess | null = null
    let resolveDone!: () => void
    const done = new Promise<void>((r) => {
      resolveDone = r
    })

    const manager = new QrAuthManager({
      fetchFn,
      sleepFn: async () => {},
      nowFn: () => 10_000,
      log: (line) => logs.push(line),
      onStateChange: (s) => {
        states.push(s)
        if (s.phase === 'succeeded' || s.phase === 'error') resolveDone()
      },
      onSuccess: (res) => {
        successResult = res
      }
    })

    const ready = await manager.start('feishu')
    assert.equal(ready.phase, 'ready')
    // Must honor plural `expires_in: 3600` (10_000 + 3_600_000)
    assert.equal(ready.expiresAt, 3_610_000)
    assert.ok(ready.qrSvgDataUri?.startsWith('data:image/svg+xml;base64,'))

    await done

    assert.ok(successResult)
    assert.equal((successResult as QrAuthSuccess).appId, 'cli_new_app')
    assert.equal((successResult as QrAuthSuccess).appSecret, 'sec_new_secret_never_log')
    assert.equal((successResult as QrAuthSuccess).recipientOpenId, 'ou_scanned_user')
    assert.equal((successResult as QrAuthSuccess).domain, 'lark')
    assert.deepEqual(pollHosts, ['accounts.feishu.cn', 'accounts.feishu.cn', 'accounts.larksuite.com'])
    // Poll must not send mismatched `tp: ob_app`
    assert.equal(pollParamsSeen[0].tp, undefined)
    assert.equal(pollParamsSeen[0].action, 'poll')

    // Diagnostic logs must include begin + poll + end, and NEVER leak secrets or full device_code
    const allLogs = logs.join('\n')
    assert.match(allLogs, /begin HTTP 200 device_code=dev_12\.\.\./)
    assert.match(allLogs, /poll #1 domain=feishu HTTP 400.*error=authorization_pending/)
    assert.match(allLogs, /poll ended: succeeded/)
    assert.ok(!allLogs.includes('sec_new_secret_never_log'))
    assert.ok(!allLogs.includes('dev_1234567890_secret_device_code'))
    assert.ok(!JSON.stringify(states).includes('sec_new_secret_never_log'))
  })

  test('ends cleanly on access_denied, expired_token, and unknown terminal error', async () => {
    const cases: Array<{ err: string; expectedPhase: string }> = [
      { err: 'access_denied', expectedPhase: 'denied' },
      { err: 'expired_token', expectedPhase: 'expired' },
      { err: 'invalid_grant', expectedPhase: 'error' }
    ]

    for (const { err, expectedPhase } of cases) {
      const fetchFn: FetchLike = async (_input, init) => {
        const action = new URLSearchParams(String(init?.body ?? '')).get('action')
        if (action === 'init') return jsonResp({ supported_auth_methods: ['client_secret'] })
        if (action === 'begin') {
          return jsonResp({
            device_code: 'dev_x_12345',
            verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=X',
            interval: 1,
            expires_in: 60
          })
        }
        return jsonResp({ error: err, error_description: `desc for ${err}` }, 400)
      }

      let finalPhase = ''
      let resolveDone!: () => void
      const done = new Promise<void>((r) => {
        resolveDone = r
      })

      const manager = new QrAuthManager({
        fetchFn,
        sleepFn: async () => {},
        onStateChange: (s) => {
          if (s.phase === 'denied' || s.phase === 'expired' || s.phase === 'error') {
            finalPhase = s.phase
            resolveDone()
          }
        }
      })

      await manager.start('feishu')
      await done
      assert.equal(finalPhase, expectedPhase)
    }
  })
})
