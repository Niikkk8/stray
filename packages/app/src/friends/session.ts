// FriendsSession: the visit rules on top of a FriendsTransport. Runs in the main process.
// Every incoming message is validated with parseVisitMessage (whitelists) and the host rules
// (refusal, acceptsInVisit); anything else is dropped and logged. It drives the overlay world
// with WorldCommands and listens to WorldEvents (shoo clicks, the cat leaving and coming home).

import type { WorldCommand, WorldEvent } from '../behaviour/world'
import {
  ANSWER_MS,
  ITEMS,
  MAX_MESS_PER_VISIT,
  MAX_STEALS_PER_VISIT,
  VISIT_MS,
  acceptsInVisit,
  itemsForVisit,
  parseVisitMessage,
  refusal,
  type ActiveVisit,
  type ItemId,
  type ReplyId,
  type SignId,
  type VisitMessage
} from '@stray/protocol'
import type { CodeMoves } from './codes'
import type { Clock, FriendsTransport, Me } from './transport'

/**
 * Receive-side limits, per sender, per rolling minute. The relay has its own; these protect the
 * app from a misbehaving or forged sender all the same. Anything over is dropped.
 */
export const RECEIVE_LIMITS = { visit: 4, sign: 6, mess: 20, any: 60, total: 300 } as const
/** Signs remembered so that an answer can be matched to them. */
const MAX_OPEN_SIGNS = 30
const MINUTE = 60_000
/** Sender buckets kept at once; a relay that invents senders cannot grow memory without bound. */
const MAX_TRACKED_SENDERS = 500

/** How long your cat stays at a friend's before coming home (the real cap is VISIT_MS). */
const AWAY_SCRIPT = { pawAt: 1500, stealAt: 3500, endAt: 7000, returnAfterShooMs: 1200 } as const

interface SessionDeps {
  transport: FriendsTransport
  clock: Clock
  rnd: () => number
  me: () => Me
  isFriend: (code: string) => boolean
  /** Your own rules for who may visit. Friends only is not a setting: the session always applies it. */
  consent: () => Consent
  flags: () => { paused: boolean; hidden: boolean }
  world: (cmd: WorldCommand) => void
  notify: (text: string) => void
  log: (text: string) => void
  onLoot: (item: ItemId, fromCode: string) => void
  /** what became of something the person asked for: shown to them, not only logged */
  tell: (text: string) => void
  /** what to call a friend in those lines */
  nameOf: (code: string) => string
  /** what the name tag of a friend's cat says; `cat` is the name it came with */
  tagOf: (code: string, cat: string) => string
  /** a friend answered one of your signs */
  onReply: (fromCode: string, reply: ReplyId) => void
  /** friends can be answered in your own words (chat is on and the server knows it) */
  canWrite: () => boolean
  /** the person wants to answer this sign in their own words */
  onWrite: (toCode: string, about: SignId) => void
}

/** The user's consent settings, read fresh on every incoming message. */
export interface Consent {
  /** do not disturb: every visit is refused and nothing arrives */
  doNotDisturb: boolean
  /** codes the user blocked: their visits are refused, their messages dropped */
  blocked: ReadonlySet<string>
  /** codes of friends the user switched visits off for */
  noVisits: ReadonlySet<string>
}

interface Hosting {
  visit: ActiveVisit
  code: string
  items: ItemId[]
  stolen: ItemId | null
  steals: number
  messes: number
  timer: unknown
}
interface Away {
  visitId: string
  code: string
  phase: 'asking' | 'leaving' | 'there' | 'returning'
  /** the person sent it, so they hear how it went */
  asked: boolean
  stolen: ItemId | null
  timers: unknown[]
  shooed: boolean
  startedAt: number
}

export class FriendsSession {
  hosting: Hosting | null = null
  away: Away | null = null
  dropped = 0
  rateLimited = 0
  private seen = new Map<string, number[]>()
  private unsub: (() => void) | null = null
  private n = 0
  /** message id to friend code: signs you sent, and signs waiting for your answer */
  private sent = new Map<string, string>()
  private received = new Map<string, { code: string; sign: SignId }>()

  constructor(private d: SessionDeps) {}

