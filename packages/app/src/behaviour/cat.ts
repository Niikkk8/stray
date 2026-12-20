// The home cat's brain. A pure, time-stepped state machine: no Electron, no DOM, no clock.
// step() takes the previous state, what the mouse did, the world size and dt, and returns the
// next state plus events. Randomness comes from env.rnd so tests are deterministic.
// The state diagram is in docs/architecture.md.

import { animDuration, type AnimName, type AnimTable, type Dir } from '../core/manifest'
import type { ItemId } from '@stray/protocol'

type CatMode =
  | 'sit'
  | 'walk'
  | 'stare'
  | 'sleep'
  | 'swipe'
  | 'groom'
  | 'glance'
  | 'nap'
  | 'leave'
  | 'away'
  | 'return'
  | 'plop'
  | 'drop'
  | 'rest'

export interface CatSettings {
  wander: boolean
  sleepDelayMs: number
  mouseReact: boolean
}

export interface CatEnv {
  /** width of the floor in px; the cat box spans [x, x + size] */
  width: number
  size: number
  anims: AnimTable
  rnd: () => number
  settings: CatSettings
  /**
   * The carry and plop strips have a sock drawn into them. Only use them when that sock matches
   * the sock item art; otherwise the cat walks with the real carried item sprite (the default).
   */
  bakedSock?: boolean
  /** centre x of another cat this one must keep a gap from (the visitor), or null */
  blockX?: number | null
}

export interface CatInput {
  /** cursor relative to the floor: x like cat x, y = height above the floor line (up is +) */
  cursor: { x: number; y: number } | null
  /** the cursor moved since the last step */
  cursorMoved: boolean
  /** the user clicked on this cat */
  click: boolean
}

export interface CatState {
  mode: CatMode
  x: number
  dir: Dir
  anim: AnimName
  animT: number
  modeT: number
  targetX: number
  pauseMs: number
  /** ms since the last interaction (cursor near, click, visit) */
  boredMs: number
  /** ms since the cursor was last near (used to stop staring) */
  farMs: number
  carrying: ItemId | null
  /** walking to a nap spot */
  napAfter: boolean
  /** how long the current groom, glance or nap lasts */
  actMs: number
  /** ms left before pointer movement may make the cat stare again (so it never nags) */
  calmMs: number
}

type CatEvent =
  | { type: 'exited'; side: Dir }
  | { type: 'home'; item: ItemId | null }
  | { type: 'dropped'; item: ItemId; x: number }
  | { type: 'swiped' }
  | { type: 'slept' }
  | { type: 'woke' }

/** Tunables, in cat sizes or ms. Exported for tests and docs. */
export const CAT = {
  walkSpeed: 0.55, // sizes per second
  leaveSpeed: 0.8,
  near: 1.6, // sizes: cursor closer than this is "near"
  far: 2.4, // sizes: staring stops beyond this
  stareLingerMs: 1200,
  sitMinMs: 2500,
  sitMaxMs: 7000,
  restMs: 6000,
  dropMs: 800,
  minWanderSizes: 1,
  groomPlays: 2, // the swipe strip, played slowly, reads as licking a paw
  glanceMinMs: 1500,
  glanceMaxMs: 3200,
  glanceRange: 8, // sizes: glances toward a cursor this close
  napMinMs: 30_000,
  napMaxMs: 90_000,
  minGap: 0.85, // sizes between the two cats' centres
  calmMs: 12_000, // after staring or swiping the cat ignores the pointer for this long
  holdMs: 60_000 // told to sit: it stays this long
} as const

/** What a sitting cat does when its pause is over (weights, in order). */
const IDLE_CHOICES = { walk: 0.48, nap: 0.1, groom: 0.2, glance: 0.14 } as const

export function initialCat(env: CatEnv): CatState {
  const max = Math.max(0, env.width - env.size)
  return {
    mode: 'sit',
    x: Math.round(max * 0.7),
    dir: 'left',
    anim: 'idle',
    animT: 0,
    modeT: 0,
    targetX: 0,
    pauseMs: CAT.sitMinMs,
    boredMs: 0,
    farMs: 0,
    carrying: null,
    napAfter: false,
    actMs: 0,
    calmMs: 0
  }
}

