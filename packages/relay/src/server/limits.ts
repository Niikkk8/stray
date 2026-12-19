export type Clock = () => number

/** Allows `capacity` actions in a burst, refilled at `perSec`. */
export class TokenBucket {
  private tokens: number
  private last: number
  constructor(
    private capacity: number,
    private perSec: number,
    private clock: Clock
  ) {
    this.tokens = capacity
    this.last = clock()
  }
  take(): boolean {
    const now = this.clock()
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSec)
    this.last = now
    if (this.tokens >= 1) {
      this.tokens -= 1
      return true
    }
    return false
  }
  idleSince(): number {
    return this.last
  }
}

/** Counts hits per key in a sliding window. */
export class WindowCounter {
  private hits = new Map<string, number[]>()
  constructor(
    private windowMs: number,
    private clock: Clock
  ) {}
  /** Records a hit and returns how many hits the key has in the window (including this one). */
  hit(key: string): number {
    const now = this.clock()
    const arr = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs)
    arr.push(now)
    this.hits.set(key, arr)
    return arr.length
  }
  count(key: string): number {
    const now = this.clock()
    return (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs).length
  }
  prune(): void {
    const now = this.clock()
    for (const [k, arr] of this.hits) {
      if (!arr.some((t) => t > now - this.windowMs)) this.hits.delete(k)
    }
  }
  size(): number {
    return this.hits.size
  }
}

/** More than `max` hits in `windowMs` locks the key for `lockMs`. */
export class Lockout {
  private counter: WindowCounter
  private locked = new Map<string, number>()
  constructor(
    private max: number,
    windowMs: number,
    private lockMs: number,
    private clock: Clock
  ) {
    this.counter = new WindowCounter(windowMs, clock)
  }
  /** ms left on a lock, 0 if free. */
  lockedFor(key: string): number {
    const until = this.locked.get(key)
    if (until === undefined) return 0
    const left = until - this.clock()
    if (left <= 0) {
      this.locked.delete(key)
      return 0
    }
    return left
  }
  /** Count one attempt. Returns ms to wait (0 = allowed). */
  attempt(key: string): number {
    const left = this.lockedFor(key)
    if (left > 0) return left
    if (this.counter.hit(key) > this.max) {
      this.locked.set(key, this.clock() + this.lockMs)
      return this.lockMs
    }
    return 0
  }
  prune(): void {
    this.counter.prune()
    for (const k of [...this.locked.keys()]) this.lockedFor(k)
  }
}
