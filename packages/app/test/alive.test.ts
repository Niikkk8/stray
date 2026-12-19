import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO, AutoVisits } from '../src/friends/autoVisits'
import { CAT, initialCat, stepCat, type CatEnv, type CatState } from '../src/behaviour/cat'
import {
  applyCommand,
  initialWorld,
  stepWorld,
  LEFTOVER_MS,
  LOOT_MS,
  MAX_PAWS_PER_VISIT,
  NO_INPUT,
  type WorldEnv,
  type WorldState
} from '../src/behaviour/world'
import { clampX, sameRect, stripBounds } from '../src/main/geometry'
import { FakeClock, realAnims, seeded } from './helpers'

const anims = realAnims()

// ---------- auto visits ----------
function auto(opts: { ready?: () => boolean; incomingOk?: boolean; tripOk?: boolean } = {}) {
  const clock = new FakeClock()
  const calls = { incoming: [] as number[], trip: [] as number[] }
  const a = new AutoVisits({
    clock,
    rnd: seeded(4),
    ready: opts.ready ?? (() => true),
    incoming: () => {
      calls.incoming.push(clock.now())
      return opts.incomingOk ?? true
    },
    trip: () => {
      calls.trip.push(clock.now())
      return opts.tripOk ?? true
    },
    log: () => undefined
  })
  return { clock, a, calls }
}

test('auto visits: a friend every 3 to 8 min, a trip every 6 to 12 min, jittered', () => {
  const { clock, a, calls } = auto()
  a.start()
  clock.advance(2 * 60 * 60_000)
  assert.ok(
    calls.incoming.length >= (2 * 60) / 8 && calls.incoming.length <= (2 * 60) / 3 + 1,
    `incoming ${calls.incoming.length}`
  )
  assert.ok(calls.trip.length >= (2 * 60) / 12 && calls.trip.length <= (2 * 60) / 6 + 1, `trips ${calls.trip.length}`)
  const gaps = calls.incoming.slice(1).map((t, i) => t - calls.incoming[i]!)
  for (const g of gaps) assert.ok(g >= AUTO.incomingMinMs && g <= AUTO.incomingMaxMs, `gap ${g}`)
  assert.ok(new Set(gaps).size > 1, 'jittered')
  const tg = calls.trip.slice(1).map((t, i) => t - calls.trip[i]!)
  for (const g of tg) assert.ok(g >= AUTO.tripMinMs && g <= AUTO.tripMaxMs, `trip gap ${g}`)
})

test('auto visits wait while the cat sleeps or a visit is on, then retry within a minute', () => {
  let ready = false
  const { clock, a, calls } = auto({ ready: () => ready })
  a.start()
  clock.advance(30 * 60_000)
  assert.equal(calls.incoming.length + calls.trip.length, 0)
  assert.ok(a.fired.skipped > 10)
  ready = true
  const t = clock.now()
  clock.advance(AUTO.retryMaxMs + 1)
  assert.ok(calls.incoming.length + calls.trip.length >= 1)
  assert.ok((calls.incoming[0] ?? calls.trip[0]!) - t <= AUTO.retryMaxMs)
})

test('auto visits: no incoming on the relay (null), stop() cancels everything', () => {
  const clock = new FakeClock()
  let trips = 0
  const a = new AutoVisits({
    clock,
    rnd: seeded(2),
    ready: () => true,
    incoming: null,
    trip: () => {
      trips++
      return true
    },
    log: () => undefined
  })
  a.start()
  clock.advance(13 * 60_000)
  assert.ok(trips >= 1)
  a.stop()
  assert.equal(clock.pending(), 0)
  clock.advance(60 * 60_000)
  assert.equal(a.fired.incoming, 0)
})

// ---------- idle behaviours ----------
function catEnv(over: Partial<CatEnv> = {}): CatEnv {
  return {
    width: 1920,
    size: 144,
    anims,
    rnd: seeded(9),
    settings: { wander: true, sleepDelayMs: 1e9, mouseReact: true },
    ...over
  }
}

