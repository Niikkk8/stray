// First run, invite links, quiet hours, connection wording and the cat's calm. Pure logic only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAT, catPet, catSleepNow, initialCat, stepCat, type CatEnv, type CatInput } from '../src/behaviour/cat'
import { NO_INPUT, applyCommand, initialWorld, stepWorld } from '../src/behaviour/world'
import { describeConnection, failureText, statusDot } from '../src/friends/connection'
import { INVITE_SCHEME, MAX_INVITE_LENGTH, inviteFromArgv, inviteLink, parseInviteUrl } from '../src/friends/invite'
import { parseInviteAnswer, parseNothing, parseReset, parseSettingsPatch } from '../src/ipc/validate'
import { SettingsStore } from '../src/main/store'
import { dndState, formatMinute, inQuietHours, parseTime, quietHides } from '../src/settings/quiet'
import { DEFAULTS, migrateSettings, resetCat, validateSettings } from '../src/settings/schema'
import { realAnims, seeded } from './helpers'

const CODE = 'otter-comet-42'
/** Local time on an arbitrary day. */
const at = (h: number, m = 0): Date => new Date(2026, 11, 18, h, m, 0)

// ---------- quiet hours ----------
test('quiet hours: a window inside one day', () => {
  const w = { enabled: true, start: 9 * 60, end: 17 * 60 }
  assert.equal(inQuietHours(w, at(8, 59)), false)
  assert.equal(inQuietHours(w, at(9, 0)), true)
  assert.equal(inQuietHours(w, at(16, 59)), true)
  assert.equal(inQuietHours(w, at(17, 0)), false, 'the end minute is outside')
})

test('quiet hours: a window that crosses midnight', () => {
  const w = { enabled: true, start: 22 * 60, end: 8 * 60 }
  for (const [h, m, want] of [
    [21, 59, false],
    [22, 0, true],
    [23, 59, true],
    [0, 0, true],
    [3, 30, true],
    [7, 59, true],
    [8, 0, false],
    [12, 0, false]
  ] as const) {
    assert.equal(inQuietHours(w, at(h, m)), want, `${h}:${m}`)
  }
})

test('quiet hours: off, or an empty window, is never quiet', () => {
  assert.equal(inQuietHours({ enabled: false, start: 0, end: 1000 }, at(5)), false)
  assert.equal(inQuietHours({ enabled: true, start: 600, end: 600 }, at(10)), false)
})

test('quiet hours: time text', () => {
  assert.equal(formatMinute(8 * 60), '08:00')
  assert.equal(formatMinute(22 * 60 + 5), '22:05')
  assert.equal(parseTime('08:00'), 480)
  assert.equal(parseTime('23:59'), 1439)
  for (const bad of ['24:00', '8:00', '08:60', '', 'noon', '08:00:00', null, 5])
    assert.equal(parseTime(bad), null, String(bad))
})

test('do not disturb: the switch wins, quiet hours name the end time, else off', () => {
  const quiet = { ...DEFAULTS, quietEnabled: true, quietStart: 22 * 60, quietEnd: 8 * 60 }
  assert.deepEqual(dndState(quiet, at(23)), { active: true, source: 'quiet', label: 'Do not disturb until 08:00' })
  assert.deepEqual(dndState(quiet, at(12)), { active: false, source: null, label: null })
  assert.deepEqual(dndState({ ...quiet, doNotDisturb: true }, at(12)), {
    active: true,
    source: 'manual',
    label: 'Do not disturb'
  })
  assert.deepEqual(dndState({ ...quiet, doNotDisturb: true }, at(23)), {
    active: true,
    source: 'manual',
    label: 'Do not disturb'
  })
})

test('quiet hours hide the cat only in hide mode, only inside the window', () => {
  const s = { ...DEFAULTS, quietEnabled: true, quietStart: 22 * 60, quietEnd: 8 * 60 }
  assert.equal(quietHides({ ...s, quietMode: 'hide' }, at(23)), true)
  assert.equal(quietHides({ ...s, quietMode: 'hide' }, at(12)), false)
  assert.equal(quietHides({ ...s, quietMode: 'sleep' }, at(23)), false)
})

test('quiet settings validate field by field and the patch refuses bad values', () => {
  const s = validateSettings({ quietEnabled: true, quietStart: 1500, quietEnd: 90.5, quietMode: 'vanish' })
  assert.equal(s.quietEnabled, true)
  assert.equal(s.quietStart, DEFAULTS.quietStart)
  assert.equal(s.quietEnd, DEFAULTS.quietEnd)
  assert.equal(s.quietMode, 'sleep')
  assert.deepEqual(parseSettingsPatch({ quietEnabled: true, quietStart: 0, quietEnd: 1439, quietMode: 'hide' }), {
    quietEnabled: true,
    quietStart: 0,
    quietEnd: 1439,
    quietMode: 'hide'
  })
  for (const bad of [
    { quietStart: 1440 },
    { quietStart: -1 },
    { quietEnd: 1.5 },
    { quietEnd: '480' },
    { quietMode: 'off' },
    { quietEnabled: 1 },
    { introDone: false }
  ]) {
    assert.equal(parseSettingsPatch(bad), null, JSON.stringify(bad))
  }
})

