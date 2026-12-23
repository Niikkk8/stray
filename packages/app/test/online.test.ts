// The internet transport against a local stand-in for the project (fakeSupabase.ts): the real client
// library, the real SQL, real sockets. Timers are real too, so the waits are short and generous.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_APPEARANCE, formatRecoveryKey } from '@stray/protocol'
import { BlockSync } from '../src/friends/blocks'
import { followCodes } from '../src/friends/codes'
import { MOVED } from '../src/friends/moved'
import { HEARD_MS, SupabaseTransport, type RestoredCat } from '../src/friends/supabase'
import { realClock, type ChatIn, type Clock } from '../src/friends/transport'
import { DEFAULTS, blockCode, moveCodes } from '../src/settings/schema'
import { FakeSupabase } from './fakeSupabase'

let server: FakeSupabase
before(async () => {
  server = await FakeSupabase.start()
})
after(() => server.stop())

/** Real time, but the 15 s poll comes every 300 ms and "heard recently" can be aged. */
class FastClock implements Clock {
  skew = 0
  now(): number {
    return Date.now() + this.skew
  }
  setTimeout(fn: () => void, ms: number): unknown {
    return realClock.setTimeout(fn, ms === 15_000 ? 300 : Math.min(ms, 3000))
  }
  clearTimeout(h: unknown): void {
    realClock.clearTimeout(h)
  }
}

interface Pc {
  t: SupabaseTransport
  disk: Map<string, string>
  key: { v: { key: string; registered: boolean } | null }
  clock: FastClock
  got: string[]
  chat: ChatIn[]
  waiting: ReadonlySet<number>
  restored: RestoredCat[]
}
const open: SupabaseTransport[] = []
after(async () => {
  await Promise.all(open.map((t) => t.disconnect()))
})

function pc(name: string, from: Partial<Pick<Pc, 'disk' | 'key'>> = {}, url = server.url): Pc {
  const disk = from.disk ?? new Map<string, string>()
  const key = from.key ?? { v: null }
  const clock = new FastClock()
  const p: Omit<Pc, 't'> = { disk, key, clock, got: [], chat: [], waiting: new Set(), restored: [] }
  const t = new SupabaseTransport({
    url,
    publishableKey: 'test',
    storage: {
      getItem: (k) => disk.get(k) ?? null,
      setItem: (k, v) => void disk.set(k, v),
      removeItem: (k) => void disk.delete(k)
    },
    keys: {
      get: () => key.v,
      set: (v) => {
        key.v = v
      }
    },
    clock,
    rnd: () => 0.5,
    log: (l) => {
      if (process.env.STRAY_LOG) console.log(`[${name}] ${l}`)
    },
    onRestored: (c) => p.restored.push(c)
  })
  const out = Object.assign(p, { t })
  t.onMessage((_from, event) => out.got.push(event))
  t.onChat((m, waiting) => {
    out.chat.push(...m)
    out.waiting = waiting
  })
  open.push(t)
  return out
}
const me = (name: string, person = '') => ({ userId: '', code: '', name, person, appearance: DEFAULT_APPEARANCE })

