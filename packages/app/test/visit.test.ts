import { test } from 'node:test'
import assert from 'node:assert/strict'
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
import { FriendsSession, RECEIVE_LIMITS, type Consent } from '../src/friends/session'
import { LocalSimulator, SIM_GUEST_SCRIPT, fakeFriend, type SimOptions } from '../src/friends/simulator'
import { MAX_MESS_PER_VISIT, MAX_STEALS_PER_VISIT, VISIT_MS, itemsForVisit, type ItemId } from '@stray/protocol'
import { DEFAULTS, FRIENDS_ONLY, PATCH_KEYS, allowsVisits } from '../src/settings/schema'
import { WORDS } from '@stray/protocol'
import { SupabaseTransport } from '../src/friends/supabase'
import { FakeClock, realAnims, seeded } from './helpers'

// The simulator's visit id (and so the items) depends on this code; the shoo test needs the guest to
// pick its item up before the scripted visit_end at 17 s, which holds for this one.
const FRIEND = 'noodle-pickle-47'
const anims = realAnims()

function harness(opts: Partial<SimOptions> = {}, flags = { paused: false, hidden: false }, friends = [FRIEND]) {
  const clock = new FakeClock()
  const rnd = seeded(11)
  const env: WorldEnv = {
    width: 1920,
    size: 144,
    anims,
    rnd,
    settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true }
  }
  const sim = new LocalSimulator(clock, { rnd: seeded(5), shooChance: 0, ...opts })
  const h = {
    clock,
    env,
    sim,
    world: initialWorld(env) as WorldState,
    events: [] as WorldEvent[],
    notes: [] as string[],
    logs: [] as string[],
    loot: [] as ItemId[],
    consent: { doNotDisturb: false, blocked: new Set<string>(), noVisits: new Set<string>() } as Consent,
    maxFallen: 0,
    paws: 0,
    session: null as unknown as FriendsSession,
    tick(ms: number, input: WorldInput = NO_INPUT) {
      for (let t = 0; t < ms; t += 50) {
        clock.advance(50)
        const r = stepWorld(h.world, t === 0 ? input : NO_INPUT, env, 50)
        h.world = r.state
        h.maxFallen = Math.max(h.maxFallen, h.world.items.filter((i) => i.phase === 'fallen').length)
        h.paws = Math.max(h.paws, h.world.effects.filter((e) => e.kind === 'paw').length)
        for (const ev of r.events) {
          h.events.push(ev)
          h.session.onWorldEvent(ev)
        }
      }
    }
  }
  const me = {
    userId: '11111111-2222-4333-8444-555555555555',
    code: 'biscuit-comet-23',
    name: 'Biscuit',
    person: '',
    appearance: fakeFriend('biscuit-comet-23').appearance
  }
  h.session = new FriendsSession({
    transport: sim,
    clock,
    rnd,
    me: () => me,
    isFriend: (c) => friends.includes(c),
    consent: () => h.consent,
    flags: () => flags,
    world: (cmd) => {
      h.world = applyCommand(h.world, cmd, env)
    },
    tell: (n) => h.notes.push(n),
    nameOf: (c) => c,
    tagOf: (_, cat) => cat,
    canWrite: () => true,
    onWrite: () => undefined,
    notify: (n) => h.notes.push(n),
    log: (l) => h.logs.push(l),
    onLoot: (i) => h.loot.push(i),
    onReply: () => undefined
  })
  h.session.start()
  void sim.connect(me)
  return h
}

test('a friend visits: items appear, paw prints, a knock, a theft, and the cat leaves with it', () => {
  const h = harness()
  const visitId = h.sim.startIncomingVisit(FRIEND)!
  const planned = itemsForVisit(visitId)
  assert.ok(h.world.visitor, 'visitor spawned')
  assert.equal(h.world.items.length, planned.length)
  assert.deepEqual(
    h.world.items.map((i) => i.item),
    planned
  )
  assert.equal(h.sim.received[0]?.msg.type, 'visit_ok')
  h.tick(SIM_GUEST_SCRIPT.endAt + 20_000)
  assert.ok(h.paws > 0, 'paw prints left')
  assert.ok(h.maxFallen >= 1, 'something was knocked over')
  const gone = h.events.find((e) => e.type === 'guestGone')
  assert.deepEqual(gone, { type: 'guestGone', carrying: planned[planned.length - 1] })
  assert.equal(h.world.visitor, null)
  assert.ok(!h.world.items.some((i) => i.item === planned[planned.length - 1]), 'the stolen item is gone')
  assert.equal(h.session.hosting, null)
  assert.equal(h.session.dropped, 0)
})

