<!-- feishu-notify-rules: 3 -->
# Feishu reminder rules / 飞书提醒规则

<!-- Written by the agent from the user's answers on first use. Edit freely. Keep the
     version line at the top: it tells the agent which template this file was written from.
     首次使用时由 agent 按用户的回答写成，可随时修改。请保留第一行的版本标记，agent 靠它判断
     这份规则基于哪一版模板。 -->

## Paths / 路径

- notify.ts: `~/.feishu-notify/bin/notify.ts` (kept up to date by the plugin / 插件自动更新)
- Outbox / 发件箱: `~/.feishu-notify/outbox`

Command / 命令:

```sh
node ~/.feishu-notify/bin/notify.ts --level <level> --title '...' --body '...' --from '...' --dedupe-key '...'
```

## When to send and which level / 什么时候发、用哪级

These are defaults only. Change them to fit your own work.
以下只是默认建议，可按自己情况修改。

| Situation / 情况 | Level / 级别 |
|---|---|
| Needs a decision from me / 需要我拍板 | Don't send: Orca's Needs you auto-push covers it / 不发（Needs you 自动推送已覆盖） |
| A task or scheduled job failed / 任务失败 | `normal` |
| Monitoring found a problem / 监控发现异常 | `urgent` |
| Severe outage (service down, data at risk) / 严重故障 | `phone` (only if enabled below / 仅在下方启用时) |
| I asked to be told when something is done / 我要求「做完告诉我」 | `normal` |
| Routine reports, normal results / 日常汇报 | Don't send / 不发 |
| Not sure / 拿不准 | Don't send / 不发 |

My own cases / 我自己的情况:

- (none yet / 暂无)

## Format / 格式

`--format card` (default) for short alerts; `--format post` (rich text, reads like a normal chat message) for:
默认用卡片（`--format card`）发短提醒；以下情况用富文本（`--format post`，像正常聊天消息）：

- Long content and daily or weekly reports / 长篇内容、日报周报

## Routes to groups / 发到群（路由）

Routes are set up in the plugin panel (Settings → Routes to groups). Only the rows below go to a group; everything else comes to me directly. Check with `node ~/.feishu-notify/bin/notify.ts --list-routes --outbox '~/.feishu-notify/outbox'`.
路由在插件面板「设置 → 路由（发到群）」里创建。只有下表里的情况发到群，其余都私信给我。可用 `--list-routes` 核对。

| Situation / 情况 | `--to` route / 路由名 |
|---|---|
| (none yet / 暂无) | |

If a route here is missing from `--list-routes`, send anyway (it falls back to my direct chat) and tell me.
如果这里的路由在 `--list-routes` 里不存在，照样发（会退回私信），并告诉我。

## Phone urgent / 电话加急

- Enabled / 是否启用: no / 否
- Use only for / 仅用于: (fill in if enabled / 启用时填写)

## Dedupe / 去重

Use `--dedupe-key '<task>-<date>-<kind>'` so the same problem is reported at most once a day.
用 `--dedupe-key '<任务>-<日期>-<类型>'`，同一问题一天最多提醒一次。
