// All fixed user-facing text (panel, desktop notifications, Feishu cards, error messages) lives
// here, keyed by message id. User-written content (reminder title/body, item titles, questions)
// is never translated. Placeholders use {name} and are filled by `format`.

export type Lang = 'zh' | 'en'
export type LanguageSetting = 'auto' | Lang
export const LANGUAGE_SETTINGS: readonly LanguageSetting[] = ['auto', 'zh', 'en']

const en = {
  // Panel: tabs and status
  'tab.records': 'Records',
  'tab.settings': 'Settings',
  'tab.aria': 'Feishu Notify views',
  'panel.loading': 'Loading Feishu Notify...',
  'panel.workerError': 'Failed to connect to Feishu Notify worker: {error}',
  'status.connected': 'Connected',
  'status.notConnected': 'Not connected',
  'ws.connected': 'WS: Connected',
  'ws.connecting': 'WS: Connecting',
  'ws.reconnecting': 'WS: Reconnecting (#{n})',
  'ws.disabled': 'WS: Off',
  'ws.disconnected': 'WS: Disconnected',
  'ws.error': 'WS: Error',
  'domain.feishu': 'Feishu',
  'domain.lark': 'Lark',
  'level.normal': 'normal',
  'level.urgent': 'in-app urgent',
  'level.phone': 'phone urgent',
  'delivery.sent': 'sent',
  'delivery.partial': 'partial',
  'delivery.failed': 'failed',
  'delivery.deduped': 'deduped',
  'source.panel': 'panel',
  'source.outbox': 'outbox',
  'source.needs-you': 'Needs you',
  'reply.status.replied': 'replied',
  'reply.status.duplicate': 'duplicate',
  'reply.status.rejected': 'rejected',
  'reply.status.failed': 'failed',
  'reply.source.button': 'button',
  'reply.source.quote': 'quote',

  // Panel: records tab
  'replies.title': 'Needs you Replies',
  'replies.empty': 'No Needs you replies received from Feishu yet.',
  'history.title': 'Recent Deliveries',
  'history.empty': 'No reminders sent yet.',

  // Panel: connection card
  'conn.title': 'Connection & Watchers',
  'conn.domain': 'Domain',
  'conn.domainFeishu': 'Feishu (China)',
  'conn.domainLark': 'Lark (International)',
  'conn.appId': 'App ID',
  'conn.appSecret': 'App Secret',
  'conn.secretStored': 'Stored in Orca keychain (hidden)',
  'conn.notSet': 'Not set',
  'conn.recipient': 'Recipient',
  'conn.outbox': 'Outbox',
  'conn.outboxHint':
    'New files in the outbox are sent almost immediately; a fallback scan runs every {n}s. Sent/failed files are kept {days}.',
  'conn.keepDays': 'for {n} days',
  'conn.keepForever': 'forever',
  'conn.scanNow': 'Scan Outbox Now',
  'conn.scanProcessed': 'Processed {n} outbox file(s).',
  'conn.scanEmpty': 'Outbox is empty.',
  'conn.autoPush': 'Auto-push Needs you',
  'conn.autoPushOn': 'Auto-push Needs you enabled.',
  'conn.autoPushOff': 'Auto-push Needs you disabled.',
  'conn.replyToggle': 'Reply to Needs you from Feishu (WebSocket)',
  'conn.replyOn': 'Reply to Needs you from Feishu enabled.',
  'conn.replyOff': 'Reply to Needs you from Feishu disabled.',
  'conn.watchedBots': 'Watched Bots (Needs you & Reply)',
  'conn.refreshBots': 'Refresh Bots',
  'conn.noBots': 'No Orca bots found.',
  'conn.needsYouError': 'Needs you watcher: {error}',
  'conn.language': 'Language',
  'lang.auto': 'Auto (follow Orca / system)',
  'lang.zh': '中文',
  'lang.en': 'English',

  // Panel: reply self-check
  'check.title': 'Reply Self-Check',
  'check.reconnect': 'Reconnect WS',
  'check.reconnected': 'WebSocket reconnection triggered.',
  'check.openEvents': 'Open Events & Callbacks ↗',
  'check.openAuth': 'Open Permissions ↗',
  'check.lastEvent': 'Last Event',
  'check.never': 'Never',
  'check.connectedAt': 'Connected At',
  'check.listTitle': 'Open Platform Checklist (for existing apps):',
  'check.step1': '1. Permissions: enable im:message.p2p_msg:readonly (for quoted text replies).',
  'check.step2': '2. Events & Callbacks: choose "Use long connection (WebSocket)".',
  'check.step3': '3. Subscribe to event im.message.receive_v1 and callback card.action.trigger.',
  'check.step4': '4. Create & publish a new app version so changes take effect.',
  'check.lastWsError': 'Last WS error: {error}',

  // Panel: app setup
  'setup.title': 'App Setup',
  'setup.qrTab': 'Scan QR',
  'setup.manualTab': 'Manual Setup',
  'qr.domainAria': 'Feishu or Lark domain',
  'qr.optFeishu': 'Feishu (accounts.feishu.cn)',
  'qr.optLark': 'Lark (accounts.larksuite.com)',
  'qr.region': 'Region',
  'qr.generate': 'Generate QR Code',
  'qr.regenerate': 'Regenerate QR Code',
  'qr.imgAlt': 'Feishu App Registration QR Code',
  'qr.expiresIn': 'Expires in {time}',
  'qr.code': 'Code: {code}',
  'qr.scopes': 'Pre-requested scopes & events: {list}.',
  'common.cancel': 'Cancel',
  'manual.domain': 'Domain',
  'manual.optFeishu': 'Feishu (open.feishu.cn)',
  'manual.optLark': 'Lark (open.larksuite.com)',
  'manual.appId': 'App ID',
  'manual.appSecret': 'App Secret',
  'manual.recipient': 'Recipient open_id',
  'manual.currentAppId': 'Current: {id}',
  'manual.secretSaved': 'Saved in keychain — leave blank to keep',
  'manual.secretEnter': 'Enter Feishu App Secret',
  'manual.save': 'Save Configuration',
  'manual.saved': 'Configuration saved securely.',
  'manual.disconnect': 'Disconnect',
  'manual.disconnected': 'Disconnected and cleared stored credentials.',
  'manual.openIdTitle': 'How to find your recipient open_id (ou_...):',
  'manual.openId1': '1. Recommended: Scan QR automatically captures your open_id.',
  'manual.openId2': '2. Feishu API Explorer: open.feishu.cn/api-explorer → Contact → batch_get_id with your email or mobile.',
  'manual.openId3': '3. Or run `lark-cli auth status` if installed.',

  // Panel: test reminders
  'test.title': 'Test Reminders',
  'test.normal': 'Send Test Message',
  'test.urgent': 'Test In-App Urgent',
  'test.phone': 'Test Phone Urgent',
  'test.confirmPhone': 'Confirm Phone Call',
  'test.phoneWarning':
    'This will send a card and immediately place a Feishu Phone Urgent call to your recipient open_id. Phone buzz consumes enterprise quota.',
  'test.sent': 'Test ({level}) sent successfully.',
  'test.partial': 'Card sent, but {level} escalation failed.',
  'test.failed': 'Test ({level}) failed.',

  // Worker
  'worker.qrConnected': 'Feishu bot app connected via QR scan.',
  'worker.reminderFailed': 'Reminder "{title}" failed.',
  'worker.appIdRequired': 'App ID is required.',
  'worker.openIdRequired': 'Recipient open_id is required.',
  'worker.secretRequired': 'App Secret is required.',
  'worker.outboxRequired': 'Outbox directory cannot be empty.',
  'worker.phoneConfirm': 'Phone urgent test requires explicit confirmation.',
  'worker.testTitle.normal': 'Feishu Notify — Normal Card Test',
  'worker.testTitle.urgent': 'Feishu Notify — In-App Urgent Test',
  'worker.testTitle.phone': 'Feishu Notify — Phone Urgent Test',
  'worker.testBody': 'Sent from Orca Feishu Notify at **{time}**.\n\nLevel: `{level}`',
  'worker.invalidFile': '[Invalid file] {file}',
  'worker.deduped': 'Skipped: duplicate dedupeKey within 24 hours.',
  'worker.notConfigured':
    'Feishu Notify is not configured yet (missing App ID, App Secret, or recipient open_id).',

  // Outbox validation
  'outbox.notObject': 'Reminder JSON must be an object.',
  'outbox.badLevel': 'Invalid "level": expected "normal", "urgent", or "phone".',
  'outbox.badTitle': 'Missing or empty "title" string.',
  'outbox.badBody': 'Missing "body" string.',
  'outbox.badUrl': 'Invalid "url": must be an http:// or https:// URL.',
  'outbox.badDedupeKey': 'Invalid "dedupeKey": must be a non-empty string.',
  'outbox.badFrom': 'Invalid "from": must be a non-empty string.',
  'outbox.malformed': 'Malformed JSON: {error}',
  'outbox.deliveryFailed': 'Delivery failed',

  // Feishu client
  'client.tokenFailed': 'Failed to get tenant_access_token (code {code}): {msg}',
  'client.sendFailedCode': 'Send card failed (code {code}): {msg}',
  'client.sendFailed': 'Send card failed: {msg}',
  'client.updateFailedCode': 'Update card failed (code {code}): {msg}',
  'client.updateFailed': 'Update card failed: {msg}',
  'client.urgentFailedCode': 'Card sent, but {endpoint} failed (code {code}): {msg}',
  'client.urgentFailed': 'Card sent, but {endpoint} failed: {msg}',
  'client.fromNote': 'From: {from}',
  'client.openLink': 'Open Link',
  'client.noDetails': '(No details)',
  'client.badgeUrgent': '[URGENT] ',
  'client.badgePhone': '[PHONE URGENT] ',

  // Feishu cards (Needs you)
  'card.title': '[{bot} · Needs you] {num}{title}',
  'card.question': '**Question:** ',
  'card.questionN': '**Question {n}:** ',
  'card.waitingConfirm': 'This item is waiting for your confirmation.',
  'card.waitingInput': 'This item is waiting for your input in Orca.',
  'card.quoteHint': 'You can also quote-reply this card with text.',
  'card.recommended': ' (recommended)',
  'card.options': '**Options:**',
  'card.context': '**Context:**',
  'card.repliedTitle': '✅ Replied: #{n} {title}',
  'card.repliedAnswer': '**✅ Replied:** {answer}',
  'card.repliedNote': 'Written back to Orca ({bot}); buttons removed.',

  // Feishu reply toasts
  'reply.ignored': 'Ignored: this card is not from this plugin.',
  'reply.forbidden': 'You are not allowed to act on this card.',
  'reply.invalidParams': 'Invalid card parameters.',
  'reply.botNotAllowed': 'Bot "{bot}" is not in the reply allowlist.',
  'reply.readFailed': 'Could not read the Orca item. Please try again later.',
  'reply.notFound': 'Item #{n} not found.',
  'reply.ownerNotAllowed': 'The bot that owns item #{n} is not in the allowlist.',
  'reply.ownerMismatch': 'The bot that owns item #{n} does not match this card.',
  'reply.notNeedsYou': 'Item #{n} no longer needs you.',
  'reply.alreadyAnswered': 'This question was already answered or updated; no need to click again.',
  'reply.badOption': 'Invalid option number; please check the latest card.',
  'reply.duplicate': 'Item #{n} was already answered.',
  'reply.inProgress': 'Item #{n} is being submitted, please wait.',
  'reply.done': 'Replied to #{n}: {answer}',
  'reply.writeFailed': 'Failed to write back to Orca. Please try again later.',

  // QR authorization status
  'qrmsg.cancelled': 'QR authorization cancelled.',
  'qrmsg.initializing': 'Initializing Feishu / Lark app registration...',
  'qrmsg.scan': 'Scan this QR code with Feishu or Lark to create the reminder bot app.',
  'qrmsg.expired': 'QR code expired. Generate a new QR code to try again.',
  'qrmsg.larkDetected': 'Detected international Lark tenant. Continuing authorization on Lark...',
  'qrmsg.successWithOpenId': 'App created and recipient open_id saved.',
  'qrmsg.successNoOpenId': 'App created and credentials saved. Enter your recipient open_id below.',
  'qrmsg.saveFailed': 'Failed to save credentials: {error}',
  'qrmsg.declined': 'Authorization was declined in Feishu / Lark.',
  'qrmsg.failed': 'Authorization failed ({error}).',
  'qrmsg.error': 'QR setup failed: {error}'
} as const

