// Auto visits: keep the cat's life going without anyone pressing anything.
// - a friend's cat drops in every 3 to 8 minutes (simulator only; on the relay real friends
//   decide when they visit),
// - your cat goes on a trip every 6 to 12 minutes, to an online friend.
// Both are jittered, run on an injected clock, and are skipped (retried soon) while the cat is
// asleep, a visit is already on, or the app is paused or hidden.

import type { Clock } from './transport'

export const AUTO = {
  incomingMinMs: 3 * 60_000,
  incomingMaxMs: 8 * 60_000,
  tripMinMs: 6 * 60_000,
  tripMaxMs: 12 * 60_000,
  retryMinMs: 30_000,
  retryMaxMs: 60_000
} as const

interface AutoDeps {
  clock: Clock
  rnd: () => number
  /** may something happen now (not asleep, no visit on, not paused or hidden) */
  ready: () => boolean
  /** ask a friend's cat over (returns false if it could not start) */
  incoming: (() => boolean) | null
  /** send your cat out (returns false if nobody is online or it could not start) */
  trip: () => boolean
  log: (s: string) => void
}

export class AutoVisits {
  private timers: { incoming: unknown; trip: unknown } = { incoming: null, trip: null }
  private on = false
  /** counters for tests and the log */
  readonly fired = { incoming: 0, trip: 0, skipped: 0 }

  constructor(private d: AutoDeps) {}

  get enabled(): boolean {
    return this.on
  }

  private between(a: number, b: number): number {
    return Math.round(a + this.d.rnd() * (b - a))
  }

  start(): void {
    if (this.on) return
    this.on = true
    if (this.d.incoming) this.schedule('incoming', this.between(AUTO.incomingMinMs, AUTO.incomingMaxMs))
    this.schedule('trip', this.between(AUTO.tripMinMs, AUTO.tripMaxMs))
  }

  stop(): void {
    this.on = false
    for (const k of ['incoming', 'trip'] as const) {
      if (this.timers[k] !== null) this.d.clock.clearTimeout(this.timers[k])
      this.timers[k] = null
    }
  }

  private schedule(kind: 'incoming' | 'trip', ms: number): void {
    if (this.timers[kind] !== null) this.d.clock.clearTimeout(this.timers[kind])
    this.timers[kind] = this.d.clock.setTimeout(() => this.fire(kind), ms)
  }

  private fire(kind: 'incoming' | 'trip'): void {
    this.timers[kind] = null
    if (!this.on) return
    const run = kind === 'incoming' ? this.d.incoming : this.d.trip
    if (run && this.d.ready() && run()) {
      this.fired[kind]++
      this.d.log(`auto: ${kind === 'incoming' ? 'a friend drops in' : 'your cat goes on a trip'}`)
      const [a, b] = kind === 'incoming' ? [AUTO.incomingMinMs, AUTO.incomingMaxMs] : [AUTO.tripMinMs, AUTO.tripMaxMs]
      this.schedule(kind, this.between(a, b))
    } else {
      this.fired.skipped++
      this.schedule(kind, this.between(AUTO.retryMinMs, AUTO.retryMaxMs))
    }
  }
}
