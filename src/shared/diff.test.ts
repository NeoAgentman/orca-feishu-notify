import { assert, describe, test } from 'orca/testing'
import { diffHunks, diffLines } from './diff'

describe('line diff', () => {
  test('marks removed and added lines around unchanged ones', () => {
    assert.deepEqual(diffLines('a\nb\nc\n', 'a\nB\nc\nd\n'), [
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' }
    ])
    assert.deepEqual(diffLines('x\r\ny\r\n', 'x\ny\n').map((l) => l.kind), ['same', 'same'])
    assert.deepEqual(diffLines('', 'n\n'), [{ kind: 'added', text: 'n' }])
  })

  test('keeps a little context and counts the hidden lines', () => {
    const before = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].join('\n')
    const after = ['1', '2', '3', '4', 'five', '6', '7', '8', '9'].join('\n')
    const hunks = diffHunks(diffLines(before, after), 1)
    assert.equal(hunks.length, 1)
    assert.equal(hunks[0]?.skipped, 3)
    assert.deepEqual(hunks[0]?.lines.map((l) => l.text), ['4', '5', 'five', '6'])
    assert.deepEqual(diffHunks(diffLines('same\n', 'same\n')), [])
  })
})
