import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CAT,
  catLeave,
  catReturn,
  initialCat,
  stepCat,
  type CatEnv,
  type CatInput,
  type CatState
} from '../src/behaviour/cat'
import { animDuration, frameAt } from '../src/core/manifest'
import { realAnims, seeded } from './helpers'

const anims = realAnims()
const NONE: CatInput = { cursor: null, cursorMoved: false, click: false }
function env(over: Partial<CatEnv> = {}): CatEnv {
  return {
    width: 1920,
    size: 144,
    anims,
    rnd: seeded(1),
    settings: { wander: true, sleepDelayMs: 90_000, mouseReact: true },
    ...over
  }
}
function run(s: CatState, e: CatEnv, ms: number, input: CatInput = NONE, dt = 50) {
  const events = []
  for (let t = 0; t < ms; t += dt) {
    const r = stepCat(s, input, e, dt)
    s = r.state
    events.push(...r.events)
  }
  return { s, events }
}

test('manifest drives frames: walk loops, swipe holds its last frame', () => {
  assert.ok(anims.walk.frameCount >= 2)
  assert.equal(frameAt(anims.walk, animDuration(anims.walk)), 0)
  assert.equal(frameAt(anims.swipe, 10 * animDuration(anims.swipe)), anims.swipe.frameCount - 1)
})

test('starts sitting, then wanders, and never walks off the screen', () => {
  const e = env()
  let s = initialCat(e)
  assert.equal(s.mode, 'sit')
  let walked = false
  for (let t = 0; t < 120_000; t += 50) {
    s = stepCat(s, NONE, e, 50).state
    if (s.mode === 'walk') walked = true
    assert.ok(s.x >= 0 && s.x <= e.width - e.size, `x=${s.x} out of bounds`)
  }
  assert.ok(walked, 'should have wandered')
})

test('direction follows the walk target (flips)', () => {
  const e = env()
  const dirs = new Set<string>()
  let s = initialCat(e)
  for (let t = 0; t < 200_000; t += 50) {
    s = stepCat(s, NONE, e, 50).state
    if (s.mode === 'walk') {
      dirs.add(s.dir)
      assert.equal(s.dir, s.targetX < s.x ? 'left' : 'right')
    }
  }
  assert.deepEqual([...dirs].sort(), ['left', 'right'])
})

test('wander off: stays put, but still grooms and glances', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true } })
  let s = initialCat(e)
  const x0 = s.x
  const modes = new Set<string>()
  for (let t = 0; t < 120_000; t += 50) {
    s = stepCat(s, NONE, e, 50).state
    modes.add(s.mode)
  }
  assert.equal(s.x, x0)
  assert.ok(!modes.has('walk') && !modes.has('nap'))
  assert.ok(modes.has('groom') && modes.has('glance'), [...modes].join())
})

test('sleeps after the delay and wakes when the mouse comes near', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 5_000, mouseReact: true } })
  let { s } = run(initialCat(e), e, 4_900)
  assert.equal(s.mode, 'sit')
  const slept = run(s, e, 300)
  s = slept.s
  assert.equal(s.mode, 'sleep')
  assert.ok(slept.events.some((v) => v.type === 'slept'))
  // far away mouse movement does not wake it
  ;({ s } = run(s, e, 1000, { cursor: { x: 0, y: 500 }, cursorMoved: true, click: false }))
  assert.equal(s.mode, 'sleep')
  const near = { cursor: { x: s.x + 72, y: 60 }, cursorMoved: true, click: false }
  const woke = run(s, e, 50, near)
  assert.equal(woke.s.mode, 'stare')
  assert.ok(woke.events.some((v) => v.type === 'woke'))
})

