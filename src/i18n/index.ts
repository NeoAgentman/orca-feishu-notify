// Internationalization. All fixed user-facing text (panel, desktop notifications, Feishu cards,
// error messages) lives in en.ts / zh.ts, keyed by message id. User-written content (reminder
// title/body, item titles, questions) is never translated. Placeholders use {name}.
import { en, type MessageKey } from './en'
import { zh } from './zh'

export type { MessageKey }

export type Lang = 'zh' | 'en'
export type LanguageSetting = 'auto' | Lang
export const LANGUAGE_SETTINGS: readonly LanguageSetting[] = ['auto', 'zh', 'en']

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
