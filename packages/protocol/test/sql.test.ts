import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  CHAT_KEEP_DAYS,
  CHAT_MAX,
  CHAT_PER_DAY,
  CHAT_PER_MIN,
  CHAT_WAITING_MAX,
  DEFAULT_APPEARANCE,
  SIGNS,
  cleanChatText,
  formatRecoveryKey,
  generateRecoveryKey,
  isChatText,
  normalizeRecoveryKey,
  shownName,
  type ChatBox
} from '../src/index.js'
import { openDb, type Db } from './db.js'

const FILES = new URL('../../supabase/migrations/', import.meta.url)
const sql002 = readFileSync(new URL('002_chat_and_restore.sql', FILES), 'utf8')
let db: Db
before(async () => {
  db = await openDb(FILES)
})
after(() => db.pg.close())

const hash = (k: string): string => createHash('sha256').update(k).digest('hex')
const key = (): string => generateRecoveryKey((n) => randomBytes(n))
type Sent = { status: string; id?: number }
const send = (from: string, to: string, body: string, about: string | null = null): Promise<Sent> =>
  db.rpc<Sent>(from, 'send_chat', { p_to: to, p_body: body, p_about: about })
const box = (uid: string): Promise<ChatBox> => db.rpc<ChatBox>(uid, 'chat_sync')
const pair = async () => {
  const a = await db.cat('A')
  const b = await db.cat('B')
  await db.friends(a, b)
  return { a, b }
}
const overview = (uid: string) =>
  db.as<{ kind: string; user_id: string; friend_code: string }>(uid, 'select * from stray.friends_overview()')

test('002 is additive, stays in the stray schema and can be run twice', async () => {
  await db.pg.exec(sql002)
  const live = sql002.slice(0, sql002.indexOf('ROLLBACK (do not run')).replace(/--.*$/gm, '')
  assert.doesNotMatch(live, /\b(drop (table|function|policy|schema|column)|alter table (?!stray\.\w+ enable row))/i)
  for (const m of live.matchAll(/(?:create table if not exists|create or replace function|on table?) (\w+)\./g))
    assert.equal(m[1], 'stray')
  assert.doesNotMatch(live, /\b(public|auth)\.\w+\s+(add|enable|drop)/i)
})

test('the limits in the SQL are the ones the app shows', () => {
  assert.ok(sql002.includes(`between 1 and ${CHAT_MAX}`))
  assert.ok(sql002.includes(`interval '1 minute') >= ${CHAT_PER_MIN}`))
  assert.ok(sql002.includes(`sender = me) >= ${CHAT_PER_DAY}`))
  assert.ok(sql002.includes(`recipient = p_to) >= ${CHAT_WAITING_MAX}`))
  assert.ok(sql002.includes(`interval '${CHAT_KEEP_DAYS} days'`))
  for (const m of sql002.matchAll(/array\[('break'[^\]]*)\]/g))
    assert.deepEqual(
      m[1]!.split(',').map((x) => x.trim().slice(1, -1)),
      [...SIGNS]
    )
})

test('chat: a friend gets the message once, and it is gone from the server after that', async () => {
  const { a, b } = await pair()
  const s = await send(a.uid, b.uid, 'in 20, finishing a call', 'lunch')
  assert.equal(s.status, 'sent')
  assert.deepEqual((await box(a.uid)).waiting, [s.id])
  const got = (await box(b.uid)).messages
  assert.equal(got.length, 1)
  assert.equal(got[0]!.text, 'in 20, finishing a call')
  assert.equal(got[0]!.about, 'lunch')
  assert.equal(got[0]!.from, a.uid)
  await db.rpc(a.uid, 'ack_chat', { p_ids: [s.id] }) // the sender cannot delete it for the reader
  assert.equal((await box(b.uid)).messages.length, 1)
  await db.rpc(b.uid, 'ack_chat', { p_ids: [s.id] })
  assert.deepEqual(await box(b.uid), { messages: [], waiting: [] })
  assert.deepEqual((await box(a.uid)).waiting, [])
})

