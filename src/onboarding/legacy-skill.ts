// Recognises skill copies installed by Feishu Notify 0.3.0 to 0.4.1, which recorded no
// fingerprints. Those versions wrote the bundled template with `<plugin-dir>` replaced by the
// plugin's versioned folder and, in rules.template.md, `~/.feishu-notify/outbox` replaced by the
// outbox setting at the time. To tell an untouched copy from an edited one, the replacements are
// undone (the plugin folder is read from the `node <dir>/bin/notify.ts` command, the outbox from
// the `Outbox / 发件箱` line) and the result is compared with the SHA-256 of each released
// template. A match means nobody edited the copy, so it can be migrated; anything else counts as
// edited and is only flagged in the guide.
import { fingerprint } from './fingerprint'
import type { SkillFile } from './skill-install'

/**
 * SHA-256 of skills/feishu-notify/<file> as shipped in each release before fingerprints existed
 * (`git show vX.Y.Z:skills/feishu-notify/<file> | shasum -a 256`). 0.3.0 and 0.3.1 are the same;
 * the first SKILL.md (commit f2a2197) was only installed by development builds before 0.3.0.
 */
export const LEGACY_TEMPLATE_HASHES: Record<SkillFile, readonly string[]> = {
  'SKILL.md': [
    'a86bbc46d5aaca3afad6d468f13a6525bcb1a5110ecae4796f37ee63d73a4d33', // f2a2197 (before 0.3.0)
    '7a80d551ab62601e6c8f6d609f9a9fd2dd81daaf63cd539029221699072fc4da', // 0.3.0, 0.3.1
    'ffb76b859b1ddf6fe88eb2103c889721e2d3f2775fbc14a35e4aebed2fdf9325', // 0.4.0
    '876eca1a9c19e9d03c18351f1a7c69e6a0b403e670332da316b971ff85f59c06' // 0.4.1
  ],
  'rules.template.md': [
    '968065f2ae4eb16228a6f4b51c6326546eea4d58cf78918b05b54c30032f6d6a', // 0.3.0, 0.3.1
    '37e81acb93ff32d8e4d6633c15b18bec75cdf9ed438d6c7e50ef7296c8e56e4b', // 0.4.0
    '98ebe17de77eecff932981cc245adc576d9706d1d5b6afbdf3ea6ba667492953' // 0.4.1
  ]
}

const PLUGIN_DIR_PLACEHOLDER = '<plugin-dir>'
const DEFAULT_OUTBOX = '~/.feishu-notify/outbox'
// The plugin folder may contain spaces (macOS: ~/Library/Application Support/...), so take
// everything between `node ` and `/bin/notify.ts` on one line.
const PLUGIN_DIR_RE = /node (.+?)\/bin\/notify\.ts/
const OUTBOX_LINE_RE = /^- Outbox \/ 发件箱: `(.*)`\r?$/m

/** Undoes the replacements an old install made; null when the copy does not have their shape. */
export function restoreLegacyTemplate(file: SkillFile, installed: string): string | null {
  const pluginDir = PLUGIN_DIR_RE.exec(installed)?.[1]
  if (!pluginDir) return null
  let text = installed
  if (file === 'rules.template.md') {
    const outbox = OUTBOX_LINE_RE.exec(installed)?.[1]
    if (!outbox) return null
    text = text.split(outbox).join(DEFAULT_OUTBOX)
  }
  return text.split(pluginDir).join(PLUGIN_DIR_PLACEHOLDER)
}

/** True when the installed copy is exactly what 0.3.0 to 0.4.1 wrote, not edited since. */
export function isUneditedLegacyInstall(
  file: SkillFile,
  installed: string,
  hashes: Record<SkillFile, readonly string[]> = LEGACY_TEMPLATE_HASHES
): boolean {
  const restored = restoreLegacyTemplate(file, installed)
  return restored !== null && hashes[file].includes(fingerprint(restored))
}
