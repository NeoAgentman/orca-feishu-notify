// Pure request-payload builders for panel -> worker `orca.plugin.request` calls.
// Orca's IPC validates request inputs as strict JsonValue, rejecting any object
// property whose value is `undefined`. Always omit optional keys when absent.
import type { FeishuDomain, ManualConfigInput, ReminderLevel, SendTestInput } from '../shared/protocol'

export function buildTestRequestInput(
  level: ReminderLevel,
  confirmed?: boolean
): SendTestInput {
  if (confirmed === true) {
    return { level, confirmed: true }
  }
  return { level }
}

export function buildManualConfigInput(draft: {
  appId: string
  appSecret: string
  recipientOpenId: string
  domain: FeishuDomain
}): ManualConfigInput {
  const appSecret = draft.appSecret.trim()
  return {
    appId: draft.appId.trim(),
    recipientOpenId: draft.recipientOpenId.trim(),
    domain: draft.domain,
    ...(appSecret ? { appSecret } : {})
  }
}