function enter(s: CatState, mode: CatMode, anim: AnimName): CatState {
  return { ...s, mode, modeT: 0, anim, animT: s.anim === anim ? s.animT : 0 }
}

function sitPause(env: CatEnv): number {
  return CAT.sitMinMs + env.rnd() * (CAT.sitMaxMs - CAT.sitMinMs)
}

function maxX(env: CatEnv): number {
  return Math.max(0, env.width - env.size)
}

function cursorDist(s: CatState, c: { x: number; y: number }, env: CatEnv): number {
  const cx = s.x + env.size / 2
  const cy = env.size * 0.4
  return Math.hypot(c.x - cx, c.y - cy)
}

function faceCursor(s: CatState, c: { x: number; y: number } | null, env: CatEnv): Dir {
  if (!c) return s.dir
  const cx = s.x + env.size / 2
  if (Math.abs(c.x - cx) < env.size * 0.1) return s.dir
  return c.x < cx ? 'left' : 'right'
}

/** Moves toward targetX at speed (px/s). Returns the new x and whether it arrived. */
function moveToward(x: number, target: number, speed: number, dt: number): [number, boolean] {
  const step = (speed * dt) / 1000
  if (Math.abs(target - x) <= step) return [target, true]
  return [x + Math.sign(target - x) * step, false]
}

function pickWanderTarget(s: CatState, env: CatEnv): number | null {
  const m = maxX(env)
  const minDist = env.size * CAT.minWanderSizes
  if (m < minDist) return null
  for (let i = 0; i < 6; i++) {
    const t = Math.round(env.rnd() * m)
    if (Math.abs(t - s.x) >= minDist) return t
  }
  // fall back to the far side
  return s.x > m / 2 ? 0 : m
}

/** A nap spot: an edge, the middle, or anywhere, a third each. */
function pickNapSpot(env: CatEnv): number {
  const m = maxX(env)
  const r = env.rnd()
  if (r < 1 / 3) return env.rnd() < 0.5 ? 0 : m
  if (r < 2 / 3) return Math.round(m / 2 + (env.rnd() - 0.5) * env.size * 2)
  return Math.round(env.rnd() * m)
}

function range(env: CatEnv, a: number, b: number): number {
  return a + env.rnd() * (b - a)
}

/** The other cat is in the way of a step from x toward dir. */
function blocked(x: number, nextX: number, env: CatEnv): boolean {
  if (env.blockX === undefined || env.blockX === null) return false
  const c0 = x + env.size / 2
  const c1 = nextX + env.size / 2
  const gap = env.size * CAT.minGap
  const toward = Math.abs(c1 - env.blockX) < Math.abs(c0 - env.blockX)
  return toward && Math.abs(c1 - env.blockX) < gap
}

function sitDown(s: CatState, env: CatEnv, pauseScale = 1): CatState {
  return { ...enter({ ...s, napAfter: false }, 'sit', 'idle'), pauseMs: sitPause(env) * pauseScale }
}

