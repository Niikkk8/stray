// The house your friends' cats live in (Settings, Friends): windows and what hangs in them, the front door,
// and the things in a room that you pick. Straight edges and slats, so these are painted with small rectangle
// helpers instead of text grids. Same ramps, ink, white edge and shadow as every other sprite.
import { bbox, blank, crop, getPixel, hexToRgb } from '../engine/image.mjs'
import { place } from '../sprites/place.mjs'
import { INK, RAMPS as R } from '../sprites/palette.mjs'

class Painter {
  constructor(w, h) {
    this.im = blank(w, h)
  }
  px(x, y, c) {
    const { im } = this
    if (x >= 0 && y >= 0 && x < im.w && y < im.h)
      im.rgba.set(c ? [...hexToRgb(c), 255] : [0, 0, 0, 0], (y * im.w + x) * 4)
    return this
  }
  /** Filled rectangle; colour null clears. */
  r(x, y, w, h, c) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.px(i, j, c)
    return this
  }
  line(x0, y0, x1, y1, c) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) || 1
    for (let i = 0; i <= n; i++) this.px(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), c)
    return this
  }
  /** An ink line around everything drawn so far. */
  ink() {
    const { im } = this
    const edge = []
    for (let y = 0; y < im.h; y++)
      for (let x = 0; x < im.w; x++) {
        const next =
          getPixel(im, x + 1, y) || getPixel(im, x - 1, y) || getPixel(im, x, y + 1) || getPixel(im, x, y - 1)
        if (next && !getPixel(im, x, y)) edge.push([x, y])
      }
    for (const [x, y] of edge) this.px(x, y, INK)
    return this
  }
}
/** Cut out like the items: white edge, hard shadow. */
const sticker = (p) => {
  const art = crop(p.im, bbox(p.im))
  return place(art, art.w + 3, art.h + 3)
}

const { c: cream, r: red, w: wood, t: terra, g: gold, n: grey, b: blue, q: teal } = R

/** An envelope with a paw seal: new messages. */
function letter() {
  const p = new Painter(30, 24)
  p.r(2, 2, 24, 16, cream[4]).r(2, 16, 24, 2, cream[3])
  p.line(2, 2, 13, 11, cream[2]).line(25, 2, 14, 11, cream[2])
  p.line(2, 17, 9, 10, cream[3]).line(25, 17, 18, 10, cream[3])
  p.r(11, 9, 6, 5, red[2]).r(12, 8, 4, 7, red[2]).r(12, 9, 2, 1, red[4]).r(13, 11, 2, 2, cream[4])
  return sticker(p.ink())
}

/** A blank sign on a stake. The app draws the picture on it, 8 px square, 5 px from the left and 4 from the top. */
function sign() {
  const p = new Painter(26, 36)
  p.r(10, 18, 3, 14, wood[2]).r(10, 18, 1, 14, wood[3])
  p.r(3, 2, 17, 15, cream[4]).r(3, 15, 17, 2, cream[3]).r(2, 3, 19, 13, cream[4]).r(2, 14, 19, 2, cream[3])
  return sticker(p.ink())
}

function bed() {
  const p = new Painter(56, 24)
  const rim = [
    [8, 34],
    [4, 42],
    [2, 46],
    [1, 48],
    [1, 48]
  ]
  rim.forEach(([x, w], i) => p.r(x + 2, 2 + i, w, 1, i ? red[2] : red[3]))
  p.r(3, 7, 48, 3, red[1]).r(7, 5, 40, 6, cream[3]).r(10, 4, 34, 2, cream[4])
  p.r(3, 9, 48, 7, terra[2]).r(3, 9, 48, 1, terra[3]).r(4, 16, 46, 1, terra[1]).r(6, 17, 42, 1, terra[1])
  for (let x = 7; x < 48; x += 5) p.r(x, 12, 3, 1, terra[4])
  return sticker(p.ink())
}

/** A letterbox on the wall, empty or with mail in it. */
function letterbox(mail) {
  const p = new Painter(34, 32)
  p.r(3, 6, 24, 20, terra[2]).r(4, 4, 22, 2, terra[3]).r(3, 6, 2, 19, terra[3])
  p.r(25, 6, 2, 20, terra[1]).r(3, 24, 24, 2, terra[1])
  p.r(7, 10, 16, 3, INK).r(7, 13, 16, 1, terra[4])
  if (mail) p.r(9, 3, 12, 9, cream[4]).line(9, 3, 14, 8, cream[2]).line(20, 3, 15, 8, cream[2])
  p.r(12, 18, 6, 4, terra[3]).r(14, 19, 2, 2, gold[3])
  return sticker(p.ink())
}

