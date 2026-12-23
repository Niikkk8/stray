// The transparent floor strip: runs the world, draws it, hit-tests the sprites for click-through.
// It only ticks when something animates, at the sprite fps (20 fps while something moves).

import { frameAt, type AnimName, type AnimTable, type Dir } from '../core/manifest'
import {
  applyCommand,
  initialWorld,
  isMoving,
  itemWidth,
  stepWorld,
  NO_INPUT,
  type Effect,
  type WorldEnv,
  type WorldInput,
  type WorldState
} from '../behaviour/world'
import { visitorAnimT } from '../behaviour/visitor'
import { SIGN_TEXT } from '../behaviour/notes'
import { INK, PAPER, PIXEL_FONT, drawBoard, loadPixelFont, type Board } from './signboard'
import { animTable } from '../core/manifest'
import type { Settings } from '../settings/schema'
import type { OverlayInit } from '../shared'
import { Art, loadManifests, type CatLook } from './art'
import { overlayApi as api } from './bridge'

const MOVE_MS = 50 // 20 fps while something moves
const STEP_MS = 50 // world sub-step
/** The pointer must travel this far (px) within MOVE_WINDOW_MS before the cat treats it as movement; jitter and a resting hand do not count. */
const MOVE_NOTICE_PX = 12
const MOVE_WINDOW_MS = 600
const HIT_ALPHA = 110 // the drop shadow (alpha 97) does not count as the cat

const canvas = document.getElementById('c') as HTMLCanvasElement
const ctx = canvas.getContext('2d')!

let art: Art
let anims: AnimTable
let init: OverlayInit
let settings: Settings
let world: WorldState
let env: WorldEnv
let paused = false
let timer: ReturnType<typeof setTimeout> | null = null
let last = performance.now()
let cursor: { x: number; y: number } | null = null
let cursorMoved = false
let moveAcc = 0
let lastMoveAt = 0
let pending: WorldInput = { ...NO_INPUT }
let hit = false
let lastSig = ''
let frames = 0
/** where the buttons under signs were last drawn, for hit tests */
let buttons: { owner: 'courier' | 'home'; key: string; x: number; y: number; w: number; h: number }[] = []
/** the cat is under the mouse button; it becomes a drag once the pointer moves */
let grab: { x: number; dragging: boolean } | null = null
const DRAG_PX = 8
const POP_MS = 220
/** when each sign on screen appeared, for the pop */
const popped = new Map<string, number>()
let lastHover: string | null = null

