import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { generateCode, normalizeCode, parseAppearance, parseCatName, type EventName } from '@stray/protocol'
import type { ErrorCode, FriendAction, FriendRow, Push, Reply, RequestStatus } from '@stray/protocol'
import { parseMessage } from '@stray/protocol'
import { ChatDesk } from './chat.js'
import type { RelayConfig } from './config.js'
import { Lockout, TokenBucket, WindowCounter } from './limits.js'
import type { Logger } from './log.js'
import { Store, type Friendship } from './store.js'
import { VisitTracker } from './visits.js'

/** The transport-facing side of one connection. */
export interface Conn {
  id: number
  ip: string
  uid: string | null
  helloAt: number
  send(obj: Reply | Push): void
  close(code: number, reason: string): void
}

const CHANNEL = /^pet:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

interface Counters {
  frames: number
  rejected: number
  delivered: number
  oversize: number
  visits: number
  steals: number
  drops: number
  shoos: number
  mess: number
  friendRequests: number
  chats: number
  newIdentities: number
  logins: number
  rateLimited: number
  authFailures: number
  connectionsRefused: number
  slowClosed: number
  idleClosed: number
}

export class Relay {
  readonly store: Store
  readonly counters: Counters = {
    frames: 0,
    rejected: 0,
    delivered: 0,
    oversize: 0,
    visits: 0,
    steals: 0,
    drops: 0,
    shoos: 0,
    mess: 0,
    friendRequests: 0,
    chats: 0,
    newIdentities: 0,
    logins: 0,
    rateLimited: 0,
    authFailures: 0,
    connectionsRefused: 0,
    slowClosed: 0,
    idleClosed: 0
  }
  private conns = new Map<string, Set<Conn>>()
  private tokenIndex = new Map<string, string>() // tokenHash -> uid
  private buckets = new Map<string, TokenBucket>()
  private overs = new Map<string, number>()
  private visits: VisitTracker
  private chat: ChatDesk
  private visitRate: WindowCounter
  private lookupByUid: Lockout
  private lookupByIp: Lockout
  private newIdByIp: WindowCounter
  private authFailByIp: Lockout
  private codeIndex = new Map<string, string>() // code -> uid

  constructor(
    readonly cfg: RelayConfig,
    readonly log: Logger,
    store: Store
  ) {
    this.store = store
    const c = cfg.clock
    this.visits = new VisitTracker(cfg)
    this.chat = new ChatDesk(store, c, (a, b) => this.areFriends(a, b))
    this.visitRate = new WindowCounter(60_000, c)
    this.lookupByUid = new Lockout(cfg.lookupsPerMin, 60_000, cfg.lookupLockMs, c)
    this.lookupByIp = new Lockout(cfg.lookupsPerMin * 3, 60_000, cfg.lookupLockMs, c)
    this.newIdByIp = new WindowCounter(3_600_000, c)
    this.authFailByIp = new Lockout(cfg.authFailsPerMin, 60_000, cfg.authLockMs, c)
    for (const [uid, i] of Object.entries(store.state.identities)) this.tokenIndex.set(i.tokenHash, uid)
    for (const [uid, p] of Object.entries(store.state.pets)) this.codeIndex.set(p.code, uid)
  }

  // ------------------------------------------------------------ connection lifecycle

  onConnect(_c: Conn): void {
    /* hello timeout is handled by the transport via helloAt */
  }

  onClose(c: Conn): void {
    if (!c.uid) return
    const set = this.conns.get(c.uid)
    set?.delete(c)
    if (set && set.size === 0) {
      this.conns.delete(c.uid)
      this.notifyFriendsOf(c.uid)
    }
  }

  isOnline(uid: string): boolean {
    return (this.conns.get(uid)?.size ?? 0) > 0
  }
  connectionCount(): number {
    let n = 0
    for (const s of this.conns.values()) n += s.size
    return n
  }
  codes(): Array<{ name: string; code: string }> {
    return Object.values(this.store.state.pets).map((p) => ({ name: p.name, code: p.code }))
  }

