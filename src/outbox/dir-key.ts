// Canonical directory key helper for detecting duplicate outbox paths across symlinks,
// trailing slashes, relative segments and case-insensitive filesystems (Windows, macOS).
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { expandHomeDir } from './scan'

/**
 * Resolves `dir` to a comparable key: expands `~`, resolves symlinks on the deepest existing
 * ancestor, re-appends any non-existent suffix segments, and lowercases on Windows/macOS.
 */
export async function canonicalDirKey(dir: string): Promise<string> {
  const start = resolve(expandHomeDir(dir))
  const tail: string[] = []
  let current = start
  let resolved = start
  for (let i = 0; i < 64; i++) {
    try {
      const real = await realpath(current)
      resolved = tail.length > 0 ? join(real, ...tail.reverse()) : real
      break
    } catch {
      const parent = dirname(current)
      if (parent === current) break
      const seg = current.slice(parent.length).replace(/^[\\/]+/, '')
      if (seg) tail.push(seg)
      current = parent
    }
  }
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

/** True when canonical directory keys `a` and `b` are equal or one sits inside the other. */
export function isSameOrNestedDir(a: string, b: string): boolean {
  if (a === b) return true
  const relAB = relative(a, b)
  if (relAB && !relAB.startsWith('..') && !isAbsolute(relAB)) return true
  const relBA = relative(b, a)
  if (relBA && !relBA.startsWith('..') && !isAbsolute(relBA)) return true
  return false
}