/** Advance the cat by dt ms. */
export function stepCat(
  prev: CatState,
  input: CatInput,
  env: CatEnv,
  dt: number
): { state: CatState; events: CatEvent[] } {
  const events: CatEvent[] = []
  let s: CatState = { ...prev, animT: prev.animT + dt, modeT: prev.modeT + dt, calmMs: Math.max(0, prev.calmMs - dt) }
  if (s.mode === 'groom') s.animT = (prev.animT + dt / 2) % animDuration(env.anims.swipe)
  const size = env.size
  const react = env.settings.mouseReact
  const c = input.cursor
  const near = c !== null && cursorDist(s, c, env) < size * CAT.near
  const far = c === null || cursorDist(s, c, env) > size * CAT.far
  const nearMoving = react && near && input.cursorMoved
  // staring is an offer, not a reflex: not again until the calm period is over
  const stareNow = nearMoving && s.calmMs <= 0
  const atHome = s.mode !== 'leave' && s.mode !== 'away' && s.mode !== 'return'
  const asleep = s.mode === 'sleep' || s.mode === 'nap'

  if (atHome) {
    if (nearMoving || input.click) s.boredMs = 0
    else if (!asleep) s.boredMs += dt
    // keep inside the floor if the screen shrank
    s.x = Math.min(Math.max(s.x, 0), maxX(env))
  }

  // clicks: swipe at the cursor (wakes a sleeper too)
  if (input.click && atHome && s.mode !== 'plop' && s.mode !== 'drop') {
    if (asleep) events.push({ type: 'woke' })
    if (react) {
      s = enter({ ...s, dir: faceCursor(s, c, env) }, 'swipe', 'swipe')
      events.push({ type: 'swiped' })
      return { state: s, events }
    }
    if (asleep) return { state: sitDown(s, env), events }
  }

  switch (s.mode) {
    case 'sit':
    case 'rest': {
      if (s.mode === 'rest' && s.modeT < CAT.restMs && !stareNow) break
      if (stareNow) {
        s = enter({ ...s, dir: faceCursor(s, c, env), farMs: 0 }, 'stare', 'stare')
        break
      }
      if (s.mode === 'rest') {
        s = { ...enter(s, 'sit', 'idle'), pauseMs: sitPause(env) }
        break
      }
      if (s.boredMs >= env.settings.sleepDelayMs) {
        s = enter(s, 'sleep', 'sleep')
        events.push({ type: 'slept' })
        break
      }
      if (s.modeT < s.pauseMs) break
      const w = IDLE_CHOICES
      const wander = env.settings.wander
      // without wandering, the draw is spread over the choices that stay in place
      const r0 = env.rnd()
      const r = wander ? r0 : w.walk + w.nap + r0 * (1 - w.walk - w.nap)
      if (wander && r < w.walk) {
        const t = pickWanderTarget(s, env)
        if (t === null) {
          s = { ...s, modeT: 0, pauseMs: sitPause(env) }
          break
        }
        s = enter({ ...s, targetX: t, dir: t < s.x ? 'left' : 'right' }, 'walk', 'walk')
      } else if (wander && r < w.walk + w.nap) {
        const t = pickNapSpot(env)
        s =
          Math.abs(t - s.x) < 2
            ? { ...enter(s, 'nap', 'sleep'), actMs: range(env, CAT.napMinMs, CAT.napMaxMs) }
            : enter({ ...s, targetX: t, napAfter: true, dir: t < s.x ? 'left' : 'right' }, 'walk', 'walk')
        if (s.mode === 'nap') events.push({ type: 'slept' })
      } else if (r < w.walk + w.nap + w.groom) {
        s = { ...enter(s, 'groom', 'swipe'), animT: 0, actMs: animDuration(env.anims.swipe) * 2 * CAT.groomPlays }
      } else if (r < w.walk + w.nap + w.groom + w.glance) {
        const look =
          c && Math.abs(c.x - (s.x + size / 2)) < size * CAT.glanceRange
            ? faceCursor(s, c, env)
            : env.rnd() < 0.5
              ? 'left'
              : 'right'
        s = { ...enter({ ...s, dir: look }, 'glance', 'stare'), actMs: range(env, CAT.glanceMinMs, CAT.glanceMaxMs) }
      } else {
        s = { ...s, modeT: 0, pauseMs: sitPause(env) }
      }
      break
    }
    case 'groom':
    case 'glance': {
      if (stareNow) {
        s = enter({ ...s, dir: faceCursor(s, c, env), farMs: 0 }, 'stare', 'stare')
        break
      }
      if (s.modeT >= s.actMs) s = sitDown(s, env, 0.6)
      break
    }
    case 'nap': {
      if (nearMoving) {
        events.push({ type: 'woke' })
        s = enter({ ...s, dir: faceCursor(s, c, env), farMs: 0, boredMs: 0 }, 'stare', 'stare')
      } else if (s.modeT >= s.actMs) {
        events.push({ type: 'woke' })
        s = sitDown({ ...s, boredMs: 0 }, env)
      }
      break
    }
    case 'walk': {
      if (stareNow) {
        s = enter({ ...s, dir: faceCursor(s, c, env), farMs: 0 }, 'stare', 'stare')
        break
      }
      const target = Math.min(Math.max(s.targetX, 0), maxX(env))
      s.dir = target < s.x ? 'left' : target > s.x ? 'right' : s.dir
      const [x, arrived] = moveToward(s.x, target, CAT.walkSpeed * size, dt)
      if (blocked(s.x, x, env)) {
        // the visitor is in the way: stop and look at it
        s = sitDown({ ...s, dir: env.blockX! < s.x + size / 2 ? 'left' : 'right' }, env, 0.5)
        break
      }
      s.x = x
      if (arrived && s.napAfter) {
        s = { ...enter({ ...s, napAfter: false }, 'nap', 'sleep'), actMs: range(env, CAT.napMinMs, CAT.napMaxMs) }
        events.push({ type: 'slept' })
      } else if (arrived) s = sitDown(s, env)
      break
    }
    case 'stare': {
      if (!react) {
        s = { ...enter(s, 'sit', 'idle'), pauseMs: sitPause(env) }
        break
      }
      s.dir = faceCursor(s, c, env)
      s.farMs = far ? s.farMs + dt : 0
      if (s.farMs >= CAT.stareLingerMs)
        s = { ...enter(s, 'sit', 'idle'), pauseMs: sitPause(env) * 0.5, calmMs: CAT.calmMs }
      break
    }
    case 'sleep': {
      if (nearMoving) {
        events.push({ type: 'woke' })
        s = enter({ ...s, dir: faceCursor(s, c, env), farMs: 0, boredMs: 0 }, 'stare', 'stare')
      }
      break
    }
    case 'swipe': {
      if (s.animT >= animDuration(env.anims.swipe))
        s = { ...enter(s, 'sit', 'idle'), pauseMs: sitPause(env) * 0.5, calmMs: CAT.calmMs }
      break
    }
    case 'leave': {
      s.dir = s.targetX < s.x ? 'left' : 'right'
      const [x, arrived] = moveToward(s.x, s.targetX, CAT.leaveSpeed * size, dt)
      s.x = x
      if (arrived) {
        events.push({ type: 'exited', side: s.dir })
        s = enter(s, 'away', 'idle')
      }
      break
    }
    case 'away':
      break
    case 'return': {
      s.dir = s.targetX < s.x ? 'left' : 'right'
      let [x, arrived] = moveToward(s.x, s.targetX, CAT.walkSpeed * size, dt)
      // once fully on screen, a visitor in the way makes it stop and drop the loot right there
      if (s.x >= 0 && s.x <= maxX(env) && blocked(s.x, x, env)) {
        x = s.x
        arrived = true
      }
      s.x = x
      if (arrived) {
        events.push({ type: 'home', item: s.carrying })
        if (s.carrying === 'sock' && env.bakedSock) s = enter(s, 'plop', 'plop')
        else if (s.carrying) {
          events.push({ type: 'dropped', item: s.carrying, x: s.x })
          s = enter({ ...s, carrying: null }, 'drop', 'idle')
        } else s = { ...enter(s, 'sit', 'idle'), pauseMs: sitPause(env) }
      }
      break
    }
    case 'plop': {
      if (s.animT >= animDuration(env.anims.plop)) {
        if (s.carrying) events.push({ type: 'dropped', item: s.carrying, x: s.x })
        s = enter({ ...s, carrying: null }, 'rest', 'sleep')
      }
      break
    }
    case 'drop': {
      if (s.modeT >= CAT.dropMs) s = { ...enter(s, 'sit', 'idle'), pauseMs: sitPause(env) }
      break
    }
  }
  return { state: s, events }
}

