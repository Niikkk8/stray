import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseCodeArg,
  parseHit,
  parsePrefs,
  parseReport,
  parseRespond,
  parseSettingsPatch,
  parseWorldEvent
} from '../src/ipc/validate'
import {
  DEFAULTS,
  MAX_BLOCKED,
  MAX_REPORTS,
  NAME_MAX,
  allowsVisits,
  blockCode,
  redactSettings,
  reportCode,
  setAllowVisits,
  unblockCode,
  validateSettings,
  addFriend
} from '../src/settings/schema'

const CODE = 'otter-comet-42'

test('settings patch: valid patches pass, whole payload rejected on any unknown key, type or range', () => {
  assert.deepEqual(parseSettingsPatch({ coat: 'lilac', size: 'large', wander: false, sleepDelaySec: 90 }), {
    coat: 'lilac',
    size: 'large',
    wander: false,
    sleepDelaySec: 90
  })
  assert.deepEqual(parseSettingsPatch({ doNotDisturb: true }), { doNotDisturb: true })
  const bad: unknown[] = [
    null,
    undefined,
    5,
    'x',
    [],
    {},
    { coat: 'lilac', friendCode: CODE },
    { relayIdentity: { uid: 'a', token: 'b' } },
    { friends: [] },
    { blocked: [] },
    { loot: [] },
    { __proto__: { wander: true } },
    { constructor: 1 },
    { catName: 5 },
    { catName: 'a'.repeat(200) },
    { size: 'huge' },
    { size: '__proto__' },
    { wander: 'yes' },
    { sleepDelaySec: 5 },
    { sleepDelaySec: 99999 },
    { sleepDelaySec: NaN },
    { sleepDelaySec: '90' },
    { friendsSource: 'carrier-pigeon' },
    { relayAddress: 'evil.example' },
    { relayAddress: 'a'.repeat(400) + ':1' },
    { relayAddress: 'host:99999' },
    { coat: 'x'.repeat(40) },
    { doNotDisturb: 1 }
  ]
  for (const b of bad) assert.equal(parseSettingsPatch(b), null, JSON.stringify(b))
  // a class instance is not a plain object
  assert.equal(
    parseSettingsPatch(
      new (class P {
        wander = true
      })()
    ),
    null
  )
})

test('world events: exactly the five the session knows, with exact keys', () => {
  for (const ok of [
    { type: 'shooed' },
    { type: 'catAway' },
    { type: 'catHome', item: 'coin' },
    { type: 'catHome', item: null },
    { type: 'guestGone', carrying: 'sock' },
    { type: 'guestGone', carrying: null },
    { type: 'catSleep', asleep: true }
  ]) {
    assert.deepEqual(parseWorldEvent(ok), ok)
  }
  for (const bad of [
    null,
    1,
    'shooed',
    [],
    {},
    { type: 'quit' },
    { type: 'shooed', extra: 1 },
    { type: 'catHome', item: 'wallet' },
    { type: 'catHome' },
    { type: 'guestGone', carrying: {} },
    { type: 'catSleep', asleep: 'yes' },
    { type: '__proto__' }
  ]) {
    assert.equal(parseWorldEvent(bad), null, JSON.stringify(bad))
  }
})

test('other arguments: hit flag, codes, respond, prefs, report', () => {
  assert.equal(parseHit(true), true)
  assert.equal(parseHit(false), false)
  for (const b of [0, 1, 'true', null, undefined, {}]) assert.equal(parseHit(b), null)
  assert.equal(parseCodeArg(' Otter_Comet 42 '), CODE)
  for (const b of [5, null, '', 'x'.repeat(41), 'otter-comet', 'NAME-XXXX']) assert.equal(parseCodeArg(b), null)
  assert.deepEqual(parseRespond({ id: 3, action: 'block' }), { id: 3, action: 'block' })
  for (const b of [
    null,
    { id: 0, action: 'block' },
    { id: 1.5, action: 'block' },
    { id: 1, action: 'delete' },
    { id: 1, action: 'block', x: 1 },
    { id: '1', action: 'block' },
    { id: 2 ** 60, action: 'block' }
  ]) {
    assert.equal(parseRespond(b), null, JSON.stringify(b))
  }
  assert.deepEqual(parsePrefs({ code: CODE, allowVisits: false }), { code: CODE, allowVisits: false })
  for (const b of [
    { code: CODE },
    { code: 'bad', allowVisits: true },
    { code: CODE, allowVisits: 'no' },
    { code: CODE, allowVisits: true, x: 1 }
  ])
    assert.equal(parsePrefs(b), null)
  assert.deepEqual(parseReport({ code: CODE, reason: 'spam' }), { code: CODE, reason: 'spam' })
  // a report carries a fixed reason id, never free text
  for (const b of [
    { code: CODE, reason: 'he said something rude' },
    { code: CODE },
    { code: CODE, reason: 'spam', text: 'hi' }
  ])
    assert.equal(parseReport(b), null)
})

test('the pages never see the relay token', () => {
  const s = validateSettings({
    ...DEFAULTS,
    relayIdentity: { uid: '0b6c3f9e-1d2a-4c5b-8e7f-9a0b1c2d3e4f', token: 'abcdefghijklmnopqrstuv' }
  })
  assert.ok(s.relayIdentity)
  assert.equal(redactSettings(s).relayIdentity, null)
  assert.ok(!JSON.stringify(redactSettings(s)).includes('abcdefghijklmnopqrstuv'))
})

test('consent settings: per-friend visits default on, block removes the friend, report keeps a local note', () => {
  let s = validateSettings({ ...DEFAULTS, friends: [{ code: CODE, addedAt: 1 }] })
  assert.equal(allowsVisits(s, CODE), true)
  s = setAllowVisits(s, CODE, false)
  assert.equal(allowsVisits(s, CODE), false)
  s = reportCode(s, CODE, 'spam', 7)
  assert.deepEqual(s.blocked, [CODE])
  assert.deepEqual(s.friends, [])
  assert.deepEqual(s.reports, [{ code: CODE, reason: 'spam', at: 7 }])
  assert.deepEqual(addFriend(s, CODE, 8), { ok: false, reason: 'blocked' })
  s = unblockCode(s, CODE)
  assert.deepEqual(s.blocked, [])
  assert.equal(s.reports.length, 1, 'the note stays')
  // junk in a hand-edited file is dropped, lists are bounded
  const dirty = validateSettings({
    ...DEFAULTS,
    blocked: ['junk', CODE, CODE, 5],
    friendPrefs: { junk: { allowVisits: false }, [CODE]: { allowVisits: 'x' } },
    reports: [
      { code: 'x', reason: 'spam' },
      { code: CODE, reason: 'rude words', at: 1 },
      { code: CODE, reason: 'other', at: 2 }
    ]
  })
  assert.deepEqual(dirty.blocked, [CODE])
  assert.deepEqual(dirty.friendPrefs, { [CODE]: { allowVisits: true } })
  assert.deepEqual(dirty.reports, [{ code: CODE, reason: 'other', at: 2 }])
  assert.equal(blockCode(DEFAULTS, 'nope'), DEFAULTS)
  assert.ok(MAX_BLOCKED > 0 && MAX_REPORTS > 0 && NAME_MAX === 20)
})