// ---------- first run flag and migration ----------
test('settings written before the intro existed do not show it; a new install does', () => {
  assert.equal(validateSettings(migrateSettings({ catName: 'Mochi' })).introDone, true)
  assert.equal(validateSettings(migrateSettings({})).introDone, false)
  assert.equal(validateSettings(migrateSettings(undefined)).introDone, false)
  assert.equal(
    validateSettings(migrateSettings({ catName: 'Mochi', introDone: false })).introDone,
    false,
    'an explicit false stays'
  )
  assert.equal(validateSettings({ introDone: 'yes' }).introDone, false, 'garbage falls back to the default')
})

test('the store migrates an old file, creates a new install without the flag, and deletes everything on reset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stray-ux-'))
  try {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ version: 1, catName: 'Mochi', friendCode: CODE }))
    const old = new SettingsStore(dir, () => undefined)
    assert.equal(old.get().introDone, true)
    assert.equal(old.get().catName, 'Mochi')
    assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).introDone, true)

    const fresh = mkdtempSync(join(tmpdir(), 'stray-ux-'))
    try {
      const s = new SettingsStore(fresh, () => undefined)
      assert.equal(s.get().introDone, false)
      s.save({
        ...s.get(),
        catName: 'Pip',
        introDone: true,
        relayIdentity: { uid: '0b6c3f9e-1d2a-4c5b-8e7f-9a0b1c2d3e4f', token: 'abcdefghijklmnopqrstuv' }
      })
      const codeBefore = s.get().friendCode
      const after = s.reset()
      assert.equal(after.introDone, false)
      assert.equal(after.catName, DEFAULTS.catName)
      assert.equal(after.relayIdentity, null)
      assert.notEqual(after.friendCode, codeBefore, 'a new friend code')
      assert.ok(
        !readFileSync(join(fresh, 'settings.json'), 'utf8').includes('abcdefghijklmnopqrstuv'),
        'the identity is gone from the file'
      )
    } finally {
      rmSync(fresh, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reset my cat changes the look only', () => {
  const s = validateSettings({
    catName: 'Mochi',
    coat: 'lilac',
    accessory: 'crown',
    size: 'large',
    wander: false,
    friends: [{ code: CODE, addedAt: 1 }]
  })
  const r = resetCat(s)
  assert.deepEqual(
    [r.catName, r.coat, r.accessory, r.size],
    [DEFAULTS.catName, DEFAULTS.coat, DEFAULTS.accessory, DEFAULTS.size]
  )
  assert.equal(r.wander, false)
  assert.equal(r.friends.length, 1)
})

// ---------- invite links ----------
test('invite links: the one accepted shape', () => {
  assert.equal(parseInviteUrl(`stray://add/${CODE}`), CODE)
  assert.equal(parseInviteUrl(`stray://add/${CODE}/`), CODE, 'a browser may add one slash')
  assert.equal(inviteLink(CODE), `${INVITE_SCHEME}://add/${CODE}`)
  assert.equal(parseInviteUrl(inviteLink(CODE)), CODE, 'a link we make is a link we accept')
})

