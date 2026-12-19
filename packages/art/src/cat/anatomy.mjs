// The cat rig: every body part is a shape placed by the pose, every face feature is a hand-drawn
// text grid. Model space is 96 x 96, the cat faces right, light from the top left, ground row 88.
import { ellipse, circle, capsule, chain, poly, blend, union, cut, rotate, ik } from '../engine/shapes.mjs'
import { grid } from '../engine/grid.mjs'

export const GROUND = 88
const PI = Math.PI
const rad = (deg) => (deg * PI) / 180

// ------------------------------------------------------------------------------- detail keys
// Tone-aware keys: the function gets (tone, key, mat) of the pixel underneath.
const onFur = (lightKey, coatKey) => (t, k, m) => (m === 'light' ? lightKey : coatKey)
export const KEYS = {
  L: 'coat:0', // lid and lash line
  l: onFur('light:1', 'coat:1'), // soft line: mouth, toe splits on fur
  b: 'lid:1', // lower lid, lighter than the fur
  1: 'iris:1',
  2: 'iris:2',
  3: 'iris:3',
  4: 'iris:4',
  k: 'eye:k',
  h: 'eye:h',
  A: 'pink:5',
  B: 'pink:4',
  C: 'pink:3',
  D: 'pink:2',
  E: 'pink:1',
  F: 'pink:0',
  m: 'mouth:0',
  f: 'fang:1',
  w: 'whisker:1',
  u: (t, k, m) => (m === 'light' ? `light:${Math.min(5, t + 1)}` : `coat:${Math.min(5, t + 1)}`), // one tone up
  d: (t, k, m) => (m === 'light' ? `light:${Math.max(1, t - 1)}` : `coat:${Math.max(1, t - 1)}`), // one tone down
  W: (t, k, m) => (m === 'light' ? 'light:5' : 'light:4'), // ear fluff, chest tuft strands
  V: 'light:3',
  v: 'light:2',
  n: (t, k, m) => (m === 'light' ? 'light:0' : `coat:${t >= 3 ? 0 : 5}`), // mouth line
  c: 'cuff:5', // claw
  _: '_'
}
// Scale a rig piece (parts and details) about (px, py): shapes, regions and stripes are sampled
// in the unscaled space, details keep their pixels and only move.
export function scaleRig(r, k, px, py) {
  const f = (fn) => fn && ((x, y) => fn(px + (x - px) / k, py + (y - py) / k))
  const parts = r.parts.map(
    (p) =>
      p && {
        ...p,
        s: {
          d: (x, y) => p.s.d(px + (x - px) / k, py + (y - py) / k) * k,
          box: [
            px + (p.s.box[0] - px) * k,
            py + (p.s.box[1] - py) * k,
            px + (p.s.box[2] - px) * k,
            py + (p.s.box[3] - py) * k
          ]
        },
        region: f(p.region),
        stripe: f(p.stripe),
        round: (p.round ?? 4) * k
      }
  )
  const mv = ([x, y]) => [px + (x - px) * k, py + (y - py) * k]
  const details = r.details.map(
    (d) =>
      d && {
        ...d,
        x: Math.round(px + (d.x + d.g[0].length / 2 - px) * k - d.g[0].length / 2),
        y: Math.round(py + (d.y + d.g.length / 2 - py) * k - d.g.length / 2)
      }
  )
  const out = { ...r, parts, details }
  for (const key of ['mouth', 'top', 'neck']) if (r[key]) out[key] = mv(r[key])
  return out
}
const det = (g, x, y, extra = {}) => ({ g, x: Math.round(x), y: Math.round(y), map: KEYS, ...extra })

// ------------------------------------------------------------------------------- eyes
// Front eyes 8 x 7, side eyes 6 x 6. Each has a lid line, a 4-tone iris, a pupil, a lighter
// lower lid and two glints (kept on the lit side when the frame is relit).
const EYE_S = {
  open: {
    g: grid(`
.LLLL.
L11kkL
L12kk1
.23kk2
.L344L
..bbb.`),
    glints: [
      [2, 1, 'eye:h'],
      [2, 2, 'eye:h']
    ]
  },
  wide: {
    g: grid(`
.LLLL.
L1kkkL
L2kkkk
.2kkk3
.L3kkL
..bbb.`),
    glints: [
      [2, 1, 'eye:h'],
      [4, 3, 'iris:4']
    ]
  },
  half: {
    g: grid(`
......
.LLLL.
LddddL
.2kk2L
.L344L
..bbb.`),
    glints: [[2, 3, 'eye:h']]
  },
  closed: {
    g: grid(`
......
......
......
.LLLL.
LL..L.
......`)
  },
  happy: {
    g: grid(`
......
......
.LLLL.
L....L
......
......`)
  }
}
const eyeSide = (state, x, y) => {
  const e = EYE_S[state]
  return det(e.g, x, y, { glints: e.glints })
}

