// A stand-in for the Supabase project, on a random local port: anonymous sign-in, the RPC endpoint on a
// local Postgres running the real migrations, and enough of Realtime (Phoenix protocol 2.0.0) for private
// channels, presence and broadcast, with the channel rules asked of the same SQL. Written from what
// realtime-js sends; the real service is checked by hand with test/live.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'
import { openDb, type Db } from '../../protocol/test/db'

interface Sub {
  ws: WebSocket
  uid: string
  joinRef: string
  presenceKey: string
  tracked: boolean
}

const jwt = (uid: string): string =>
  ['{"alg":"none"}', JSON.stringify({ sub: uid, exp: 4_000_000_000 }), 'x']
    .map((p) => Buffer.from(p).toString('base64url'))
    .join('.')
const uidOf = (token: string): string =>
  (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString() || '{}') as { sub: string }).sub

export class FakeSupabase {
  db!: Db
  private http!: Server
  private wss!: WebSocketServer
  private topics = new Map<string, Set<Sub>>()
  private sockets = new Map<WebSocket, string>()
  /** answer a channel join with an error, once per entry (matched on the topic) */
  denyJoin: ((topic: string, uid: string) => boolean)[] = []
  /** status for the next token renewals */
  refreshStatus = 200
  /** answers of these functions get lost: done on the server, an error for the app. Once per entry. */
  loseAnswer: string[] = []
  /** seconds a sign-in is valid */
  expiresIn = 3600
  signups = 0
  /** how often each function was called */
  calls = new Map<string, number>()
  url = ''