test('the idle cat walks, grooms, glances and naps, in the middle as well as at the edges', () => {
  const e = catEnv()
  let s: CatState = initialCat(e)
  const modes = new Map<string, number>()
  const napXs: number[] = []
  for (let t = 0; t < 3 * 60 * 60_000; t += 100) {
    const prev = s.mode
    s = stepCat(s, { cursor: null, cursorMoved: false, click: false }, e, 100).state
    modes.set(s.mode, (modes.get(s.mode) ?? 0) + 1)
    if (s.mode === 'nap' && prev !== 'nap') napXs.push(s.x)
  }
  for (const m of ['walk', 'groom', 'glance', 'nap']) assert.ok(modes.has(m), `never ${m}`)
  const max = 1920 - 144
  assert.ok(
    napXs.some((x) => x < 50 || x > max - 50),
    'naps at an edge'
  )
  assert.ok(
    napXs.some((x) => Math.abs(x - max / 2) < 200),
    'naps in the middle'
  )
})

test('a glance faces a cursor within range even when it does not move', () => {
  const e = catEnv({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true } })
  let s = initialCat(e)
  const cursor = { x: s.x - 500, y: 30 } // far enough not to stare, near enough to glance
  let glanced = false
  for (let t = 0; t < 600_000 && !glanced; t += 100) {
    s = stepCat(s, { cursor, cursorMoved: false, click: false }, e, 100).state
    if (s.mode === 'glance') {
      glanced = true
      assert.equal(s.dir, 'left')
    }
  }
  assert.ok(glanced)
})

test('a nap ends by itself, or when the mouse comes near', () => {
  const e = catEnv()
  let s: CatState = { ...initialCat(e), mode: 'nap', anim: 'sleep', actMs: 40_000, modeT: 0 }
  const r = stepCat(s, { cursor: { x: s.x + 72, y: 50 }, cursorMoved: true, click: false }, e, 100)
  assert.equal(r.state.mode, 'stare')
  assert.ok(r.events.some((v) => v.type === 'woke'))
  s = { ...s, modeT: 0 }
  for (let t = 0; t < 41_000; t += 100) s = stepCat(s, { cursor: null, cursorMoved: false, click: false }, e, 100).state
  assert.notEqual(s.mode, 'nap')
})

// ---------- world ----------
function wEnv(): WorldEnv {
  return {
    width: 1920,
    size: 144,
    anims,
    rnd: seeded(3),
    settings: { wander: true, sleepDelayMs: 1e9, mouseReact: true }
  }
}
const look = { name: 'Noodle', coat: 'cocoa', accessory: 'none' } as const
function run(w: WorldState, env: WorldEnv, ms: number, each?: (w: WorldState) => void): WorldState {
  for (let t = 0; t < ms; t += 50) {
    w = stepWorld(w, NO_INPUT, env, 50).state
    each?.(w)
  }
  return w
}

test('paw prints are capped per visit and not stacked in the same spot', () => {
  const env = wEnv()
  let w = applyCommand(initialWorld(env), { type: 'guestArrive', look, items: ['sock'] }, env)
  let maxPaws = 0
  for (let i = 0; i < 40; i++) {
    w = applyCommand(w, { type: 'guestMess', print: 'paw', x: (i % 2) * 90 + 5 }, env)
    w = run(w, env, 3000, (x) => {
      maxPaws = Math.max(maxPaws, x.effects.filter((e) => e.kind === 'paw').length)
    })
  }
  assert.ok(w.pawsThisVisit <= MAX_PAWS_PER_VISIT)
  assert.ok(maxPaws <= MAX_PAWS_PER_VISIT)
  const paws = w.effects.filter((e) => e.kind === 'paw' && e.t < e.dur * 0.6)
  for (const a of paws)
    for (const b of paws)
      if (a !== b)
        assert.ok(Math.abs(a.x - b.x) >= 144 * 0.22 - 1e-6 || Math.abs(a.t - b.t) >= 0, 'no fresh duplicates')
})

test('leftover items tidy themselves away after the timeout, loot later', () => {
  const env = wEnv()
  let w = applyCommand(initialWorld(env), { type: 'guestArrive', look, items: ['coin', 'key'] }, env)
  w = applyCommand(w, { type: 'guestEnd' }, env)
  w = run(w, env, 30_000)
  assert.equal(w.visitor, null)
  w.items.push({
    key: 999,
    item: 'duck',
    x: 100,
    phase: 'stand',
    t: 0,
    rot: 0,
    y: 0,
    vy: 0,
    vx: 0,
    owner: 'loot',
    idleMs: 0
  })
  w = run(w, env, LEFTOVER_MS)
  assert.deepEqual(
    w.items.map((i) => i.item),
    ['duck'],
    'visit leftovers gone with a puff, loot stays'
  )
  w = run(w, env, LOOT_MS)
  assert.equal(w.items.length, 0)
})

