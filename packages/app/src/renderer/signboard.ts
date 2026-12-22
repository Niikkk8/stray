// The sign a cat holds: a chunky pixel card with an icon and, when it asks something, buttons.
// Canvas only, no images: the icons are 8x8 bitmaps in the cat art's own colours.

import type { SignButton } from '../behaviour/notes'

export const INK = '#1B1426'
export const PAPER = '#FFF4DC'
const PAPER_SHADE = '#F0DDB4'
const GINGER = '#E18942'
const GINGER_DARK = '#B8622A'
const MUTED = '#6E5F55'
const KEY = '#FFFCF4'

/** Jersey 10, bundled in static/fonts. A name it has no letters for falls back to Segoe. */
export const PIXEL_FONT = '"Jersey 10", "Segoe UI", system-ui, sans-serif'
/** A canvas does not wait for a font the way a page does. */
export async function loadPixelFont(): Promise<void> {
  await document.fonts.load('20px "Jersey 10"').catch(() => [])
}

const FONT = '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif'

// '#' is ink, 'o' is the colour, '.' is nothing
const ICONS: Record<string, { color: string; rows: string[] }> = {
  break: {
    color: '#B9835A',
    rows: ['..o.o...', '...o.o..', '........', '######..', '#oooo###', '#oooo#.#', '#oooo###', '.####...']
  },
  lunch: {
    color: '#E9A94E',
    rows: ['........', '..####..', '.#oooo#.', '#oooooo#', '########', '#oooooo#', '.######.', '........']
  },
  water: {
    color: '#63B3F0',
    rows: ['...##...', '..#oo#..', '..#oo#..', '.#oooo#.', '#oooooo#', '#oooooo#', '.#oooo#.', '..####..']
  },
  ping: {
    color: '#F4C84A',
    rows: ['...##...', '..#oo#..', '.#oooo#.', '.#oooo#.', '.#oooo#.', '########', '...##...', '........']
  },
  call: {
    color: '#6CC070',
    rows: ['.##.....', '#oo#....', '#oo#....', '.#oo#...', '..#oo##.', '...#ooo#', '....###.', '........']
  },
  gg: {
    color: '#F4C84A',
    rows: ['########', '#oooooo#', '##oooo##', '.#oooo#.', '..####..', '...##...', '..####..', '.######.']
  },
  heart: {
    color: '#F0617A',
    rows: ['........', '.##..##.', '#oo##oo#', '#oooooo#', '#oooooo#', '.#oooo#.', '..#oo#..', '...##...']
  },
  bed: {
    color: '#9D8CF0',
    rows: ['...####.', '..#ooo#.', '.#oo##..', '.#oo#...', '.#oo#...', '.#ooo##.', '..#oooo#', '...####.']
  },
  stretch: {
    color: '#6CC070',
    rows: ['#..##..#', 'o..##..o', '.o.oo.o.', '..oooo..', '...oo...', '...oo...', '..o..o..', '.o....o.']
  },
  eyes: {
    color: '#63B3F0',
    rows: ['........', '..####..', '.#....#.', '#..oo..#', '#..oo..#', '.#....#.', '..####..', '........']
  },
  yes: {
    color: '#6CC070',
    rows: ['........', '.......#', '......#o', '#....#o.', 'o#..#o..', '.o##o...', '..oo....', '........']
  },
  note: {
    color: GINGER,
    rows: ['########', '#oooooo#', '#o####o#', '#oooooo#', '#o###oo#', '#oooooo#', '#oooooo#', '########']
  }
}

export interface DrawnButton {
  key: string
  x: number
  y: number
  w: number
  h: number
}

export interface Board {
  /** where the stick meets the cat */
  cx: number
  bottom: number
  title: string
  sub: string
  icon: string
  buttons: SignButton[]
  /** the title is somebody's own words: smaller, on up to two lines */
  message?: boolean
  /** the button under the pointer */
  hover: string | null
  /** 0 to 1: how far the card has popped in */
  pop: number
}

/** A rectangle with its corners notched off in two steps, so it reads as pixel art. */
function chunky(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, u: number): void {
  ctx.fillRect(x + 2 * u, y, w - 4 * u, h)
  ctx.fillRect(x + u, y + u, w - 2 * u, h - 2 * u)
  ctx.fillRect(x, y + 2 * u, w, h - 4 * u)
}

function icon(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, px: number): void {
  const art = ICONS[name] ?? ICONS['note']!
  art.rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      if (row[i] === '.') continue
      ctx.fillStyle = row[i] === '#' ? INK : art.color
      ctx.fillRect(x + i * px, y + j * px, px, px)
    }
  })
}

/** One of the board's pictures on its own, for the list of signs in Settings. */
export function signIcon(name: string): HTMLCanvasElement {
  const c = Object.assign(document.createElement('canvas'), { width: 8, height: 8 })
  icon(c.getContext('2d')!, name, 0, 0, 1)
  return c
}

