// Line-based diff (longest common subsequence) for showing how an edited copy of the agent skill
// differs from the new version. Shared so the worker can build it and the panel can render it;
// no dependencies. Skill files are a few hundred lines, so the quadratic table is fine.

export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string }
/** A run of changed lines with some unchanged context; `skipped` lines are hidden before it. */
export type DiffHunk = { skipped: number; lines: DiffLine[] }

// Beyond this many table cells, fall back to "everything removed, everything added".
const MAX_CELLS = 4_000_000

function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before)
  const b = splitLines(after)
  const n = a.length
  const m = b.length
  if (n * m > MAX_CELLS) {
    return [...a.map((text) => ({ kind: 'removed' as const, text })), ...b.map((text) => ({ kind: 'added' as const, text }))]
  }
  // lcs[i][j] = length of the LCS of a[i..] and b[j..]
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    const row = lcs[i]!
    const below = lcs[i + 1]!
    for (let j = m - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! })
      i++
      j++
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ kind: 'removed', text: a[i++]! })
    } else {
      out.push({ kind: 'added', text: b[j++]! })
    }
  }
  while (i < n) out.push({ kind: 'removed', text: a[i++]! })
  while (j < m) out.push({ kind: 'added', text: b[j++]! })
  return out
}

/** Groups changed lines into hunks with `context` unchanged lines around each. */
export function diffHunks(lines: readonly DiffLine[], context = 2): DiffHunk[] {
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((line, idx) => {
    if (line.kind === 'same') return
    for (let k = Math.max(0, idx - context); k <= Math.min(lines.length - 1, idx + context); k++) keep[k] = true
  })
  const hunks: DiffHunk[] = []
  let skipped = 0
  let current: DiffHunk | null = null
  lines.forEach((line, idx) => {
    if (!keep[idx]) {
      skipped++
      current = null
      return
    }
    if (!current) {
      current = { skipped, lines: [] }
      hunks.push(current)
      skipped = 0
    }
    current.lines.push(line)
  })
  return hunks
}
