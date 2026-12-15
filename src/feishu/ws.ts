// Zero-dependency pure TypeScript Feishu / Lark WebSocket long-connection client.
// Implements the pbbp2.Frame protobuf framing, endpoint discovery, ping/pong keepalive,
// multi-fragment event reassembly, ACK responses (including card.action.trigger replies),
// and exponential-backoff reconnection (max 60s) using Node 24's built-in WebSocket + fetch.
import type { FeishuDomain, WsStatusSnapshot } from '../shared/protocol'
import { OPEN_API_BASE_URLS } from './client'
import type { FetchLike } from './qr-auth'

export const FRAME_METHOD_CONTROL = 0
export const FRAME_METHOD_DATA = 1

export interface PbHeader {
  key: string
  value: string
}

export interface PbFrame {
  seqId: bigint
  logId: bigint
  service: number
  method: number
  headers: PbHeader[]
  payloadEncoding?: string
  payloadType?: string
  payload?: Uint8Array
  logIdNew?: string
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8')

function pushVarint(out: number[], value: bigint | number): void {
  let v = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(value))
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
}

function pushTag(out: number[], fieldNumber: number, wireType: number): void {
  pushVarint(out, (fieldNumber << 3) | wireType)
}

function pushBytes(out: number[], fieldNumber: number, bytes: Uint8Array): void {
  pushTag(out, fieldNumber, 2)
  pushVarint(out, bytes.length)
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i])
}

function pushString(out: number[], fieldNumber: number, str: string): void {
  pushBytes(out, fieldNumber, textEncoder.encode(str))
}

function encodeHeader(h: PbHeader): Uint8Array {
  const out: number[] = []
  pushString(out, 1, h.key)
  pushString(out, 2, h.value)
  return new Uint8Array(out)
}

export function encodePbFrame(frame: PbFrame): Uint8Array {
  const out: number[] = []
  // Field 1: SeqID (uint64)
  pushTag(out, 1, 0)
  pushVarint(out, frame.seqId)
  // Field 2: LogID (uint64)
  pushTag(out, 2, 0)
  pushVarint(out, frame.logId)
  // Field 3: service (int32)
  pushTag(out, 3, 0)
  pushVarint(out, frame.service)
  // Field 4: method (int32)
  pushTag(out, 4, 0)
  pushVarint(out, frame.method)
  // Field 5: repeated Header
  for (const h of frame.headers) {
    pushBytes(out, 5, encodeHeader(h))
  }
  // Field 6: payloadEncoding
  if (frame.payloadEncoding !== undefined) {
    pushString(out, 6, frame.payloadEncoding)
  }
  // Field 7: payloadType
  if (frame.payloadType !== undefined) {
    pushString(out, 7, frame.payloadType)
  }
  // Field 8: payload
  if (frame.payload !== undefined) {
    pushBytes(out, 8, frame.payload)
  }
  // Field 9: LogIDNew
  if (frame.logIdNew !== undefined) {
    pushString(out, 9, frame.logIdNew)
  }
  return new Uint8Array(out)
}

function readVarint(buf: Uint8Array, offset: number): { value: bigint; next: number } {
  let result = 0n
  let shift = 0n
  let pos = offset
  while (pos < buf.length) {
    const byte = buf[pos++]
    result |= BigInt(byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos }
    }
    shift += 7n
    if (shift > 64n) throw new Error('Protobuf varint overflow')
  }
  throw new Error('Unexpected EOF reading protobuf varint')
}

function skipField(buf: Uint8Array, offset: number, wireType: number): number {
  if (wireType === 0) return readVarint(buf, offset).next
  if (wireType === 1) return offset + 8
  if (wireType === 2) {
    const { value, next } = readVarint(buf, offset)
    return next + Number(value)
  }
  if (wireType === 5) return offset + 4
  throw new Error(`Unsupported protobuf wire type: ${wireType}`)
}

