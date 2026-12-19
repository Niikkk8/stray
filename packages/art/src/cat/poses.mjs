// Poses: every frame is 96 x 96, built facing right (the build relights it for facing left).
import { chain, capsule, ellipse, union } from '../engine/shapes.mjs'
import * as C from './anatomy.mjs'

const G = C.GROUND,
  PI = Math.PI

// ------------------------------------------------------------------------------- walk
// Lateral sequence walk: near hind, near front, far hind, far front, a quarter cycle apart.
// Stance takes 60% of the cycle: the paw is planted and slides back under the body; in the swing it
// lifts, curls its toes and reaches forward again.
function legAt(phase, neutral, stride, lift) {
  const duty = 0.6
  if (phase < duty) {
    const u = phase / duty
    return { p: [neutral + stride / 2 - stride * u, G], heel: u > 0.7 ? (u - 0.7) / 0.3 : 0, curl: 0 }
  }
  const u = (phase - duty) / (1 - duty)
  return {
    p: [neutral - stride / 2 + stride * (0.5 - 0.5 * Math.cos(PI * u)), G - lift * Math.sin(PI * u)],
    heel: 0.6 * (1 - u),
    curl: Math.sin(PI * Math.min(1, u * 1.3))
  }
}
const BOB = [0, 1, 1, 0, 0, 1, 1, 0] // body drops as each front paw takes weight
const TAILSWAY = [0, -1, -2, -1, 0, 1, 2, 1] // tail swings against the head bob
export function walkFrame(f, extra = {}) {
  const ph = f / 8,
    frac = (o) => (ph + o) % 1
  const bob = BOB[f],
    hip = [32, 59 + bob],
    sho = [59, 58 + bob]
  const nh = legAt(frac(0), 33, 17, 6),
    nf = legAt(frac(0.75), 63, 17, 7),
    fh = legAt(frac(0.5), 37, 17, 5),
    ff = legAt(frac(0.25), 67, 17, 6)
  const swingF = (nf.p[0] - 63) / 17 // -0.5 back .. +0.5 forward
  const headBob = -BOB[(f + 2) % 8]
  const sw = TAILSWAY[f]
  const tailPts = [
    [21, 56 + bob, 3.6],
    [15, 50 + bob, 3.3],
    [12.5 + sw * 0.3, 42 + bob, 3.1],
    [13.5 + sw * 0.7, 34, 2.9],
    [17 + sw, 28.5, 2.6],
    [20.5 + sw, 26.6, 2.3]
  ]
  return C.sideCat({
    hip,
    sho,
    head: [70, 41 + bob + headBob],
    blade: [sho[0] - 3 - swingF * 6, sho[1] - 9.6 + Math.abs(swingF) * 2],
    legs: { nh, nf, fh, ff },
    tail: C.tail(tailPts),
    phase: f,
    ...extra
  })
}

// ------------------------------------------------------------------------------- sit (front)
const sitTail = (flick = 0, cx = 47.5) =>
  C.tail(
    [
      [cx + 18.6, 78.4, 3.6],
      [cx + 24.6, 79.4, 3.4],
      [cx + 28.4, 82.6, 3.2],
      [cx + 27.4, 86.2, 3],
      [cx + 22, 87.2, 2.9],
      [cx + 16.6, 86.8, 2.8],
      [cx + 13 - flick, 85 - flick * 2.4, 2.6],
      [cx + 11.8 - flick * 2, 81.8 - flick * 5, 2.4]
    ],
    { tip: 3.6 }
  )
export function sit({ breath = 0, eye = 'open', ears = 'up', flick = 0, headDy = 0, ...rest } = {}) {
  return C.sitCat({ breath, eye, ears, headDy, tail: sitTail(flick), ...rest })
}

