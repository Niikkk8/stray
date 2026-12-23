// Client for the relay wire format (packages/relay/README.md). Depends only on `ws` and on
// @stray/protocol. The same shape as the app's FriendsTransport idea.
import WebSocket from 'ws'
import type { Appearance, ChatBox, ChatStatus, SignId } from '@stray/protocol'
import type { ErrorCode, FriendAction, FriendRow, RequestStatus } from '@stray/protocol'
import { parseVisitMessage, encodeVisitMessage, type VisitMessage } from '@stray/protocol'

/** How often a connected client sends a ping frame (the relay's idle timeout is 5 minutes). */
export const KEEPALIVE_MS = 60_000

export interface Identity {
  uid: string
  token: string
}

export class RelayError extends Error {
  constructor(
    readonly code: ErrorCode | 'timeout' | 'closed',
    readonly retryMs?: number
  ) {
    super(code)
  }
}

export type RawReply = { ok: boolean; error?: ErrorCode; retryMs?: number } & Record<string, unknown>

/** What the desktop app needs from a friends backend. A Supabase version would implement the same. */
export interface FriendsTransport {
  connect(): Promise<Identity>
  close(): void
  upsertPet(name: string, appearance: Appearance, level: number): Promise<string>
  requestFriend(code: string): Promise<RequestStatus>
  respondFriend(friendId: number, action: FriendAction): Promise<void>
  listFriends(): Promise<FriendRow[]>
  send(toUid: string, msg: VisitMessage): Promise<number>
  sendVisit(toUid: string, v: { visitId: string; name: string; appearance: Appearance; level: number }): Promise<number>
  onMessage(cb: (from: string, msg: VisitMessage) => void): () => void
  onFriendsChanged(cb: () => void): () => void
  onClose(cb: () => void): () => void
}

export interface ClientOptions {
  url: string
  identity?: Identity
  requestTimeoutMs?: number
}

export class RelayClient implements FriendsTransport {
  identity: Identity | null = null
  private ws: WebSocket | null = null
  private seq = 0
  private pending = new Map<string, { resolve: (r: RawReply) => void; timer: NodeJS.Timeout }>()
  private msgCbs = new Set<(from: string, msg: VisitMessage) => void>()
  private friendCbs = new Set<() => void>()
  private chatCbs = new Set<() => void>()
  private closeCbs = new Set<() => void>()
  private rawCbs = new Set<(f: unknown) => void>()

  constructor(private opts: ClientOptions) {
    this.identity = opts.identity ?? null
  }

  /** Opens the socket and says hello (resuming the stored identity if there is one). */
  async connect(): Promise<Identity> {
    await this.open()
    const r = await this.call('hello', this.identity ? { uid: this.identity.uid, token: this.identity.token } : {})
    if (!r.ok) {
      this.close()
      throw new RelayError(r.error ?? 'bad_frame', r.retryMs)
    }
    if (typeof r.token === 'string') this.identity = { uid: r.uid as string, token: r.token }
    // The relay closes a connection that sends no frame for 5 minutes.
    this.keepalive = setInterval(() => {
      void this.call('ping')
    }, KEEPALIVE_MS)
    this.keepalive.unref()
    return this.identity!
  }