  /** Whose place your cat is at right now, or on the way to or from. Null while it is here or still asking. */
  get trip(): string | null {
    return this.away && this.away.phase !== 'asking' ? this.away.code : null
  }

  start(): void {
    this.unsub = this.d.transport.onMessage((from, event, payload) => this.onIncoming(from, event, payload))
  }

  stop(): void {
    this.unsub?.()
    this.unsub = null
    this.clearAway()
    if (this.hosting) this.d.clock.clearTimeout(this.hosting.timer)
    this.hosting = null
  }

  private send(to: string, msg: VisitMessage): void {
    try {
      this.d.transport.sendVisit(to, msg)
    } catch (e) {
      this.d.log(`send failed: ${(e as Error).message}`)
    }
  }

  private newVisitId(): string {
    return `v${this.d.clock.now().toString(36)}${(++this.n).toString(36)}${Math.floor(this.d.rnd() * 1e6).toString(36)}`
  }

  /** A visit in either direction is going on. */
  busy(): boolean {
    return this.hosting !== null || this.away !== null
  }

  private remember<T>(map: Map<string, T>, id: string, v: T): void {
    map.set(id, v)
    if (map.size > MAX_OPEN_SIGNS) map.delete(map.keys().next().value as string)
  }

  /**
   * Send a friend's screen a sign, carried by your cat's double. No visit needed.
   * 'maybe' = it went out, but the friend looks offline, and a sign is not kept for later.
   */
  sendSign(code: string, sign: SignId): 'sent' | 'maybe' | 'offline' | 'unknown' {
    if (!this.d.isFriend(code)) return 'unknown'
    const online = this.d.transport.isOnline(code)
    if (!online && this.d.transport.presenceIsExact) return 'offline'
    const me = this.d.me()
    const visitId = this.newVisitId()
    this.remember(this.sent, visitId, code)
    this.send(code, { type: 'sign', visitId, sign, name: me.name, appearance: me.appearance })
    return online ? 'sent' : 'maybe'
  }

  /**
   * Your cat goes to visit a friend. Where the online dot is only a good guess, the friend is asked
   * whatever it says: no answer within ANSWER_MS means nobody is there.
   */
  visitFriend(code: string, by: 'person' | 'auto' = 'person'): 'sent' | 'busy' | 'offline' | 'unknown' {
    if (!this.d.isFriend(code)) return 'unknown'
    if (this.away || this.hosting) return 'busy'
    if (this.d.transport.presenceIsExact && !this.d.transport.isOnline(code)) return 'offline'
    const me = this.d.me()
    const visitId = this.newVisitId()
    const away: Away = {
      visitId,
      code,
      phase: 'asking',
      asked: by === 'person',
      stolen: null,
      timers: [],
      shooed: false,
      startedAt: this.d.clock.now()
    }
    this.away = away
    away.timers.push(
      this.d.clock.setTimeout(() => {
        if (this.away === away && away.phase === 'asking') {
          this.outcome(away, `No answer from ${this.d.nameOf(code)}. Maybe later.`)
          this.away = null
        }
      }, ANSWER_MS)
    )
    this.send(code, { type: 'visit', visitId, from: me.userId, name: me.name, appearance: me.appearance, level: 1 })
    return 'sent'
  }

  /** A trip that did not happen. Trips the cat takes by itself only go to the log. */
  private outcome(a: Away, text: string): void {
    if (a.asked) this.d.tell(text)
    else this.d.notify(text)
  }

  private clearAway(): void {
    if (!this.away) return
    for (const t of this.away.timers) this.d.clock.clearTimeout(t)
    this.away = null
  }

  /** Sliding-window count for one sender and kind; false = over the limit. */
  private allow(from: string, kind: 'visit' | 'sign' | 'mess' | 'any' | 'total', now: number): boolean {
    const key = `${from}|${kind}`
    const list = (this.seen.get(key) ?? []).filter((t) => now - t < MINUTE)
    if (list.length >= RECEIVE_LIMITS[kind]) {
      this.seen.set(key, list)
      return false
    }
    list.push(now)
    this.seen.set(key, list)
    if (this.seen.size > MAX_TRACKED_SENDERS) this.pruneSeen(now)
    return true
  }

