import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Chat } from '../src/friends/chat'
import { ChatLog, KEEP_PER_FRIEND } from '../src/friends/chatLog'
import { FriendsSession } from '../src/friends/session'
import { LocalSimulator, fakeFriend } from '../src/friends/simulator'
import type { ChatIn, ChatPort, ChatSent } from '../src/friends/transport'
import { SecretFile, type FileCodec } from '../src/main/secretFile'
import { parseChatRetry, parseChatSend, parseKeyArg, parseSettingsPatch, parseWorldEvent } from '../src/ipc/validate'
import { DEFAULTS, validateSettings } from '../src/settings/schema'
import { describeConnection } from '../src/friends/connection'
import { FakeClock, seeded } from './helpers'

const A = 'noodle-pickle-47'
const B = 'otter-comet-42'
const DAY = 86_400_000
const from = (code: string, id: number, text: string, at = 1000): ChatIn => ({ id, code, text, about: null, at })
const tick = () => new Promise<void>((r) => setImmediate(r))

/** A server that answers what it is told to. */
class Port implements ChatPort {
  chatReady = true
  answer: ChatSent = { status: 'sent', id: 1 }
  sent: string[] = []
  on: boolean | null = null
  private fn: ((m: ChatIn[], w: ReadonlySet<number>) => void) | null = null
  async sendChat(_c: string, text: string): Promise<ChatSent> {
    this.sent.push(text)
    return this.answer
  }
  async setChat(on: boolean): Promise<void> {
    this.on = on
  }
  onChat(fn: (m: ChatIn[], w: ReadonlySet<number>) => void): () => void {
    this.fn = fn
    return () => (this.fn = null)
  }
  sync(messages: ChatIn[], waiting: number[] = []): void {
    this.fn?.(messages, new Set(waiting))
  }
}

function setup() {
  const h = {
    now: 100_000,
    on: true,
    blocked: new Set<string>(),
    arrived: [] as [string, number][],
    saved: null as unknown
  }
  const log = new ChatLog(null, (d) => (h.saved = JSON.parse(JSON.stringify(d))))
  const port = new Port()
  const chat = new Chat({
    log,
    now: () => h.now,
    on: () => h.on,
    allowed: (c) => !h.blocked.has(c),
    changed: () => undefined,
    arrived: (code, m) => h.arrived.push([code, m.length])
  })
  chat.attach(port)
  return { h, log, port, chat }
}

test('a message goes from sending to waiting to delivered', async () => {
  const { h, log, port, chat } = setup()
  assert.equal(chat.send(A, '  hi   there ', 'lunch'), true)
  assert.equal(log.entries(A)[0]!.state, 'sending')
  await tick()
  assert.deepEqual(port.sent, ['hi there'])
  assert.equal(log.entries(A)[0]!.state, 'waiting')
  port.sync([], []) // an answer that left the server before our message got there
  assert.equal(log.entries(A)[0]!.state, 'waiting')
  h.now += 60_000
  port.sync([], [1])
  assert.equal(log.entries(A)[0]!.state, 'waiting')
  port.sync([], [])
  assert.equal(log.entries(A)[0]!.state, 'delivered')
})

test('a message that ran out of time is not called delivered', async () => {
  const { h, log, port, chat } = setup()
  chat.send(A, 'hi', null)
  await tick()
  h.now += 7 * DAY
  port.sync([], [])
  assert.equal(log.entries(A)[0]!.state, 'expired')
})

test('a refused message says why and can be tried again', async () => {
  const { log, port, chat } = setup()
  port.answer = { status: 'limit' }
  chat.send(A, 'hi', null)
  await tick()
  const e = log.entries(A)[0]!
  assert.deepEqual([e.state, e.why], ['failed', 'limit'])
  port.answer = { status: 'sent', id: 9 }
  chat.retry(A, e.key)
  await tick()
  assert.deepEqual(
    log.entries(A).map((x) => [x.text, x.state]),
    [['hi', 'waiting']]
  )
  assert.equal(chat.send(A, ' \u200b ', null), false)
  assert.equal(chat.send(A, 'x'.repeat(201), null), false)
})

test('messages are stored and counted; the same one twice is one; blocked and switched off get nothing in', () => {
  const { h, log, port } = setup()
  port.sync([from(A, 1, 'one'), from(B, 2, 'two')])
  port.sync([from(A, 1, 'one')]) // the server was not told in time
  assert.equal(log.unread(A), 1)
  assert.deepEqual(h.arrived, [
    [A, 1],
    [B, 1]
  ])
  h.blocked.add(B)
  port.sync([from(B, 3, 'three')])
  assert.equal(log.entries(B).length, 1)
  h.on = false
  port.sync([from(A, 4, 'four')])
  assert.equal(log.entries(A).length, 1)
})

