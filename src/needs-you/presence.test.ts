// Tests for the macOS "owner is at the computer" check: output parsing and the combined decision.
import { assert, describe, test } from 'orca/testing'
import {
  createPresenceProbe,
  parseHidIdleSeconds,
  parseScreenLocked,
  type RunCommandFn
} from './presence'

const HID = '  |   "HIDIdleTime" = 2326000000\n'

function fakeRun(
  out: { hid?: string; root?: string; fail?: boolean },
  calls?: Array<{ file: string; args: readonly string[] }>
): RunCommandFn {
  return async (file, args) => {
    calls?.push({ file, args })
    if (out.fail) throw new Error('boom')
    if (file === 'ioreg' && args.includes('IOHIDSystem')) return out.hid ?? HID
    if (file === 'ioreg') return out.root ?? '+-o Root  <class IORegistryEntry>\n'
    throw new Error(`unexpected command: ${file}`)
  }
}

describe('presence parsing', () => {
  test('parses idle seconds and lock state', () => {
    assert.equal(parseHidIdleSeconds(HID), 2.326)
    assert.equal(parseHidIdleSeconds('nothing'), null)
    assert.equal(parseScreenLocked('"CGSSessionScreenIsLocked"=Yes'), true)
    assert.equal(parseScreenLocked('"CGSSessionOnConsoleKey"=Yes'), false)
  })
})

describe('createPresenceProbe', () => {
  test('present when screen is unlocked and input is recent, using only ioreg', async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = []
    const res = await createPresenceProbe({ platform: 'darwin', run: fakeRun({}, calls) })(300)
    assert.equal(res.status, 'present')
    assert.equal(res.idleSeconds, 2.326)
    assert.equal(calls.every((c) => c.file === 'ioreg'), true)

    const atThreshold = '"HIDIdleTime" = 300000000000'
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ hid: atThreshold }) })(300)).status, 'away')
    const idle = '"HIDIdleTime" = 400000000000'
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ hid: idle }) })(300)).status, 'away')
  })

  test('locked screen, missing idle time, other platforms and failures are not present', async () => {
    const locked = fakeRun({ root: '"CGSSessionScreenIsLocked"=Yes' })
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: locked })(300)).status, 'locked')
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ hid: 'nothing' }) })(300)).status, 'unknown')
    assert.equal((await createPresenceProbe({ platform: 'linux', run: fakeRun({}) })(300)).status, 'unknown')
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ fail: true }) })(300)).status, 'unknown')
  })
})