// ------------------------------------------------------------------------------- stripes
// A stripe set is a list of short tapered strokes; a pixel is striped when it falls inside one.
const strokes = (list) => {
  const s = list.map(([ax, ay, bx, by, ra, rb]) => capsule(ax, ay, bx, by, ra, rb ?? ra * 0.6))
  return (x, y) => s.some((q) => q.d(x, y) < 0)
}

// Rings around a chain (tail), every `step` px of length, `w` px wide, plus a dark tip.
function rings(pts, step, w, tip) {
  const segs = []
  let acc = 0
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1],
      [bx, by] = pts[i]
    const L = Math.hypot(bx - ax, by - ay)
    segs.push({ ax, ay, bx, by, L, s0: acc })
    acc += L
  }
  const total = acc
  return (x, y) => {
    let best = Infinity,
      sAt = 0
    for (const g of segs) {
      const t = Math.max(0, Math.min(1, ((x - g.ax) * (g.bx - g.ax) + (y - g.ay) * (g.by - g.ay)) / (g.L * g.L)))
      const d = Math.hypot(x - g.ax - (g.bx - g.ax) * t, y - g.ay - (g.by - g.ay) * t)
      if (d < best) {
        best = d
        sAt = g.s0 + t * g.L
      }
    }
    const fromTip = total - sAt
    if (fromTip < tip) return true
    return sAt > step * 0.6 && (sAt + fromTip * 0.0) % step < w
  }
}