// mulberry32, seeded from the clock: behaviour stays deterministic per seed in tests
let seed = (Date.now() ^ 0x9e3779b9) >>> 0
function rnd(): number {
  seed = (seed + 0x6d2b79f5) >>> 0
  let t = seed
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

function k(): number {
  return init.size / art.cat.frameSize[0]
}
function homeLook(): CatLook {
  return { coat: settings.coat, accessory: settings.accessory }
}
function groundY(anim: AnimName, dir: Dir, frame: number): number {
  const f = art.cat.animations[anim].frames[frame]
  return f ? f.anchors[dir].ground[1] : 88
}

function makeEnv(): WorldEnv {
  return {
    width: init.width,
    size: init.size,
    anims,
    rnd,
    settings: { wander: settings.wander, sleepDelayMs: settings.sleepDelaySec * 1000, mouseReact: settings.mouseReact }
  }
}

// ---------- drawing ----------
interface CatDraw {
  look: CatLook
  anim: AnimName
  dir: Dir
  frame: number
  left: number
  top: number
  who: 'home' | 'visitor' | 'courier'
}

function catDraws(): CatDraw[] {
  const out: CatDraw[] = []
  const c = world.cat
  if (c.mode !== 'away') {
    const frame = frameAt(anims[c.anim], c.animT)
    out.push({
      look: homeLook(),
      anim: c.anim,
      dir: c.dir,
      frame,
      left: c.x,
      top: init.floorY - groundY(c.anim, c.dir, frame) * k(),
      who: 'home'
    })
  }
  const v = world.visitor
  // a friend who sends a sign while their cat is here would be on screen twice: only the one
  // holding the sign is drawn
  const carrier = world.courier
  const twice = !!carrier && carrier.look.name === world.look?.name && carrier.look.coat === world.look.coat
  if (v && v.phase !== 'gone' && world.look && !twice) {
    const frame = frameAt(anims[v.anim], visitorAnimT(v))
    out.push({
      look: { coat: world.look.coat, accessory: world.look.accessory },
      anim: v.anim,
      dir: v.dir,
      frame,
      left: v.x,
      top: init.floorY - groundY(v.anim, v.dir, frame) * k(),
      who: 'visitor'
    })
  }
  const m = world.courier
  if (m) {
    const anim: AnimName = m.phase === 'hold' ? 'idle' : 'walk'
    const frame = frameAt(anims[anim], m.t)
    out.push({
      look: { coat: m.look.coat, accessory: m.look.accessory },
      anim,
      dir: m.dir,
      frame,
      left: m.x,
      top: init.floorY - groundY(anim, m.dir, frame) * k(),
      who: 'courier'
    })
  }
  return out
}

function effectFrame(e: Effect, n: number): number {
  if (e.kind === 'sparkle') return Math.floor((e.t / e.dur) * n * 2) % n
  return Math.min(n - 1, Math.floor((e.t / e.dur) * n))
}

/**
 * Paw prints: the fresh and the dry frame, then a clean fade in four steps (the art's two
 * dithered fade frames read as noise when prints overlap).
 */
function pawLook(e: Effect): { frame: number; alpha: number } {
  const p = e.t / e.dur
  if (p < 0.3) return { frame: 0, alpha: 1 }
  if (p < 0.6) return { frame: 1, alpha: 1 }
  return { frame: 1, alpha: Math.max(0, Math.ceil((1 - (p - 0.6) / 0.4) * 4) / 4) }
}

/** Movement of rising effects is stepped (a few positions a second), like the sprites. */
function effectRise(e: Effect): number {
  const steps = e.kind === 'exclaim' ? 4 : 6
  const q = Math.floor((e.t / 1000) * steps) / steps
  if (e.kind === 'zzz') return q * init.size * 0.18
  if (e.kind === 'heart') return q * init.size * 0.15
  if (e.kind === 'exclaim') return (Math.floor(q * steps) % 2) * init.size * 0.03
  return 0
}

function headOf(who: CatDraw['who'], draws: CatDraw[]): { x: number; top: number } | null {
  const d = draws.find((x) => x.who === who)
  if (!d) return null
  const f = art.cat.animations[d.anim].frames[d.frame]!
  const [hx, hy] = f.anchors[d.dir].head
  // the ear tips sit about 20 art px above the head anchor
  return { x: d.left + hx * k(), top: d.top + (hy - 20) * k() }
}

function draw(): void {
  const dpr = window.devicePixelRatio || 1
  const W = Math.round(init.width * dpr)
  const H = Math.round(init.height * dpr)
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W
    canvas.height = H
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, init.width, init.height)
  const kk = k()
  const floor = init.floorY
  const draws = catDraws()

  // 1. paw prints on the floor
  const paw = art.effect('paw')
  for (const e of world.effects) {
    if (e.kind !== 'paw' || paw.length === 0) continue
    const f = pawLook(e)
    const s = paw[Math.min(paw.length - 1, f.frame)]!
    art.drawFx(ctx, s, e.x - (s.width * kk) / 2, floor + 1 * kk, kk * 0.8, dpr, {
      flip: e.dir === 'left',
      alpha: f.alpha
    })
  }
  // 2. items on the floor
  for (const it of world.items) {
    if (it.phase === 'carried') continue
    const s = art.item(it.item)
    if (!s) continue
    const alpha = it.phase === 'poof' ? Math.max(0, 1 - it.t / 200) : undefined
    const bottom = floor - it.y + 2 * kk
    art.drawFx(ctx, s, it.x, bottom, kk, dpr, { rot: it.rot, ...(alpha !== undefined ? { alpha } : {}) })
    if (it.item === 'mug' && it.phase === 'stand' && it.rot === 0) {
      const steam = art.fx.sprites
        .filter((x) => x.overlay === 'item-mug')
        .sort((a, b) => (a.frame ?? 0) - (b.frame ?? 0))
      const sf = steam[Math.floor(performance.now() / 500) % Math.max(1, steam.length)]
      if (sf) art.drawFx(ctx, sf, it.x, bottom, kk, dpr)
    }
  }
  // 3. cats, and what they carry in the mouth
  for (const d of draws) {
    art.drawCat(ctx, d.look, d.anim, d.dir, d.frame, d.left, d.top, init.size, dpr)
    const carried = d.who === 'home' ? world.cat.carrying : (world.visitor?.carrying?.item ?? null)
    const baked = carried === 'sock' && (d.anim === 'carry' || d.anim === 'plop') // the sock is drawn into these strips
    if (carried && !baked) {
      const f = art.cat.animations[d.anim].frames[d.frame]!
      const m = f.anchors[d.dir].mouth ?? f.anchors[d.dir].head
      const s = art.item(carried, true)
      if (s)
        art.drawFx(ctx, s, d.left + m[0] * kk - (s.width * kk) / 2, d.top + (m[1] + s.height - 5) * kk, kk, dpr, {
          flip: d.dir === 'left'
        })
    }
  }
  // 4. name tag over the visitor
  const vh = headOf('visitor', draws)
  const tagH = vh && world.look ? nameTag(world.look.name, vh.x, vh.top - 3 * kk) : 0
  // 5. effects above everything
  for (const e of world.effects) {
    if (e.kind === 'paw') continue
    const frames = art.effect(e.kind)
    if (frames.length === 0) continue
    const s = frames[effectFrame(e, frames.length)]!
    if (e.follow) {
      const h = headOf(e.follow, draws)
      if (!h) continue
      const side = e.kind === 'zzz' ? (e.follow === 'home' && world.cat.dir === 'left' ? -0.45 : 0.25) : 0
      const x = h.x + side * init.size - (s.width * kk) / 2
      const lift = e.follow === 'visitor' ? tagH + 6 * kk : 2 * kk
      art.drawFx(ctx, s, x, h.top - lift - effectRise(e), kk, dpr)
    } else {
      art.drawFx(ctx, s, e.x - (s.width * kk) / 2, floor - e.y + 1 * kk, kk, dpr)
    }
  }
  // 6. signs and their buttons
  buttons = []
  const show = (
    owner: 'courier' | 'home',
    id: string,
    at: { x: number; top: number },
    card: Omit<Board, 'cx' | 'bottom' | 'hover' | 'pop'>
  ): void => {
    const key = `${owner}:${id}`
    if (!popped.has(key)) popped.set(key, performance.now())
    const under = hoverKey()
    const drawn = drawBoard(
      ctx,
      {
        ...card,
        cx: at.x,
        bottom: at.top - 3 * kk,
        hover: under?.startsWith(owner + ':') ? under.slice(owner.length + 1) : null,
        pop: popOf(key)
      },
      init.size,
      init.width
    )
    for (const btn of drawn) buttons.push({ owner, ...btn })
  }
  const ch = headOf('courier', draws)
  const m = world.courier
  if (ch && m && m.phase === 'hold')
    show('courier', m.id, ch, {
      title: m.card.title,
      sub: `from ${m.look.name}`,
      icon: m.card.icon,
      buttons: m.card.buttons,
      message: m.card.kind === 'note'
    })
  const hh = headOf('home', draws)
  const held = world.homeSign
  if (hh && held && world.cat.mode !== 'walk') {
    const icon =
      held.id === 'reply'
        ? 'yes'
        : held.id in SIGN_TEXT || held.id === 'stretch' || held.id === 'eyes'
          ? held.id
          : 'note'
    show('home', held.id, hh, { title: held.title, sub: held.sub, icon, buttons: held.buttons })
  }
  // forget signs that are gone, so the next one pops again
  for (const key of popped.keys()) if (key !== `courier:${m?.id}` && key !== `home:${held?.id}`) popped.delete(key)
  frames++
}

