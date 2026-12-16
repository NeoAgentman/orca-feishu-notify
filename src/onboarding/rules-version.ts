// Reads the version marker that the rules template carries on its first line
// (`<!-- feishu-notify-rules: 3 -->`) and compares the person's ~/.feishu-notify/rules.md with
// the bundled template, so the panel can say when rules.md predates the template. The plugin
// only reads rules.md; the agent skill asks the person before adding anything to it.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Rules files without a marker were written from the first template (0.4.1 and earlier). */
export const UNMARKED_RULES_VERSION = 1
const MARKER_RE = /<!--\s*feishu-notify-rules:\s*(\d+)\s*-->/

export type RulesComparison = {
  /** Version marker in rules.md, or null when it has none. */
  rulesVersion: number | null
  templateVersion: number
  /** True when rules.md is older than the template (no marker counts as version 1). */
  outdated: boolean
  /** `## ` headings in the template that rules.md does not have. */
  newSections: string[]
}

export function parseRulesVersion(text: string): number | null {
  const m = MARKER_RE.exec(text)
  return m ? Number(m[1]) : null
}

/** The `## ` section headings of a Markdown file, trimmed. */
export function rulesSections(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())
}

export function compareRules(rules: string, template: string): RulesComparison {
  const rulesVersion = parseRulesVersion(rules)
  const templateVersion = parseRulesVersion(template) ?? UNMARKED_RULES_VERSION
  const have = new Set(rulesSections(rules).map((h) => h.toLowerCase()))
  return {
    rulesVersion,
    templateVersion,
    outdated: (rulesVersion ?? UNMARKED_RULES_VERSION) < templateVersion,
    newSections: rulesSections(template).filter((h) => !have.has(h.toLowerCase()))
  }
}

/** The person's rules file, written by the agent on first use. */
export function rulesPath(homeDir: string): string {
  return join(homeDir, '.feishu-notify', 'rules.md')
}

/** Compares ~/.feishu-notify/rules.md with the template; null when either cannot be read. */
export async function readRulesComparison(homeDir: string, templatePath: string): Promise<RulesComparison | null> {
  try {
    const [rules, template] = await Promise.all([readFile(rulesPath(homeDir), 'utf8'), readFile(templatePath, 'utf8')])
    return compareRules(rules, template)
  } catch {
    return null
  }
}
