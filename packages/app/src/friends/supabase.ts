// SupabaseTransport: friends over the internet. Runs in the main process.
//
// Only the project URL and the publishable key are ever here. Each install signs in anonymously, and
// the database rules (packages/protocol/supabase/migrations/001_friends.sql) decide what it may do.
//
// Channels, all private, and the topic says who is speaking so a message cannot be forged:
//   pet:<uid>           presence: the online dot. Only that user may write to it.
//   pet:<from>:<to>     visit messages one way. Only <from> may write, only the two may read.
// The sender of a message is the channel it arrived on, never anything in the payload.

import { createClient, type RealtimeChannel, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js'
import WebSocket from 'ws'
import { encodeVisitMessage, type Appearance, type VisitMessage } from '@stray/protocol'
import { backoffMs, type RelayFriend, type RelayStatus } from './relay/transport'
import type { Clock, FriendsTransport, IncomingHandler, Me } from './transport'

export interface SupabaseOptions {
  url: string
  publishableKey: string
  /** where the anonymous session is kept between runs */
  storage: SupportedStorage
  clock: Clock
  rnd: () => number
  log: (s: string) => void
  onCode?: (code: string) => void
}

/** Friends are learned by asking: a new request shows within this long. */
export const POLL_MS = 15_000

interface Links {
  presence: RealtimeChannel
  inbox: RealtimeChannel
  outbox: RealtimeChannel
  online: boolean
}
interface Row {
  id: number
  kind: RelayFriend['kind']
  user_id: string
  pet_name: string
  appearance: Appearance
  friend_code: string
}

export class SupabaseTransport implements FriendsTransport {
  readonly kind = 'supabase' as const
  status: RelayStatus = { state: 'idle' }
  friends: RelayFriend[] = []
  code: string | null = null
  private db: SupabaseClient<any, 'stray', any> | null = null // eslint-disable-line @typescript-eslint/no-explicit-any -- no generated types for this schema
  private uid: string | null = null
  private me: Me | null = null
  private own: RealtimeChannel | null = null
  private links = new Map<string, Links>()
  private handlers: IncomingHandler[] = []
  private statusCbs: ((s: RelayStatus) => void)[] = []
  private friendCbs: ((f: RelayFriend[]) => void)[] = []
  private timer: unknown = null
  private stopped = true
  private attempt = 0

  constructor(private o: SupabaseOptions) {}

  onStatus(cb: (s: RelayStatus) => void): () => void {
    this.statusCbs.push(cb)
    return () => {
      this.statusCbs = this.statusCbs.filter((x) => x !== cb)
    }
  }
  onFriends(cb: (f: RelayFriend[]) => void): () => void {
    this.friendCbs.push(cb)
    return () => {
      this.friendCbs = this.friendCbs.filter((x) => x !== cb)
    }
  }
  onMessage(fn: IncomingHandler): () => void {
    this.handlers.push(fn)
    return () => {
      this.handlers = this.handlers.filter((h) => h !== fn)
    }
  }
  private setStatus(s: RelayStatus): void {
    this.status = s
    if (s.state === 'failed') this.o.log(`online: failed (${s.reason})`)
    else if (s.state === 'connected') this.o.log('online: connected')
    for (const cb of this.statusCbs) cb(s)
  }
  private changed(): void {
    for (const cb of this.friendCbs) cb(this.friends)
  }

  async connect(me: Me): Promise<void> {
    this.me = me
    if (!this.stopped) return
    this.stopped = false
    await this.attemptConnect()
  }

  private async attemptConnect(): Promise<void> {
    if (this.stopped) return
    this.setStatus({ state: 'connecting', attempt: this.attempt })
    try {
      if (!this.o.url || !this.o.publishableKey) throw new Error('not set up in this build')
      this.db ??= createClient(this.o.url, this.o.publishableKey, {
        db: { schema: 'stray' },
        auth: { storage: this.o.storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
        // the ws package, so this works the same in Electron and under node's test runner
        realtime: { transport: WebSocket as never }
      })
      let session = (await this.db.auth.getSession()).data.session
      if (!session) {
        const r = await this.db.auth.signInAnonymously()
        if (r.error) throw new Error(r.error.message)
        session = r.data.session
      }
      if (!session) throw new Error('no session')
      this.uid = session.user.id
      await this.db.realtime.setAuth()
      await this.upsert()
      this.own = await this.join(`pet:${this.uid}`, { presence: { key: this.uid } })
      await this.own.track({ on: true })
      await this.refresh()
      this.attempt = 0
      this.setStatus({ state: 'connected', code: this.code ?? '' })
      this.schedule(POLL_MS)
    } catch (e) {
      if (this.stopped) return
      const reason = e instanceof Error ? e.message.slice(0, 80) : 'error'
      this.attempt++
      const inMs = backoffMs(this.attempt, this.o.rnd)
      this.setStatus({ state: 'reconnecting', inMs, reason, attempt: this.attempt })
      this.o.log(`online: ${reason}`)
      this.timer = this.o.clock.setTimeout(() => void this.attemptConnect(), inMs)
    }
  }

  private schedule(ms: number): void {
    this.timer = this.o.clock.setTimeout(() => {
      void this.refresh().finally(() => {
        if (!this.stopped) this.schedule(POLL_MS)
      })
    }, ms)
  }

  /** Subscribes a private channel and resolves once the server let us in. */
  private join(
    topic: string,
    config: Record<string, unknown> = {},
    setup?: (c: RealtimeChannel) => void
  ): Promise<RealtimeChannel> {
    const channel = this.db!.channel(topic, {
      config: { private: true, broadcast: { self: false, ack: true }, ...config }
    })
    setup?.(channel)
    return new Promise((resolve, reject) => {
      channel.subscribe((status, err) => {
        if (status === 'SUBSCRIBED') resolve(channel)
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(new Error(err?.message ?? status))
      })
    })
  }

  private async upsert(): Promise<void> {
    const me = this.me!
    const r = await this.db!.rpc('upsert_my_pet', {
      p_name: me.name.slice(0, 24),
      p_appearance: me.appearance,
      p_level: 1
    })
    if (r.error) throw new Error(r.error.message)
    this.code = r.data as string
    this.o.onCode?.(this.code)
  }

  async updateMe(me: Me): Promise<void> {
    this.me = me
    if (this.status.state === 'connected')
      await this.upsert().catch((e: unknown) => this.o.log(`online: update ${(e as Error).message}`))
  }

  async refresh(): Promise<void> {
    if (!this.db || !this.uid) return
    const r = await this.db.rpc('friends_overview')
    if (r.error) {
      this.o.log(`online: friends ${r.error.message}`)
      return
    }
    const rows = r.data as Row[]
    const accepted = new Set(rows.filter((x) => x.kind === 'friend').map((x) => x.user_id))
    for (const [uid, link] of this.links)
      if (!accepted.has(uid)) {
        this.links.delete(uid)
        await this.leave(link)
      }
    for (const uid of accepted)
      if (!this.links.has(uid))
        await this.link(uid).catch((e: unknown) => this.o.log(`online: join ${(e as Error).message}`))
    this.friends = rows.map((x) => ({
      id: x.id,
      kind: x.kind,
      uid: x.user_id,
      code: x.friend_code,
      name: x.pet_name,
      online: this.links.get(x.user_id)?.online ?? false,
      appearance: x.appearance
    }))
    this.changed()
  }

  private async link(uid: string): Promise<void> {
    const link = { online: false } as Links
    link.presence = await this.join(`pet:${uid}`, {}, (c) => {
      c.on('presence', { event: 'sync' }, () => {
        link.online = Object.keys(c.presenceState()).includes(uid)
        this.friends = this.friends.map((f) => (f.uid === uid ? { ...f, online: link.online } : f))
        this.changed()
      })
    })
    link.inbox = await this.join(`pet:${uid}:${this.uid}`, {}, (c) => {
      c.on('broadcast', { event: '*' }, (m: { event: string; payload?: unknown }) => {
        const f = this.friends.find((x) => x.uid === uid && x.kind === 'friend')
        if (!f) return
        for (const h of [...this.handlers]) h(f.code, m.event, m.payload)
      })
    })
    link.outbox = await this.join(`pet:${this.uid}:${uid}`)
    this.links.set(uid, link)
  }

  private async leave(link: Links): Promise<void> {
    for (const c of [link.presence, link.inbox, link.outbox]) await this.db?.removeChannel(c)
  }

  async requestFriend(code: string): Promise<string> {
    if (!this.db || this.status.state !== 'connected') return 'offline'
    const r = await this.db.rpc('send_friend_request', { p_code: code })
    if (r.error) return r.error.message.slice(0, 40)
    await this.refresh()
    return r.data as string
  }

  async respond(
    friendId: number,
    action: 'accept' | 'decline' | 'remove' | 'block' | 'cancel' | 'unblock'
  ): Promise<string> {
    if (!this.db || this.status.state !== 'connected') return 'offline'
    const r = await this.db.rpc('respond_friend', { p_id: friendId, p_action: action })
    if (r.error) return r.error.message.slice(0, 40)
    await this.refresh()
    return 'ok'
  }

  isOnline(code: string): boolean {
    return this.friends.some((f) => f.code === code && f.kind === 'friend' && f.online)
  }
  isFriend(code: string): boolean {
    return this.friends.some((f) => f.code === code && f.kind === 'friend')
  }

  sendVisit(toCode: string, msg: VisitMessage): void {
    const f = this.friends.find((x) => x.code === toCode && x.kind === 'friend')
    const link = f && this.links.get(f.uid)
    if (!f || !link || !this.uid) {
      this.o.log(`online: cannot send ${msg.type}, not a friend or not connected`)
      return
    }
    const out: VisitMessage = msg.type === 'visit' ? { ...msg, from: this.uid, name: msg.name.slice(0, 24) } : msg
    const { event, payload } = encodeVisitMessage(out)
    void link.outbox.send({ type: 'broadcast', event, payload }).then((res) => {
      if (res !== 'ok') this.o.log(`online: send ${msg.type} ${res}`)
    })
  }

  async disconnect(): Promise<void> {
    this.stopped = true
    this.o.clock.clearTimeout(this.timer)
    this.links.clear()
    this.own = null
    await this.db?.removeAllChannels()
    this.db?.realtime.disconnect()
    this.setStatus({ state: 'idle' })
  }
}
