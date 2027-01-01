// A persisted cutover prevents an existing round from moving with a route or destination change.
import { createHash, randomUUID } from 'node:crypto'
import type { FeishuClient, FeishuCredentials } from '../feishu/client'
import { findRoute, normalizeRouteName, parseRoutes } from '../shared/routes'
import { STORAGE_KEYS } from '../store/store'
import type { WorkerContext } from '../worker/context'
import type { OrcaItemDetail } from './orca-cli'

export type GroupBinding = {
  id: string
  route: string
  chatId: string
  tenant: string
  account: string
  paused: boolean
}

type Target = { since: number; group?: GroupBinding }

export function accountKey(creds: FeishuCredentials): string {
  return createHash('sha256')
    .update(JSON.stringify([creds.domain, creds.appId, creds.recipientOpenId]))
    .digest('hex')
}

export function roundTime(detail: OrcaItemDetail): number {
  const id = detail.pendingAsks[0]?.askEventId ?? detail.needsYouEventId
  if (!id) return 0
  for (const event of detail.events ?? []) {
    if (event && typeof event === 'object' && 'id' in event && event.id === id &&
        'at' in event && typeof event.at === 'number') return event.at
  }
  return 0
}

export class NeedsYouTarget {
  constructor(private readonly ctx: WorkerContext, private readonly feishu: FeishuClient) {}

  /** Write cutovers before granting access. A partial save can only withhold group delivery. */
  async selectBots(previous: string[], next: string[]) {
    const { storage } = this.ctx.orca
    const raw = await storage.get(STORAGE_KEYS.selectedBotSince) as Record<string, number> | undefined
    const active = new Set(previous.map(b => b.toLowerCase()))
    const now = this.ctx.nowFn()
    const entries = next.map(name => {
      const key = name.toLowerCase()
      const since = raw == null ? 0 : raw[key]
      return [key, active.has(key) && Number.isFinite(since) ? since : now]
    })
    await storage.set(STORAGE_KEYS.selectedBotSince, Object.fromEntries(entries))
    await storage.set(STORAGE_KEYS.selectedBots, next)
  }

  async allows(bot: string, at: number, since: number): Promise<boolean> {
    const raw = await this.ctx.orca.storage.get(STORAGE_KEYS.selectedBotSince) as Record<string, number> | undefined
    const enabled = raw == null ? 0 : raw[bot.toLowerCase()]
    return Number.isFinite(enabled) && at > Math.max(since, enabled)
  }

  private async route(name: string) {
    return findRoute(parseRoutes(await this.ctx.orca.storage.get(STORAGE_KEYS.routes)), name)
  }

  async read(creds: FeishuCredentials | null): Promise<Target> {
    const raw = await this.ctx.orca.storage.get(STORAGE_KEYS.needsYouTarget)
    if (raw == null) return { since: 0 }
    const target = raw as Target
    const group = target.group
    if (!Number.isFinite(target.since) || (group && (!group.id || !group.chatId || !group.tenant))) {
      throw new Error(this.ctx.t()('group.paused'))
    }
    if (group && (!creds || group.account !== accountKey(creds) ||
        (await this.route(group.route))?.chatId !== group.chatId)) {
      return { ...target, group: { ...group, paused: true } }
    }
    return target
  }

  async save(input: { mode: 'direct' } | { mode: 'group'; route: string; chatId: string; confirmed: true }) {
    const { ctx } = this
    if (input?.mode === 'direct') {
      await ctx.orca.storage.set(STORAGE_KEYS.needsYouTarget, { since: ctx.nowFn() })
      return
    }
    const { creds } = await ctx.readCredentials()
    if (input?.mode !== 'group' || input.confirmed !== true || !creds ||
        !input.chatId || (await this.route(input.route))?.chatId !== input.chatId) {
      throw new Error(ctx.t()('group.paused'))
    }
    const tenant = await this.feishu.groupTenant(creds, input.chatId).catch(() => {
      throw new Error(ctx.t()('group.unreachable'))
    })
    if (!tenant) throw new Error(ctx.t()('group.ineligible'))
    const group: GroupBinding = {
      id: randomUUID(), route: normalizeRouteName(input.route), chatId: input.chatId, tenant,
      account: accountKey(creds), paused: false
    }
    if ((await this.route(group.route))?.chatId !== group.chatId) throw new Error(ctx.t()('group.paused'))
    await ctx.orca.storage.set(STORAGE_KEYS.needsYouTarget, { since: ctx.nowFn(), group })
  }

  /** Invalidate before removing or retargeting. Recreating the same name must not restore consent. */
  async pause(route?: string, newChatId?: string, binding?: string) {
    const { storage } = this.ctx.orca
    const target = await storage.get(STORAGE_KEYS.needsYouTarget) as Target | undefined
    const group = target?.group
    if (!group || group.paused || (binding && binding !== group.id) ||
        (route !== undefined && (route !== group.route || newChatId === group.chatId))) return
    await storage.set(STORAGE_KEYS.needsYouTarget, { ...target, group: { ...group, paused: true } })
  }
}
