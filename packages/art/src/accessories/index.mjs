// Accessories: shaded parts in fixed colours, drawn separately for the front sit head and the side
// head. Each builder gets the head centre (x, y) and the frame; offsets are in head units and are
// scaled by the head's k so they follow the head. behind: true goes between the body and the head.
import { ellipse, circle, capsule, chain, poly, union, cut, rotate } from '../engine/shapes.mjs'
import { grid } from '../engine/grid.mjs'

const P = (fr, x, y) => {
  const k = fr.head.k ?? 1
  return (dx, dy) => [x + dx * k, y + dy * k]
}
const S = (fr) => (r) => r * (fr.head.k ?? 1)
const clipBelow = (s, yc) => ({ d: (x, y) => Math.max(s.d(x, y), yc - y), box: s.box })
const clipAbove = (s, yc) => ({ d: (x, y) => Math.max(s.d(x, y), y - yc), box: s.box }) // nothing below the ground line
const dots = (x, y) => (Math.floor(x) % 4 === 1 && Math.floor(y) % 4 === 1 ? 'cuff' : null)
const SWAY = [0, -1, -1.5, -1, 0, 1, 1.5, 1]
const det = (g, x, y, map) => ({ g, x: Math.round(x), y: Math.round(y), map })

export const ACCESSORIES = {
  bandana: {
    front: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr)
      return {
        parts: [
          {
            s: clipBelow(ellipse(...p(0, 15.4), r(14.6), r(4.8)), p(0, 13.4)[1]),
            mat: 'red',
            round: 2,
            behind: true,
            part: 'band'
          },
          {
            s: poly([p(-11.6, 16), p(11.6, 16), p(0, 28)], r(1.2)),
            mat: 'red',
            round: 3,
            region: dots,
            behind: true,
            part: 'tip'
          },
          {
            s: union(
              circle(...p(12.8, 16.6), r(2.3)),
              poly([p(12.4, 17.4), p(16.6, 22.4), p(13.8, 23)], 0.6),
              poly([p(13.8, 17), p(18.6, 18.8), p(17.2, 21)], 0.6)
            ),
            mat: 'red',
            round: 1.6,
            part: 'knot'
          }
        ]
      }
    },
    side: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr)
      return {
        parts: [
          {
            s: chain([
              [...p(-8.4, 6), r(2.4)],
              [...p(-3, 10), r(2.4)],
              [...p(3.4, 11.4), r(2.2)]
            ]),
            mat: 'red',
            round: 2,
            behind: true,
            part: 'band'
          },
          {
            s: poly([p(-2.4, 10.4), p(5.4, 11), p(2.6, 19.4)], r(0.9)),
            mat: 'red',
            round: 2.4,
            region: dots,
            behind: true,
            part: 'tip'
          },
          {
            s: union(circle(...p(-9, 6.2), r(2.2)), poly([p(-9.4, 7), p(-13.6, 12), p(-11, 12.6)], 0.5)),
            mat: 'red',
            round: 1.4,
            behind: true,
            part: 'knot'
          }
        ]
      }
    }
  },
  scarf: {
    front: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr)
      return {
        parts: [
          {
            s: clipBelow(ellipse(...p(0, 15.6), r(15.6), r(4.6)), p(0, 12.6)[1]),
            mat: 'teal',
            round: 3,
            behind: true,
            part: 'fold1'
          },
          { s: ellipse(...p(-1, 19.4), r(12.4), r(3.2)), mat: 'teal', round: 2.6, behind: true, part: 'fold2' },
          {
            s: chain([
              [...p(7.4, 18.6), r(3.1)],
              [...p(8.4, 25.4), r(3)],
              [...p(8.8, 30.4), r(2.9)]
            ]),
            mat: 'teal',
            round: 2.4,
            part: 'end',
            region: (px, py) => (py > p(0, 29.6)[1] ? 'cuff' : null)
          }
        ]
      }
    },
    side: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr),
        sw = SWAY[fr.phase ?? 0] ?? 0
      return {
        parts: [
          {
            s: chain([
              [...p(-8.6, 5.6), r(3.4)],
              [...p(-2.6, 10), r(3.4)],
              [...p(4, 11), r(3.1)]
            ]),
            mat: 'teal',
            round: 3,
            behind: true,
            part: 'fold1'
          },
          {
            s: chain([
              [...p(-7.6, 9.2), r(2.6)],
              [...p(-2, 13.2), r(2.6)],
              [...p(3.4, 13.8), r(2.4)]
            ]),
            mat: 'teal',
            round: 2.4,
            behind: true,
            part: 'fold2'
          },
          {
            s: clipAbove(
              chain([
                [...p(1.4, 13), r(2.8)],
                [...p(1.6 - sw * 0.8, 20), r(2.7)],
                [...p(0.6 - sw * 1.8, 25), r(2.6)]
              ]),
              88
            ),
            mat: 'teal',
            round: 2.2,
            part: 'end',
            region: (px, py) => (py > Math.min(p(0, 24)[1], 86) ? 'cuff' : null)
          }
        ]
      }
    }
  },
  bell: {
    front: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr),
        [bx, by] = p(0, 20.4)
      return {
        parts: [
          {
            s: clipBelow(
              cut(ellipse(...p(0, 15), r(14.2), r(5.2)), ellipse(...p(0, 13.6), r(14.2), r(3.8))),
              p(0, 13.4)[1]
            ),
            mat: 'red',
            round: 1.4,
            behind: true,
            part: 'band'
          },
          { s: circle(bx, by, r(2.9)), mat: 'gold', round: 2.6, shine: true, part: 'bell' }
        ],
        details: [
          det(
            grid(`
.g.
ggg`),
            bx - 1,
            by + 0.6,
            { g: 'gold:0' }
          )
        ]
      }
    },
    side: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr),
        [bx, by] = p(3.4, 14.6)
      return {
        parts: [
          {
            s: chain([
              [...p(-8.6, 6), r(1.5)],
              [...p(-3, 10.2), r(1.5)],
              [...p(3.6, 11.6), r(1.4)]
            ]),
            mat: 'red',
            round: 1.2,
            behind: true,
            part: 'band'
          },
          { s: circle(bx, by, r(2.6)), mat: 'gold', round: 2.4, shine: true, part: 'bell' }
        ],
        details: [
          det(
            grid(`
.g.
gg.`),
            bx - 1,
            by + 0.4,
            { g: 'gold:0' }
          )
        ]
      }
    }
  },
  bow: {
    front: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr)
      return {
        parts: [
          {
            s: union(
              poly([p(9.6, -14.6), p(3.8, -19.6), p(4, -10.6)], r(1.2)),
              poly([p(9.6, -14.6), p(15.4, -19.4), p(15.2, -10.4)], r(1.2))
            ),
            mat: 'rose',
            round: 2.2,
            part: 'loops'
          },
          { s: circle(...p(9.6, -14.6), r(1.9)), mat: 'rose', round: 1.4, shine: true, part: 'knot' }
        ]
      }
    },
    side: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr)
      return {
        parts: [
          {
            s: union(
              poly([p(0.4, -10.6), p(-5, -14.6), p(-4.4, -6.6)], r(1.1)),
              poly([p(0.4, -10.6), p(5.2, -15), p(5.6, -7.4)], r(1.1))
            ),
            mat: 'rose',
            round: 2,
            part: 'loops'
          },
          { s: circle(...p(0.4, -10.6), r(1.8)), mat: 'rose', round: 1.4, shine: true, part: 'knot' }
        ]
      }
    }
  },
  crown: {
    front: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr)
      return {
        parts: [
          {
            s: poly(
              [p(-7, -13.4), p(-7.6, -20.6), p(-3.6, -17), p(0, -22.6), p(3.6, -17), p(7.6, -20.6), p(7, -13.4)],
              0.5
            ),
            mat: 'gold',
            round: 2,
            shine: true,
            part: 'crown'
          },
          { s: circle(...p(0, -15.8), r(1.5)), mat: 'jewel', round: 1.2, shine: true, part: 'jewel' }
        ]
      }
    },
    side: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr),
        c = p(0.6, -13)
      return {
        parts: [
          {
            s: rotate(
              poly(
                [
                  p(-5.6, -10.8),
                  p(-6, -17.6),
                  p(-2.8, -14.4),
                  p(0.6, -19.4),
                  p(3.6, -14.4),
                  p(6.8, -17.6),
                  p(6.4, -10.8)
                ],
                0.5
              ),
              0.16,
              ...c
            ),
            mat: 'gold',
            round: 2,
            shine: true,
            part: 'crown'
          },
          { s: circle(...p(0.8, -13), r(1.3)), mat: 'jewel', round: 1.2, shine: true, part: 'jewel' }
        ]
      }
    }
  },
  glasses: {
    front: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr),
        L = p(-9, 1.2),
        R = p(9, 1.2)
      const ring = (c) => cut(circle(...c, r(6.4)), circle(...c, r(5.3)))
      return {
        parts: [
          {
            s: union(
              ring(L),
              ring(R),
              capsule(...p(-3, 0.2), ...p(3, 0.2), 0.75),
              capsule(...p(-15.2, 0), ...p(-19, -1.4), 0.7),
              capsule(...p(15.2, 0), ...p(19, -1.4), 0.7)
            ),
            mat: 'gold',
            round: 1,
            flat: 2,
            part: 'frame'
          }
        ],
        details: [L, R].map(([cx, cy]) =>
          det(
            grid(`
..s
.s.`),
            cx - 4,
            cy - 4,
            { s: 'lens:2' }
          )
        )
      }
    },
    side: (x, y, fr) => {
      const p = P(fr, x, y),
        r = S(fr),
        E = p(5.4, -0.6)
      return {
        parts: [
          {
            s: union(cut(circle(...E, r(4.8)), circle(...E, r(3.7))), capsule(...p(0.6, -1.4), ...p(-8.6, -3.2), 0.75)),
            mat: 'gold',
            round: 1,
            flat: 2,
            part: 'frame'
          }
        ],
        details: [
          det(
            grid(`
..s
.s.`),
            E[0] - 3.4,
            E[1] - 3.6,
            { s: 'lens:2' }
          )
        ]
      }
    }
  }
}
export const ACCESSORY_KEYS = Object.keys(ACCESSORIES)