  /** For tests: how many rate-limit buckets are held. */
  trackedSenders(): number {
    return this.seen.size
  }

  /** Drop buckets with nothing in the last minute; if still too many, drop the oldest. */
  private pruneSeen(now: number): void {
    for (const [k, list] of this.seen) if (list.every((t) => now - t >= MINUTE)) this.seen.delete(k)
    while (this.seen.size > MAX_TRACKED_SENDERS) {
      const oldest = this.seen.keys().next().value
      if (oldest === undefined || oldest.endsWith('|total')) break
      this.seen.delete(oldest)
    }
  }

  /** Raw broadcast in. Validated first; invalid, unexpected or over-limit messages are dropped. */
  onIncoming(fromCode: string, event: string, payload: unknown): void {
    const msg = parseVisitMessage(event, payload)
    if (!msg) {
      this.dropped++
      this.d.log(`dropped invalid message "${String(event).slice(0, 20)}" from ${String(fromCode).slice(0, 20)}`)
      return
    }
    const now = this.d.clock.now()
    const kind = msg.type === 'visit' ? 'visit' : msg.type === 'mess' ? 'mess' : msg.type === 'sign' ? 'sign' : null
    // one cap over every sender together, so a relay that invents senders is cut off as well
    if (!this.allow('*', 'total', now)) {
      this.rateLimited++
      return
    }
    // a blocked sender gets nothing but a refusal to a visit; do not disturb drops everything else
    const consent = this.d.consent()
    if (consent.blocked.has(fromCode) && msg.type !== 'visit') return this.ignore(msg, fromCode)
    if (!this.allow(fromCode, 'any', now) || (kind && !this.allow(fromCode, kind, now))) {
      this.rateLimited++
      if (this.rateLimited % 10 === 1)
        this.d.log(`rate limited ${msg.type} from ${fromCode} (${this.rateLimited} dropped so far)`)
      return
    }
    switch (msg.type) {
      case 'sign': {
        const f = this.d.flags()
        const allowed = this.d.isFriend(fromCode) && !consent.noVisits.has(fromCode) && !consent.doNotDisturb
        if (!allowed || f.paused || f.hidden) return this.ignore(msg, fromCode)
        this.remember(this.received, msg.visitId, { code: fromCode, sign: msg.sign })
        this.d.world({
          type: 'signArrive',
          id: msg.visitId,
          sign: msg.sign,
          write: this.d.canWrite(),
          look: {
            name: this.d.tagOf(fromCode, msg.name),
            coat: msg.appearance.coat,
            accessory: msg.appearance.accessory
          }
        })
        return
      }
      case 'reply': {
        if (this.sent.get(msg.visitId) !== fromCode) return this.ignore(msg, fromCode)
        this.sent.delete(msg.visitId)
        this.d.onReply(fromCode, msg.reply)
        return
      }
      case 'visit':
        return this.onVisit(fromCode, msg)
      case 'visit_ok': {
        const a = this.away
        if (!a || a.phase !== 'asking' || a.visitId !== msg.visitId || a.code !== fromCode)
          return this.ignore(msg, fromCode)
        a.phase = 'leaving'
        this.d.world({ type: 'catLeave' })
        return
      }
      case 'visit_no': {
        const a = this.away
        if (!a || a.phase !== 'asking' || a.visitId !== msg.visitId || a.code !== fromCode)
          return this.ignore(msg, fromCode)
        this.clearAway()
        const why = { nobody: 'is not taking visitors', busy: 'is busy', focus: 'is focusing', asleep: 'is asleep' }[
          msg.reason
        ]
        this.outcome(a, `${this.d.nameOf(fromCode)} ${why}. Maybe later.`)
        return
      }
      case 'visit_end': {
        const h = this.hosting
        if (h && h.visit.visitId === msg.visitId && h.code === fromCode && msg.by === 'guest') {
          this.d.clock.clearTimeout(h.timer)
          this.hosting = null
          this.d.world({ type: 'guestEnd' })
          return
        }
        const a = this.away
        if (a && a.visitId === msg.visitId && a.code === fromCode && msg.by === 'host') {
          this.goHome(a)
          return
        }
        return this.ignore(msg, fromCode)
      }
      default: {
        // steal, drop, mess, shoo: only inside the right visit, from the right side
        const h = this.hosting
        if (h && h.visit.visitId === msg.visitId && fromCode === h.code) {
          if (!acceptsInVisit(msg, h.visit, true, now, VISIT_MS)) return this.ignore(msg, fromCode)
          if (msg.type === 'steal') {
            // one theft per visit; an item not on the floor yet is put down first (relay guests
            // cannot know our floor), and it is always a whitelisted id
            if (h.stolen || h.steals >= MAX_STEALS_PER_VISIT) return this.ignore(msg, fromCode)
            h.steals++
            if (!h.items.includes(msg.item)) h.items.push(msg.item)
            h.stolen = msg.item
            this.d.world({ type: 'guestSteal', item: msg.item, ...(msg.x !== undefined ? { x: msg.x } : {}) })
          } else if (msg.type === 'mess') {
            if (h.messes >= MAX_MESS_PER_VISIT) return this.ignore(msg, fromCode)
            h.messes++
            this.d.world({ type: 'guestMess', print: msg.print, ...(msg.x !== undefined ? { x: msg.x } : {}) })
          } else if (msg.type === 'drop') {
            if (h.stolen !== msg.item) return this.ignore(msg, fromCode)
            h.stolen = null
            this.d.world({ type: 'guestDrop', item: msg.item })
          }
          return
        }
        const a = this.away
        if (a && a.visitId === msg.visitId && fromCode === a.code && a.phase === 'there') {
          const active: ActiveVisit = { visitId: a.visitId, guest: this.d.me().userId, startedAt: a.startedAt }
          if (!acceptsInVisit(msg, active, false, now, VISIT_MS)) return this.ignore(msg, fromCode)
          if (msg.type === 'shoo') this.shooedAway(a)
          return
        }
        return this.ignore(msg, fromCode)
      }
    }
  }

