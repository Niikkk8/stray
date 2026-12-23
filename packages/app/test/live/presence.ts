// Live check, run by hand: two throwaway anonymous users on the real project, one of them losing its
// connection. Needs the project URL and publishable key the build uses. Not part of `npm test`.
//   npm run live -w @stray/app -- <folder that keeps the two sign-ins between runs>
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_APPEARANCE } from '@stray/protocol'
import { SupabaseTransport, type KeyStore } from '../../src/friends/supabase'
import { realClock } from '../../src/friends/transport'

declare const __STRAY_SUPABASE_URL__: string
declare const __STRAY_SUPABASE_KEY__: string

const dir = process.argv[2]
if (!dir) throw new Error('give a folder for the two test sign-ins')

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(what: string, ok: () => boolean, ms = 45_000): Promise<boolean> {
  const t0 = Date.now()
  while (!ok() && Date.now() - t0 < ms) await wait(200)
  console.log(`${ok() ? 'ok  ' : 'FAIL'} ${what} (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
  if (!ok()) process.exitCode = 1
  return ok()
}

/** What the network does to a laptop that slept: the socket is gone without a goodbye. */
interface Internals {
  db: { realtime: { socketAdapter: { getSocket(): { conn: { terminate(): void } } } } }
}

export function cat(name: string): SupabaseTransport {
  const file = join(dir!, `${name}.json`)
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
    } catch {
      return {}
    }
  }
  return new SupabaseTransport({
    url: __STRAY_SUPABASE_URL__,
    publishableKey: __STRAY_SUPABASE_KEY__,
    storage: {
      getItem: (k) => read()[k] ?? null,
      setItem: (k, v) => writeFileSync(file, JSON.stringify({ ...read(), [k]: v })),
      removeItem: () => undefined
    },
    keys: {
      get: () => JSON.parse(read().recovery ?? 'null') as ReturnType<KeyStore['get']>,
      set: (v) => writeFileSync(file, JSON.stringify({ ...read(), recovery: JSON.stringify(v) }))
    },
    clock: realClock,
    rnd: Math.random,
    log: (t) => console.log(`     [${name}] ${t}`)
  })
}
const me = (name: string, person = '') => ({ userId: '', code: '', name, person, appearance: DEFAULT_APPEARANCE })

async function main(): Promise<void> {
  const a = cat('TestA')
  const b = cat('TestB')
  await a.connect(me('TestA'))
  await b.connect(me('TestB'))
  if (!a.isFriend(b.code!)) {
    await a.requestFriend(b.code!)
    await b.refresh()
    const row = b.friends.find((f) => f.code === a.code && f.kind === 'incoming')
    if (row) await b.respond(row.id, 'accept')
  }
  let got: string[] = []
  b.onMessage((from, event) => {
    if (from === a.code) got.push(event)
  })
  await until('A sees B online', () => a.isOnline(b.code!))
  await until('B sees A online', () => b.isOnline(a.code!))

  console.log('A loses its connection, as after sleep')
  ;(a as unknown as Internals).db.realtime.socketAdapter.getSocket().conn.terminate()
  await until('B notices A went away', () => !b.isOnline(a.code!), 20_000)
  await until('A sees B online again', () => a.isOnline(b.code!))
  // before A says anything: a message would count as a sign of life
  await until('B sees A online again', () => b.isOnline(a.code!))
  a.sendVisit(b.code!, { type: 'shoo', visitId: 'live' })
  await until('a message from A reaches B', () => got.includes('shoo'))

  got = []
  await a.disconnect()
  await b.disconnect()
  setTimeout(() => process.exit(), 500)
}
void main()