export type MessageKey = keyof typeof en

/** The Chinese table must define exactly the same keys (enforced by the type and a test). */
const zh: Record<MessageKey, string> = {
  'tab.records': '记录',
  'tab.settings': '设置',
  'tab.aria': 'Feishu Notify 视图',
  'panel.loading': '正在加载 Feishu Notify…',
  'panel.workerError': '无法连接 Feishu Notify 后台：{error}',
  'status.connected': '已连接',
  'status.notConnected': '未连接',
  'ws.connected': '长连接：已连接',
  'ws.connecting': '长连接：连接中',
  'ws.reconnecting': '长连接：重连中（第 {n} 次）',
  'ws.disabled': '长连接：已关闭',
  'ws.disconnected': '长连接：未连接',
  'ws.error': '长连接：出错',
  'domain.feishu': '飞书',
  'domain.lark': 'Lark',
  'level.normal': '普通',
  'level.urgent': '应用内加急',
  'level.phone': '电话加急',
  'delivery.sent': '已发送',
  'delivery.partial': '部分成功',
  'delivery.failed': '失败',
  'delivery.deduped': '已去重',
  'source.panel': '面板',
  'source.outbox': '发件箱',
  'source.needs-you': 'Needs you',
  'reply.status.replied': '已回复',
  'reply.status.duplicate': '重复',
  'reply.status.rejected': '已拒绝',
  'reply.status.failed': '失败',
  'reply.source.button': '按钮',
  'reply.source.quote': '引用回复',

  'replies.title': 'Needs you 回复',
  'replies.empty': '还没有收到来自飞书的 Needs you 回复。',
  'history.title': '最近发送',
  'history.empty': '还没有发送过提醒。',

  'conn.title': '连接与监听',
  'conn.domain': '域名',
  'conn.domainFeishu': '飞书（中国）',
  'conn.domainLark': 'Lark（国际版）',
  'conn.appId': 'App ID',
  'conn.appSecret': 'App Secret',
  'conn.secretStored': '已存入 Orca 钥匙串（不显示）',
  'conn.notSet': '未设置',
  'conn.recipient': '接收人',
  'conn.outbox': '发件箱',
  'conn.outboxHint': '写入发件箱的文件基本即时发出，每 {n} 秒定时扫描兜底；已发送/失败的文件保留{days}。',
  'conn.keepDays': ' {n} 天',
  'conn.keepForever': '不清理',
  'conn.scanNow': '立即扫描发件箱',
  'conn.scanProcessed': '已处理 {n} 个发件箱文件。',
  'conn.scanEmpty': '发件箱是空的。',
  'conn.autoPush': '自动推送 Needs you',
  'conn.autoPushOn': '已开启自动推送 Needs you。',
  'conn.autoPushOff': '已关闭自动推送 Needs you。',
  'conn.replyToggle': '在飞书回复 Needs you（长连接）',
  'conn.replyOn': '已开启在飞书回复 Needs you。',
  'conn.replyOff': '已关闭在飞书回复 Needs you。',
  'conn.watchedBots': '监听的 Bot（Needs you 与回复）',
  'conn.refreshBots': '刷新 Bot 列表',
  'conn.noBots': '没有找到 Orca Bot。',
  'conn.needsYouError': 'Needs you 监听出错：{error}',
  'conn.language': '语言',
  'lang.auto': '自动（跟随 Orca / 系统）',
  'lang.zh': '中文',
  'lang.en': 'English',

  'check.title': '回复功能自检',
  'check.reconnect': '重连长连接',
  'check.reconnected': '已触发长连接重连。',
  'check.openEvents': '打开事件与回调 ↗',
  'check.openAuth': '打开权限管理 ↗',
  'check.lastEvent': '最近事件',
  'check.never': '从未',
  'check.connectedAt': '连接时间',
  'check.listTitle': '开放平台检查清单（适用于已有应用）：',
  'check.step1': '1. 权限管理：开启 im:message.p2p_msg:readonly（用于引用卡片文字回复）。',
  'check.step2': '2. 事件与回调：订阅方式选择「使用长连接接收事件（WebSocket）」。',
  'check.step3': '3. 订阅事件 im.message.receive_v1 和回调 card.action.trigger。',
  'check.step4': '4. 创建并发布应用新版本使配置生效。',
  'check.lastWsError': '最近长连接错误：{error}',

  'setup.title': '应用配置',
  'setup.qrTab': '扫码配置',
  'setup.manualTab': '手动配置',
  'qr.domainAria': '飞书或 Lark 域名',
  'qr.optFeishu': '飞书（accounts.feishu.cn）',
  'qr.optLark': 'Lark（accounts.larksuite.com）',
  'qr.region': '区域',
  'qr.generate': '生成二维码',
  'qr.regenerate': '重新生成二维码',
  'qr.imgAlt': '飞书应用注册二维码',
  'qr.expiresIn': '{time} 后过期',
  'qr.code': '验证码：{code}',
  'qr.scopes': '预先申请的权限与事件：{list}。',
  'common.cancel': '取消',
  'manual.domain': '域名',
  'manual.optFeishu': '飞书（open.feishu.cn）',
  'manual.optLark': 'Lark（open.larksuite.com）',
  'manual.appId': 'App ID',
  'manual.appSecret': 'App Secret',
  'manual.recipient': '接收人 open_id',
  'manual.currentAppId': '当前：{id}',
  'manual.secretSaved': '已存入钥匙串，留空则保持不变',
  'manual.secretEnter': '输入飞书 App Secret',
  'manual.save': '保存配置',
  'manual.saved': '配置已安全保存。',
  'manual.disconnect': '断开连接',
  'manual.disconnected': '已断开并清除保存的凭据。',
  'manual.openIdTitle': '如何获取接收人 open_id（ou_...）：',
  'manual.openId1': '1. 推荐：扫码配置会自动获取你的 open_id。',
  'manual.openId2': '2. 飞书 API 调试台：open.feishu.cn/api-explorer → 通讯录 → batch_get_id，用邮箱或手机号查询。',
  'manual.openId3': '3. 或者在已安装时运行 `lark-cli auth status`。',

  'test.title': '测试提醒',
  'test.normal': '发送测试消息',
  'test.urgent': '测试应用内加急',
  'test.phone': '测试电话加急',
  'test.confirmPhone': '确认拨打电话',
  'test.phoneWarning': '将发送一张卡片，并立即向接收人 open_id 发起飞书电话加急。电话加急会消耗企业额度。',
  'test.sent': '测试（{level}）发送成功。',
  'test.partial': '卡片已发送，但{level}失败。',
  'test.failed': '测试（{level}）失败。',

  'worker.qrConnected': '已通过扫码连接飞书机器人应用。',
  'worker.reminderFailed': '提醒「{title}」发送失败。',
  'worker.appIdRequired': '请填写 App ID。',
  'worker.openIdRequired': '请填写接收人 open_id。',
  'worker.secretRequired': '请填写 App Secret。',
  'worker.outboxRequired': '发件箱目录不能为空。',
  'worker.phoneConfirm': '电话加急测试需要先确认。',
  'worker.testTitle.normal': 'Feishu Notify — 普通卡片测试',
  'worker.testTitle.urgent': 'Feishu Notify — 应用内加急测试',
  'worker.testTitle.phone': 'Feishu Notify — 电话加急测试',
  'worker.testBody': '由 Orca Feishu Notify 于 **{time}** 发送。\n\n级别：`{level}`',
  'worker.invalidFile': '[无效文件] {file}',
  'worker.deduped': '已跳过：24 小时内重复的 dedupeKey。',
  'worker.notConfigured': 'Feishu Notify 尚未配置（缺少 App ID、App Secret 或接收人 open_id）。',

  'outbox.notObject': '提醒 JSON 必须是对象。',
  'outbox.badLevel': '"level" 无效：应为 "normal"、"urgent" 或 "phone"。',
  'outbox.badTitle': '缺少 "title" 字符串或为空。',
  'outbox.badBody': '缺少 "body" 字符串。',
  'outbox.badUrl': '"url" 无效：必须是 http:// 或 https:// 链接。',
  'outbox.badDedupeKey': '"dedupeKey" 无效：必须是非空字符串。',
  'outbox.badFrom': '"from" 无效：必须是非空字符串。',
  'outbox.malformed': 'JSON 格式错误：{error}',
  'outbox.deliveryFailed': '发送失败',

  'client.tokenFailed': '获取 tenant_access_token 失败（code {code}）：{msg}',
  'client.sendFailedCode': '发送卡片失败（code {code}）：{msg}',
  'client.sendFailed': '发送卡片失败：{msg}',
  'client.updateFailedCode': '更新卡片失败（code {code}）：{msg}',
  'client.updateFailed': '更新卡片失败：{msg}',
  'client.urgentFailedCode': '卡片已发送，但 {endpoint} 失败（code {code}）：{msg}',
  'client.urgentFailed': '卡片已发送，但 {endpoint} 失败：{msg}',
  'client.fromNote': '来自：{from}',
  'client.openLink': '打开链接',
  'client.noDetails': '（无详细内容）',
  'client.badgeUrgent': '【加急】',
  'client.badgePhone': '【电话加急】',

  'card.title': '[{bot} · 待你处理] {num}{title}',
  'card.question': '**问题：** ',
  'card.questionN': '**问题 {n}：** ',
  'card.waitingConfirm': '该事项正在等待你的确认。',
  'card.waitingInput': '该事项正在 Orca 中等待你的输入。',
  'card.quoteHint': '也可以直接引用这张卡片回复文字。',
  'card.recommended': '（推荐）',
  'card.options': '**选项：**',
  'card.context': '**背景：**',
  'card.repliedTitle': '✅ 已回复：#{n} {title}',
  'card.repliedAnswer': '**✅ 已回复：** {answer}',
  'card.repliedNote': '已写回 Orca（{bot}），按钮已移除。',

  'reply.ignored': '忽略非本插件卡片操作。',
  'reply.forbidden': '无权操作此卡片。',
  'reply.invalidParams': '卡片参数无效。',
  'reply.botNotAllowed': 'Bot「{bot}」未在允许回复列表中。',
  'reply.readFailed': '读取 Orca 事项失败，请稍后重试。',
  'reply.notFound': '未找到事项 #{n}。',
  'reply.ownerNotAllowed': '事项 #{n} 所属 Bot 未在允许列表中。',
  'reply.ownerMismatch': '事项 #{n} 所属 Bot 与卡片不匹配。',
  'reply.notNeedsYou': '事项 #{n} 已不是 Needs you 状态。',
  'reply.alreadyAnswered': '该问题已回答或已更新，无需重复点击。',
  'reply.badOption': '选项序号无效，请查看最新卡片。',
  'reply.duplicate': '事项 #{n} 已回复，无需重复提交。',
  'reply.inProgress': '事项 #{n} 正在提交回复，请稍候。',
  'reply.done': '已回复 #{n}：{answer}',
  'reply.writeFailed': '写回 Orca 失败，请稍后重试。',

  'qrmsg.cancelled': '已取消扫码授权。',
  'qrmsg.initializing': '正在初始化飞书 / Lark 应用注册…',
  'qrmsg.scan': '请用飞书或 Lark 扫描二维码，创建提醒机器人应用。',
  'qrmsg.expired': '二维码已过期，请重新生成。',
  'qrmsg.larkDetected': '检测到 Lark 国际版租户，正在 Lark 上继续授权…',
  'qrmsg.successWithOpenId': '应用已创建，接收人 open_id 已保存。',
  'qrmsg.successNoOpenId': '应用已创建，凭据已保存。请在下方填写接收人 open_id。',
  'qrmsg.saveFailed': '保存凭据失败：{error}',
  'qrmsg.declined': '已在飞书 / Lark 中拒绝授权。',
  'qrmsg.failed': '授权失败（{error}）。',
  'qrmsg.error': '扫码配置失败：{error}'
}

