import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, addFriend, addLoot, applyPatch, validateSettings, NAME_MAX, MAX_LOOT } from '../src/settings/schema'

test('garbage in, defaults out', () => {
  for (const raw of [null, undefined, 42, 'x', [], {}]) assert.deepEqual(validateSettings(raw), DEFAULTS)
})

test('each bad field falls back alone', () => {
  const s = validateSettings({
    catName: 'Mochi',
    coat: 'rainbow',
    accessory: 'crown',
    size: 'huge',
    wander: 'yes',
    sleepDelaySec: 5,
    mouseReact: false,
    friendCode: 'nope',
    localId: 'x',
    friends: [{ code: 'noodle-pickle-47', addedAt: 1 }, { code: 'bad' }, { code: 'noodle-pickle-47' }],
    loot: [
      // what 0.1.0's pretend friend left behind is dropped
      { item: 'coin', from: 'noodle-pickle-47', at: 2 },
      { item: 'coin', from: 'otter-comet-42', at: 3 },
      { item: 'wallet', from: 'noodle-pickle-47' }
    ]
  })
  assert.equal(s.catName, 'Mochi')
  assert.equal(s.coat, DEFAULTS.coat)
  assert.equal(s.accessory, 'crown')
  assert.equal(s.size, 'medium')
  assert.equal(s.wander, true)
  assert.equal(s.sleepDelaySec, 15)
  assert.equal(s.mouseReact, false)
  assert.equal(s.friendCode, null)
  assert.equal(s.localId, null)
  assert.equal(s.friends.length, 1)
  assert.equal(s.loot.length, 1)
  assert.equal(s.loot[0]!.from, 'otter-comet-42')
  // and an old "simulator" setting moves online
  assert.equal(validateSettings({ friendsSource: 'simulator' }).friendsSource, 'supabase')
})

test('names: trimmed, control chars stripped, max 20', () => {
  assert.equal(validateSettings({ catName: '  a\u0000b  ' }).catName, 'ab')
  assert.equal(validateSettings({ catName: 'x'.repeat(40) }).catName.length, NAME_MAX)
  assert.equal(validateSettings({ catName: '   ' }).catName, DEFAULTS.catName)
})

test('patch only touches allowed keys', () => {
  const s = applyPatch(
    { ...DEFAULTS, friendCode: 'biscuit-comet-23' },
    { coat: 'lilac', friendCode: 'otter-comet-99', friends: [{ code: 'otter-comet-98' }] }
  )
  assert.equal(s.coat, 'lilac')
  assert.equal(s.friendCode, 'biscuit-comet-23')
  assert.equal(s.friends.length, 0)
})

test('friends: normalise, no self, no duplicates', () => {
  const me = { ...DEFAULTS, friendCode: 'biscuit-comet-23' }
  const r = addFriend(me, 'Noodle  Pickle_47', 5)
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(r.code, 'noodle-pickle-47')
  assert.deepEqual(addFriend(r.settings, 'noodle-pickle-47', 6), { ok: false, reason: 'already' })
  assert.deepEqual(addFriend(me, ' BISCUIT comet 23 ', 6), { ok: false, reason: 'self' })
  assert.deepEqual(addFriend(me, '???', 6), { ok: false, reason: 'invalid' })
})

test('loot is capped', () => {
  let s = DEFAULTS
  for (let i = 0; i < MAX_LOOT + 10; i++) s = addLoot(s, 'coin', 'noodle-pickle-47', i)
  assert.equal(s.loot.length, MAX_LOOT)
  assert.equal(s.loot[0]!.at, 10)
})
