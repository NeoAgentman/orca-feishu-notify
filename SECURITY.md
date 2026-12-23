# Security Policy

## Supported versions

Only the latest release (currently `0.4.x`) receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub's [private vulnerability reporting](https://github.com/NeoAgentman/orca-feishu-notify/security/advisories/new) for this repository.

Include what you found, how to reproduce it, and what an attacker could do with it. Do not include real App Secrets, tokens or open_ids. You should get a reply within a week.

## How the plugin handles your data

- **Credentials.** The App ID and App Secret are stored only in Orca's encrypted secret storage (`secrets:own`). The panel never shows the App Secret and never sends it to the panel process.
- **Agent status events.** The plugin asks for `agent:read` and subscribes to `agent.status.changed` only so that agent activity starts its background worker. The handler does nothing: the event's content (workspace, pane, title, state) is not read, logged, stored or sent anywhere.
- **Who can reply.** Card button clicks and messages are accepted only from the owner's `open_id` (the person who created the app by scanning the QR code, or the one entered in manual setup). Anything else is ignored. Button payloads carry only identifiers (`kind`, bot name, item number, question id, option index), never answer text, and every answer is re-checked against the live Needs you item before it is written back to Orca.
- **No free-form chat.** Messages that do not quote a Needs you card are dropped silently. The bot never runs commands from Feishu.
- **Logs.** The plugin logs reminder titles, bot names, outbox ids/labels, route names, outbox file names and paths, the folder it copies the CLI into, the names of the skill files it updates, level downgrades, and delivery status (never group chat ids), but never message bodies, reply text or secrets.
- **Local storage.** Plugin storage keeps the last 20 deliveries (titles, outbox identity, optional category/downgrade and status), the last 10 replies (including the answer text you sent), 24-hour dedupe keys, a map of Needs you cards (up to 200), your routes (route name, group chat id and group name), per-sender outbox configurations and permissions, and a SHA-256 fingerprint of each skill file it installed, per bot. Delivery records also note the route and group name a reminder went to. It stays on your machine. The worker also writes route names and group names (never group chat ids) to `.routes.json` in each enabled outbox folder (filtered to allowed routes for per-sender outboxes) so `bin/notify.ts --list-routes` can show them.
- **Per-sender outbox limits.** Outbox permissions match files by folder, not by the `from` field in JSON, and block disallowed routes from falling back to direct chat. Message `category` values (`fault`, `notice`, `general`) are declared by the sender to prevent accidental sends and are not authentication. A sender writing to the unrestricted legacy outbox can set its `from` text to match another outbox's label; check the outbox badge in Records for trusted attribution. Processes running under the same OS user account share filesystem permissions, so folder separation cannot provide strict isolation on its own.
- **Files in your home folder.** On every start the worker copies `bin/notify.ts` and a small `package.json` (`"type": "module"`) to `~/.feishu-notify/bin/` (`%USERPROFILE%\.feishu-notify\bin\` on Windows), so agents can run the CLI from a path that does not change when the plugin updates. It rewrites only those two files, and only when their content differs. For bots that have the agent skill installed, it also replaces `SKILL.md` and `rules.template.md` in `<bot home>/skills/feishu-notify/` with the new version, but only files whose content still matches what the plugin wrote; edited files and every other file are left alone, and `~/.feishu-notify/rules.md` is never written. The plugin only reads `rules.md` to compare its version line and section headings with the template for the guide.
- **Presence check (macOS).** To hold Needs you cards while you are at the computer, the worker runs the built-in `ioreg` command to read the keyboard/mouse idle time and whether the screen is locked. The result is used only for that decision; it is not stored, logged or sent anywhere. Turn it off with `needsYouHoldWhenActive`.
- **Network.** The plugin talks only to the Feishu or Lark Open Platform (`open.feishu.cn` / `open.larksuite.com` and the account endpoints used for QR app creation). There is no telemetry.
