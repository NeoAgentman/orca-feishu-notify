# Feishu Notify for Orca (v0.2)

An Orca plugin (`trusted-worker` + two-tab HTML sidebar panel) that sends important reminders to yourself on Feishu or Lark (plain interactive cards, in-app urgent buzzes, phone-call urgent buzzes) and lets you **reply to Orca Bot "Needs you" items directly from Feishu**. Zero external runtime dependencies, 100% TypeScript.

## Features

- **Two-Tab Sidebar Panel**:
  - **Records (记录)** *(default when configured)*: Compact 1-line connection & WebSocket status bar, recent Needs-you replies (last 10), and recent deliveries (last 20).
  - **Settings (设置)** *(auto-opened when unconfigured; remembers last tab)*: Connection details, multi-bot checkboxes (`orca bot list --json`), Reply Self-Check with Open Platform deep links, App Setup (QR / Manual), and Test Reminders.
- **QR Scan-to-Create App (OAuth Device Flow)**: Generates a QR code inside the sidebar panel with pre-filled tenant scopes (`im:message`, `im:message:send_as_bot`, `im:message.p2p_msg:readonly`, `im:message.urgent`, `im:message.urgent:sms`, `im:message.urgent:phone`), event (`im.message.receive_v1`), and callback (`card.action.trigger`), and automatically captures your `open_id`. Includes a Manual Setup fallback.
- **Keychain-Only Secrets**: App ID and App Secret are stored exclusively in Orca's encrypted `secrets:own` store. The panel never displays your App Secret.
- **Three Delivery Levels**:
  - `normal`: Feishu interactive card (title, markdown body, optional link button, optional `from` sender note).
  - `urgent`: Card + in-app buzz (`urgent_app`).
  - `phone`: Card + phone-call buzz (`urgent_phone`). Never retries failed buzz calls so enterprise quota is never wasted.
- **Reply to Needs you from Feishu (v0.2, WebSocket Long Connection)**:
  - Supports multiple Orca bots (select via checkboxes in Settings; migrates legacy `needsYouBotName` automatically).
  - Needs-you cards render one button group per unanswered `ask` (highlighting the recommended option) and support quote-replying with custom text.
  - Strictly scoped to answering Needs-you items from the owner's `open_id` — no free-form chat or other commands. Button payloads carry only `{ kind, botName, itemNumber, askEventId, optionIndex }`; every click re-verifies live item status, bot ownership, and unanswered `askEventId` via `orca bot item show`, writes the answer back to Orca, updates the Feishu card in-place to `✅ 已回复`, and removes buttons.
  - Pure TypeScript Feishu WebSocket client (`pbbp2` protobuf + Node 24 built-in `WebSocket`) with exponential-backoff reconnect (up to 60s).
  - **Known Limitation**: Replies rely on the local Orca worker's WebSocket long connection and cannot be received while Orca is closed.
- **Local Outbox Folder & CLI (`bin/notify.ts`)**: Drop `*.json` files into `~/.feishu-notify/outbox/` (configurable in Settings). Supports 24-hour `dedupeKey` deduplication and optional `from` sender label. The worker watches the outbox folder, so reminders written there are sent almost immediately; a periodic scan (every 60 seconds by default) acts as a fallback.

## Capabilities Requested

- `secrets:own` — Store Feishu App ID and App Secret in Orca's encrypted secret store.
- `storage:own` — Store non-secret config, selected bots, tracked Needs-you card map (max 200), 24h dedupe keys, recent deliveries (20), and recent replies (10).
- `settings:own` — Read and update plugin settings.
- `notifications:show` — Show desktop notifications on QR connection success or delivery errors.

## Local Development & Testing

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
orca plugin dev load /path/to/orca-feishu-notify --json
```

## Outbox JSON Format & CLI (`bin/notify.ts`)

```json
{
  "level": "normal",
  "title": "Build finished",
  "body": "Deployment to **production** completed.",
  "url": "https://example.com/deploys/42",
  "dedupeKey": "deploy-42",
  "from": "Assistant"
}
```

```sh
./bin/notify.ts \
  --level urgent \
  --title "Server disk above 90%" \
  --body "Host **prod-1** is at 93% disk usage." \
  --from "Monitor" \
  --dedupe-key "disk-prod-1-2026-12-15"
```

---

## 中文说明

**Feishu Notify (v0.2)** 是面向本人的 Orca 飞书/Lark 重要提醒插件，支持三级提醒（普通卡片 / 应用内加急 / 电话加急）以及**在飞书内直接回复 Orca Bot 的 Needs you 事项**（仅限回答 Needs you，不做自由聊天）。

- **双标签页侧边栏**：
  - **记录**（已配置时默认打开）：顶部一行显示连接与长连接状态，下方展示最近 10 条 Needs you 回复记录与最近 20 条发送记录。
  - **设置**（未配置时自动打开，记住上次选择）：连接详情、多 Bot 勾选（来自 `orca bot list`）、回复开关与「回复功能自检」（带开放平台直达链接）、扫码/手动配置、测试按钮。
- **在飞书回复 Needs you**：
  - 推送 Needs you 时读取未答 `ask`，为每个未答问题生成一组选项按钮（推荐项高亮），也支持直接引用卡片回复文字。
  - 安全限制：仅认扫码人 `open_id`；按钮 `value` 不含答案文字，回调时重新 `item show` 校验事项状态、归属 Bot 在勾选列表内、且该 `ask` 仍未答；幂等防重复点击；写回 Orca 后原地将卡片更新为绿色「✅ 已回复」并移除按钮。
  - **已知限制**：长连接运行在本地 Orca Worker 中，**Orca 关闭期间无法接收飞书回复**；断线时自动指数退避重连（最长 60 秒）。
- **本地发件箱与命令行（`bin/notify.ts`）**：把 `*.json` 提醒写入发件箱目录（默认 `~/.feishu-notify/outbox/`，可在设置中修改）。插件监听该目录，写入发件箱的提醒基本即时发出，定时扫描 60 秒兜底。
- **现有应用手动补开配置（飞书开放平台）**：
  1. 权限管理：开启 `im:message.p2p_msg:readonly`（用于引用卡片文字回复）。
  2. 事件与回调：订阅方式选择「使用长连接接收事件（WebSocket）」，订阅事件 `im.message.receive_v1` 和回调 `card.action.trigger`。
  3. 创建并发布应用新版本使配置生效。

## License

MIT