// ------------------------------------------------------------------------------- side head
// (hx, hy) is the centre of the skull. ears: up | back | flat | twitch. mouth: closed | open | sock.
function headSide(hx, hy, { ears = 'up', eye = 'open', mouth = 'closed', puff = 0, far = true } = {}) {
  const cranium = ellipse(hx - 0.6, hy - 0.6, 10.4, 9.8)
  const jowl = ellipse(hx + 0.2, hy + 4.8, 10 + puff, 6.8)
  const bridge = capsule(hx + 4.2, hy - 5.6, hx + 11.2, hy + 0.8, 4, 2.4)
  const nose = circle(hx + 11.8, hy + 2.2, 2)
  const muzzle = ellipse(hx + 8.8, hy + 4.6, 4.4, 3.6)
  let chin = ellipse(hx + 7.6, hy + 8, 3.8, 2.3)
  const tufts = union(
    poly(
      [
        [hx - 7.4, hy + 7],
        [hx - 10.6, hy + 11.4 + puff],
        [hx - 4, hy + 10]
      ],
      0.6
    ),
    poly(
      [
        [hx - 3.4, hy + 9.6],
        [hx - 4.4, hy + 13 + puff],
        [hx + 0.6, hy + 10.8]
      ],
      0.6
    )
  )
  let shape = union(blend(2.6, cranium, jowl, bridge, nose, muzzle, chin), tufts)
  const parts = [],
    details = []
  if (mouth === 'open') {
    // hiss: lower jaw drops, the mouth opens as a wedge with fangs
    shape = cut(
      shape,
      poly([
        [hx + 16, hy + 3.4],
        [hx + 5.6, hy + 6.2],
        [hx + 16, hy + 12]
      ])
    )
    chin = rotate(ellipse(hx + 8.6, hy + 8.4, 5.2, 2.3), rad(24), hx + 4, hy + 6.5)
    shape = union(shape, chin)
    parts.push({
      s: poly(
        [
          [hx + 6, hy + 6.4],
          [hx + 12.4, hy + 5],
          [hx + 12, hy + 10.6]
        ],
        0.6
      ),
      mat: 'pink',
      flat: 1,
      line: false
    })
  }
  const ear = (pts, rot, piv) => rotate(poly(pts, 1.1), rot, piv[0], piv[1])
  const earRot = { up: 0, twitch: rad(-14), back: rad(-38), flat: rad(-62), pinned: 0 }[ears]
  const nearPts = [
    [hx - 7.6, hy - 5.4],
    [hx - 4.4, hy - 17.8],
    [hx + 1.8, hy - 8.8]
  ]
  const farPts = [
    [hx - 1.2, hy - 7.8],
    [hx + 3, hy - 17.4],
    [hx + 7, hy - 5.8]
  ]
  const nearPiv = [hx - 3, hy - 7],
    farPiv = [hx + 3, hy - 7]
  // pinned: flattened against the skull, flat triangles pointing sideways and back
  const pinned = ears === 'pinned'
  const nearEar = pinned
    ? poly(
        [
          [hx + 2.6, hy - 10.4],
          [hx - 14.4, hy - 9.6],
          [hx - 1.6, hy - 5.8]
        ],
        1
      )
    : ear(nearPts, earRot, nearPiv)
  const farEar = pinned
    ? poly(
        [
          [hx + 6.4, hy - 9.6],
          [hx - 7.4, hy - 13.4],
          [hx + 2, hy - 7]
        ],
        1
      )
    : ear(farPts, earRot * 0.8, farPiv)
  const nearInner = pinned
    ? poly(
        [
          [hx - 9, hy - 8.8],
          [hx - 3, hy - 9.4],
          [hx - 3.6, hy - 8.2]
        ],
        0.3
      )
    : ear(
        [
          [hx - 3.4, hy - 14.4],
          [hx + 0.4, hy - 9.4],
          [hx - 2.6, hy - 9.2]
        ],
        earRot,
        nearPiv
      )
  const light = (x, y) =>
    ellipse(hx + 10.6, hy + 5.4, 3.2, 2.2).d(x, y) < 0 ||
    ellipse(hx + 7.8, hy + 8.8, 3.4, 1.6).d(x, y) < 0 ||
    (mouth === 'open' && y > hy + 6 && x > hx + 5)
  const stripe = strokes([
    [hx + 0.5, hy - 9.4, hx - 1.4, hy - 4.6, 0.85],
    [hx + 3.6, hy - 9.4, hx + 2.6, hy - 5.6, 0.75],
    [hx - 3, hy - 8.2, hx - 5.6, hy - 4, 0.8],
    [hx + 2.2, hy + 1.6, hx - 6.2, hy + 1.2, 0.7, 0.4],
    [hx + 2, hy + 4.4, hx - 5, hy + 5, 0.7, 0.4]
  ])
  if (far)
    parts.push({
      s: farEar,
      mat: 'coat',
      round: 2.4,
      shift: -1,
      region: (x, y) =>
        (pinned
          ? poly(
              [
                [hx - 4.6, hy - 11.6],
                [hx + 2.4, hy - 10.4],
                [hx + 1, hy - 9.6]
              ],
              0.4
            )
          : ear(
              [
                [hx + 2.8, hy - 14.6],
                [hx + 5.4, hy - 7.4],
                [hx + 3, hy - 7.6]
              ],
              earRot * 0.8,
              farPiv
            )
        ).d(x, y) < 0
          ? 'pink'
          : null,
      part: 'farEar'
    })
  parts.push({
    s: shape,
    mat: 'coat',
    round: 7,
    rim: true,
    region: light,
    stripe,
    group: 'head',
    part: 'head',
    shine: true,
    noInner: true
  })
  parts.push({
    s: nearEar,
    mat: 'coat',
    round: 2.6,
    group: 'head',
    region: (x, y) => (nearInner.d(x, y) < 0 ? 'pink' : null),
    part: 'nearEar'
  })
  // face
  details.push(eyeSide(eye, hx + 2.2, hy - 3.6))
  details.push(
    det(
      grid(`
.u.
.CD
DE.`),
      hx + 10.8,
      hy + 0.4
    )
  ) // nose leather and its glint
  if (mouth === 'closed' || mouth === 'sock')
    details.push(
      det(
        grid(`
...l
.ll.
l...`),
        hx + 8.2,
        hy + 4
      )
    )
  if (mouth === 'open')
    details.push(
      det(
        grid(`
...f.
..m..
.mm..
..ff.`),
        hx + 8.4,
        hy + 4.4
      )
    )
  details.push(
    det(
      grid(`
uu..
.u..`),
      hx + 6.4,
      hy - 6.6
    )
  ) // brow catch light
  details.push(
    det(
      grid(`
.WW
WW.
W..`),
      Math.round(hx - 4.6 + (ears === 'up' ? 0 : -1)),
      Math.round(hy - 10.6),
      { onlyOn: true, ...(pinned ? { g: grid('.') } : {}) }
    )
  ) // ear fluff
  details.push(
    det(
      grid(`
v.v`),
      hx + 7.8,
      hy + 3.4,
      { onlyOn: true }
    )
  ) // whisker roots
  return { parts, details, mouth: [hx + 12, hy + 7.5], top: [hx - 1, hy - 12], neck: [hx - 3, hy + 9] }
}

