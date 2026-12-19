import { ITEMS, PRINTS, REFUSALS, itemsForVisit, type Appearance } from '@stray/protocol'
import type { FriendRow } from '@stray/protocol'
import type { VisitMessage } from '@stray/protocol'
import { RelayClient, RelayError, type Identity } from '../client/index.js'

interface Timing {
  idleMin: number
  idleMax: number // wait between visits
  answerMs: number // how long to wait for visit_ok / visit_no
  arriveMs: number // after visit_ok, before the first move
  messGapMin: number
  messGapMax: number
  messMin: number
  messMax: number // how many paw prints
  stealDelay: number // wander before the steal
  carryMin: number
  carryMax: number // time carrying the item before drop
  shooDelayMin: number
  shooDelayMax: number // host side: how fast to shoo a thief
  reconnectMs: number
}

export const NORMAL_TIMING: Timing = {
  idleMin: 8000,
  idleMax: 25000,
  answerMs: 10000,
  arriveMs: 1500,
  messGapMin: 1000,
  messGapMax: 3000,
  messMin: 2,
  messMax: 5,
  stealDelay: 1500,
  carryMin: 3000,
  carryMax: 8000,
  shooDelayMin: 500,
  shooDelayMax: 2000,
  reconnectMs: 2000
}

export function scaleTiming(t: Timing, speed: number): Timing {
  const s = (n: number) => Math.max(1, Math.round(n / speed))
  return {
    ...t,
    idleMin: s(t.idleMin),
    idleMax: s(t.idleMax),
    arriveMs: s(t.arriveMs),
    messGapMin: s(t.messGapMin),
    messGapMax: s(t.messGapMax),
    stealDelay: s(t.stealDelay),
    carryMin: s(t.carryMin),
    carryMax: s(t.carryMax),
    shooDelayMin: s(t.shooDelayMin),
    shooDelayMax: s(t.shooDelayMax),
    reconnectMs: s(t.reconnectMs)
  }
}

interface BotOptions {
  url: string
  name: string
  appearance: Appearance
  level?: number
  rng: () => number
  timing: Timing
  identity?: Identity
  onIdentity?: (id: Identity) => void
  /** Friend code of the owner to befriend. */
  friendCode?: string
  /** Send visits to friends. */
  visitsOut?: boolean
  /** Chance of answering a visit with visit_ok (else visit_no with a random reason). */
  okChance?: number
  /** Chance of shooing a visitor that steals. */
  shooChance?: number
  /** Chance a thief keeps the item (leaves without drop). */
  keepChance?: number
  log?: (ev: string, fields: Record<string, unknown>) => void
}

interface BotStats {
  visitsSent: number
  visitsOk: number
  visitsNo: number
  mess: number
  steals: number
  drops: number
  kept: number
  shooed: number
  visitsReceived: number
  okSent: number
  noSent: number
  shoosSent: number
}

/**
 * A simulated cat. It uses the same RelayClient as the app would, so everything it does
 * crosses the real WebSocket and the same checks as a real friend.
 */
export class Bot {
  client!: RelayClient
  code = ''
  uid = ''
  readonly stats: BotStats = {
    visitsSent: 0,
    visitsOk: 0,
    visitsNo: 0,
    mess: 0,
    steals: 0,
    drops: 0,
    kept: 0,
    shooed: 0,
    visitsReceived: 0,
    okSent: 0,
    noSent: 0,
    shoosSent: 0
  }
  private stopped = false
  private friends: FriendRow[] = []
  private waiters = new Set<{ done: () => void; visit: boolean }>()
  private answers = new Map<string, (a: 'ok' | 'no') => void>()
  private out: { visitId: string; host: string; shooed: boolean; ended: boolean } | null = null
  private hosted: { visitId: string; guest: string } | null = null
  private o: Required<Pick<BotOptions, 'okChance' | 'shooChance' | 'keepChance' | 'visitsOut'>> & BotOptions

  constructor(opts: BotOptions) {
    this.o = { okChance: 0.7, shooChance: 0.4, keepChance: 0.15, visitsOut: true, ...opts }
  }

