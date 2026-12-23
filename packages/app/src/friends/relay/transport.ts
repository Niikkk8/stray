// RelayTransport: the app's FriendsTransport over the relay's WebSocket wire format, using the
// RelayClient from @stray/relay/client and the shared shapes from @stray/protocol.
// Runs in the main process.
//
// Codes vs uids: the app's session speaks friend codes; the relay speaks uids. This class keeps
// the friend list (friend.list) and maps between them. A message from a uid that is not an
// accepted friend is dropped here, and every message is still validated again by the session.
//
// Ids: every package imports the same lists from @stray/protocol, so looks and items pass
// through unchanged (no mapping at this boundary).

import { RelayClient, RelayError, type Identity } from '@stray/relay/client'
import { SIGNS, isChatText, isOneOf, shownName } from '@stray/protocol'
import type { Appearance, CodeChange, FriendRow, SignId, VisitMessage } from '@stray/protocol'
import type { ChatIn, ChatPort, ChatSent, Clock, FriendsTransport, IncomingHandler, Me } from '../transport'

export type RelayStatus =
  | { state: 'idle' }
  | { state: 'connecting'; attempt: number }
  | { state: 'connected'; code: string }
  | { state: 'reconnecting'; inMs: number; reason: string; attempt: number }
  | { state: 'failed'; reason: string }

export interface RelayFriend {
  id: number
  kind: FriendRow['kind']
  uid: string
  code: string
  /** the cat's name, safe to show; can be empty */
  name: string
  /** the person's own name, safe to show; empty = not said */
  person: string
  online: boolean
  appearance: Appearance
}

interface RelayTransportOptions {
  /** host:port, e.g. 127.0.0.1:8787 */
  address: string
  identity: Identity | null
  /** a new identity was made: store it (the token is shown once and must not be logged) */
  onIdentity: (id: Identity) => void
  onCode?: (code: string) => void
  clock: Clock
  rnd: () => number
  log: (s: string) => void
  /** for tests */
  makeClient?: (url: string, identity: Identity | null) => RelayClient
}

const BACKOFF = { baseMs: 1000, maxMs: 60_000 } as const

/** Exponential backoff with +-25 percent jitter. attempt starts at 1. */
export function backoffMs(attempt: number, rnd: () => number): number {
  const raw = Math.min(BACKOFF.maxMs, BACKOFF.baseMs * 2 ** Math.max(0, attempt - 1))
  return Math.round(raw * (0.75 + rnd() * 0.5))
}

function describe(e: unknown): string {
  if (e instanceof RelayError) return e.code
  const code = (e as { code?: unknown })?.code
  if (code === 'ECONNREFUSED') return 'connection refused (is the relay running?)'
  if (typeof code === 'string') return code
  return e instanceof Error ? e.message.slice(0, 80) : 'error'
}

export class RelayTransport implements FriendsTransport, ChatPort {
  readonly kind = 'relay' as const
  readonly presenceIsExact = true
  status: RelayStatus = { state: 'idle' }
  friends: RelayFriend[] = []
  /** `friends` is what the server says; until the first list arrived it is only empty */
  listed = false
  code: string | null = null
  /** false for a relay from before chat */
  chatReady = false
  /** false for a relay from before people had names */
  namesReady = false
  private client: RelayClient | null = null
  private identity: Identity | null
  private me: Me | null = null
  private handlers: IncomingHandler[] = []
  private statusCbs: ((s: RelayStatus) => void)[] = []
  private friendCbs: ((f: RelayFriend[]) => void)[] = []
  private chatCbs: ((m: ChatIn[], waiting: ReadonlySet<number>) => void)[] = []
  private syncing: Promise<void> = Promise.resolve()
  private stopped = true
  private wakeTimer: unknown = null
  private wake: (() => void) | null = null
  private attempt = 0

  constructor(private o: RelayTransportOptions) {
    this.identity = o.identity
  }