// ------------------------------------------------------------------------------- legs
// Front leg: shoulder S to paw P (P on the ground line, the paw bottom). curl 0..1 lifts the toes.
function frontLeg([sx, sy], [px, py], { curl = 0, shift = 0, far = false } = {}) {
  const wx = px - 1 + curl * 2.5,
    wy = py - 4.4 + curl * 0.8
  const [ex, ey] = ik([sx, sy], [wx, wy], 12.4, 11.4, 1)
  const pawA = curl * 0.9
  const paw = rotate(ellipse(px + 1.2, py - 2.3, 4, 2.4), pawA, wx, wy)
  const s = blend(1.6, capsule(sx, sy, ex, ey, 5.4, 3.6), capsule(ex, ey, wx, wy, 3.6, 3), paw)
  const parts = [
    {
      s,
      mat: 'coat',
      round: 3.6,
      shift,
      region: (x, y) => (paw.d(x, y) < 0.6 ? 'paw' : null),
      stripe: strokes([
        [ex - 3, ey + 2, ex + 3.6, ey + 2.6, 0.8, 0.6],
        [ex - 3, ey + 6.6, ex + 3, ey + 7, 0.7, 0.5]
      ]),
      part: far ? 'farFront' : 'nearFront'
    }
  ]
  const details = []
  if (!far && curl < 0.3) details.push(det(grid(`l.l`), px + 1, py - 3))
  if (!far && curl >= 0.3) details.push(det(grid(`CD`), px - 0.5 + curl, py - 2.6 - curl * 1.2))
  return { parts, details, paw: [px + 1.4, py - 2.4], elbow: [ex, ey] }
}
// Hind leg: hip H to paw P. heel 0..1 raises the hock (push-off), curl lifts the toes in the swing.
function hindLeg([hx, hy], [px, py], { heel = 0, curl = 0, shift = 0, far = false } = {}) {
  const kx = px - 4.2 + heel * 2.4 + curl * 1.6,
    ky = py - 10.4 + heel * 2.6 + curl * 2.6 // hock
  const [nx, ny] = ik([hx, hy], [kx, ky], 12.4, 11.6, -1) // knee forward
  const paw = rotate(ellipse(px + 1, py - 2.3, 4, 2.3), curl * 0.8 + heel * 0.35, px - 1, py - 2.4)
  const thigh = ellipse((hx + nx) / 2 - 0.6, (hy + ny) / 2, 8.4, 6, Math.atan2(ny - hy, nx - hx))
  const s = blend(
    1.8,
    thigh,
    capsule(hx, hy, nx, ny, 6, 3.8),
    capsule(nx, ny, kx, ky, 3.6, 2.5),
    capsule(kx, ky, px - 0.6, py - 2.6, 2.5, 2.6),
    paw
  )
  const parts = [
    {
      s,
      mat: 'coat',
      round: 4.5,
      shift,
      rim: !far,
      region: (x, y) => (paw.d(x, y) < 0.6 ? 'paw' : null),
      stripe: strokes([
        [nx - 1, ny - 3, nx + 4, ny + 2, 0.8, 0.5],
        [kx - 2, ky - 4.4, kx + 3.4, ky - 2.4, 0.7, 0.5],
        [hx - 4, hy + 1, hx + 1, hy + 6, 0.8, 0.5]
      ]),
      part: far ? 'farHind' : 'nearHind'
    }
  ]
  const details = []
  if (!far && curl < 0.3) details.push(det(grid(`l.l`), px + 1, py - 3))
  if (!far && curl >= 0.3) details.push(det(grid(`DC`), px - 2, py - 2.4))
  return { parts, details, paw: [px + 1.2, py - 2.4] }
}

// ------------------------------------------------------------------------------- tail
export function tail(pts, { shift = 0, puff = 0, tip = 4.5 } = {}) {
  const p = pts.map(([x, y, r]) => [x, y, r + puff])
  return {
    s: chain(p),
    mat: 'coat',
    round: 2.6 + puff * 0.5,
    shift,
    rim: true,
    stripe: rings(p, 6.2, 2.1, tip),
    part: 'tail',
    bias: 0.04
  }
}