test('chat: strangers, pending requests, unfriended and blocked people cannot write, and nobody can read along', async () => {
  const { a, b } = await pair()
  const c = await db.cat('C')
  assert.equal((await send(c.uid, a.uid, 'hi')).status, 'not_friend')
  await db.rpc(c.uid, 'send_friend_request', { p_code: a.code })
  assert.equal((await send(c.uid, a.uid, 'hi')).status, 'not_friend')
  assert.equal((await send(a.uid, a.uid, 'hi')).status, 'not_friend')
  await send(a.uid, b.uid, 'secret')
  assert.equal((await box(c.uid)).messages.length, 0)
  for (const t of ['chat_messages', 'chat_log', 'cat_keys', 'cat_moves', 'chat_prefs', 'restore_log'])
    await assert.rejects(db.as(a.uid, `select * from stray.${t}`), /permission denied/, t)
  await assert.rejects(
    db.as(a.uid, `insert into stray.chat_messages (sender, recipient, body) values ($1, $2, 'x')`, [b.uid, a.uid]),
    /permission denied/
  )
  const row = (await db.as<{ id: number }>(b.uid, 'select id from stray.friends_overview()'))[0]!
  await db.rpc(b.uid, 'respond_friend', { p_id: row.id, p_action: 'block' })
  assert.equal((await send(a.uid, b.uid, 'why')).status, 'not_friend')
  const left = await db.pg.query('select 1 from stray.chat_messages where recipient = $1', [b.uid])
  assert.equal(left.rows.length, 0, 'a block deletes what was waiting')
})

test('chat: nothing works without a sign-in', async () => {
  for (const f of ['chat_sync', 'cat_state', 'forget_me']) await assert.rejects(db.rpc(null, f), /permission denied/)
  await assert.rejects(db.rpc(null, 'restore_cat', { p_key: 'x' }), /permission denied/)
})

test('chat: length and hidden characters are checked by the server, in step with the app', async () => {
  const { a, b } = await pair()
  const cases = [
    'ok',
    'x'.repeat(CHAT_MAX),
    '👩‍👩‍👧 family',
    '',
    ' padded ',
    'x'.repeat(CHAT_MAX + 1),
    'two\nlines',
    'bell\u0007',
    'evil\u202Etxt',
    'zero\u200Bwidth',
    '\u2066iso'
  ]
  for (const t of cases) {
    const want = isChatText(t) ? 'sent' : 'bad'
    assert.equal((await send(a.uid, b.uid, t)).status, want, JSON.stringify(t))
  }
  assert.equal((await send(a.uid, b.uid, 'x', 'free text')).status, 'bad')
  assert.equal(cleanChatText('  two\nlines \u202E '), 'two lines')
  assert.equal(cleanChatText(' \u200B '), null)
  assert.equal(cleanChatText('x'.repeat(CHAT_MAX + 1)), null)
  assert.equal(isChatText('half \ud83d'), false)
})

test('chat: 10 a minute and 200 a day, counted by the server even after delivery', async () => {
  const { a, b } = await pair()
  for (let i = 0; i < CHAT_PER_MIN; i++) assert.equal((await send(a.uid, b.uid, `m${i}`)).status, 'sent')
  const ids = (await box(b.uid)).messages.map((m) => m.id)
  await db.rpc(b.uid, 'ack_chat', { p_ids: ids })
  assert.equal((await send(a.uid, b.uid, 'one more')).status, 'limit')
  assert.equal((await send(b.uid, a.uid, 'the other way is fine')).status, 'sent')
  await db.pg.query(`update stray.chat_log set at = at - interval '2 minutes' where sender = $1`, [a.uid])
  assert.equal((await send(a.uid, b.uid, 'later')).status, 'sent')
  await db.pg.query(
    `insert into stray.chat_log (sender, at) select $1, now() - interval '2 hours' from generate_series(1, 200)`,
    [a.uid]
  )
  assert.equal((await send(a.uid, b.uid, 'too many today')).status, 'limit')
})