/** Command: walk off the nearer screen edge (start of a visit to a friend). */
export function catLeave(s: CatState, env: CatEnv): CatState {
  const side: Dir = s.x + env.size / 2 < env.width / 2 ? 'left' : 'right'
  const targetX = side === 'left' ? -env.size : env.width
  return enter({ ...s, targetX, dir: side, boredMs: 0 }, 'leave', 'walk')
}

/** Command: come back in from a screen edge, maybe carrying loot. */
export function catReturn(s: CatState, env: CatEnv, item: ItemId | null, side: Dir): CatState {
  const x = side === 'left' ? -env.size : env.width
  const inset = Math.min(env.size * 1.5, maxX(env) / 2)
  const targetX = side === 'left' ? inset : maxX(env) - inset
  const anim: AnimName = item === 'sock' && env.bakedSock ? 'carry' : 'walk'
  return enter(
    { ...s, x, targetX, carrying: item, dir: side === 'left' ? 'right' : 'left', boredMs: 0 },
    'return',
    anim
  )
}

/** Command: the visitor needs to get past; walk 2.5 sizes away from it if there is room. */
export function catMakeWay(s: CatState, env: CatEnv, fromX: number): CatState {
  const idle = ['sit', 'groom', 'glance', 'stare', 'sleep', 'nap', 'rest'].includes(s.mode)
  if (!idle) return s
  const center = s.x + env.size / 2
  const away = center < fromX ? -1 : 1
  let target = Math.min(Math.max(s.x + away * env.size * 2.5, 0), maxX(env))
  if (Math.abs(target - s.x) < env.size * 0.5) {
    // pinned at an edge: go round to the other side is not possible without crossing; stay
    return s
  }
  target = Math.round(target)
  return enter(
    { ...s, targetX: target, napAfter: false, dir: target < s.x ? 'left' : 'right', boredMs: 0 },
    'walk',
    'walk'
  )
}

