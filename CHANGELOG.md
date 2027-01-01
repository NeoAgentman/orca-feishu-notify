# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Needs you in one confirmed internal group.** Watched bots can share new rounds with an existing group route. Only the configured owner can answer using buttons or a card form. Multiple questions require one answer each before submission. Group delivery and replies require a verified current round. Answer partial or carried-over questions in Orca. Direct messages remain the default.

## [0.4.9] - 2026-12-24

### Changed

- **Four-tab Settings layout.** Reorganized Settings from seven stacked cards into four keyboard-accessible tabs (**General**, **Groups**, **Bot access**, **Connection**). Secondary forms (add group, add bot, legacy shared outbox, app details, outbox & cleanup) collapse by default; Bot access uses a single-open accordion with summary lines; problem tabs show a red dot with screen-reader text (features turned off by choice are not flagged). Remembers the last active tab and preserves open sections, drafts and focus across refreshes. Action feedback appears on the tab where the action ran. Disconnected installs open directly to Connection with App details expanded.
- **Records show attention items first.** Both **Needs you Replies** and **Recent Deliveries** keep failed, partial, rejected and fallback entries visible and fold normal entries (sent, downgraded-but-delivered, deduped, replied, duplicate) into a single expandable row, preserving manual expansion across refreshes. Storage limits are unchanged.
- **Sender label on every record.** Each delivery and reply row leads with its sender (**Test**, **Shared outbox**, the trusted per-sender outbox label, or the bot name for Needs you deliveries and replies). Needs you records and replies now store an optional `botName` field; shared outbox records store `legacyOutbox: true`. Older records without source metadata display **Source not recorded** without guessing or backfilling. Leading duplicate bot prefixes in Needs you titles are stripped on display.

## [0.4.8] - 2026-12-23

### Added

- **Per-sender outboxes and permissions.** You can now add separate outbox folders in **Settings → Outboxes & Permissions**. The plugin identifies each sender by which folder the reminder file came from (never by the `from` field in JSON), enforces per-outbox direct-message policy (`none`, `categories`, or `all`), allowed group routes, and a max level. Disallowed messages are marked `rejected` and moved to `failed/` without falling back to direct chat. Levels above `maxLevel` are downgraded and sent with a note instead of dropped. The optional `--category fault|notice|general` CLI flag / JSON field is sender-declared to prevent accidental sends, not cryptographic authentication. The legacy shared outbox remains enabled by default, ignores unknown `category` values for compatibility, and can be turned off after migration. Nested and duplicate folders (including symlinks and case-insensitive paths) are rejected, and per-sender dedupe keys live in a separate storage map.

## [0.4.7] - 2026-12-18

### Changed

- **Hold Needs you whenever you are at the computer (macOS).** The presence check no longer requires Orca to be the frontmost app: new Needs you cards now wait whenever the screen is unlocked and you used the keyboard or mouse recently, even if you switched to another app. Cards are still sent once you lock the screen, stay idle past `needsYouActiveIdleMinutes`, or reach `needsYouHoldMaxMinutes`. The check now runs only `ioreg` (no `lsappinfo`).

## [0.4.6] - 2026-12-17

### Changed

- **Handling instructions in Feishu reply mail.** When a Needs you answer from Feishu is mailed to a bot (`Owner answered item #<n>`), the mail now follows the plugin's language setting (English or Chinese) and includes step-by-step instructions to read the item's `Version`, record the reply with `orca bot item set <n> --expected-version <Version> --status in-progress --comment ...` (or `--comment-file` for multi-line replies), and move to `in-progress` before changing to another status such as `waiting` or `done`. The agent skill (`skills/feishu-notify/SKILL.md`) documents the same steps.

## [0.4.5] - 2026-12-17

### Added

- **Hold Needs you while you are at Orca (macOS).** A new Needs you card waits while Orca is the frontmost app, the screen is unlocked and you used the keyboard or mouse recently, and is sent once you step away or after the longest hold (defaults: away after 5 idle minutes, hold at most 10 minutes). Items handled in Orca meanwhile are never sent. New settings `needsYouHoldWhenActive`, `needsYouActiveIdleMinutes` and `needsYouHoldMaxMinutes`; other systems send at once as before.

## [0.4.4] - 2026-12-16

### Added

- **Automatic Needs you card updates.** When a Needs you item is answered or handled in Orca (leaves Needs you, has its question answered or replaced, or is deleted), its Feishu card is updated in place on the next check and its buttons are removed. Cards already answered from Feishu stay "✅ Replied".

## [0.4.3] - 2026-12-16

### Added