test('chat: at most 50 wait for one friend, and a week is the longest anything waits', async () => {
  const { a, b } = await pair()
  await db.pg.query(
    `insert into stray.chat_messages (sender, recipient, body) select $1, $2, 'x' from generate_series(1, 50)`,
    [a.uid, b.uid]
  )
  assert.equal((await send(a.uid, b.uid, 'full')).status, 'full')
  await db.pg.query(`update stray.chat_messages set created_at = now() - interval '8 days' where sender = $1`, [a.uid])
  assert.equal((await box(b.uid)).messages.length, 0)
  assert.equal((await db.pg.query('select 1 from stray.chat_messages where sender = $1', [a.uid])).rows.length, 0)
})

test('chat: the off switch refuses new messages, deletes waiting ones, and can be undone', async () => {
  const { a, b } = await pair()
  await send(a.uid, b.uid, 'one')
  await db.rpc(b.uid, 'set_chat', { p_on: false })
  assert.equal((await send(a.uid, b.uid, 'two')).status, 'off')
  await db.rpc(b.uid, 'set_chat', { p_on: true })
  assert.equal((await box(b.uid)).messages.length, 0)
  assert.equal((await send(a.uid, b.uid, 'three')).status, 'sent')
})

test('restore: the key brings back the code, the friends and waiting messages, and the old sign-in is told', async () => {
  const { a, b } = await pair()
  const k = key()
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: hash(k) })
  await send(b.uid, a.uid, 'while you were gone')
  const fresh = await db.user()
  const r = await db.rpc<Record<string, unknown>>(fresh, 'restore_cat', { p_key: k })
  assert.equal(r.status, 'ok')
  assert.equal(r.code, a.code)
  assert.equal(r.name, 'A')
  assert.deepEqual(
    (await overview(fresh)).map((f) => [f.kind, f.friend_code]),
    [['friend', b.code]]
  )
  assert.equal((await overview(b.uid))[0]!.user_id, fresh, 'the friend sees the same cat under the new id')
  assert.equal((await box(fresh)).messages[0]!.text, 'while you were gone')
  assert.equal(await db.rpc(a.uid, 'cat_state'), 'moved')
  assert.equal(await db.rpc(fresh, 'cat_state'), 'home')
  assert.equal((await overview(a.uid)).length, 0)
  // and back again, with the same key
  assert.equal((await db.rpc<Record<string, unknown>>(a.uid, 'restore_cat', { p_key: k })).status, 'ok')
  assert.equal(await db.rpc(a.uid, 'cat_state'), 'home')
  assert.equal(await db.rpc(fresh, 'cat_state'), 'moved')
})

test('restore: what an attacker knows (code, user id, the stored hash) opens nothing, and guessing is limited', async () => {
  const { a, b } = await pair()
  const k = key()
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: hash(k) })
  for (const guess of [a.code, a.uid, hash(k), '', k.slice(1), key(), key()])
    assert.deepEqual(await db.rpc(b.uid, 'restore_cat', { p_key: guess }), { status: 'not_found' })
  for (let i = 0; i < 3; i++) await db.rpc(b.uid, 'restore_cat', { p_key: key() })
  assert.deepEqual(await db.rpc(b.uid, 'restore_cat', { p_key: k }), { status: 'limit' })
  assert.equal(await db.rpc(a.uid, 'cat_state'), 'home')
  // nobody can point their key row at another cat, or claim a hash that is in use
  await assert.rejects(db.rpc(b.uid, 'set_recovery_key', { p_hash: hash(k) }), /duplicate key/)
  await assert.rejects(db.rpc(await db.user(), 'set_recovery_key', { p_hash: hash(key()) }), /no cat/)
})

test('nobody can write to the tables directly: no forged friendship, no chosen friend code', async () => {
  const [mallory, second, victim] = [await db.cat('Mallory'), await db.cat('Second'), await db.cat('Victim')]
  await db.rpc(second.uid, 'send_friend_request', { p_code: mallory.code })
  await assert.rejects(
    db.as(mallory.uid, `update stray.friendships set requester = $1, status = 'accepted' where addressee = $2`, [
      victim.uid,
      mallory.uid
    ]),
    /permission denied/
  )
  await assert.rejects(
    db.as(mallory.uid, 'insert into stray.friendships (requester, addressee) values ($1, $2)', [
      mallory.uid,
      victim.uid
    ]),
    /permission denied/
  )
  await assert.rejects(db.as(mallory.uid, 'delete from stray.friendships'), /permission denied/)
  await assert.rejects(db.as(mallory.uid, `update stray.pets set friend_code = 'able-able-00'`), /permission denied/)
  assert.equal((await send(mallory.uid, victim.uid, 'hi')).status, 'not_friend')
})