/** Two drawers: what you need once in a while. */
function chest() {
  const p = new Painter(38, 32)
  p.r(3, 5, 28, 21, wood[2]).r(2, 3, 30, 3, wood[4]).r(3, 6, 1, 20, wood[3]).r(30, 6, 1, 20, wood[1])
  for (const y of [8, 17])
    p.r(5, y, 24, 7, wood[3])
      .r(5, y + 6, 24, 1, wood[1])
      .r(15, y + 3, 4, 2, gold[3])
  p.r(4, 26, 4, 2, wood[1]).r(26, 26, 4, 2, wood[1])
  return sticker(p.ink())
}

/** The frame and its sill; the glass is left open, 46 x 33 at 5,5. */
function frame() {
  const p = new Painter(56, 44)
  p.r(0, 0, 56, 39, INK).r(1, 1, 54, 38, cream[4]).r(1, 38, 54, 1, cream[2]).r(54, 1, 1, 38, cream[3])
  p.r(4, 4, 48, 35, INK).r(5, 5, 46, 33, null)
  p.r(0, 38, 56, 6, INK).r(1, 39, 54, 2, cream[4]).r(1, 41, 54, 2, cream[3])
  return p.im
}
function blind() {
  const p = new Painter(46, 20)
  p.r(0, 0, 46, 17, cream[3])
  for (let y = 3; y < 17; y += 4) p.r(0, y, 46, 1, cream[2])
  p.r(0, 17, 46, 2, cream[1]).r(21, 19, 4, 1, gold[3])
  return p.im
}
function curtain() {
  const p = new Painter(46, 33)
  for (let y = 0; y < 33; y++) {
    const w = y < 18 ? 8 - (y >> 2) : 4
    for (let i = 0; i < w; i++) {
      p.px(i, y, i % 3 === 2 ? terra[2] : terra[3])
      p.px(45 - i, y, i % 3 === 2 ? terra[2] : terra[3])
    }
  }
  p.r(0, 0, 46, 2, wood[1]).r(0, 15, 5, 2, gold[3]).r(41, 15, 5, 2, gold[3])
  return p.im
}
function boards() {
  const p = new Painter(46, 33)
  const tone = { 10: INK, 0: wood[4], 9: wood[2] }
  for (let y = 0; y < 33; y++) p.r(0, y, 46, 1, tone[y % 11] ?? wood[3])
  for (const y of [4, 15, 26]) for (const x of [2, 42]) p.r(x, y, 2, 2, grey[1])
  p.r(9, 5, 8, 1, wood[2]).r(26, 17, 10, 1, wood[2]).r(14, 28, 6, 1, wood[2])
  return p.im
}
function shutters() {
  const p = new Painter(46, 33)
  for (const x of [0, 23]) {
    p.r(x, 0, 23, 33, teal[2])
      .r(x, 0, 1, 33, teal[3])
      .r(x + 22, 0, 1, 33, teal[1])
    for (let y = 4; y < 30; y += 3) p.r(x + 3, y, 17, 1, teal[1])
  }
  p.r(22, 0, 1, 33, INK)
  return p.im
}

function door(open) {
  const p = new Painter(40, 52)
  p.r(0, 0, 40, 52, INK).r(1, 1, 38, 51, cream[4]).r(37, 1, 2, 51, cream[3]).r(4, 4, 32, 48, INK)
  if (open) {
    p.r(5, 5, 30, 47, gold[3]).r(5, 38, 30, 14, wood[3]).r(5, 38, 30, 1, wood[1])
    p.r(5, 5, 6, 47, teal[2]).r(10, 5, 1, 47, INK)
    return p.im
  }
  p.r(5, 5, 30, 47, teal[2]).r(5, 5, 1, 47, teal[3]).r(34, 5, 1, 47, teal[1])
  p.r(9, 8, 22, 13, INK).r(10, 9, 20, 11, blue[3]).r(10, 9, 20, 3, blue[4]).r(19, 9, 2, 11, INK)
  // the cat flap
  p.r(11, 31, 18, 16, INK).r(12, 32, 16, 14, teal[1]).r(12, 32, 16, 2, teal[3]).r(18, 41, 4, 3, gold[3])
  p.r(30, 25, 3, 3, gold[3])
  return p.im
}

/** Where plaster is missing. A mask: only its shape is used. Two rows of windows high, so none sits behind one. */
function bricks() {
  const p = new Painter(140, 140)
  const brick = (x, y, w = 9) => p.r(x, y, w, 4, INK)
  brick(59, 48)
  brick(69, 48, 6)
  brick(64, 53)
  brick(128, 114)
  brick(123, 119)
  brick(133, 119, 7)
  brick(128, 124, 5)
  return p.im
}

export const HOUSE = {
  frame: frame(),
  blind: blind(),
  curtain: curtain(),
  boards: boards(),
  shutters: shutters(),
  door: door(false),
  'door-open': door(true),
  bricks: bricks(),
  letter: letter(),
  sign: sign(),
  bed: bed(),
  letterbox: letterbox(false),
  'letterbox-full': letterbox(true),
  chest: chest()
}