  get url(): string {
    return `ws://${this.o.address}`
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
  private setStatus(s: RelayStatus): void {
    this.status = s
    if (s.state === 'reconnecting') this.o.log(`relay: reconnecting in ${Math.round(s.inMs / 1000)} s (${s.reason})`)
    else if (s.state === 'failed') this.o.log(`relay: failed (${s.reason})`)
    else if (s.state === 'connected') this.o.log(`relay: connected to ${this.url} as ${s.code}`)
    for (const cb of this.statusCbs) cb(s)
  }

  /** Starts the connect loop; resolves after the first attempt either way (never throws). */
  async connect(me: Me): Promise<void> {
    this.me = me
    if (!this.stopped) return
    this.stopped = false
    const first = new Promise<void>((resolve) => {
      const off = this.onStatus((s) => {
        if (s.state !== 'connecting') {
          off()
          resolve()
        }
      })
    })
    void this.loop()
    await first
  }

  async disconnect(): Promise<void> {
    this.stopped = true
    this.wake?.()
    this.client?.close()
    this.client = null
    this.setStatus({ state: 'idle' })
  }

  /** Re-send the cat's name and look (after a settings change). */
  async updateMe(me: Me): Promise<void> {
    this.me = me
    if (this.client?.isOpen) {
      try {
        this.code = await this.client.upsertPet(me.name.slice(0, 24), me.appearance, 1)
        await this.tellName(this.client)
      } catch (e) {
        this.o.log(`relay: pet.upsert ${describe(e)}`)
      }
    }
  }

  /** Your own name, for friends. A relay from before that does not know the word, and everything else goes on. */
  private async tellName(c: RelayClient): Promise<void> {
    try {
      await c.setPerson(this.me!.person)
      this.namesReady = true
    } catch (e) {
      if (e instanceof RelayError && e.code === 'unknown_op') this.namesReady = false
      else this.o.log(`relay: pet.person ${describe(e)}`)
    }
  }

  /** A new friend code for this cat; the old one stops working. */
  async changeCode(): Promise<CodeChange> {
    const c = this.client
    if (!c?.isOpen || this.status.state !== 'connected') return 'offline'
    try {
      const code = await c.changeCode()
      if (code === null) return 'limit'
      this.took(code)
      await this.refresh()
      return 'ok'
    } catch (e) {
      this.o.log(`relay: pet.newcode ${describe(e)}`)
      if (e instanceof RelayError && e.code === 'unknown_op') return 'unavailable'
      // it may have happened all the same: this asks which code counts
      await this.updateMe(this.me!)
      if (this.code) this.took(this.code)
      return 'offline'
    }
  }
  private took(code: string): void {
    this.code = code
    this.o.onCode?.(code)
    if (this.status.state === 'connected') this.setStatus({ state: 'connected', code })
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.wake = () => {
        this.o.clock.clearTimeout(this.wakeTimer)
        this.wake = null
        resolve()
      }
      this.wakeTimer = this.o.clock.setTimeout(() => this.wake?.(), ms)
    })
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      this.setStatus({ state: 'connecting', attempt: this.attempt })
      let reason: string
      const c = this.o.makeClient
        ? this.o.makeClient(this.url, this.identity)
        : new RelayClient({ url: this.url, ...(this.identity ? { identity: this.identity } : {}) })
      try {
        const id = await c.connect()
        // RelayClient listens for 'error' only until the socket opens; a later socket error
        // (relay killed mid-session) would otherwise be an uncaught 'error' event.
        ;(c as unknown as { ws?: { on(ev: 'error', fn: () => void): void } }).ws?.on('error', () => undefined)
        if (!this.identity || this.identity.token !== id.token) {
          this.identity = id
          this.o.onIdentity(id)
        }
        const closed = new Promise<number | null>((resolve) => c.onClose(() => resolve(c.lastCloseCode)))
        c.onMessage((fromUid, msg) => void this.onVisitMessage(fromUid, msg))
        c.onFriendsChanged(() => void this.refresh())
        c.onChat(() => void this.syncChat())
        this.client = c
        const me = this.me!
        this.code = await c.upsertPet(me.name.slice(0, 24), me.appearance, 1)
        this.o.onCode?.(this.code)
        await this.tellName(c)
        await this.refresh()
        this.attempt = 0
        this.chatReady = await c.syncChat().then(
          () => true,
          () => false
        )
        this.setStatus({ state: 'connected', code: this.code })
        void this.syncChat()
        const code = await closed
        this.client = null
        this.friends = this.friends.map((f) => ({ ...f, online: false }))
        for (const cb of this.friendCbs) cb(this.friends)
        if (this.stopped) return
        reason = `connection closed${code ? ` (${code})` : ''}`
      } catch (e) {
        c.close()
        this.client = null
        reason = describe(e)
        if (e instanceof RelayError && (e.code === 'bad_token' || e.code === 'bad_args')) {
          this.setStatus({
            state: 'failed',
            reason: `${reason}: the relay does not know this cat. Reset the relay identity in settings.json to start over.`
          })
          this.stopped = true
          return
        }
        if (this.stopped) return
      }
      this.attempt++
      const inMs = e429(reason) ?? backoffMs(this.attempt, this.o.rnd)
      this.setStatus({ state: 'reconnecting', inMs, reason, attempt: this.attempt })
      await this.sleep(inMs)
    }
  }

  async refresh(): Promise<void> {
    const c = this.client
    if (!c?.isOpen) return
    try {
      const rows = await c.listFriends()
      this.listed = true
      this.friends = rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        uid: r.uid,
        code: r.code,
        name: shownName(r.name),
        person: shownName(r.person),
        online: r.online,
        appearance: r.appearance
      }))
      for (const cb of this.friendCbs) cb(this.friends)
    } catch (e) {
      this.o.log(`relay: friend.list ${describe(e)}`)
    }
  }

  async requestFriend(code: string): Promise<string> {
    if (!this.client?.isOpen) return 'offline'
    try {
      const st = await this.client.requestFriend(code)
      await this.refresh()
      return st
    } catch (e) {
      return describe(e)
    }
  }

  async respond(
    friendId: number,
    action: 'accept' | 'decline' | 'remove' | 'block' | 'cancel' | 'unblock'
  ): Promise<string> {
    if (!this.client?.isOpen) return 'offline'
    try {
      await this.client.respondFriend(friendId, action)
      await this.refresh()
      return 'ok'
    } catch (e) {
      return describe(e)
    }
  }

  async sendChat(code: string, text: string, about: SignId | null): Promise<ChatSent> {
    const f = this.friends.find((x) => x.code === code && x.kind === 'friend')
    if (!f) return { status: 'not_friend' }
    if (!this.client?.isOpen) return { status: 'offline' }
    if (!this.chatReady) return { status: 'unavailable' }
    try {
      return await this.client.sendChat(f.uid, text, about)
    } catch (e) {
      this.o.log(`relay: chat ${describe(e)}`)
      return { status: 'error' }
    }
  }

  async setChat(on: boolean): Promise<void> {
    if (!this.chatReady || !this.client?.isOpen) return
    await this.client.setChat(on).catch((e: unknown) => this.o.log(`relay: chat ${describe(e)}`))
  }

  onChat(fn: (m: ChatIn[], waiting: ReadonlySet<number>) => void): () => void {
    this.chatCbs.push(fn)
    return () => {
      this.chatCbs = this.chatCbs.filter((h) => h !== fn)
    }
  }

  /** One look after another: the messages are deleted on the relay once they are stored here. */
  private syncChat(): Promise<void> {
    this.syncing = this.syncing
      .then(async () => {
        const c = this.client
        if (!this.chatReady || !c?.isOpen || this.chatCbs.length === 0) return
        const box = await c.syncChat()
        const friend = (uid: string) => this.friends.find((x) => x.uid === uid && x.kind === 'friend')
        const mine = box.messages.filter((m) => friend(m.from))
        const messages = mine
          .filter((m) => isChatText(m.text))
          .map((m) => ({
            id: m.id,
            code: friend(m.from)!.code,
            text: m.text,
            about: isOneOf(SIGNS, m.about) ? m.about : null,
            at: m.at
          }))
        for (const cb of this.chatCbs) cb(messages, new Set(box.waiting))
        if (mine.length) await c.ackChat(mine.map((m) => m.id))
      })
      .catch((e: unknown) => this.o.log(`relay: chat ${describe(e)}`))
    return this.syncing
  }

  isOnline(code: string): boolean {
    return this.friends.some((f) => f.code === code && f.kind === 'friend' && f.online)
  }

  isFriend(code: string): boolean {
    return this.friends.some((f) => f.code === code && f.kind === 'friend')
  }

  onMessage(fn: IncomingHandler): () => void {
    this.handlers.push(fn)
    return () => {
      this.handlers = this.handlers.filter((h) => h !== fn)
    }
  }

  private async onVisitMessage(fromUid: string, msg: VisitMessage): Promise<void> {
    let f = this.friends.find((x) => x.uid === fromUid && x.kind === 'friend')
    if (!f) {
      await this.refresh()
      f = this.friends.find((x) => x.uid === fromUid && x.kind === 'friend')
    }
    if (!f) {
      this.o.log('relay: dropped a message from a cat that is not a friend')
      return
    }
    const { type, ...payload } = msg
    for (const h of [...this.handlers]) h(f.code, type, payload)
  }

  sendVisit(toCode: string, msg: VisitMessage): void {
    const f = this.friends.find((x) => x.code === toCode && x.kind === 'friend')
    const c = this.client
    if (!f || !c?.isOpen) {
      this.o.log(`relay: cannot send ${msg.type}, ${f ? 'offline' : 'not a friend'}`)
      return
    }
    let out: VisitMessage
    if (msg.type === 'visit') {
      if (!this.identity) return
      out = { ...msg, from: this.identity.uid, name: msg.name.slice(0, 24) }
    } else {
      // same shape and same ids on both sides
      out = msg
    }
    c.send(f.uid, out).then(
      (n) => {
        if (n === 0) this.o.log(`relay: ${msg.type} not delivered (friend offline)`)
      },
      (e: unknown) => this.o.log(`relay: send ${msg.type} failed: ${describe(e)}`)
    )
  }
}

/** rate_limited replies carry retryMs; other reasons use the backoff. */
function e429(reason: string): number | null {
  return reason === 'rate_limited' ? 60_000 : null
}
