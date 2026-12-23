// Everything on one floor: the home cat, at most one visitor, items and effects. Pure and
// time-stepped like the two cat machines. The overlay renderer only feeds input in and draws
// the state that comes out; the friends session only sends WorldCommands and reads WorldEvents.

import type { AnimTable, Dir } from '../core/manifest'
import type { AccessoryId, CoatId, ItemId, PrintId, ReplyId, SignId } from '@stray/protocol'
import {
  newCourier,
  noteCard,
  sendOff,
  signCard,
  stepCourier,
  type Courier,
  type CourierLook,
  type HomeSign
} from './notes'
import {
  catAsleep,
  catDrag,
  catGoto,
  catLeave,
  catMakeWay,
  catPet,
  catReturn,
  catSit,
  catSleepNow,
  catVisible,
  catWake,
  initialCat,
  stepCat,
  type CatSettings,
  type CatState
} from './cat'
import {
  dropCarried,
  giveGoal,
  shooVisitor,
  spawnVisitor,
  stepVisitor,
  type FloorItemView,
  type VisitorEnv,
  type VisitorEvent,
  type VisitorState
} from './visitor'

type ItemPhase = 'stand' | 'tumble' | 'fallen' | 'carried' | 'falling' | 'poof'
interface FloorItem {
  key: number
  item: ItemId
  /** left edge */
  x: number
  phase: ItemPhase
  t: number
  /** quarter turns: 1 clockwise, -1 counter-clockwise */
  rot: -1 | 0 | 1
  /** height above the floor (px) */
  y: number
  vy: number
  /** horizontal slide while tumbling (px/s) */
  vx: number
  owner: 'visit' | 'loot'
  /** ms resting on the floor with no visit going on (cleanup timer) */
  idleMs: number
}

type EffectKind = 'paw' | 'dust' | 'sparkle' | 'exclaim' | 'heart' | 'zzz'
export interface Effect {
  id: number
  kind: EffectKind
  /** centre x */
  x: number
  /** height of the effect's bottom above the floor */
  y: number
  t: number
  dur: number
  dir: Dir
  /** the effect follows this cat ('home' or 'visitor') if set */
  follow?: 'home' | 'visitor'
}

interface VisitorLook {
  name: string
  coat: CoatId
  accessory: AccessoryId
}

export interface WorldState {
  cat: CatState
  visitor: VisitorState | null
  look: VisitorLook | null
  items: FloorItem[]
  effects: Effect[]
  nextKey: number
  nextFx: number
  zzzMs: number
  /** asleep or not, as last reported to main */
  asleep: boolean
  lastExit: Dir
  t: number
  /** paw prints left during the current visit (capped) */
  pawsThisVisit: number
  /** a friend's cat holding a sign */
  courier: Courier | null
  /** a sign your own cat is holding: a reminder, or an answer that came back */
  homeSign: HomeSign | null
}

export type WorldCommand =
  | { type: 'guestArrive'; look: VisitorLook; items: ItemId[] }
  | { type: 'guestMess'; print: PrintId; x?: number }
  | { type: 'guestSteal'; item: ItemId; x?: number }
  | { type: 'guestDrop'; item: ItemId }
  | { type: 'guestEnd' }
  | { type: 'catLeave' }
  | { type: 'catReturn'; item: ItemId | null; shooed: boolean }
  | { type: 'catPet' }
  | { type: 'catSleep' }
  /** write = the friend may be answered in your own words */
  | { type: 'signArrive'; id: string; sign: SignId; look: CourierLook; write: boolean }
  | { type: 'noteArrive'; id: string; text: string; look: CourierLook }
  | { type: 'homeSign'; sign: HomeSign }
  | { type: 'clearHomeSign'; id: string }
  /** x in percent of the screen */
  | { type: 'catCome'; x: number }
  | { type: 'catStep'; dir: Dir }
  | { type: 'catSit' }
  | { type: 'catDrag'; x: number }

export type WorldEvent =
  | { type: 'signReply'; id: string; reply: ReplyId }
  | { type: 'signWrite'; id: string }
  | { type: 'note'; id: string; action: 'open' | 'seen' }
  | { type: 'reminder'; id: string; action: 'done' | 'snooze' }
  | { type: 'shooed' }
  | { type: 'guestGone'; carrying: ItemId | null }
  | { type: 'catAway' }
  | { type: 'catHome'; item: ItemId | null }
  | { type: 'catSleep'; asleep: boolean }