/** How far a card has popped in, 0 to 1, eased. */
function popOf(key: string): number {
  const t = Math.min(1, (performance.now() - (popped.get(key) ?? 0)) / POP_MS)
  return 1 - (1 - t) ** 3
}
function popping(): boolean {
  const now = performance.now()
  return [...popped.values()].some((t) => now - t < POP_MS)
}
/** The button under the pointer, as owner:key. */
function hoverKey(): string | null {
  const c = cursor
  if (!c) return null
  const b = buttons.find((r) => c.x >= r.x && c.x < r.x + r.w && c.y >= r.y && c.y < r.y + r.h)
  if (b) lastHover = `${b.owner}:${b.key}`
  else if (buttons.length) lastHover = null
  return lastHover
}

/** The visitor's name above its head, in the same pixel style as the signs. Returns the tag height. */
function nameTag(text: string, cx: number, bottom: number): number {
  const u = Math.max(2, Math.round(init.size / 72))
  const fs = 10 * u
  ctx.font = `${fs}px ${PIXEL_FONT}`
  const w = Math.ceil(ctx.measureText(text).width) + 8 * u
  const h = fs + 2 * u
  const x = Math.round(cx - w / 2)
  const y = Math.round(bottom - h)
  ctx.fillStyle = INK
  ctx.fillRect(x, y - u, w, h + 2 * u)
  ctx.fillRect(x - u, y, w + 2 * u, h)
  ctx.fillStyle = PAPER
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = INK
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + 4 * u, y + h / 2)
  return h + 2 * u
}