test('invite links: hostile input is refused, whole', () => {
  const hostile: unknown[] = [
    `stray://add/${'a'.repeat(5000)}`,
    `stray://add/${CODE}${'/x'.repeat(100)}`,
    'x'.repeat(MAX_INVITE_LENGTH + 1),
    `http://add/${CODE}`,
    `https://stray/add/${CODE}`,
    `file:///C:/add/${CODE}`,
    `javascript:stray://add/${CODE}`,
    `strayx://add/${CODE}`,
    `stray:add/${CODE}`,
    `stray://remove/${CODE}`,
    `stray://add`,
    'stray://add/',
    `stray://add//${CODE}`,
    `stray://add/${CODE}/extra`,
    `stray://add/${CODE}//`,
    `stray://add/${CODE}/../x`,
    `stray://add/${CODE}?x=1`,
    `stray://add/${CODE}#x`,
    `stray://user@add/${CODE}`,
    `stray://add@evil/${CODE}`,
    `stray://evil/add/${CODE}`,
    'stray://add/OTTER-COMET-42',
    'STRAY://add/otter-comet-42',
    'stray://ADD/otter-comet-42',
    'stray://add/Otter-comet-42',
    'stray://add/otter comet 42',
    'stray://add/otter-comet-42 ',
    ' stray://add/otter-comet-42',
    'stray://add/otter-comet- 42',
    'stray://add/otter%20comet%2042',
    'stray://add/otter-comet-42%0d%0a',
    'stray://add/otter-comet-42%00',
    'stray://add/%6fter-comet-42',
    'stray://add/otter-comet-42\n',
    'stray://add/otter-comet-42\u0000',
    'stray://add/otter-comet-4',
    'stray://add/otter-comet-420',
    'stray://add/otter-comet',
    'stray://add/otter-comet-ab',
    'stray://add/zzzzzz-yyyyyy-11',
    'stray://add/otter\u2011comet-42',
    'stray://add/otter-comet-4\u0662',
    null,
    undefined,
    42,
    {},
    [],
    ['stray://add/otter-comet-42'],
    true
  ]
  for (const h of hostile) assert.equal(parseInviteUrl(h), null, JSON.stringify(h)?.slice(0, 80))
})

test('invite links in a command line: found among the first arguments, other schemes ignored', () => {
  assert.equal(inviteFromArgv(['C:\\Stray\\Stray.exe', `stray://add/${CODE}`]), CODE)
  assert.equal(inviteFromArgv(['Stray.exe', '--hidden-start']), null)
  assert.equal(inviteFromArgv(['Stray.exe', 'https://evil.example/', 'stray://remove/x']), null)
  assert.equal(inviteFromArgv(['Stray.exe', 'stray://add/otter-comet-42/../../x']), null)
  assert.equal(
    inviteFromArgv([...Array(20).fill('x'), `stray://add/${CODE}`]),
    null,
    'only the first few arguments are looked at'
  )
  assert.equal(inviteFromArgv(Array(5000).fill('x')), null)
  assert.equal(inviteFromArgv([]), null)
})

test('the invite answer, reset and no-payload channels are strict', () => {
  assert.deepEqual(parseInviteAnswer({ add: true }), { add: true })
  assert.deepEqual(parseInviteAnswer({ add: false }), { add: false })
  for (const bad of [null, undefined, true, {}, { add: 'yes' }, { add: 1 }, { add: true, code: CODE }, [], 'add'])
    assert.equal(parseInviteAnswer(bad), null, JSON.stringify(bad))
  assert.deepEqual(parseReset({ what: 'cat', confirmed: true }), { what: 'cat', confirmed: true })
  assert.deepEqual(parseReset({ what: 'all', confirmed: true }), { what: 'all', confirmed: true })
  for (const bad of [
    null,
    {},
    { what: 'all' },
    { what: 'all', confirmed: false },
    { what: 'all', confirmed: 'true' },
    { what: 'friends', confirmed: true },
    { what: 'all', confirmed: true, x: 1 },
    'all'
  ]) {
    assert.equal(parseReset(bad), null, JSON.stringify(bad))
  }
  assert.equal(parseNothing(undefined), true)
  for (const bad of [null, 0, '', {}, [], false]) assert.equal(parseNothing(bad), null, JSON.stringify(bad))
})

