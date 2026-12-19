// The visiting cat on the host's screen. Pure state machine like cat.ts. It walks in from an
// edge, wanders, and works through a queue of goals the friends session gives it (knock an item
// over, steal an item, leave). A shoo interrupts everything: it drops what it carries and bolts.

import { animDuration, frameAt, type AnimName, type AnimTable, type Dir } from '../core/manifest'
import type { ItemId } from '@stray/protocol'

type VisitorPhase = 'walk' | 'pause' | 'swipe' | 'pickup' | 'leave' | 'shoo' | 'bolt' | 'gone'

type VisitorGoal =
  { kind: 'knock'; key: number } | { kind: 'steal'; key: number } | { kind: 'goto'; x: number } | { kind: 'leave' }

export interface FloorItemView {
  key: number
  x: number
  width: number
  item: ItemId
  takeable: boolean
}

export interface VisitorEnv {
  width: number
  size: number
  anims: AnimTable
  rnd: () => number
  items: FloorItemView[]
  /** see CatEnv.bakedSock */
  bakedSock?: boolean
  /** centre x of the home cat (keep a gap from it), or null when it is away */
  blockX?: number | null
}

export interface VisitorState {
  phase: VisitorPhase
  x: number
  dir: Dir
  anim: AnimName
  animT: number
  phaseT: number
  targetX: number
  pauseMs: number
  goal: VisitorGoal | null
  queue: VisitorGoal[]
  carrying: { key: number; item: ItemId } | null
  strideAcc: number
  knocked: boolean
  /** ms the visitor has been held up by the home cat on the way to a goal */
  blockedMs: number
}

export type VisitorEvent =
  | { type: 'paw'; x: number; dir: Dir }
  | { type: 'knock'; key: number }
  | { type: 'pickup'; key: number; item: ItemId }
  | { type: 'drop'; key: number; item: ItemId; x: number }
  | { type: 'exited'; carrying: ItemId | null }

const VISITOR = {
  walkSpeed: 0.6,
  goalSpeed: 1.0, // walking to an item it means to knock or steal
  boltSpeed: 2.2,
  strideSizes: 0.3, // a paw print every this many sizes of travel
  pauseMinMs: 900,
  pauseMaxMs: 2200,
  pickupMs: 450,
  minGap: 0.85, // sizes between the cats' centres
  giveUpMs: 4000 // blocked this long: give up the goal
} as const

function maxX(env: VisitorEnv): number {
  return Math.max(0, env.width - env.size)
}

function setPhase(s: VisitorState, phase: VisitorPhase, anim: AnimName): VisitorState {
  return { ...s, phase, phaseT: 0, anim, animT: s.anim === anim ? s.animT : 0 }
}

function walkAnim(s: VisitorState, env: VisitorEnv): AnimName {
  return s.carrying?.item === 'sock' && env.bakedSock ? 'carry' : 'walk'
}

export function spawnVisitor(env: VisitorEnv, side: Dir): VisitorState {
  const x = side === 'left' ? -env.size : env.width
  const m = maxX(env)
  const targetX = side === 'left' ? Math.round(m * (0.15 + env.rnd() * 0.3)) : Math.round(m * (0.55 + env.rnd() * 0.3))
  return {
    phase: 'walk',
    x,
    dir: side === 'left' ? 'right' : 'left',
    anim: 'walk',
    animT: 0,
    phaseT: 0,
    targetX,
    pauseMs: 0,
    goal: null,
    queue: [],
    carrying: null,
    strideAcc: 0,
    knocked: false,
    blockedMs: 0
  }
}

/** Queue a goal from the session (mess -> knock, steal, visit end -> leave). */
export function giveGoal(s: VisitorState, goal: VisitorGoal): VisitorState {
  if (s.phase === 'gone' || s.phase === 'shoo' || s.phase === 'bolt' || s.phase === 'leave') return s
  if (goal.kind === 'leave' && s.queue.some((g) => g.kind === 'leave')) return s
  return { ...s, queue: [...s.queue, goal] }
}

