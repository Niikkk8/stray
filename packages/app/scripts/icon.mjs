// Draws the app icon from the ginger cat's first idle frame: build/icon.png (256 px) and
// build/icon.ico (16, 24, 32, 48, 64, 128 and 256 px, each stored as PNG). Runs before `npm run dist`,
// so the icon always matches the art; build/ is git-ignored.
//   node scripts/icon.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodePng, encodePng } from '../../art/src/engine/png.mjs'

export const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256]

/** Crops `{ w, h, rgba }` to the box around its visible pixels, as a square with a margin. */
export function cropToContent(img, margin = 0.06) {
  let x0 = img.w,
    y0 = img.h,
    x1 = -1,
    y1 = -1
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.rgba[(y * img.w + x) * 4 + 3] > 0) {
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
        y0 = Math.min(y0, y)
        y1 = Math.max(y1, y)
      }
    }
  }
  if (x1 < 0) throw new Error('icon source has no visible pixels')
  const side = Math.ceil(Math.max(x1 - x0 + 1, y1 - y0 + 1) * (1 + 2 * margin))
  const ox = Math.round((x0 + x1 + 1 - side) / 2)
  const oy = Math.round((y0 + y1 + 1 - side) / 2)
  const rgba = Buffer.alloc(side * side * 4)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const sx = x + ox,
        sy = y + oy
      if (sx < 0 || sy < 0 || sx >= img.w || sy >= img.h) continue
      img.rgba.copy(rgba, (y * side + x) * 4, (sy * img.w + sx) * 4, (sy * img.w + sx) * 4 + 4)
    }
  }
  return { w: side, h: side, rgba }
}

/** Area-average resize of a square image to `size` px, with colour weighted by alpha. */
export function resizeSquare(img, size) {
  const out = Buffer.alloc(size * size * 4)
  const scale = img.w / size
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xa = x * scale,
        xb = (x + 1) * scale,
        ya = y * scale,
        yb = (y + 1) * scale
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        area = 0
      for (let sy = Math.floor(ya); sy < Math.min(img.h, Math.ceil(yb)); sy++) {
        for (let sx = Math.floor(xa); sx < Math.min(img.w, Math.ceil(xb)); sx++) {
          const wgt = (Math.min(xb, sx + 1) - Math.max(xa, sx)) * (Math.min(yb, sy + 1) - Math.max(ya, sy))
          const i = (sy * img.w + sx) * 4
          const al = img.rgba[i + 3] / 255
          r += img.rgba[i] * al * wgt
          g += img.rgba[i + 1] * al * wgt
          b += img.rgba[i + 2] * al * wgt
          a += al * wgt
          area += wgt
        }
      }
      const o = (y * size + x) * 4
      if (a > 0) {
        out[o] = Math.round(r / a)
        out[o + 1] = Math.round(g / a)
        out[o + 2] = Math.round(b / a)
        out[o + 3] = Math.round((a / area) * 255)
      }
    }
  }
  return { w: size, h: size, rgba: out }
}

/** Packs PNG files into one ICO. Each entry is `{ size, png }`; 256 is written as 0, as the format asks. */
export function buildIco(entries) {
  const head = Buffer.alloc(6 + entries.length * 16)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(entries.length, 4)
  let offset = head.length
  entries.forEach(({ size, png }, i) => {
    const p = 6 + i * 16
    head[p] = size >= 256 ? 0 : size
    head[p + 1] = size >= 256 ? 0 : size
    head.writeUInt16LE(1, p + 4)
    head.writeUInt16LE(32, p + 6)
    head.writeUInt32LE(png.length, p + 8)
    head.writeUInt32LE(offset, p + 12)
    offset += png.length
  })
  return Buffer.concat([head, ...entries.map((e) => e.png)])
}

/** Renders the icon files for a decoded source frame. */
export function renderIcons(source) {
  const square = cropToContent(source)
  const entries = ICON_SIZES.map((size) => ({ size, png: encodePng(resizeSquare(square, size)) }))
  return { ico: buildIco(entries), png: entries[entries.length - 1].png }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const strip = decodePng(readFileSync(join(root, 'assets', 'cat', 'ginger', 'idle-right@3x.png')))
  const cell = strip.h
  const frame = { w: cell, h: cell, rgba: Buffer.alloc(cell * cell * 4) }
  for (let y = 0; y < cell; y++) strip.rgba.copy(frame.rgba, y * cell * 4, y * strip.w * 4, y * strip.w * 4 + cell * 4)
  const { ico, png } = renderIcons(frame)
  mkdirSync(join(root, 'build'), { recursive: true })
  writeFileSync(join(root, 'build', 'icon.ico'), ico)
  writeFileSync(join(root, 'build', 'icon.png'), png)
  console.log('wrote build/icon.ico and build/icon.png')
}
