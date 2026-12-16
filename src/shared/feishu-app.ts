// What the Feishu / Lark app needs: tenant permissions, the event and the callback. Used by the
// QR registration (pre-filled into the new app) and by the setup guide's manual instructions.
export const REQUIRED_TENANT_SCOPES = [
  'im:message',
  'im:message:send_as_bot',
  'im:message.p2p_msg:readonly',
  'im:message.urgent',
  'im:message.urgent:sms',
  'im:message.urgent:phone',
  'im:chat:readonly'
] as const

export const REQUIRED_TENANT_EVENTS = ['im.message.receive_v1'] as const
export const REQUIRED_CALLBACKS = ['card.action.trigger'] as const
