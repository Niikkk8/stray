// Migration 003: changing a friend code, and the lockout for wrong ones.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CODE_CHANGES_PER_DAY, WRONG_CODES_PER_HOUR, generateRecoveryKey, isValidCode } from '../src/index.js'
import { openDb, type Db } from './db.js'

const FILES = new URL('../../supabase/migrations/', import.meta.url)
const sql003 = readFileSync(new URL('003_change_code.sql', FILES), 'utf8')
let db: Db
before(async () => {
  db = await openDb(FILES)
})
after(() => db.pg.close())

type Cat = { uid: string; code: string }
type Row = { id: number; kind: string; user_id: string; friend_code: string }
const list = (c: Cat): Promise<Row[]> => db.as<Row>(c.uid, 'select * from stray.friends_overview()')
const ask = (c: Cat, code: string): Promise<string> => db.rpc<string>(c.uid, 'send_friend_request', { p_code: code })
const change = (c: Cat) => db.rpc<{ status: string; code?: string }>(c.uid, 'change_friend_code')
const respond = async (c: Cat, other: Cat, action: string): Promise<void> => {
  const row = (await list(c)).find((r) => r.user_id === other.uid)!
  await db.rpc(c.uid, 'respond_friend', { p_id: row.id, p_action: action })
}

test('003 stays in the stray schema, drops nothing, and can be run twice', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await db.friends(a, b)
  await db.pg.exec(sql003)
  assert.equal((await list(a))[0]!.kind, 'friend')
  const live = sql003.slice(0, sql003.indexOf('ROLLBACK (do not run')).replace(/--.*$/gm, '')
  assert.doesNotMatch(live, /\bdrop\b/i)
  for (const m of live.matchAll(/(?:create table if not exists|create or replace function|alter table) (\w+)\./g))
    assert.equal(m[1], 'stray')
  assert.ok(live.includes(`interval '1 day') >= ${CODE_CHANGES_PER_DAY}`))
  assert.ok(live.includes(`interval '1 hour') >= ${WRONG_CODES_PER_HOUR}`))
})

test('003 goes on top of a server that is in use, and its rollback leaves 002 working', async () => {
  const old = await openDb(FILES, 2)
  try {
    const [a, b] = [await old.cat('A'), await old.cat('B')]
    await old.friends(a, b)
    await old.pg.exec(sql003)
    const r = await old.rpc<{ status: string; code: string }>(a.uid, 'change_friend_code')
    assert.equal(r.status, 'ok')
    for (const [file, names] of [
      ['001_friends.sql', ['send_friend_request', 'friends_overview']],
      ['002_chat_and_restore.sql', ['restore_cat', 'forget_me']]
    ] as const) {
      const sql = readFileSync(new URL(file, FILES), 'utf8')
      for (const fn of names) {
        const from = sql.indexOf(`create or replace function stray.${fn}`)
        await old.pg.exec(sql.slice(from, sql.indexOf('$$;', from) + 3))
      }
    }
    const back = sql003.slice(sql003.indexOf('-- begin;'), sql003.indexOf('-- commit;') + 10)
    await old.pg.exec(back.replace(/^-- ?/gm, ''))
    const c = await old.cat('C')
    assert.equal(await old.rpc(c.uid, 'send_friend_request', { p_code: r.code }), 'sent')
    assert.equal((await old.as(a.uid, 'select * from stray.friends_overview()')).length, 2)
  } finally {
    await old.pg.close()
  }
})

test('a new code: the old one is dead, friends stay and see the new one, the cat is the same', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await db.friends(a, b)
  const id = (await list(b))[0]!.id
  const r = await change(a)
  assert.equal(r.status, 'ok')
  assert.ok(isValidCode(r.code!))
  assert.notEqual(r.code, a.code)
  assert.deepEqual(
    (await list(b)).map((f) => [f.id, f.kind, f.user_id, f.friend_code]),
    [[id, 'friend', a.uid, r.code]]
  )
  const c = await db.cat('C')
  assert.equal(await ask(c, a.code), 'not_found')
  assert.equal(await ask(c, r.code!), 'sent')
  // the app says its name and look on every start: that must not bring the old code back
  const pet = (
    await db.pg.query<{ pet_name: string; friend_code: string }>(
      'select pet_name, friend_code from stray.pets where user_id = $1',
      [a.uid]
    )
  ).rows
  assert.deepEqual(pet, [{ pet_name: 'A', friend_code: r.code }])
})

test('a blocked stranger with a new account and the old code gets nowhere', async () => {
  const [me, stranger] = [await db.cat('Me'), await db.cat('Stranger')]
  await ask(stranger, me.code)
  await respond(me, stranger, 'block')
  const again = await db.cat('Stranger2')
  assert.equal(await ask(again, me.code), 'sent', 'the problem this solves')
  const r = await change(me)
  // the open request of the second account is gone, so it cannot read the new code in its own list
  assert.deepEqual(await list(again), [])
  assert.deepEqual(await list(stranger), [])
  assert.equal(await ask(await db.cat('Stranger3'), me.code), 'not_found')
  assert.equal(await ask(stranger, r.code!), 'not_found', 'the block outlives the code')
  assert.deepEqual(
    (await list(me)).map((f) => f.kind),
    ['blocked']
  )
})