export interface WorldInput {
  cursor: { x: number; y: number } | null
  cursorMoved: boolean
  clickCat: boolean
  clickVisitor: boolean
  clickItem: number | null
  /** a button under a sign: a reply to a friend, or done/snooze on a reminder */
  clickSign: { owner: 'courier' | 'home'; key: string } | null
}

export interface WorldEnv {
  width: number
  size: number
  anims: AnimTable
  rnd: () => number
  settings: CatSettings
  bakedSock?: boolean
}

/** Visit leftovers tidy themselves away after this long with no visit going on. */
export const LEFTOVER_MS = 90_000
/** Loot your cat brought home stays a little longer (it is also listed in Settings). */
export const LOOT_MS = 180_000
export const MAX_PAWS_PER_VISIT = 24

const EFFECT_MS: Record<EffectKind, number> = {
  paw: 12000,
  dust: 480,
  sparkle: 900,
  exclaim: 1300,
  heart: 1600,
  zzz: 2200
}
const ITEM_SIZE = 32 / 96 // item sprite width in cat sizes
const GRAVITY = 9 // sizes per s^2
const MAX_PAWS = 40

export const NO_INPUT: WorldInput = {
  cursor: null,
  cursorMoved: false,
  clickCat: false,
  clickVisitor: false,
  clickItem: null,
  clickSign: null
}

export function initialWorld(env: WorldEnv): WorldState {
  return {
    cat: initialCat(env),
    visitor: null,
    look: null,
    items: [],
    effects: [],
    nextKey: 1,
    nextFx: 1,
    zzzMs: 0,
    asleep: false,
    lastExit: 'right',
    t: 0,
    pawsThisVisit: 0,
    courier: null,
    homeSign: null
  }
}

export function itemWidth(env: { size: number }): number {
  return env.size * ITEM_SIZE
}

function addFx(w: WorldState, e: Omit<Effect, 'id' | 't' | 'dur'> & { dur?: number }): void {
  w.effects.push({ ...e, id: w.nextFx++, t: 0, dur: e.dur ?? EFFECT_MS[e.kind] })
  const paws = w.effects.filter((f) => f.kind === 'paw')
  if (paws.length > MAX_PAWS) {
    const oldest = paws[0]!
    w.effects = w.effects.filter((f) => f !== oldest)
  }
}

function itemViews(w: WorldState, env: WorldEnv): FloorItemView[] {
  return w.items.map((i) => ({
    key: i.key,
    x: i.x,
    width: itemWidth(env),
    item: i.item,
    takeable: i.owner === 'visit' && (i.phase === 'stand' || i.phase === 'fallen')
  }))
}

function homeCenter(w: WorldState, env: WorldEnv): number | null {
  const c = w.cat
  if (!catVisible(c) || c.x < -env.size / 2 || c.x > env.width - env.size / 2) return null
  return c.x + env.size / 2
}

function visitorCenter(w: WorldState, env: WorldEnv): number | null {
  const v = w.visitor
  if (!v || v.phase === 'gone' || v.phase === 'leave' || v.phase === 'bolt') return null
  if (v.x < -env.size / 2 || v.x > env.width - env.size / 2) return null
  return v.x + env.size / 2
}

function courierCenter(w: WorldState, env: WorldEnv): number | null {
  return w.courier?.phase === 'hold' ? w.courier.x + env.size / 2 : null
}

function vEnv(w: WorldState, env: WorldEnv): VisitorEnv {
  return {
    width: env.width,
    size: env.size,
    anims: env.anims,
    rnd: env.rnd,
    items: itemViews(w, env),
    bakedSock: env.bakedSock ?? false,
    blockX: homeCenter(w, env)
  }
}

function newItem(w: WorldState, item: ItemId, x: number, owner: FloorItem['owner']): FloorItem {
  return { key: w.nextKey++, item, x, phase: 'stand', t: 0, rot: 0, y: 0, vy: 0, vx: 0, owner, idleMs: 0 }
}

/** Paw prints: capped per visit, and a new one in the same spot as a fresh one is skipped. */
function addPaw(w: WorldState, x: number, dir: Dir, env: WorldEnv): void {
  if (w.pawsThisVisit >= MAX_PAWS_PER_VISIT) return
  const cell = env.size * 0.22
  if (w.effects.some((e) => e.kind === 'paw' && Math.abs(e.x - x) < cell && e.t < e.dur * 0.6)) return
  w.pawsThisVisit++
  addFx(w, { kind: 'paw', x, y: 0, dir })
}

