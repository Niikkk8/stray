// The sign a cat holds: a chunky pixel card with an icon and, when it asks something, buttons.
// Canvas only, no images: the icons are 8x8 bitmaps in the cat art's own colours.

import type { SignButton } from '../behaviour/notes'

const INK = '#1B1426'
const PAPER = '#FFF4DC'
const PAPER_SHADE = '#F0DDB4'
const GINGER = '#E18942'
const GINGER_DARK = '#B8622A'
const MUTED = '#6E5F55'
const PALE = '#EFE4D0'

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

/** Draws the card inside the screen and returns where its buttons ended up. */
export function drawBoard(ctx: CanvasRenderingContext2D, b: Board, size: number, screenW: number): DrawnButton[] {
  const fs = Math.max(15, Math.round(size / 7.5))
  const small = Math.max(11, Math.round(fs * 0.68))
  const u = Math.max(2, Math.round(size / 48))
  const px = Math.max(2, Math.round(fs / 7))
  const iconW = 8 * px
  const font = (s: number, weight: number): string => `${weight} ${s}px ${FONT}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.font = font(small, 600)
  const widths = b.buttons.map((x) => Math.ceil(ctx.measureText(x.label).width) + small * 2)
  const row = widths.reduce((a, c) => a + c, 0) + 3 * u * Math.max(0, b.buttons.length - 1)
  const subW = b.sub ? Math.ceil(ctx.measureText(b.sub).width) : 0
  ctx.font = font(fs, 700)
  const titleW = Math.ceil(ctx.measureText(b.title).width)
  const head = iconW + 4 * u + Math.max(titleW, subW)
  const pad = 6 * u
  const w = Math.max(head, row) + pad * 2
  const headH = fs + (b.sub ? small + 2 * u : 0)
  const bh = small + 4 * u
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
  ctx.font = font(fs, 700)
  ctx.fillText(b.title, tx, y + pad + fs / 2)
  if (b.sub) {
    ctx.fillStyle = MUTED
    ctx.font = font(small, 500)
    ctx.fillText(b.sub, tx, y + pad + fs + 2 * u + small / 2)
  }

  const out: DrawnButton[] = []
  let bx = x + Math.round((w - row) / 2)
  const by = y + pad + headH + 4 * u
  const primary = b.buttons.length === 3 ? 'yes' : b.buttons[0]?.key
  ctx.font = font(small, 700)
  ctx.textAlign = 'center'
  b.buttons.forEach((btn, i) => {
    const bw = widths[i]!
    const main = btn.key === primary
    const over = b.hover === btn.key
    const lift = over ? u : 0
    ctx.fillStyle = main ? GINGER_DARK : '#CDBB97'
    chunky(ctx, bx, by + u, bw, bh, u)
    ctx.fillStyle = main ? (over ? '#F29C55' : GINGER) : over ? '#FFFFFF' : PALE
    chunky(ctx, bx, by - lift, bw, bh, u)
    ctx.fillStyle = INK
    ctx.fillText(btn.label, bx + bw / 2, by - lift + bh / 2 + 1)
    out.push({ key: btn.key, x: bx, y: by - u, w: bw, h: bh + 2 * u })
    bx += bw + 3 * u
  })
  ctx.restore()
  ctx.textAlign = 'left'
  return out
}