/** Asleep or napping. */
export function catAsleep(s: CatState): boolean {
  return s.mode === 'sleep' || s.mode === 'nap'
}

/** Command: something happened (a visitor arrived), wake up and sit. */
export function catWake(s: CatState): CatState {
  if (s.mode !== 'sleep' && s.mode !== 'rest' && s.mode !== 'nap') return { ...s, boredMs: 0 }
  return { ...enter(s, 'sit', 'idle'), boredMs: 0, pauseMs: CAT.sitMaxMs }
}

/** Is the cat visible on this screen? */
export function catVisible(s: CatState): boolean {
  return s.mode !== 'away'
}

/** Command: the person petted the cat from its menu. It wakes, sits and stays calm for a while. */
export function catPet(s: CatState): CatState {
  if (s.mode === 'leave' || s.mode === 'away' || s.mode === 'return' || s.mode === 'plop' || s.mode === 'drop') return s
  return { ...enter(s, 'sit', 'idle'), boredMs: 0, pauseMs: CAT.sitMaxMs, calmMs: CAT.calmMs }
}

/** Away, on the way out or in, or busy dropping loot: not the moment to take orders. */
function busy(s: CatState): boolean {
  return s.mode === 'leave' || s.mode === 'away' || s.mode === 'return' || s.mode === 'plop' || s.mode === 'drop'
}

/** Command: walk to x (you called it, or are steering it). It ignores the pointer on the way. */
export function catGoto(s: CatState, env: CatEnv, x: number): CatState {
  if (busy(s)) return s
  const targetX = Math.round(Math.min(Math.max(x, 0), maxX(env)))
  const base = { ...s, targetX, napAfter: false, boredMs: 0, calmMs: CAT.calmMs }
  if (Math.abs(targetX - s.x) < 1) return sitDown(base, env)
  return enter({ ...base, dir: targetX < s.x ? 'left' : 'right' }, 'walk', 'walk')
}

/** Command: sit where you are and stay a while. */
export function catSit(s: CatState): CatState {
  if (busy(s)) return s
  return { ...enter(s, 'sit', 'idle'), napAfter: false, boredMs: 0, pauseMs: CAT.holdMs, calmMs: CAT.calmMs }
}

/** You picked the cat up and are carrying it along the floor. */
export function catDrag(s: CatState, env: CatEnv, x: number): CatState {
  if (busy(s)) return s
  const to = Math.min(Math.max(x, 0), maxX(env))
  const dir: Dir = to < s.x - 0.5 ? 'left' : to > s.x + 0.5 ? 'right' : s.dir
  return { ...catSit(s), x: to, dir }
}

/** Command: go to sleep now (the menu, or quiet hours). Only a cat that is at home and not busy. */
export function catSleepNow(s: CatState): CatState {
  if (!['sit', 'rest', 'groom', 'glance', 'stare', 'walk'].includes(s.mode)) return s
  return enter({ ...s, napAfter: false, boredMs: 0 }, 'sleep', 'sleep')
}