/** Breaks text into at most `max` lines of this width; what does not fit ends in dots. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const fits = (t: string): boolean => ctx.measureText(t).width <= width
  const lines: string[] = []
  let rest = [...text]
  while (rest.length && lines.length < max) {
    let n = rest.length
    while (n > 1 && !fits(rest.slice(0, n).join(''))) n--
    if (n < rest.length) {
      // the last line keeps room for the dots, the others end at a word if there is one
      if (lines.length === max - 1) {
        while (n > 1 && !fits(rest.slice(0, n).join('').trimEnd() + '...')) n--
        lines.push(rest.slice(0, n).join('').trimEnd() + '...')
        return lines
      }
      const space = rest.slice(0, n + 1).lastIndexOf(' ')
      if (space > 0) n = space
    }
    lines.push(rest.slice(0, n).join('').trim())
    rest = [...rest.slice(n).join('').trimStart()]
  }
  return lines
}

/** Draws the card inside the screen and returns where its buttons ended up. */
export function drawBoard(ctx: CanvasRenderingContext2D, b: Board, size: number, screenW: number): DrawnButton[] {
  const big = Math.max(15, Math.round(size / 7.5))
  const small = Math.max(11, Math.round(big * 0.68))
  const u = Math.max(2, Math.round(size / 48))
  // the pixel face is drawn on a grid of 10, so its sizes are tens; somebody's own words stay in Segoe
  const fs = b.message ? Math.max(13, Math.round(big * 0.8)) : 10 * u
  const ku = Math.max(2, u - 1)
  const keyFont = `${10 * ku}px ${PIXEL_FONT}`
  const titleFont = b.message ? `600 ${fs}px ${FONT}` : `${fs}px ${PIXEL_FONT}`
  const px = Math.max(2, Math.round(big / 7))
  const iconW = 8 * px
  const subFont = `500 ${small}px ${FONT}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.font = keyFont
  const widths = b.buttons.map((x) => Math.ceil(ctx.measureText(x.label).width) + 12 * ku)
  const gap = 5 * ku
  const row = widths.reduce((a, c) => a + c, 0) + gap * Math.max(0, b.buttons.length - 1)
  ctx.font = subFont
  const subW = b.sub ? Math.ceil(ctx.measureText(b.sub).width) : 0
  ctx.font = titleFont
  const lines = b.message ? wrap(ctx, b.title, Math.max(200, size * 2.2), 2) : [b.title]
  const lineH = Math.round(fs * 1.25)
  const titleW = Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width)))
  const head = iconW + 4 * u + Math.max(titleW, subW)
  const pad = 6 * u
  const w = Math.max(head, row) + pad * 2
  const headH = fs + (lines.length - 1) * lineH + (b.sub ? small + 2 * u : 0)
  const bh = 14 * ku
  const h = headH + pad * 2 + (b.buttons.length ? bh + 4 * u : 0)
  const x = Math.round(Math.min(Math.max(b.cx - w / 2, 2 * u), screenW - w - 3 * u))
  const rise = Math.round((1 - b.pop) * 10)
  const y = Math.round(Math.max(b.bottom - h - 4 * u, 2 * u)) + rise

  ctx.save()
  ctx.globalAlpha = Math.min(1, 0.25 + b.pop)
  // stick, shadow, outline, paper
  ctx.fillStyle = INK
  ctx.fillRect(Math.round(b.cx) - u, y + h, u * 3, Math.max(0, b.bottom - y - h + size * 0.16))
  ctx.fillStyle = '#8A5A34'
  ctx.fillRect(Math.round(b.cx), y + h, u, Math.max(0, b.bottom - y - h + size * 0.16))
  ctx.fillStyle = 'rgba(12, 8, 20, 0.28)'
  chunky(ctx, x + 2 * u, y + 3 * u, w, h, u)
  ctx.fillStyle = INK
  chunky(ctx, x - u, y - u, w + 2 * u, h + 2 * u, u)
  ctx.fillStyle = PAPER
  chunky(ctx, x, y, w, h, u)
  ctx.fillStyle = PAPER_SHADE
  ctx.fillRect(x + u, y + h - 2 * u, w - 2 * u, u)

  const left = x + Math.round((w - head) / 2)
  icon(ctx, b.icon, left, y + pad + Math.round((headH - iconW) / 2), px)
  const tx = left + iconW + 4 * u
  ctx.fillStyle = INK
  ctx.font = titleFont
  lines.forEach((l, i) => ctx.fillText(l, tx, y + pad + fs / 2 + i * lineH))
  if (b.sub) {
    ctx.fillStyle = MUTED
    ctx.font = subFont
    ctx.fillText(b.sub, tx, y + pad + headH - small / 2)
  }

  const out: DrawnButton[] = []
  let bx = x + Math.round((w - row) / 2)
  const by = y + pad + headH + 4 * u
  const primary = b.buttons.some((x) => x.key === 'yes') ? 'yes' : b.buttons[0]?.key
  ctx.font = keyFont
  ctx.textAlign = 'center'
  b.buttons.forEach((btn, i) => {
    const bw = widths[i]!
    const main = btn.key === primary
    const over = b.hover === btn.key
    // the same key as the buttons in the windows: a frame, a face and a lip
    ctx.fillStyle = INK
    ctx.fillRect(bx, by - ku, bw, bh + 2 * ku)
    ctx.fillRect(bx - ku, by, bw + 2 * ku, bh)
    ctx.fillStyle = main ? GINGER_DARK : '#D9C49A'
    ctx.fillRect(bx, by, bw, bh)
    ctx.fillStyle = main ? (over ? '#F09A55' : GINGER) : over ? '#FFFFFF' : KEY
    ctx.fillRect(bx, by, bw, bh - 2 * ku)
    ctx.fillStyle = INK
    ctx.fillText(btn.label, bx + bw / 2, by + bh / 2 - ku)
    out.push({ key: btn.key, x: bx - ku, y: by - ku, w: bw + 2 * ku, h: bh + 2 * ku })
    bx += bw + gap
  })
  ctx.restore()
  ctx.textAlign = 'left'
  return out
}