export const MESSAGES: Readonly<Record<Lang, Readonly<Record<MessageKey, string>>>> = { en, zh }

export type MessageParams = Record<string, string | number>
export type Translate = (key: MessageKey, params?: MessageParams) => string

export function format(template: string, params?: MessageParams): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  )
}

export function translator(lang: Lang): Translate {
  const table = MESSAGES[lang] ?? MESSAGES.en
  return (key, params) => format(table[key] ?? MESSAGES.en[key] ?? key, params)
}

/** English translator used when a module is not given one (keeps defaults stable for tests). */
export const defaultTranslate: Translate = translator('en')

export function normalizeLanguageSetting(value: unknown): LanguageSetting {
  return value === 'zh' || value === 'en' ? value : 'auto'
}

/** True for BCP-47 / POSIX locale tags that denote Chinese (zh, zh-CN, zh_TW.UTF-8, ...). */
export function isChineseLocale(tag: string | undefined | null): boolean {
  return typeof tag === 'string' && /^zh(?:[-_]|$)/i.test(tag.trim())
}

/**
 * Resolves the effective language. An explicit setting wins; `auto` uses the first available
 * locale hint (Orca UI language first, then the system locale): Chinese → zh, anything else → en.
 */
export function resolveLang(setting: unknown, ...localeHints: (string | undefined | null)[]): Lang {
  const normalized = normalizeLanguageSetting(setting)
  if (normalized !== 'auto') return normalized
  const hint = localeHints.find((h) => typeof h === 'string' && h.trim() !== '')
  return isChineseLocale(hint) ? 'zh' : 'en'
}