test('if the messages cannot be stored the error reaches the transport, so nothing is deleted on the server', () => {
  const log = new ChatLog(null, () => {
    throw new Error('disk full')
  })
  assert.throws(() => log.receive([from(A, 1, 'one')]), /disk full/)
})

test('the log keeps the last 100 per friend, survives a restart, and drops junk', () => {
  let saved: unknown = null
  const log = new ChatLog(null, (d) => (saved = JSON.parse(JSON.stringify(d))))
  for (let i = 1; i <= KEEP_PER_FRIEND + 5; i++) log.receive([from(A, i, `m${i}`, i)])
  assert.equal(log.entries(A).length, KEEP_PER_FRIEND)
  log.add(A, 'mine', null, 5)
  const again = new ChatLog(saved, () => undefined)
  assert.equal(again.entries(A).at(-1)!.text, 'mine')
  assert.equal(again.entries(A).at(-1)!.state, 'failed', 'closed in the middle of sending')
  assert.equal(again.entries(A)[0]!.text, 'm7')
  for (const junk of [
    7,
    'x',
    { chats: 5 },
    { chats: { nope: { entries: [] } } },
    {
      chats: { [A]: { entries: [{ text: 'a\u202eb', state: 'in' }, { text: 'ok', state: 'what' }, null], unread: 99 } }
    }
  ]) {
    const l = new ChatLog(junk, () => undefined)
    assert.deepEqual([l.entries(A).length, l.unread(A)], [0, 0])
  }
  again.forget(A)
  assert.equal(again.entries(A).length, 0)
})

// ---------- the encrypted files ----------
const codec = (key: number, on = true): FileCodec => ({
  available: () => on,
  encrypt: (t) => Buffer.from([key, ...Buffer.from(t)]),
  decrypt: (b) => {
    if (b[0] !== key) throw new Error('wrong key')
    return b.subarray(1).toString('utf8')
  }
})
function inTmp(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'stray-secret-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a sign-in Windows can no longer open is kept aside, not overwritten', () => {
  inTmp((dir) => {
    const file = join(dir, 'online-session.bin')
    new SecretFile(file, codec(1), 'plain', () => undefined).set({ session: 'the only way back' })
    const later = new SecretFile(file, codec(2), 'plain', () => undefined) // another key: Windows was reset
    assert.equal(later.lost, true)
    assert.equal(later.get(), null)
    later.set({ session: 'new cat' })
    assert.match(readFileSync(`${file}.unreadable`, 'utf8'), /the only way back/)
    assert.deepEqual(new SecretFile(file, codec(2), 'plain', () => undefined).get(), { session: 'new cat' })
    // a second time: the first copy is not replaced
    const third = new SecretFile(file, codec(1), 'plain', () => undefined)
    third.set({ session: 'third' })
    assert.match(readFileSync(`${file}.unreadable`, 'utf8'), /the only way back/)
    assert.match(readFileSync(`${file}.unreadable-2`, 'utf8'), /new cat/)
    later.dropLost()
    later.wipe()
    assert.ok(!existsSync(file) && !existsSync(`${file}.unreadable`))
  })
})

test('a sign-in from 0.1.0 is read as it is; messages are never written without encryption', () => {
  inTmp((dir) => {
    const file = join(dir, 'online-session.bin')
    writeFileSync(file, codec(1).encrypt(JSON.stringify({ 'sb-x-auth-token': 'abc' })))
    assert.deepEqual(new SecretFile(file, codec(1), 'plain', () => undefined).get(), { 'sb-x-auth-token': 'abc' })
    const chats = new SecretFile(join(dir, 'chats.bin'), codec(1, false), 'memory', () => undefined)
    chats.set({ secret: 1 })
    assert.deepEqual(chats.get(), { secret: 1 })
    assert.ok(!existsSync(join(dir, 'chats.bin')))
  })
})

