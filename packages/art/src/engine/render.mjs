// Cat renderer: shaped parts in, a grid of colour keys out. Node built-ins only.
//
// A frame is a list of parts, back to front. Each part is a shape (a signed distance function in
// right-facing model space, 1 unit = 1 pixel), a material and a few shading flags. render() turns a
// frame into a grid of colour keys in three passes:
//   1. geometry: which part owns each pixel, its depth inside the part and its surface normal,
//      sampled in OUTPUT space. For a left-facing frame the model is mirrored first, so the normals
//      are mirrored too and the light, which always comes from the top left of the screen, lands on
//      the correct side. That is the flip-and-relight pass: mirror the grid, then shade it again.
//   2. paint: tone from the light (5 to 6 step ramp per material), tabby stripes, cast shadow under
//      overlapping parts, selective outline (a darker tone of the local colour, never black), rim
//      light on the dark edge.
//   3. details: hand-drawn text grids (eyes, nose, mouth, toe beans, claws, ear fluff) on top.
import { flipGrid } from './grid.mjs'
import { hexToRgb } from './image.mjs'
import { sticker, CAT_STICKER } from './sticker.mjs'

export const SIZE = 96 // frame edge in pixels
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

// Light from the top left of the screen, towards the viewer.
const L = (() => {
  const v = [-0.55, -0.72, 0.62],
    n = Math.hypot(...v)
  return v.map((c) => c / n)
})()

