// Checks whether the owner is sitting at Orca right now (Orca is the frontmost app, the screen is
// unlocked and keyboard/mouse were used recently), so a new Needs you card can wait instead of
// pinging Feishu while the owner can already see it in Orca. Only macOS can tell; elsewhere, or when
// a check fails, the answer is `unknown` and cards are sent as before.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type Presence = {
  /** `unknown` when the platform cannot tell or a check failed. */
  status: 'unknown' | 'locked' | 'away' | 'present'
  /** Seconds since the last keyboard or mouse input, when known. */
  idleSeconds?: number
  /** Whether Orca is the frontmost app, when known. */
  orcaFrontmost?: boolean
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

/** True when `lsappinfo info -only bundleid -only name <front>` names Orca. */
export function isOrcaAppInfo(lsappinfoOutput: string): boolean {
  const bundle = /"CFBundleIdentifier"\s*=\s*"([^"]*)"/.exec(lsappinfoOutput)?.[1] ?? ''
  const name = /"LSDisplayName"\s*=\s*"([^"]*)"/.exec(lsappinfoOutput)?.[1] ?? ''
  return bundle === 'com.stablyai.orca' || bundle.startsWith('com.stablyai.orca.') || name === 'Orca'
}

/**
 * Builds the presence check. On macOS it runs `ioreg` and `lsappinfo` (built in, no extra
 * permission); on other platforms it always answers `unknown`.
 */
export function createPresenceProbe(
  opts: { platform?: string; run?: RunCommandFn } = {}
): PresenceProbe {
  const platform = opts.platform ?? process.platform
  const run = opts.run ?? defaultRunCommand
  return async (idleThresholdSeconds) => {
    if (platform !== 'darwin') return { status: 'unknown' }
    try {
      const [hid, root, front] = await Promise.all([
        run('ioreg', ['-c', 'IOHIDSystem', '-d', '4']),
        run('ioreg', ['-n', 'Root', '-d', '1']),
        run('lsappinfo', ['front'])
      ])
      if (parseScreenLocked(root)) return { status: 'locked' }
      const idleSeconds = parseHidIdleSeconds(hid)
      const asn = front.trim()
      if (idleSeconds === null || !asn) return { status: 'unknown' }
      const info = await run('lsappinfo', ['info', '-only', 'bundleid', '-only', 'name', asn])
      const orcaFrontmost = isOrcaAppInfo(info)
      const present = orcaFrontmost && idleSeconds < idleThresholdSeconds
      return { status: present ? 'present' : 'away', idleSeconds, orcaFrontmost }
    } catch {
      return { status: 'unknown' }
    }
  }
}

/** Presence check that never knows (tests, and workers started without timers). */
export const unknownPresence: PresenceProbe = async () => ({ status: 'unknown' })