- **Rich text reminders.** A reminder can be sent as a Feishu rich text message (`post`) instead of a card: set `"format": "post"` in the outbox JSON. The title stays the title, the body's Markdown is sent as one Markdown paragraph, the link as a link paragraph, and the sender or route note as a closing line. It reads like a normal chat message, which suits long content and daily reports. Groups (`to`), the direct-chat fallback and urgent or phone buzzes work as for cards. Cards stay the default.
- Reminders over Feishu's 30 KB limit for card and rich text messages are not sent and not shortened: the record shows the message size and the limit, and the file moves to `failed/`.
- `bin/notify.ts --format card|post` (default `card`) chooses the message format. The CLI refuses a reminder whose message would exceed Feishu's 30 KB limit, prints its size and the limit, and writes nothing.
- The agent skill and the rules template (now version 3, with a **Format** section) say when to use `--format post`: long content, daily reports, or messages that should look like a normal chat message. Agents with an older `rules.md` offer to add the section.
- **Starts in the background.** The plugin subscribes to Orca's agent status events (new permission `agent:read`), so any agent activity starts its worker: reminders in the outbox are sent, Feishu replies and Needs you cards work, without opening the panel first. The events are only used to wake the worker; their content is not read, logged or stored. Orca asks you to approve the plugin again after this update because of the new permission.

### Fixed

- When Orca stops the plugin's worker (for example after it has been idle), the reminder or Needs you card being sent is finished and recorded first, and no new one is started, so it is not sent again on the next start. A Feishu long connection that was still being set up is no longer opened after the worker stopped.

## [0.4.2] - 2026-12-16

### Added