/** Cheap signature of what is on screen; equal signatures skip the redraw. */
function signature(): string {
  const parts: (string | number)[] = []
  for (const d of catDraws()) parts.push(d.who, d.anim, d.dir, d.frame, Math.round(d.left))
  for (const it of world.items)
    parts.push(
      it.key,
      it.phase,
      Math.round(it.x),
      Math.round(it.y),
      it.rot,
      it.item === 'mug' ? Math.floor(performance.now() / 500) % 2 : 0
    )
  for (const e of world.effects) {
    if (e.kind === 'paw') {
      const f = pawLook(e)
      parts.push(e.id, f.frame, f.alpha)
    } else parts.push(e.id, effectFrame(e, 4), Math.round(effectRise(e)))
  }
  parts.push(world.cat.carrying ?? '', world.visitor?.carrying?.item ?? '')
  parts.push(
    world.courier?.id ?? '',
    world.courier?.phase ?? '',
    world.courier?.card.title ?? '',
    world.homeSign?.id ?? '',
    world.homeSign?.title ?? ''
  )
  parts.push(hoverKey() ?? '')
  for (const key of popped.keys()) parts.push(Math.round(popOf(key) * 10))
  return parts.join(',')
}

// ---------- hit test ----------
type Target =
  | { kind: 'home' }
  | { kind: 'visitor' }
  | { kind: 'item'; key: number }
  | { kind: 'sign'; owner: 'courier' | 'home'; key: string }
  | null

function hitTest(x: number, y: number): Target {
  const kk = k()
  const button = buttons.find((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)
  if (button) return { kind: 'sign', owner: button.owner, key: button.key }
  const draws = catDraws()
    .filter((d) => d.who !== 'courier')
    .reverse() // visitor drawn last = on top
  for (const d of draws) {
    if (x < d.left || x >= d.left + init.size || y < d.top || y >= d.top + init.size) continue
    const a = art.catAlpha(d.look.coat, d.anim, d.dir, d.frame, (x - d.left) / kk, (y - d.top) / kk)
    if (a >= HIT_ALPHA) return d.who === 'home' ? { kind: 'home' } : { kind: 'visitor' }
  }
  const iw = itemWidth(env)
  for (const it of [...world.items].reverse()) {
    if (it.phase !== 'stand' && it.phase !== 'fallen') continue
    const top = init.floorY - it.y + 2 * kk - iw
    if (x >= it.x + iw * 0.12 && x < it.x + iw * 0.88 && y >= top + iw * 0.12 && y < top + iw)
      return { kind: 'item', key: it.key }
  }
  return null
}

function updateHit(): void {
  if (!world) return
  const h = grab !== null || (cursor !== null && !paused && hitTest(cursor.x, cursor.y) !== null)
  if (h !== hit) {
    hit = h
    api.hit(h)
    document.body.style.cursor = h ? 'pointer' : 'default'
  }
}

// ---------- loop ----------
function nextDelay(): number {
  if (popping()) return 33
  if (isMoving(world)) return MOVE_MS
  let d = 60_000
  const nextFrame = (fps: number, t: number): number => {
    const per = 1000 / fps
    return per - (t % per)
  }
  if (world.cat.mode !== 'away') d = Math.min(d, nextFrame(anims[world.cat.anim].fps, world.cat.animT))
  if (world.visitor) d = Math.min(d, nextFrame(anims[world.visitor.anim].fps, world.visitor.animT))
  if (world.courier) d = Math.min(d, nextFrame(anims.idle.fps, world.courier.t))
  for (const e of world.effects) {
    if (e.kind === 'paw') d = Math.min(d, e.dur / 10 - (e.t % (e.dur / 10)))
    else if (e.kind === 'dust' || e.kind === 'sparkle') d = Math.min(d, 60)
    else d = Math.min(d, 1000 / 6 - (e.t % (1000 / 6)))
  }
  if (world.items.some((i) => i.item === 'mug' && i.phase === 'stand')) d = Math.min(d, 500 - (performance.now() % 500))
  // timers inside the cat machine (sit pause, sleep delay) also need ticks; 1 s is plenty
  d = Math.min(d, 1000)
  return Math.max(16, d)
}

function schedule(ms: number): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(tick, ms)
}

