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

## For Orca bots (agent skill)

`skills/feishu-notify/` contains a generic agent skill that tells an agent how and when to send reminders. Orca's plugin manifest cannot contribute skills to agents yet (`contributes.skills` is reserved), so install it by hand:

1. Copy `skills/feishu-notify/SKILL.md` and `skills/feishu-notify/rules.template.md` into your bot's home at `skills/feishu-notify/`. Orca links a bot's `skills` folder to every agent that bot can use.
2. In the copied `SKILL.md`, replace `<plugin-dir>` with the real path of this plugin folder.
3. First use: the skill keeps the user's rules in `~/.feishu-notify/rules.md` (on Windows, the same path under your user folder). If that file is missing, the agent does not send anything. It asks you for the `notify.ts` path and outbox folder, which situations get which level (starting from the default table in `rules.template.md`), and whether to enable phone urgent. It then writes `rules.md`, shows it to you, and carries on. Later, say "change my Feishu reminder rules" and the agent edits that file.

## Language (中文 / English)

The plugin is bilingual. The **Language** setting (also switchable in the sidebar **Settings** tab, effective immediately without a reload) accepts:

- **Auto** (default): Chinese when Orca's UI language (or, before the panel has opened, the system locale) is Chinese; English otherwise.
- **中文** or **English**.

It covers all panel text, desktop notifications, error messages, and the fixed text the plugin sends to Feishu (Needs you card title prefix, hints, "✅ Replied" status, test reminders). Your own content — reminder titles and bodies, item titles and questions — is never translated. All strings live in `src/i18n.ts`. Orca's manifest has no localization support, so setting titles in Orca Settings are shown as "中文 / English".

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
node bin/notify.ts \
  --level urgent \
  --title "Server disk above 90%" \
  --body "Host **prod-1** is at 93% disk usage." \
  --from "Monitor" \
  --dedupe-key "disk-prod-1-2026-12-15"
```

`bin/notify.ts` needs Node.js 22.18+ or 24+ (built-in TypeScript type stripping). On macOS/Linux you can also run `./bin/notify.ts` directly; on Windows there is no shebang support, so always use `node bin/notify.ts ...`. Use `--outbox <dir>` or the `FEISHU_NOTIFY_OUTBOX` environment variable when your outbox is not the default.

**Writing reminders from any language.** The CLI is optional: any program can send a reminder by writing a JSON file in the format above into the outbox folder. To avoid the worker reading a half-written file, write it first under a temporary name that starts with `.` (or does not end in `.json`), then rename it to a unique `*.json` name in the same folder. Files that still fail to parse after about 10 seconds are moved to `failed/`.

**Delivery & archives.** The worker watches the outbox folder (top level only) and sends new files almost immediately; a periodic scan (default every 60 seconds) is only a fallback. Processed files are moved to `sent/` or `failed/` (with a `.error.json` sidecar explaining the error). Files in `sent/` and `failed/` older than the **Keep sent/failed files (days)** setting (default 30, range 1–365, `0` disables) are deleted at startup and once a day; unsent files at the top level are never deleted.

**Windows.** Paths accept `~`, `~/` and `~\`. File watching uses a non-recursive `fs.watch`, which Windows supports. If Windows briefly locks a file (antivirus, indexer, writer still open), moving it is retried, and a reminder that was already delivered is never sent twice.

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
  - 运行 CLI 需要 Node.js 22.18+ 或 24+。Windows 不支持 shebang，请用 `node bin/notify.ts ...` 调用（macOS/Linux 也可直接 `./bin/notify.ts`）。
  - 任何语言都能发提醒：按上面的 JSON 格式往发件箱写文件即可。为避免读到写了一半的文件，先写成以 `.` 开头（或不以 `.json` 结尾）的临时文件，再在同一目录内改名为唯一的 `*.json`。约 10 秒后仍无法解析的文件会移入 `failed/`。
  - 处理过的文件移入 `sent/` 或 `failed/`（附 `.error.json` 说明错误）。设置项「保留天数」（默认 30，可设 1–365，0 表示不清理）控制自动清理：启动时清理一次，之后每天一次，只删除 `sent/` 和 `failed/` 中超期的文件，发件箱顶层未发出的文件绝不删除。
  - Windows：路径支持 `~`、`~/`、`~\`；文件监听使用非递归 `fs.watch`（Windows 支持）；文件被短暂占用（杀毒、索引、写入方未关闭）时会重试移动，已发出的提醒不会重复发送。
- **给 Orca bot 用（agent 技能）**：`skills/feishu-notify/` 是通用版提醒技能，告诉 agent 怎么发、什么时候发。Orca 插件 manifest 目前不能直接给 agent 贡献技能（`contributes.skills` 为保留字段），需要手动安装：
  1. 把 `skills/feishu-notify/SKILL.md` 和 `rules.template.md` 复制到 bot home 的 `skills/feishu-notify/` 下（Orca 会把 bot 的 skills 目录链接给它能用的所有 agent）。
  2. 把复制后的 `SKILL.md` 里命令中的 `<plugin-dir>` 改成本插件目录的实际路径。
  3. 首次使用：规则存在用户自己的 `~/.feishu-notify/rules.md`（Windows 为用户目录下同名路径）。文件不存在时 agent 先不发提醒，而是问你 `notify.ts` 路径和发件箱目录、哪些情况发什么级别（以 `rules.template.md` 的默认建议表为起点）、是否启用电话加急，然后写好 `rules.md` 给你看过再继续。以后说「改一下飞书提醒规则」，agent 会直接改这个文件。
- **中英双语**：设置项「语言 / Language」可选「自动」（默认：Orca 界面语言为中文时用中文，否则英文；面板未打开过时参考系统语言）、「中文」、「English」，也可在侧边栏「设置」标签页直接切换，立即生效。范围包括面板全部文字、桌面通知、错误信息，以及发到飞书的固定文字（Needs you 卡片标题前缀、提示、「✅ 已回复」状态、测试提醒）；你自己写的提醒标题/正文、事项标题和问题不会被翻译。文案集中在 `src/i18n.ts`。Orca 的 manifest 不支持多语言，所以 Orca 设置页里的设置项标题写成「中文 / English」。
- **现有应用手动补开配置（飞书开放平台）**：
  1. 权限管理：开启 `im:message.p2p_msg:readonly`（用于引用卡片文字回复）。
  2. 事件与回调：订阅方式选择「使用长连接接收事件（WebSocket）」，订阅事件 `im.message.receive_v1` 和回调 `card.action.trigger`。
  3. 创建并发布应用新版本使配置生效。

## License

MIT
