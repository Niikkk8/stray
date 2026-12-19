// The icon script is plain JavaScript run before packaging; these tests load it and check its output.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

interface Img {
  w: number
  h: number
  rgba: Buffer
}
interface IconModule {
  ICON_SIZES: number[]
  cropToContent(img: Img, margin?: number): Img
  resizeSquare(img: Img, size: number): Img
  buildIco(entries: { size: number; png: Buffer }[]): Buffer
  renderIcons(source: Img): { ico: Buffer; png: Buffer }
}
const load = async (): Promise<IconModule> =>
  (await import(pathToFileURL(join(resolve(__dirname, '..', '..'), 'scripts', 'icon.mjs')).href)) as IconModule

/** A 40 x 40 frame with an opaque 10 x 20 block off centre. */
function frame(): Img {
  const rgba = Buffer.alloc(40 * 40 * 4)
  for (let y = 5; y < 25; y++) for (let x = 20; x < 30; x++) rgba.set([200, 100, 50, 255], (y * 40 + x) * 4)
  return { w: 40, h: 40, rgba }
}

test('cropToContent returns a square that contains the visible block with a margin', async () => {
  const { cropToContent } = await load()
  const c = cropToContent(frame(), 0.1)
  assert.equal(c.w, c.h)
  assert.ok(c.w >= 20 && c.w <= 26, `side ${c.w}`)
  let visible = 0
  for (let i = 3; i < c.rgba.length; i += 4) if ((c.rgba[i] ?? 0) > 0) visible++
  assert.equal(visible, 200)
})

test('cropToContent refuses an empty frame', async () => {
  const { cropToContent } = await load()
  assert.throws(() => cropToContent({ w: 4, h: 4, rgba: Buffer.alloc(64) }), /no visible pixels/)
})

test('resizeSquare keeps the colour of a solid block and does not bleed transparent black into it', async () => {
  const { resizeSquare } = await load()
  const img: Img = { w: 8, h: 8, rgba: Buffer.alloc(8 * 8 * 4) }
  for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) img.rgba.set([200, 100, 50, 255], (y * 8 + x) * 4)
  const small = resizeSquare(img, 4)
  assert.deepEqual([...small.rgba.subarray(0, 4)], [200, 100, 50, 255])
  assert.equal(small.rgba[3 + 4 * 3], 0)
})

test('buildIco writes a valid directory with one PNG per size', async () => {
  const { buildIco } = await load()
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  const ico = buildIco([
    { size: 16, png },
    { size: 256, png }
  ])
  assert.equal(ico.readUInt16LE(0), 0)
  assert.equal(ico.readUInt16LE(2), 1)
  assert.equal(ico.readUInt16LE(4), 2)
  assert.equal(ico[6], 16)
  assert.equal(ico[22], 0)
  assert.equal(ico.readUInt32BE(ico.readUInt32LE(6 + 12)), 0x89504e47)
  assert.equal(ico.length, 6 + 32 + png.length * 2)
})

test('renderIcons produces every size and a 256 px PNG', async () => {
  const { renderIcons, ICON_SIZES } = await load()
  const { ico, png } = renderIcons(frame())
  assert.equal(ico.readUInt16LE(4), ICON_SIZES.length)
  assert.equal(png.readUInt32BE(16), 256)
  assert.equal(png.readUInt32BE(20), 256)
})
