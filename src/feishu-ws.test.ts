import { assert, describe, test } from 'orca/testing'
import {
  FRAME_METHOD_CONTROL,
  FRAME_METHOD_DATA,
  FeishuWsClient,
  computeBackoffMs,
  decodePbFrame,
  encodePbFrame,
  type FeishuEventEnvelope,
  type WebSocketLike
} from './feishu-ws'

class FakeWebSocket implements WebSocketLike {
  readyState = 0
  binaryType = 'arraybuffer'
  sent: Uint8Array[] = []
  closed = false
  private listeners = new Map<string, Array<(ev: unknown) => void>>()

  addEventListener(type: string, listener: (ev: any) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(listener)
    this.listeners.set(type, arr)
  }

  emit(type: string, ev?: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev)
  }

  open(): void {
    this.readyState = 1
    this.emit('open')
  }

  send(data: Uint8Array | ArrayBuffer): void {
    this.sent.push(data instanceof Uint8Array ? data : new Uint8Array(data))
  }

  close(): void {
    this.readyState = 3
    this.closed = true
  }
}

describe('FeishuWsClient and pbbp2 protobuf', () => {
  test('encodes and decodes pbbp2.Frame round-trip', () => {
    const payload = new TextEncoder().encode(JSON.stringify({ hello: 'world' }))
    const encoded = encodePbFrame({
      seqId: 42n,
      logId: 9007199254740993n,
      service: 12345,
      method: FRAME_METHOD_DATA,
      headers: [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'm_1' }
      ],
      payloadEncoding: 'utf-8',
      payloadType: 'json',
      payload,
      logIdNew: 'log_abc'
    })

    const decoded = decodePbFrame(encoded)
    assert.equal(decoded.seqId, 42n)
    assert.equal(decoded.logId, 9007199254740993n)
    assert.equal(decoded.service, 12345)
    assert.equal(decoded.method, FRAME_METHOD_DATA)
    assert.deepEqual(decoded.headers, [
      { key: 'type', value: 'event' },
      { key: 'message_id', value: 'm_1' }
    ])
    assert.equal(decoded.payloadEncoding, 'utf-8')
    assert.equal(decoded.payloadType, 'json')
    assert.equal(decoded.logIdNew, 'log_abc')
    assert.equal(new TextDecoder().decode(decoded.payload), '{"hello":"world"}')
  })

  test('computes exponential backoff capped at 60 seconds', () => {
    assert.equal(computeBackoffMs(1), 2_000)
    assert.equal(computeBackoffMs(2), 4_000)
    assert.equal(computeBackoffMs(3), 8_000)
    assert.equal(computeBackoffMs(5), 32_000)
    assert.equal(computeBackoffMs(6), 60_000)
    assert.equal(computeBackoffMs(20), 60_000)
  })

  test('reassembles fragmented event frames and sends ACK with base64 card response', async () => {
    const fakeWs = new FakeWebSocket()
    const received: FeishuEventEnvelope[] = []

    const client = new FeishuWsClient({
      fetchFn: async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            code: 0,
            data: {
              URL: 'wss://msg-frontier.feishu.cn/ws/v2?service_id=77',
              ClientConfig: { PingInterval: 120 }
            }
          })
      }),
      createWebSocket: () => fakeWs,
      onEvent: async (env) => {
        received.push(env)
        return { toast: { type: 'success', content: 'OK' } }
      }
    })

    client.start({ appId: 'cli_1', appSecret: 'sec_1', domain: 'feishu' })
    await new Promise((r) => setTimeout(r, 15))
    fakeWs.open()
    assert.equal(client.getStatus().phase, 'connected')

    const fullJson = JSON.stringify({
      header: { event_type: 'card.action.trigger' },
      event: { operator: { open_id: 'ou_owner' } }
    })
    const bytes = new TextEncoder().encode(fullJson)
    const mid = Math.floor(bytes.length / 2)

    const part0 = encodePbFrame({
      seqId: 7n,
      logId: 8n,
      service: 77,
      method: FRAME_METHOD_DATA,
      headers: [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'frag_1' },
        { key: 'sum', value: '2' },
        { key: 'seq', value: '0' }
      ],
      payload: bytes.subarray(0, mid)
    })
    const part1 = encodePbFrame({
      seqId: 7n,
      logId: 8n,
      service: 77,
      method: FRAME_METHOD_DATA,
      headers: [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'frag_1' },
        { key: 'sum', value: '2' },
        { key: 'seq', value: '1' }
      ],
      payload: bytes.subarray(mid)
    })

    fakeWs.emit('message', { data: part0 })
    assert.equal(received.length, 0)
    fakeWs.emit('message', { data: part1 })
    await new Promise((r) => setTimeout(r, 15))

    assert.equal(received.length, 1)
    assert.equal(received[0].header?.event_type, 'card.action.trigger')

    // Verify ACK frame was sent back with base64-encoded toast response
    assert.equal(fakeWs.sent.length, 1)
    const ackFrame = decodePbFrame(fakeWs.sent[0])
    assert.equal(ackFrame.method, FRAME_METHOD_DATA)
    assert.equal(ackFrame.seqId, 7n)
    const ackJson = JSON.parse(new TextDecoder().decode(ackFrame.payload)) as {
      code: number
      data: string
    }
    assert.equal(ackJson.code, 200)
    const decodedData = JSON.parse(Buffer.from(ackJson.data, 'base64').toString('utf8')) as {
      toast: { type: string; content: string }
    }
    assert.deepEqual(decodedData, { toast: { type: 'success', content: 'OK' } })

    // Verify control pong frame updates cleanly without crashing
    const pong = encodePbFrame({
      seqId: 0n,
      logId: 0n,
      service: 77,
      method: FRAME_METHOD_CONTROL,
      headers: [{ key: 'type', value: 'pong' }],
      payload: new TextEncoder().encode(JSON.stringify({ PingInterval: 90 }))
    })
    fakeWs.emit('message', { data: pong })

    client.stop('disabled')
    assert.equal(fakeWs.closed, true)
  })
})