function tick(): void {
  timer = null
  if (!world) return
  const now = performance.now()
  let dt = Math.min(1000, now - last)
  last = now
  if (paused) return
  let input: WorldInput = {
    ...pending,
    cursor: cursor ? { x: cursor.x, y: init.floorY - cursor.y } : null,
    cursorMoved
  }
  pending = { ...NO_INPUT }
  cursorMoved = false
  while (dt > 0) {
    const step = Math.min(STEP_MS, dt)
    dt -= step
    const r = stepWorld(world, input, env, step)
    world = r.state
    for (const ev of r.events) api.event(ev)
    input = { ...NO_INPUT, cursor: input.cursor }
  }
  const sig = signature()
  if (sig !== lastSig) {
    lastSig = sig
    draw()
  }
  updateHit()
  schedule(nextDelay())
}

function kick(): void {
  if (!paused) schedule(0)
}

// ---------- wiring ----------
function onPointer(x: number, y: number): void {
  if (!cursor || cursor.x !== x || cursor.y !== y) {
    const now = performance.now()
    if (!cursor) cursorMoved = true
    else {
      if (now - lastMoveAt > MOVE_WINDOW_MS) moveAcc = 0
      moveAcc += Math.hypot(x - cursor.x, y - cursor.y)
      if (moveAcc >= MOVE_NOTICE_PX) {
        cursorMoved = true
        moveAcc = 0
      }
    }
    lastMoveAt = now
    cursor = { x, y }
    // a button lights up as soon as the pointer is on it
    if (buttons.length) kick()
  }
  updateHit()
}

window.addEventListener('mousemove', (e) => {
  onPointer(e.clientX, e.clientY)
  if (!grab) return
  if (!grab.dragging && Math.abs(e.clientX - grab.x) < DRAG_PX) return
  grab.dragging = true
  world = applyCommand(world, { type: 'catDrag', x: e.clientX }, env)
  kick()
})
// Windows can swallow the press when another app is in front and hand the overlay only the release
// (seen on 20 Dec 2026: sign buttons did nothing). So a release with no press counts as the click.
let pressed = false

function press(t: Target, x: number, y: number): void {
  if (!t) return
  if (t.kind === 'home') return
  if (t.kind === 'sign') pending.clickSign = { owner: t.owner, key: t.key }
  else if (t.kind === 'visitor') pending.clickVisitor = true
  else pending.clickItem = t.key
  cursor = { x, y }
  kick()
}