  /** Housekeeping, called on a timer. */
  sweep(): void {
    this.visits.sweep()
    this.chat.purge()
    this.visitRate.prune()
    this.lookupByUid.prune()
    this.lookupByIp.prune()
    this.newIdByIp.prune()
    this.authFailByIp.prune()
    const now = this.cfg.clock()
    for (const [k, b] of this.buckets) {
      if (now - b.idleSince() > 60_000 && !this.conns.has(k)) this.buckets.delete(k)
    }
  }

  // ------------------------------------------------------------ frames

  private reply(c: Conn, id: string | undefined, r: { ok: true } & Record<string, unknown>): void
  private reply(c: Conn, id: string | undefined, r: { ok: false; error: ErrorCode; retryMs?: number }): void
  private reply(c: Conn, id: string | undefined, r: Record<string, unknown>): void {
    c.send((id === undefined ? r : { id, ...r }) as Reply)
  }
  private fail(c: Conn, id: string | undefined, error: ErrorCode, retryMs?: number): void {
    this.counters.rejected++
    this.reply(c, id, retryMs === undefined ? { ok: false, error } : { ok: false, error, retryMs })
  }

  onFrame(c: Conn, raw: string): void {
    this.counters.frames++
    let f: unknown
    try {
      f = JSON.parse(raw)
    } catch {
      return this.fail(c, undefined, 'bad_frame')
    }
    if (typeof f !== 'object' || f === null || Array.isArray(f)) return this.fail(c, undefined, 'bad_frame')
    const fr = f as Record<string, unknown>
    const id =
      typeof fr.id === 'string' && fr.id.length <= 32
        ? fr.id
        : typeof fr.id === 'number' && Number.isSafeInteger(fr.id)
          ? String(fr.id)
          : undefined
    if (typeof fr.op !== 'string' || fr.op.length > 24) return this.fail(c, id, 'bad_frame')

    // 20 frames a second per identity (per connection before hello), burst of the same size.
    const key = c.uid ?? `conn:${c.id}`
    let b = this.buckets.get(key)
    if (!b) {
      b = new TokenBucket(this.cfg.msgPerSec, this.cfg.msgPerSec, this.cfg.clock)
      this.buckets.set(key, b)
    }
    if (!b.take()) {
      this.counters.rateLimited++
      const n = (this.overs.get(key) ?? 0) + 1
      this.overs.set(key, n)
      this.fail(c, id, 'rate_limited', 1000)
      if (n % 200 === 0) {
        this.log.log('flood_close', { uid: short(c.uid), ip: c.ip })
        c.close(1008, 'flood')
      }
      return
    }
    this.overs.delete(key)

    const op = fr.op
    if (op === 'ping') return this.reply(c, id, { ok: true, pong: true })
    if (op === 'hello') return this.hello(c, id, fr)
    if (!c.uid) return this.fail(c, id, 'not_authenticated')
    switch (op) {
      case 'pet.upsert':
        return this.upsertPet(c, id, fr)
      case 'pet.person':
        return this.setPerson(c, id, fr)
      case 'pet.newcode':
        return this.changeCode(c, id, fr)
      case 'friend.request':
        return this.friendRequest(c, id, fr)
      case 'friend.respond':
        return this.friendRespond(c, id, fr)
      case 'friend.list':
        return this.friendList(c, id, fr)
      case 'send':
        return this.send(c, id, fr)
      case 'chat.send':
        return this.chatSend(c, id, fr)
      case 'chat.sync':
        if (!this.strict(fr, [])) return this.fail(c, id, 'bad_args')
        return this.reply(c, id, { ok: true, ...this.chat.sync(c.uid) })
      case 'chat.ack':
        return this.chatAck(c, id, fr)
      case 'chat.set':
        if (!this.strict(fr, ['on']) || typeof fr.on !== 'boolean') return this.fail(c, id, 'bad_args')
        this.chat.set(c.uid, fr.on)
        return this.reply(c, id, { ok: true })
      default:
        return this.fail(c, id, 'unknown_op')
    }
  }

