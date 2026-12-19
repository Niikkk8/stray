// The die-cut sticker look: a 1 px white edge around the art and a hard drop shadow.
// Two house styles exist because the cat and the small sprites were drawn at different sizes.
import { getPixel } from './image.mjs'

export const WHITE = [255, 255, 255, 255]

export const CAT_STICKER = {
  edge: 'cross', // the white edge touches only the 4 direct neighbours
  shadow: { dx: 1, dy: 2, smear: true }, // the shadow fills the whole 1 x 2 offset area
  colour: [0x1a, 0x14, 0x2e, 97]
}
export const SPRITE_STICKER = {
  edge: 'box', // the white edge touches all 8 neighbours
  shadow: { dx: 1, dy: 1, smear: false }, // the shadow is the art moved by exactly (dx, dy)
  colour: [0x1c, 0x14, 0x24, 96]
}

// Returns a copy of `im` with the edge and shadow added. `edge: false` or `shadow: false` skips a part;
// `shadow: [dx, dy]` replaces the style's shadow offset.
export function sticker(im, style, { edge = true, shadow = true } = {}) {
  const { w, h } = im,
    out = { w, h, rgba: Buffer.from(im.rgba) }
  const solid = (x, y) => getPixel(im, x, y) !== null
  if (edge) {
    const diagonal = style.edge === 'box'
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (solid(x, y)) continue
        let near = false
        for (let dy = -1; dy <= 1 && !near; dy++)
          for (let dx = -1; dx <= 1; dx++)
            if ((diagonal || dx === 0 || dy === 0) && solid(x + dx, y + dy)) {
              near = true
              break
            }
        if (near) out.rgba.set(WHITE, (y * w + x) * 4)
      }
  }
  if (shadow) {
    const [sx, sy] = Array.isArray(shadow) ? shadow : [style.shadow.dx, style.shadow.dy]
    const lit = { w, h, rgba: Buffer.from(out.rgba) } // art plus edge, before any shadow
    const has = (x, y) => getPixel(lit, x, y) !== null
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (has(x, y)) continue
        let hit = false
        if (style.shadow.smear) {
          for (let dy = 0; dy <= sy && !hit; dy++)
            for (let dx = 0; dx <= sx; dx++)
              if ((dx || dy) && has(x - dx, y - dy)) {
                hit = true
                break
              }
        } else hit = has(x - sx, y - sy)
        if (hit) out.rgba.set(style.colour, (y * w + x) * 4)
      }
  }
  return out
}