// ---------- a friend who looks offline ----------
function trip(opts: { exact: boolean; online: boolean; silent?: boolean; refuse?: 'asleep' }) {
  const clock = new FakeClock()
  const sim = new LocalSimulator(clock, { rnd: seeded(5), shooChance: 0, ...opts })
  Object.assign(sim, { presenceIsExact: opts.exact, isOnline: () => opts.online })
  const me = {
    userId: 'u',
    code: 'biscuit-comet-23',
    name: 'Biscuit',
    person: '',
    appearance: fakeFriend(A).appearance
  }
  const told: string[] = []
  const logged: string[] = []
  const world: string[] = []
  const s = new FriendsSession({
    transport: sim,
    clock,
    rnd: seeded(1),
    me: () => me,
    isFriend: (c) => c === A,
    consent: () => ({ doNotDisturb: false, blocked: new Set(), noVisits: new Set() }),
    flags: () => ({ paused: false, hidden: false }),
    world: (c) => world.push(c.type),
    tell: (t) => told.push(t),
    nameOf: () => 'Noodle',
    tagOf: (_, cat) => cat,
    canWrite: () => true,
    onWrite: () => undefined,
    notify: (t) => logged.push(t),
    log: () => undefined,
    onLoot: () => undefined,
    onReply: () => undefined
  })
  s.start()
  void sim.connect(me)
  return { s, clock, told, logged, world, sim }
}

test('a friend who only looks offline can still be visited and sent a sign', () => {
  const h = trip({ exact: false, online: false })
  assert.equal(h.s.visitFriend(A), 'sent')
  h.clock.advance(2000)
  assert.ok(h.world.includes('catLeave'), 'they were there after all')
  assert.equal(h.s.sendSign(A, 'gg'), 'maybe')
  assert.equal(h.sim.received.at(-1)!.msg.type, 'sign')
  // a relay knows for certain
  const relay = trip({ exact: true, online: false })
  assert.equal(relay.s.visitFriend(A), 'offline')
  assert.equal(relay.s.sendSign(A, 'gg'), 'offline')
})

test('a trip you asked for that does not happen is told to you; one the cat took by itself is not', () => {
  const mine = trip({ exact: false, online: false, silent: true })
  mine.s.visitFriend(A)
  mine.clock.advance(20_000)
  assert.deepEqual(mine.told, ['No answer from Noodle. Maybe later.'])
  const no = trip({ exact: false, online: true, refuse: 'asleep' })
  no.s.visitFriend(A)
  no.clock.advance(20_000)
  assert.deepEqual(no.told, ['Noodle is asleep. Maybe later.'])
  const auto = trip({ exact: false, online: true, silent: true })
  auto.s.visitFriend(A, 'auto')
  auto.clock.advance(20_000)
  assert.deepEqual([auto.told, auto.logged.length], [[], 1])
})

// ---------- what crosses from the pages ----------
test('the chat channels take exact shapes only', () => {
  assert.deepEqual(parseChatSend({ code: A, text: 'hi', about: 'gg' }), { code: A, text: 'hi', about: 'gg' })
  for (const bad of [
    null,
    'hi',
    { code: A, text: 'hi' },
    { code: A, text: '', about: null },
    { code: A, text: 'x'.repeat(801), about: null },
    { code: A, text: 5, about: null },
    { code: A, text: 'hi', about: 'nuke' },
    { code: 'x', text: 'hi', about: null },
    { code: A, text: 'hi', about: null, from: B }
  ])
    assert.equal(parseChatSend(bad), null, JSON.stringify(bad)?.slice(0, 60))
  assert.deepEqual(parseChatRetry({ code: A, key: 3 }), { code: A, key: 3 })
  for (const bad of [{ code: A, key: 0 }, { code: A, key: 1.5 }, { code: A }, { code: A, key: 1, x: 1 }])
    assert.equal(parseChatRetry(bad), null)
  assert.equal(parseKeyArg('nope'), null)
  assert.equal(parseKeyArg('0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV'), '0123456789abcdefghjkmnpqrstv')
  assert.deepEqual(parseWorldEvent({ type: 'note', id: 'n', action: 'open' }), {
    type: 'note',
    id: 'n',
    action: 'open'
  })
  assert.equal(parseWorldEvent({ type: 'note', id: 'n', action: 'run' }), null)
  assert.equal(parseWorldEvent({ type: 'signWrite', id: 'n', text: 'x' }), null)
})

test('messages are on by default, can be switched off, and a moved cat is explained', () => {
  assert.equal(DEFAULTS.chat, true)
  assert.equal(validateSettings({ chat: false }).chat, false)
  assert.ok(parseSettingsPatch({ chat: false }))
  assert.equal(parseSettingsPatch({ chat: 'off' }), null)
  assert.equal(describeConnection('supabase', { state: 'failed', reason: 'moved' }).kind, 'moved')
})
