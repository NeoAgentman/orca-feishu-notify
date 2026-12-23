# Feishu Notify for Orca

**English** | [简体中文](README.zh-CN.md)

Get important reminders from [Orca](https://github.com/stablyai/orca) on Feishu or Lark, and answer your bots' **Needs you** items right from the chat.

> Version `0.4.8`. Please [report problems](https://github.com/NeoAgentman/orca-feishu-notify/issues).

| Records | Settings | Setup guide |
|---|---|---|
| ![Records tab](docs/images/records-en.png) | ![Settings tab](docs/images/settings-en.png) | ![Setup guide: checks](docs/images/guide-3-checks-en.png) |

## Features

- **Three reminder levels**: a plain card, an in-app urgent buzz, or a phone-call buzz for real emergencies.
- **Needs you on Feishu.** New Needs you items from the Orca bots you pick arrive as cards. Answer with a tap on an option button or by quoting the card with your own text; the answer is written back to Orca and the card turns into "✅ Replied".
- **Outbox folder.** Scripts and agents send a reminder by writing a small JSON file. Delivery is almost immediate, with 24-hour de-duplication, and archives are cleaned up automatically.
- **Routes to group chats.** Name a Feishu group once (for example `steam`) and send to it with `--to steam`. Without `--to`, reminders come to you directly.
- **CLI** (`bin/notify.ts`) and an **agent skill** that teaches Orca bots when and how to remind you.
- **Guided setup.** Create the Feishu app by scanning a QR code, let the plugin check permissions and events, send a test reminder, and install the agent skill with one click.
- **Private by design.** Secrets stay in Orca's encrypted storage, and only your own Feishu account can answer.
- English and Chinese UI. No runtime dependencies.

## Requirements

- **Orca 1.4.246** or newer.
- A **Feishu or Lark enterprise self-built app** ("企业自建应用"). The setup guide can create it for you by QR code. You need permission to create apps in your organization, and an admin may have to approve the app version.
- **Node.js 22.18+ or 24+**, only if you use the `bin/notify.ts` CLI. The plugin itself runs inside Orca.

## Installation

```sh
orca plugin install NeoAgentman/orca-feishu-notify
```

Approve the requested capabilities when Orca asks, then open the **Feishu Notify** panel (bell icon) in the sidebar.

The plugin asks for these capabilities:

| Capability | Used for |
|---|---|
| `secrets:own` | App ID and App Secret, in Orca's encrypted storage |
| `storage:own` | Non-secret settings, recent records, dedupe keys, guide progress |
| `settings:own` | Reading and updating the plugin's settings |
| `notifications:show` | Desktop notifications for setup results and delivery errors |
| `agent:read` | Only to wake the plugin's background worker when an agent changes status (see **Background start** under [How it works](#how-it-works)). The event's content is not read, logged or stored |

**Upgrading from 0.4.2 or earlier:** `agent:read` is new, so Orca asks you to approve the plugin once more after the update.

## Quick start

The first time you open the panel, a setup guide walks you through eight steps. Your progress is saved, so you can close the panel and come back later.

1. **Welcome.**
2. **Create the app.** Scan the QR code with Feishu or Lark. This creates an app with the bot, permissions, event and callback already filled in, and saves your `open_id` as the only recipient. If you already have an app, use **Manual Setup** instead and enter its App ID, App Secret and your `open_id`.
3. **Checks.** The plugin checks what it can by itself and sends you a verification card. Tap **Verify** on the card and send the bot any message; both checks then turn green. It also reads the group list to check `im:chat:readonly` and, if it is missing, links to the app's Permissions page. Urgent permissions can only be confirmed in the Feishu Open Platform, so you tick those by hand.
4. **Settings.** Choose the Orca bots whose Needs you items should reach you, the outbox folder and the language.
5. **Test.** Send yourself a test reminder and confirm it arrived.
6. **Groups** (optional). Add the bot to a Feishu group, refresh the group list, create a route and send a test to it. Skip it if you have no groups.
7. **Skill** (optional). Install the agent skill into your Orca bots.
8. **Done.** A summary of what was set up.

| 1 Welcome | 2 App | 3 Checks | 4 Settings |
|---|---|---|---|
| ![](docs/images/guide-1-welcome-en.png) | ![](docs/images/guide-2-app-en.png) | ![](docs/images/guide-3-checks-en.png) | ![](docs/images/guide-4-settings-en.png) |

| 5 Test | 7 Skill | 8 Done |
|---|---|---|
| ![](docs/images/guide-5-test-en.png) | ![](docs/images/guide-6-skill-en.png) | ![](docs/images/guide-7-done-en.png) |

The QR code in these screenshots is a placeholder. You can skip the guide at any time and run it again later from **Settings → Connection → Setup guide**. Installs that are already configured never see it automatically.

## Usage

### Reminder levels

| Level | What you get | Notes |
|---|---|---|
| `normal` | An interactive card: title, Markdown body, optional link button and "from" label | Default |
| `urgent` | The card plus an in-app urgent buzz | Uses the `im:message.urgent` permission |
| `phone` | The card plus a phone-call buzz | Places a real phone call. Uses your organization's urgent quota, so failed buzzes are not retried |

### Formats: card or rich text

| Format | What it looks like | Use it for |
|---|---|---|
| `card` (default) | An interactive card with a coloured header by level, a link button and a "from" note | Short alerts that should stand out |
| `post` | A Feishu rich text message: the title, the body's Markdown, then the link and the sender (or a route note) as closing lines. It reads like a normal chat message and has no colour | Long content, daily reports, anything that should look like a normal message |

Both formats go to groups with `to`, fall back to your direct chat the same way, and support `urgent` and `phone` buzzes, which still reach only you. Needs you cards and the setup guide's verification card are always cards.

**Size limit.** Feishu accepts at most 30 KB per card or rich text request ("卡片消息、富文本消息请求体最大不能超过 30 KB", [Send message](https://open.feishu.cn/document/server-docs/im-v1/message/create); text messages may be 150 KB). The plugin never shortens a reminder: one that is too large is recorded as failed with its size and the limit, and the file moves to `failed/`. The CLI refuses it before writing anything.

### Outbox JSON

Write a `*.json` file into the outbox folder (default `~/.feishu-notify/outbox`):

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

| Field | Required | Description |
|---|---|---|
| `level` | no | `normal` (default), `urgent` or `phone` |
| `title` | yes | Card title |
| `body` | yes | Card body, Markdown |
| `url` | no | `http(s)://` link shown as a button |
| `dedupeKey` | no | Reminders with the same key are sent at most once per 24 hours |
| `from` | no | Sender label shown on the card |
| `to` | no | Route name: send to that route's group instead of your direct chat (see [Routes to group chats](#routes-to-group-chats)) |
| `format` | no | `card` (default) or `post` (rich text, see [Formats](#formats-card-or-rich-text)) |
| `category` | no | Sender-declared message category (`fault`, `notice`, `general`) used with per-sender outbox policies. Ignored if unknown in the legacy shared outbox; rejected in per-sender outboxes |

- **Write atomically.** Write the file under a temporary name that starts with `.` (or does not end in `.json`), then rename it to a unique `*.json` name in the same folder. Files that still cannot be parsed after about 10 seconds are moved to `failed/`.
- **Archives.** Processed files move to `sent/` or `failed/`; a failed file gets a `.error.json` file next to it that explains the error. Archives older than the retention setting are deleted. Unsent files at the top level are never deleted.
- **Orca closed?** Reminders wait in the outbox and are sent when the plugin's worker next starts (see **Background start** under [How it works](#how-it-works)), each only once.
- **Route list.** The plugin keeps `.routes.json` in the outbox folder up to date with your route names and group names (no group ids) for `notify.ts --list-routes`. Files starting with `.` are never sent.

### CLI

```sh
node bin/notify.ts \
  --level urgent \
  --title "Server disk above 90%" \
  --body "Host **build-1** is at 93% disk usage." \
  --from "Monitor" \
  --dedupe-key "disk-build-1-2026-12-15"
```

| Option | Description |
|---|---|
| `--level <normal\|urgent\|phone>` | Reminder level (default `normal`) |
| `--title <text>` | Card title (required) |
| `--body <markdown\|->` | Card body; `-` reads it from stdin (required) |
| `--url <https://...>` | Optional link button |
| `--dedupe-key <key>` | Optional 24-hour de-duplication key |
| `--from <name>` | Optional sender label |
| `--to <route>` | Optional route name (lower-case letters, digits and hyphens): send to that route's group |
| `--format <card\|post>` | Message format (default `card`); `post` sends rich text. A reminder over the 30 KB limit is refused with its size (note: trusted outbox label and downgrade notice also count toward 30 KB) |
| `--category <fault\|notice\|general>` | Optional sender-declared category used with per-sender outbox direct-message policies (not authentication) |
| `--list-routes [--json]` | Print the routes set up in the plugin (route name and group name, no group ids) and exit. Reads `.routes.json`, which the plugin keeps in the outbox folder while Orca runs |
| `--outbox <dir>` | Outbox folder (default `$FEISHU_NOTIFY_OUTBOX` or `~/.feishu-notify/outbox`) |

On macOS and Linux you can also run `./bin/notify.ts` directly. Windows has no shebang support, so use `node bin/notify.ts`.

**Fixed path.** Every time it starts, the plugin copies the CLI to `~/.feishu-notify/bin/notify.ts` (`%USERPROFILE%\.feishu-notify\bin\notify.ts` on Windows), next to a `package.json` that lets Node run it on its own. An installed plugin lives in a folder named after its version's content hash, which changes with every update, so scripts and agents should call the fixed copy: `node ~/.feishu-notify/bin/notify.ts --title ...`.

### Routes to group chats

A route is a short name, such as `steam` or `ci-2`, for one Feishu group the bot is in. Reminders sent with `--to <route>` (or `"to"` in the JSON file) go to that group; reminders without it still come to your direct chat.

1. In Feishu, add the bot to the group (group settings → **Bots** → add the app).
2. The app needs the `im:chat:readonly` permission to list its groups. Apps created by QR code since 0.4.0 have it. For an older app, add it in the Open Platform (**Permissions & Scopes**); it needs no admin review and takes effect once added (if it still fails, publish a new version). Until then the Routes card shows a hint instead of the group list.
3. In the panel, open **Settings → Groups**, press **Refresh**, expand **＋ Add group**, type a route name, pick the group and press **Add route**. **Send test** posts a test reminder through the route.
4. Send: `node bin/notify.ts --to steam --title "Build finished" --body "..."`. `node bin/notify.ts --list-routes` shows which routes exist.

The setup guide has an optional **Groups** step that walks through the same steps. The agent skill only uses routes listed in your `rules.md`, and asks you before suggesting a new group.

- **Fallback.** If the route does not exist, or the group cannot be reached (for example the bot was removed), the reminder comes to your direct chat with a note naming the route and the reason, and Records shows it as a fallback.
- **Urgent and phone.** The buzz always goes only to you, on the group message. Feishu can buzz you there only if you are in the group and the group lets the bot buzz (group settings: everyone may send urgent messages, or the bot is an admin). Otherwise the plugin sends you a direct copy that carries the buzz.
- **Needs you cards are never sent to groups.**
- Group ids are kept only in the plugin's local storage, and logs name the route, never the group id.

### Per-sender outboxes & permissions

By default, the plugin watches one shared outbox (`~/.feishu-notify/outbox`) with no restrictions. To limit what each script or agent can send, open **Settings → Bot access**, expand **＋ Add bot**, and add a separate folder per sender:

- **Identity by folder.** The plugin attributes each message to the configured outbox folder it came from, never to the `from` field in the JSON. On the card, the trusted outbox label is shown first.
- **Direct messages.** Choose **Blocked**, **Selected categories only** (`fault`, `notice`, `general`), or **All (including uncategorized)**. In category mode, pass `--category <fault|notice|general>` (or `"category"` in JSON); missing, invalid or unticked categories are rejected.
- **Group routes.** Tick the route names this outbox may use. Disallowed routes are rejected and moved to `failed/` — they never fall back to your direct chat. If an allowed route fails to send, it only falls back to direct chat when direct messages are also allowed for that message.
- **Max level.** Choose `normal`, `urgent` or `phone`. A message above the limit is downgraded to `maxLevel` and sent with a note rather than dropped.
- **Legacy shared outbox.** Stays on by default so existing callers keep working. Turn it off once all senders use their own folders.
- **Calling a per-sender outbox.** Pass `--outbox <dir>` (or set `FEISHU_NOTIFY_OUTBOX`) and, for category-restricted direct messages, `--category <fault|notice|general>`. Files written to a disabled outbox wait untouched until it is re-enabled.

Note that `category` is declared by the sender to prevent accidental sends, not cryptographic authentication, and processes under the same OS user account share filesystem access.

### Needs you

With **Auto-push Needs you** on, the plugin checks the selected bots every 30 seconds by default and sends a card each time an item enters Needs you or the bot asks a new question. As in Orca, only the bot's latest open question is shown, as a row of option buttons with the recommended option highlighted. A Needs you with only a comment shows that comment and no buttons. To answer in your own words, **quote the card** in Feishu and type your reply.

Before an answer is written back, the plugin checks that it came from your `open_id`, that the bot is still selected, and that the question is still open. It then mails the answer to the bot, in the chat that owns the item (or the bot's Home Chat if that chat was closed), with instructions on how to record the reply and move the item out of Needs you, and updates the card in place. If the answer cannot be written back, the toast says why; you can still answer in Orca. When you handle a Needs you item in Orca instead, its Feishu card updates automatically on the next check.

**Hold while you are at the computer** (macOS, on by default): when a new Needs you item arrives while the screen is unlocked and you used the keyboard or mouse in the last 5 minutes, the card is not sent yet (switching to another app still holds it). It is sent once you step away (idle for 5 minutes or screen locked), or after 10 minutes if the item is still waiting. Items you handle in Orca meanwhile are never sent. If Orca stops the plugin's background worker while a card is held, the card is sent right before it stops. Both times can be changed in Orca's plugin settings. The check uses the built-in `ioreg` command and needs no extra permission; on Windows and Linux cards are sent at once as before.

> **Only quoted replies count.** A plain message to the bot that does not quote a Needs you card is dropped silently: there is no reply and it is not forwarded anywhere. The bot is not a chat assistant.

### Agent skill for Orca bots

`skills/feishu-notify/` tells an agent when to send a reminder and how (by writing to the outbox through the fixed CLI copy, `~/.feishu-notify/bin/notify.ts`). Install it with one click in the guide's **Skill** step. The plugin copies it to `~/.orca/bots/<bot>/skills/feishu-notify/` and fills in the full path of `notify.ts` and your outbox folder.

To install it by hand, copy `SKILL.md` and `rules.template.md` into `<bot home>/skills/feishu-notify/`. On Windows, replace `~/.feishu-notify/bin/notify.ts` with the full path.

**Updates.** The plugin keeps a fingerprint of each skill file it installs. When a plugin update brings a new skill, the next start replaces the files you have not edited. Files you edited are kept, and the guide's **Skill** step marks the bot **New version available; your copy was edited**, with **View changes** and **Overwrite my copy**. Only `SKILL.md` and `rules.template.md` are ever written; other files in the folder are left alone.

Skills installed by 0.4.1 or earlier point at the plugin's old folder and have no fingerprints. On the first start of 0.4.2 the plugin puts the old plugin folder and outbox back into each file and compares the result with the templates those releases shipped. A match means the copy was not edited, so it is updated; otherwise it is treated as edited and only flagged.

The first time an agent wants to send a reminder, it asks you which situations deserve which level and whether phone urgent is allowed. It saves your answers in `~/.feishu-notify/rules.md`. Edit that file, or ask the agent to change it, at any time. The plugin never changes `rules.md`. The rules template carries a version line (`<!-- feishu-notify-rules: 3 -->`); when your `rules.md` is older, the agent lists what is new and asks before adding it, and the guide's **Skill** step says so too.

## Configuration

These settings are in Orca's plugin settings and also in the panel:

| Setting | Key | Default | Description |
|---|---|---|---|
| Outbox folder | `outboxDir` | `~/.feishu-notify/outbox` | Folder watched for `*.json` reminders (top level only). `~` is your home folder |
| Fallback scan interval | `scanIntervalSeconds` | `60` | 2–600 seconds. New files are picked up by the file watch almost immediately; the scan only catches anything it missed |
| Keep sent/failed files | `retentionDays` | `30` | 0–365 days; `0` disables cleanup. Runs at startup and once a day |
| Auto-push Needs you | `needsYouEnabled` | `false` | Send new Needs you items from the selected bots. The setup guide recommends turning it on |
| Needs you poll interval | `needsYouIntervalSeconds` | `30` | 10–600 seconds |
| Hold while you are at the computer | `needsYouHoldWhenActive` | `true` | macOS only. Hold new Needs you cards while the screen is unlocked and you are active |
| Away after idle | `needsYouActiveIdleMinutes` | `5` | 1–60 minutes without keyboard or mouse input |
| Longest hold | `needsYouHoldMaxMinutes` | `10` | 1–240 minutes, then the card is sent anyway |
| Reply to Needs you from Feishu | `replyEnabled` | `true` | Keep the long connection open to receive button clicks and quoted replies |
| Language | `language` | `auto` | `auto`, `zh` or `en`. Auto follows Orca's UI language, or the system language before the panel first opens |
| Legacy bot name | `needsYouBotName` | — | Old single-bot setting, migrated to the bot list automatically. Leave it empty |

These are set only in the panel:

| Item | Where |
|---|---|
| App ID, App Secret | Guide step 2 or Settings → Connection → App details. Stored in Orca's encrypted storage |
| Region (Feishu or Lark) and recipient `open_id` | Captured by the QR flow, or entered in Manual Setup |
| Watched bots | Settings → General → Watched bots (from `orca bot list`) |
| Routes (route name → group) | Settings → Groups. Stored locally (`feishu.routes`) |

### Feishu app permissions

Apps created by QR code get all of these filled in. For an app set up by hand, or an older app, add them in the Open Platform and **publish a new version**.

| Permission, event or callback | Used for | How the guide's Checks step verifies it |
|---|---|---|
| `im:message` | Sending and updating cards | Detected when the verification card is delivered |
| `im:message:send_as_bot` | Sending as the bot | Detected when the verification card is delivered |
| `im:message.p2p_msg:readonly` | Reading your quoted replies to the bot | Detected when you send the bot a message (with the event below) |
| `im:message.urgent` | In-app urgent buzz | Cannot be checked without buzzing you; confirm by hand |
| `im:message.urgent:sms` | SMS urgent buzz | Cannot be checked; confirm by hand |
| `im:message.urgent:phone` | Phone-call urgent buzz | Cannot be checked; confirm by hand |
| `im:chat:readonly` | Listing the bot's groups for routes | Detected by reading the group list |
| Event `im.message.receive_v1` | Quoted replies | Detected when you send the bot a message |
| Callback `card.action.trigger` | Answer buttons on cards | Detected when you tap **Verify** on the verification card |

Events and the callback must use **Receive events through persistent connection**.

## How it works

```mermaid
flowchart LR
  subgraph Local["Your computer"]
    A["Scripts / agents"] -->|"write *.json"| O[("Outbox folder")]
    C["bin/notify.ts"] -->|"write *.json"| O
    O -->|"file watch + fallback scan"| W["Feishu Notify worker<br/>(inside Orca)"]
    B["Orca bots"] -->|"Needs you items<br/>(orca bot CLI)"| W
    W -->|"write answers"| B
  end
  W -->|"HTTPS: cards, urgent buzz"| F["Feishu / Lark Open Platform"]
  F -->|"WebSocket long connection:<br/>button clicks, quoted replies"| W
  F <--> U["You, in Feishu / Lark"]
```

- **Sending.** The worker watches the outbox folder with a non-recursive file watch and sends new files almost immediately. A periodic scan is a fallback that also restarts the watch if it stopped. Each file is sent once, then moved to `sent/` or `failed/`.
- **Needs you.** The worker polls the selected bots through the `orca` CLI and sends one card per new item. It remembers up to 200 cards so it can update them later.
- **Replies.** The worker keeps a Feishu WebSocket long connection (no public URL or server needed) and receives `card.action.trigger` callbacks and `im.message.receive_v1` events through it. It reconnects with exponential backoff, up to 60 seconds between attempts.
- **Background start.** Orca runs a plugin's worker only when it is needed (a command, an event it subscribed to, or a panel request) and stops it after it has been idle. Feishu Notify subscribes to agent status events (`agent.status.changed`), so any agent starting, finishing or waiting starts the worker in the background, and you do not need to open the panel. The events are only a wake-up signal; the plugin ignores their content. When Orca stops the worker, it finishes the reminder it is sending, then closes the file watch and the long connection; on the next start it sends whatever waited in the outbox meanwhile, without sending anything twice.
- **Start-up.** The worker refreshes the CLI copy in `~/.feishu-notify/bin/` and updates installed agent skills that nobody edited (see [Agent skill for Orca bots](#agent-skill-for-orca-bots)).

## Security & privacy

- The App ID and App Secret are stored **only in Orca's encrypted secret storage**. The panel never shows the App Secret.
- **Only your `open_id`** can answer. Clicks and messages from anyone else are ignored. Button payloads carry identifiers only, never answer text.
- **Message bodies are not logged.** Logs record reminder titles, bot names, outbox ids and labels, route names, outbox file names, the folders it copies the CLI into, the skill files it updates, level downgrades, and delivery status, never message bodies, reply text or secrets.
- Local plugin storage keeps the last 20 deliveries (titles and status) and the last 10 replies, including the answer text you sent. Nothing is sent anywhere except the Feishu or Lark Open Platform. There is no telemetry.

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## Troubleshooting

| Symptom | What to check |
|---|---|
| The test reminder does not arrive | Run the guide's **Checks** step. Make sure the bot capability is enabled, `im:message` and `im:message:send_as_bot` are granted, and **a version is published** (Open Platform → Version Management). The app must be available to you |
| "Card callback" or "Message event" stays "Not yet" | In the Open Platform, open **Events & Callbacks**, choose **Receive events through persistent connection** for both events and callbacks, then add the `im.message.receive_v1` event and the `card.action.trigger` callback. Add the `im:message.p2p_msg:readonly` permission. **Publish a new version** after any change. Then press **Send again** in the guide |
| Buttons on Needs you cards do nothing | The long connection must be connected (shown as "WS: Connected" in Records). Check that **Reply to Needs you from Feishu** is on and the bot is selected under Watched Bots |
| Reminders are only sent after I open the panel | After upgrading from 0.4.2 or earlier, approve the plugin again in Orca (the new `agent:read` permission). Right after Orca starts, the worker waits for the first agent status change or for the panel to open (see [Limitations](#limitations)) |
| No replies while Orca is closed | Expected. The long connection runs inside Orca, so clicks and replies are only received while Orca is open |
| Urgent or phone buzz fails | Grant `im:message.urgent`, `im:message.urgent:sms` and `im:message.urgent:phone`, and publish a new version. Urgent buzzes use your organization's quota |
| The Routes card says the app cannot read its group list | Add the `im:chat:readonly` permission in the Open Platform (no admin review; takes effect once added, otherwise publish a new version), then press **Refresh group list** |
| A group is missing from the list | Add the bot to that group in Feishu (group settings → Bots), then refresh. The list only shows groups the bot is in |
| A routed reminder came to my direct chat | The card's note says why: the route does not exist, or the group could not be reached (bot removed, group dissolved) |
| A reminder file ended up in `failed/` | Read the `.error.json` file next to it |

## Limitations

- **Orca must be running** to send reminders and to receive answers. Reminders written while Orca is closed are sent later; button clicks made while it is closed are lost.
- **Background start needs agent activity.** Right after Orca starts, or after Orca stopped the idle worker, the worker runs again only on the next agent status change or when you open the panel. Until then reminders wait in the outbox (they are sent on start) and Feishu button clicks or quoted replies are not received. Needs you items come from agents, so an agent changing status starts the worker before they appear.
- **Plain messages are ignored.** Only answers to Needs you cards (buttons or quoted replies) are accepted. Anything else is dropped silently.
- **One recipient**: the owner who created or configured the app. Routes post to groups, but buzzes and Needs you cards only ever go to the owner.
- **Urgent permissions cannot be detected automatically.** Checking them would mean sending a real buzz, so you confirm them by hand in the guide.
- **One-click skill install** relies on Orca's bot home layout (`~/.orca/bots/<bot>/bot.json`). If a bot's home cannot be found, the guide shows manual steps instead.
- The panel shows the last 20 deliveries and the last 10 replies.
- Needs you is polled (every 30 seconds by default), not pushed by Orca.
- Per-sender outbox `category` values are sender-declared to prevent accidental sends, and same-OS-account processes cannot be strictly isolated by folder permissions alone.

## Roadmap

- Contribute the agent skill through the plugin manifest once Orca supports it.

Ideas and votes are welcome in [issues](https://github.com/NeoAgentman/orca-feishu-notify/issues).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, checks and commit conventions. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