  private log(ev: string, f: Record<string, unknown> = {}): void {
    const t = this.o.log
    if (t) t(ev, { bot: this.o.name, ...f })
  }
  private rand(a: number, b: number): number {
    return a + this.o.rng() * (b - a)
  }
  private pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.o.rng() * list.length)]!
  }

  /** Connects, creates the cat, befriends, and starts the schedule in the background. */
  async start(): Promise<void> {
    await this.connect()
    void this.loop()
  }

  private async connect(): Promise<void> {
    const c = new RelayClient({ url: this.o.url, ...(this.o.identity ? { identity: this.o.identity } : {}) })
    const id = await c.connect()
    this.client = c
    this.uid = id.uid
    if (!this.o.identity || this.o.identity.token !== id.token) this.o.onIdentity?.(id)
    this.o.identity = id
    c.onMessage((from, msg) => void this.onMessage(from, msg).catch(() => undefined))
    c.onFriendsChanged(() => void this.refresh().catch(() => undefined))
    c.onClose(() => {
      if (this.stopped) return
      this.log('disconnected')
      void this.reconnect()
    })
    this.code = await c.upsertPet(this.o.name, this.o.appearance, this.o.level ?? 1)
    this.log('ready', { code: this.code, uid: this.uid.slice(0, 8) })
    await this.refresh()
  }

  private async reconnect(): Promise<void> {
    while (!this.stopped) {
      await this.nap(this.o.timing.reconnectMs)
      try {
        await this.connect()
        return
      } catch {
        /* retry */
      }
    }
  }

  stop(): void {
    this.stopped = true
    for (const w of [...this.waiters]) w.done()
    this.client?.close()
  }

  /** visit naps end early when a shoo or a visit_end arrives; all naps end on stop(). */
  private nap(ms: number, visit = false): Promise<void> {
    return new Promise((resolve) => {
      const w = {
        visit,
        done: () => {
          clearTimeout(t)
          this.waiters.delete(w)
          resolve()
        }
      }
      const t = setTimeout(w.done, ms)
      this.waiters.add(w)
    })
  }
  private wakeVisit(): void {
    for (const w of [...this.waiters]) if (w.visit) w.done()
  }

  // ------------------------------------------------------------ friends

  async refresh(): Promise<void> {
    if (!this.client?.isOpen) return
    this.friends = await this.client.listFriends()
    for (const f of this.friends) {
      if (f.kind === 'incoming') {
        await this.client.respondFriend(f.id, 'accept').catch(() => undefined)
        this.log('accepted_friend', { friend: f.name })
      }
    }
    const code = this.o.friendCode
    if (code && !this.friends.some((f) => f.code === code)) {
      this.o.friendCode = undefined // ask once; the owner accepts when they like
      const st = await this.client
        .requestFriend(code)
        .catch((e: unknown) => (e instanceof RelayError ? e.code : 'error'))
      this.log('friend_request', { status: st })
      this.friends = await this.client.listFriends()
    }
  }

  // ------------------------------------------------------------ hosting

  private async safeSend(to: string, msg: VisitMessage): Promise<number> {
    try {
      return await this.client.send(to, msg)
    } catch (e) {
      this.log('send_failed', { type: msg.type, error: e instanceof RelayError ? e.code : 'error' })
      return -1
    }
  }

  private async onMessage(from: string, m: VisitMessage): Promise<void> {
    switch (m.type) {
      case 'visit': {
        this.stats.visitsReceived++
        this.log('visit_received', { from: m.name, visitId: m.visitId })
        const ok = !this.hosted && this.o.rng() < this.o.okChance
        if (ok) {
          this.hosted = { visitId: m.visitId, guest: from }
          this.stats.okSent++
          await this.safeSend(from, { type: 'visit_ok', visitId: m.visitId })
        } else {
          this.stats.noSent++
          const reason = this.hosted ? 'busy' : this.pick(REFUSALS)
          await this.safeSend(from, { type: 'visit_no', visitId: m.visitId, reason })
        }
        break
      }
      case 'visit_ok':
        this.answers.get(m.visitId)?.('ok')
        break
      case 'visit_no':
        this.answers.get(m.visitId)?.('no')
        break
      case 'shoo':
        if (this.out?.visitId === m.visitId) {
          this.out.shooed = true
          this.stats.shooed++
          this.log('shooed', { visitId: m.visitId })
          this.wakeVisit()
        }
        break
      case 'visit_end':
        if (this.out?.visitId === m.visitId) {
          this.out.ended = true
          this.wakeVisit()
        }
        if (this.hosted?.visitId === m.visitId) this.hosted = null
        break
      case 'steal': {
        const h = this.hosted
        if (!h || h.visitId !== m.visitId) break
        this.log('item_stolen_from_me', { item: m.item })
        if (this.o.rng() < this.o.shooChance) {
          await this.nap(this.rand(this.o.timing.shooDelayMin, this.o.timing.shooDelayMax))
          if (this.hosted?.visitId === h.visitId && !this.stopped) {
            this.stats.shoosSent++
            await this.safeSend(h.guest, { type: 'shoo', visitId: h.visitId })
          }
        }
        break
      }
      default:
        break
    }
  }

  // ------------------------------------------------------------ visiting

  private async loop(): Promise<void> {
    const t = this.o.timing
    while (!this.stopped) {
      await this.nap(this.rand(t.idleMin, t.idleMax))
      if (this.stopped || !this.o.visitsOut || !this.client?.isOpen) continue
      try {
        await this.refresh()
        const online = this.friends.filter((f) => f.kind === 'friend' && f.online)
        if (online.length === 0) continue
        await this.runVisit(this.pick(online))
      } catch (e) {
        this.log('loop_error', { error: e instanceof Error ? e.message : 'error' })
      }
    }
  }

  private async runVisit(friend: FriendRow): Promise<void> {
    const t = this.o.timing
    const visitId =
      'v' +
      Math.floor(this.o.rng() * 36 ** 8)
        .toString(36)
        .padStart(8, '0')
    const v = { visitId, host: friend.uid, shooed: false, ended: false }
    this.out = v
    const aborted = () => v.shooed || v.ended || this.stopped
    try {
      const answer = new Promise<'ok' | 'no' | 'timeout'>((resolve) => {
        this.answers.set(visitId, resolve)
        setTimeout(() => resolve('timeout'), t.answerMs).unref()
      })
      const delivered = await this.client.sendVisit(friend.uid, {
        visitId,
        name: this.o.name,
        appearance: this.o.appearance,
        level: this.o.level ?? 1
      })
      this.stats.visitsSent++
      this.log('visit_sent', { to: friend.name, visitId, delivered })
      if (delivered < 1) return
      const a = await answer
      this.answers.delete(visitId)
      if (a !== 'ok') {
        this.stats.visitsNo++
        this.log(a === 'no' ? 'visit_declined' : 'visit_no_answer', { to: friend.name })
        if (a === 'timeout') await this.safeSend(friend.uid, { type: 'visit_end', visitId, by: 'guest' })
        return
      }
      this.stats.visitsOk++
      this.log('arrived', { at: friend.name, visitId })
      await this.nap(t.arriveMs, true)
      const prints = Math.round(this.rand(t.messMin, t.messMax))
      for (let i = 0; i < prints && !aborted(); i++) {
        await this.nap(this.rand(t.messGapMin, t.messGapMax), true)
        if (aborted()) break
        const r = await this.safeSend(friend.uid, {
          type: 'mess',
          visitId,
          print: this.pick(PRINTS),
          x: this.rand(0, 100),
          y: this.rand(0, 100)
        })
        if (r >= 0) this.stats.mess++
        this.log('paw_print', { at: friend.name })
      }
      let carrying: (typeof ITEMS)[number] | null = null
      if (!aborted()) {
        await this.nap(t.stealDelay, true)
        if (!aborted()) {
          // only an item that is on the host's floor for this visit (the app rejects any other)
          const item = this.pick(itemsForVisit(visitId))
          const r = await this.safeSend(friend.uid, {
            type: 'steal',
            visitId,
            item,
            x: this.rand(0, 100),
            y: this.rand(0, 100)
          })
          if (r >= 0) {
            carrying = item
            this.stats.steals++
            this.log('stole', { item, from: friend.name })
          }
        }
      }
      if (carrying && !aborted()) await this.nap(this.rand(t.carryMin, t.carryMax), true)
      if (carrying) {
        if (v.shooed || this.o.rng() >= this.o.keepChance) {
          const r = await this.safeSend(friend.uid, { type: 'drop', visitId, item: carrying })
          if (r >= 0) this.stats.drops++
          this.log(v.shooed ? 'dropped_after_shoo' : 'dropped', { item: carrying, at: friend.name })
        } else {
          this.stats.kept++
          this.log('kept_item', { item: carrying })
        }
      }
      if (!v.ended) await this.safeSend(friend.uid, { type: 'visit_end', visitId, by: 'guest' })
      this.log('left', { from: friend.name, visitId, shooed: v.shooed })
    } finally {
      this.answers.delete(visitId)
      this.out = null
    }
  }
}