// ---------- connection wording ----------
test('connection states: plain words, no raw errors, the cat carries on when offline', () => {
  const raw = 'connect ECONNREFUSED 127.0.0.1:8787 at TCPConnectWrap.afterConnect (node:net:1555:16)'
  const views = [
    describeConnection('supabase', { state: 'idle' }),
    describeConnection('relay', { state: 'idle' }),
    describeConnection('relay', { state: 'connecting', attempt: 2 }),
    describeConnection('relay', { state: 'connected', code: CODE }),
    describeConnection('relay', { state: 'reconnecting', inMs: 30_000, reason: raw, attempt: 3 }),
    describeConnection('relay', { state: 'failed', reason: raw }),
    describeConnection('relay', {
      state: 'failed',
      reason: 'bad_token: the relay does not know this cat. Reset the relay identity in settings.json to start over.'
    })
  ]
  assert.deepEqual(
    views.map((v) => v.kind),
    ['offline', 'offline', 'connecting', 'connected', 'reconnecting', 'failed', 'failed']
  )
  for (const v of views) {
    const text = `${v.title} ${v.detail}`
    assert.ok(!/ECONN|node:|TCPConnect|at \w+\.|bad_token|settings\.json|Error|undefined|\[object/.test(text), text)
    assert.ok(v.title.length > 0 && v.detail.length > 0)
  }
  assert.match(views[1]!.detail, /cat keeps doing its own thing/)
  assert.match(views[4]!.detail, /cat keeps doing its own thing/)
  assert.equal(views[5]!.detail, failureText('anything else'))
  assert.match(views[5]!.detail, /Cannot reach/)
  assert.match(views[6]!.detail, /did not accept/)
})

test('reconnect countdown counts down and never shows zero or a negative number', () => {
  const st = { state: 'reconnecting', inMs: 30_000, reason: 'x', attempt: 1 } as const
  assert.equal(describeConnection('relay', st, 0).title, 'Reconnecting in 30 s')
  assert.equal(describeConnection('relay', st, 12_400).title, 'Reconnecting in 18 s')
  assert.equal(describeConnection('relay', st, 29_999).title, 'Reconnecting in 1 s')
  assert.equal(describeConnection('relay', st, 30_000).title, 'Reconnecting now')
  assert.equal(describeConnection('relay', st, 99_000).title, 'Reconnecting now')
  assert.notEqual(statusDot('connected'), statusDot('offline'))
})

// ---------- the cat does not nag ----------
const anims = realAnims()
const env = (): CatEnv => ({
  width: 1920,
  size: 144,
  anims,
  rnd: seeded(3),
  settings: { wander: false, sleepDelayMs: 600_000, mouseReact: true }
})
const NEAR_MOVING: CatInput = { cursor: { x: 1920 * 0.7 + 72, y: 40 }, cursorMoved: true, click: false }

test('after staring the cat ignores the pointer for a while, then reacts again', () => {
  const e = env()
  let s = initialCat(e)
  s = stepCat(s, NEAR_MOVING, e, 50).state
  assert.equal(s.mode, 'stare')
  // the pointer goes away: the cat stops staring and is calm
  const far: CatInput = { cursor: { x: 0, y: 900 }, cursorMoved: false, click: false }
  for (let t = 0; t < CAT.stareLingerMs + 200; t += 50) s = stepCat(s, far, e, 50).state
  assert.equal(s.mode, 'sit')
  assert.ok(s.calmMs > 0)
  // movement right next to it does not make it stare again straight away
  s = stepCat({ ...s, pauseMs: 60_000 }, NEAR_MOVING, e, 50).state
  assert.notEqual(s.mode, 'stare', 'no nagging')
  // once the calm period is over it does
  let waited = 0
  while (s.calmMs > 0 && waited < 60_000) {
    s = stepCat({ ...s, pauseMs: 60_000 }, far, e, 50).state
    waited += 50
  }
  assert.ok(waited >= CAT.calmMs - 1000 && waited <= CAT.calmMs + 200, `calm lasted ${waited} ms`)
  s = stepCat({ ...s, pauseMs: 60_000 }, NEAR_MOVING, e, 50).state
  assert.equal(s.mode, 'stare')
})

test('a click still swipes at once, and a sleeping cat still wakes to the pointer', () => {
  const e = env()
  const clicked = stepCat({ ...initialCat(e), calmMs: CAT.calmMs }, { ...NEAR_MOVING, click: true }, e, 50)
  assert.equal(clicked.state.mode, 'swipe')
  const asleep = stepCat({ ...catSleepNow(initialCat(e)), calmMs: CAT.calmMs }, NEAR_MOVING, e, 50)
  assert.equal(asleep.state.mode, 'stare')
})

test('pet wakes and calms the cat; sleep now sends a free cat to sleep and leaves a busy one alone', () => {
  const e = env()
  const sleeping = catSleepNow(initialCat(e))
  assert.equal(sleeping.mode, 'sleep')
  const petted = catPet(sleeping)
  assert.equal(petted.mode, 'sit')
  assert.equal(petted.calmMs, CAT.calmMs)
  const away = { ...initialCat(e), mode: 'away' as const }
  assert.equal(catSleepNow(away), away)
  assert.equal(catPet(away), away)
  const leaving = { ...initialCat(e), mode: 'leave' as const }
  assert.equal(catSleepNow(leaving), leaving)
})

test('main hears that the cat is awake again when a command wakes it, not only when it wakes by itself', () => {
  const e = env()
  let w = applyCommand(initialWorld(e), { type: 'catSleep' }, e)
  const slept = stepWorld(w, NO_INPUT, e, 50)
  assert.deepEqual(slept.events, [{ type: 'catSleep', asleep: true }])
  w = applyCommand(slept.state, { type: 'catCome', x: 10 }, e)
  assert.deepEqual(stepWorld(w, NO_INPUT, e, 50).events, [{ type: 'catSleep', asleep: false }])
})

test('an invite link is still found behind the switches Electron adds to a second start', () => {
  const argv = ['Stray.exe', ...Array(11).fill('--some-switch'), `stray://add/${CODE}`]
  assert.equal(inviteFromArgv(argv), CODE)
})