/** The host clicked the visitor. */
export function shooVisitor(s: VisitorState, env: VisitorEnv): { state: VisitorState; events: VisitorEvent[] } {
  if (s.phase === 'gone' || s.phase === 'shoo' || s.phase === 'bolt') return { state: s, events: [] }
  const events: VisitorEvent[] = []
  if (s.carrying) {
    events.push({ type: 'drop', key: s.carrying.key, item: s.carrying.item, x: mouthX(s, env) })
  }
  const st = setPhase({ ...s, carrying: null, goal: null, queue: [] }, 'shoo', 'shoo')
  return { state: st, events }
}

/** The guest dropped what it carries (not shooed): the item stays, the visit goes on. */
export function dropCarried(s: VisitorState, env: VisitorEnv): { state: VisitorState; events: VisitorEvent[] } {
  if (!s.carrying || s.phase === 'gone') return { state: s, events: [] }
  const ev: VisitorEvent = { type: 'drop', key: s.carrying.key, item: s.carrying.item, x: mouthX(s, env) }
  // it was on its way out with the loot; without it, it may wander again until visit_end
  const queue = s.queue.filter((g) => g.kind !== 'leave')
  const st = setPhase({ ...s, carrying: null, goal: null, queue, pauseMs: VISITOR.pauseMinMs }, 'pause', 'idle')
  return { state: st, events: [ev] }
}

/** Where the mouth is, roughly, for dropping things. */
function mouthX(s: VisitorState, env: VisitorEnv): number {
  return s.x + (s.dir === 'right' ? env.size * 0.85 : env.size * 0.15)
}

function itemTarget(s: VisitorState, it: FloorItemView, env: VisitorEnv): { x: number; dir: Dir } {
  const center = it.x + it.width / 2
  const catCenter = s.x + env.size / 2
  // stand so the mouth / front paw is over the item
  if (center >= catCenter) return { x: center - env.size * 0.85, dir: 'right' }
  return { x: center - env.size * 0.15, dir: 'left' }
}

/** Off the nearer edge, unless the home cat is between: then off the other one. */
function exitTarget(s: VisitorState, env: VisitorEnv): number {
  const c = s.x + env.size / 2
  let left = c < env.width / 2
  const b = env.blockX
  if (b !== undefined && b !== null) {
    const homeOnLeft = b < c
    if (left === homeOnLeft) left = !left
  }
  return left ? -env.size : env.width
}

function nextGoal(s: VisitorState, env: VisitorEnv): VisitorState {
  const [goal, ...rest] = s.queue
  if (!goal) {
    // wander a short way, staying on screen
    const m = maxX(env)
    const t = Math.round(Math.min(m, Math.max(0, s.x + (env.rnd() * 2 - 1) * env.size * 3)))
    return setPhase({ ...s, goal: null, targetX: t }, 'walk', walkAnim(s, env))
  }
  s = { ...s, goal, queue: rest, knocked: false }
  if (goal.kind === 'leave') return setPhase({ ...s, targetX: exitTarget(s, env) }, 'leave', walkAnim(s, env))
  if (goal.kind === 'goto') {
    const t = Math.round(Math.min(maxX(env), Math.max(0, goal.x - env.size / 2)))
    return setPhase({ ...s, targetX: t, goal: null }, 'walk', walkAnim(s, env))
  }
  const it = env.items.find((i) => i.key === goal.key && i.takeable)
  if (!it) return nextGoal({ ...s, goal: null }, env)
  return setPhase({ ...s, targetX: itemTarget(s, it, env).x }, 'walk', walkAnim(s, env))
}

/** Moves toward targetX. Returns 'arrived', 'moving' or 'blocked' (the home cat is in the way). */
function move(
  s: VisitorState,
  speed: number,
  dt: number,
  env: VisitorEnv,
  events: VisitorEvent[],
  respectBlock = true
): 'arrived' | 'moving' | 'blocked' {
  const step = (speed * env.size * dt) / 1000
  const d = s.targetX - s.x
  if (d !== 0) s.dir = d < 0 ? 'left' : 'right'
  const moved = Math.min(Math.abs(d), step)
  const b = env.blockX
  if (respectBlock && b !== undefined && b !== null && d !== 0) {
    const gap = env.size * VISITOR.minGap
    const c0 = s.x + env.size / 2
    const c1 = c0 + Math.sign(d) * moved
    // stop short of the gap instead of walking into the other cat
    if (Math.abs(c1 - b) < Math.abs(c0 - b) && Math.abs(c1 - b) < gap) return 'blocked'
  }
  s.x += Math.sign(d) * moved
  s.strideAcc += moved
  const stride = env.size * VISITOR.strideSizes
  while (s.strideAcc >= stride) {
    s.strideAcc -= stride
    const feet = s.x + env.size / 2
    if (feet > 0 && feet < env.width) events.push({ type: 'paw', x: feet, dir: s.dir })
  }
  return Math.abs(s.targetX - s.x) < 0.001 ? 'arrived' : 'moving'
}