- On every start the plugin copies `bin/notify.ts` to a fixed folder, `~/.feishu-notify/bin/` (`%USERPROFILE%\.feishu-notify\bin\` on Windows), together with a `package.json` that lets Node run it on its own. Unlike the plugin's own folder, this path stays the same across plugin updates.
- The rules template starts with a version marker (`<!-- feishu-notify-rules: 2 -->`), and new `rules.md` files keep it. When an agent finds a `rules.md` with an older marker or none, it sends as before, then lists what the template added and asks you before changing `rules.md`. The guide's Skill step also says when your `rules.md` is older than the template. The plugin itself never changes `rules.md`.
- **The agent skill updates itself.** The plugin remembers a fingerprint of each skill file it installs for a bot. When a plugin update ships a new skill, the next start replaces the files nobody edited; files you edited are kept and the guide's Skill step marks them **New version available; your copy was edited** with **View changes** (a line-by-line comparison of your copy and the new version) and **Overwrite my copy** buttons. Only `SKILL.md` and `rules.template.md` are touched; other files in the skill folder and your `rules.md` are not.
- Skills installed by 0.4.1 or earlier, which point at the plugin's old versioned folder, are migrated on the first start: a copy that is exactly what an earlier release installed (checked against the released templates, with its plugin folder and outbox put back) is replaced with the new version; an edited copy is only flagged in the guide.

### Changed

- The agent skill and its rules template run the CLI from `~/.feishu-notify/bin/notify.ts`. The setup guide fills in that path instead of the plugin's own folder, which changes with every plugin update, so an installed skill keeps working after updates. The skill also tells agents to use the fixed path when an older `rules.md` names another one, and to offer to fix that line.

## [0.4.1] - 2026-12-16

### Added

- The agent skill explains how to choose a group (only from the routes table in `rules.md`, checked with `--list-routes`), what to do when there is no group for a reminder, and how to walk you through setting one up. Reinstall the skill from the setup guide to get it.
- `bin/notify.ts --list-routes` (with optional `--json`) prints the routes set up in the plugin: route names and group names, never group ids. The plugin keeps this list in `.routes.json` in the outbox folder, because the CLI cannot read plugin storage.
- An optional **Groups** step in the setup guide (now eight steps): add the bot to a group, refresh the group list, create a route and send a test. It can be skipped when you have no groups.
- The setup guide's Checks step also checks the group list permission `im:chat:readonly` for existing apps. When it is missing, the check says where to add it and links to the app's Permissions page.
- The READMEs list every permission, event and callback the Feishu app needs, what each is for and how the setup guide checks it. A test keeps these lists in step with what the QR registration requests.

### Changed

- The panel, guide and READMEs describe adding `im:chat:readonly` the same way: it needs no admin review and takes effect once added; publish a new version only if it still fails.

## [0.4.0] - 2026-12-16

### Added

- **Routes to group chats.** A reminder with `"to": "<route>"` in its outbox file goes to the Feishu group of that route instead of your direct chat. If the route does not exist or the group cannot be reached (for example the bot was removed), the reminder comes to your direct chat with a note naming the route and the reason. Urgent and phone buzzes still go only to you; if Feishu cannot buzz you on the group message (you are not in the group, or the group does not let the bot buzz), a direct copy carries the buzz. Needs you cards stay in your direct chat.
- The app now asks for the `im:chat:readonly` permission, which lets the plugin list the group chats its bot is in. Apps created by QR code get it automatically; the setup guide's manual permission list includes it. Existing apps need it added by hand (see the README).
- A **Routes to groups** card in Settings: refresh the bot's group list, add a route by picking a group, send a test reminder through a route, or delete it. When the app lacks `im:chat:readonly`, the card says how to add it instead of failing.
- The Records tab shows where each reminder went: direct chat, a route's group, or a route that fell back to the direct chat (with the reason).
- `bin/notify.ts --to <route>` writes the route into the reminder file.
- The README, the agent skill and its rules template describe `--to`, routes and the `im:chat:readonly` permission. Reinstall the skill from the setup guide to get the new instructions.

## [0.3.1] - 2026-12-16

### Fixed

- Needs you cards no longer show buttons from older questions. Only the latest question of the current Needs you round counts: a newer question replaces an older one, and a question is closed once the item leaves Needs you, even if it was never answered. A Needs you with only a comment now gets a card without buttons.
- A Needs you with only a comment is sent again each time the item comes back to Needs you, instead of being skipped as a duplicate of the item's earlier card.
- Answers from Feishu are written back to Orca even after the chat that created the item was closed. They used to be sent to that chat by id and failed with `session_caller_not_live`; they now go to the chat that owns the item, or the bot's Home Chat once it is gone.
- When an answer cannot be written back, the Feishu toast now says why (chat closed, `orca` command missing, timeout, or Orca's own error message) and that you can answer in Orca instead, rather than only "try again later".
- A Needs you card without a question now shows the bot's comment instead of the item description, and its hint says to quote-reply the card to answer.
- Quote replies go to the question their card showed. A reply to an older card is passed on as text instead of being matched to a newer question, and replies to comment-only cards for the same item are no longer dropped as duplicates.

## [0.3.0] - 2026-12-15

First public release.

### Added

- **First-run setup guide** in the panel, in seven steps: welcome, create the app (QR or manual), permission and event checks, plugin settings, a test reminder, the agent skill, and a summary. Progress is saved, so you can close the panel and continue later. Configured installs never see it. Settings has a **Run setup guide again** button.
- **Automatic setup checks.** The plugin checks the App ID and App Secret, whether the bot capability is enabled, whether a version with the bot is published, the long connection, and whether the bot can message you. It sends a verification card: tapping **Verify** proves the `card.action.trigger` callback works, and sending the bot any message proves the `im.message.receive_v1` event works. Urgent permissions cannot be detected without sending a real buzz, so you confirm them by hand.
- **One-click agent skill install** into an Orca bot's home folder (`~/.orca/bots/<bot>/skills/feishu-notify`). It fills in the plugin path and your outbox folder. A manual fallback is shown when the bot's home cannot be found.
- The outbox is watched for changes, so reminders are sent almost immediately; the periodic scan is now only a fallback.
- `sent/` and `failed/` archives are cleaned up automatically after a configurable number of days.
- The outbox folder, scan interval and retention days can be changed in the panel.
- Chinese and English UI, with a language setting (Auto, 中文, English).
- A generic agent skill (`skills/feishu-notify/`) that tells Orca bots when and how to send reminders.
- English and Chinese READMEs, screenshots, CONTRIBUTING, SECURITY, issue and pull request templates, and a GitHub Actions workflow.

### Changed

- The source is reorganized by responsibility (`feishu/`, `outbox/`, `needs-you/`, `onboarding/`, `panel/`, `worker/`, `shared/`), with tests next to their modules and strict type checking.
- The reply self-check in Settings is replaced by the guide's checks step (still reachable via **Open checks**).
- Times in the panel follow the UI language (24-hour clock in Chinese).

### Fixed

- Outbox files that Windows briefly locks are retried instead of failing, and an already delivered reminder is never sent twice.

## [0.2.0] - 2026-12-14

### Added

- **Reply to Needs you from Feishu** over a Feishu WebSocket long connection: answer buttons for every open question (the recommended option highlighted) and quoted text replies. Only the owner's `open_id` is accepted. Each answer is re-checked against the live item before it is written back to Orca, and the card is then updated in place to "✅ Replied".
- Watch several Orca bots for Needs you items. The old single `needsYouBotName` setting is migrated automatically.
- A two-tab panel: **Records** (connection status, recent replies and deliveries) and **Settings**.
- Reconnects with exponential backoff (up to 60 seconds).

## [0.1.0]

Initial feature set. It predates this repository's history and was not published separately.

### Added

- Create the Feishu / Lark app by scanning a QR code, with the scopes, event and callback pre-filled and your `open_id` captured as the only recipient. Manual setup is available as a fallback.
- App ID and App Secret are stored only in Orca's encrypted secret storage.
- Three reminder levels: a plain card (`normal`), an in-app urgent buzz (`urgent`) and a phone-call buzz (`phone`). Failed buzzes are not retried, so urgent quota is not wasted.
- An outbox folder of JSON reminder files, with 24-hour `dedupeKey` deduplication and an optional `from` label.
- The `bin/notify.ts` CLI.
- Auto-push of Needs you items from an Orca bot.

[Unreleased]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.9...HEAD
[0.4.9]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.8...v0.4.9
[0.4.8]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.6...v0.4.7
[0.4.6]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/NeoAgentman/orca-feishu-notify/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/NeoAgentman/orca-feishu-notify/releases/tag/v0.3.0
[0.2.0]: https://github.com/NeoAgentman/orca-feishu-notify/commits/fec5277
