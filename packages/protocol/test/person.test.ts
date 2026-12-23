// Migration 004: a name for the person next to the name of the cat.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DEFAULT_APPEARANCE, generateRecoveryKey } from '../src/index.js'
import { openDb, type Db } from './db.js'

const FILES = new URL('../../supabase/migrations/', import.meta.url)
const file = (name: string): string => readFileSync(new URL(name, FILES), 'utf8')
const sql004 = file('004_person_name.sql')
let db: Db
before(async () => {
  db = await openDb(FILES)
})
after(() => db.pg.close())

type Cat = { uid: string; code: string }
type Row = { id: number; kind: string; user_id: string; pet_name: string; person_name: string | null }
const list = (c: Cat): Promise<Row[]> => db.as<Row>(c.uid, 'select * from stray.friends_list()')
const name = (c: Cat, to: string | null): Promise<string | null> => db.rpc(c.uid, 'set_person_name', { p_name: to })
const seen = async (c: Cat, other: Cat): Promise<string | null | undefined> =>
  (await list(c)).find((r) => r.user_id === other.uid)?.person_name
const respond = async (c: Cat, other: Cat, action: string): Promise<void> => {
  const row = (await list(c)).find((r) => r.user_id === other.uid)!
  await db.rpc(c.uid, 'respond_friend', { p_id: row.id, p_action: action })
}
const count = async (uid: string): Promise<number> =>
  (await db.pg.query('select 1 from stray.people where user_id = $1', [uid])).rows.length

test('004 stays in the stray schema, drops nothing, and can be run twice', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await db.friends(a, b)
  await name(b, 'Bea')
  await db.pg.exec(sql004)
  assert.equal(await seen(a, b), 'Bea')
  const live = sql004.slice(0, sql004.indexOf('ROLLBACK (do not run')).replace(/--.*$/gm, '')
  assert.doesNotMatch(live, /\bdrop\b/i)
  for (const m of live.matchAll(/(?:create table if not exists|create or replace function|alter table) (\w+)\./g))
    assert.equal(m[1], 'stray')
})

test('004 goes on top of a server that is in use, and its rollback leaves 003 working', async () => {
  const old = await openDb(FILES, 3)
  try {
    const [a, b] = [await old.cat('A'), await old.cat('B')]
    await old.friends(a, b)
    await old.pg.exec(sql004)
    assert.equal(await old.rpc(a.uid, 'set_person_name', { p_name: 'Ann' }), 'Ann')
    const sql003 = file('003_change_code.sql')
    const from = sql003.indexOf('create or replace function stray.forget_me')
    await old.pg.exec(sql003.slice(from, sql003.indexOf('$$;', from) + 3))
    const back = sql004.slice(sql004.indexOf('-- begin;'), sql004.indexOf('-- commit;') + 10)
    await old.pg.exec(back.replace(/^-- ?/gm, ''))
    assert.equal((await old.as(a.uid, 'select * from stray.friends_overview()')).length, 1)
    await old.rpc(a.uid, 'forget_me')
    assert.equal((await old.as(b.uid, 'select * from stray.friends_overview()')).length, 0)
  } finally {
    await old.pg.close()
  }
})

test('a name is set, changed, asked for and deleted; control characters go and it is cut', async () => {
  const a = await db.cat('A')
  assert.equal(await name(a, null), null)
  assert.equal(await name(a, '  Ann\n\u0007 '), 'Ann')
  assert.equal(await name(a, null), 'Ann')
  assert.equal(await name(a, 'x'.repeat(5000)), 'x'.repeat(24))
  assert.equal(await name(a, ' \t '), null)
  assert.equal(await count(a.uid), 0)
  const nobody = await db.user()
  assert.equal(await db.rpc(nobody, 'set_person_name', { p_name: 'No cat' }), null)
  assert.equal(await count(nobody), 0)
})

test('who reads it: friends, and whoever you ask; not who asks you, and nobody in a block', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await name(a, 'Ann')
  await name(b, 'Bea')
  await db.rpc(a.uid, 'send_friend_request', { p_code: b.code })
  assert.equal(await seen(b, a), 'Ann')
  assert.equal(await seen(a, b), null, 'typing a code tells nothing about its owner')
  await respond(b, a, 'accept')
  assert.equal(await seen(a, b), 'Bea')
  await respond(a, b, 'block')
  assert.equal(await seen(a, b), null)
  assert.equal(await seen(b, a), undefined)
  await assert.rejects(db.as(a.uid, 'select * from stray.people'), /permission denied/)
  await assert.rejects(db.as(null, 'select * from stray.friends_list()'), /permission denied/)
  await assert.rejects(db.rpc(null, 'set_person_name', { p_name: 'x' }), /permission denied/)
})

test('the name stays with a new friend code, moves with the recovery key, and goes with everything else', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await db.friends(a, b)
  await name(a, 'Ann')
  await db.rpc(a.uid, 'change_friend_code')
  assert.equal(await seen(b, a), 'Ann')

  const key = generateRecoveryKey((n) => randomBytes(n))
  await db.rpc(a.uid, 'set_recovery_key', { p_hash: createHash('sha256').update(key).digest('hex') })
  const pc2 = await db.cat('New')
  await name(pc2, 'Somebody')
  await db.rpc(pc2.uid, 'restore_cat', { p_key: key })
  assert.equal(await name(pc2, null), 'Ann')
  assert.equal(await seen(b, pc2), 'Ann')
  assert.equal(await count(a.uid), 0)
  assert.equal(await name(a, 'Ghost'), null, 'the old sign-in has no cat')

  await db.rpc(pc2.uid, 'forget_me')
  assert.equal(await count(pc2.uid), 0)
})

test('the list is friends_overview with one more column', async () => {
  const [a, b] = [await db.cat('A'), await db.cat('B')]
  await db.friends(a, b)
  const old = await db.as(a.uid, 'select * from stray.friends_overview()')
  const now = (await list(a)).map(({ person_name: _, ...rest }) => rest)
  assert.deepEqual(now, old)
  assert.deepEqual((old[0] as { appearance: unknown }).appearance, DEFAULT_APPEARANCE)
})