test('blocking somebody is not a way to follow their new code', async () => {
  const [me, stalker] = [await db.cat('Me'), await db.cat('Stalker')]
  await db.friends(me, stalker)
  await respond(stalker, me, 'block')
  await change(me)
  await change(me)
  assert.equal((await list(stalker))[0]!.friend_code, me.code)
  await respond(stalker, me, 'unblock')
  assert.deepEqual(await list(stalker), [])
  await assert.rejects(db.as(stalker.uid, 'select blocked_code from stray.friendships'), /permission denied/)
  assert.deepEqual(await db.as(stalker.uid, 'select friend_code from stray.pets where user_id = $1', [me.uid]), [])
})

test('your own open requests survive a new code', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await ask(a, b.code)
  await change(a)
  await respond(b, a, 'accept')
  assert.equal((await list(a))[0]!.kind, 'friend')
})

test('the recovery key and waiting messages survive a new code', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await db.friends(a, b)
  const key = generateRecoveryKey((n) => randomBytes(n))
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: createHash('sha256').update(key).digest('hex') })
  await db.rpc(b.uid, 'send_chat', { p_to: a.uid, p_body: 'still here' })
  const r = await change(a)
  assert.equal((await db.rpc<{ messages: unknown[] }>(a.uid, 'chat_sync')).messages.length, 1)
  const fresh = await db.user()
  const back = await db.rpc<{ status: string; code: string }>(fresh, 'restore_cat', { p_key: key })
  assert.deepEqual([back.status, back.code], ['ok', r.code])
  // the sign-in it left has no cat to change
  assert.deepEqual(await change(a), { status: 'no_cat' })
  assert.equal(await db.rpc(a.uid, 'cat_state'), 'moved')
})

test('a cat that comes back with its key does not show its code to who asked or blocked the cat before it', async () => {
  const key = generateRecoveryKey((n) => randomBytes(n))
  const [mine, temp] = [await db.cat('Mine'), await db.cat('Temp')]
  const [asked, blocker, waiting] = [await db.cat('Asked'), await db.cat('Blocker'), await db.cat('Waiting')]
  await db.rpc(mine.uid, 'set_recovery_key', { p_hash: createHash('sha256').update(key).digest('hex') })
  await ask(waiting, mine.code)
  await ask(asked, temp.code)
  await db.friends(blocker, temp)
  await respond(blocker, temp, 'block')
  assert.equal((await db.rpc<{ status: string }>(temp.uid, 'restore_cat', { p_key: key })).status, 'ok')
  assert.deepEqual(await list(asked), [])
  assert.deepEqual(
    (await list(blocker)).map((r) => r.friend_code),
    [temp.code]
  )
  // who asked the cat itself still waits for an answer
  assert.deepEqual(
    (await list(temp)).map((r) => [r.kind, r.user_id]),
    [['incoming', waiting.uid]]
  )
})

test('a few changes a day, and only for yourself', async () => {
  const a = await db.cat('A')
  for (let i = 0; i < CODE_CHANGES_PER_DAY; i++) assert.equal((await change(a)).status, 'ok')
  assert.deepEqual(await change(a), { status: 'limit' })
  // deleting the cat does not reset the count
  await db.rpc(a.uid, 'forget_me')
  await db.rpc(a.uid, 'upsert_my_pet', {
    p_name: 'A',
    p_appearance: { coat: 'ginger', pattern: 'tabby', eyes: 'green', accessory: 'none' },
    p_level: 1
  })
  assert.deepEqual(await change(a), { status: 'limit' })
  await db.pg.query(`update stray.code_log set at = at - interval '25 hours' where user_id = $1`, [a.uid])
  assert.equal((await change(a)).status, 'ok')
  assert.equal((await db.pg.query('select 1 from stray.code_log where user_id = $1', [a.uid])).rows.length, 1)
  await assert.rejects(db.rpc(null, 'change_friend_code'), /permission denied/)
  await assert.rejects(db.rpc(a.uid, 'purge_code_log'), /permission denied/)
  await assert.rejects(db.as(a.uid, 'select * from stray.code_log'), /permission denied/)
  await assert.rejects(db.as(a.uid, 'delete from stray.code_log'), /permission denied/)
})

test('wrong codes lock the lookup, for right codes as well, and only for that person', async () => {
  const [a, victim, other] = [await db.cat('Mallory'), await db.cat('Victim'), await db.cat('Other')]
  for (let i = 0; i < WRONG_CODES_PER_HOUR - 1; i++) assert.equal(await ask(a, `able-able-${10 + i}`), 'not_found')
  // right ones do not count
  assert.equal(await ask(a, other.code), 'sent')
  assert.equal(await ask(a, other.code), 'already')
  assert.equal(await ask(a, a.code), 'self')
  assert.equal(await ask(a, 'not a code'), 'not_found')
  assert.equal(await ask(a, victim.code), 'limit')
  assert.equal(await ask(a, 'able-able-99'), 'limit')
  assert.equal(await ask(a, a.code), 'limit')
  assert.equal(await ask(other, victim.code), 'sent')
  // asking while locked does not make it longer
  assert.equal((await db.pg.query('select 1 from stray.code_log where user_id = $1', [a.uid])).rows.length, 10)
  await db.pg.query(`update stray.code_log set at = at - interval '61 minutes' where user_id = $1`, [a.uid])
  assert.equal(await ask(a, victim.code), 'sent')
})

test('the lockout does not tell a blocked person that they are blocked', async () => {
  const [me, blocked] = [await db.cat('Me'), await db.cat('Blocked')]
  await db.friends(me, blocked)
  await respond(me, blocked, 'block')
  for (let i = 0; i < WRONG_CODES_PER_HOUR; i++) assert.equal(await ask(blocked, me.code), 'not_found')
  assert.equal(await ask(blocked, me.code), 'limit')
})
