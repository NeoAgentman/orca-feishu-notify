---
name: feishu-notify
description: Send the user an important reminder on Feishu / Lark (plain card, in-app urgent, or phone urgent) through the Orca Feishu Notify plugin. Use when a scheduled task fails, monitoring finds a problem, a service is down, or the user asked to be told on Feishu when something is done. Not for routine reports. 通过 Orca 插件 Feishu Notify 给用户本人发飞书提醒；任务失败、监控异常、服务故障或用户要求「做完飞书告诉我」时使用，日常汇报不用。
---

# Feishu reminders / 飞书提醒

The Orca plugin **Feishu Notify** watches an outbox folder and pushes every reminder file written there to the user's Feishu within seconds. If Orca is closed, reminders wait in the outbox and are sent when it opens.
插件监听发件箱目录，写入的提醒几秒内推到用户飞书；Orca 关闭时不会丢，打开后补发。

## Installing this skill / 安装

The plugin's setup guide (step "Skill", or Settings → **Run setup guide again**) installs this folder into an Orca bot's home with one click and fills in `<plugin-dir>` and the outbox folder for you. To install by hand, copy `SKILL.md` and `rules.template.md` into `<bot home>/skills/feishu-notify/` and replace `<plugin-dir>` with the plugin's folder.
插件的配置引导（「技能」一步，或设置 →「重新运行配置引导」）可一键把本目录装进 Orca Bot 的 home，并自动填好 `<plugin-dir>` 和发件箱目录。手动安装：把 `SKILL.md`、`rules.template.md` 复制到 `<bot home>/skills/feishu-notify/`，再把 `<plugin-dir>` 换成插件目录。

## Step 1: read the rules first / 先读规则

Before every reminder, read the user's rules file **`~/.feishu-notify/rules.md`** (on Windows: `%USERPROFILE%\.feishu-notify\rules.md`). It says where `notify.ts` and the outbox are, which situations get a reminder, and at which level. Follow it.
每次发提醒前先读 `~/.feishu-notify/rules.md`，按里面的规则决定发不发、用哪级。

**If the file does not exist (first use), do not send anything yet.** Ask the user, then write their answers to `rules.md` using `rules.template.md` (next to this file) as the starting point:
**文件不存在（首次使用）时先不发**，问用户以下几件事，再按本目录的 `rules.template.md` 写好 `rules.md`：

1. The real path of `bin/notify.ts` and the outbox folder. If you can find them yourself (for example the plugin's folder, the plugin's **Outbox folder** setting, or the default `~/.feishu-notify/outbox`), propose your guess and ask the user to confirm.
   `notify.ts` 的实际路径和发件箱目录（能自己找到就先给出猜测让用户确认）。
2. Which situations get a reminder and at which level. Show the default table from the template and let the user confirm or change each row, and add their own.
   哪些情况发、各用什么级别：展示模板里的默认建议表，逐项确认或修改，也可以加自己的情况。
3. Whether to enable **phone urgent** at all, and for what. It places a real phone call, so confirm it separately.
   电话加急要不要启用、用在什么情况（会真的打电话，单独确认）。
4. Whether some reminders should go to a Feishu group instead, and which route name (`--to`) to use for which situations. Routes are created in the plugin panel (Settings → Routes to groups); skip this if the user has none.
   有没有要发到飞书群的提醒、什么情况用哪个路由名（`--to`）。路由在插件面板「设置 → 路由（发到群）」里创建；用户没有就跳过。

Then show the user the full `rules.md`, and continue the original work. Decide again under the new rules whether the reminder you were about to send should go out.
写好后给用户看一遍 `rules.md`，再继续原来的事；刚才那条提醒按新规则决定是否补发。

When the user says "change my Feishu reminder rules" (「改一下飞书提醒规则」), edit `rules.md` directly.

## Step 2: send / 发送

```sh
node <plugin-dir>/bin/notify.ts \
  --level normal|urgent|phone \
  --title '<one line: what happened>' \
  --body '<key points, **Markdown** supported>' \
  [--from '<task or agent name>'] \
  [--to '<route>'] \
  [--dedupe-key '<task>-<date>-<kind>'] \
  [--url '<https://link shown as a button>'] \
  [--outbox '<outbox dir>']
```

- Use the paths from `rules.md`. The outbox defaults to `~/.feishu-notify/outbox` (or `$FEISHU_NOTIFY_OUTBOX`).
- Requires Node.js 22.18+ or 24+. Always call it through `node` (needed on Windows).
- Reminders with the same `--dedupe-key` are sent at most once per 24 hours, so reruns do not spam the user.
- Prefer single quotes around values in POSIX shells.
- No need to confirm delivery; results appear in the plugin panel's **Records** tab.
- `--to <route>` sends to a Feishu group the user set up as a route in the plugin (Settings → Routes to groups). Use only route names listed in `rules.md`; never invent one. Without `--to`, the reminder goes to the user directly. An unknown route falls back to the user's direct chat with a note. Urgent and phone buzzes still reach only the user.
  `--to <路由名>` 发到用户在插件里设置的群（设置 →「路由（发到群）」）。只用 `rules.md` 里写明的路由名，不要自己编；不带 `--to` 时私信给用户；路由不存在会退回私信并注明。加急只加急用户本人。

No Node? Any program can write the JSON file itself: write `{"level","title","body",...}` to a temp file whose name starts with `.` in the outbox, then rename it to a unique `*.json` name in the same folder.
没有 Node 也可以：按同样字段写 JSON，先写成 `.` 开头的临时文件，再在同一目录改名为唯一的 `*.json`。

## Example / 示例

```sh
node <plugin-dir>/bin/notify.ts --level normal \
  --title 'Nightly backup failed' \
  --body 'Upload timed out; it will retry tomorrow.' \
  --from 'nightly-backup' --dedupe-key "nightly-backup-$(date +%F)-fail"
```
