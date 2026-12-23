// SupabaseTransport: friends over the internet. Runs in the main process.
//
// Only the project URL and the publishable key are ever here. Each install signs in anonymously, and
// the database rules (packages/protocol/supabase/migrations) decide what it may do.
//
// Channels, all private, and the topic says who is speaking so a message cannot be forged:
//   pet:<uid>           presence: the online dot. Only that user may write to it.
//   pet:<from>:<to>     visit messages one way. Only <from> may write, only the two may read.
// The sender of a message is the channel it arrived on, never anything in the payload.
//
// A channel lives as long as the friendship. realtime-js joins it again by itself after a dropped
// connection, but it does not repeat what we said on it, so everything that has to be true while
// connected is done on every join (see `open`), not once at start.

import { createHash, randomBytes } from 'node:crypto'
import { createClient, type RealtimeChannel, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js'
import WebSocket from 'ws'
import {
  SIGNS,
  encodeVisitMessage,
  generateRecoveryKey,
  isChatText,
  isOneOf,
  normalizeRecoveryKey,
  parseAppearance,
  shownName,
  type Appearance,
  type ChatBox,
  type ChatStatus,
  type CodeChange,
  type SignId,
  type VisitMessage
} from '@stray/protocol'
import { MOVED } from './moved'
import { backoffMs, type RelayFriend, type RelayStatus } from './relay/transport'
import type { ChatIn, ChatPort, ChatSent, Clock, FriendsTransport, IncomingHandler, Me } from './transport'

/** Keeps the recovery key on this computer, encrypted by the caller. */
export interface StoredKey {
  key: string
  registered: boolean
  /** the cat of this key is on another computer: it comes back when the person asks, never by itself */
  moved?: boolean
}
export interface KeyStore {
  get(): StoredKey | null
  set(v: StoredKey | null): void
}
/** The cat that came back with a recovery key. */
export interface RestoredCat {
  code: string
  name: string
  person: string
  appearance: Appearance
}

export interface SupabaseOptions {
  url: string
  publishableKey: string
  /** where the anonymous session is kept between runs */
  storage: SupportedStorage
  keys: KeyStore
  clock: Clock
  rnd: () => number
  log: (s: string) => void
  onCode?: (code: string) => void
  /** a recovery key brought a cat back: its name and look replace the ones here */
  onRestored?: (cat: RestoredCat) => void
}

/** Friends are learned by asking: a new request shows within this long. */
export const POLL_MS = 15_000
/** Chat is asked for on a nudge; this is only the safety net, every so many polls. While a message of ours waits, every poll. */
const CHAT_EVERY = 4
/** A friend we heard from this recently is there, whatever presence says (0.1.0 apps lose it after sleep). */
export const HEARD_MS = 120_000

interface Link {
  /** null while it is being opened */
  channels: { presence: RealtimeChannel; inbox: RealtimeChannel; outbox: RealtimeChannel } | null
  online: boolean
  heardAt: number
}
interface Row {
  id: number
  kind: RelayFriend['kind']
  user_id: string
  pet_name: string
  /** from migration 004 on */
  person_name?: string | null
  appearance: Appearance
  friend_code: string
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
/** PostgREST's answer for a function the project does not have: the server is older than the app. */
const missing = (e: { code?: string } | null): boolean => e?.code === 'PGRST202'

export class SupabaseTransport implements FriendsTransport, ChatPort {
  readonly kind = 'supabase' as const
  readonly presenceIsExact = false
  status: RelayStatus = { state: 'idle' }
  friends: RelayFriend[] = []
  /** `friends` is what the server says; until the first list arrived it is only empty */
  listed = false
  code: string | null = null
  /** the project has chat and recovery keys (migration 002) */
  chatReady = false
  /** the project knows the names of people (migration 004) */
  namesReady = false
  private listFn: 'friends_list' | 'friends_overview' = 'friends_list'
  private db: SupabaseClient<any, 'stray', any> | null = null // eslint-disable-line @typescript-eslint/no-explicit-any -- no generated types for this schema
  private uid: string | null = null
  private me: Me | null = null
  private own: RealtimeChannel | null = null
  private links = new Map<string, Link>()
  private handlers: IncomingHandler[] = []
  private statusCbs: ((s: RelayStatus) => void)[] = []
  private friendCbs: ((f: RelayFriend[]) => void)[] = []
  private chatCbs: ((m: ChatIn[], waiting: ReadonlySet<number>) => void)[] = []
  private timer: unknown = null
  private stopped = true
  /** the first connection is complete; after that only our own channel decides the status */
  private ready = false
  private attempt = 0
  private polls = 0
  /** something we wrote is still on the server */
  private waiting = false
  /** refreshes run one after another, so two of them never open the same channel */
  private queue: Promise<void> = Promise.resolve()
  /** saying who our cat is and changing its code run one after another: the answers carry the code */
  private mine: Promise<unknown> = Promise.resolve()
  private syncing: Promise<void> | null = null
  private syncAgain = false
  /** set by disconnect(): whatever is still in flight may not write a sign-in, a key or a cat any more */
  private closed = false
  /** the server itself said the stored sign-in is no good */
  private refused = false
  /** the client wanted to drop the stored sign-in without such a clear no, and we kept it */
  private kept = false
  /** the name or look changed while there was no connection */
  private stale = false
  /** channels being closed, per friend, so a friend who comes back gets new ones after that */
  private leaving = new Map<string, Promise<void>>()

  constructor(private o: SupabaseOptions) {}

  private setKey(v: StoredKey | null): void {
    if (!this.closed) this.o.keys.set(v)
  }

  private client(): NonNullable<typeof this.db> {
    if (!this.o.url || !this.o.publishableKey) throw new Error('not set up in this build')
    const { storage } = this.o
    return (this.db ??= createClient(this.o.url, this.o.publishableKey, {
      db: { schema: 'stray' },
      auth: {
        // The client deletes the sign-in on any answer it does not understand: too many requests, the login
        // page of a hotel. It is the only way back to this cat, so it goes only on a clear no.
        storage: {
          getItem: (k) => storage.getItem(k),
          setItem: (k, v) => {
            if (this.closed) return
            this.kept = false
            return storage.setItem(k, v)
          },
          removeItem: async (k) => {
            if (this.closed) return
            const worthKeeping = String((await storage.getItem(k)) ?? '').includes('"refresh_token"')
            if (this.refused || !worthKeeping) return storage.removeItem(k)
            this.kept = true
          }
        },
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      },
      global: {
        fetch: async (input, init) => {
          const r = await fetch(input, init)
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          if (url.includes('/auth/v1/token'))
            this.refused =
              [400, 401, 403, 404].includes(r.status) &&
              (await r
                .clone()
                .json()
                .then((b: unknown) => typeof b === 'object' && b !== null)
                .catch(() => false))
          return r
        }
      },
      // the ws package, so this works the same in Electron and under node's test runner
      realtime: { transport: WebSocket as never }
    }))
  }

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
  onChat(fn: (m: ChatIn[], waiting: ReadonlySet<number>) => void): () => void {
    this.chatCbs.push(fn)
    return () => {
      this.chatCbs = this.chatCbs.filter((h) => h !== fn)
    }
  }
  private setStatus(s: RelayStatus): void {
    this.status = s
    if (s.state === 'failed') this.o.log(`online: failed (${s.reason})`)
    else if (s.state === 'connected') this.o.log('online: connected')
    for (const cb of this.statusCbs) cb(s)
  }
  private changed(): void {
    this.friends = this.friends.map((f) => ({ ...f, online: this.seesOnline(f.uid) }))
    for (const cb of this.friendCbs) cb(this.friends)
  }
  private async rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) throw new Error('closed')
    const r = await this.db!.rpc(fn, args)
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code })
    return r.data as T
  }

  // ---------------------------------------------------------------- connecting

  async connect(me: Me): Promise<void> {
    this.me = me
    if (!this.stopped) return
    this.stopped = false
    this.closed = false
    await this.attemptConnect()
  }

  private async attemptConnect(): Promise<void> {
    if (this.stopped) return
    this.setStatus({ state: 'connecting', attempt: this.attempt })
    try {
      const db = this.client()
      this.uid = await this.signIn()
      await db.realtime.setAuth()
      if (!(await this.findCat())) return
      await this.upsert()
      await this.tellName()
      await this.keepKey()
      if (this.stopped) return
      await this.joinOwn()
      await this.refresh()
      if (this.stopped) return
      this.attempt = 0
      this.ready = true
      this.setStatus({ state: 'connected', code: this.code ?? '' })
      void this.syncChat()
      this.schedule(POLL_MS)
    } catch (e) {
      if (this.stopped) return
      const reason = e instanceof Error ? e.message.slice(0, 80) : 'error'
      if (reason === 'moved') return void (await this.movedAway())
      this.attempt++
      const inMs = backoffMs(this.attempt, this.o.rnd)
      this.setStatus({ state: 'reconnecting', inMs, reason, attempt: this.attempt })
      this.o.log(`online: ${reason}`)
      this.timer = this.o.clock.setTimeout(() => void this.attemptConnect(), inMs)
    }
  }

  /**
   * The stored sign-in, or a new anonymous one if there is none. A stored one that could not be renewed
   * because the network is down is NOT a missing one: signing in again would make a new cat without
   * friends. Only a clear no from the server (4xx) counts as gone.
   */
  private async signIn(): Promise<string> {
    const auth = this.db!.auth
    const stored = await auth.getSession()
    if (stored.data.session) return stored.data.session.user.id
    if (this.closed) throw new Error('closed')
    if (this.refused) this.o.log('online: the stored sign-in was refused, making a new one')
    // the client can also swallow the error and just say there is no session
    else if (stored.error || this.kept) {
      // a new client for the next try: this one answers from its memory of the failure for a while
      await auth.stopAutoRefresh()
      this.db = null
      this.kept = false
      throw stored.error ?? new Error('the sign-in could not be renewed')
    }
    const r = await auth.signInAnonymously()
    if (r.error) throw r.error
    if (!r.data.user) throw new Error('no session')
    return r.data.user.id
  }

  /** Is our cat with this sign-in? If not, the key brings it back. False = stop here, the person decides. */
  private async findCat(): Promise<boolean> {
    let state: string
    try {
      state = await this.rpc<string>('cat_state')
      this.chatReady = true
    } catch (e) {
      if (!missing(e as { code?: string })) throw e
      this.chatReady = false
      return true
    }
    const kept = this.o.keys.get()
    // `none` with a moved key: this sign-in is new, the cat is still elsewhere
    if (state === 'moved' || (state === 'none' && kept?.moved)) {
      await this.movedAway()
      return false
    }
    if (state === 'none' && kept) {
      const r = await this.claim(kept.key)
      this.o.log(`online: no cat with this sign-in, the saved key says ${r}`)
      if (r === 'limit') throw new Error('too many tries')
      if (r !== 'ok') this.setKey(null)
    }
    return true
  }

  /** The recovery key was used on another computer. Stop here and say so; the person decides. */
  private async movedAway(): Promise<void> {
    const kept = this.o.keys.get()
    if (kept) this.setKey({ ...kept, moved: true })
    await this.halt()
    this.friends = []
    this.changed()
    this.setStatus({ state: 'failed', reason: MOVED })
  }

  /** Every cat has a key from its first connection, so there is something to save. */
  private async keepKey(): Promise<void> {
    if (!this.chatReady) return
    let kept = this.o.keys.get()
    if (kept?.registered) return
    if (!kept) {
      kept = { key: generateRecoveryKey((n) => randomBytes(n)), registered: false }
      this.setKey(kept)
    }
    await this.rpc('set_recovery_key', { p_hash: sha256(kept.key) })
    this.setKey({ key: kept.key, registered: true })
  }

  private async claim(key: string): Promise<'ok' | 'not_found' | 'limit'> {
    const r = await this.rpc<{ status: 'ok' | 'not_found' | 'limit'; code: string; name: string; appearance: unknown }>(
      'restore_cat',
      { p_key: key }
    )
    if (r.status !== 'ok') return r.status
    this.setKey({ key, registered: true })
    const appearance = parseAppearance(r.appearance)
    if (appearance) {
      // the name the person set on the other computer, or the one they have just set here
      const person = shownName(await this.personName(null)) || this.me!.person
      this.me = { ...this.me!, name: r.name, person, appearance }
      this.o.onRestored?.({ code: r.code, name: r.name, person, appearance })
    }
    return 'ok'
  }

  private schedule(ms: number): void {
    this.timer = this.o.clock.setTimeout(() => {
      void this.poll().finally(() => {
        if (!this.stopped) this.schedule(POLL_MS)
      })
    }, ms)
  }

  private async poll(): Promise<void> {
    if (!this.own) await this.joinOwn().catch((e: unknown) => this.o.log(`online: join ${(e as Error).message}`))
    if (this.stale) await this.updateMe(this.me!)
    // a new key whose registration got no answer
    await this.keepKey().catch((e: unknown) => this.o.log(`online: key ${(e as Error).message}`))
    await this.refresh()
    if (++this.polls % CHAT_EVERY === 0 || this.waiting) await this.syncChat()
  }

  // ---------------------------------------------------------------- channels

  /**
   * Opens a private channel. `up` runs on every join, the first and each one after a dropped connection.
   * `down` runs when it is lost: `gone` = the server closed it for good, otherwise it is joining again.
   */
  private async open(
    topic: string,
    config: Record<string, unknown>,
    on: { setup?: (c: RealtimeChannel) => void; up?: (c: RealtimeChannel) => void; down?: (gone: boolean) => void }
  ): Promise<RealtimeChannel> {
    const db = this.db!
    // channel() hands back an open channel for the same topic, and that one takes no new listeners
    const old = db.getChannels().find((c) => c.topic === `realtime:${topic}`)
    if (old) await db.removeChannel(old)
    const channel = db.channel(topic, { config: { private: true, broadcast: { self: false, ack: true }, ...config } })
    on.setup?.(channel)
    channel.subscribe((status, err) => {
      if (this.stopped) return
      if (status === 'SUBSCRIBED') on.up?.(channel)
      else {
        if (err) this.o.log(`online: channel ${status} ${err.message.slice(0, 80)}`)
        on.down?.(status === 'CLOSED')
      }
    })
    return channel
  }

  /** Our own channel says we are online. Resolves once the server let us in and knows it. */
  private async joinOwn(): Promise<void> {
    if (this.own) return
    await new Promise<void>((resolve, reject) => {
      const give = this.o.clock.setTimeout(() => reject(new Error('timed out')), 12_000)
      void this.open(
        `pet:${this.uid}`,
        { presence: { key: this.uid } },
        {
          up: (c) => {
            this.own = c
            // the server forgot us when the connection dropped: say it again on every join
            void c.track({ on: true }).then((r) => {
              this.o.clock.clearTimeout(give)
              if (r === 'ok') {
                if (this.ready && this.status.state !== 'connected') {
                  this.setStatus({ state: 'connected', code: this.code ?? '' })
                  void this.syncChat()
                }
                return resolve()
              }
              this.o.log(`online: presence ${r}`)
              this.own = null // the next poll joins again
              reject(new Error('presence refused'))
            })
          },
          down: (gone) => {
            if (gone) this.own = null
            if (this.ready && this.status.state === 'connected') this.setStatus({ state: 'connecting', attempt: 0 })
          }
        }
      ).catch(reject)
    })
  }

  private link(uid: string): void {
    const link: Link = { channels: null, online: false, heardAt: -Infinity }
    this.links.set(uid, link)
    const down = (gone: boolean): void => {
      // closed by the server: forget it, the next refresh opens all three again
      if (gone && this.links.get(uid) === link) this.unlink(uid)
    }
    const open = async () => {
      await this.leaving.get(uid)
      return Promise.all([
        this.open(
          `pet:${uid}`,
          {},
          {
            setup: (c) =>
              c.on('presence', { event: 'sync' }, () => {
                const now = Object.keys(c.presenceState()).includes(uid)
                // they said goodbye: what we heard before no longer counts
                if (link.online && !now) link.heardAt = -Infinity
                link.online = now
                this.changed()
              }),
            down: (gone) => {
              link.online = false
              this.changed()
              down(gone)
            }
          }
        ),
        this.open(
          `pet:${uid}:${this.uid}`,
          {},
          {
            setup: (c) => c.on('broadcast', { event: '*' }, (m) => this.onBroadcast(uid, link, m)),
            // a message may have been said while we were away
            up: () => void this.syncChat(),
            down
          }
        ),
        this.open(`pet:${this.uid}:${uid}`, {}, { down })
      ])
    }
    open().then(
      ([presence, inbox, outbox]) => {
        link.channels = { presence, inbox, outbox }
        // unfriended while the channels were opening
        if (this.links.get(uid) !== link) void this.leave(uid, link)
      },
      (e: unknown) => {
        this.o.log(`online: join ${(e as Error).message}`)
        if (this.links.get(uid) === link) this.links.delete(uid)
      }
    )
  }

  private unlink(uid: string): void {
    const link = this.links.get(uid)
    this.links.delete(uid)
    if (link) void this.leave(uid, link)
  }

  private leave(uid: string, link: Link): Promise<void> {
    const before = this.leaving.get(uid)
    const done = (async () => {
      await before
      if (link.channels) for (const c of Object.values(link.channels)) await this.db?.removeChannel(c)
    })()
      .catch((e: unknown) => this.o.log(`online: leave ${(e as Error).message}`))
      .finally(() => {
        if (this.leaving.get(uid) === done) this.leaving.delete(uid)
      })
    this.leaving.set(uid, done)
    return done
  }

  private onBroadcast(uid: string, link: Link, m: { event: string; payload?: unknown }): void {
    const f = this.friends.find((x) => x.uid === uid && x.kind === 'friend')
    if (!f) return
    const was = this.seesOnline(uid)
    link.heardAt = this.o.clock.now()
    if (!was) this.changed()
    // only a nudge: the text itself is read from the server, which checked and counted it
    if (m.event === 'chat') return void this.syncChat()
    for (const h of [...this.handlers]) h(f.code, m.event, m.payload)
  }

  // ---------------------------------------------------------------- friends

  private async upsert(): Promise<void> {
    const me = this.me!
    await this.inTurn(async () => {
      this.code = await this.rpc<string>('upsert_my_pet', {
        p_name: me.name.slice(0, 24),
        p_appearance: me.appearance,
        p_level: 1
      })
      this.o.onCode?.(this.code)
    })
  }

  /** Null asks, an empty name deletes. Answers what the server holds, null also when it does not know names. */
  private async personName(name: string | null): Promise<string | null> {
    try {
      const stored = await this.rpc<string | null>('set_person_name', { p_name: name })
      this.namesReady = true
      return stored
    } catch (e) {
      if (!missing(e as { code?: string })) throw e
      this.namesReady = false
      return null
    }
  }

  /** Your own name, for friends. Without an answer the next poll says it again; nothing else waits for it. */
  private async tellName(): Promise<void> {
    await this.personName(this.me!.person).catch((e: unknown) => {
      this.o.log(`online: name ${(e as Error).message}`)
      this.stale = true
    })
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.mine.then(work)
    this.mine = done.catch(() => undefined)
    return done
  }

  /** A new friend code for this cat; the old one stops working. Friends keep us and see it by themselves. */
  async changeCode(): Promise<CodeChange> {
    if (!this.db || this.status.state !== 'connected') return 'offline'
    try {
      const status = await this.inTurn(async () => {
        const r = await this.rpc<{ status: 'ok' | 'limit' | 'no_cat'; code?: string }>('change_friend_code')
        if (r.code && !this.closed) {
          this.code = r.code
          this.o.onCode?.(r.code)
        }
        return r.status
      })
      if (status === 'limit') return 'limit'
      if (status === 'no_cat') {
        await this.refresh() // it moved away, and this finds out
        return 'offline'
      }
      if (this.status.state === 'connected') this.setStatus({ state: 'connected', code: this.code ?? '' })
      await this.refresh()
      return 'ok'
    } catch (e) {
      if (missing(e as { code?: string })) return 'unavailable'
      this.o.log(`online: code ${(e as Error).message}`)
      // it may have happened all the same: the next poll asks which code counts
      this.stale = true
      return 'offline'
    }
  }

  async updateMe(me: Me): Promise<void> {
    this.me = me
    this.stale = true
    if (this.status.state !== 'connected') return // the next poll with a connection says it
    try {
      await this.upsert()
      this.stale = false
      await this.tellName()
    } catch (e) {
      const why = (e as Error).message
      if (why === 'moved') return this.movedAway()
      this.o.log(`online: update ${why}`)
    }
  }

  refresh(): Promise<void> {
    this.queue = this.queue.then(() => this.readFriends())
    return this.queue
  }

  private async readList(): Promise<Row[]> {
    try {
      return await this.rpc<Row[]>(this.listFn)
    } catch (e) {
      if (this.listFn === 'friends_overview' || !missing(e as { code?: string })) throw e
      this.listFn = 'friends_overview' // a project without migration 004: the same list without people's names
      return this.rpc<Row[]>(this.listFn)
    }
  }

  private async readFriends(): Promise<void> {
    if (!this.db || !this.uid || this.stopped) return
    let rows: Row[]
    try {
      rows = await this.readList()
      // nobody there: no friends yet, you removed the last one, or the cat moved to another computer
      const ask = rows.length === 0 && this.chatReady && (this.friends.length > 0 || this.polls % CHAT_EVERY === 0)
      if (ask && (await this.rpc('cat_state')) === 'moved') return await this.movedAway()
    } catch (e) {
      this.o.log(`online: friends ${(e as Error).message}`)
      return
    }
    if (this.stopped) return
    this.listed = true
    const accepted = new Set(rows.filter((x) => x.kind === 'friend').map((x) => x.user_id))
    for (const uid of [...this.links.keys()]) if (!accepted.has(uid)) this.unlink(uid)
    for (const uid of accepted) if (!this.links.has(uid)) this.link(uid)
    this.friends = rows.map((x) => ({
      id: x.id,
      kind: x.kind,
      uid: x.user_id,
      code: x.friend_code,
      name: shownName(x.pet_name),
      person: shownName(x.person_name),
      online: false, // filled in by changed()
      appearance: x.appearance
    }))
    this.changed()
  }

  async requestFriend(code: string): Promise<string> {
    if (!this.db || this.status.state !== 'connected') return 'offline'
    try {
      const status = await this.rpc<string>('send_friend_request', { p_code: code })
      await this.refresh()
      return status
    } catch (e) {
      return (e as Error).message.slice(0, 40)
    }
  }

  async respond(
    friendId: number,
    action: 'accept' | 'decline' | 'remove' | 'block' | 'cancel' | 'unblock'
  ): Promise<string> {
    if (!this.db || this.status.state !== 'connected') return 'offline'
    try {
      await this.rpc('respond_friend', { p_id: friendId, p_action: action })
      await this.refresh()
      return 'ok'
    } catch (e) {
      return (e as Error).message.slice(0, 40)
    }
  }

  private seesOnline(uid: string): boolean {
    const link = this.links.get(uid)
    return !!link && (link.online || this.o.clock.now() - link.heardAt < HEARD_MS)
  }
  isOnline(code: string): boolean {
    return this.friends.some((f) => f.code === code && f.kind === 'friend' && this.seesOnline(f.uid))
  }
  isFriend(code: string): boolean {
    return this.friends.some((f) => f.code === code && f.kind === 'friend')
  }

  sendVisit(toCode: string, msg: VisitMessage): void {
    const f = this.friends.find((x) => x.code === toCode && x.kind === 'friend')
    if (!f || !this.uid) {
      this.o.log(`online: cannot send ${msg.type}, not a friend or not connected`)
      return
    }
    const out: VisitMessage = msg.type === 'visit' ? { ...msg, from: this.uid, name: msg.name.slice(0, 24) } : msg
    const { event, payload } = encodeVisitMessage(out)
    this.broadcast(f.uid, event, payload)
  }

  private broadcast(uid: string, event: string, payload: Record<string, unknown>): void {
    const outbox = this.links.get(uid)?.channels?.outbox
    if (!outbox) {
      this.o.log(`online: cannot send ${event}, still joining`)
      return
    }
    void outbox.send({ type: 'broadcast', event, payload }).then((res) => {
      if (res !== 'ok') this.o.log(`online: send ${event} ${res}`)
    })
  }

  // ---------------------------------------------------------------- chat

  async sendChat(code: string, text: string, about: SignId | null): Promise<ChatSent> {
    const f = this.friends.find((x) => x.code === code && x.kind === 'friend')
    if (!f) return { status: 'not_friend' }
    if (this.status.state !== 'connected') return { status: 'offline' }
    if (!this.chatReady) return { status: 'unavailable' }
    try {
      const r = await this.rpc<{ status: ChatStatus; id?: number }>('send_chat', {
        p_to: f.uid,
        p_body: text,
        p_about: about
      })
      if (r.status === 'sent') {
        this.waiting = true
        this.broadcast(f.uid, 'chat', {})
      }
      return r
    } catch (e) {
      this.o.log(`online: chat ${(e as Error).message}`)
      return { status: 'error' }
    }
  }

  async setChat(on: boolean): Promise<void> {
    if (!this.chatReady || this.status.state !== 'connected') return
    await this.rpc('set_chat', { p_on: on }).catch((e: unknown) => this.o.log(`online: chat ${(e as Error).message}`))
  }

  /** Picks up what is waiting. Calls while one is running are folded into one more run. */
  syncChat(): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true
      return this.syncing
    }
    this.syncing = this.readChat()
      .catch((e: unknown) => this.o.log(`online: chat ${(e as Error).message}`))
      .finally(() => {
        this.syncing = null
        if (this.syncAgain) {
          this.syncAgain = false
          this.o.clock.setTimeout(() => void this.syncChat(), 1000)
        }
      })
    return this.syncing
  }

  private async readChat(): Promise<void> {
    if (!this.chatReady || this.stopped || this.status.state !== 'connected' || this.chatCbs.length === 0) return
    const box = await this.rpc<ChatBox>('chat_sync')
    this.waiting = box.waiting.length > 0
    const messages: ChatIn[] = []
    for (const m of box.messages) {
      const f = this.friends.find((x) => x.uid === m.from && x.kind === 'friend')
      if (!f) continue // a friend we have not read yet: it stays on the server until the next look
      if (isChatText(m.text))
        messages.push({
          id: m.id,
          code: f.code,
          text: m.text,
          about: isOneOf(SIGNS, m.about) ? m.about : null,
          at: m.at
        })
    }
    for (const cb of this.chatCbs) cb(messages, new Set(box.waiting))
    const known = new Set(this.friends.filter((f) => f.kind === 'friend').map((f) => f.uid))
    const ids = box.messages.filter((m) => known.has(m.from)).map((m) => m.id)
    if (ids.length) await this.rpc('ack_chat', { p_ids: ids })
  }

  // ---------------------------------------------------------------- the recovery key

  /** The key to show the person, once the server knows it. */
  recoveryKey(): string | null {
    const kept = this.o.keys.get()
    return kept?.registered ? kept.key : null
  }

  /** A new key; the one before stops working. */
  async newKey(): Promise<string | null> {
    if (!this.chatReady || this.status.state !== 'connected') return null
    const key = generateRecoveryKey((n) => randomBytes(n))
    // stored first: if the answer gets lost, nobody knows which key counts, and the next poll settles it
    this.setKey({ key, registered: false })
    try {
      await this.keepKey()
      return key
    } catch (e) {
      this.o.log(`online: key ${(e as Error).message}`)
      return null
    }
  }

  /** Brings the cat of this key here. Without an argument: the key this computer already has. */
  async restore(input?: string): Promise<'ok' | 'bad' | 'not_found' | 'limit' | 'offline' | 'unavailable'> {
    const key = input === undefined ? (this.o.keys.get()?.key ?? null) : normalizeRecoveryKey(input)
    if (!key) return 'bad'
    const moved = this.status.state === 'failed' && this.status.reason === MOVED
    if (!this.db || !this.uid || (this.status.state !== 'connected' && !moved)) return 'offline'
    if (!this.chatReady) return 'unavailable'
    let r: 'ok' | 'not_found' | 'limit' | null = null
    // The answer can get lost after the cat has moved. Asking again is harmless: it is ours by then.
    for (let i = 0; i < 3 && !r; i++)
      try {
        r = await this.claim(key)
      } catch (e) {
        this.o.log(`online: restore ${(e as Error).message}`)
        if (i < 2) await new Promise<void>((go) => this.o.clock.setTimeout(go, 1000))
      }
    if (!r) return 'offline'
    if (r !== 'ok') return r
    if (moved) await this.connect(this.me!)
    else {
      await this.upsert().catch((e: unknown) => this.o.log(`online: update ${(e as Error).message}`))
      await this.tellName()
      this.setStatus({ state: 'connected', code: this.code ?? '' })
      await this.refresh()
      void this.syncChat()
    }
    return 'ok'
  }

  /** Deletes what the server keeps about this cat. False = could not reach it. */
  async forget(): Promise<boolean> {
    try {
      if (!this.uid) {
        // not connected, or the app is on a relay now: use the sign-in that is stored, never a new one
        const s = await this.client().auth.getSession()
        if (!s.data.session) return !s.error && !this.kept
      }
      await this.rpc('forget_me')
      return true
    } catch (e) {
      this.o.log(`online: delete ${(e as Error).message}`)
      return false
    }
  }

  async disconnect(): Promise<void> {
    this.closed = true
    await this.halt()
    await this.db?.auth.stopAutoRefresh()
  }

  private async halt(): Promise<void> {
    this.stopped = true
    this.ready = false
    this.o.clock.clearTimeout(this.timer)
    this.links.clear()
    this.own = null
    this.setStatus({ state: 'idle' })
    await this.db?.removeAllChannels()
    this.db?.realtime.disconnect()
  }
}