// ------------------------------------------------------------------------------- items
// Sock hanging from the mouth (mx, my), swinging by sw px; or lying on the ground at (x, G).
function sockHang(mx, my, sw = 0) {
  return [
    {
      s: chain([
        [mx - 0.6, my + 3, 2.8],
        [mx - 1 + sw * 0.5, my + 9, 2.7],
        [mx - 1.4 + sw, my + 13, 2.8],
        [mx + 3 + sw, my + 15.4, 2.6]
      ]),
      mat: 'sock',
      round: 2.4,
      part: 'sock',
      region: (x, y) => ((y > my + 13.4 && x > mx + 1.6 + sw) || Math.abs(y - (my + 8.4)) < 0.8 ? 'knit' : null)
    },
    { s: capsule(mx - 1.6, my + 0.6, mx + 0.6, my + 2.4, 2.8, 2.8), mat: 'knit', round: 2, part: 'cuff' }
  ]
}
function sockFlat(x) {
  return [
    {
      s: chain([
        [x, G - 2.6, 2.6],
        [x + 8, G - 2.6, 2.6],
        [x + 12, G - 3.2, 2.8]
      ]),
      mat: 'sock',
      round: 2.2,
      part: 'sock',
      region: (px) => (px < x + 2.4 || px > x + 11 || Math.abs(px - (x + 6)) < 0.8 ? 'knit' : null)
    }
  ]
}

// ------------------------------------------------------------------------------- carry, plop
const CARRY_SWAY = [0, -1, -1, 0, 1, 1, 0, 0]
export function carryFrame(f) {
  const fr = walkFrame(f)
  const [mx, my] = fr.anchors.mouth
  const sock = sockHang(mx, my, CARRY_SWAY[f])
  return { ...fr, parts: [...fr.parts, ...sock], details: fr.details.filter((d) => !d.mouthLine) }
}
const stand = (dx = 0) => ({
  nh: { p: [34 + dx, G] },
  nf: { p: [62 + dx, G] },
  fh: { p: [39 + dx, G] },
  ff: { p: [67 + dx, G] }
})
const restTail = (dy = 0) =>
  C.tail([
    [21, 56 + dy, 3.6],
    [14, 52 + dy, 3.3],
    [10, 45 + dy, 3.1],
    [10, 37 + dy, 2.9],
    [12.6, 31 + dy, 2.6],
    [16, 28.6 + dy, 2.3]
  ])
export function plop(step) {
  if (step === 0) {
    const fr = C.sideCat({ hip: [32, 59], sho: [59, 60], head: [71, 46], legs: stand(), tail: restTail(), eye: 'half' })
    const [mx, my] = fr.anchors.mouth
    return { ...fr, parts: [...fr.parts, ...sockHang(mx, my, 1)] }
  }
  if (step === 1) {
    // sock dropped, hips sinking, front still up
    const fr = C.sideCat({
      hip: [33, 65],
      sho: [59, 61],
      head: [70, 44],
      legs: { nh: { p: [40, G], heel: 1 }, fh: { p: [44, G], heel: 1 }, nf: { p: [62, G] }, ff: { p: [66, G] } },
      tail: restTail(4),
      eye: 'half'
    })
    return { ...fr, parts: [...sockFlat(76), ...fr.parts] }
  }
  // flopped down into a loaf beside the sock, head up, eyes squeezed shut, pleased
  const fr = bigLoaf(C.sleepCat({ breath: 0.4, Hx: 66, Hy: 62.6, eye: 'happy' }), 1.08, 40)
  return { ...fr, parts: [...sockFlat(77), ...fr.parts] }
}

