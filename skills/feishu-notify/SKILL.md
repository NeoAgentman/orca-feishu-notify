---
name: feishu-notify
description: Send the user an important reminder on Feishu / Lark (plain card, in-app urgent, or phone urgent) through the Orca Feishu Notify plugin. Use when a scheduled task fails, monitoring finds a problem, a service is down, or the user asked to be told on Feishu when something is done. Not for routine reports. 通过 Orca 插件 Feishu Notify 给用户本人发飞书提醒；任务失败、监控异常、服务故障或用户要求「做完飞书告诉我」时使用，日常汇报不用。
---

# Feishu reminders / 飞书提醒

The Orca plugin **Feishu Notify** watches an outbox folder and pushes every reminder file written there to the user's Feishu within seconds. If Orca is closed, reminders wait in the outbox and are sent when it opens.
插件监听发件箱目录，写入的提醒几秒内推到用户飞书；Orca 关闭时不会丢，打开后补发。

## Installing this skill / 安装

The plugin's setup guide (step "Skill", or Settings → **Run setup guide again**) installs this folder into an Orca bot's home with one click and fills in the full path of `notify.ts` and the outbox folder for you. To install by hand, copy `SKILL.md` and `rules.template.md` into `<bot home>/skills/feishu-notify/`.
插件的配置引导（「技能」一步，或设置 →「重新运行配置引导」）可一键把本目录装进 Orca Bot 的 home，并自动填好 `notify.ts` 的完整路径和发件箱目录。手动安装：把 `SKILL.md`、`rules.template.md` 复制到 `<bot home>/skills/feishu-notify/`。

The plugin keeps a copy of its CLI at a fixed path, **`~/.feishu-notify/bin/notify.ts`** (on Windows: `%USERPROFILE%\.feishu-notify\bin\notify.ts`), and refreshes it every time it starts, so this path keeps working after plugin updates. Always run that copy; never a `notify.ts` inside the plugin's own folder, which changes with every update.
插件会把 CLI 复制到固定路径 **`~/.feishu-notify/bin/notify.ts`**（Windows：`%USERPROFILE%\.feishu-notify\bin\notify.ts`），每次启动都会刷新，插件更新后路径不变。始终用这份；不要用插件自己目录里的 `notify.ts`，那个目录每次更新都会变。

## Step 1: read the rules first / 先读规则

Before every reminder, read the user's rules file **`~/.feishu-notify/rules.md`** (on Windows: `%USERPROFILE%\.feishu-notify\rules.md`). It says where the outbox is, which situations get a reminder, and at which level. Follow it.
每次发提醒前先读 `~/.feishu-notify/rules.md`，按里面的规则决定发不发、用哪级。

**If the file does not exist (first use), do not send anything yet.** Ask the user, then write their answers to `rules.md` using `rules.template.md` (next to this file) as the starting point:
**文件不存在（首次使用）时先不发**，问用户以下几件事，再按本目录的 `rules.template.md` 写好 `rules.md`：

