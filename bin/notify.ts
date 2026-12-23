#!/usr/bin/env node
// CLI helper that writes a validated reminder JSON file atomically into the Feishu Notify outbox,
// and lists the routes the plugin mirrors into the outbox (`.routes.json`).
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

type ReminderLevel = 'normal' | 'urgent' | 'phone'
type ReminderFormat = 'card' | 'post'
type ReminderCategory = 'fault' | 'notice' | 'general'

interface CliArgs {
  level: ReminderLevel
  title: string
  body: string
  url?: string
  dedupeKey?: string
  from?: string
  to?: string
  format: ReminderFormat
  category?: ReminderCategory
  outbox: string
  help: boolean
  listRoutes: boolean
  json: boolean
}

const DEFAULT_OUTBOX = '~/.feishu-notify/outbox'
// Written by the plugin's worker (src/outbox/route-index.ts); holds route and group names only.
const ROUTE_INDEX_FILE = '.routes.json'
const VALID_LEVELS = new Set<string>(['normal', 'urgent', 'phone'])
const VALID_FORMATS = new Set<string>(['card', 'post'])
const VALID_CATEGORIES = new Set<string>(['fault', 'notice', 'general'])
// Feishu's request body limit for card and rich text messages ("卡片消息、富文本消息请求体最大不能超过
// 30 KB", https://open.feishu.cn/document/server-docs/im-v1/message/create). Same value as
// MAX_MESSAGE_BYTES in src/feishu/client.ts, which checks the exact message before sending.
const MAX_MESSAGE_BYTES = 30 * 1024
// A Feishu open_id or chat_id is "ou_" / "oc_" plus 32 characters.
const RECEIVE_ID_PLACEHOLDER = 'x'.repeat(35)
// Same rule as src/shared/routes.ts (kept here so the CLI stays a single dependency-free file).
const ROUTE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function expandHome(inputPath: string): string {
  const trimmed = inputPath.trim()
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

function printHelp(): void {
  const text = `Usage:
  ./bin/notify.ts --title "<title>" --body "<markdown>" [options]
  ./bin/notify.ts --list-routes [--json] [--outbox <dir>]

Options:
  --level <normal|urgent|phone>  Reminder level (default: normal)
  --title <text>                 Card title (required)
  --body <markdown|->            Card markdown body; pass "-" to read from stdin (required)
  --url <https://...>            Optional action link button URL
  --dedupe-key <key>             Optional 24-hour deduplication key
  --from <name>                  Optional sender name displayed on the card
  --category <fault|notice|general>
                                 Optional sender-declared message category (used with per-outbox
                                 direct-message policies; not authentication)
  --format <card|post>           Message format (default: card). post sends a Feishu rich text
                                 message that reads like a normal chat message: the title, the
                                 --body Markdown, then the link and sender as closing lines
  --to <route>                   Optional route name: send to that route's Feishu group instead of
                                 your direct chat (routes are set up in the plugin's Settings tab;
                                 an unknown route falls back to your direct chat)
  --list-routes                  Print the routes set up in the plugin (route name and group name)
                                 and exit; add --json for machine-readable output
  --outbox <dir>                 Outbox folder (default: $FEISHU_NOTIFY_OUTBOX or ${DEFAULT_OUTBOX})
  -h, --help                     Show this help message
`
  process.stdout.write(text)
}

function parseArgs(argv: string[]): CliArgs {
  let level: ReminderLevel = 'normal'
  let title = ''
  let body = ''
  let url: string | undefined
  let dedupeKey: string | undefined
  let from: string | undefined
  let to: string | undefined
  let format: ReminderFormat = 'card'
  let category: ReminderCategory | undefined
  let outbox = process.env.FEISHU_NOTIFY_OUTBOX || DEFAULT_OUTBOX
  let help = false
  let listRoutes = false
  let json = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      help = true
      continue
    }
    if (arg === '--list-routes') {
      listRoutes = true
      continue
    }
    if (arg === '--json') {
      json = true
      continue
    }
    const next = argv[i + 1]
    if (arg === '--level') {
      if (!next || !VALID_LEVELS.has(next)) {
        throw new Error(`Invalid --level "${next ?? ''}". Expected normal, urgent, or phone.`)
      }
      level = next as ReminderLevel
      i++
    } else if (arg === '--title') {
      if (next === undefined) throw new Error('Missing value for --title')
      title = next
      i++
    } else if (arg === '--body') {
      if (next === undefined) throw new Error('Missing value for --body')
      body = next
      i++
    } else if (arg === '--url') {
      if (next === undefined) throw new Error('Missing value for --url')
      url = next
      i++
    } else if (arg === '--dedupe-key' || arg === '--dedupeKey') {
      if (next === undefined) throw new Error(`Missing value for ${arg}`)
      dedupeKey = next
      i++
    } else if (arg === '--from') {
      if (next === undefined) throw new Error('Missing value for --from')
      from = next
      i++
    } else if (arg === '--to') {
      if (next === undefined) throw new Error('Missing value for --to')
      to = next
      i++
    } else if (arg === '--format') {
      if (!next || !VALID_FORMATS.has(next)) {
        throw new Error(`Invalid --format "${next ?? ''}". Expected card or post.`)
      }
      format = next as ReminderFormat
      i++
    } else if (arg === '--category') {
      if (!next || !VALID_CATEGORIES.has(next)) {
        throw new Error(`Invalid --category "${next ?? ''}". Expected fault, notice, or general.`)
      }
      category = next as ReminderCategory
      i++
    } else if (arg === '--outbox') {
      if (next === undefined) throw new Error('Missing value for --outbox')
      outbox = next
      i++
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return { level, title, body, url, dedupeKey, from, to, format, category, outbox, help, listRoutes, json }
}

/**
 * Size of the request the plugin will send for this reminder, built the same way as the plugin
 * (src/feishu/client.ts) with English labels. Approximate: a route note or Chinese labels add a
 * few bytes, and the plugin checks the exact size again before sending.
 */
function estimateRequestBytes(payload: Record<string, string>): number {
  const badge = payload.level === 'phone' ? '[PHONE URGENT] ' : payload.level === 'urgent' ? '[URGENT] ' : ''
  const title = `${badge}${payload.title}`
  const body = payload.body || '(No details)'
  const from = payload.from ? `From: ${payload.from}` : ''
  let content: unknown
  if (payload.format === 'post') {
    const paragraphs: unknown[][] = [[{ tag: 'md', text: body }]]
    if (payload.url) paragraphs.push([{ tag: 'a', text: 'Open Link', href: payload.url }])
    if (from) paragraphs.push([{ tag: 'text', text: from }])
    content = { zh_cn: { title, content: paragraphs } }
  } else {
    const elements: unknown[] = [{ tag: 'markdown', content: body }]
    if (payload.url) {
      elements.push({
        tag: 'action',
        actions: [{ tag: 'button', text: { tag: 'plain_text', content: 'Open Link' }, type: 'primary', url: payload.url }]
      })
    }
    if (from) elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: from }] })
    content = {
      config: { wide_screen_mode: true },
      header: { template: 'orange', title: { tag: 'plain_text', content: title } },
      elements
    }
  }
  const request = {
    receive_id: RECEIVE_ID_PLACEHOLDER,
    msg_type: payload.format === 'post' ? 'post' : 'interactive',
    content: JSON.stringify(content)
  }
  return Buffer.byteLength(JSON.stringify(request), 'utf8')
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Prints the route list the plugin mirrors into the outbox. Exits 1 when there is none yet. */
async function listRoutes(outbox: string, json: boolean): Promise<void> {
  const file = join(expandHome(outbox), ROUTE_INDEX_FILE)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    throw new Error(
      `No route list at ${file}. The Feishu Notify plugin (0.4.1 or later) writes it while Orca is running; open Orca, or pass the plugin's outbox folder with --outbox.`
    )
  }
  const parsed = JSON.parse(text) as { updatedAt?: unknown; routes?: unknown }
  const routes = (Array.isArray(parsed.routes) ? parsed.routes : [])
    .filter((r): r is { name: string; group?: unknown } => Boolean(r) && typeof (r as { name?: unknown }).name === 'string')
    .map((r) => ({ name: r.name, group: typeof r.group === 'string' ? r.group : '' }))
  if (json) {
    process.stdout.write(`${JSON.stringify(routes, null, 2)}\n`)
    return
  }
  if (routes.length === 0) {
    process.stdout.write('No routes set up. Reminders go to your direct chat. Add routes in the plugin panel: Settings > Routes to groups.\n')
    return
  }
  const width = Math.max(...routes.map((r) => r.name.length))
  const updated = typeof parsed.updatedAt === 'string' ? ` (updated ${parsed.updatedAt})` : ''
  process.stdout.write(`Routes${updated}:\n`)
  for (const r of routes) process.stdout.write(`  ${r.name.padEnd(width)}  ${r.group || '(unnamed group)'}\n`)
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    printHelp()
    return
  }
  if (args.listRoutes) {
    await listRoutes(args.outbox, args.json)
    return
  }

  const title = args.title.trim()
  if (!title) {
    throw new Error('--title is required and cannot be empty.')
  }

  const body = args.body === '-' ? await readStdin() : args.body
  if (!body && args.body !== '') {
    throw new Error('--body is required.')
  }

  if (args.url) {
    const parsed = new URL(args.url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('--url must start with http:// or https://')
    }
  }

  const to = args.to?.trim().toLowerCase()
  if (args.to !== undefined && (!to || to.length > 32 || !ROUTE_NAME_RE.test(to))) {
    throw new Error('--to must be a route name: lower-case letters, digits and hyphens, up to 32 characters.')
  }

  const payload: Record<string, string> = {
    level: args.level,
    title,
    body
  }
  if (args.url) payload.url = args.url.trim()
  if (args.dedupeKey?.trim()) payload.dedupeKey = args.dedupeKey.trim()
  if (args.from?.trim()) payload.from = args.from.trim()
  if (to) payload.to = to
  if (args.format === 'post') payload.format = 'post'
  if (args.category) payload.category = args.category

  // Never cut a message short: refuse it, so the caller can shorten or split it.
  const bytes = estimateRequestBytes(payload)
  if (bytes > MAX_MESSAGE_BYTES) {
    throw new Error(
      `Message too large for Feishu: about ${bytes} bytes, over the limit of ${MAX_MESSAGE_BYTES} bytes (30 KB) for card and rich text messages. Shorten --body or split it into several reminders. Nothing was written.`
    )
  }

  const outboxDir = expandHome(args.outbox)
  await mkdir(outboxDir, { recursive: true })

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const suffix = randomBytes(4).toString('hex')
  const finalName = `${stamp}-${suffix}.json`
  const tmpPath = join(outboxDir, `.tmp-${finalName}`)
  const finalPath = join(outboxDir, finalName)

  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  await rename(tmpPath, finalPath)
  process.stdout.write(`${finalPath}\n`)
}

main().catch((err: unknown) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