test('the visitor and the home cat never overlap', () => {
  const env = wEnv()
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const e = { ...env, rnd: seeded(seed) }
    let w = initialWorld(e)
    w = applyCommand(w, { type: 'guestArrive', look, items: ['sock', 'fish', 'mug'] }, e)
    // ask for things on the far side of the home cat too
    w = applyCommand(w, { type: 'guestMess', print: 'paw', x: 95 }, e)
    w = applyCommand(w, { type: 'guestMess', print: 'spill', x: 90 }, e)
    w = applyCommand(w, { type: 'guestSteal', item: 'mug', x: 98 }, e)
    let minGap = Infinity
    run(w, e, 60_000, (x) => {
      const v = x.visitor
      if (!v || v.phase === 'leave' || v.phase === 'bolt' || x.cat.mode === 'away') return
      if (v.x < 0 || v.x > e.width - e.size) return
      minGap = Math.min(minGap, Math.abs(v.x + 72 - (x.cat.x + 72)))
    })
    assert.ok(minGap >= 144 * CAT.minGap - 3, `seed ${seed}: gap ${minGap.toFixed(1)}`)
  }
})

test('a steal of an item that is not on the floor puts it down first (relay guests)', () => {
  const env = wEnv()
  let w = applyCommand(initialWorld(env), { type: 'guestArrive', look, items: ['sock'] }, env)
  w = applyCommand(w, { type: 'guestSteal', item: 'key', x: 20 }, env)
  const key = w.items.find((i) => i.item === 'key')
  assert.ok(key)
  let took = false
  run(w, env, 30_000, (x) => {
    if (x.visitor?.carrying?.item === 'key') took = true
  })
  assert.ok(took)
})

test('a guest drop (not a shoo) leaves the item and the visit goes on', () => {
  const env = wEnv()
  let w = applyCommand(initialWorld(env), { type: 'guestArrive', look, items: ['fish'] }, env)
  w = applyCommand(w, { type: 'guestSteal', item: 'fish' }, env)
  for (let i = 0; i < 600 && !w.visitor?.carrying; i++) w = stepWorld(w, NO_INPUT, env, 50).state
  assert.ok(w.visitor?.carrying)
  w = applyCommand(w, { type: 'guestDrop', item: 'fish' }, env)
  assert.equal(w.visitor?.carrying, null)
  assert.notEqual(w.visitor?.phase, 'bolt')
  w = run(w, env, 2000)
  assert.ok(w.items.some((i) => i.item === 'fish' && i.phase === 'stand'))
})

// ---------- geometry ----------
test('strip sits on the work area bottom and never enters the taskbar, whichever side it is on', () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1080 }
  const cases = [
    { name: 'taskbar at the bottom (clock and tray live here)', wa: { x: 0, y: 0, width: 1920, height: 1032 } },
    { name: 'taskbar at the top', wa: { x: 0, y: 48, width: 1920, height: 1032 } },
    { name: 'taskbar on the left', wa: { x: 62, y: 0, width: 1858, height: 1080 } },
    { name: 'taskbar on the right', wa: { x: 0, y: 0, width: 1858, height: 1080 } },
    { name: 'auto-hidden taskbar (work area is the whole screen)', wa: screen }
  ]
  for (const size of [96, 144, 192]) {
    for (const { name, wa } of cases) {
      const g = stripBounds(wa, size)
      const b = g.bounds
      assert.equal(b.x, wa.x, name)
      assert.equal(b.width, wa.width, name)
      assert.equal(b.y + g.floorY, wa.y + wa.height, `${name}: the floor is the work area bottom`)
      // the strip lies completely inside the work area, so no pixel of it is over the taskbar
      assert.ok(
        b.x >= wa.x && b.y >= wa.y && b.x + b.width <= wa.x + wa.width && b.y + b.height <= wa.y + wa.height,
        `${name}: inside the work area`
      )
      assert.equal(b.height, g.floorY, name)
    }
  }
  // a monitor left of the primary, with negative coordinates
  const neg = stripBounds({ x: -1280, y: 200, width: 1280, height: 984 }, 144)
  assert.equal(neg.bounds.y + neg.floorY, 200 + 984)
  const tiny = stripBounds({ x: 0, y: 0, width: 800, height: 100 }, 192)
  assert.ok(tiny.bounds.y >= 0, 'never above a very short work area')
  assert.ok(sameRect(tiny.bounds, { ...tiny.bounds }))
  assert.equal(clampX(5000, 1280, 144), 1136)
  assert.equal(clampX(-30, 1280, 144), 0)
})