/**
 * Where to put 1 to 3 items: in a band about 7 cat sizes wide around bandCenter (so a visit
 * reads in a few seconds on a wide screen), spread out and away from `avoid`.
 */
function placeItems(count: number, env: WorldEnv, avoid: number[], bandCenter: number): number[] {
  const iw = itemWidth(env)
  const half = env.size * 3.5
  const lo = Math.max(env.width * 0.05, Math.min(bandCenter - half, env.width * 0.95 - 2 * half))
  const hi = Math.min(env.width * 0.95 - iw, lo + 2 * half)
  const out: number[] = []
  for (let n = 0; n < count; n++) {
    let best = lo + env.rnd() * Math.max(0, hi - lo)
    let bestGap = -1
    for (let i = 0; i < 12; i++) {
      const x = lo + env.rnd() * Math.max(0, hi - lo)
      const gap = Math.min(...[...avoid, ...out].map((a) => Math.abs(a - x)), Number.MAX_SAFE_INTEGER)
      if (gap > bestGap) {
        best = x
        bestGap = gap
      }
    }
    out.push(Math.round(best))
  }
  return out
}

/** Apply a command from the friends session. Returns a new state. */
export function applyCommand(prev: WorldState, cmd: WorldCommand, env: WorldEnv): WorldState {
  const w: WorldState = { ...prev, items: [...prev.items], effects: [...prev.effects] }
  switch (cmd.type) {
    case 'guestArrive': {
      if (w.visitor && w.visitor.phase !== 'gone') return prev
      // tidy last visit's leftovers that are still standing around
      w.items = w.items.filter((i) => i.owner === 'loot')
      const catCenter = w.cat.mode === 'away' ? env.width / 2 : w.cat.x + env.size / 2
      const side: Dir = catCenter > env.width / 2 ? 'left' : 'right'
      const band =
        side === 'left'
          ? Math.min(env.width * 0.3, catCenter - env.size * 4)
          : Math.max(env.width * 0.7, catCenter + env.size * 4)
      const xs = placeItems(cmd.items.length, env, [catCenter, ...w.items.map((i) => i.x)], band)
      cmd.items.forEach((item, i) => {
        w.items.push(newItem(w, item, xs[i]!, 'visit'))
      })
      w.pawsThisVisit = 0
      w.visitor = spawnVisitor(vEnv(w, env), side)
      w.look = cmd.look
      w.cat = catWake(w.cat)
      return w
    }
    case 'guestMess': {
      if (!w.visitor) return prev
      const px = cmd.x === undefined ? null : (cmd.x / 100) * env.width
      if (cmd.print === 'spill') {
        const stealing = new Set(
          w.visitor.queue.filter((g) => g.kind === 'steal').map((g) => (g as { key: number }).key)
        )
        const standing = w.items.filter((i) => i.owner === 'visit' && i.phase === 'stand' && !stealing.has(i.key))
        if (px !== null) standing.sort((a, b) => Math.abs(a.x - px) - Math.abs(b.x - px))
        const target = standing[0]
        if (target) w.visitor = giveGoal(w.visitor, { kind: 'knock', key: target.key })
      } else if (px !== null) {
        // paw, fur, scratch with a position: wander over there (prints come from walking)
        w.visitor = giveGoal(w.visitor, { kind: 'goto', x: px })
      }
      return w
    }
    case 'guestSteal': {
      if (!w.visitor) return prev
      let target = w.items.find(
        (i) => i.owner === 'visit' && i.item === cmd.item && (i.phase === 'stand' || i.phase === 'fallen')
      )
      if (!target) {
        // a guest on the relay cannot know our floor: it names an item, we put it down first
        const iw = itemWidth(env)
        const vx = w.visitor.x + env.size / 2
        let x = cmd.x === undefined ? vx + (vx < env.width / 2 ? 1 : -1) * env.size * 1.5 : (cmd.x / 100) * env.width
        const home = homeCenter(w, env)
        if (home !== null && Math.abs(x - home) < env.size) x = home + (x < home ? -1 : 1) * env.size * 1.2
        target = newItem(w, cmd.item, Math.round(Math.min(Math.max(x - iw / 2, 0), env.width - iw)), 'visit')
        w.items.push(target)
        addFx(w, { kind: 'dust', x: target.x + iw / 2, y: 0, dir: 'right' })
      }
      w.visitor = giveGoal(w.visitor, { kind: 'steal', key: target.key })
      return w
    }
    case 'guestDrop': {
      if (!w.visitor || w.visitor.carrying?.item !== cmd.item) return prev
      const r = dropCarried(w.visitor, vEnv(w, env))
      w.visitor = r.state
      for (const ev of r.events) if (ev.type === 'drop') dropItem(w, ev.key, ev.x, env, 'visit')
      return w
    }
    case 'guestEnd': {
      if (!w.visitor) return prev
      w.visitor = giveGoal(w.visitor, { kind: 'leave' })
      return w
    }
    case 'catLeave': {
      if (w.cat.mode === 'leave' || w.cat.mode === 'away' || w.cat.mode === 'return') return prev
      w.cat = catLeave(w.cat, env)
      return w
    }
    case 'catPet': {
      const next = catPet(w.cat)
      if (next === w.cat) return prev
      w.cat = next
      addFx(w, { kind: 'heart', x: 0, y: env.size * 0.75, dir: 'right', follow: 'home' })
      return w
    }
    case 'catSleep': {
      const next = catSleepNow(w.cat)
      if (next === w.cat) return prev
      w.cat = next
      return w
    }
    case 'signArrive': {
      // one sign at a time: a new one waits for nobody, the older cat just leaves with it
      const centre = w.cat.mode === 'away' ? env.width / 2 : w.cat.x + env.size / 2
      w.courier = newCourier(cmd.id, signCard(cmd.sign, cmd.write), cmd.look, env.width, env.size, centre)
      w.cat = catWake(w.cat)
      return w
    }
    case 'noteArrive': {
      const here = w.courier && w.courier.phase !== 'out' ? w.courier : null
      // a sign waits for an answer, a message can be read later: it does not push the sign away
      if (here?.card.kind === 'sign') return prev
      // the same friend writes again: the cat that is here already shows the newer one
      if (here?.id === cmd.id) {
        w.courier = { ...here, card: noteCard(cmd.text), t: here.phase === 'hold' ? 0 : here.t }
        return w
      }
      const centre = w.cat.mode === 'away' ? env.width / 2 : w.cat.x + env.size / 2
      w.courier = newCourier(cmd.id, noteCard(cmd.text), cmd.look, env.width, env.size, centre)
      w.cat = catWake(w.cat)
      return w
    }
    case 'homeSign': {
      if (w.cat.mode === 'away' || w.cat.mode === 'leave') return prev
      w.homeSign = cmd.sign
      w.cat = catWake(w.cat)
      w.cat = cmd.sign.ms === null ? catGoto(w.cat, env, env.width / 2 - env.size / 2) : catSit(w.cat)
      return w
    }
    case 'clearHomeSign': {
      if (w.homeSign?.id !== cmd.id) return prev
      w.homeSign = null
      return w
    }
    case 'catCome': {
      w.cat = catGoto(catWake(w.cat), env, (cmd.x / 100) * env.width - env.size / 2)
      return w
    }
    case 'catStep': {
      const step = env.size * 1.5 * (cmd.dir === 'left' ? -1 : 1)
      const from = w.cat.mode === 'walk' ? w.cat.targetX : w.cat.x
      w.cat = catGoto(catWake(w.cat), env, from + step)
      return w
    }
    case 'catSit': {
      w.cat = catSit(catWake(w.cat))
      return w
    }
    case 'catDrag': {
      w.cat = catDrag(catWake(w.cat), env, cmd.x - env.size / 2)
      return w
    }
    case 'catReturn': {
      if (w.cat.mode !== 'away') return prev
      w.cat = catReturn(w.cat, env, cmd.item, w.lastExit)
      if (cmd.shooed) addFx(w, { kind: 'exclaim', x: 0, y: env.size * 0.75, dir: 'right', follow: 'home' })
      return w
    }
  }
}