  private strict(fr: Record<string, unknown>, allowed: string[]): boolean {
    return Object.keys(fr).every((k) => k === 'id' || k === 'op' || allowed.includes(k))
  }

  // ------------------------------------------------------------ identity

  private hello(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (c.uid) return this.fail(c, id, 'already_authenticated')
    if (!this.strict(fr, ['uid', 'token'])) return this.fail(c, id, 'bad_args')
    const wait = this.authFailByIp.lockedFor(c.ip)
    if (wait > 0) {
      this.counters.rateLimited++
      return this.fail(c, id, 'rate_limited', wait)
    }
    if (fr.token === undefined && fr.uid === undefined) {
      if (this.newIdByIp.hit(c.ip) > this.cfg.newIdentitiesPerHour) {
        this.counters.rateLimited++
        return this.fail(c, id, 'rate_limited', 60_000)
      }
      const uid = randomUUID()
      const token = randomBytes(18).toString('base64url')
      this.store.state.identities[uid] = { tokenHash: sha(token), createdAt: this.cfg.clock() }
      this.tokenIndex.set(sha(token), uid)
      // The token is shown once and only its hash is kept. Written now, not after the debounce:
      // a crash in that window would leave the client with an identity the relay forgot.
      this.store.touch()
      this.store.flush()
      this.counters.newIdentities++
      this.attach(c, uid)
      this.log.log('identity_new', { uid: short(uid), ip: c.ip })
      return this.reply(c, id, { ok: true, uid, token, resumed: false })
    }
    if (typeof fr.token !== 'string' || fr.token.length > 64) return this.badToken(c, id)
    const hash = sha(fr.token)
    const uid = this.tokenIndex.get(hash)
    // an unknown token and a token for a different uid answer the same way
    if (!uid || (fr.uid !== undefined && fr.uid !== uid)) return this.badToken(c, id)
    const stored = this.store.state.identities[uid]
    if (!stored || !timingSafeEqual(Buffer.from(stored.tokenHash), Buffer.from(hash))) return this.badToken(c, id)
    this.counters.logins++
    this.attach(c, uid)
    this.log.log('identity_resume', { uid: short(uid), ip: c.ip })
    this.reply(c, id, { ok: true, uid, resumed: true })
  }

  private badToken(c: Conn, id: string | undefined): void {
    this.counters.authFailures++
    this.authFailByIp.attempt(c.ip)
    this.log.log('auth_fail', { ip: c.ip })
    this.fail(c, id, 'bad_token')
  }

  private attach(c: Conn, uid: string): void {
    c.uid = uid
    let set = this.conns.get(uid)
    if (!set) this.conns.set(uid, (set = new Set()))
    const first = set.size === 0
    set.add(c)
    if (first) this.notifyFriendsOf(uid)
  }

  // ------------------------------------------------------------ pets and friends

