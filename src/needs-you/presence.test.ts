// Tests for the macOS "owner is at Orca" check: output parsing and the combined decision.
import { assert, describe, test } from 'orca/testing'
import {
  createPresenceProbe,
  isOrcaAppInfo,
  parseHidIdleSeconds,
  parseScreenLocked,
  type RunCommandFn
} from './presence'

const HID = '  |   "HIDIdleTime" = 2326000000\n'
const ORCA_INFO = '"CFBundleIdentifier"="com.stablyai.orca"\n"LSDisplayName"="Orca"\n'
const OTHER_INFO = '"CFBundleIdentifier"="com.example.editor"\n"LSDisplayName"="Editor"\n'

function fakeRun(out: { hid?: string; root?: string; front?: string; info?: string; fail?: boolean }): RunCommandFn {
  return async (file, args) => {
    if (out.fail) throw new Error('boom')
    if (file === 'ioreg' && args.includes('IOHIDSystem')) return out.hid ?? HID
    if (file === 'ioreg') return out.root ?? '+-o Root  <class IORegistryEntry>\n'
    if (file === 'lsappinfo' && args[0] === 'front') return out.front ?? 'ASN:0x0-0x1234:\n'
    return out.info ?? ORCA_INFO
  }
}

describe('presence parsing', () => {
  test('parses idle seconds, lock state and the Orca app', () => {
    assert.equal(parseHidIdleSeconds(HID), 2.326)
    assert.equal(parseHidIdleSeconds('nothing'), null)
    assert.equal(parseScreenLocked('"CGSSessionScreenIsLocked"=Yes'), true)
    assert.equal(parseScreenLocked('"CGSSessionOnConsoleKey"=Yes'), false)
    assert.equal(isOrcaAppInfo(ORCA_INFO), true)
    assert.equal(isOrcaAppInfo(OTHER_INFO), false)
  })
})

describe('createPresenceProbe', () => {
  test('present only when Orca is frontmost and input is recent', async () => {
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({}) })(300)).status, 'present')
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ info: OTHER_INFO }) })(300)).status, 'away')
    const idle = '"HIDIdleTime" = 400000000000'
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ hid: idle }) })(300)).status, 'away')
  })

  test('locked screen, other platforms and failures are not present', async () => {
    const locked = fakeRun({ root: '"CGSSessionScreenIsLocked"=Yes' })
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: locked })(300)).status, 'locked')
    assert.equal((await createPresenceProbe({ platform: 'linux', run: fakeRun({}) })(300)).status, 'unknown')
    assert.equal((await createPresenceProbe({ platform: 'darwin', run: fakeRun({ fail: true }) })(300)).status, 'unknown')
  })
})