test('a blocked person cannot find out by reading the table', async () => {
  const { a, b } = await pair()
  const row = (await db.as<{ id: number }>(b.uid, 'select id from stray.friends_overview()'))[0]!
  await db.rpc(b.uid, 'respond_friend', { p_id: row.id, p_action: 'block' })
  assert.equal((await overview(a.uid)).length, 0)
  await assert.rejects(db.as(a.uid, 'select status, blocked_by from stray.friendships'), /permission denied/)
})

test('restore: a sign-in whose cat moved cannot make a second one by changing its name', async () => {
  const a = await db.cat('A')
  const k = key()
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: hash(k) })
  await db.rpc(await db.user(), 'restore_cat', { p_key: k })
  const again = { p_name: 'A', p_appearance: DEFAULT_APPEARANCE, p_level: 1 }
  await assert.rejects(db.rpc(a.uid, 'upsert_my_pet', again), /moved/)
  assert.equal(await db.rpc(a.uid, 'cat_state'), 'moved')
})

test('restore: their block cannot be swapped for yours, and a friendship beats an old request', async () => {
  const [old, now, x, y] = [await db.cat('old'), await db.cat('now'), await db.cat('X'), await db.cat('Y')]
  const k = key()
  await db.rpc(old.uid, 'set_recovery_key', { p_hash: hash(k) })
  const rowWith = async (me: string, code: string) =>
    (await db.as<{ id: number; friend_code: string }>(me, 'select * from stray.friends_overview()')).find(
      (r) => r.friend_code === code
    )!.id
  // X blocked "now"; "old" blocks X itself
  await db.friends(now, x)
  await db.rpc(x.uid, 'respond_friend', { p_id: await rowWith(x.uid, now.code), p_action: 'block' })
  await db.rpc(old.uid, 'send_friend_request', { p_code: x.code })
  await db.rpc(old.uid, 'respond_friend', { p_id: await rowWith(old.uid, x.code), p_action: 'block' })
  // Y is a friend of "now", with messages waiting both ways, and only asked by "old"
  await db.friends(now, y)
  await db.rpc(old.uid, 'send_friend_request', { p_code: y.code })
  await send(y.uid, now.uid, 'to you')
  await send(now.uid, y.uid, 'from you')
  assert.equal((await db.rpc<Sent>(now.uid, 'restore_cat', { p_key: k })).status, 'ok')
  assert.deepEqual(
    (await overview(now.uid)).map((f) => [f.kind, f.friend_code]),
    [['friend', y.code]],
    'the block by X is not ours to see or lift'
  )
  assert.equal((await box(now.uid)).messages[0]!.text, 'to you')
  assert.equal((await box(y.uid)).messages[0]!.text, 'from you')
})

test('restore: a new key stops the old one', async () => {
  const a = await db.cat('A')
  const [k1, k2] = [key(), key()]
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: hash(k1) })
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: hash(k2) })
  const other = await db.user()
  assert.equal((await db.rpc<Sent>(other, 'restore_cat', { p_key: k1 })).status, 'not_found')
  assert.equal((await db.rpc<Sent>(other, 'restore_cat', { p_key: k2 })).status, 'ok')
})