// ------------------------------------------------------------------------------- side body
// Standing or walking, profile facing right.
// o.hip, o.sho: hip and shoulder joint centres. o.legs: paw targets and flags for nh, nf, fh, ff.
export function sideCat(o) {
  const [hx, hy] = o.hip,
    [sx, sy] = o.sho,
    arch = o.arch ?? 0,
    puff = o.puff ?? 0
  const [Hx, Hy] = o.head
  const midx = (hx + sx) / 2,
    midy = (hy + sy) / 2
  const torso = blend(
    8,
    ellipse(hx + 0.5, hy + 1, 11.4 + puff, 11.6 + puff), // haunch
    ellipse(midx, midy + 1.6 - arch * 9, 16 + puff, 10.2 + puff + arch * 2, Math.atan2(sy - hy, sx - hx)), // belly and back
    ellipse(sx + 1, sy + 2, 9.6 + puff, 11.4 + puff), // chest
    capsule(sx + 3, sy - 2, Hx - 4, Hy + 5, 7.4 + puff, 6), // neck
    o.blade ? ellipse(o.blade[0], o.blade[1], 5.4, 4, rad(-20)) : null, // shoulder blade rolling over the top line
    o.apex ? chain(o.apex) : null // spine of a hard arch: points [x, y, r]
  )
  const chestBib = (x, y) => ellipse(sx + 9.6, sy - 1, 3.4, 10, rad(-22)).d(x, y) + 0.6 * Math.sin(y * 1.9) < 0
  const stripe = strokes([
    [hx - 6.4, hy - 6, hx - 9.6, hy + 2, 0.8, 0.4],
    [hx - 0.4, hy - 10, hx - 2.2, hy - 1, 0.9, 0.4],
    [hx + 5.6, hy - 10.6 - arch * 7, hx + 4.2, hy - 1.6 - arch * 4, 0.9, 0.4],
    [midx + 1.6, midy - 10.4 - arch * 9, midx + 0.4, midy - 2 - arch * 6, 0.9, 0.4],
    [midx + 7.4, midy - 10.2 - arch * 7, midx + 6.8, midy - 3.6 - arch * 4, 0.8, 0.4]
  ])
  const head = scaleRig(headSide(Hx, Hy, { ears: o.ears, eye: o.eye, mouth: o.mouth, puff }), 1.14, Hx, Hy)
  const L = o.legs
  const fh = hindLeg([hx + 3, hy + 1], L.fh.p, { ...L.fh, shift: -1, far: true })
  const ff = frontLeg([sx + 2.4, sy + 1], L.ff.p, { ...L.ff, shift: -1, far: true })
  const nh = hindLeg([hx, hy + 1], L.nh.p, L.nh)
  const nf = frontLeg([sx, sy + 1], L.nf.p, L.nf)
  const parts = [
    ...(o.under ?? []),
    ...fh.parts,
    ...ff.parts,
    o.tailFront ? null : o.tail,
    {
      s: torso,
      mat: 'coat',
      round: 12,
      rim: true,
      region: (x, y) => (chestBib(x, y) ? 'light' : null),
      stripe,
      part: 'torso',
      group: 'body',
      shine: true
    },
    ...nh.parts.map((p) => ({ ...p, group: 'body' })),
    ...nf.parts,
    o.tailFront ? o.tail : null,
    ...(o.preHead ?? []),
    ...head.parts,
    ...(o.over ?? [])
  ]
  const details = [...fh.details, ...ff.details, ...nh.details, ...nf.details, ...head.details, ...(o.details ?? [])]
  return {
    parts,
    details,
    anchors: {
      head: [Math.round(Hx), Math.round(Hy - 10)],
      neck: [Math.round(Hx - 3), Math.round(Hy + 9)],
      mouth: head.mouth.map(Math.round),
      ground: [Math.round(midx), GROUND]
    },
    head: { kind: 'side', x: Hx, y: Hy, k: 1.14 },
    phase: o.phase
  }
}

// ------------------------------------------------------------------------------- front head
// A round, slightly wide head with big eyes set just below the midline, a small
// pink nose, a small 'w' mouth, short cheek fluff as clean steps, big ears at 10 and 2 o'clock.
// (cx, cy) is the centre of the head; drawn at 1:1 (k = 1), cx should be a half pixel (47.5) so odd
// width face grids sit on the centre column.
const EYE_F5 = {
  open: {
    g: grid(`
..LLLLL..
.LL111LL.
L11kkk11L
L1kkkkk1L
L2kkkkk2L
L2kkkkk2L
L3kkkkk3L
.L3kkk3L.
..L444L..
...bbb...`),
    glints: [
      [2, 2, 'eye:h'],
      [3, 2, 'eye:h'],
      [2, 3, 'eye:h'],
      [3, 3, 'eye:h'],
      [6, 6, 'eye:h']
    ]
  },
  wide: {
    g: grid(`
..LLLLL..
.LL1k1LL.
L1kkkkk1L
L1kkkkk1L
Lkkkkkkk L
Lkkkkkkk L
L2kkkkk2L
.L3kkk3L.
..L343L..
...bbb...`),
    glints: [
      [2, 2, 'eye:h'],
      [3, 2, 'eye:h'],
      [2, 3, 'eye:h'],
      [3, 3, 'eye:h'],
      [5, 6, 'eye:h'],
      [6, 5, 'iris:4']
    ]
  },
  half: {
    g: grid(`
.........
.........
..LLLLL..
LLddddLLL
L2kkkkk2L
L2kkkkk2L
L3kkkkk3L
.L3kkk3L.
..L444L..
...bbb...`),
    glints: [
      [2, 4, 'eye:h'],
      [3, 4, 'eye:h']
    ]
  },
  closed: {
    g: grid(`
.........
.........
.........
.........
.........
L.......L
.LL...LL.
...LLL...
.........
.........`)
  },
  happy: {
    g: grid(`
.........
.........
.........
...LLL...
.LL...LL.
L.......L
.........
.........
.........
.........`)
  }
}
const eyeFront = (state, x, y) => {
  const e = EYE_F5[state]
  return det(e.g, x, y, { glints: e.glints })
}