test('shooing the thief: it drops the item (which stays), bolts, the host gets a heart', () => {
  const h = harness()
  const visitId = h.sim.startIncomingVisit(FRIEND)!
  const stolen = itemsForVisit(visitId).at(-1)!
  let guard = 0
  while (!h.world.visitor?.carrying && guard++ < 1000) h.tick(50)
  assert.ok(h.world.visitor?.carrying, 'visitor picked the item up')
  h.tick(50, { ...NO_INPUT, clickVisitor: true })
  assert.ok(h.events.some((e) => e.type === 'shooed'))
  assert.ok(h.world.effects.some((e) => e.kind === 'heart'))
  assert.ok(h.world.effects.some((e) => e.kind === 'exclaim'))
  assert.ok(h.sim.received.some((r) => r.msg.type === 'shoo'))
  h.tick(15_000)
  const gone = h.events.find((e) => e.type === 'guestGone')
  assert.deepEqual(gone, { type: 'guestGone', carrying: null })
  const left = h.world.items.find((i) => i.item === stolen)
  assert.ok(left && left.phase === 'stand', 'dropped item stays on the floor')
  assert.equal(h.session.hosting, null, 'guest sent visit_end after the shoo')
})

test('your cat visits a friend and comes home with loot', () => {
  const h = harness()
  assert.equal(h.session.visitFriend(FRIEND), 'sent')
  h.tick(30_000)
  const types = h.events.map((e) => e.type)
  assert.ok(types.includes('catAway') && types.includes('catHome'))
  assert.equal(h.loot.length, 1)
  assert.ok(h.world.items.some((i) => i.owner === 'loot' && i.item === h.loot[0]))
  assert.ok(h.sim.received.some((r) => r.msg.type === 'steal'))
  assert.ok(h.sim.received.some((r) => r.msg.type === 'visit_end'))
  assert.equal(h.session.away, null)
  assert.ok(h.notes.at(-1)?.includes('came home'))
  assert.notEqual(h.world.cat.mode, 'away')
})

test('your cat gets shooed at the friend: drops the loot there and comes home empty', () => {
  const h = harness({ shooChance: 1 })
  h.session.visitFriend(FRIEND)
  h.tick(30_000)
  assert.equal(h.loot.length, 0)
  assert.ok(h.sim.received.some((r) => r.msg.type === 'drop'))
  assert.ok(h.notes.at(-1)?.includes('empty'))
})

test('refused and unanswered visits', () => {
  const r = harness({ refuse: 'asleep' })
  r.session.visitFriend(FRIEND)
  r.tick(2000)
  assert.ok(r.notes[0]?.includes('asleep'))
  assert.notEqual(r.world.cat.mode, 'leave')
  const s = harness({ silent: true })
  s.session.visitFriend(FRIEND)
  s.tick(11_000)
  assert.ok(s.notes[0]?.includes('No answer'))
  assert.equal(s.session.away, null)
  assert.equal(harness().session.visitFriend('otter-pepper-12'), 'unknown')
})

test('strangers, paused and hidden hosts are refused', () => {
  const stranger = harness({}, { paused: false, hidden: false }, [])
  stranger.sim.startIncomingVisit(FRIEND)
  assert.equal(stranger.world.visitor, null)
  assert.deepEqual(stranger.sim.received[0]?.msg, {
    type: 'visit_no',
    visitId: stranger.sim.received[0]?.msg.visitId,
    reason: 'nobody'
  })
  const paused = harness({}, { paused: true, hidden: false })
  paused.sim.startIncomingVisit(FRIEND)
  assert.equal(paused.sim.received[0]?.msg.type === 'visit_no' && paused.sim.received[0].msg.reason, 'focus')
  const hidden = harness({}, { paused: false, hidden: true })
  hidden.sim.startIncomingVisit(FRIEND)
  assert.equal(hidden.sim.received[0]?.msg.type === 'visit_no' && hidden.sim.received[0].msg.reason, 'busy')
})

