import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SIGNS, REPLIES, parseVisitMessage, type ReplyId, type SignId } from '@stray/protocol'
import {
  applyCommand,
  initialWorld,
  stepWorld,
  NO_INPUT,
  type WorldEnv,
  type WorldEvent,
  type WorldInput,
  type WorldState
} from '../src/behaviour/world'
import { COURIER_WAIT_MS, REMINDER_BUTTONS } from '../src/behaviour/notes'
import { FriendsSession, type Consent } from '../src/friends/session'
import { LocalSimulator, SIM_REPLY_MS, fakeFriend } from '../src/friends/simulator'
import { answerReminder, nextDue, parseReminders, withReminder, type Reminder } from '../src/settings/reminders'
import { applyPatch, DEFAULTS, validateSettings } from '../src/settings/schema'
import { parseSettingsPatch, parseWorldEvent } from '../src/ipc/validate'
import { FakeClock, realAnims, seeded } from './helpers'

const FRIEND = 'noodle-pickle-47'
const anims = realAnims()
const env: WorldEnv = {
  width: 1920,
  size: 144,
  anims,
  rnd: seeded(3),
  settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true }
}
const LOOK = { name: 'Noodle', coat: 'black' as const, accessory: 'none' as const }

function run(w: WorldState, ms: number, first: Partial<WorldInput> = {}) {
  const events: WorldEvent[] = []
  for (let t = 0; t < ms; t += 50) {
    const r = stepWorld(w, t === 0 ? { ...NO_INPUT, ...first } : NO_INPUT, env, 50)
    w = r.state
    events.push(...r.events)
  }
  return { w, events }
}

test('a sign walks in, waits, and one tap answers it and sends the courier home', () => {
  let w = applyCommand(initialWorld(env), { type: 'signArrive', id: 's1', sign: 'break', look: LOOK, write: true }, env)
  w = run(w, 20_000).w
  assert.equal(w.courier?.phase, 'hold')
  const answered = run(w, 50, { clickSign: { owner: 'courier', key: 'yes' } })
  assert.deepEqual(answered.events, [{ type: 'signReply', id: 's1', reply: 'yes' }])
  assert.equal(run(answered.w, 30_000).w.courier, null)
})

test('an ignored sign leaves by itself', () => {
  const w = applyCommand(initialWorld(env), { type: 'signArrive', id: 's1', sign: 'gg', look: LOOK, write: true }, env)
  const out = run(w, COURIER_WAIT_MS + 40_000)
  assert.equal(out.w.courier, null)
  assert.deepEqual(out.events, [])
})

test('a reminder keeps the cat in the middle until it is answered', () => {
  const sign = { id: 'water', title: 'drink water', sub: '', buttons: REMINDER_BUTTONS, ms: null }
  let w = applyCommand(initialWorld(env), { type: 'homeSign', sign }, env)
  w = run(w, 40_000).w
  assert.equal(w.homeSign?.id, 'water')
  assert.equal(w.cat.mode, 'sit')
  assert.ok(Math.abs(w.cat.x + env.size / 2 - env.width / 2) < 2, `cat at ${w.cat.x}`)
  const done = run(w, 50, { clickSign: { owner: 'home', key: 'snooze' } })
  assert.deepEqual(done.events, [{ type: 'reminder', id: 'water', action: 'snooze' }])
  assert.equal(done.w.homeSign, null)
})

test('you can call the cat, step it, sit it and drag it, and it stays on the screen', () => {
  let w = applyCommand(initialWorld(env), { type: 'catCome', x: 10 }, env)
  w = run(w, 30_000).w
  assert.ok(Math.abs(w.cat.x + env.size / 2 - 192) < 2, `came to ${w.cat.x}`)
  const before = w.cat.x
  w = run(applyCommand(w, { type: 'catStep', dir: 'right' }, env), 10_000).w
  assert.ok(w.cat.x > before)
  w = applyCommand(w, { type: 'catDrag', x: 99_999 }, env)
  assert.equal(w.cat.x, env.width - env.size)
  w = applyCommand(w, { type: 'catSit' }, env)
  assert.equal(w.cat.mode, 'sit')
})

function session(consent: Partial<Consent> = {}) {
  const clock = new FakeClock()
  const sim = new LocalSimulator(clock, { rnd: seeded(5), shooChance: 0 })
  const me = {
    userId: '11111111-2222-4333-8444-555555555555',
    code: 'biscuit-comet-23',
    name: 'Biscuit',
    person: '',
    appearance: fakeFriend('biscuit-comet-23').appearance
  }
  const commands: string[] = []
  const replies: ReplyId[] = []
  const written: [string, SignId][] = []
  const s = new FriendsSession({
    transport: sim,
    clock,
    rnd: seeded(1),
    me: () => me,
    isFriend: (c) => c === FRIEND,
    consent: () => ({ doNotDisturb: false, blocked: new Set(), noVisits: new Set(), ...consent }),
    flags: () => ({ paused: false, hidden: false }),
    world: (cmd) => commands.push(cmd.type),
    tell: () => undefined,
    nameOf: (c) => c,
    tagOf: (_, cat) => cat,
    canWrite: () => true,
    onWrite: (c, about) => written.push([c, about]),
    notify: () => undefined,
    log: () => undefined,
    onLoot: () => undefined,
    onReply: (_c, r) => replies.push(r)
  })
  s.start()
  void sim.connect(me)
  return { s, sim, clock, commands, replies, written }
}