test('stares at a near cursor, faces it, and stops after it leaves', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true } })
  let s = initialCat(e)
  let r = stepCat(s, { cursor: { x: s.x - 50, y: 40 }, cursorMoved: true, click: false }, e, 50)
  s = r.state
  assert.equal(s.mode, 'stare')
  assert.equal(s.dir, 'left')
  r = stepCat(s, { cursor: { x: s.x + 200, y: 40 }, cursorMoved: true, click: false }, e, 50)
  assert.equal(r.state.dir, 'right')
  const { s: after } = run(r.state, e, CAT.stareLingerMs + 200, {
    cursor: { x: 0, y: 900 },
    cursorMoved: false,
    click: false
  })
  assert.equal(after.mode, 'sit')
})

test('mouse reaction off: ignores the cursor and clicks', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: false } })
  const s = initialCat(e)
  const r = stepCat(s, { cursor: { x: s.x + 70, y: 40 }, cursorMoved: true, click: true }, e, 50)
  assert.equal(r.state.mode, 'sit')
})

test('click swipes toward the cursor, then sits again', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true } })
  let s = initialCat(e)
  const r = stepCat(s, { cursor: { x: s.x + 140, y: 40 }, cursorMoved: false, click: true }, e, 50)
  s = r.state
  assert.equal(s.mode, 'swipe')
  assert.equal(s.dir, 'right')
  assert.ok(r.events.some((v) => v.type === 'swiped'))
  const after = run(s, e, animDuration(anims.swipe) + 100).s
  assert.equal(after.mode, 'sit')
})

test('leave walks off the nearer edge; return brings loot and drops it', () => {
  const e = env()
  let s = { ...initialCat(e), x: 100 }
  s = catLeave(s, e)
  assert.equal(s.mode, 'leave')
  let r = run(s, e, 10_000)
  assert.equal(r.s.mode, 'away')
  const exited = r.events.find((v) => v.type === 'exited')
  assert.deepEqual(exited, { type: 'exited', side: 'left' })
  s = catReturn(r.s, e, 'coin', 'left')
  assert.equal(s.x, -e.size)
  assert.equal(s.dir, 'right')
  r = run(s, e, 10_000)
  const dropped = r.events.find((v) => v.type === 'dropped')
  assert.ok(dropped && dropped.type === 'dropped' && dropped.item === 'coin')
  assert.equal(r.s.carrying, null)
  assert.ok(r.s.x >= 0)
})

test('a sock comes home with the carry pose and a plop, then a nap (when the art has the sock)', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true }, bakedSock: true })
  let s: CatState = { ...initialCat(e), mode: 'away' }
  s = catReturn(s, e, 'sock', 'right')
  assert.equal(s.anim, 'carry')
  const seen = new Set<string>()
  for (let t = 0; t < 8000; t += 50) {
    s = stepCat(s, NONE, e, 50).state
    seen.add(s.mode)
  }
  assert.ok(seen.has('plop') && seen.has('rest'))
})

test('default: a sock is carried like any item (walk strip plus item sprite), no plop', () => {
  const e = env({ settings: { wander: false, sleepDelayMs: 1e9, mouseReact: true } })
  let s: CatState = { ...initialCat(e), mode: 'away' }
  s = catReturn(s, e, 'sock', 'right')
  assert.equal(s.anim, 'walk')
  const seen = new Set<string>()
  for (let t = 0; t < 8000; t += 50) {
    s = stepCat(s, NONE, e, 50).state
    seen.add(s.mode)
  }
  assert.ok(seen.has('drop') && !seen.has('plop'))
})

test('deterministic with the same random seed', () => {
  const a = run(initialCat(env({ rnd: seeded(7) })), env({ rnd: seeded(7) }), 60_000).s
  const b = run(initialCat(env({ rnd: seeded(7) })), env({ rnd: seeded(7) }), 60_000).s
  assert.deepEqual(a, b)
})

test('screen shrink keeps the cat on screen', () => {
  const e = env()
  const s = { ...initialCat(e), x: 1700 }
  const r = stepCat(s, NONE, { ...e, width: 800 }, 50)
  assert.ok(r.state.x <= 800 - 144)
})