// part: { s: shape, mat: 'coat' | 'light' | 'pink' | any ramp name, region?(x,y)->mat, stripe?(x,y)->bool,
//         round: depth in px over which the surface turns to face the viewer, shift: tone offset (far side -1),
//         group: parts with the same group get no line between them, line: false to skip outlines,
//         rim: true for rim light, overlay: true for accessories (they never shade the cat),
//         flat: tone to paint without shading }
// detail: { g: grid, x, y, map: {char: key | (tone)=>key}, glints?: [[x, y, key]] }
// Accessories (overlay parts) never change a cat pixel: the cat is rendered on its own, then the
// overlay pixels that end up on top in the full render are laid over it.
export function render(frame, dir = 'right') {
  const all = frame.parts.filter(Boolean),
    cat = all.filter((p) => !p.overlay)
  const base = core(cat, frame.details, dir)
  if (cat.length === all.length && !frame.accDetails) return base.rows
  const full = core(all, frame.accDetails ?? [], dir)
  return base.rows.map((r, y) =>
    r.map((v, x) => {
      const o = full.owner[y * SIZE + x]
      return o >= 0 && (o >= all.length || all[o].overlay) ? full.rows[y][x] : v
    })
  )
}
function core(parts, detailList, dir) {
  const W = SIZE,
    H = SIZE
  const owner = new Int16Array(W * H).fill(-1),
    depth = new Float32Array(W * H),
    nx = new Float32Array(W * H),
    ny = new Float32Array(W * H)
  const mx = (x) => (dir === 'left' ? W - (x + 0.5) : x + 0.5)
  const boxes = parts.map((p) => p.s.box)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const X = mx(x),
        Y = y + 0.5
      for (let i = parts.length - 1; i >= 0; i--) {
        const b = boxes[i]
        if (X < b[0] - 1 || X > b[2] + 1 || Y < b[1] - 1 || Y > b[3] + 1) continue
        const d = parts[i].s.d(X, Y)
        if (d < 0) {
          const s = parts[i].s,
            e = 0.6
          let gx = s.d(X + e, Y) - s.d(X - e, Y),
            gy = s.d(X, Y + e) - s.d(X, Y - e)
          if (dir === 'left') gx = -gx // relight: the mirrored surface faces the other way
          const gl = Math.hypot(gx, gy) || 1
          const k = y * W + x
          owner[k] = i
          depth[k] = -d
          nx[k] = gx / gl
          ny[k] = gy / gl
          break
        }
      }
    }
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : owner[y * W + x])
  const key = Array(W * H).fill(null),
    tone = new Int8Array(W * H),
    mat = Array(W * H).fill(null)
  // ---- light
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x,
        i = owner[k]
      if (i < 0) continue
      const p = parts[i],
        X = mx(x),
        Y = y + 0.5
      let m = (p.region && p.region(X, Y)) || p.mat
      if (m === true) m = 'light'
      mat[k] = m
      if (p.flat != null) {
        tone[k] = p.flat
        continue
      }
      const R = p.round ?? 4,
        t = Math.min(1, depth[k] / R),
        sl = Math.pow(1 - t, 1.25),
        nz = Math.sqrt(Math.max(0, 1 - sl * sl))
      const lam = nx[k] * sl * L[0] + ny[k] * sl * L[1] + nz * L[2] + (p.bias ?? 0)
      let tn = lam > 0.93 ? 5 : lam > 0.68 ? 4 : lam > 0.38 ? 3 : lam > 0.08 ? 2 : 1
      if (p.dither && (Math.abs(lam - 0.68) < 0.035 || Math.abs(lam - 0.38) < 0.035) && (x + y) % 2 === 0)
        tn += lam > 0.5 ? (lam > 0.68 ? -1 : 1) : lam > 0.38 ? -1 : 1
      if (tn === 5 && !p.shine) tn = 4
      tn += p.shift ?? 0
      if (m === 'light' || m === 'paw') tn += 1 // white fur throws back more light
      tone[k] = clamp(tn, 1, 5)
      if (p.stripe && p.stripe(X, Y)) mat[k] = m === 'coat' ? 'stripe' : m
    }
  // ---- cast shadow: a pixel just below or right of a part in front of it steps down one tone
  const front = (i, j) => j > i && !parts[j].overlay && (parts[i].group == null || parts[i].group !== parts[j].group)
  const shade = new Int8Array(W * H)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x,
        i = owner[k]
      if (i < 0 || parts[i].flat != null || parts[i].overlay) continue
      const nb = [at(x, y - 1), at(x - 1, y), at(x, y - 2), at(x - 1, y - 1)]
      if (nb.some((j) => j >= 0 && front(i, j))) shade[k] = 1
    }
  for (let k = 0; k < W * H; k++) if (shade[k]) tone[k] = Math.max(1, tone[k] - 1)
  // ---- outlines and rim
  const edge = new Int8Array(W * H) // 1 lit outline, 2 dark outline, 3 inner line
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x,
        i = owner[k]
      if (i < 0 || parts[i].line === false) continue
      const n4 = [
        [0, -1],
        [-1, 0],
        [1, 0],
        [0, 1]
      ].map(([dx, dy]) => [dx, dy, at(x + dx, y + dy)])
      const out = n4.filter(([, , j]) => j < 0 || (parts[j].line === false && j < i))
      const inner = n4.filter(
        ([, , j]) =>
          j >= 0 &&
          j < i &&
          parts[j].line !== false &&
          !parts[j].overlay === !parts[i].overlay &&
          (parts[i].group == null || parts[i].group !== parts[j].group)
      )
      const innerOv = n4.filter(([, , j]) => j >= 0 && j < i && parts[i].overlay && !parts[j].overlay)
      if (out.length || innerOv.length) {
        const lit = [...out, ...innerOv].every(([dx, dy]) => dx < 0 || dy < 0) && nx[k] + ny[k] < -0.35
        edge[k] = lit ? 1 : 2
      } else if (inner.length && !parts[i].noInner) edge[k] = 3
    }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x,
        i = owner[k]
      if (i < 0) continue
      const m = mat[k]
      if (edge[k] === 1) {
        key[k] = `${m === 'stripe' ? 'coat' : m}:${Math.max(1, tone[k] - 2)}`
        continue
      }
      if (edge[k] === 2) {
        key[k] = `${m === 'stripe' ? 'coat' : m}:0`
        continue
      }
      if (edge[k] === 3) {
        key[k] = `${m === 'stripe' ? 'coat' : m}:${Math.max(0, Math.min(tone[k], 3) - 1)}`
        continue
      }
      key[k] = `${m}:${tone[k]}`
    }
  // rim light: second pixel in from a dark outline on the side away from the light
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = y * W + x,
        i = owner[k]
      if (i < 0 || !parts[i].rim || edge[k] || shade[k]) continue
      const m = mat[k]
      if (m !== 'coat' && m !== 'stripe') continue
      if (nx[k] * 0.8 + ny[k] * 0.6 < 0.45 || depth[k] > 2.2) continue
      const ox = Math.round(nx[k] * 1.4),
        oy = Math.round(ny[k] * 1.4),
        j = at(x + ox, y + oy)
      if (j === i && edge[(y + oy) * W + x + ox] === 2) key[k] = 'coat:r'
    }
  // ---- orphan cleanup: a lone pixel whose four neighbours of the same part agree takes their colour
  for (let pass = 0; pass < 2; pass++)
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        const k = y * W + x,
          i = owner[k]
        if (i < 0 || edge[k]) continue
        const ns = [k - 1, k + 1, k - W, k + W]
        if (ns.every((n) => owner[n] === i && !edge[n] && key[n] === key[ns[0]]) && key[ns[0]] !== key[k])
          key[k] = key[ns[0]]
      }
  // ---- details (hand-drawn text grids), mirrored in place for left-facing frames
  for (const d of detailList ?? []) {
    if (!d) continue
    const g = dir === 'left' ? flipGrid(d.g) : d.g,
      w = g[0].length
    const ox = dir === 'left' ? W - d.x - w : d.x
    for (let y = 0; y < g.length; y++)
      for (let x = 0; x < w; x++) {
        const c = g[y][x]
        if (c === '.') continue
        const X = ox + x,
          Y = d.y + y
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue
        const k = Y * W + X
        if (d.onlyOn && owner[k] < 0) continue
        let v = d.map[c]
        if (v === undefined) throw new Error(`detail: no key for '${c}'`)
        if (typeof v === 'function') v = v(tone[k], key[k], mat[k])
        if (v === null) continue
        if (v === '_') {
          key[k] = null
          owner[k] = -1
          continue
        }
        key[k] = v
        if (owner[k] < 0 || d.claim) owner[k] = parts.length
      }
    // glints stay on the lit side: never mirrored
    for (const [gx, gy, v] of d.glints ?? []) {
      const X = d.x + gx,
        Y = d.y + gy
      if (X >= 0 && X < W) key[Y * W + (dir === 'left' ? W - d.x - w + gx : X)] = v
    }
  }
  const rows = []
  for (let y = 0; y < H; y++) rows.push(key.slice(y * W, (y + 1) * W))
  return { rows, owner }
}

// Colour keys to pixels through a palette ({ 'coat:3': '#C2652F', ... }), then the cat's sticker edge and shadow.
export function toImage(rows, pal) {
  const h = rows.length,
    w = rows[0].length,
    rgba = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = rows[y][x]
      if (c == null) continue
      const col = pal[c]
      if (!col) throw new Error(`no colour for '${c}'`)
      rgba.set([...hexToRgb(col), 255], (y * w + x) * 4)
    }
  return sticker({ w, h, rgba }, CAT_STICKER)
}