function headFront(cx, cy, { eye = 'open', eyeR, ears = 'up', mouth = 'closed', brows = false } = {}) {
  const cranium = ellipse(cx, cy - 1, 19.4, 14)
  const cheeks = ellipse(cx, cy + 5, 20.8, 9.6)
  const pads = union(ellipse(cx - 3.3, cy + 9.2, 4.4, 3.2), ellipse(cx + 3.3, cy + 9.2, 4.4, 3.2))
  const chin = ellipse(cx, cy + 12.2, 3.4, 2.2)
  // cheek fluff: two short steps on each side, fused to the cheek so they never read as blobs
  const fluff = union(
    poly(
      [
        [cx - 19.6, cy + 6],
        [cx - 19.8, cy + 10.8],
        [cx - 15.4, cy + 10]
      ],
      0.4
    ),
    poly(
      [
        [cx - 15.6, cy + 10],
        [cx - 15.2, cy + 13.6],
        [cx - 11.6, cy + 12.4]
      ],
      0.4
    ),
    poly(
      [
        [cx + 19.6, cy + 6],
        [cx + 19.8, cy + 10.8],
        [cx + 15.4, cy + 10]
      ],
      0.4
    ),
    poly(
      [
        [cx + 15.6, cy + 10],
        [cx + 15.2, cy + 13.6],
        [cx + 11.6, cy + 12.4]
      ],
      0.4
    )
  )
  const face = union(blend(4, cranium, cheeks, pads, chin), fluff)
  const twL = ears === 'twitch' ? rad(-14) : ears === 'back' ? rad(-34) : 0
  const twR = ears === 'back' ? rad(34) : 0
  const pivL = [cx - 11, cy - 9],
    pivR = [cx + 11, cy - 9]
  const earL = rotate(
    poly(
      [
        [cx - 15.4, cy - 8.4],
        [cx - 17.4, cy - 24],
        [cx - 4.4, cy - 15.4]
      ],
      1.4
    ),
    twL,
    ...pivL
  )
  const earR = rotate(
    poly(
      [
        [cx + 15.4, cy - 8.4],
        [cx + 17.4, cy - 24],
        [cx + 4.4, cy - 15.4]
      ],
      1.4
    ),
    twR,
    ...pivR
  )
  const innL = rotate(
    poly(
      [
        [cx - 13.8, cy - 11],
        [cx - 15.6, cy - 20.6],
        [cx - 8, cy - 15]
      ],
      0.5
    ),
    twL,
    ...pivL
  )
  const innR = rotate(
    poly(
      [
        [cx + 13.8, cy - 11],
        [cx + 15.6, cy - 20.6],
        [cx + 8, cy - 15]
      ],
      0.5
    ),
    twR,
    ...pivR
  )
  const light = (x, y) => pads.d(x, y) < 0.4 || chin.d(x, y) < 0.6 || (y > cy + 11 && Math.abs(x - cx) < 7)
  const stripe = strokes([
    [cx, cy - 16, cx, cy - 10.4, 0.9, 0.5],
    [cx - 4, cy - 15.4, cx - 3, cy - 10.6, 0.8, 0.45],
    [cx + 4, cy - 15.4, cx + 3, cy - 10.6, 0.8, 0.45], // the M
    [cx - 19.4, cy + 2.4, cx - 14.4, cy + 3.2, 0.7, 0.4],
    [cx - 18.6, cy + 6, cx - 14.6, cy + 6.2, 0.7, 0.4],
    [cx + 19.4, cy + 2.4, cx + 14.4, cy + 3.2, 0.7, 0.4],
    [cx + 18.6, cy + 6, cx + 14.6, cy + 6.2, 0.7, 0.4]
  ])
  const parts = [
    {
      s: earL,
      mat: 'coat',
      round: 3,
      region: (x, y) => (innL.d(x, y) < 0 ? 'pink' : null),
      group: 'headF',
      part: 'ear'
    },
    {
      s: earR,
      mat: 'coat',
      round: 3,
      region: (x, y) => (innR.d(x, y) < 0 ? 'pink' : null),
      group: 'headF',
      part: 'ear'
    },
    { s: face, mat: 'coat', round: 10, rim: true, region: light, stripe, group: 'headF', part: 'head', shine: true }
  ]
  const ex = 9,
    ey = cy - 3.6
  const details = [
    eyeFront(eye, cx - ex - 4.5, ey),
    eyeFront(eyeR ?? eye, cx + ex - 4.5, ey),
    det(
      grid(`
ABBBC
.CCD.
..D..`),
      cx - 2.5,
      cy + 5.4
    ) // nose: small pink triangle, lit top left
  ]
  if (mouth === 'open')
    details.push(
      det(
        grid(`
..n..
.mmm.
mfmfm
.mmm.`),
        cx - 2.5,
        cy + 8.4
      )
    )
  else if (mouth === 'smirk')
    details.push(
      det(
        grid(`
..n...
n.n..n
.n.nn.`),
        cx - 2.5,
        cy + 8.4
      )
    ) // one corner pulled up
  else
    details.push(
      det(
        grid(`
..n..
n.n.n
.n.n.`),
        cx - 2.5,
        cy + 8.4
      )
    ) // small 'w'
  if (brows)
    details.push(
      det(
        grid(`
...ee
.ee..`),
        cx - ex - 3.5,
        ey - 3.4,
        { onlyOn: true, map: { ...KEYS, e: onFur('light:1', 'coat:1') } }
      ),
      det(
        grid(`
ee...
..ee.`),
        cx + ex - 1.5,
        ey - 3.4,
        { onlyOn: true, map: { ...KEYS, e: onFur('light:1', 'coat:1') } }
      )
    ) // brows lifted at the inner ends
  details.push(
    det(
      grid(`
uu.
u..`),
      cx - 12.5,
      cy - 13.4,
      { onlyOn: true }
    ), // forehead catch light
    det(
      grid(`
v.v.....v.v
.v.......v.`),
      cx - 5.5,
      cy + 9.4,
      { onlyOn: true }
    ), // whisker roots
    det(
      grid(`
www.....................www
...w...................w...`),
      cx - 13.5,
      cy + 9.2,
      { onlyOn: true }
    ), // whiskers
    det(
      grid(`
W..
WW.
.W.`),
      cx - 14,
      cy - 15,
      { onlyOn: true }
    ),
    det(
      grid(`
..W
.WW
.W.`),
      cx + 11,
      cy - 15,
      { onlyOn: true }
    ) // ear fluff
  )
  return { parts, details, neck: [cx, cy + 14], top: [cx, cy - 17] }
}