function decodeHeader(buf: Uint8Array): PbHeader {
  let key = ''
  let value = ''
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)
    if (wire === 2 && (field === 1 || field === 2)) {
      const len = readVarint(buf, pos)
      pos = len.next
      const slice = buf.subarray(pos, pos + Number(len.value))
      pos += Number(len.value)
      if (field === 1) key = textDecoder.decode(slice)
      else value = textDecoder.decode(slice)
    } else {
      pos = skipField(buf, pos, wire)
    }
  }
  return { key, value }
}

export function decodePbFrame(buf: Uint8Array): PbFrame {
  const frame: PbFrame = {
    seqId: 0n,
    logId: 0n,
    service: 0,
    method: 0,
    headers: []
  }
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Number(tag.value >> 3n)
    const wire = Number(tag.value & 7n)

    if (field === 1 && wire === 0) {
      const v = readVarint(buf, pos)
      frame.seqId = v.value
      pos = v.next
    } else if (field === 2 && wire === 0) {
      const v = readVarint(buf, pos)
      frame.logId = v.value
      pos = v.next
    } else if (field === 3 && wire === 0) {
      const v = readVarint(buf, pos)
      frame.service = Number(BigInt.asIntN(32, v.value))
      pos = v.next
    } else if (field === 4 && wire === 0) {
      const v = readVarint(buf, pos)
      frame.method = Number(BigInt.asIntN(32, v.value))
      pos = v.next
    } else if (field === 5 && wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      const slice = buf.subarray(pos, pos + Number(len.value))
      pos += Number(len.value)
      frame.headers.push(decodeHeader(slice))
    } else if (field === 6 && wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      frame.payloadEncoding = textDecoder.decode(buf.subarray(pos, pos + Number(len.value)))
      pos += Number(len.value)
    } else if (field === 7 && wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      frame.payloadType = textDecoder.decode(buf.subarray(pos, pos + Number(len.value)))
      pos += Number(len.value)
    } else if (field === 8 && wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      frame.payload = buf.slice(pos, pos + Number(len.value))
      pos += Number(len.value)
    } else if (field === 9 && wire === 2) {
      const len = readVarint(buf, pos)
      pos = len.next
      frame.logIdNew = textDecoder.decode(buf.subarray(pos, pos + Number(len.value)))
      pos += Number(len.value)
    } else {
      pos = skipField(buf, pos, wire)
    }
  }
  return frame
}

export interface WebSocketLike {
  readonly readyState: number
  binaryType: string
  send(data: Uint8Array | ArrayBuffer): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open', listener: () => void): void
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void
  addEventListener(type: 'error', listener: (ev: unknown) => void): void
  addEventListener(type: 'close', listener: (ev: { code?: number; reason?: string }) => void): void
}

export interface FeishuEventEnvelope {
  schema?: string
  header?: {
    event_id?: string
    event_type?: string
    create_time?: string
    token?: string
    app_id?: string
    tenant_key?: string
  }
  event?: Record<string, unknown>
}

export interface FeishuWsClientOptions {
  fetchFn?: FetchLike
  createWebSocket?: (url: string) => WebSocketLike
  nowFn?: () => number
  onEvent: (envelope: FeishuEventEnvelope) => Promise<Record<string, unknown> | void>
  onStatusChange?: (status: WsStatusSnapshot) => void
  log?: (message: string) => void
}

const WS_OPEN = 1
const MAX_BACKOFF_MS = 60_000
const BASE_BACKOFF_MS = 2_000
const DEFAULT_PING_INTERVAL_MS = 120_000
const FRAGMENT_TTL_MS = 30_000

interface FragmentEntry {
  sum: number
  parts: (Uint8Array | undefined)[]
  received: number
  createdAt: number
}

export function computeBackoffMs(attempt: number): number {
  const exp = Math.min(6, Math.max(0, attempt - 1))
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, exp))
}

export class FeishuWsClient {
  private readonly fetchFn: FetchLike
  private readonly createWebSocket: (url: string) => WebSocketLike
  private readonly nowFn: () => number
  private readonly onEvent: (envelope: FeishuEventEnvelope) => Promise<Record<string, unknown> | void>
  private readonly onStatusChange?: (status: WsStatusSnapshot) => void
  private readonly log?: (message: string) => void