  private ignore(msg: VisitMessage, from: string): void {
    this.dropped++
    this.d.log(`ignored ${msg.type} for visit ${msg.visitId} from ${from}`)
  }

  private onVisit(fromCode: string, msg: Extract<VisitMessage, { type: 'visit' }>): void {
    const f = this.d.flags()
    const c = this.d.consent()
    const allowed = this.d.isFriend(fromCode) && !c.blocked.has(fromCode) && !c.noVisits.has(fromCode)
    // Friends only is always on (v1 has no setting for it). Do not disturb answers 'nobody' too.
    const why = refusal({
      accepts: c.doNotDisturb ? 'nobody' : 'friends',
      hosting: this.hosting !== null,
      away: this.away !== null,
      focusRound: f.paused,
      bedtime: false,
      hidden: f.hidden,
      isFriend: allowed
    })
    if (why) {
      this.send(fromCode, { type: 'visit_no', visitId: msg.visitId, reason: why })
      this.d.log(`refused visit from ${fromCode}: ${why}`)
      return
    }
    const items = itemsForVisit(msg.visitId)
    const timer = this.d.clock.setTimeout(() => {
      // a guest overstays: the host ends it
      if (this.hosting?.visit.visitId === msg.visitId) {
        this.send(this.hosting.code, { type: 'visit_end', visitId: msg.visitId, by: 'host' })
        this.hosting = null
        this.d.world({ type: 'guestEnd' })
      }
    }, VISIT_MS)
    this.hosting = {
      visit: { visitId: msg.visitId, guest: msg.from, startedAt: this.d.clock.now() },
      code: fromCode,
      items,
      stolen: null,
      steals: 0,
      messes: 0,
      timer
    }
    this.send(fromCode, { type: 'visit_ok', visitId: msg.visitId })
    this.d.world({
      type: 'guestArrive',
      look: { name: this.d.tagOf(fromCode, msg.name), coat: msg.appearance.coat, accessory: msg.appearance.accessory },
      items
    })
    this.d.log(`${msg.name} (${fromCode}) is visiting, items on the floor: ${items.join(', ')}`)
  }