function dropItem(
  w: WorldState,
  key: number,
  x: number,
  env: WorldEnv,
  owner: FloorItem['owner'],
  item?: ItemId
): void {
  const iw = itemWidth(env)
  const ex = w.items.find((i) => i.key === key)
  const left = Math.min(Math.max(x - iw / 2, 0), env.width - iw)
  if (ex) Object.assign(ex, { x: left, phase: 'falling', t: 0, y: env.size * 0.45, vy: 0, vx: 0, rot: 0, owner })
  else if (item)
    w.items.push({
      key,
      item,
      x: left,
      phase: 'falling',
      t: 0,
      rot: 0,
      y: env.size * 0.45,
      vy: 0,
      vx: 0,
      owner,
      idleMs: 0
    })
}

/** Advance everything by dt ms. */
export function stepWorld(
  prev: WorldState,
  input: WorldInput,
  env: WorldEnv,
  dt: number
): { state: WorldState; events: WorldEvent[] } {
  const events: WorldEvent[] = []
  const w: WorldState = { ...prev, items: prev.items.map((i) => ({ ...i })), effects: [], t: prev.t + dt }
  // effects age and expire
  for (const e of prev.effects) {
    const t = e.t + dt
    if (t < e.dur) w.effects.push({ ...e, t })
  }

  // home cat (keeps a gap from the visitor)
  const cr = stepCat(
    w.cat,
    { cursor: input.cursor, cursorMoved: input.cursorMoved, click: input.clickCat },
    { ...env, blockX: visitorCenter(w, env) ?? courierCenter(w, env) },
    dt
  )
  w.cat = cr.state
  // signs
  if (input.clickSign?.owner === 'courier' && w.courier && w.courier.phase !== 'out') {
    const { id, card } = w.courier
    const { key } = input.clickSign
    if (card.kind === 'note') events.push({ type: 'note', id, action: key === 'open' ? 'open' : 'seen' })
    else if (key === 'write') events.push({ type: 'signWrite', id })
    else {
      events.push({ type: 'signReply', id, reply: key as ReplyId })
      addFx(w, { kind: 'heart', x: w.courier.x + env.size / 2, y: env.size * 0.8, dir: 'right' })
    }
    w.courier = sendOff(w.courier, env.width, env.size)
  }
  if (w.courier) w.courier = stepCourier(w.courier, env.width, env.size, dt)
  if (w.homeSign) {
    const held = w.homeSign
    if (input.clickSign?.owner === 'home') {
      const action = input.clickSign.key === 'snooze' ? 'snooze' : 'done'
      events.push({ type: 'reminder', id: held.id, action })
      w.homeSign = null
    } else if (held.ms !== null) {
      w.homeSign = held.ms > dt ? { ...held, ms: held.ms - dt } : null
    }
    // it stays put while it holds a sign
    if (w.homeSign && (w.cat.mode === 'sit' || w.cat.mode === 'rest')) w.cat = { ...w.cat, modeT: 0, boredMs: 0 }
  }
  for (const ev of cr.events) {
    if (ev.type === 'exited') {
      w.lastExit = ev.side
      events.push({ type: 'catAway' })
    }
    if (ev.type === 'home') events.push({ type: 'catHome', item: ev.item })
    if (ev.type === 'dropped') {
      const key = w.nextKey++
      const mx = w.cat.x + (w.cat.dir === 'right' ? env.size * 0.85 : env.size * 0.15)
      dropItem(w, key, mx, env, 'loot', ev.item)
      addFx(w, { kind: 'sparkle', x: mx, y: env.size * 0.1, dir: w.cat.dir })
    }
  }
  if (w.cat.mode === 'sleep' || w.cat.mode === 'nap') {
    w.zzzMs += dt
    if (w.zzzMs >= 2400) {
      w.zzzMs = 0
      addFx(w, { kind: 'zzz', x: 0, y: env.size * 0.45, dir: w.cat.dir, follow: 'home' })
    }
  } else w.zzzMs = 2000

  // visitor
  if (w.visitor) {
    let vevents: VisitorEvent[] = []
    if (input.clickVisitor) {
      const r = shooVisitor(w.visitor, vEnv(w, env))
      if (r.state !== w.visitor) {
        w.visitor = r.state
        vevents = r.events
        events.push({ type: 'shooed' })
        addFx(w, { kind: 'exclaim', x: 0, y: env.size * 0.75, dir: 'right', follow: 'visitor' })
        if (w.cat.mode !== 'away' && w.cat.mode !== 'leave') {
          addFx(w, { kind: 'heart', x: 0, y: env.size * 0.7, dir: 'right', follow: 'home' })
        }
      }
    }
    const vr = stepVisitor(w.visitor, vEnv(w, env), dt)
    w.visitor = vr.state
    for (const ev of [...vevents, ...vr.events]) {
      switch (ev.type) {
        case 'paw':
          addPaw(w, ev.x, ev.dir, env)
          break
        case 'knock': {
          const it = w.items.find((i) => i.key === ev.key)
          if (it && it.phase === 'stand') {
            const dir = w.visitor.dir === 'right' ? 1 : -1
            Object.assign(it, { phase: 'tumble', t: 0, vx: dir * env.size * 0.5 })
          }
          break
        }
        case 'pickup': {
          const it = w.items.find((i) => i.key === ev.key)
          if (it) Object.assign(it, { phase: 'carried', t: 0 })
          break
        }
        case 'drop':
          dropItem(w, ev.key, ev.x, env, 'visit')
          break
        case 'exited':
          events.push({ type: 'guestGone', carrying: ev.carrying })
          w.items = w.items.filter((i) => i.phase !== 'carried')
          break
      }
    }
    if (w.visitor.phase === 'gone') {
      w.visitor = null
      w.look = null
    }
    // held up by the home cat on the way to something: the home cat steps aside
    else if (w.visitor.goal && w.visitor.blockedMs > 600) {
      const vc = w.visitor.x + env.size / 2
      w.cat = catMakeWay(w.cat, env, vc)
    }
  }

  // clicking a resting item tidies it away
  if (input.clickItem !== null) {
    const it = w.items.find((i) => i.key === input.clickItem)
    if (
      it &&
      (it.phase === 'stand' || it.phase === 'fallen') &&
      !(w.visitor && w.visitor.queue.some((g) => (g.kind === 'knock' || g.kind === 'steal') && g.key === it.key))
    ) {
      Object.assign(it, { phase: 'poof', t: 0 })
      addFx(w, { kind: 'dust', x: it.x + itemWidth(env) / 2, y: 0, dir: 'right' })
    }
  }

  // items
  const iw = itemWidth(env)
  for (const it of w.items) {
    it.t += dt
    if (!w.visitor && (it.phase === 'stand' || it.phase === 'fallen')) {
      it.idleMs += dt
      if (it.idleMs >= (it.owner === 'loot' ? LOOT_MS : LEFTOVER_MS)) {
        Object.assign(it, { phase: 'poof', t: 0 })
        addFx(w, { kind: 'dust', x: it.x + iw / 2, y: 0, dir: 'right' })
        continue
      }
    } else it.idleMs = 0
    if (it.phase === 'tumble') {
      it.x = Math.min(Math.max(it.x + (it.vx * dt) / 1000, 0), env.width - iw)
      if (it.t > 150) {
        it.rot = it.vx < 0 ? -1 : 1
        it.y = it.t < 350 ? env.size * 0.06 : 0
      }
      if (it.t >= 350) {
        Object.assign(it, { phase: 'fallen', t: 0, y: 0, vx: 0 })
        addFx(w, { kind: 'dust', x: it.x + iw / 2, y: 0, dir: 'right' })
      }
    } else if (it.phase === 'falling') {
      it.vy -= (GRAVITY * env.size * dt) / 1000
      it.y += (it.vy * dt) / 1000
      if (it.y <= 0) {
        if (it.vy < -env.size * 1.2) {
          it.y = 0
          it.vy = -it.vy * 0.3
        } // one small bounce
        else {
          Object.assign(it, { phase: 'stand', y: 0, vy: 0, t: 0 })
          if (it.owner === 'visit') addFx(w, { kind: 'dust', x: it.x + iw / 2, y: 0, dir: 'right' })
        }
      }
    }
  }
  w.items = w.items.filter((i) => !(i.phase === 'poof' && i.t > 200))
  // compared, not taken from the cat's own events: a command (come here, a visitor) wakes it without one
  const asleep = catAsleep(w.cat)
  if (asleep !== w.asleep) {
    w.asleep = asleep
    events.push({ type: 'catSleep', asleep })
  }
  return { state: w, events }
}

/** True while a cat or an item moves (the renderer then ticks at the movement rate). Effects are timed by the renderer. */
export function isMoving(w: WorldState): boolean {
  const c = w.cat.mode
  if (w.courier && w.courier.phase !== 'hold') return true
  if (c === 'walk' || c === 'leave' || c === 'return') return true
  if (w.visitor && w.visitor.phase !== 'pause' && w.visitor.phase !== 'gone' && w.visitor.phase !== 'pickup')
    return true
  if (w.items.some((i) => i.phase === 'tumble' || i.phase === 'falling' || i.phase === 'poof')) return true
  return false
}