  private ws: WebSocketLike | null = null
  private pingTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private fragments = new Map<string, FragmentEntry>()

  private activeCreds: { appId: string; appSecret: string; domain: FeishuDomain } | null = null
  private generation = 0
  private stopped = true
  private serviceId = 0
  private pingIntervalMs = DEFAULT_PING_INTERVAL_MS

  private status: WsStatusSnapshot = {
    phase: 'disabled',
    reconnectAttempt: 0
  }

  constructor(options: FeishuWsClientOptions) {
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init))
    this.createWebSocket =
      options.createWebSocket ?? ((url) => new globalThis.WebSocket(url) as unknown as WebSocketLike)
    this.nowFn = options.nowFn ?? Date.now
    this.onEvent = options.onEvent
    this.onStatusChange = options.onStatusChange
    this.log = options.log
  }

  getStatus(): WsStatusSnapshot {
    return { ...this.status }
  }

  private setStatus(next: Partial<WsStatusSnapshot>): void {
    this.status = { ...this.status, ...next }
    // Omit undefined fields for strict Orca IPC JsonValue compatibility
    const clean: WsStatusSnapshot = {
      phase: this.status.phase,
      reconnectAttempt: this.status.reconnectAttempt,
      ...(this.status.lastConnectedAt !== undefined
        ? { lastConnectedAt: this.status.lastConnectedAt }
        : {}),
      ...(this.status.lastEventAt !== undefined ? { lastEventAt: this.status.lastEventAt } : {}),
      ...(this.status.lastError ? { lastError: this.status.lastError } : {})
    }
    this.status = clean
    this.onStatusChange?.({ ...clean })
  }

  start(creds: { appId: string; appSecret: string; domain: FeishuDomain }): void {
    this.stopInternal(false)
    this.stopped = false
    this.activeCreds = { ...creds }
    this.generation++
    const gen = this.generation
    this.setStatus({ phase: 'connecting', reconnectAttempt: 0, lastError: undefined })
    void this.connect(gen)
  }

  stop(phase: 'disabled' | 'disconnected' = 'disabled'): void {
    this.stopInternal(true)
    this.setStatus({ phase, reconnectAttempt: 0, lastError: undefined })
  }

  private stopInternal(clearCreds: boolean): void {
    this.stopped = true
    this.generation++
    if (clearCreds) this.activeCreds = null
    if (this.pingTimer) {
      clearTimeout(this.pingTimer)
      this.pingTimer = null
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      const old = this.ws
      this.ws = null
      try {
        old.close(1000, 'client stopped')
      } catch {
        // ignore
      }
    }
    this.fragments.clear()
  }

  private async connect(gen: number): Promise<void> {
    if (this.stopped || gen !== this.generation || !this.activeCreds) return

    const { appId, appSecret, domain } = this.activeCreds
    const endpointUrl = `${OPEN_API_BASE_URLS[domain]}/callback/ws/endpoint`

    let wsUrl: string
    try {
      const resp = await this.fetchFn(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          locale: 'zh'
        },
        body: JSON.stringify({ AppID: appId, AppSecret: appSecret })
      })
      const text = await resp.text()
      const parsed = JSON.parse(text) as {
        code?: number
        msg?: string
        data?: { URL?: string; ClientConfig?: { PingInterval?: number } }
      }
      if (parsed.code !== 0 || !parsed.data?.URL) {
        const msg = parsed.msg || `HTTP ${resp.status} (code ${parsed.code ?? -1})`
        throw new Error(`WS endpoint discovery failed: ${msg}`)
      }
      wsUrl = parsed.data.URL
      const pingSec = parsed.data.ClientConfig?.PingInterval
      if (typeof pingSec === 'number' && pingSec > 0) {
        this.pingIntervalMs = pingSec * 1000
      }
      const parsedUrl = new URL(wsUrl)
      this.serviceId = Number(parsedUrl.searchParams.get('service_id') ?? '0') || 0
    } catch (err) {
      if (this.stopped || gen !== this.generation) return
      const msg = err instanceof Error ? err.message : String(err)
      this.log?.(`[ws] ${msg}`)
      this.scheduleReconnect(gen, msg)
      return
    }

    if (this.stopped || gen !== this.generation) return

    let socket: WebSocketLike
    try {
      socket = this.createWebSocket(wsUrl)
      socket.binaryType = 'arraybuffer'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log?.(`[ws] WebSocket creation failed: ${msg}`)
      this.scheduleReconnect(gen, msg)
      return
    }

    this.ws = socket

    socket.addEventListener('open', () => {
      if (this.stopped || gen !== this.generation) return
      this.log?.(`[ws] Connected to Feishu long connection (domain=${domain})`)
      this.setStatus({
        phase: 'connected',
        lastConnectedAt: this.nowFn(),
        lastError: undefined,
        reconnectAttempt: 0
      })
      this.schedulePing(gen)
    })

    socket.addEventListener('message', (ev) => {
      if (this.stopped || gen !== this.generation) return
      void this.handleRawMessage(ev.data, socket)
    })

    socket.addEventListener('error', () => {
      if (this.stopped || gen !== this.generation) return
      this.log?.('[ws] WebSocket error event received')
    })

    socket.addEventListener('close', (ev) => {
      if (this.stopped || gen !== this.generation) return
      if (this.pingTimer) {
        clearTimeout(this.pingTimer)
        this.pingTimer = null
      }
      this.ws = null
      const reason = ev?.reason ? `${ev.code ?? ''} ${ev.reason}`.trim() : `code ${ev?.code ?? 'unknown'}`
      this.log?.(`[ws] Disconnected (${reason})`)
      this.scheduleReconnect(gen, `Connection closed (${reason})`)
    })
  }

  private schedulePing(gen: number): void {
    if (this.pingTimer) clearTimeout(this.pingTimer)
    if (this.stopped || gen !== this.generation) return

    this.pingTimer = setTimeout(() => {
      if (this.stopped || gen !== this.generation) return
      if (this.ws && this.ws.readyState === WS_OPEN) {
        const frame: PbFrame = {
          seqId: 0n,
          logId: 0n,
          service: this.serviceId,
          method: FRAME_METHOD_CONTROL,
          headers: [{ key: 'type', value: 'ping' }]
        }
        try {
          this.ws.send(encodePbFrame(frame))
        } catch (err) {
          this.log?.(`[ws] Ping send failed: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      this.schedulePing(gen)
    }, this.pingIntervalMs)
    this.pingTimer.unref?.()
  }

  private scheduleReconnect(gen: number, lastError: string): void {
    if (this.stopped || gen !== this.generation) return
    const nextAttempt = this.status.reconnectAttempt + 1
    const delayMs = computeBackoffMs(nextAttempt)
    this.setStatus({
      phase: 'reconnecting',
      reconnectAttempt: nextAttempt,
      lastError
    })
    this.log?.(`[ws] Reconnecting in ${Math.round(delayMs / 1000)}s (attempt #${nextAttempt})`)
    this.reconnectTimer = setTimeout(() => {
      if (this.stopped || gen !== this.generation) return
      void this.connect(gen)
    }, delayMs)
    this.reconnectTimer.unref?.()
  }

  private async toBytes(data: unknown): Promise<Uint8Array | null> {
    if (data instanceof Uint8Array) return data
    if (data instanceof ArrayBuffer) return new Uint8Array(data)
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      return new Uint8Array(await data.arrayBuffer())
    }
    return null
  }

  private async handleRawMessage(raw: unknown, socket: WebSocketLike): Promise<void> {
    const bytes = await this.toBytes(raw)
    if (!bytes) return

    let frame: PbFrame
    try {
      frame = decodePbFrame(bytes)
    } catch (err) {
      this.log?.(`[ws] Failed to decode frame: ${err instanceof Error ? err.message : String(err)}`)
      return
    }

    if (frame.method === FRAME_METHOD_CONTROL) {
      this.handleControlFrame(frame)
    } else if (frame.method === FRAME_METHOD_DATA) {
      await this.handleDataFrame(frame, socket)
    }
  }

  private handleControlFrame(frame: PbFrame): void {
    const type = frame.headers.find((h) => h.key === 'type')?.value
    if (type === 'pong' && frame.payload) {
      try {
        const pong = JSON.parse(textDecoder.decode(frame.payload)) as { PingInterval?: number }
        if (typeof pong.PingInterval === 'number' && pong.PingInterval > 0) {
          this.pingIntervalMs = pong.PingInterval * 1000
        }
      } catch {
        // Ignore malformed pong payload
      }
    }
  }

  private mergeFragments(
    messageId: string,
    sum: number,
    seq: number,
    chunk: Uint8Array
  ): Uint8Array | null {
    if (sum <= 1) return chunk
    const now = this.nowFn()
    for (const [key, entry] of this.fragments) {
      if (now - entry.createdAt > FRAGMENT_TTL_MS) this.fragments.delete(key)
    }
    let entry = this.fragments.get(messageId)
    if (!entry) {
      entry = { sum, parts: new Array(sum), received: 0, createdAt: now }
      this.fragments.set(messageId, entry)
    }
    if (seq < 0 || seq >= entry.sum) return null
    if (!entry.parts[seq]) {
      entry.parts[seq] = chunk
      entry.received++
    }
    if (entry.received < entry.sum) return null
    this.fragments.delete(messageId)

    const totalLen = entry.parts.reduce((acc, p) => acc + (p?.length ?? 0), 0)
    const merged = new Uint8Array(totalLen)
    let offset = 0
    for (const p of entry.parts) {
      if (!p) return null
      merged.set(p, offset)
      offset += p.length
    }
    return merged
  }

  private async handleDataFrame(frame: PbFrame, socket: WebSocketLike): Promise<void> {
    const headerMap = new Map<string, string>()
    for (const h of frame.headers) headerMap.set(h.key, h.value)

    const type = headerMap.get('type')
    if (type !== 'event' && type !== 'card') return

    const messageId = headerMap.get('message_id') ?? ''
    const sum = Number(headerMap.get('sum') ?? '1') || 1
    const seq = Number(headerMap.get('seq') ?? '0') || 0
    const rawPayload = frame.payload ?? new Uint8Array(0)

    const merged = this.mergeFragments(messageId, sum, seq, rawPayload)
    if (!merged) return

    let envelope: FeishuEventEnvelope
    try {
      envelope = JSON.parse(textDecoder.decode(merged)) as FeishuEventEnvelope
    } catch (err) {
      this.log?.(`[ws] Invalid event JSON: ${err instanceof Error ? err.message : String(err)}`)
      return
    }

    this.setStatus({ lastEventAt: this.nowFn() })
    const startMs = this.nowFn()
    const ackPayload: { code: number; data?: string } = { code: 200 }

    try {
      const result = await this.onEvent(envelope)
      if (result && typeof result === 'object') {
        ackPayload.data = Buffer.from(JSON.stringify(result), 'utf8').toString('base64')
      }
    } catch (err) {
      ackPayload.code = 500
      this.log?.(`[ws] Event handler failed: ${err instanceof Error ? err.message : String(err)}`)
    }

    const elapsedMs = Math.max(0, this.nowFn() - startMs)
    if (socket.readyState === WS_OPEN) {
      const ackFrame: PbFrame = {
        seqId: frame.seqId,
        logId: frame.logId,
        service: frame.service,
        method: frame.method,
        headers: [...frame.headers, { key: 'biz_rt', value: String(elapsedMs) }],
        payload: textEncoder.encode(JSON.stringify(ackPayload))
      }
      try {
        socket.send(encodePbFrame(ackFrame))
      } catch (err) {
        this.log?.(`[ws] Failed to send ACK frame: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
}
