// Checks whether the owner is active at the computer right now (the screen is unlocked and
// keyboard/mouse were used recently), so a new Needs you card can wait instead of pinging Feishu
// while the owner is at their desk. Only macOS can tell; elsewhere, or when a check fails, the
// answer is `unknown` and cards are sent as before.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type Presence = {
  /** `unknown` when the platform cannot tell or a check failed. */
  status: 'unknown' | 'locked' | 'away' | 'present'
  /** Seconds since the last keyboard or mouse input, when known. */
  idleSeconds?: number
}

export type PresenceProbe = (idleThresholdSeconds: number) => Promise<Presence>

export type RunCommandFn = (file: string, args: readonly string[]) => Promise<string>

async function defaultRunCommand(file: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, [...args], { timeout: 5_000, maxBuffer: 1024 * 1024 })
  return stdout
}

/** Seconds since the last HID input, from `ioreg -c IOHIDSystem` (HIDIdleTime is in nanoseconds). */
export function parseHidIdleSeconds(ioregOutput: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregOutput)
  if (!m) return null
  const ns = Number(m[1])
  return Number.isFinite(ns) ? ns / 1e9 : null
}

/** True when `ioreg -n Root -d1` reports a locked login session. */
export function parseScreenLocked(ioregRootOutput: string): boolean {
  return /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(ioregRootOutput)
}

/**
 * Builds the presence check. On macOS it runs `ioreg` (built in, no extra permission); on other
 * platforms it always answers `unknown`.
 */
export function createPresenceProbe(
  opts: { platform?: string; run?: RunCommandFn } = {}
): PresenceProbe {
  const platform = opts.platform ?? process.platform
  const run = opts.run ?? defaultRunCommand
  return async (idleThresholdSeconds) => {
    if (platform !== 'darwin') return { status: 'unknown' }
    try {
      const [hid, root] = await Promise.all([
        run('ioreg', ['-c', 'IOHIDSystem', '-d', '4']),
        run('ioreg', ['-n', 'Root', '-d', '1'])
      ])
      if (parseScreenLocked(root)) return { status: 'locked' }
      const idleSeconds = parseHidIdleSeconds(hid)
      if (idleSeconds === null) return { status: 'unknown' }
      const present = idleSeconds < idleThresholdSeconds
      return { status: present ? 'present' : 'away', idleSeconds }
    } catch {
      return { status: 'unknown' }
    }
  }
}

/** Presence check that never knows (tests, and workers started without timers). */
export const unknownPresence: PresenceProbe = async () => ({ status: 'unknown' })