  private upsertPet(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, ['name', 'appearance', 'level'])) return this.fail(c, id, 'bad_args')
    const name = parseCatName(fr.name)
    const appearance = parseAppearance(fr.appearance)
    const level = fr.level
    if (!name) return this.fail(c, id, 'bad_name')
    if (!appearance) return this.fail(c, id, 'bad_appearance')
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 100000)
      return this.fail(c, id, 'bad_level')
    const uid = c.uid!
    const old = this.store.state.pets[uid]
    let code = old?.code
    if (!code) {
      do code = generateCode(this.cfg.rand)
      while (this.codeIndex.has(code))
      this.codeIndex.set(code, uid)
    }
    this.store.state.pets[uid] = { name, appearance, level, code }
    this.store.touch()
    if (!old) this.store.flush() // a first friend code is handed out: do not lose it
    this.notifyFriendsOf(uid)
    this.reply(c, id, { ok: true, code })
  }

  /** Mirrors stray.set_person_name: null asks, an empty name deletes. */
  private setPerson(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, ['name'])) return this.fail(c, id, 'bad_args')
    const me = c.uid!
    const people = this.store.state.people
    if (fr.name !== null) {
      if (!this.store.state.pets[me]) return this.fail(c, id, 'no_pet')
      const name = fr.name === '' ? '' : parseCatName(fr.name)
      if (name === null) return this.fail(c, id, 'bad_name')
      if ((people[me] ?? '') !== name) {
        if (name) people[me] = name
        else delete people[me]
        this.store.touch()
        this.notifyFriendsOf(me)
      }
    }
    this.reply(c, id, { ok: true, name: people[me] ?? null })
  }

  /** Mirrors stray.change_friend_code: the old code leads nowhere, friends and blocks stay. */
  private changeCode(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, [])) return this.fail(c, id, 'bad_args')
    const me = c.uid!
    const pet = this.store.state.pets[me]
    if (!pet) return this.fail(c, id, 'no_pet')
    const now = this.cfg.clock()
    const log = (this.store.state.codeLog[me] ?? []).filter((t) => t > now - 86_400_000)
    if (log.length >= this.cfg.codeChangesPerDay) return this.reply(c, id, { ok: true, status: 'limit' })
    const old = pet.code
    let code: string
    // the old one is still in the index, so it is never drawn again here
    do code = generateCode(this.cfg.rand)
    while (this.codeIndex.has(code))
    this.codeIndex.delete(old)
    this.codeIndex.set(code, me)
    pet.code = code
    this.store.state.codeLog[me] = [...log, now]
    const told: string[] = []
    this.store.state.friendships = this.store.state.friendships.filter((f) => {
      // whoever sent an open request would read the new code in their own list
      if (f.addressee === me && f.status === 'pending') {
        told.push(f.requester)
        return false
      }
      if (f.status === 'blocked' && f.blockedBy !== me && (f.requester === me || f.addressee === me))
        f.blockedCode ??= old
      return true
    })
    this.store.touch()
    this.store.flush() // a code is handed out: do not lose it
    this.reply(c, id, { ok: true, status: 'ok', code })
    this.pushTo(me, { push: 'friends' })
    for (const uid of told) this.pushTo(uid, { push: 'friends' })
    this.notifyFriendsOf(me)
  }

  private friendOf(a: string, b: string): Friendship | undefined {
    return this.store.state.friendships.find(
      (f) => (f.requester === a && f.addressee === b) || (f.requester === b && f.addressee === a)
    )
  }
  private areFriends(a: string, b: string): boolean {
    return this.friendOf(a, b)?.status === 'accepted'
  }

  private friendRequest(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, ['code'])) return this.fail(c, id, 'bad_args')
    if (typeof fr.code !== 'string' || fr.code.length > 40) return this.fail(c, id, 'bad_code')
    const me = c.uid!
    // Code lookups are the way to enumerate users: 10 a minute, then a lockout.
    const wait = Math.max(this.lookupByUid.attempt(me), this.lookupByIp.attempt(c.ip))
    if (wait > 0) {
      this.counters.rateLimited++
      this.log.log('lookup_locked', { uid: short(me), ip: c.ip })
      return this.fail(c, id, 'rate_limited', wait)
    }
    if (!this.store.state.pets[me]) return this.fail(c, id, 'no_pet')
    const code = normalizeCode(fr.code)
    if (!code) return this.fail(c, id, 'bad_code')
    this.counters.friendRequests++
    const status = this.doRequest(me, code)
    this.reply(c, id, { ok: true, status })
  }

  /** Mirrors stray.send_friend_request. */
  private doRequest(me: string, code: string): RequestStatus {
    const other = this.codeIndex.get(code)
    if (!other) return 'not_found'
    if (other === me) return 'self'
    const f = this.friendOf(me, other)
    if (f) {
      if (f.status === 'blocked') return 'not_found' // nothing is revealed to the blocked side
      if (f.status === 'accepted') return 'already'
      if (f.requester === other) {
        f.status = 'accepted'
        this.changed(me, other)
        return 'accepted'
      }
      return 'already'
    }
    const now = this.cfg.clock()
    const log = (this.store.state.requestLog[me] ?? []).filter((t) => t > now - 86_400_000)
    if (log.length >= this.cfg.friendRequestsPerDay) {
      this.store.state.requestLog[me] = log
      return 'limit'
    }
    log.push(now)
    this.store.state.requestLog[me] = log
    this.store.state.friendships.push({
      id: this.store.state.nextFriendId++,
      requester: me,
      addressee: other,
      status: 'pending',
      blockedBy: null,
      createdAt: now
    })
    this.changed(me, other)
    return 'sent'
  }

  private changed(a: string, b: string): void {
    this.store.touch()
    this.pushTo(a, { push: 'friends' })
    this.pushTo(b, { push: 'friends' })
  }

  /** Mirrors stray.respond_friend. */
  private friendRespond(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, ['friendId', 'action'])) return this.fail(c, id, 'bad_args')
    const me = c.uid!
    const fid = fr.friendId
    const action = fr.action as FriendAction
    if (typeof fid !== 'number' || !Number.isSafeInteger(fid)) return this.fail(c, id, 'bad_args')
    const list = this.store.state.friendships
    const f = list.find((x) => x.id === fid && (x.requester === me || x.addressee === me))
    if (!f) return this.fail(c, id, 'not_found')
    const other = f.requester === me ? f.addressee : f.requester
    const remove = () => list.splice(list.indexOf(f), 1)
    if (action === 'accept' && f.addressee === me && f.status === 'pending') f.status = 'accepted'
    else if (action === 'decline' && f.addressee === me && f.status === 'pending') remove()
    else if (action === 'cancel' && f.requester === me && f.status === 'pending') remove()
    else if (action === 'remove' && f.status === 'accepted') {
      remove()
      this.visits.endBetween(me, other)
      this.chat.endBetween(me, other)
    } else if (action === 'block' && f.status !== 'blocked') {
      f.status = 'blocked'
      f.blockedBy = me
      this.visits.endBetween(me, other)
      this.chat.endBetween(me, other)
    } else if (action === 'unblock' && f.status === 'blocked' && f.blockedBy === me) remove()
    else return this.fail(c, id, 'not_allowed')
    this.changed(me, other)
    this.reply(c, id, { ok: true })
  }

  /** Mirrors stray.friends_overview: blocked rows only for the blocker. */
  private friendList(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, [])) return this.fail(c, id, 'bad_args')
    const me = c.uid!
    const rows: FriendRow[] = []
    for (const f of this.store.state.friendships) {
      if (f.requester !== me && f.addressee !== me) continue
      if (f.status === 'blocked' && f.blockedBy !== me) continue
      const other = f.requester === me ? f.addressee : f.requester
      const p = this.store.state.pets[other]
      if (!p) continue
      // for friends, and for whoever is asked: not for somebody who only typed a code
      const person =
        f.status === 'accepted' || (f.status === 'pending' && f.addressee === me)
          ? this.store.state.people[other]
          : undefined
      rows.push({
        id: f.id,
        kind:
          f.status === 'accepted'
            ? 'friend'
            : f.status === 'blocked'
              ? 'blocked'
              : f.addressee === me
                ? 'incoming'
                : 'outgoing',
        uid: other,
        name: p.name,
        ...(person ? { person } : {}),
        appearance: p.appearance,
        level: p.level,
        code: (f.status === 'blocked' && f.blockedCode) || p.code,
        // only accepted friends learn who is online
        online: f.status === 'accepted' && this.isOnline(other)
      })
    }
    rows.sort((a, b) => a.name.localeCompare(b.name))
    this.reply(c, id, { ok: true, friends: rows })
  }

  private notifyFriendsOf(uid: string): void {
    for (const f of this.store.state.friendships) {
      if (f.status !== 'accepted') continue
      if (f.requester === uid) this.pushTo(f.addressee, { push: 'friends' })
      else if (f.addressee === uid) this.pushTo(f.requester, { push: 'friends' })
    }
  }

  // ------------------------------------------------------------ messages

  private pushTo(uid: string, p: Push): number {
    const set = this.conns.get(uid)
    if (!set) return 0
    for (const c of set) c.send(p)
    return set.size
  }

  private chatSend(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, ['to', 'text', 'about'])) return this.fail(c, id, 'bad_args')
    const r = this.chat.send(c.uid!, fr.to, fr.text, fr.about)
    this.log.log('chat', { from: short(c.uid), to: short(str(fr.to)), status: r.status })
    if (r.status === 'sent') {
      this.counters.chats++
      this.pushTo(fr.to as string, { push: 'chat' })
    }
    // the message id goes under its own name: `id` is the request's
    this.reply(c, id, { ok: true, status: r.status, ...(r.id !== undefined ? { sentId: r.id } : {}) })
  }

  private chatAck(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    const ids = fr.ids
    if (!this.strict(fr, ['ids']) || !Array.isArray(ids) || ids.length > 200 || !ids.every(Number.isSafeInteger))
      return this.fail(c, id, 'bad_args')
    this.chat.ack(c.uid!, ids as number[])
    this.reply(c, id, { ok: true })
  }

  private send(c: Conn, id: string | undefined, fr: Record<string, unknown>): void {
    if (!this.strict(fr, ['channel', 'event', 'payload'])) return this.fail(c, id, 'bad_args')
    const me = c.uid!
    const m = typeof fr.channel === 'string' ? CHANNEL.exec(fr.channel) : null
    if (!m) return this.fail(c, id, 'bad_channel')
    const target = m[1]!
    // 1. Channel authorisation: the same two rules as the realtime.messages policies.
    if (target !== me && !this.areFriends(me, target)) {
      this.log.log('send_denied', { from: short(me), to: short(target), why: 'not_friend' })
      return this.fail(c, id, 'not_allowed')
    }
    // 2. Whitelist (the Edge Function part).
    const parsed = parseMessage(fr.event, fr.payload)
    if (!parsed.ok) {
      this.log.log('send_rejected', { from: short(me), event: str(fr.event), why: parsed.error })
      return this.fail(c, id, parsed.error as ErrorCode)
    }
    const msg = parsed.msg
    // 3. Visit rules.
    if (msg.type === 'visit' && this.visitRate.hit(me) > this.cfg.visitsPerMin) {
      this.counters.rateLimited++
      return this.fail(c, id, 'rate_limited', 60_000)
    }
    const v = this.visits.apply(me, target, msg)
    if (!v.ok) {
      this.log.log('send_rejected', { from: short(me), event: msg.type, why: v.error })
      return this.fail(c, id, v.error)
    }
    const { type, ...payload } = msg
    const delivered = this.pushTo(target, {
      push: 'msg',
      channel: `pet:${target}`,
      from: me,
      event: type as EventName,
      payload
    })
    this.counters.delivered += delivered
    if (type === 'visit') this.counters.visits++
    else if (type === 'steal') this.counters.steals++
    else if (type === 'drop') this.counters.drops++
    else if (type === 'shoo') this.counters.shoos++
    else if (type === 'mess') this.counters.mess++
    // Type and size only, never the contents.
    this.log.log('msg', {
      type,
      size: Buffer.byteLength(JSON.stringify(fr.payload)),
      from: short(me),
      to: short(target),
      delivered
    })
    this.reply(c, id, { ok: true, delivered })
  }
}

export const short = (uid: string | null): string | null => (uid ? uid.slice(0, 8) : null)
const str = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 20) : typeof v)
