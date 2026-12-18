# Feishu Notify for Orca

[English](README.md) | **简体中文**

在飞书或 Lark 上接收 [Orca](https://github.com/stablyai/orca) 的重要提醒，并直接在聊天里回复 Bot 的 **Needs you** 事项。

> 版本 `0.4.5`。遇到问题请[提交 issue](https://github.com/NeoAgentman/orca-feishu-notify/issues)。

| 记录 | 设置 | 配置引导 |
|---|---|---|
| ![记录页](docs/images/records-zh.png) | ![设置页](docs/images/settings-zh.png) | ![配置引导：检查](docs/images/guide-3-checks-zh.png) |

## 功能

- **三级提醒**：普通卡片、应用内加急，以及用于真正紧急情况的电话加急。
- **在飞书处理 Needs you**：你选定的 Orca Bot 产生新的 Needs you 事项时推送卡片。点选项按钮，或引用卡片输入自己的回答即可作答。回答写回 Orca 后，卡片会变成「✅ 已回复」。
- **发件箱目录**：脚本和 agent 写一个小 JSON 文件就能发提醒。基本即时送达，24 小时去重，归档自动清理。
- **按路由发到群**：给某个飞书群起个短名（例如 `steam`），用 `--to steam` 就能发到该群；不带 `--to` 时照旧私信给你。
- **命令行**（`bin/notify.ts`）和 **agent 技能**：技能告诉 Orca Bot 什么时候提醒你、怎么提醒。
- **引导式配置**：扫码创建飞书应用，插件自动检查权限和事件，发一条测试提醒，再一键安装 agent 技能。
- **注重隐私**：密钥只存在 Orca 的加密存储里，只有你本人能作答。
- 中英双语界面，无运行时依赖。

## 环境要求

- **Orca 1.4.246** 或更高版本。
- 一个**飞书或 Lark 企业自建应用**。配置引导可以扫码帮你创建。你需要有在组织内创建应用的权限，应用版本可能需要管理员审核。
- **Node.js 22.18+ 或 24+**：只有使用命令行 `bin/notify.ts` 时需要，插件本身运行在 Orca 里。

## 安装

```sh
orca plugin install NeoAgentman/orca-feishu-notify
```

按 Orca 的提示批准插件申请的能力，然后在侧边栏打开 **Feishu Notify** 面板（铃铛图标）。

插件申请的能力：

| 能力 | 用途 |
|---|---|
| `secrets:own` | 把 App ID 和 App Secret 存进 Orca 的加密存储 |
| `storage:own` | 非机密配置、最近记录、去重键、引导进度 |
| `settings:own` | 读取和修改插件设置 |
| `notifications:show` | 配置结果和发送失败的桌面通知 |
| `agent:read` | 仅用于在智能体状态变化时唤醒插件的后台 worker（见[工作原理](#工作原理)里的「后台启动」）。不读取、不记录、不保存事件内容 |

**从 0.4.2 及更早版本升级：**`agent:read` 是新增的能力，升级后 Orca 会请你重新批准一次插件。

## 快速开始

第一次打开面板时，配置引导会带你走完八步。进度会自动保存，可以随时关掉面板，回来接着做。

1. **欢迎**。
2. **创建应用**：用飞书或 Lark 扫码，会创建一个已预填机器人能力、权限、事件和回调的应用，并把你的 `open_id` 设为唯一接收人。已经有应用的话，改用**手动配置**，填 App ID、App Secret 和你的 `open_id`。
3. **检查**：插件先检查它能自己检测的项目，再给你发一张验证卡片。在卡片上点**验证**，再给机器人随便发一条消息，对应两项就会变绿。还会读取群列表来检查 `im:chat:readonly`，缺少时给出开放平台权限管理的链接。加急权限只能在飞书开放平台里看到，需要手动打勾。
4. **设置**：选择要推送哪些 Orca Bot 的 Needs you，以及发件箱目录和语言。
5. **测试**：给自己发一条测试提醒，确认收到。
6. **发到群**（可选）：把机器人拉进飞书群，刷新群列表，建一条路由并试发。没有群可以跳过。
7. **技能**（可选）：把 agent 技能装到你的 Orca Bot。
8. **完成**：汇总已配置的内容。

| 1 欢迎 | 2 应用 | 3 检查 | 4 设置 |
|---|---|---|---|
| ![](docs/images/guide-1-welcome-zh.png) | ![](docs/images/guide-2-app-zh.png) | ![](docs/images/guide-3-checks-zh.png) | ![](docs/images/guide-4-settings-zh.png) |

| 5 测试 | 7 技能 | 8 完成 |
|---|---|---|
| ![](docs/images/guide-5-test-zh.png) | ![](docs/images/guide-6-skill-zh.png) | ![](docs/images/guide-7-done-zh.png) |

截图中的二维码是占位图。引导可以随时跳过，之后在 **设置 → 重新运行配置引导** 中再次进入。已经配置好的用户不会自动进入引导。

## 使用

### 提醒级别

| 级别 | 效果 | 说明 |
|---|---|---|
| `normal` | 一张交互卡片：标题、Markdown 正文、可选的链接按钮和「来自」标签 | 默认 |
| `urgent` | 卡片 + 应用内加急 | 需要 `im:message.urgent` 权限 |
| `phone` | 卡片 + 电话加急 | 会真的打电话。消耗组织的加急额度，失败不重试 |

### 格式：卡片或富文本

| 格式 | 效果 | 适合 |
|---|---|---|
| `card`（默认） | 交互卡片：按级别着色的标题栏、链接按钮和「来自」标签 | 需要醒目的短提醒 |
| `post` | 飞书富文本消息：标题，正文的 Markdown，最后是链接和发送方（或路由说明）。看起来像一条普通聊天消息，没有颜色 | 长篇内容、日报、希望像正常消息的场合 |

两种格式都能用 `to` 发到群，退回私信的规则相同，也都支持 `urgent` 和 `phone` 加急（仍然只加急你本人）。Needs you 卡片和配置引导的验证卡片始终是卡片。

**大小上限**：飞书规定卡片和富文本消息的请求体最大 30 KB（「卡片消息、富文本消息请求体最大不能超过 30 KB」，见[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)；文本消息为 150 KB）。插件不会截断提醒：超限的提醒记为失败，记录里写明实际大小和上限，文件移入 `failed/`。CLI 会在写文件前直接报错。

### 发件箱 JSON

往发件箱目录（默认 `~/.feishu-notify/outbox`）写一个 `*.json` 文件：

```json
{
  "level": "normal",
  "title": "构建完成",
  "body": "**生产环境**部署已完成。",
  "url": "https://example.com/deploys/42",
  "dedupeKey": "deploy-42",
  "from": "Assistant"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `level` | 否 | `normal`（默认）、`urgent` 或 `phone` |
| `title` | 是 | 卡片标题 |
| `body` | 是 | 卡片正文，支持 Markdown |
| `url` | 否 | `http(s)://` 链接，显示为按钮 |
| `dedupeKey` | 否 | 相同的键 24 小时内只发一次 |
| `from` | 否 | 卡片上显示的发送方 |
| `to` | 否 | 路由名：发到该路由对应的群，而不是私信给你（见[按路由发到群](#按路由发到群)） |
| `format` | 否 | `card`（默认）或 `post`（富文本，见[格式：卡片或富文本](#格式卡片或富文本)） |

- **原子写入**：先写成以 `.` 开头（或不以 `.json` 结尾）的临时文件，再在同一目录内改名为唯一的 `*.json`。约 10 秒后仍无法解析的文件会移入 `failed/`。
- **归档**：处理过的文件移入 `sent/` 或 `failed/`，失败的文件旁边会有一个说明原因的 `.error.json`。超过保留天数的归档会被删除，发件箱顶层未发出的文件绝不删除。
- **Orca 没开？** 提醒会留在发件箱里，等插件 worker 下次启动后补发（见[工作原理](#工作原理)里的「后台启动」），每条只发一次。
- **路由清单**：插件会把路由名和群名（不含群 ID）写到发件箱里的 `.routes.json`，供 `notify.ts --list-routes` 读取。以 `.` 开头的文件永远不会被发送。

### 命令行

```sh
node bin/notify.ts \
  --level urgent \
  --title "服务器磁盘超过 90%" \
  --body "主机 **build-1** 磁盘使用率 93%。" \
  --from "Monitor" \
  --dedupe-key "disk-build-1-2026-12-15"
```

| 参数 | 说明 |
|---|---|
| `--level <normal\|urgent\|phone>` | 提醒级别（默认 `normal`） |
| `--title <text>` | 卡片标题（必填） |
| `--body <markdown\|->` | 卡片正文；`-` 表示从标准输入读取（必填） |
| `--url <https://...>` | 可选的链接按钮 |
| `--dedupe-key <key>` | 可选的 24 小时去重键 |
| `--from <name>` | 可选的发送方标签 |
| `--to <route>` | 可选的路由名（小写字母、数字和连字符）：发到该路由对应的群 |
| `--format <card\|post>` | 消息格式（默认 `card`）；`post` 发富文本。超过 30 KB 上限时报错并给出实际大小 |
| `--list-routes [--json]` | 打印插件里设置的路由（路由名和群名，不含群 ID）后退出。读取插件在 Orca 运行时写到发件箱里的 `.routes.json` |
| `--outbox <dir>` | 发件箱目录（默认取 `$FEISHU_NOTIFY_OUTBOX`，否则为 `~/.feishu-notify/outbox`） |

macOS 和 Linux 上也可以直接运行 `./bin/notify.ts`。Windows 不支持 shebang，请用 `node bin/notify.ts`。

**固定路径**：插件每次启动都会把 CLI 复制到 `~/.feishu-notify/bin/notify.ts`（Windows：`%USERPROFILE%\.feishu-notify\bin\notify.ts`），旁边放一个让 Node 能单独运行它的 `package.json`。已安装的插件放在以版本内容哈希命名的目录里，每次更新都会变，所以脚本和 agent 应该调用这份固定副本：`node ~/.feishu-notify/bin/notify.ts --title ...`。

### 按路由发到群

路由就是给机器人所在的某个飞书群起的短名，例如 `steam`、`ci-2`。用 `--to <路由名>`（或 JSON 里的 `"to"`）发的提醒会进对应的群；不带时照旧私信给你。

1. 在飞书里把机器人拉进群（群设置 → **群机器人** → 添加应用）。
2. 应用需要 `im:chat:readonly` 权限才能读取群列表。0.4.0 起扫码新建的应用会自动带上；旧应用请在开放平台（**权限管理**）里添加：免审，加完即生效（若仍失败，请发布一个新版本）。在那之前，「路由」卡片会显示提示而不是群列表。
3. 在面板打开 **设置 → 路由（发到群）**，点**刷新群列表**，填路由名、选群，点**添加路由**。点**试发**会经该路由发一条测试提醒。
4. 发送：`node bin/notify.ts --to steam --title "构建完成" --body "..."`。用 `node bin/notify.ts --list-routes` 可查看已有路由。

配置引导里有一个可选的「发到群」步骤，带你走同样的流程。agent 技能只使用 `rules.md` 里写明的路由，要建新群时会先问你。

- **退回私信**：路由不存在，或群不可用（比如机器人被移出群）时，提醒会私信给你，卡片上注明原本要发的路由和原因，「记录」里也会标出。
- **加急和电话加急**：只加急你本人，加急的是群里那条消息。飞书要求你在该群里，且群设置允许机器人加急（所有群成员可加急，或机器人是群管理员）；不满足时，插件会另给你私信一份并在私信上加急。
- **Needs you 卡片始终只私信给你，不进群。**
- 群 ID 只保存在本机插件存储里；日志只记路由名，不记群 ID。

### Needs you

开启**自动推送 Needs you** 后，插件默认每 30 秒检查一次所选 Bot，事项每次进入 Needs you、或 Bot 提出新问题时发一张卡片。和 Orca 一样，只显示 Bot 最新的未答问题，生成一组选项按钮，推荐项高亮；只有评论的 Needs you 显示这段评论，不带按钮。想用自己的话回答，就在飞书里**引用这张卡片**再输入回复。

写回之前，插件会确认：回答来自你的 `open_id`、该 Bot 仍在勾选列表里、问题仍未作答。确认后把回答发给 Bot（发到事项所属的对话；该对话已关闭则发到 Bot 的 Home Chat），信里附带如何把答复记到事项上并移出 Needs you 的处理方法，同时原地更新卡片。写回失败时，提示会说明原因，也可以直接在 Orca 里回答。在 Orca 里处理后，飞书卡片会在下一次检查时自动更新。

**人在 Orca 前时先不推送**（仅 macOS，默认开启）：新的 Needs you 出现时，如果 Orca 在最前面、屏幕没锁、最近 5 分钟内用过键盘或鼠标，就先不发飞书，因为你在 Orca 里已经能看到。等你离开（切到别的应用、5 分钟没操作或锁屏）再发；如果 10 分钟后事项仍在等你，也会发。期间在 Orca 里处理掉的事项不会再发。如果暂缓期间 Orca 停掉了插件的后台进程，停掉前会把暂缓的卡片先发出去。两个时间都可在 Orca 的插件设置里改。判断用系统自带的 `ioreg` 和 `lsappinfo` 命令，不需要额外权限；Windows 和 Linux 照常立即发送。

> **只认引用回复。** 发给机器人的普通消息，只要没有引用 Needs you 卡片，就会被静默丢弃：不回复，也不转发到任何地方。这个机器人不是聊天助手。

### 给 Orca Bot 用的 agent 技能

`skills/feishu-notify/` 告诉 agent 什么时候该提醒你、怎么提醒（通过固定路径的 CLI 副本 `~/.feishu-notify/bin/notify.ts` 写入发件箱）。在引导的**技能**一步可以一键安装：插件会把它复制到 `~/.orca/bots/<bot>/skills/feishu-notify/`，并填好 `notify.ts` 的完整路径和你的发件箱目录。

手动安装：把 `SKILL.md` 和 `rules.template.md` 复制到 `<bot home>/skills/feishu-notify/`。Windows 上把 `~/.feishu-notify/bin/notify.ts` 换成完整路径。

**自动更新**：插件会记下它安装的每个技能文件的指纹。插件更新带来新版技能时，下次启动会把你没改过的文件换成新版；改过的文件保留不动，引导的**技能**一步会把这个 Bot 标成「技能有新版，你的副本改过」，并提供「查看差异」和「覆盖我的副本」。插件只会写 `SKILL.md` 和 `rules.template.md`，目录里的其他文件不动。

0.4.1 及更早版本装的技能指向插件的旧目录，也没有指纹。0.4.2 第一次启动时，插件把每个文件里的旧插件目录和发件箱换回模板原样，再和那些版本发布的模板比对：对得上说明没改过，就自动更新；对不上就当作改过，只做提示。

agent 第一次要发提醒时，会先问你哪些情况用哪一级、是否允许电话加急，并把回答保存到 `~/.feishu-notify/rules.md`。之后可以直接改这个文件，或让 agent 帮你改。插件从不修改 `rules.md`。规则模板带版本行（`<!-- feishu-notify-rules: 2 -->`）；你的 `rules.md` 比模板旧时，agent 会列出新内容、先问你再加，引导的**技能**一步也会提示。

## 配置

以下设置在 Orca 的插件设置里，面板里也能改：

| 设置 | 键 | 默认值 | 说明 |
|---|---|---|---|
| 发件箱目录 | `outboxDir` | `~/.feishu-notify/outbox` | 监听其中（仅顶层）的 `*.json` 提醒；`~` 表示用户目录 |
| 兜底扫描间隔 | `scanIntervalSeconds` | `60` | 2–600 秒。新文件由文件监听基本即时发出，定时扫描只负责补漏 |
| 已发送/失败文件保留天数 | `retentionDays` | `30` | 0–365 天，`0` 表示不清理。启动时清理一次，之后每天一次 |
| 自动推送 Needs you | `needsYouEnabled` | `false` | 推送所选 Bot 的新 Needs you 事项。配置引导推荐开启 |
| Needs you 检查间隔 | `needsYouIntervalSeconds` | `30` | 10–600 秒 |
| 人在 Orca 前时先不推送 | `needsYouHoldWhenActive` | `true` | 仅 macOS。Orca 在最前且你在操作时，新 Needs you 先不发 |
| 多久没操作算离开 | `needsYouActiveIdleMinutes` | `5` | 1–60 分钟没有键盘鼠标操作 |
| 最长暂缓时间 | `needsYouHoldMaxMinutes` | `10` | 1–240 分钟，到时仍会发送 |
| 在飞书回复 Needs you | `replyEnabled` | `true` | 保持长连接，接收按钮点击和引用回复 |
| 语言 | `language` | `auto` | `auto`、`zh` 或 `en`。自动：跟随 Orca 界面语言；面板未打开过时参考系统语言 |
| 旧版 Bot 名称 | `needsYouBotName` | — | 旧的单 Bot 设置，会自动迁移到 Bot 勾选列表，保持为空即可 |

以下只能在面板里设置：

| 项目 | 位置 |
|---|---|
| App ID、App Secret | 引导第 2 步，或 设置 → 应用配置。保存在 Orca 的加密存储里 |
| 区域（飞书或 Lark）和接收人 `open_id` | 扫码时自动获取，或在手动配置里填写 |
| 监听的 Bot | 设置 → 监听的 Bot（来自 `orca bot list`） |
| 路由（路由名 → 群） | 设置 → 路由（发到群）。保存在本机（`feishu.routes`） |

### 飞书应用权限

扫码创建的应用会自动带上下面全部内容。手动配置的应用或旧应用，请在开放平台添加，并**发布新版本**。

| 权限、事件或回调 | 用途 | 引导「检查」一步怎么验证 |
|---|---|---|
| `im:message` | 发送和更新卡片 | 验证卡片送达即确认 |
| `im:message:send_as_bot` | 以机器人身份发消息 | 验证卡片送达即确认 |
| `im:message.p2p_msg:readonly` | 读取你引用卡片的回复 | 给机器人发一条消息即确认（配合下面的事件） |
| `im:message.urgent` | 应用内加急 | 不真的加急就无法检测，需手动确认 |
| `im:message.urgent:sms` | 短信加急 | 无法检测，需手动确认 |
| `im:message.urgent:phone` | 电话加急 | 无法检测，需手动确认 |
| `im:chat:readonly` | 为路由读取机器人所在的群 | 读取群列表即确认 |
| 事件 `im.message.receive_v1` | 引用回复 | 给机器人发一条消息即确认 |
| 回调 `card.action.trigger` | 卡片上的回答按钮 | 在验证卡片上点**验证**即确认 |

事件和回调的订阅方式都要选「使用长连接接收」。

## 工作原理

```mermaid
flowchart LR
  subgraph Local["你的电脑"]
    A["脚本 / agent"] -->|"写入 *.json"| O[("发件箱目录")]
    C["bin/notify.ts"] -->|"写入 *.json"| O
    O -->|"文件监听 + 兜底扫描"| W["Feishu Notify worker<br/>（运行在 Orca 里）"]
    B["Orca Bot"] -->|"Needs you 事项<br/>（orca bot 命令）"| W
    W -->|"写回回答"| B
  end
  W -->|"HTTPS：卡片、加急"| F["飞书 / Lark 开放平台"]
  F -->|"长连接（WebSocket）：<br/>按钮点击、引用回复"| W
  F <--> U["你（飞书 / Lark）"]
```

- **发送**：worker 用非递归的文件监听盯着发件箱，新文件基本即时发出。定时扫描作为兜底，监听中断时也会重新建立。每个文件只发一次，然后移入 `sent/` 或 `failed/`。
- **Needs you**：worker 通过 `orca` 命令轮询所选 Bot，每个新事项发一张卡片，并记住最多 200 张卡片以便之后更新。
- **回复**：worker 保持一条飞书长连接（不需要公网地址或服务器），通过它接收 `card.action.trigger` 回调和 `im.message.receive_v1` 事件。断线后指数退避重连，最长间隔 60 秒。
- **后台启动**：Orca 只在需要时运行插件的 worker（命令、订阅的事件或面板请求），闲置一段时间后会把它停掉。Feishu Notify 订阅了智能体状态事件（`agent.status.changed`），任何智能体开始、结束或等待时都会在后台拉起 worker，不用打开面板。这些事件只用作唤醒信号，插件不看其内容。Orca 停掉 worker 时，它会先把正在发的提醒发完，再关闭文件监听和长连接；下次启动时补发这期间积压在发件箱里的提醒，不会重复发送。
- **启动时**：worker 刷新 `~/.feishu-notify/bin/` 里的 CLI 副本，并更新没被改过的已装 agent 技能（见[给 Orca Bot 用的 agent 技能](#给-orca-bot-用的-agent-技能)）。

## 安全与隐私

- App ID 和 App Secret **只保存在 Orca 的加密存储里**，面板从不显示 App Secret。
- **只认你的 `open_id`**：其他人的点击和消息一律忽略。按钮里只带标识，不带回答文字。
- **不记录消息正文**：日志只记录提醒标题、Bot 名称、路由名、发件箱文件名、复制 CLI 的目录、更新的技能文件名和发送状态，从不记录消息正文、回复内容或密钥。
- 插件本地存储保留最近 20 条发送记录（标题和状态）和最近 10 条回复（含你发出的回答文字）。除飞书或 Lark 开放平台外不向任何地方发送数据，没有遥测。

如何报告漏洞见 [SECURITY.md](SECURITY.md)（英文）。

## 常见问题

| 现象 | 检查什么 |
|---|---|
| 收不到测试提醒 | 运行引导的**检查**一步。确认已启用机器人能力、已开通 `im:message` 和 `im:message:send_as_bot`，并且**已发布版本**（开放平台 → 版本管理与发布），应用的可用范围包含你 |
| 「卡片回调」或「消息事件」一直是「未完成」 | 在开放平台的**事件与回调**里，事件和回调的订阅方式都选「使用长连接接收」，添加事件 `im.message.receive_v1` 和回调 `card.action.trigger`，开通权限 `im:message.p2p_msg:readonly`。**改完要发布新版本**，然后在引导里点**重新发送** |
| Needs you 卡片上的按钮没反应 | 长连接必须已连接（「记录」页显示「长连接：已连接」）。确认**在飞书回复 Needs you** 已开启，且该 Bot 在监听列表里已勾选 |
| 打开面板后提醒才发出来 | 从 0.4.2 及更早版本升级后，需要在 Orca 里重新批准插件（新增的 `agent:read` 能力）。Orca 刚启动时，worker 要等第一次智能体状态变化或打开面板才运行（见[限制](#限制)） |
| Orca 关闭时收不到回复 | 正常现象。长连接运行在 Orca 里，只有 Orca 打开时才能接收点击和回复 |
| 应用内加急或电话加急失败 | 开通 `im:message.urgent`、`im:message.urgent:sms`、`im:message.urgent:phone` 并发布新版本。加急会消耗组织的额度 |
| 「路由」卡片提示读不到群列表 | 在开放平台添加 `im:chat:readonly` 权限（免审，加完即生效；否则发布一个新版本），再点**刷新群列表** |
| 群列表里没有某个群 | 先在飞书里把机器人拉进该群（群设置 → 群机器人），再刷新。列表只显示机器人所在的群 |
| 按路由发的提醒却私信给了我 | 卡片底部写了原因：路由不存在，或群不可用（机器人被移出、群已解散） |
| 提醒文件进了 `failed/` | 看旁边的 `.error.json` |

## 限制

- **Orca 必须在运行**才能发提醒和接收回答。Orca 关闭期间写入的提醒会在之后补发；关闭期间的按钮点击会丢失。
- **后台启动依赖智能体活动**：Orca 刚启动时，或闲置的 worker 被 Orca 停掉后，要等下一次智能体状态变化或打开面板，worker 才会再运行。在此之前，提醒留在发件箱里（启动后补发），飞书上的按钮点击和引用回复收不到。Needs you 事项来自智能体，智能体状态一变 worker 就会先被拉起。
- **普通消息会被忽略**：只接受对 Needs you 卡片的作答（按钮或引用回复），其他消息一律静默丢弃。
- **只有一个接收人**：创建或配置应用的本人。路由可以把提醒发到群，但加急和 Needs you 卡片只发给本人。
- **加急权限无法自动检测**：检测意味着要真的发一次加急，所以需要在引导里手动确认。
- **一键安装技能**依赖 Orca 的 Bot 目录结构（`~/.orca/bots/<bot>/bot.json`）。找不到某个 Bot 的目录时，引导会改为显示手动安装步骤。
- 面板只显示最近 20 条发送记录和最近 10 条回复。
- Needs you 是轮询获取的（默认每 30 秒），不是 Orca 主动推送。

## 路线图

- 等 Orca 支持后，改为通过插件 manifest 直接提供 agent 技能。

欢迎在 [issues](https://github.com/NeoAgentman/orca-feishu-notify/issues) 里提想法或投票。

## 参与贡献

开发环境、检查命令和提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE)
