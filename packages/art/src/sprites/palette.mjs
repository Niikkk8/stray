// Palette and grid parser shared by items, effects, UI and scene sprites.
// Every ramp runs 0 (darkest, used for outlines) to 4 (highlight). Light comes from the top left.
import { blank, hexToRgb } from '../engine/image.mjs'
import { SPRITE_STICKER } from '../engine/sticker.mjs'

export const RAMPS = {
  r: ['#3d1426', '#7a1f35', '#b8323f', '#e3574a', '#ff9478'], // red
  c: ['#4a3431', '#8c6656', '#c9a184', '#ecd5b4', '#fff6e0'], // cream
  b: ['#16243f', '#24467a', '#3a74b0', '#62a8d9', '#b4e2f7'], // blue
  g: ['#3f2410', '#8a4e17', '#d18b22', '#f5c13c', '#fff0a3'], // gold
  n: ['#23222f', '#4c4c63', '#7e819a', '#b6bacb', '#eceef5'], // grey
  v: ['#142a22', '#245a36', '#3e8f43', '#79c45a', '#c8ef8f'], // green
  w: ['#2e1a14', '#5c3322', '#8f5433', '#c2834f', '#e8b679'], // wood brown
  t: ['#3b1812', '#7d321f', '#bb5430', '#e57f45', '#ffb57a'], // terracotta orange
  p: ['#3d1433', '#7a2458', '#c43f78', '#f2709b', '#ffbfd2'], // pink
  y: ['#4a3a0c', '#8f7414', '#d6b31e', '#f7e04a', '#fffbb8'], // lemon yellow
  q: ['#173834', '#2f615c', '#4f8a82', '#7db5ac', '#c4e6df'] // teal, the wall of the settings window
}
export const INK = '#1c1424'
export const WHITE = '#ffffff'

// Every colour a sprite may contain, as [r, g, b, a]: the ramps, ink, white and the drop shadow.
export function declaredPalette() {
  const out = [[...hexToRgb(INK), 255], [...hexToRgb(WHITE), 255], SPRITE_STICKER.colour]
  for (const r of Object.values(RAMPS)) for (const c of r) out.push([...hexToRgb(c), 255])
  return out
}

// Grid characters: '0'-'4' = first ramp, 'a'-'e' second, 'f'-'j' third, 'k'-'o' fourth, 'p'-'t' fifth.
// Fixed: '.' or ' ' transparent, 'K' ink, 'W' white.
const SLOTS = ['01234', 'abcde', 'fghij', 'klmno', 'pqrst']
function charMap(ramps) {
  const m = { K: hexToRgb(INK), W: hexToRgb(WHITE) }
  ramps.forEach((r, i) => {
    if (!RAMPS[r]) throw new Error(`unknown ramp ${r}`)
    ;[...SLOTS[i]].forEach((ch, k) => {
      m[ch] = hexToRgb(RAMPS[r][k])
    })
  })
  return m
}

// Parses a text grid into an image. Rows may be ragged: they are padded on the right.
export function parse(text, ramps, name = '?') {
  const rows = text
    .replace(/^\n+|\s+$/g, '')
    .split('\n')
    .map((r) => r.replace(/[.\s]+$/, ''))
  const w = Math.max(...rows.map((r) => r.length)),
    im = blank(w, rows.length),
    m = charMap(ramps)
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === '.' || ch === ' ') return
      const c = m[ch]
      if (!c) throw new Error(`${name}: char '${ch}' at ${x},${y} has no colour (ramps ${ramps.join(',')})`)
      im.rgba.set([...c, 255], (y * w + x) * 4)
    })
  )
  return im
}