window.addEventListener('mouseup', (e) => {
  const lost = !pressed
  pressed = false
  if (lost && e.button === 0) {
    const t = hitTest(e.clientX, e.clientY)
    if (t?.kind === 'home') {
      pending.clickCat = true
      kick()
    } else press(t, e.clientX, e.clientY)
  }
  if (!grab) return
  // a press that never moved is the old click: a swipe
  if (!grab.dragging) pending.clickCat = true
  grab = null
  updateHit()
  kick()
})
window.addEventListener('mousedown', (e) => {
  pressed = true
  const t = hitTest(e.clientX, e.clientY)
  if (t?.kind === 'home') {
    if (e.button !== 0) return
    grab = { x: e.clientX, dragging: false }
    cursor = { x: e.clientX, y: e.clientY }
    kick()
  } else if (e.button === 0) press(t, e.clientX, e.clientY)
})
window.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  if (hitTest(e.clientX, e.clientY)?.kind === 'home') api.menu()
})

api.onCursor((p) => {
  if (p === null) {
    cursor = null
    updateHit()
    return
  }
  const was = cursor
  onPointer(p.x, p.y)
  // the cat reacts within a frame when the cursor comes close
  if (was === null || Math.hypot(p.x - was.x, p.y - was.y) > 2) {
    const c = world.cat
    if (
      c.mode !== 'away' &&
      Math.abs(p.x - (c.x + init.size / 2)) < init.size * 2.5 &&
      init.floorY - p.y < init.size * 2.5
    )
      kick()
  }
})

api.onCommand((d) => {
  world = applyCommand(world, d, env)
  if (world.look) void art.preload(art.lookPaths(world.look))
  if (world.courier) void art.preload(art.lookPaths(world.courier.look))
  kick()
})

api.onSettings((d) => {
  settings = d
  env = makeEnv()
  void art.preload(art.lookPaths(homeLook()))
  lastSig = ''
  kick()
})

api.onPaused((d) => {
  paused = d === true
  if (paused) {
    if (timer) clearTimeout(timer)
    timer = null
    hit = false
    api.hit(false)
  } else {
    last = performance.now()
    kick()
  }
})

api.onDev((cmd) => {
  if (cmd === 'shoo') pending.clickVisitor = true
  if (cmd === 'poke') pending.clickCat = true
  kick()
})

api.onInit((d) => {
  const first = !init
  const prevWidth = init?.width
  init = d
  settings = init.settings
  document.body.style.width = init.width + 'px'
  document.body.style.height = init.height + 'px'
  canvas.style.width = init.width + 'px'
  canvas.style.height = init.height + 'px'
  if (!first && env) {
    env = makeEnv()
    if (prevWidth && prevWidth !== init.width)
      world = { ...world, cat: { ...world.cat, x: Math.min(world.cat.x, Math.max(0, init.width - init.size)) } }
    lastSig = ''
    kick()
  }
  if (first) void start()
})

/** For --capture and --selftest: a plain summary of the world, read by main with executeJavaScript. */
;(window as unknown as { __strayReport: () => unknown }).__strayReport = () =>
  !world
    ? null
    : {
        cat: {
          mode: world.cat.mode,
          x: Math.round(world.cat.x),
          anim: world.cat.anim,
          dir: world.cat.dir,
          carrying: world.cat.carrying
        },
        visitor: world.visitor
          ? {
              name: world.look?.name ?? null,
              phase: world.visitor.phase,
              x: Math.round(world.visitor.x),
              carrying: world.visitor.carrying?.item ?? null,
              queue: world.visitor.queue.length
            }
          : null,
        items: world.items.map((i) => ({ item: i.item, phase: i.phase, x: Math.round(i.x), owner: i.owner })),
        effects: world.effects.map((e) => e.kind),
        frames,
        buttons,
        paused,
        hit,
        size: init.size,
        width: init.width
      }

async function start(): Promise<void> {
  const [m] = await Promise.all([loadManifests(), loadPixelFont()])
  art = new Art(m.cat, m.fx)
  anims = animTable(m.cat)
  art.onLoad = () => {
    lastSig = ''
    kick()
  }
  await art.preload([...art.lookPaths(homeLook()), ...art.fxPaths()])
  // the masks for hit tests use the 1x strips
  await art.preload(
    (Object.keys(anims) as AnimName[]).flatMap((a) => [
      art.catStrip(settings.coat, a, 'right', false),
      art.catStrip(settings.coat, a, 'left', false)
    ])
  )
  env = makeEnv()
  world = initialWorld(env)
  api.ready()
  last = performance.now()
  kick()
}
