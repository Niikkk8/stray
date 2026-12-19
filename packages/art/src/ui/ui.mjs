// UI sprites for the Stray app. Same grid rules as items.mjs.
// Plain rounded frames (bubbles, buttons, toggle track) come from roundRect() so every corner
// uses the same hand-picked pixel curve; icons, badge, cursor, knob and bubble tail are drawn by hand.

// Pixel curves for rounded corners: transparent pixels per row, from the corner inwards.
const CURVES = { 1: [1], 2: [2, 1], 3: [3, 1, 1], 4: [4, 2, 1, 1], 5: [5, 3, 2, 1, 1] }

// Rounded rectangle as a grid string. o outline, hi top/left inner ring, fill, lo bottom/right inner ring,
// lip: extra bottom rows (a 3D button edge) drawn in `lipc` inside the outline.
export function roundRect(w, h, r, { o = '0', hi = '4', fill = '3', lo = '2', lip = 0, lipc = '1' } = {}) {
  const cur = CURVES[r] || []
  const skip = (y) => (y < cur.length ? cur[y] : y >= h - cur.length ? cur[h - 1 - y] : 0)
  const rows = []
  for (let y = 0; y < h; y++) {
    let row = ''
    const s = skip(y)
    for (let x = 0; x < w; x++) {
      if (x < s || x >= w - s) {
        row += '.'
        continue
      }
      const edge =
        y === 0 ||
        y === h - 1 ||
        x === s ||
        x === w - 1 - s ||
        skip(y - 1) > x ||
        skip(y - 1) > w - 1 - x ||
        skip(y + 1) > x ||
        skip(y + 1) > w - 1 - x
      if (edge) {
        row += o
        continue
      }
      if (lip && y >= h - 1 - lip) {
        row += lipc
        continue
      }
      const s1 = skip(y - 1),
        s2 = skip(y + 1)
      const top = y === 1 || s1 > x - 1 || s1 > w - 2 - x,
        left = x === s + 1
      const bottom = y === h - 2 - lip || s2 > x - 1 || s2 > w - 2 - x,
        right = x === w - 2 - s
      row += (top || left) && !(bottom && !top) ? hi : bottom || right ? lo : fill
    }
    rows.push(row)
  }
  return rows.join('\n')
}

export const TRAY = {
  ramps: ['t', 'p'],
  16: `
.11........11
.141......131
.1c41111113c1
14c44433333c20
14444333333320
14WK33333WK220
14KK33332KK220
1c3333dd222c20
13333122122220
.133321122220
..1222222220
...00000000
`,
  24: `
.11..............11
.141............131
.1c41..........13c1
.1cc411111111113cc1
14ccc4444433333ccc20
14444444433333333320
14444444333333333220
1444WKK33333333WKK220
1444KKK33333333KKK220
1444KKK33333332KKK220
1c44333333d3322222c20
1cc3333333dd22222cc20
13c33333133122222c220
.1333333311112222220
..133333322222222220
...1222222222222220
....00000000000000
`,
  32: `
..1....................1..
.141..................131.
.1c41................13c1.
.1cc41..............13cc1.
.1ccc4111111111111113ccc1.
14cccc44444443333333cccc20
14ccc4444441111333333ccc20
14444444444311333333333320
14444444443331333333333220
14444KK443333333333KK32220
1444KWKK3333333333KWKK2220
1444KKKK3333333333KKKK2220
1444KKKK3333333333KKKK2220
14444KK333333333332KK22220
14cc33333333dd33322222cc20
1c433333333311332222222c20
.133333333313312222222220.
..13333333331122222222220
...12222222222222222220...
....000000000000000000....
`
}

// Speech bubble 9-slice sources: [w, h, radius]. Centre row/column is the stretch strip.
export const BUBBLES = { s: [9, 9, 2], m: [13, 13, 3], l: [17, 17, 5] }
export const BUBBLE_STYLE = { o: '0', hi: 'W', fill: '4', lo: '3' }

// Tail that sits under the bubble's bottom edge (overlaps its outline by one row).
export const BUBBLE_TAIL = `
04444440
.03440
.0340
.030
.00
.0
`

// Friend-code badge frame: gold border, cat ears on the top corners, cream window for the code.
export const BADGE = {
  ramps: ['g', 'c', 'p'],
  grid: `
..1.........1
.141.......131
.1h411111113h1
1h44444444443h0
143333333333320
143111111111320
1431eeeeeee1320
1431eeeeeee1320
1431eeeeeee1320
143111111111320
133333333333220
122222222222210
.0000000000000
`,
  centre: [7, 7]
}

// Buttons: [w, h, radius], states share the frame and change tones. The pressed one drops by a pixel.
export const BUTTON = { w: 13, h: 13, r: 3 }
export const BUTTON_STATES = {
  normal: { ramps: ['b'], o: '0', hi: '4', fill: '3', lo: '2', lip: 2, lipc: '1' },
  hover: { ramps: ['b'], o: '0', hi: 'W', fill: '4', lo: '3', lip: 2, lipc: '1' },
  pressed: { ramps: ['b'], o: '0', hi: '1', fill: '2', lo: '3', lip: 0, lipc: '1', drop: 2 }
}

// Cursor: a paw print with pink beans. Hotspot is the middle of the top-left toe.
export const CURSOR = {
  ramps: ['p'],
  hotspot: [5, 2],
  grid: `
....KK....KK
...K43K..K43K
...K32K..K32K
....KK....KK
.KK..........KK
K43K........K43K
K32K..KKKK..K32K
.KK..K4433K..KK
....K443333K
...K43333332K
...K33333322K
...K3332K322K
....KKKK.KKK
`
}

// Toggle: inset track plus a round knob.
export const KNOB = `
..1111
.1WW441
1WW44432
1W444432
14444332
13443322
.133220
..0000
`
export const TOGGLE = { w: 20, h: 10, r: 4 }
