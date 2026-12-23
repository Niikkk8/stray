// LocalSimulator: a FriendsTransport that plays fake friends on this machine, so the whole visit
// loop (arrive, mess, steal, shoo, go home, visit them, come back with loot) runs with no network.
// It emits raw event + payload pairs, exactly like a broadcast would, so the session's whitelist
// validation is exercised on every message.

import {
  ACCESSORIES,
  COATS,
  REPLIES,
  SIGNS,
  encodeVisitMessage,
  hashString,
  itemsForVisit,
  type Appearance,
  type ItemId,
  type SignId,
  type VisitMessage
} from '@stray/protocol'
import type { ChatIn, ChatPort, ChatSent, Clock, FriendsTransport, IncomingHandler, Me } from './transport'

export interface SimOptions {
  rnd: () => number
  /** chance that the fake friend shoos your cat after it steals (0 to 1) */
  shooChance: number
  /** fake friends refuse visits with this reason (tests) */
  refuse?: 'busy' | 'asleep' | 'focus' | 'nobody'
  /** fake friends never answer (tests the 10 s timeout) */
  silent?: boolean
}

/** Timeline of a fake friend's visit to you, in ms after your visit_ok. */
export const SIM_GUEST_SCRIPT = {
  pawAt: 2500,
  spillAt: 5500,
  stealAt: 9500,
  endAt: 17000,
  endAfterShooMs: 400
} as const

const SIM_HOST_ANSWER_MS = 700
export const SIM_REPLY_MS = 2500
const SIM_HOST_SHOO_DELAY_MS = 1500

const CAT_NAMES = ['Mochi', 'Pickle', 'Bean', 'Tofu', 'Olive', 'Miso', 'Waffle', 'Sushi']

/** Same code -> same fake friend: id, name and look. */
export function fakeFriend(code: string): { userId: string; name: string; appearance: Appearance } {
  const h = hashString(code)
  const hex = (n: number, len: number): string => (n >>> 0).toString(16).padStart(8, '0').slice(0, len)
  const h2 = hashString(code + '#2')
  const h3 = hashString(code + '#3')
  const h4 = hashString(code + '#4')
  const userId = `${hex(h, 8)}-${hex(h2, 4)}-4${hex(h2 >>> 4, 3)}-a${hex(h3, 3)}-${hex(h3, 4)}${hex(h4, 8)}`
  const name = CAT_NAMES[h % CAT_NAMES.length]!
  const appearance: Appearance = {
    coat: COATS[h % COATS.length]!,
    pattern: 'tabby',
    eyes: 'green',
    accessory: ACCESSORIES[(h >>> 8) % ACCESSORIES.length]!
  }
  return { userId, name, appearance }
}

interface GuestRun {
  visitId: string
  code: string
  timers: unknown[]
  stolen: ItemId | null
  acked: boolean
}
interface HostRun {
  visitId: string
  code: string
  shooTimer: unknown | null
}

export class LocalSimulator implements FriendsTransport, ChatPort {
  readonly kind = 'simulator' as const
  readonly presenceIsExact = true
  readonly chatReady = true
  private chatCbs: ((m: ChatIn[], waiting: ReadonlySet<number>) => void)[] = []
  private chatN = 0
  private handlers: IncomingHandler[] = []
  private me: Me | null = null
  private guest: GuestRun | null = null
  private host: HostRun | null = null
  private n = 0
  /** every message the simulator received from you, for tests and the log */
  readonly received: { to: string; msg: VisitMessage }[] = []

  constructor(
    private clock: Clock,
    private opts: SimOptions
  ) {}