  static async start(upTo: 1 | 2 | 3 | 4 = 4, port = 0): Promise<FakeSupabase> {
    const f = new FakeSupabase()
    f.db = await openDb(pathToFileURL(join(process.cwd(), '..', 'protocol', 'supabase', 'migrations') + '/'), upTo)
    f.http = createServer((req, res) => {
      void f.handle(req).then(
        ({ status, body }) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(body))
        },
        (e: Error) => {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ message: e.message, code: 'P0001' }))
        }
      )
    })
    f.wss = new WebSocketServer({ server: f.http })
    f.wss.on('connection', (ws) => {
      ws.on('message', (data, binary) => void f.frame(ws, data as Buffer, binary))
      ws.on('close', () => f.dropped(ws))
    })
    await new Promise<void>((r) => f.http.listen(port, '127.0.0.1', r))
    f.url = `http://127.0.0.1:${(f.http.address() as AddressInfo).port}`
    return f
  }
  async stop(): Promise<void> {
    for (const c of this.wss.clients) c.terminate()
    this.wss.close()
    this.http.closeAllConnections()
    await new Promise((r) => this.http.close(r))
    await this.db.pg.close()
  }

  private session(uid: string): Record<string, unknown> {
    return {
      access_token: jwt(uid),
      token_type: 'bearer',
      expires_in: this.expiresIn,
      expires_at: Math.floor(Date.now() / 1000) + this.expiresIn,
      refresh_token: `refresh-${uid}`,
      user: { id: uid, aud: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: '' }
    }
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    let raw = ''
    for await (const c of req) raw += String(c)
    const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>
    const path = (req.url ?? '').split('?')[0]!
    if (path === '/auth/v1/signup') {
      this.signups++
      return { status: 200, body: this.session(await this.db.user()) }
    }
    if (path === '/auth/v1/token') {
      if (this.refreshStatus !== 200) return { status: this.refreshStatus, body: { message: 'no', code: 'x' } }
      return { status: 200, body: this.session(String(body.refresh_token).slice('refresh-'.length)) }
    }
    const uid = uidOf((req.headers.authorization ?? '').replace('Bearer ', ''))
    if (path === '/realtime/v1/api/broadcast') {
      for (const m of body.messages as { topic: string; event: string; payload: unknown }[])
        if (await this.may(uid, m.topic, true)) this.fanOut(m.topic, null, m.event, m.payload)
      return { status: 202, body: {} }
    }
    const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(path)?.[1]
    if (!fn) return { status: 404, body: {} }
    const known = await this.db.pg.query(
      `select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'stray' and p.proname = $1`,
      [fn]
    )
    if (known.rows.length === 0) return { status: 404, body: { code: 'PGRST202', message: `no function ${fn}` } }
    this.calls.set(fn, (this.calls.get(fn) ?? 0) + 1)
    if (fn === 'friends_overview' || fn === 'friends_list')
      return { status: 200, body: await this.db.as(uid, `select * from stray.${fn}()`) }
    const answer = await this.db.rpc(uid, fn, body)
    const lost = this.loseAnswer.indexOf(fn)
    if (lost >= 0) {
      this.loseAnswer.splice(lost, 1)
      return { status: 502, body: { message: 'bad gateway' } }
    }
    return { status: 200, body: answer }
  }

  private may(uid: string, topic: string, writing: boolean): Promise<boolean> {
    return this.db.rpc<boolean>(uid, 'may_use_pet_channel', { topic, writing })
  }

  private async frame(ws: WebSocket, data: Buffer, binary: boolean): Promise<void> {
    if (binary) {
      // kind, lengths of join ref, ref, topic, event and metadata, encoding, then those and the payload
      const [, jl, rl, tl, el, ml] = data
      let at = 7
      const take = (n: number): string => data.toString('utf8', at, (at += n))
      const [joinRef, ref, topic, event] = [take(jl!), take(rl!), take(tl!), take(el!)]
      take(ml!)
      return this.push(ws, joinRef, ref, topic, 'broadcast', { event, payload: JSON.parse(data.toString('utf8', at)) })
    }
    const [joinRef, ref, topic, event, payload] = JSON.parse(data.toString()) as [string, string, string, string, never]
    await this.push(ws, joinRef, ref, topic, event, payload)
  }

  private async push(
    ws: WebSocket,
    joinRef: string,
    ref: string,
    topic: string,
    event: string,
    p: {
      access_token?: string
      config?: { presence?: { key?: string } }
      event?: string
      payload?: unknown
    }
  ): Promise<void> {
    const reply = (status: 'ok' | 'error', response: unknown = {}): void =>
      ws.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status, response }]))
    if (topic === 'phoenix') return reply('ok')
    const name = topic.replace(/^realtime:/, '')
    const subs = this.topics.get(name) ?? new Set<Sub>()
    this.topics.set(name, subs)
    const sub = [...subs].find((s) => s.ws === ws)
    if (event === 'phx_join') {
      const uid = uidOf(p.access_token ?? '')
      const deny = this.denyJoin.findIndex((d) => d(name, uid))
      if (deny >= 0) this.denyJoin.splice(deny, 1)
      if (deny >= 0 || !(await this.may(uid, name, false))) return reply('error', { reason: 'Unauthorized' })
      if (sub) subs.delete(sub)
      this.sockets.set(ws, uid)
      subs.add({ ws, uid, joinRef, presenceKey: p.config?.presence?.key || uid, tracked: false })
      reply('ok', { postgres_changes: [] })
      ws.send(JSON.stringify([joinRef, null, topic, 'presence_state', this.presence(name)]))
      return
    }
    if (!sub) return reply('error', { reason: 'not joined' })
    if (event === 'phx_leave') {
      reply('ok')
      ws.send(JSON.stringify([joinRef, null, topic, 'phx_close', {}]))
      return this.remove(name, sub)
    }
    if (event === 'presence') {
      if (!(await this.may(sub.uid, name, true))) return reply('error')
      const metas = { [sub.presenceKey]: { metas: [{ phx_ref: `r-${sub.joinRef}` }] } }
      sub.tracked = p.event === 'track'
      this.diff(name, sub.tracked ? { joins: metas, leaves: {} } : { joins: {}, leaves: metas })
      return reply('ok')
    }
    if (event === 'broadcast') {
      if (!(await this.may(sub.uid, name, true))) return reply('error')
      this.fanOut(name, ws, p.event!, p.payload)
      return reply('ok')
    }
  }

  private presence(name: string): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const s of this.topics.get(name) ?? [])
      if (s.tracked) out[s.presenceKey] = { metas: [{ phx_ref: `r-${s.joinRef}` }] }
    return out
  }
  private diff(name: string, d: unknown): void {
    for (const s of this.topics.get(name) ?? [])
      s.ws.send(JSON.stringify([s.joinRef, null, `realtime:${name}`, 'presence_diff', d]))
  }
  private fanOut(name: string, except: WebSocket | null, event: string, payload: unknown): void {
    for (const s of this.topics.get(name) ?? [])
      if (s.ws !== except)
        s.ws.send(
          JSON.stringify([s.joinRef, null, `realtime:${name}`, 'broadcast', { type: 'broadcast', event, payload }])
        )
  }
  private remove(name: string, sub: Sub): void {
    this.topics.get(name)?.delete(sub)
    if (sub.tracked) {
      const ref = `r-${sub.joinRef}`
      this.diff(name, { joins: {}, leaves: { [sub.presenceKey]: { metas: [{ phx_ref: ref }] } } })
    }
  }
  private dropped(ws: WebSocket): void {
    for (const [name, subs] of this.topics) for (const s of [...subs]) if (s.ws === ws) this.remove(name, s)
    this.sockets.delete(ws)
  }

  /** What sleep does to a connection: gone, with no goodbye from the app. */
  cut(uid: string): void {
    for (const [ws, u] of this.sockets) if (u === uid) ws.terminate()
  }
  /** The server closes one channel for good, as it does when a sign-in runs out. */
  close(uid: string, name: string): void {
    for (const s of [...(this.topics.get(name) ?? [])])
      if (s.uid === uid) {
        s.ws.send(JSON.stringify([s.joinRef, null, `realtime:${name}`, 'phx_close', {}]))
        this.remove(name, s)
      }
  }
  hasJoined(uid: string, name: string): boolean {
    return [...(this.topics.get(name) ?? [])].some((s) => s.uid === uid)
  }
}