test('junk and out-of-turn messages are dropped and change nothing', () => {
  const h = harness()
  const visitId = h.sim.startIncomingVisit(FRIEND)!
  const before = JSON.stringify(h.world.items)
  h.sim.injectRaw(FRIEND, 'steal', { visitId, item: 'wallet' })
  h.sim.injectRaw(FRIEND, 'steal', { visitId: 'other', item: 'sock' })
  h.sim.injectRaw('otter-pepper-13', 'steal', { visitId, item: itemsForVisit(visitId)[0] })
  h.sim.injectRaw(FRIEND, 'shoo', { visitId }) // only the host may shoo
  h.sim.injectRaw(FRIEND, 'screenshot', { visitId, data: 'x' })
  h.sim.injectRaw(FRIEND, 'mess', 'not an object')
  h.sim.injectRaw(FRIEND, 'mess', { visitId, print: 'paw', extra: 'x' })
  assert.equal(h.session.dropped, 7)
  assert.equal(JSON.stringify(h.world.items), before)
  assert.equal(h.world.visitor?.queue.length, 0)
})

test('the internet transport without its project settings says so and sends nothing', async () => {
  const logs: string[] = []
  const t = new SupabaseTransport({
    url: '',
    publishableKey: '',
    storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    keys: { get: () => null, set: () => undefined },
    clock: new FakeClock(),
    rnd: seeded(1),
    log: (l) => logs.push(l)
  })
  await t.connect({ userId: '', code: '', name: '', person: '', appearance: fakeFriend('otter-comet-98').appearance })
  assert.equal(t.status.state, 'reconnecting')
  t.sendVisit('otter-comet-98', { type: 'shoo', visitId: 'a' })
  assert.equal(t.isOnline('otter-comet-98'), false)
  assert.ok(logs.some((l) => /not set up/.test(l)))
  await t.disconnect()
})

test('receive-side rate limit: floods of mess and visits from one sender are cut off', async () => {
  const { RECEIVE_LIMITS } = await import('../src/friends/session')
  const h = harness()
  const visitId = h.sim.startIncomingVisit(FRIEND)!
  // each accepted mess with a position queues a goto goal on the visitor
  for (let i = 0; i < 50; i++) h.sim.injectRaw(FRIEND, 'mess', { visitId, print: 'paw', x: i })
  assert.equal(h.world.visitor!.queue.length, RECEIVE_LIMITS.mess)
  assert.equal(h.session.rateLimited, 50 - RECEIVE_LIMITS.mess)
  // after a minute the sender may send again
  h.clock.advance(61_000) // (the simulator's own scripted messages also fire in this minute)
  const rl = h.session.rateLimited
  h.sim.injectRaw(FRIEND, 'mess', { visitId, print: 'paw', x: 3 })
  assert.equal(h.session.rateLimited, rl)
  // visit spam: refused politely at most 4 times a minute, the rest dropped
  const before = h.sim.received.length
  for (let i = 0; i < 10; i++)
    h.sim.injectRaw(FRIEND, 'visit', {
      visitId: 'spam' + i,
      from: '0b6c3f9e-1d2a-4c5b-8e7f-9a0b1c2d3e4f',
      name: 'Spam',
      appearance: { coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: 'none' },
      level: 1
    })
  const answered = h.sim.received.length - before
  assert.equal(answered, RECEIVE_LIMITS.visit, `answered ${answered}`)
})

// ---------- consent: who may visit, and how much a visitor can do ----------
const VISIT_FROM = (n: number) => ({
  visitId: `x${n}`,
  from: '0b6c3f9e-1d2a-4c5b-8e7f-9a0b1c2d3e4f',
  name: 'Guest',
  level: 1,
  appearance: { coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: 'none' }
})
const lastAnswer = (h: ReturnType<typeof harness>) => h.sim.received.at(-1)?.msg
const refused = (h: ReturnType<typeof harness>, reason: string) => {
  const m = lastAnswer(h)
  return m?.type === 'visit_no' && m.reason === reason
}

test('visits come only from accepted friends, and there is no setting to change that', () => {
  const h = harness({}, undefined, []) // nobody is a friend
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(1))
  assert.ok(refused(h, 'nobody'))
  assert.equal(h.world.visitor, null)
  assert.equal(h.session.hosting, null)
  // the policy flag is a constant and no settings key exists for it
  assert.equal(FRIENDS_ONLY, true)
  assert.ok(!('friendsOnly' in DEFAULTS))
  assert.ok(!(PATCH_KEYS as readonly string[]).includes('friendsOnly'))
})

test('allow visits is on by default and a friend switched off is refused', () => {
  const h = harness()
  assert.ok(allowsVisits(DEFAULTS, FRIEND))
  h.consent = { ...h.consent, noVisits: new Set([FRIEND]) }
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(1))
  assert.ok(refused(h, 'nobody'))
  assert.equal(h.session.hosting, null)
  h.consent = { ...h.consent, noVisits: new Set() }
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(2))
  assert.equal(lastAnswer(h)?.type, 'visit_ok')
})