async function until(what: string, ok: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) assert.fail(`never happened: ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
async function friends(): Promise<{ a: Pc; b: Pc }> {
  const a = pc('A')
  const b = pc('B')
  await a.t.connect(me('A'))
  await b.t.connect(me('B'))
  assert.equal(await a.t.requestFriend(b.t.code!), 'sent')
  assert.equal(await b.t.requestFriend(a.t.code!), 'accepted')
  await until('both see each other', () => a.t.isOnline(b.t.code!) && b.t.isOnline(a.t.code!))
  return { a, b }
}
const uid = (p: Pc, other: Pc): string => other.t.friends.find((f) => f.code === p.t.code)!.uid

test('a friend whose connection dropped (sleep, wifi) shows online again, and both can send', async () => {
  const { a, b } = await friends()
  server.cut(uid(a, b))
  await until('B sees A go', () => !b.t.isOnline(a.t.code!))
  await until('B sees A online again', () => b.t.isOnline(a.t.code!))
  await until('A sees B', () => a.t.isOnline(b.t.code!))
  assert.equal(b.got.length, 0, 'online because presence says so, not because a message came')
  a.t.sendVisit(b.t.code!, { type: 'shoo', visitId: 'a' })
  b.t.sendVisit(a.t.code!, { type: 'shoo', visitId: 'b' })
  await until('both messages', () => a.got.length === 1 && b.got.length === 1)
})

test('one refused channel does not leave a friend offline for good while their messages arrive', async () => {
  const { a, b } = await friends()
  const [ua, ub] = [uid(a, b), uid(b, a)]
  await b.t.disconnect()
  server.denyJoin.push((topic, who) => who === ub && topic === `pet:${ub}:${ua}`)
  await b.t.connect(me('B'))
  await until('the refusal happened', () => server.denyJoin.length === 0)
  await until('B sees A online', () => b.t.isOnline(a.t.code!))
  await until('the channel is joined after all', () => server.hasJoined(ub, `pet:${ub}:${ua}`))
  // and it stays that way when the list is read again
  await b.t.refresh()
  assert.equal(b.t.isOnline(a.t.code!), true)
})

test('channels the server closed for good are opened again', async () => {
  const { a, b } = await friends()
  const [ua, ub] = [uid(a, b), uid(b, a)]
  server.close(ua, `pet:${ua}`)
  server.close(ub, `pet:${ua}`)
  server.close(ub, `pet:${ua}:${ub}`)
  await until('A says it is online again', () => server.hasJoined(ua, `pet:${ua}`))
  await until('B sees A', () => b.t.isOnline(a.t.code!))
  a.t.sendVisit(b.t.code!, { type: 'shoo', visitId: 'x' })
  await until('and hears A', () => b.got.length === 1)
})

test('a friend we just heard from counts as online, for a while (0.1.0 apps lose their presence)', async () => {
  const { a, b } = await friends()
  // what a 0.1.0 app looks like after sleep: connected, but presence no longer lists it
  await (a.t as unknown as { own: { untrack(): Promise<unknown> } }).own.untrack()
  await until('B sees A go', () => !b.t.isOnline(a.t.code!))
  a.t.sendVisit(b.t.code!, { type: 'shoo', visitId: 'x' })
  await until('heard', () => b.got.length === 1)
  assert.equal(b.t.isOnline(a.t.code!), true)
  b.clock.skew += HEARD_MS + 1
  assert.equal(b.t.isOnline(a.t.code!), false)
})

test('unfriending closes the channels and nothing gets through any more', async () => {
  const { a, b } = await friends()
  const ua = uid(a, b)
  await b.t.respond(b.t.friends[0]!.id, 'remove')
  assert.equal(b.t.isFriend(a.t.code!), false)
  await until('A notices', () => !a.t.isFriend(b.t.code!))
  await until('B left', () => !server.hasJoined(ua, `pet:${ua}:x`))
  a.t.sendVisit(b.t.code!, { type: 'shoo', visitId: 'x' })
  assert.equal((await a.t.sendChat(b.t.code!, 'hi', null)).status, 'not_friend')
  assert.equal(b.got.length, 0)
})

test('a block made while offline reaches the server once it is back', async () => {
  const { a, b } = await friends()
  const [ua, code] = [uid(a, b), a.t.code!]
  const id = b.t.friends[0]!.id
  const sync = new BlockSync()
  const blocked: string[] = []
  b.t.onFriends(() => {
    if (b.t.status.state === 'connected') void sync.run(b.t, blocked)
  })
  await b.t.disconnect()
  blocked.push(code)
  assert.equal(await b.t.respond(id, 'block'), 'offline')
  assert.equal((await a.t.sendChat(b.t.code!, 'still a friend there', null)).status, 'sent')
  await b.t.connect(me('B'))
  await until('the server has the block', () => b.t.friends.some((f) => f.code === code && f.kind === 'blocked'))
  await until('A notices', () => !a.t.isFriend(b.t.code!))
  const rows = await server.db.as(ua, 'select * from stray.friends_overview()')
  assert.equal(rows.length, 0)
})

test('a new friend code: the old one is dead, friends keep us and learn it by themselves', async () => {
  const { a, b } = await friends()
  const old = a.t.code!
  const id = b.t.friends[0]!.id
  assert.equal(await a.t.changeCode(), 'ok')
  assert.notEqual(a.t.code, old)
  assert.deepEqual(a.t.status, { state: 'connected', code: a.t.code })
  await until('B has the new code', () => b.t.isOnline(a.t.code!))
  assert.deepEqual([b.t.friends.length, b.t.friends[0]!.id, b.t.isFriend(old)], [1, id, false])
  b.t.sendVisit(a.t.code!, { type: 'shoo', visitId: 'x' })
  await until('A hears B', () => a.got.length === 1)
  const c = pc('C')
  await c.t.connect(me('C'))
  assert.equal(await c.t.requestFriend(old), 'not_found')
  assert.equal(await c.t.requestFriend(a.t.code!), 'sent')
  // a new name does not bring the old code back, not even at the same moment
  const [, r] = await Promise.all([a.t.updateMe(me('Renamed')), a.t.changeCode()])
  assert.equal(r, 'ok')
  const now = a.t.code
  await a.t.updateMe(me('A'))
  assert.equal(a.t.code, now)
  assert.equal(await a.t.changeCode(), 'ok')
  assert.equal(await a.t.changeCode(), 'limit')
})

test('a new code whose answer got lost is found out by itself', async () => {
  const a = pc('A')
  await a.t.connect(me('A'))
  const old = a.t.code
  server.loseAnswer = ['change_friend_code']
  assert.equal(await a.t.changeCode(), 'offline')
  await until('the app has the code that counts', () => a.t.code !== old)
  const b = pc('B')
  await b.t.connect(me('B'))
  assert.equal(await b.t.requestFriend(a.t.code!), 'sent')
})

test('a block made while offline finds a friend who changed their code meanwhile', async () => {
  const { a, b } = await friends()
  let s = moveCodes(DEFAULTS, new Map())
  const sync = new BlockSync()
  // the same steps as noteCodes and repeatBlocks in main.ts
  b.t.onFriends((list) => {
    const { known, moves } = followCodes(s.knownCodes, 's', list)
    s = moveCodes({ ...s, knownCodes: known }, moves)
    if (b.t.status.state === 'connected') void sync.run(b.t, s.blocked)
  })
  await b.t.refresh()
  await b.t.disconnect()
  s = blockCode(s, a.t.code!)
  assert.equal(await a.t.changeCode(), 'ok')
  await b.t.connect(me('B'))
  await until('the server has the block', () => b.t.friends.some((f) => f.kind === 'blocked'))
  assert.deepEqual(s.blocked, [a.t.code])
  await until('A notices', () => a.t.friends.length === 0)
})

test('against a project without migration 003 everything else works and changing the code says so', async () => {
  const older = await FakeSupabase.start(2)
  try {
    const a = pc('A', {}, older.url)
    await a.t.connect(me('A'))
    const code = a.t.code
    assert.equal(await a.t.changeCode(), 'unavailable')
    assert.equal(a.t.code, code)
    assert.equal(a.t.status.state, 'connected')
    await a.t.disconnect()
  } finally {
    await older.stop()
  }
})

test("a person's name reaches friends, changes, goes, and comes back with the recovery key", async () => {
  const { a, b } = await friends()
  const seen = (): string | undefined => b.t.friends[0]?.person
  assert.equal(seen(), '')
  await a.t.updateMe(me('A', '‮Ann'))
  await b.t.refresh()
  assert.equal(seen(), 'Ann', 'cleaned before it is shown')
  assert.equal(a.t.namesReady, true)
  const laptop = pc('Laptop')
  await laptop.t.connect(me('Fresh'))
  assert.equal(await laptop.t.restore(formatRecoveryKey(a.t.recoveryKey()!)), 'ok')
  assert.equal(laptop.restored[0]!.person, 'Ann')
  await b.t.refresh()
  assert.equal(seen(), 'Ann')
  await laptop.t.updateMe(me('A'))
  await b.t.refresh()
  assert.equal(seen(), '')
})

test('a lost sign-in does not lose the name, and a name set here goes to a cat without one', async () => {
  const a = pc('A')
  await a.t.connect(me('A', 'Ann'))
  await a.t.disconnect()
  const again = pc('A', { key: a.key })
  await again.t.connect(me('Default'))
  assert.equal(again.restored[0]!.person, 'Ann')
  await again.t.updateMe(me('A'))
  await again.t.disconnect()
  const third = pc('A', { key: again.key })
  await third.t.connect(me('Default', 'Mine'))
  assert.equal(third.restored[0]!.person, 'Mine')
  const stored = await server.db.pg.query("select 1 from stray.people where person_name = 'Mine'")
  assert.equal(stored.rows.length, 1)
})

test('against a project without migration 004 the friends list works, only without names', async () => {
  const older = await FakeSupabase.start(3)
  try {
    const a = pc('A', {}, older.url)
    const b = pc('B', {}, older.url)
    await a.t.connect(me('A', 'Ann'))
    await b.t.connect(me('B'))
    await a.t.requestFriend(b.t.code!)
    await b.t.refresh()
    assert.equal(b.t.friends[0]!.kind, 'incoming')
    assert.equal(b.t.friends[0]!.name, 'A')
    assert.equal(b.t.friends[0]!.person, '')
    assert.equal(a.t.namesReady, false)
    assert.equal(a.t.status.state, 'connected')
    assert.equal(older.calls.get('friends_list'), undefined, 'the stand-in counts only what exists')
    await a.t.disconnect()
    await b.t.disconnect()
  } finally {
    await older.stop()
  }
})

test('names cost no extra reads: a look at the list is still one call', async () => {
  const a = pc('A')
  await a.t.connect(me('A', 'Ann'))
  server.calls.clear()
  for (let i = 0; i < 5; i++) await a.t.refresh()
  assert.ok(server.calls.get('friends_list')! >= 5)
  assert.equal(server.calls.get('friends_overview') ?? 0, 0)
  assert.equal(server.calls.get('set_person_name') ?? 0, 0)
})

test('chat arrives at once, offline messages arrive later, and the server keeps neither', async () => {
  const { a, b } = await friends()
  const s = await a.t.sendChat(b.t.code!, 'in 20, on a call', 'lunch')
  assert.equal(s.status, 'sent')
  await until('B has it', () => b.chat.length === 1)
  assert.deepEqual(
    { ...b.chat[0]!, at: 0 },
    { id: s.id, code: a.t.code, text: 'in 20, on a call', about: 'lunch', at: 0 }
  )
  await b.t.disconnect()
  const late = await a.t.sendChat(b.t.code!, 'you there?', null)
  await a.t.syncChat()
  await until('A knows it waits', () => a.waiting.has(late.id!), 4000)
  await b.t.connect(me('B'))
  await until('B has the late one', () => b.chat.length === 2)
  await until('nothing left on the server', () => b.t.status.state === 'connected')
  await new Promise((r) => setTimeout(r, 100))
  const left = await server.db.pg.query('select 1 from stray.chat_messages where id = any($1)', [[s.id, late.id]])
  assert.equal(left.rows.length, 0)
})

test('chat: text put straight on the channel is never shown, whatever a changed app sends', async () => {
  const { a, b } = await friends()
  const raw = a.t as unknown as { broadcast(uid: string, event: string, p: Record<string, unknown>): void }
  raw.broadcast(uid(b, a), 'chat', { text: 'unchecked', from: 'someone' })
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(b.chat.length, 0)
})

test('a stored sign-in that cannot be renewed right now is kept: no new cat, no lost friends', async () => {
  const { a, b } = await friends()
  const code = a.t.code
  await a.t.disconnect()
  for (const [k, v] of a.disk) a.disk.set(k, v.replace(/"expires_at":\d+/, '"expires_at":1000'))
  const before = server.signups
  server.refreshStatus = 503
  const again = pc('A2', { disk: a.disk, key: a.key })
  void again.t.connect(me('A'))
  await until('it waits', () => again.t.status.state === 'reconnecting', 60_000)
  assert.equal(server.signups, before)
  server.refreshStatus = 200
  await until('connected', () => again.t.status.state === 'connected', 60_000)
  assert.equal(server.signups, before)
  assert.equal(again.t.code, code)
  assert.equal(again.t.isFriend(b.t.code!), true)
})

test('too many requests is not a refusal either, and the client library may not drop the sign-in for it', async () => {
  const a = pc('A')
  await a.t.connect(me('A'))
  await a.t.disconnect()
  for (const [k, v] of a.disk) a.disk.set(k, v.replace(/"expires_at":\d+/, '"expires_at":1000'))
  const before = server.signups
  server.refreshStatus = 429
  const again = pc('A2', { disk: a.disk }) // no key kept: the sign-in is all there is
  void again.t.connect(me('A'))
  await until('it waits', () => again.t.status.state === 'reconnecting', 60_000)
  assert.equal(server.signups, before)
  server.refreshStatus = 200
  await until('connected', () => again.t.status.state === 'connected', 60_000)
  assert.equal(again.t.code, a.t.code)
  await again.t.disconnect()
  // a clear no: this sign-in is gone, a new one is right
  for (const [k, v] of a.disk) a.disk.set(k, v.replace(/"expires_at":\d+/, '"expires_at":1000'))
  server.refreshStatus = 400
  const third = pc('A3', { disk: a.disk })
  await third.t.connect(me('A'))
  server.refreshStatus = 200
  assert.equal(third.t.status.state, 'connected')
  assert.equal(server.signups, before + 1)
})

test('disconnected in the middle of connecting: no cat, no key and no sign-in are written afterwards', async () => {
  const a = pc('A')
  const going = a.t.connect(me('A'))
  await a.t.disconnect()
  await going
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(a.key.v, null)
  assert.equal(a.disk.size, 0)
})

test('a cat without friends also notices that it moved, and a new name there does not make a second cat', async () => {
  const [a, b] = [pc('A'), pc('B')]
  await a.t.connect(me('A'))
  await b.t.connect(me('B'))
  const key = a.t.recoveryKey()!
  const laptop = pc('Laptop')
  await laptop.t.connect(me('Fresh'))
  assert.equal(await laptop.t.restore(key), 'ok')
  await a.t.updateMe(me('Renamed'))
  // the notice from the server may have got there first and still be closing the connection
  await until('A says so', () => a.t.status.state === 'failed')
  assert.deepEqual(a.t.status, { state: 'failed', reason: MOVED })
  assert.equal(await b.t.restore(laptop.t.recoveryKey()!), 'ok')
  await until('the laptop is told without doing anything', () => laptop.t.status.state === 'failed')
  // even with a new sign-in this computer does not take the cat back by itself
  const lost = pc('Laptop', { key: laptop.key })
  await lost.t.connect(me('Fresh'))
  assert.deepEqual(lost.t.status, { state: 'failed', reason: MOVED })
  assert.equal(b.t.status.state, 'connected')
})

test('a lost answer leaves no dead key and no half-finished restore', async () => {
  const a = pc('A')
  await a.t.connect(me('A'))
  server.loseAnswer = ['set_recovery_key']
  assert.equal(await a.t.newKey(), null)
  await until('the key is settled', () => a.t.recoveryKey() !== null)
  const other = pc('Other')
  await other.t.connect(me('Other'))
  server.loseAnswer = ['restore_cat']
  assert.equal(await other.t.restore(a.t.recoveryKey()!), 'ok')
  assert.equal(other.t.code, a.t.code)
  assert.equal(other.restored[0]!.name, 'A')
})

test('delete everything works from the stored sign-in alone, and never signs in for it', async () => {
  const { a, b } = await friends()
  await a.t.disconnect()
  const before = server.signups
  assert.equal(await pc('A', { disk: a.disk, key: a.key }).t.forget(), true)
  await until('B no longer lists A', () => b.t.friends.length === 0)
  assert.equal(await pc('nobody').t.forget(), true)
  assert.equal(server.signups, before)
})

test('a lost sign-in heals itself from the key this computer kept', async () => {
  const { a, b } = await friends()
  await a.t.disconnect()
  const again = pc('A', { key: a.key })
  await again.t.connect(me('Default'))
  assert.equal(again.t.code, a.t.code)
  assert.equal(again.t.isFriend(b.t.code!), true)
  assert.equal(again.restored[0]!.name, 'A')
  await until('B sees the same friend', () => b.t.isOnline(a.t.code!))
})

test('a second computer: the key moves the cat, the first one is told, and one click moves it back', async () => {
  const { a, b } = await friends()
  const key = a.t.recoveryKey()!
  const laptop = pc('Laptop')
  await laptop.t.connect(me('Fresh'))
  assert.equal(await laptop.t.restore('not a key'), 'bad')
  assert.equal(await laptop.t.restore(a.t.code!), 'bad')
  assert.equal(await laptop.t.restore('0'.repeat(28)), 'not_found')
  assert.equal(await laptop.t.restore(formatRecoveryKey(key).toUpperCase()), 'ok')
  assert.equal(laptop.t.code, a.t.code)
  assert.equal(laptop.restored[0]!.name, 'A')
  assert.equal(laptop.t.isFriend(b.t.code!), true)
  await until('the first computer is told', () => a.t.status.state === 'failed')
  assert.deepEqual(a.t.status, { state: 'failed', reason: MOVED })
  assert.equal(a.t.friends.length, 0)
  await until('B still sees one online friend', () => b.t.friends.length === 1 && b.t.isOnline(laptop.t.code!))
  await b.t.sendChat(laptop.t.code!, 'hello laptop', null)
  await until('chat follows the cat', () => laptop.chat.length === 1)
  // restarting the first computer does not quietly make a new cat
  const restarted = pc('A', { disk: a.disk, key: a.key })
  await restarted.t.connect(me('A'))
  assert.deepEqual(restarted.t.status, { state: 'failed', reason: MOVED })
  assert.equal(await restarted.t.restore(), 'ok')
  assert.equal(restarted.t.code, b.t.friends[0]!.code)
  assert.equal(restarted.t.isFriend(b.t.code!), true)
  await until('and the laptop is told', () => laptop.t.status.state === 'failed')
})

test('a new key stops the old one, and delete everything leaves nothing to restore', async () => {
  const { a, b } = await friends()
  const old = a.t.recoveryKey()!
  const fresh = (await a.t.newKey())!
  const thief = pc('Thief')
  await thief.t.connect(me('Thief'))
  assert.equal(await thief.t.restore(old), 'not_found')
  assert.equal(await a.t.forget(), true)
  assert.equal(await thief.t.restore(fresh), 'not_found')
  await until('B no longer lists A', () => b.t.friends.length === 0)
})

test('against a project without migration 002 friends work as before and chat says it is not there', async () => {
  const oldServer = await FakeSupabase.start(1)
  try {
    const a = pc('A', {}, oldServer.url)
    const b = pc('B', {}, oldServer.url)
    await a.t.connect(me('A'))
    await b.t.connect(me('B'))
    assert.equal(a.t.status.state, 'connected')
    await a.t.requestFriend(b.t.code!)
    await b.t.requestFriend(a.t.code!)
    await until('online', () => a.t.isOnline(b.t.code!) && b.t.isOnline(a.t.code!))
    assert.equal(a.t.chatReady, false)
    assert.equal(a.t.recoveryKey(), null)
    assert.equal((await a.t.sendChat(b.t.code!, 'hi', null)).status, 'unavailable')
    assert.equal(await a.t.restore('0'.repeat(28)), 'unavailable')
    await a.t.disconnect()
    await b.t.disconnect()
  } finally {
    await oldServer.stop()
  }
})
