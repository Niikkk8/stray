import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { animTable, parseCatManifest, type AnimTable } from '../src/core/manifest'
import type { Clock } from '../src/friends/transport'

export function realAnims(): AnimTable {
  const raw = JSON.parse(readFileSync(join(process.cwd(), 'assets', 'cat', 'manifest.json'), 'utf8'))
  return animTable(parseCatManifest(raw))
}

/** mulberry32: small seeded random source. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Fake clock: timers fire only when advance() passes them. */
export class FakeClock implements Clock {
  t = 0
  private timers: { at: number; fn: () => void; id: number }[] = []
  private id = 0
  now(): number {
    return this.t
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.id
    this.timers.push({ at: this.t + ms, fn, id })
    return id
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h)
  }
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id)
      const next = this.timers[0]
      if (!next || next.at > end) break
      this.timers.shift()
      this.t = next.at
      next.fn()
    }
    this.t = end
  }
  pending(): number {
    return this.timers.length
  }
}