test('signs go to friends only, and only the friend asked can answer', () => {
  const h = session()
  assert.equal(h.s.sendSign('otter-comet-42', 'break'), 'unknown')
  assert.equal(h.s.sendSign(FRIEND, 'break'), 'sent')
  const id = h.sim.received[0]!.msg.visitId
  h.sim.injectRaw('otter-comet-42', 'reply', { visitId: id, reply: 'yes' })
  assert.deepEqual(h.replies, [])
  h.clock.advance(SIM_REPLY_MS)
  assert.equal(h.replies.length, 1)
  assert.ok((REPLIES as readonly string[]).includes(h.replies[0]!))
})

test('an incoming sign reaches the screen and its answer goes back; do not disturb stops it', () => {
  const h = session()
  assert.ok(h.sim.startIncomingSign(FRIEND))
  assert.deepEqual(h.commands, ['signArrive'])
  const quiet = session({ doNotDisturb: true })
  quiet.sim.startIncomingSign(FRIEND)
  assert.deepEqual(quiet.commands, [])
})

test('a sign can be answered in your own words, once, and only if it is on screen', () => {
  let w = applyCommand(initialWorld(env), { type: 'signArrive', id: 's1', sign: 'lunch', look: LOOK, write: true }, env)
  assert.ok(w.courier?.card.buttons.some((b) => b.key === 'write'))
  w = run(w, 20_000).w
  const r = run(w, 50, { clickSign: { owner: 'courier', key: 'write' } })
  assert.deepEqual(r.events, [{ type: 'signWrite', id: 's1' }])
  // no chat on that server, no button
  const old = applyCommand(
    initialWorld(env),
    { type: 'signArrive', id: 's', sign: 'lunch', look: LOOK, write: false },
    env
  )
  assert.ok(!old.courier?.card.buttons.some((b) => b.key === 'write'))

  const h = session()
  h.sim.injectRaw(FRIEND, 'sign', {
    visitId: 'a1',
    sign: 'lunch',
    name: 'N',
    appearance: fakeFriend(FRIEND).appearance
  })
  h.s.onWorldEvent({ type: 'signWrite', id: 'never-seen' })
  h.s.onWorldEvent({ type: 'signWrite', id: 'a1' })
  h.s.onWorldEvent({ type: 'signWrite', id: 'a1' })
  assert.deepEqual(h.written, [[FRIEND, 'lunch']])
})

test("a friend's message walks in, a newer one replaces it, and it never pushes a sign away", () => {
  const note = (text: string) => ({ type: 'noteArrive' as const, id: 'note:x', text, look: LOOK })
  let w = applyCommand(initialWorld(env), note('one'), env)
  w = run(w, 20_000).w
  const x = w.courier!.x
  w = applyCommand(w, note('two'), env)
  assert.equal(w.courier?.card.title, 'two')
  assert.equal(w.courier?.x, x, 'the cat that is here stays here')
  assert.deepEqual(run(w, 50, { clickSign: { owner: 'courier', key: 'open' } }).events, [
    { type: 'note', id: 'note:x', action: 'open' }
  ])
  const sign = applyCommand(w, { type: 'signArrive', id: 's1', sign: 'gg', look: LOOK, write: true }, env)
  assert.equal(applyCommand(sign, note('three'), env).courier?.card.kind, 'sign')
})

test('a sign carries fixed ids only', () => {
  const appearance = fakeFriend(FRIEND).appearance
  const base = { visitId: 'a1', sign: SIGNS[0], name: 'Noodle', appearance }
  assert.ok(parseVisitMessage('sign', base))
  assert.equal(parseVisitMessage('sign', { ...base, sign: 'come to my site' }), null)
  assert.equal(parseVisitMessage('sign', { ...base, text: 'hello' }), null)
  assert.equal(parseVisitMessage('reply', { visitId: 'a1', reply: 'maybe' }), null)
  assert.equal(parseWorldEvent({ type: 'signReply', id: 'a1', reply: 'free text' }), null)
})

test('reminders repeat, snooze, end, and bad ones are refused', () => {
  const list: Reminder[] = [
    { id: 'water', text: 'drink water', everyMin: 60, due: 100 },
    { id: 'once', text: 'call mum', everyMin: 0, due: 50 }
  ]
  assert.equal(nextDue(list, 200)?.id, 'once')
  assert.equal(nextDue(list, 10), null)
  assert.deepEqual(
    answerReminder(list, 'once', 'done', 1000).map((r) => r.id),
    ['water']
  )
  assert.equal(answerReminder(list, 'water', 'done', 1000)[0]?.due, 1000 + 3_600_000)
  assert.equal(answerReminder(list, 'water', 'snooze', 1000)[0]?.due, 1000 + 600_000)
  assert.equal(
    parseReminders([
      { id: 'x', text: ' ', everyMin: 60, due: 1 },
      { id: 'y', text: 'ok', everyMin: 1, due: 1 }
    ]).length,
    0
  )
  assert.equal(withReminder(list, { ...list[0]!, everyMin: 30 }).length, 2)
})

test('settings keep reminders and the hotkey switch, and refuse junk from a page', () => {
  assert.deepEqual(validateSettings({}).reminders, [])
  assert.equal(validateSettings({}).hotkeys, false)
  const r = { id: 'water', text: 'drink water', everyMin: 60, due: 5 }
  assert.deepEqual(applyPatch(DEFAULTS, { reminders: [r], hotkeys: true }).reminders, [r])
  assert.ok(parseSettingsPatch({ reminders: [r] }))
  assert.equal(parseSettingsPatch({ reminders: [{ ...r, everyMin: 1 }] }), null)
  assert.equal(parseSettingsPatch({ reminders: 'water' }), null)
})
