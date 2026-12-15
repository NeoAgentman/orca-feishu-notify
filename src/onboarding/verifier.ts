// Setup verification over the Feishu long connection. The guide sends a card with a "Verify"
// button: a click proves the card callback (card.action.trigger) is configured, and any direct
// message from the owner proves message events (im.message.receive_v1) arrive. Only the owner's
// open_id counts, and message text is never read or stored.
import type { FeishuEventEnvelope } from '../feishu/ws'
import { defaultTranslate, type Translate } from '../i18n'

/** Button payload kind of the setup verification card. */
export const VERIFY_ACTION_KIND = 'feishu_notify_verify'

export type SetupVerifierDeps = {
  getRecipientOpenId: () => Promise<string>
  /** True while the guide is active; outside the guide, events are left to the reply handler. */
  isListening: () => Promise<boolean>
  onCallbackVerified: () => Promise<void>
  onMessageVerified: () => Promise<void>
  getTranslate?: () => Translate
  log?: (message: string) => void
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

export class SetupVerifier {
  constructor(private readonly deps: SetupVerifierDeps) {}

  /**
   * Returns a callback response when the event was the verification button (so the reply
   * handler must not see it), or `undefined` to let the event continue to the reply handler.
   */
  async handleEvent(envelope: FeishuEventEnvelope): Promise<Record<string, unknown> | undefined> {
    const eventType = envelope.header?.event_type
    const event = envelope.event
    if (!isRecord(event)) return undefined
    const t = this.deps.getTranslate?.() ?? defaultTranslate

    if (eventType === 'card.action.trigger') {
      const action = isRecord(event.action) ? event.action : undefined
      const value = isRecord(action?.value) ? action.value : undefined
      if (value?.kind !== VERIFY_ACTION_KIND) return undefined
      const operator = isRecord(event.operator) ? event.operator : undefined
      const operatorOpenId = typeof operator?.open_id === 'string' ? operator.open_id.trim() : ''
      const owner = (await this.deps.getRecipientOpenId()).trim()
      if (!owner || operatorOpenId !== owner) {
        this.deps.log?.('[setup] Ignored verification click from unauthorized open_id')
        return { toast: { type: 'error', content: t('reply.forbidden') } }
      }
      await this.deps.onCallbackVerified()
      this.deps.log?.('[setup] Card callback verified')
      return { toast: { type: 'success', content: t('verify.callbackOk') } }
    }

    if (eventType === 'im.message.receive_v1' && (await this.deps.isListening())) {
      const sender = isRecord(event.sender) ? event.sender : undefined
      const senderId = isRecord(sender?.sender_id) ? sender.sender_id : undefined
      const senderOpenId = typeof senderId?.open_id === 'string' ? senderId.open_id.trim() : ''
      const message = isRecord(event.message) ? event.message : undefined
      const owner = (await this.deps.getRecipientOpenId()).trim()
      if (owner && senderOpenId === owner && message?.chat_type === 'p2p') {
        await this.deps.onMessageVerified()
        this.deps.log?.('[setup] Message event verified')
      }
    }
    return undefined
  }
}

/** The verification card sent from the guide's checks step. */
export function buildVerifyCard(t: Translate = defaultTranslate): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: { template: 'turquoise', title: { tag: 'plain_text', content: t('verify.cardTitle') } },
    elements: [
      { tag: 'div', text: { tag: 'lark_md', content: t('verify.cardBody') } },
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: t('verify.cardButton') },
            type: 'primary',
            value: { kind: VERIFY_ACTION_KIND }
          }
        ]
      }
    ]
  }
}