  async connect(me: Me): Promise<void> {
    this.me = me
  }
  async disconnect(): Promise<void> {
    this.cancelGuest()
    if (this.host?.shooTimer) this.clock.clearTimeout(this.host.shooTimer)
    this.host = null
    this.me = null
  }
  isOnline(_code: string): boolean {
    return this.me !== null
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
  async setChat(_on: boolean): Promise<void> {}
  async sendChat(_code: string, _text: string, _about: SignId | null): Promise<ChatSent> {
    return { status: 'sent', id: ++this.chatN }
  }
  /** A fake friend writes. `waiting` = your own messages nobody has picked up. */
  startIncomingChat(code: string, text: string, waiting: number[] = [], about: SignId | null = null): void {
    for (const cb of this.chatCbs) cb([{ id: ++this.chatN, code, text, about, at: this.clock.now() }], new Set(waiting))
  }

  /** Deliver a raw broadcast to you, as if it came from a friend. Also used to test junk input. */
  injectRaw(fromCode: string, event: string, payload: unknown): void {
    for (const h of [...this.handlers]) h(fromCode, event, payload)
  }

  private emit(fromCode: string, msg: VisitMessage): void {
    const { event, payload } = encodeVisitMessage(msg)
    this.injectRaw(fromCode, event, JSON.parse(JSON.stringify(payload)))
  }

  private at(run: GuestRun, ms: number, fn: () => void): void {
    run.timers.push(this.clock.setTimeout(fn, ms))
  }

  private cancelGuest(): void {
    if (!this.guest) return
    for (const t of this.guest.timers) this.clock.clearTimeout(t)
    this.guest = null
  }

  /** A fake friend's cat asks to visit you. Returns the visit id. */
  startIncomingVisit(fromCode: string): string | null {
    if (!this.me || this.guest) return null
    const f = fakeFriend(fromCode)
    const visitId = `sim-${(++this.n).toString(36)}-${hashString(fromCode + this.clock.now()).toString(36)}`
    this.guest = { visitId, code: fromCode, timers: [], stolen: null, acked: false }
    this.emit(fromCode, { type: 'visit', visitId, from: f.userId, name: f.name, appearance: f.appearance, level: 1 })
    return visitId
  }

  /** A fake friend sends you a sign. */
  startIncomingSign(fromCode: string): boolean {
    if (!this.me) return false
    const f = fakeFriend(fromCode)
    const sign = SIGNS[Math.floor(this.opts.rnd() * SIGNS.length)] ?? 'break'
    const visitId = `sim-s${(++this.n).toString(36)}-${hashString(fromCode + this.clock.now()).toString(36)}`
    this.emit(fromCode, { type: 'sign', visitId, sign, name: f.name, appearance: f.appearance })
    return true
  }

  /** Messages you send to a friend arrive here. */
  sendVisit(toCode: string, msg: VisitMessage): void {
    this.received.push({ to: toCode, msg })
    if (!this.me) return
    if (msg.type === 'sign') {
      if (this.opts.silent) return
      this.clock.setTimeout(() => {
        const reply = REPLIES[Math.floor(this.opts.rnd() * REPLIES.length)] ?? 'yes'
        this.emit(toCode, { type: 'reply', visitId: msg.visitId, reply })
      }, SIM_REPLY_MS)
      return
    }
    if (msg.type === 'reply') return
    // --- the friend is your guest ---
    const g = this.guest
    if (g && msg.visitId === g.visitId && toCode === g.code) {
      if (msg.type === 'visit_ok' && !g.acked) {
        g.acked = true
        const items = itemsForVisit(g.visitId)
        const steal = items[items.length - 1]!
        this.at(g, SIM_GUEST_SCRIPT.pawAt, () => this.emit(g.code, { type: 'mess', visitId: g.visitId, print: 'paw' }))
        this.at(g, SIM_GUEST_SCRIPT.spillAt, () =>
          this.emit(g.code, { type: 'mess', visitId: g.visitId, print: 'spill' })
        )
        this.at(g, SIM_GUEST_SCRIPT.stealAt, () => {
          g.stolen = steal
          this.emit(g.code, { type: 'steal', visitId: g.visitId, item: steal })
        })
        this.at(g, SIM_GUEST_SCRIPT.endAt, () => {
          this.emit(g.code, { type: 'visit_end', visitId: g.visitId, by: 'guest' })
          this.guest = null
        })
      } else if (msg.type === 'visit_no') {
        this.cancelGuest()
      } else if (msg.type === 'shoo') {
        const stolen = g.stolen
        for (const t of g.timers) this.clock.clearTimeout(t)
        g.timers = []
        if (stolen) this.emit(g.code, { type: 'drop', visitId: g.visitId, item: stolen })
        this.at(g, SIM_GUEST_SCRIPT.endAfterShooMs, () => {
          this.emit(g.code, { type: 'visit_end', visitId: g.visitId, by: 'guest' })
          this.guest = null
        })
      } else if (msg.type === 'visit_end') {
        this.cancelGuest()
      }
      return
    }
    // --- you are visiting the friend ---
    if (msg.type === 'visit') {
      if (this.opts.silent) return
      this.clock.setTimeout(() => {
        if (this.opts.refuse) {
          this.emit(toCode, { type: 'visit_no', visitId: msg.visitId, reason: this.opts.refuse })
          return
        }
        this.host = { visitId: msg.visitId, code: toCode, shooTimer: null }
        this.emit(toCode, { type: 'visit_ok', visitId: msg.visitId })
      }, SIM_HOST_ANSWER_MS)
      return
    }
    const h = this.host
    if (!h || msg.visitId !== h.visitId) return
    if (msg.type === 'steal' && this.opts.rnd() < this.opts.shooChance) {
      h.shooTimer = this.clock.setTimeout(() => {
        h.shooTimer = null
        this.emit(h.code, { type: 'shoo', visitId: h.visitId })
      }, SIM_HOST_SHOO_DELAY_MS)
    }
    if (msg.type === 'visit_end') {
      if (h.shooTimer) this.clock.clearTimeout(h.shooTimer)
      this.host = null
    }
  }
}

/** A pretend friend that is always there in the simulator, so the loop can be tried with no codes. */
export const DEMO_FRIEND = 'noodle-pickle-47'

/** The friends list of a screenshot run. */
export const DEMO_ROWS = (
  [
    [DEMO_FRIEND, 'friend', true, 'Niket'],
    ['otter-comet-42', 'friend', true, ''],
    ['mochi-pebble-12', 'friend', false, ''],
    ['waffle-comet-31', 'incoming', false, '']
  ] as const
).map(([code, kind, online, person], i) => ({ id: i + 1, kind, code, online, person, ...fakeFriend(code) }))