1. The outbox folder. If you can find it yourself (the plugin's **Outbox folder** setting, or the default `~/.feishu-notify/outbox`), propose your guess and ask the user to confirm. `notify.ts` is always at the fixed path above.
   发件箱目录（能自己找到就先给出猜测让用户确认）。`notify.ts` 固定在上面的路径。
2. Which situations get a reminder and at which level. Show the default table from the template and let the user confirm or change each row, and add their own.
   哪些情况发、各用什么级别：展示模板里的默认建议表，逐项确认或修改，也可以加自己的情况。
3. Whether to enable **phone urgent** at all, and for what. It places a real phone call, so confirm it separately.
   电话加急要不要启用、用在什么情况（会真的打电话，单独确认）。
4. Whether some reminders should go to a Feishu group instead, and which route name (`--to`) to use for which situations. Run `--list-routes` to show the routes that exist; skip this if the user has none (see Step 3).
   有没有要发到飞书群的提醒、什么情况用哪个路由名（`--to`）。可用 `--list-routes` 列出已有路由；用户没有就跳过（见第 3 步）。

Keep the template's first line, the version marker `<!-- feishu-notify-rules: N -->`, at the top of `rules.md`.
保留模板第一行的版本标记 `<!-- feishu-notify-rules: N -->`，放在 `rules.md` 最上面。

Then show the user the full `rules.md`, and continue the original work. Decide again under the new rules whether the reminder you were about to send should go out.
写好后给用户看一遍 `rules.md`，再继续原来的事；刚才那条提醒按新规则决定是否补发。

When the user says "change my Feishu reminder rules" (「改一下飞书提醒规则」), edit `rules.md` directly.

**When the template is newer / 模板有新版时.** Compare the marker on the first line of `rules.md` with the one in `rules.template.md`. If `rules.md` has a lower number, or no marker at all (written from an older template), first send the reminder as `rules.md` says, then in your report list what the template has that `rules.md` lacks (sections, table rows, instructions) and ask the user whether to add them. Change `rules.md` only if they agree, and then set its marker to the template's number. If they decline, ask whether to update just the marker so you do not ask again. Never rewrite rules the user wrote.
比较 `rules.md` 第一行的版本标记和 `rules.template.md` 的。`rules.md` 的数字更小或没有标记（按旧模板写的）时：先按 `rules.md` 照常发，再在汇报里列出模板有而 `rules.md` 没有的内容（小节、表格行、说明），问用户要不要加。用户同意才改 `rules.md`，改完把标记改成模板的数字；用户不加时，问要不要只更新标记，免得下次再问。不要改写用户自己写的规则。

If `rules.md` names a different `notify.ts` path (older versions pointed into the plugin's own folder, which disappears after an update), use the fixed path anyway and ask the user whether to update that line in `rules.md`. Change it only if they agree.
如果 `rules.md` 里写的 `notify.ts` 路径不是固定路径（旧版本指向插件自己的目录，插件更新后会失效），照样用固定路径，并问用户要不要把 `rules.md` 里这一行改掉；用户同意才改。

## Step 2: send / 发送

```sh
node ~/.feishu-notify/bin/notify.ts \
  --level normal|urgent|phone \
  --title '<one line: what happened>' \
  --body '<key points, **Markdown** supported>' \
  [--from '<task or agent name>'] \
  [--to '<route>'] \
  [--format card|post] \
  [--dedupe-key '<task>-<date>-<kind>'] \
  [--url '<https://link shown as a button>'] \
  [--outbox '<outbox dir>']
```

- Use the outbox from `rules.md`. The outbox defaults to `~/.feishu-notify/outbox` (or `$FEISHU_NOTIFY_OUTBOX`).
- Requires Node.js 22.18+ or 24+. Always call it through `node` (needed on Windows).
- Reminders with the same `--dedupe-key` are sent at most once per 24 hours, so reruns do not spam the user.
- `--format card` (default) sends a coloured card: use it for short alerts. `--format post` sends a rich text message that reads like a normal chat message: use it for long content, daily reports, or when `rules.md` says so. Both work with `--to` and with every level. Over 30 KB the CLI refuses the reminder and prints its size: shorten it or split it, never cut it silently.
  `--format card`（默认）是带颜色的卡片，适合短提醒；`--format post` 是富文本消息，像正常聊天消息，适合长篇内容、日报或 `rules.md` 要求时。两种都支持 `--to` 和各级别。超过 30 KB 时 CLI 报错并给出大小：缩短或拆成几条，不要悄悄截断。
- Prefer single quotes around values in POSIX shells. Quote the `notify.ts` path if it contains spaces.
- No need to confirm delivery; results appear in the plugin panel's **Records** tab.

No Node? Any program can write the JSON file itself: write `{"level","title","body",...}` (plus `"to"` for a route, `"format": "post"` for rich text) to a temp file whose name starts with `.` in the outbox, then rename it to a unique `*.json` name in the same folder.
没有 Node 也可以：按同样字段写 JSON（发到群时加 `"to"`，富文本加 `"format": "post"`），先写成 `.` 开头的临时文件，再在同一目录改名为唯一的 `*.json`。

## Step 3: groups (routes) / 发到群（路由）

A route is a short name for one Feishu group the user set up in the plugin panel (Settings → Routes to groups). `--to <route>` sends there; without `--to` the reminder goes to the user directly. Urgent and phone buzzes still reach only the user. Needs you is never sent to groups.
路由是用户在插件面板「设置 → 路由（发到群）」里给某个飞书群起的短名。`--to <路由名>` 发到该群，不带时私信给用户。加急只加急用户本人；Needs you 不进群。

**Choosing a group / 怎么选群**

- Pick the route **only** from the "situation → route" table in `rules.md`. Never invent a route name or guess from group names. No matching row → no `--to`.
  只按 `rules.md` 里「情况 → 路由名」表选；不要自己编路由名，也不要按群名猜。没有对应的行就不带 `--to`。
- To check before sending, run `node ~/.feishu-notify/bin/notify.ts --list-routes --outbox '<outbox dir>'` with the same outbox folder you send to (see `rules.md`); it prints route names and group names. If a route in `rules.md` is not in that list, still send (it falls back to the user's direct chat with a note) and tell the user in your report that the route is missing in the panel, so they can re-add it or fix `rules.md`.
  发之前可用 `--list-routes --outbox '<发件箱目录>'` 核对（发件箱目录与发送时相同，见 `rules.md`）。`rules.md` 里的路由在面板里不存在时照样发（会退回私信并注明），并在汇报里提醒用户去面板补上路由或改 `rules.md`。
- If `--list-routes` says there is no route list, the outbox folder is wrong, the plugin is not running, or it is older than 0.4.1; just send as `rules.md` says.
  `--list-routes` 提示没有路由清单时，可能是发件箱目录不对、插件没在运行或版本低于 0.4.1；按 `rules.md` 照常发即可。

**No group for it yet / 没有对应的群**

Send to the user directly as usual. If the same kind of reminder keeps coming and looks like it belongs in a group (for example a team should see it), ask the user in your report whether to set up a group for it, and give the steps below.
照旧私信。若同一类提醒反复出现、看起来适合进群（比如团队也该看到），在汇报里问用户要不要建群，并给出下面的步骤。

**Setting up a group / 建群步骤**

When the user says "send X reminders to group Y" (「把 X 类提醒发到某群」), walk them through these steps and finish by updating `rules.md`:
用户说「把 X 类提醒发到某群」时，带他按下面的步骤做完，最后更新 `rules.md`：

1. In Feishu, add the bot to the group: group settings → Bots → add the app. / 在飞书里把机器人拉进群：群设置 → 群机器人 → 添加应用。
2. In Orca, open the Feishu Notify panel → Settings → Routes to groups → **Refresh group list**. If it says `im:chat:readonly` is missing, the user adds that permission in the Feishu Open Platform first. / 在 Orca 打开 Feishu Notify 面板 → 设置 → 路由（发到群）→ 点「刷新群列表」；提示缺少 `im:chat:readonly` 时，先去飞书开放平台添加该权限。
3. Type a route name (lower-case letters, digits, hyphens, e.g. `ci`), pick the group, **Add route**, then **Send test**. / 填路由名（小写字母、数字、连字符，如 `ci`），选群，点「添加路由」，再点「试发」。
4. Run `--list-routes` to confirm the route exists. / 用 `--list-routes` 确认路由已存在。
5. Add a row to the routes table in `rules.md`: the situation and the route name. Show the user the change. / 在 `rules.md` 的路由表里加一行「情况 → 路由名」，给用户看改动。

## Example / 示例

```sh
node ~/.feishu-notify/bin/notify.ts --level normal \
  --title 'Nightly backup failed' \
  --body 'Upload timed out; it will retry tomorrow.' \
  --from 'nightly-backup' --dedupe-key "nightly-backup-$(date +%F)-fail"
```

## Handling Feishu replies to Needs you / 处理飞书发回的 Needs you 答复

When the user answers a **Needs you** card in Feishu (tapping an option button or quote-replying), the plugin forwards the reply to you as a handoff mail with the subject `Owner answered item #<n>`. Because this mail is not a native Orca answer, the item stays in **Needs you** until you record the reply yourself:
用户在飞书里点 Needs you 卡片选项或引用卡片回复后，插件会给你发一封主题为 `Owner answered item #<n>` 的 handoff 信。这封信不算 Orca 里的本人作答，事项会留在 **Needs you**，需要你自己把答复记到事项上：

1. Run `orca bot item show <n>` to get the item's current `Version`.
   先运行 `orca bot item show <n>` 获取当前 `Version`。
2. Record the reply and move the item out of **Needs you**:
   记下答复并把事项移出 **Needs you**：
   ```sh
   orca bot item set <n> --expected-version <Version> --status in-progress --comment 'You said in Feishu: <reply>'
   ```
   If the reply contains single quotes or multiple lines, escape single quotes for your shell or pass the comment through `--comment-file`.
   答复包含单引号或多行时，按 shell 规则转义单引号，或用 `--comment-file` 传入。
3. While an item still has an unanswered question, Orca rejects moving it directly from **Needs you** to `waiting`, `done`, or another status — you must move it to `in-progress` first. Once the reply is recorded, change the status to `waiting`, `done`, etc. as needed and continue the work.
   事项还有未回答问题时，不能从 **Needs you** 直接改成 `waiting`、`done` 等其他状态（会被拒绝），必须先改成 `in-progress`；记下之后再按需要改成 `waiting`、`done` 等并继续推进。
