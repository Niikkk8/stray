// A local Postgres (PGlite, in this process) with the few Supabase objects the migrations lean on:
// auth.users, auth.uid(), the two roles and realtime.messages. It runs the real migration files, so the
// row level security and the functions are tested as written. It is not Supabase: Realtime and PostgREST
// themselves are not here.
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { DEFAULT_APPEARANCE } from '../src/index.js'

const STUBS = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
  create schema realtime;
  grant usage on schema realtime to authenticated;
  create table realtime.messages (id bigint generated always as identity, topic text, extension text);
  alter table realtime.messages enable row level security;
  grant select, insert on realtime.messages to authenticated;
  create function realtime.topic() returns text language sql stable as
    $$ select nullif(current_setting('realtime.topic', true), '') $$;
`

export interface Db {
  pg: PGlite
  /** a new anonymous user */
  user(): Promise<string>
  /** runs a query as that signed-in user, the way PostgREST does; null = not signed in */
  as<T = Record<string, unknown>>(uid: string | null, sql: string, args?: unknown[]): Promise<T[]>
  /** calls stray.<fn> as that user and returns its value */
  rpc<T = unknown>(uid: string | null, fn: string, args?: Record<string, unknown>): Promise<T>
  /** a user with a cat; returns the id and the friend code */
  cat(name: string): Promise<{ uid: string; code: string }>
  friends(a: { uid: string; code: string }, b: { uid: string; code: string }): Promise<void>
}

/** `files`: the folder with the migrations. `upTo`: stop after this one, to test an older server. */
export async function openDb(files: URL, upTo: 1 | 2 | 3 | 4 = 4): Promise<Db> {
  const pg = new PGlite()
  await pg.exec(STUBS)
  const run = async (f: string): Promise<void> => void (await pg.exec(readFileSync(new URL(f, files), 'utf8')))
  await run('001_friends.sql')
  if (upTo >= 2) await run('002_chat_and_restore.sql')
  if (upTo >= 3) await run('003_change_code.sql')
  if (upTo >= 4) await run('004_person_name.sql')

  const as: Db['as'] = async <T>(uid: string | null, sql: string, args: unknown[] = []) =>
    pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.sub', $1, true)`, [uid ?? ''])
      await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`)
      return (await tx.query<T>(sql, args)).rows
    })
  const db: Db = {
    pg,
    as,
    user: async () => {
      const id = randomUUID()
      await pg.query('insert into auth.users (id) values ($1)', [id])
      return id
    },
    rpc: async <T>(uid: string | null, fn: string, args: Record<string, unknown> = {}) => {
      const names = Object.keys(args)
      const sql = `select stray.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as v`
      return (await as<{ v: T }>(uid, sql, Object.values(args)))[0]!.v
    },
    cat: async (name) => {
      const uid = await db.user()
      const code = await db.rpc<string>(uid, 'upsert_my_pet', {
        p_name: name,
        p_appearance: DEFAULT_APPEARANCE,
        p_level: 1
      })
      return { uid, code }
    },
    friends: async (a, b) => {
      await db.rpc(a.uid, 'send_friend_request', { p_code: b.code })
      await db.rpc(b.uid, 'send_friend_request', { p_code: a.code })
    }
  }
  return db
}