  /** Opens the socket without hello (the attack bot uses this). */
  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.opts.url)
      this.ws = ws
      ws.once('open', () => resolve())
      ws.once('error', (e) => reject(e))
      ws.on('message', (data) => this.onData(data.toString('utf8')))
      ws.on('close', (code) => {
        this.lastCloseCode = code
        for (const [, p] of this.pending) {
          clearTimeout(p.timer)
          p.resolve({ ok: false, error: 'closed' as ErrorCode })
        }
        this.pending.clear()
        if (this.keepalive) clearInterval(this.keepalive)
        this.keepalive = null
        for (const cb of this.closeCbs) cb()
      })
    })
  }
  lastCloseCode: number | null = null
  private keepalive: NodeJS.Timeout | null = null

  close(): void {
    this.ws?.close()
  }
  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  private onData(text: string): void {
    let f: Record<string, unknown>
    try {
      f = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    for (const cb of this.rawCbs) cb(f)
    if (f.push === 'msg') {
      const msg = parseVisitMessage(String(f.event), f.payload)
      // The server checked it already; a second check costs nothing and protects the app.
      if (msg && typeof f.from === 'string') for (const cb of this.msgCbs) cb(f.from, msg)
    } else if (f.push === 'friends') {
      for (const cb of this.friendCbs) cb()
    } else if (f.push === 'chat') {
      for (const cb of this.chatCbs) cb()
    } else if (typeof f.id === 'string') {
      const p = this.pending.get(f.id)
      if (p) {
        clearTimeout(p.timer)
        this.pending.delete(f.id)
        p.resolve(f as RawReply)
      }
    }
  }

  /** Sends one request frame and returns the reply as is (no throwing). */
  call(op: string, args: Record<string, unknown> = {}): Promise<RawReply> {
    const id = String(++this.seq)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ ok: false, error: 'timeout' as ErrorCode })
      }, this.opts.requestTimeoutMs ?? 5000)
      this.pending.set(id, { resolve, timer })
      if (!this.isOpen) {
        clearTimeout(timer)
        this.pending.delete(id)
        return resolve({ ok: false, error: 'closed' as ErrorCode })
      }
      this.ws!.send(JSON.stringify({ id, op, ...args }))
    })
  }

  /** Writes text to the socket as is (malformed frames, oversize frames). */
  sendRaw(text: string): void {
    this.ws?.send(text)
  }
  onRaw(cb: (f: unknown) => void): () => void {
    this.rawCbs.add(cb)
    return () => this.rawCbs.delete(cb)
  }

  private async req(op: string, args: Record<string, unknown> = {}): Promise<RawReply> {
    const r = await this.call(op, args)
    if (!r.ok) throw new RelayError((r.error ?? 'bad_frame') as ErrorCode, r.retryMs)
    return r
  }

  async upsertPet(name: string, appearance: Appearance, level: number): Promise<string> {
    return (await this.req('pet.upsert', { name, appearance, level })).code as string
  }
  /** Your own name next to the cat's; '' deletes it, null only asks. Answers what is stored. */
  async setPerson(name: string | null): Promise<string | null> {
    const r = await this.req('pet.person', { name })
    return typeof r.name === 'string' ? r.name : null
  }
  /** A new friend code; the old one stops working. Null = the limit for today is reached. */
  async changeCode(): Promise<string | null> {
    const r = await this.req('pet.newcode')
    return r.status === 'ok' ? (r.code as string) : null
  }
  async requestFriend(code: string): Promise<RequestStatus> {
    return (await this.req('friend.request', { code })).status as RequestStatus
  }
  async respondFriend(friendId: number, action: FriendAction): Promise<void> {
    await this.req('friend.respond', { friendId, action })
  }
  async listFriends(): Promise<FriendRow[]> {
    return (await this.req('friend.list')).friends as FriendRow[]
  }
  /** Returns how many connections of the friend got it (0 = offline, nothing is queued). */
  async send(toUid: string, msg: VisitMessage): Promise<number> {
    const { event, payload } = encodeVisitMessage(msg)
    return (await this.req('send', { channel: `pet:${toUid}`, event, payload })).delivered as number
  }
  sendVisit(
    toUid: string,
    v: { visitId: string; name: string; appearance: Appearance; level: number }
  ): Promise<number> {
    if (!this.identity) throw new RelayError('not_authenticated')
    return this.send(toUid, { type: 'visit', from: this.identity.uid, ...v })
  }
  onMessage(cb: (from: string, msg: VisitMessage) => void): () => void {
    this.msgCbs.add(cb)
    return () => this.msgCbs.delete(cb)
  }
  onFriendsChanged(cb: () => void): () => void {
    this.friendCbs.add(cb)
    return () => this.friendCbs.delete(cb)
  }
  async sendChat(
    toUid: string,
    text: string,
    about: SignId | null = null
  ): Promise<{ status: ChatStatus; id?: number }> {
    const r = await this.req('chat.send', { to: toUid, text, ...(about ? { about } : {}) })
    return { status: r.status as ChatStatus, ...(typeof r.sentId === 'number' ? { id: r.sentId } : {}) }
  }
  async syncChat(): Promise<ChatBox> {
    const r = await this.req('chat.sync')
    return { messages: r.messages as ChatBox['messages'], waiting: r.waiting as number[] }
  }
  async ackChat(ids: number[]): Promise<void> {
    await this.req('chat.ack', { ids })
  }
  async setChat(on: boolean): Promise<void> {
    await this.req('chat.set', { on })
  }
  /** A message waits: fetch it with syncChat. */
  onChat(cb: () => void): () => void {
    this.chatCbs.add(cb)
    return () => this.chatCbs.delete(cb)
  }
  onClose(cb: () => void): () => void {
    this.closeCbs.add(cb)
    return () => this.closeCbs.delete(cb)
  }
}
