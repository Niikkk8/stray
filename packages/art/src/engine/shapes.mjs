// Signed-distance shapes for the cat rig. Node built-ins only.
// ------------------------------------------------------------------------------- shapes
// Every shape: { d(x, y) -> signed distance (negative inside), box: [x0, y0, x1, y1] }.
const len = (x, y) => Math.hypot(x, y)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const grow = (b, r) => [b[0] - r, b[1] - r, b[2] + r, b[3] + r]
const join = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]

export const circle = (cx, cy, r) => ({ d: (x, y) => len(x - cx, y - cy) - r, box: [cx - r, cy - r, cx + r, cy + r] })
// Ellipse, optionally rotated by a (radians). Distance is approximate but smooth.
export function ellipse(cx, cy, rx, ry, a = 0) {
  const c = Math.cos(a),
    s = Math.sin(a),
    m = Math.min(rx, ry),
    R = Math.max(rx, ry)
  return {
    d: (x, y) => {
      const dx = x - cx,
        dy = y - cy,
        u = dx * c + dy * s,
        v = -dx * s + dy * c
      return (len(u / rx, v / ry) - 1) * m
    },
    box: [cx - R, cy - R, cx + R, cy + R]
  }
}
// Tapered capsule from (ax, ay) radius ra to (bx, by) radius rb.
export function capsule(ax, ay, bx, by, ra, rb = ra) {
  const dx = bx - ax,
    dy = by - ay,
    L2 = dx * dx + dy * dy || 1e-6
  return {
    d: (x, y) => {
      const t = clamp(((x - ax) * dx + (y - ay) * dy) / L2, 0, 1)
      return len(x - ax - dx * t, y - ay - dy * t) - (ra + (rb - ra) * t)
    },
    box: join([ax - ra, ay - ra, ax + ra, ay + ra], [bx - rb, by - rb, bx + rb, by + rb])
  }
}
// Chain of tapered capsules through points [[x, y, r], ...]
export function chain(pts) {
  return union(...pts.slice(1).map((p, i) => capsule(pts[i][0], pts[i][1], p[0], p[1], pts[i][2], p[2])))
}
// Convex or concave polygon, rounded by r.
export function poly(pts, r = 0) {
  const xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1])
  return {
    d: (x, y) => {
      let d = Infinity,
        s = 1
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [ax, ay] = pts[j],
          [bx, by] = pts[i],
          ex = bx - ax,
          ey = by - ay
        const t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey), 0, 1)
        d = Math.min(d, len(x - ax - ex * t, y - ay - ey * t))
        const c1 = y >= ay,
          c2 = y < by,
          c3 = ex * (y - ay) > ey * (x - ax)
        if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s
      }
      return s * d - r
    },
    box: grow([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], r)
  }
}
export function union(...s) {
  s = s.filter(Boolean)
  return {
    d: (x, y) => {
      let m = Infinity
      for (const q of s) m = Math.min(m, q.d(x, y))
      return m
    },
    box: s.map((q) => q.box).reduce(join)
  }
}
// Smooth union, k = blend radius in pixels.
export function blend(k, ...s) {
  s = s.filter(Boolean)
  return {
    d: (x, y) =>
      s.reduce((a, q) => {
        const b = q.d(x, y)
        if (a === Infinity) return b
        const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1)
        return b * (1 - h) + a * h - k * h * (1 - h)
      }, Infinity),
    box: grow(s.map((q) => q.box).reduce(join), k)
  }
}
export const cut = (a, b) => ({ d: (x, y) => Math.max(a.d(x, y), -b.d(x, y)), box: a.box })
// Move, rotate (about px, py) a shape.
export function rotate(s, a, px, py) {
  const c = Math.cos(a),
    sn = Math.sin(a)
  const pts = [
    [s.box[0], s.box[1]],
    [s.box[2], s.box[1]],
    [s.box[0], s.box[3]],
    [s.box[2], s.box[3]]
  ].map(([x, y]) => [px + (x - px) * c - (y - py) * sn, py + (x - px) * sn + (y - py) * c])
  return {
    d: (x, y) => {
      const dx = x - px,
        dy = y - py
      return s.d(px + dx * c + dy * sn, py - dx * sn + dy * c)
    },
    box: [
      Math.min(...pts.map((p) => p[0])),
      Math.min(...pts.map((p) => p[1])),
      Math.max(...pts.map((p) => p[0])),
      Math.max(...pts.map((p) => p[1]))
    ]
  }
}
export const move = (s, ox, oy) => ({
  d: (x, y) => s.d(x - ox, y - oy),
  box: [s.box[0] + ox, s.box[1] + oy, s.box[2] + ox, s.box[3] + oy]
})

// Two-bone IK: from root to target with segment lengths l1, l2. bend = +1 or -1 picks the knee side.
export function ik([rx, ry], [tx, ty], l1, l2, bend) {
  let dx = tx - rx,
    dy = ty - ry,
    D = Math.hypot(dx, dy)
  const Dc = clamp(D, Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.01)
  const a = Math.atan2(dy, dx),
    cosA = clamp((l1 * l1 + Dc * Dc - l2 * l2) / (2 * l1 * Dc), -1, 1)
  const ang = a + bend * Math.acos(cosA)
  return [rx + Math.cos(ang) * l1, ry + Math.sin(ang) * l1]
}