test('restore over a cat that already made friends: both lists are kept, a block wins', async () => {
  const [old, now, both, onlyOld, onlyNew, hostile] = await Promise.all(
    ['old', 'now', 'both', 'onlyOld', 'onlyNew', 'hostile'].map((n) => db.cat(n))
  )
  const k = key()
  await db.rpc(old!.uid, 'set_recovery_key', { p_hash: hash(k) })
  await db.friends(old!, both!)
  await db.friends(now!, both!)
  await db.friends(old!, onlyOld!)
  await db.friends(now!, onlyNew!)
  await db.friends(old!, hostile!)
  await db.friends(now!, hostile!)
  await db.friends(old!, now!)
  const row = (
    await db.as<{ id: number; friend_code: string }>(hostile!.uid, 'select * from stray.friends_overview()')
  ).find((r) => r.friend_code === now!.code)!
  await db.rpc(hostile!.uid, 'respond_friend', { p_id: row.id, p_action: 'block' })
  assert.equal((await db.rpc<Sent>(now!.uid, 'restore_cat', { p_key: k })).status, 'ok')
  assert.deepEqual(
    (await overview(now!.uid)).map((f) => f.friend_code).sort(),
    [both!, onlyOld!, onlyNew!].map((c) => c.code).sort()
  )
  assert.equal((await send(now!.uid, hostile!.uid, 'hi')).status, 'not_friend')
})

test('forget me: nothing of yours is left, but a block on you is', async () => {
  const { a, b } = await pair()
  const c = await db.cat('C')
  await db.friends(a, c)
  const row = (await db.as<{ id: number }>(c.uid, 'select * from stray.friends_overview()'))[0]!
  await db.rpc(c.uid, 'respond_friend', { p_id: row.id, p_action: 'block' })
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: hash(key()) })
  await send(b.uid, a.uid, 'x')
  await db.rpc(a.uid, 'forget_me')
  assert.equal(await db.rpc(a.uid, 'cat_state'), 'none')
  assert.equal((await overview(b.uid)).length, 0)
  for (const t of ['pets', 'cat_keys', 'chat_prefs', 'cat_moves'])
    assert.equal((await db.pg.query(`select 1 from stray.${t} where user_id = $1`, [a.uid])).rows.length, 0, t)
  assert.equal(
    (await db.pg.query('select 1 from stray.friendships where $1 in (requester, addressee)', [a.uid])).rows.length,
    1
  )
})

test('channels: only the two friends may listen, only the speaker may write (001, never run in a test before)', async () => {
  const { a, b } = await pair()
  const c = await db.cat('C')
  const may = async (uid: string, topic: string, writing: boolean): Promise<boolean> =>
    db.rpc<boolean>(uid, 'may_use_pet_channel', { topic, writing })
  assert.equal(await may(a.uid, `pet:${a.uid}`, true), true)
  assert.equal(await may(b.uid, `pet:${a.uid}`, false), true)
  assert.equal(await may(b.uid, `pet:${a.uid}`, true), false)
  assert.equal(await may(c.uid, `pet:${a.uid}`, false), false)
  assert.equal(await may(a.uid, `pet:${a.uid}:${b.uid}`, true), true)
  assert.equal(await may(b.uid, `pet:${a.uid}:${b.uid}`, true), false)
  assert.equal(await may(c.uid, `pet:${a.uid}:${b.uid}`, false), false)
  assert.equal(await may(a.uid, `pet:${randomUUID()}:${a.uid}`, false), false)
})

test('recovery keys: shape, forgiving input, no look-alikes', () => {
  const k = key()
  assert.match(k, /^[0-9a-z]{28}$/)
  assert.doesNotMatch(k, /[ilou]/)
  assert.equal(normalizeRecoveryKey(` ${formatRecoveryKey(k).toUpperCase()} `), k)
  assert.equal(formatRecoveryKey(k).split('-').length, 7)
  assert.equal(normalizeRecoveryKey(k.slice(1)), null)
  assert.equal(normalizeRecoveryKey('otter-comet-42'), null)
  assert.equal(new Set(Array.from({ length: 200 }, key)).size, 200)
})

test('a cat name from the server is shown without line breaks, direction tricks or as nothing at all', () => {
  assert.equal(shownName('Biscuit', 'otter-comet-42'), 'Biscuit')
  assert.equal(shownName('\u202Eevil\nline', 'otter-comet-42'), 'evil line')
  for (const v of ['\u200B\u200B', '', null, 7]) assert.equal(shownName(v, 'otter-comet-42'), 'otter-comet-42')
})
