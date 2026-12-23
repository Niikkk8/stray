// A friend changes their code: everything filed under the old one goes along, and nothing ends up with
// somebody else. And the Messages window when the friend on show leaves.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NO_CHAT, keepOpen } from '../src/friends/chat'
import { ChatLog } from '../src/friends/chatLog'
import { followCodes, noteMoves, serverOf } from '../src/friends/codes'
import { DEFAULTS, moveCodes, redactSettings, validateSettings } from '../src/settings/schema'
import type { ChatIn } from '../src/friends/transport'

const X = 'sonic-camel-33'
const Y = 'otter-comet-42'
const Z = 'hush-pizza-23'
const UID = '0b6c3f9e-1d2a-4c5b-8e7f-9a0b1c2d3e4f'
const row = (id: number, code: string, kind = 'friend', uid = UID) => ({ id, uid, kind, code })
const from = (code: string, id: number, text: string, at = 1000): ChatIn => ({ id, code, text, about: null, at })

test('a new code is recognised by the friendship, not by the code', () => {
  const first = followCodes({}, 's', [row(7, X)])
  assert.deepEqual([first.known, first.moves.size], [{ 's:7': X }, 0])
  assert.equal(followCodes(first.known, 's', [row(7, X)]).known, first.known, 'nothing new, nothing to save')
  const moved = followCodes(first.known, 's', [row(7, Y), row(8, Z)])
  assert.deepEqual([moved.known, [...moved.moves]], [{ 's:7': Y, 's:8': Z }, [[X, Y]]])
  // an empty list (connecting, or the cat moved away) forgets nobody
  assert.equal(followCodes(moved.known, 's', []).known, moved.known)
  // people who only ask are not remembered
  assert.deepEqual(followCodes({}, 's', [row(1, X, 'incoming'), row(2, Y, 'outgoing')]).known, {})
})

test('a relay run by anybody cannot touch what is kept about friends on another server', () => {
  const hosted = { 's:7': X, 's:8': Z }
  const r = serverOf('relay', 'evil.example:8787')
  // made-up ids that look like friendship numbers, and codes that are none
  assert.equal(followCodes(hosted, r, [row(7, 'x', 'friend', '7'), row(8, Y, 'friend', 's:8')]).known, hosted)
  // a proper id, first with the code of a hosted friend and then with another, or the other way round
  const a = followCodes(hosted, r, [row(1, X)])
  assert.equal(followCodes(a.known, r, [row(1, Y)]).moves.size, 0)
  const b = followCodes(hosted, r, [row(1, Y)])
  assert.equal(followCodes(b.known, r, [row(1, Z)]).moves.size, 0)
})

test('a page that still has an old code means the same friend', () => {
  const now = new Map<string, string>()
  noteMoves(now, new Map([[X, Y]]))
  noteMoves(now, new Map([[Y, Z]]))
  assert.deepEqual(
    [...now],
    [
      [X, Z],
      [Y, Z]
    ]
  )
  noteMoves(now, new Map([[Z, X]]))
  assert.deepEqual([now.get(Y), now.get(X)], [X, undefined])
})

test('settings: visits switched off, a block and a report follow the friend to the new code', () => {
  const s = validateSettings({
    ...DEFAULTS,
    friendPrefs: { [X]: { allowVisits: false }, [Z]: { allowVisits: true } },
    blocked: [X],
    reports: [{ code: X, reason: 'spam', at: 1 }],
    loot: [{ item: 'fish', from: X, at: 1 }],
    knownCodes: { 's:7': X, [`r:127.0.0.1:8787:${UID}`]: Z, 7: X, junk: X, 's:9': 'junk' }
  })
  assert.deepEqual(s.knownCodes, { 's:7': X, [`r:127.0.0.1:8787:${UID}`]: Z })
  const m = moveCodes(s, new Map([[X, Y]]))
  assert.deepEqual(m.friendPrefs, { [Y]: { allowVisits: false }, [Z]: { allowVisits: true } })
  assert.deepEqual([m.blocked, m.reports[0]!.code, m.loot[0]!.from], [[Y], Y, Y])
  assert.equal(moveCodes(s, new Map()), s)
  assert.deepEqual(redactSettings(s).knownCodes, {}, 'no user id reaches a page')
})

test('messages follow too, also when one friend takes the code another one just left', () => {
  let saved: unknown = null
  const log = new ChatLog(null, (d) => (saved = structuredClone(d)))
  log.receive([from(X, 1, 'from x'), from(Y, 2, 'from y')])
  const mine = log.add(X, 'on its way', null, 2000)
  log.move(
    new Map([
      [X, Y],
      [Y, Z]
    ])
  )
  assert.deepEqual(
    [log.entries(Y).map((e) => e.text), log.entries(Z).map((e) => e.text), log.entries(X).length],
    [['from x', 'on its way'], ['from y'], 0]
  )
  assert.equal(log.unread(Y), 1)
  // the server's answer to what was sent before the move
  log.sent(mine.key, { status: 'sent', id: 9 })
  assert.equal(log.entries(Y)[1]!.state, 'waiting')
  assert.equal(new ChatLog(saved, () => undefined).entries(Y).length, 2)
})

test('Messages: when the open friend leaves, nobody takes their place', () => {
  const x = { id: 's:1', code: X, label: 'Bean', unread: 0 }
  const y = { id: 's:2', code: Y, label: 'Alma', unread: 3 }
  let open = keepOpen({ ...NO_CHAT, code: X }, [x, y], true)
  assert.deepEqual(open, { code: X, id: 's:1', name: 'Bean', gone: false })
  // connecting: an empty list says nothing about anybody
  assert.equal(keepOpen(open, [], false).code, X)
  open = keepOpen(open, [y], true)
  assert.deepEqual(open, { code: null, id: 's:1', name: 'Bean', gone: true })
  // picked from a sign, but they had left before: nothing of theirs was on show
  assert.equal(keepOpen({ ...NO_CHAT, code: X }, [y], true).id, null)
  // and it stays that way until the person picks
  assert.equal(keepOpen(open, [x, y], true).code, null)
  assert.equal(keepOpen({ ...NO_CHAT, code: Y }, [y], true).name, 'Alma')
  // a window just opened starts with whoever wrote
  assert.equal(keepOpen(NO_CHAT, [x, y], true).code, Y)
  assert.equal(keepOpen(NO_CHAT, [], true).code, null)
})