// ------------------------------------------------------------------------------- shoo
export function shoo(step) {
  if (step === 0)
    // freeze: crouched, ears back but up, eyes wide, tail fluffed straight up
    return C.sideCat({
      hip: [31, 61],
      sho: [59, 62],
      head: [70, 46],
      legs: stand(-1),
      ears: 'back',
      eye: 'wide',
      puff: 0.4,
      tail: C.tail(
        [
          [21, 57, 3.8],
          [17, 50, 3.8],
          [16, 42, 3.6],
          [17, 33, 3.4],
          [18, 27, 3]
        ],
        { puff: 1.6 }
      )
    })
  if (step === 1)
    // arch: spine pulled up into a tall sharp peak, legs stiff and straight, head low, ears pinned, hiss
    return C.sideCat({
      hip: [34, 51],
      sho: [60, 52],
      head: [73, 52],
      arch: 1.2,
      puff: 0.8,
      apex: [
        [33, 45, 7.6],
        [46, 29.6, 6.2],
        [59, 44, 7.6]
      ],
      legs: { nh: { p: [31, G] }, fh: { p: [36, G] }, nf: { p: [62, G] }, ff: { p: [66, G] } },
      ears: 'pinned',
      eye: 'wide',
      mouth: 'open',
      tail: C.tail(
        [
          [25, 44, 3.6],
          [21, 36, 3.6],
          [20, 27, 3.4],
          [21.6, 19, 3.2],
          [24.6, 13.4, 2.8]
        ],
        { puff: 2.4 }
      )
    })
  // bolt: stretched out, front paws reaching, hind legs pushing off, tail streaming
  return C.sideCat({
    hip: [28, 60],
    sho: [60, 58],
    head: [72, 47],
    ears: 'back',
    eye: 'wide',
    legs: {
      nh: { p: [14, G - 1], heel: 1 },
      fh: { p: [20, G - 4], heel: 1, curl: 0.6 },
      nf: { p: [80, G - 2], curl: 0.3 },
      ff: { p: [74, G - 6], curl: 0.8 }
    },
    tail: C.tail(
      [
        [19, 56, 3.4],
        [13.4, 52.4, 3.1],
        [9.6, 50, 2.8],
        [7.6, 48.6, 2.5]
      ],
      { puff: 0.6, tip: 3.5 }
    )
  })
}

// ------------------------------------------------------------------------------- swipe
// The cat's left front paw (screen right) comes up, claws out, swipes across and returns.
export function swipe(step) {
  const cx = 47.5,
    sh = [cx + 7.4, 66]
  const at = [
    [cx + 12, 60],
    [cx + 15.4, 47],
    [cx + 25, 57],
    [cx + 7, 79]
  ][step]
  const claws = step === 1 || step === 2
  const arm = capsule(sh[0], sh[1], at[0], at[1] + 3, 4.8, 4)
  const paw = ellipse(at[0], at[1], 5.2, 4.8)
  const parts = [
    { s: union(arm, paw), mat: 'coat', round: 3.6, region: (x, y) => (paw.d(x, y) < 0.4 ? 'paw' : null), part: 'arm' }
  ]
  const details = [C.pads(at[0] - 3.5, at[1] - 2.4)]
  if (claws) details.push(C.claws(at[0] - 4, at[1] - 7))
  if (step === 2) parts.push({ s: C.smear(at[0] + 2, at[1] + 2), mat: 'smear', flat: 1, line: false, part: 'smear' })
  // playful smirk: one eye narrowed, one corner of the mouth up, brows lifted on the wind-up
  return C.sitCat({
    cx,
    raised: true,
    eye: step === 0 ? 'wide' : 'open',
    eyeR: step === 0 ? 'wide' : 'half',
    mouth: step === 0 ? 'closed' : 'smirk',
    brows: step === 0,
    ears: step === 1 || step === 2 ? 'twitch' : 'up',
    tail: sitTail(step === 2 ? 1 : 0),
    over: parts,
    details
  })
}

// ------------------------------------------------------------------------------- sleep
// The loaf is drawn a little larger than the rig so it fills the frame like the standing poses.
function bigLoaf(fr, k = 1.12, px = 44) {
  const big = C.scaleRig(fr, k, px, C.GROUND)
  const sc = ([x, y]) => [Math.round(px + (x - px) * k), Math.round(C.GROUND + (y - C.GROUND) * k)]
  return {
    ...big,
    anchors: Object.fromEntries(Object.entries(fr.anchors).map(([n, p]) => [n, sc(p)])),
    head: { ...fr.head, x: px + (fr.head.x - px) * k, y: C.GROUND + (fr.head.y - C.GROUND) * k, k: fr.head.k * k }
  }
}
export function sleep(step) {
  return bigLoaf(C.sleepCat({ breath: [0, 0.7, 1.2][step] }))
}