// ------------------------------------------------------------------------------- front sit
// Plump pear body, haunches showing at the base, front paws together, tail round the front.
// o.cx: centre line (half pixel). o.breath: 0..1 chest rise. o.raised: right paw is up (swipe).
export function sitCat(o = {}) {
  const cx = o.cx ?? 47.5,
    b = o.breath ?? 0,
    hy = (o.headY ?? 39) + (o.headDy ?? 0) - b * 0.6
  const haunch = ellipse(cx, 79.4, 21, 8.8)
  const belly = ellipse(cx, 72, 17.6, 11.4)
  const chest = ellipse(cx, 63 - b * 0.6, 13.8 + b * 0.5, 10.4)
  const body = blend(6, haunch, belly, chest, capsule(cx, 58, cx, 52, 10.6, 10.4))
  const thighs = [ellipse(cx - 14.4, 77.6, 9.4, 9.8, rad(10)), ellipse(cx + 14.4, 77.6, 9.4, 9.8, rad(-10))]
  const bib = (x, y) =>
    ellipse(cx, 60.4 - b * 0.4, 8.4, 10).d(x, y) + 0.7 * Math.sin((x - cx) * 1.6) * (y > 64 ? 1 : 0) < 0
  const bodyStripe = strokes([
    [cx - 21, 72, cx - 15, 74.6, 1, 0.5],
    [cx - 21.4, 78, cx - 15, 79.4, 1, 0.5],
    [cx - 19, 83.4, cx - 14, 83.8, 0.9, 0.5],
    [cx + 21, 72, cx + 15, 74.6, 1, 0.5],
    [cx + 21.4, 78, cx + 15, 79.4, 1, 0.5],
    [cx + 19, 83.4, cx + 14, 83.8, 0.9, 0.5],
    [cx - 14, 60, cx - 11, 62.6, 0.8, 0.4],
    [cx + 14, 60, cx + 11, 62.6, 0.8, 0.4]
  ])
  const backFeet = [ellipse(cx - 17.6, 85.6, 6.2, 2.8), ellipse(cx + 17.6, 85.6, 6.2, 2.8)]
  const paw = (lx) => ellipse(lx, 85, 5.4, 3.2)
  const leg = (lx) => blend(1.6, capsule(lx, 68, lx, 82.4, 4.8, 4.5), paw(lx))
  const lxL = cx - 5.4,
    lxR = cx + 5.4
  const legL = leg(lxL),
    legR = o.raised ? null : leg(lxR)
  const head = headFront(cx, hy, { eye: o.eye, eyeR: o.eyeR, ears: o.ears, mouth: o.mouth, brows: o.brows })
  const legStripe = strokes([
    [cx - 10, 72, cx - 6, 73, 0.8, 0.5],
    [cx - 10, 77, cx - 6, 77.6, 0.7, 0.4],
    [cx + 10, 72, cx + 6, 73, 0.8, 0.5],
    [cx + 10, 77, cx + 6, 77.6, 0.7, 0.4]
  ])
  const pawRegion = (x, y) => (y > 81.4 ? 'paw' : null)
  const parts = [
    ...(o.behind ?? []),
    ...backFeet.map((s) => ({ s, mat: 'paw', round: 2.4, part: 'backFoot' })),
    {
      s: body,
      mat: 'coat',
      round: 12,
      rim: true,
      region: (x, y) => (bib(x, y) ? 'light' : null),
      stripe: bodyStripe,
      part: 'body',
      group: 'sitBody',
      shine: true
    },
    ...thighs.map((s, i) => ({
      s,
      mat: 'coat',
      round: 6,
      stripe: bodyStripe,
      part: i ? 'thighR' : 'thighL',
      rim: true
    })),
    legL && { s: legL, mat: 'coat', round: 3.8, region: pawRegion, stripe: legStripe, part: 'legL' },
    legR && { s: legR, mat: 'coat', round: 3.8, region: pawRegion, stripe: legStripe, part: 'legR' },
    o.tailFront === false ? null : o.tail,
    ...(o.preHead ?? []),
    ...head.parts,
    ...(o.over ?? [])
  ]
  const toes = grid(`
.l.l.
.....`)
  const details = [
    det(toes, lxL - 2.5, 84),
    o.raised ? null : det(toes, lxR - 2.5, 84),
    det(grid(`l..l`), cx - 20, 86),
    det(grid(`l..l`), cx + 16, 86),
    det(
      grid(`
W.W.W
.W.W.`),
      cx - 2.5,
      67.6 - b * 0.4,
      { onlyOn: true }
    ), // chest tuft
    ...head.details,
    ...(o.details ?? [])
  ]
  return {
    parts,
    details,
    anchors: {
      head: [Math.round(cx), Math.round(hy - 17)],
      neck: [Math.round(cx), Math.round(hy + 14)],
      ground: [Math.round(cx), GROUND]
    },
    head: { kind: 'front', x: cx, y: hy, k: 1 }
  }
}