export function stepVisitor(
  prev: VisitorState,
  env: VisitorEnv,
  dt: number
): { state: VisitorState; events: VisitorEvent[] } {
  const events: VisitorEvent[] = []
  let s: VisitorState = { ...prev, animT: prev.animT + dt, phaseT: prev.phaseT + dt }
  switch (s.phase) {
    case 'gone':
      break
    case 'walk': {
      const m = move(s, s.goal ? VISITOR.goalSpeed : VISITOR.walkSpeed, dt, env, events)
      if (m === 'blocked') {
        s.blockedMs += dt
        if (!s.goal || s.blockedMs >= VISITOR.giveUpMs) {
          // a wander just ends here; a goal is given up after a while
          s = setPhase({ ...s, goal: null, blockedMs: 0, pauseMs: VISITOR.pauseMinMs }, 'pause', 'idle')
        }
        break
      }
      s.blockedMs = 0
      if (m !== 'arrived') break
      const g = s.goal
      if (g && (g.kind === 'knock' || g.kind === 'steal')) {
        const it = env.items.find((i) => i.key === g.key && i.takeable)
        if (!it) {
          s = setPhase({ ...s, goal: null, pauseMs: VISITOR.pauseMinMs }, 'pause', 'idle')
          break
        }
        s.dir = it.x + it.width / 2 >= s.x + env.size / 2 ? 'right' : 'left'
        s = g.kind === 'knock' ? setPhase(s, 'swipe', 'swipe') : setPhase(s, 'pickup', 'stare')
        break
      }
      const pause = VISITOR.pauseMinMs + env.rnd() * (VISITOR.pauseMaxMs - VISITOR.pauseMinMs)
      s = setPhase({ ...s, goal: null, pauseMs: pause }, 'pause', 'idle')
      break
    }
    case 'pause':
      if (s.phaseT >= s.pauseMs || s.queue.length > 0) s = nextGoal(s, env)
      break
    case 'swipe': {
      const a = env.anims.swipe
      if (!s.knocked && frameAt(a, s.animT) >= Math.floor(a.frameCount / 2) && s.goal && s.goal.kind === 'knock') {
        events.push({ type: 'knock', key: s.goal.key })
        s.knocked = true
      }
      if (s.animT >= animDuration(a)) s = setPhase({ ...s, goal: null, pauseMs: VISITOR.pauseMinMs }, 'pause', 'idle')
      break
    }
    case 'pickup': {
      if (s.phaseT < VISITOR.pickupMs) break
      const g = s.goal
      const it = g && g.kind === 'steal' ? env.items.find((i) => i.key === g.key && i.takeable) : undefined
      if (it) {
        events.push({ type: 'pickup', key: it.key, item: it.item })
        s = { ...s, carrying: { key: it.key, item: it.item }, queue: [{ kind: 'leave' }] }
      }
      s = nextGoal({ ...s, goal: null }, env)
      break
    }
    case 'leave': {
      if (move(s, VISITOR.walkSpeed * 1.2, dt, env, events, false) === 'arrived') {
        events.push({ type: 'exited', carrying: s.carrying?.item ?? null })
        s = setPhase(s, 'gone', 'idle')
      }
      break
    }
    case 'shoo': {
      if (s.animT >= animDuration(env.anims.shoo)) {
        s = setPhase({ ...s, targetX: exitTarget(s, env) }, 'bolt', 'walk')
      }
      break
    }
    case 'bolt': {
      if (move(s, VISITOR.boltSpeed, dt, env, events, false) === 'arrived') {
        events.push({ type: 'exited', carrying: null })
        s = setPhase(s, 'gone', 'idle')
      }
      break
    }
  }
  return { state: s, events }
}

/** The walk plays twice as fast while bolting. */
export function visitorAnimT(s: VisitorState): number {
  return s.phase === 'bolt' ? s.animT * 2 : s.animT
}