  /** Friends who changed their code: a visit that is on, and signs waiting for an answer, go on. */
  moveCodes(moves: CodeMoves): void {
    const to = (code: string): string => moves.get(code) ?? code
    if (this.hosting) this.hosting.code = to(this.hosting.code)
    if (this.away) this.away.code = to(this.away.code)
    for (const [id, code] of this.sent) this.sent.set(id, to(code))
    for (const r of this.received.values()) r.code = to(r.code)
  }

  /** The user blocked this friend: end their visit now, and give up a trip to them. */
  endVisitsWith(code: string): void {
    const h = this.hosting
    if (h && h.code === code) {
      this.d.clock.clearTimeout(h.timer)
      this.send(code, { type: 'visit_end', visitId: h.visit.visitId, by: 'host' })
      this.hosting = null
      this.d.world({ type: 'guestEnd' })
    }
    const a = this.away
    if (a && a.code === code) {
      if (a.phase === 'asking') this.clearAway()
      else this.goHome(a)
    }
  }

  private shooedAway(a: Away): void {
    if (a.shooed) return
    a.shooed = true
    for (const t of a.timers) this.d.clock.clearTimeout(t)
    a.timers = []
    if (a.stolen) {
      this.send(a.code, { type: 'drop', visitId: a.visitId, item: a.stolen })
      a.stolen = null
    }
    this.send(a.code, { type: 'visit_end', visitId: a.visitId, by: 'guest' })
    a.timers.push(this.d.clock.setTimeout(() => this.goHome(a), AWAY_SCRIPT.returnAfterShooMs))
  }

  private goHome(a: Away): void {
    if (a.phase === 'returning') return
    for (const t of a.timers) this.d.clock.clearTimeout(t)
    a.timers = []
    a.phase = 'returning'
    this.d.world({ type: 'catReturn', item: a.stolen, shooed: a.shooed })
  }

  /** Events from the overlay world. */
  onWorldEvent(ev: WorldEvent): void {
    if (ev.type === 'signReply') {
      const from = this.received.get(ev.id)
      if (!from) return
      this.received.delete(ev.id)
      this.send(from.code, { type: 'reply', visitId: ev.id, reply: ev.reply })
      return
    }
    if (ev.type === 'signWrite') {
      const from = this.received.get(ev.id)
      this.received.delete(ev.id)
      if (from) this.d.onWrite(from.code, from.sign)
      return
    }
    switch (ev.type) {
      case 'shooed': {
        const h = this.hosting
        if (h) this.send(h.code, { type: 'shoo', visitId: h.visit.visitId })
        return
      }
      case 'catAway': {
        const a = this.away
        if (!a || a.phase !== 'leaving') return
        a.phase = 'there'
        a.startedAt = this.d.clock.now()
        const loot = itemsForVisit(a.visitId)
        const from = loot.length ? loot : ITEMS
        const pick = from[Math.floor(this.d.rnd() * from.length)] ?? 'sock'
        a.timers.push(
          this.d.clock.setTimeout(
            () => this.send(a.code, { type: 'mess', visitId: a.visitId, print: 'paw' }),
            AWAY_SCRIPT.pawAt
          )
        )
        a.timers.push(
          this.d.clock.setTimeout(() => {
            a.stolen = pick
            this.send(a.code, { type: 'steal', visitId: a.visitId, item: pick })
          }, AWAY_SCRIPT.stealAt)
        )
        a.timers.push(
          this.d.clock.setTimeout(() => {
            this.send(a.code, { type: 'visit_end', visitId: a.visitId, by: 'guest' })
            this.goHome(a)
          }, AWAY_SCRIPT.endAt)
        )
        return
      }
      case 'catHome': {
        const a = this.away
        if (!a) return
        if (ev.item) this.d.onLoot(ev.item, a.code)
        this.d.notify(
          ev.item
            ? `Your cat came home from ${this.d.nameOf(a.code)} with a ${ev.item}.`
            : `Your cat came home from ${this.d.nameOf(a.code)} empty-pawed.`
        )
        this.clearAway()
        return
      }
      case 'guestGone':
      case 'catSleep':
        return
    }
  }
}