test('a blocked friend is refused, and the rest of their messages are dropped', () => {
  const h = harness()
  const visitId = h.sim.startIncomingVisit(FRIEND)!
  assert.ok(h.session.hosting)
  h.consent = { ...h.consent, blocked: new Set([FRIEND]) }
  h.session.endVisitsWith(FRIEND)
  assert.equal(h.session.hosting, null, 'the visit ends the moment you block')
  assert.equal(lastAnswer(h)?.type, 'visit_end')
  const dropped = h.session.dropped
  h.sim.injectRaw(FRIEND, 'mess', { visitId, print: 'paw' })
  assert.equal(h.session.dropped, dropped + 1)
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(3))
  assert.ok(refused(h, 'nobody'))
})

test('do not disturb refuses every visit with visit_no and ends nothing else', () => {
  const h = harness()
  h.consent = { ...h.consent, doNotDisturb: true }
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(1))
  assert.ok(refused(h, 'nobody'))
  assert.equal(h.world.visitor, null)
})

test('a visit lasts at most VISIT_MS: the host ends it, and late messages are ignored', () => {
  const h = harness({ silent: true })
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(1))
  assert.ok(h.session.hosting)
  h.tick(VISIT_MS - 1000)
  assert.ok(h.session.hosting, 'still here just before the cap')
  h.tick(2000)
  assert.equal(h.session.hosting, null, 'ended at the cap')
  assert.ok(h.sim.received.some((r) => r.msg.type === 'visit_end' && r.msg.by === 'host'))
})

test('a visitor takes at most one item and leaves at most MAX_MESS_PER_VISIT prints', () => {
  assert.equal(MAX_STEALS_PER_VISIT, 1)
  const h = harness({ silent: true })
  h.sim.injectRaw(FRIEND, 'visit', VISIT_FROM(1))
  const visitId = 'x1'
  const items = itemsForVisit(visitId)
  h.sim.injectRaw(FRIEND, 'steal', { visitId, item: items[0] })
  const dropped = h.session.dropped
  h.sim.injectRaw(FRIEND, 'steal', { visitId, item: items[1] ?? items[0] })
  assert.equal(h.session.dropped, dropped + 1, 'a second theft is ignored')
  // prints: spread over several minutes so the per-minute receive limit is not what stops them
  let accepted = 0
  for (let i = 0; i < MAX_MESS_PER_VISIT + 15; i++) {
    h.clock.advance(4000)
    const before = h.session.dropped + h.session.rateLimited
    h.sim.injectRaw(FRIEND, 'mess', { visitId, print: 'paw' })
    if (h.session.dropped + h.session.rateLimited === before) accepted++
    if (h.clock.now() > VISIT_MS - 5000) break
  }
  assert.ok(accepted <= MAX_MESS_PER_VISIT, `${accepted} prints accepted`)
})

test('a malicious relay: 5000 frames a second from one sender and from invented senders change little', () => {
  const h = harness()
  const visitId = h.sim.startIncomingVisit(FRIEND)!
  const queue0 = h.world.visitor!.queue.length
  for (let i = 0; i < 5000; i++) h.sim.injectRaw(FRIEND, 'mess', { visitId, print: 'paw', x: i % 100 })
  assert.ok(h.world.visitor!.queue.length - queue0 <= RECEIVE_LIMITS.mess)
  const before = h.sim.received.length
  // 5000 visit requests, each from a different invented sender code
  for (let i = 0; i < 5000; i++) {
    const code = `otter-comet-${String(i % 100).padStart(2, '0')}`
    h.sim.injectRaw(code, 'visit', VISIT_FROM(100 + i))
  }
  const answered = h.sim.received.length - before
  assert.ok(answered <= RECEIVE_LIMITS.total, `answered ${answered}`)
  assert.ok(h.session.rateLimited > 4000)
  // memory stays bounded even if senders keep changing
  for (let i = 0; i < 3000; i++)
    h.sim.injectRaw(
      `${WORDS[i % 1024]}-${WORDS[(i * 7) % 1024]}-${String(i % 100).padStart(2, '0')}`,
      'visit',
      VISIT_FROM(9000 + i)
    )
  assert.ok(h.session.trackedSenders() <= 500 + 4)
})
