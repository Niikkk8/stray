// Puts sprite art on a fixed-size canvas with its sticker edge and shadow.
import { blank, blit, bbox, crop } from '../engine/image.mjs'
import { sticker, SPRITE_STICKER } from '../engine/sticker.mjs'

// Crops `art` to its pixels, centres it on a cw x ch canvas (or sits it near the bottom with align:
// 'bottom'), leaving room for the edge (1 px) and shadow (sx, sy), then adds the sticker look.
export function place(art, cw, ch, { edge = true, shadow = true, sx = 1, sy = 1, align = 'center' } = {}) {
  art = crop(art, bbox(art))
  const e = edge ? 1 : 0,
    fw = art.w + 2 * e + (shadow ? sx : 0),
    fh = art.h + 2 * e + (shadow ? sy : 0)
  if (fw > cw || fh > ch) throw new Error(`art ${art.w}x${art.h} does not fit ${cw}x${ch} with edge and shadow`)
  const ox = ((cw - fw) >> 1) + e
  const oy = align === 'bottom' ? ch - fh + e - (ch - fh > 0 ? 1 : 0) : ((ch - fh) >> 1) + e
  return sticker(blit(blank(cw, ch), art, ox, oy), SPRITE_STICKER, { edge, shadow: shadow && [sx, sy] })
}