// ------------------------------------------------------------------------------- small shared pieces
// Pads seen from the front of a raised paw: four toe beans and the main pad.
export const pads = (x, y) =>
  det(
    grid(`
.C.C.C.
.B.B.B.
C.....C
..CCC..
.CBBBC.
..CDC..`),
    x,
    y
  )
// Claws out: three hooked white claws over the toes.
export const claws = (x, y) =>
  det(
    grid(`
.ce.ce.ce
ce.ce.ce.
ce.ce.ce.`),
    x,
    y,
    { map: { ...KEYS, e: 'cuff:1' } }
  )
// Swipe smear: an arc of speed lines.
export const smear = (x, y) => {
  const ring = cut(circle(x - 6, y + 4, 12.6), circle(x - 7.4, y + 5.2, 10.8))
  return { d: (px, py) => Math.max(ring.d(px, py), py - (y + 7), x - 6 - px), box: ring.box }
}

// ------------------------------------------------------------------------------- sleep curl
// A loaf curled on its side: round back, haunch bump at the rear, front paws tucked under the chest,
// head in profile resting low on the paws with the eyes shut, tail wrapped round the front.
export function sleepCat({ breath = 0, Hx = 67, Hy = 64.6, eye = 'closed' } = {}) {
  const b = breath
  const body = blend(
    8,
    ellipse(42, 76 - b * 0.6, 22, 12 + b * 0.6),
    ellipse(26, 75 - b * 0.4, 14, 13 + b * 0.4),
    ellipse(60, 78, 9, 9)
  )
  const thigh = ellipse(28, 78.4, 10.6, 9, rad(-14))
  const bodyStripe = strokes([
    [20, 64, 18, 70, 1, 0.5],
    [28, 62.4, 27.4, 69, 1, 0.5],
    [36, 63.6, 35.6, 70, 0.9, 0.5],
    [44, 64, 44, 70.4, 0.9, 0.5],
    [52, 65, 52.4, 71, 0.8, 0.4],
    [22, 75, 30, 73, 0.8, 0.4],
    [24, 81, 33, 79.6, 0.8, 0.4]
  ])
  const tailPts = [
    [15, 78, 3.8],
    [12.4, 83.4, 3.6],
    [17, 86.4, 3.3],
    [27, 86.8, 3.1],
    [37, 86.6, 2.9],
    [46, 86.4, 2.8],
    [53, 86, 2.6],
    [58, 84.6, 2.4]
  ]
  const head = scaleRig(headSide(Hx, Hy, { eye, ears: 'up', mouth: 'closed' }), 1.2, Hx, Hy)
  const paw = ellipse(Hx + 3.4, 85.4, 5, 2.9)
  const headParts = head.parts.map((p) => (p.part === 'head' ? { ...p, noInner: false } : p))
  return {
    parts: [
      { s: body, mat: 'coat', round: 12, rim: true, stripe: bodyStripe, part: 'body', shine: true },
      { s: thigh, mat: 'coat', round: 6, rim: true, stripe: bodyStripe, part: 'thigh' },
      { ...tail(tailPts, { tip: 5 }), bias: 0.18 },
      { s: paw, mat: 'paw', round: 2.2, part: 'paw' },
      ...headParts
    ],
    details: [det(grid(`l.l`), Hx + 3, 84), ...head.details],
    anchors: {
      head: [Math.round(Hx), Math.round(Hy - 12)],
      neck: [Math.round(Hx - 3.6), Math.round(Hy + 10.8)],
      ground: [44, GROUND]
    },
    head: { kind: 'side', x: Hx, y: Hy, k: 1.2 }
  }
}
