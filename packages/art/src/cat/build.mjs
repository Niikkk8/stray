// Builds the cat into <dist>/cat:
//   <coat>/<anim>-<right|left>.png          horizontal strip, one 96 x 96 frame per cell
//   <coat>/<anim>-<right|left>@3x.png       nearest-neighbour 3x
//   overlays/<accessory>/<anim>-<dir>.png   accessory layer: draw over the cat strip, same cells
//   manifest.json
// Left-facing frames are not mirrored images: render(frame, 'left') mirrors the model and shades it
// again, so the light still comes from the top left.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { render, toImage, SIZE } from '../engine/render.mjs'
import { blank, blit, scaleUp, diff, rgbToHex } from '../engine/image.mjs'
import { encodePng } from '../engine/png.mjs'
import { WHITE, CAT_STICKER } from '../engine/sticker.mjs'
import { COATS, COAT_KEYS, FIXED, palette } from './palette.mjs'
import { ANIMS, withAccessory } from './animations.mjs'
import { ACCESSORY_KEYS } from '../accessories/index.mjs'

export const SCALE = 3
const DIRS = ['right', 'left']

const strip = (imgs) => {
  const s = blank(SIZE * imgs.length, SIZE)
  imgs.forEach((im, i) => blit(s, im, i * SIZE, 0))
  return s
}
const mirrorPoint = ([x, y]) => [SIZE - 1 - x, y]

export function buildCat(dist) {
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(dist, { recursive: true })
  const files = []
  const save = (rel, img, meta) => {
    const big = scaleUp(img, SCALE),
      relBig = rel.replace(/\.png$/, `@${SCALE}x.png`)
    for (const [file, im] of [
      [rel, img],
      [relBig, big]
    ]) {
      mkdirSync(dirname(join(dist, file)), { recursive: true })
      writeFileSync(join(dist, file), encodePng(im))
    }
    files.push(
      { file: rel, width: img.w, height: img.h, scale: 1, ...meta },
      { file: relBig, width: big.w, height: big.h, scale: SCALE, ...meta }
    )
  }

  // Geometry and shading do not depend on the coat: render each frame once per direction, then colour it per coat.
  const keyed = {}
  for (const [anim, a] of Object.entries(ANIMS))
    for (const dir of DIRS) keyed[`${anim}-${dir}`] = a.frames.map((f) => render(f, dir))
  const frames = {}
  for (const coat of COAT_KEYS) {
    const pal = palette(coat)
    frames[coat] = {}
    for (const anim of Object.keys(ANIMS))
      for (const dir of DIRS) {
        const imgs = keyed[`${anim}-${dir}`].map((k) => toImage(k, pal))
        frames[coat][`${anim}-${dir}`] = imgs
        save(`${coat}/${anim}-${dir}.png`, strip(imgs), { kind: 'cat', coat, anim, dir, frames: imgs.length })
      }
  }

  // Accessory overlays: the pixels that change when the accessory is added. The renderer never lets an
  // accessory touch a cat pixel, so one overlay fits every coat; this is checked here.
  for (const acc of ACCESSORY_KEYS)
    for (const [anim, a] of Object.entries(ANIMS))
      for (const dir of DIRS) {
        const withAcc = a.frames.map((f) => render(withAccessory(f, acc), dir))
        const byCoat = COAT_KEYS.map((coat) => {
          const pal = palette(coat)
          return withAcc.map((k, i) => diff(frames[coat][`${anim}-${dir}`][i], toImage(k, pal)))
        })
        byCoat.forEach((imgs, ci) =>
          imgs.forEach((im, fi) => {
            if (Buffer.compare(im.rgba, byCoat[0][fi].rgba))
              throw new Error(`${acc} overlay on ${anim}-${dir}-${fi} differs for ${COAT_KEYS[ci]}`)
          })
        )
        save(`overlays/${acc}/${anim}-${dir}.png`, strip(byCoat[0]), {
          kind: 'overlay',
          accessory: acc,
          anim,
          dir,
          frames: byCoat[0].length
        })
      }

  const coatColours = (coat) => [...new Set(Object.values(palette(coat)).map((h) => h.toUpperCase()))]
  const manifest = {
    frameSize: [SIZE, SIZE],
    scales: [1, SCALE],
    directions: DIRS,
    light: 'top left in both directions: left-facing frames are re-shaded, not mirrored',
    note: 'Strips are horizontal: frame i is the cell at x = i * frameWidth. Anchors are in 1x pixels from the top left of the frame; multiply by the scale for @3x. Overlays line up cell for cell with the cat strips.',
    sticker: { white: rgbToHex(WHITE), shadow: { color: rgbToHex(CAT_STICKER.colour), alpha: CAT_STICKER.colour[3] } },
    coats: Object.fromEntries(COAT_KEYS.map((c) => [c, { name: COATS[c].name, colours: coatColours(c) }])),
    overlayColours: [...new Set(Object.values(FIXED).map((h) => h.toUpperCase()))],
    accessories: ACCESSORY_KEYS,
    animations: Object.fromEntries(
      Object.entries(ANIMS).map(([anim, a]) => [
        anim,
        {
          fps: a.fps,
          loop: a.loop,
          frameCount: a.frames.length,
          strips: Object.fromEntries(DIRS.map((d) => [d, `<coat>/${anim}-${d}.png`])),
          overlays: Object.fromEntries(DIRS.map((d) => [d, `overlays/<accessory>/${anim}-${d}.png`])),
          frames: a.frames.map((f, i) => ({
            name: `${anim}-${i}`,
            x: i * SIZE,
            y: 0,
            w: SIZE,
            h: SIZE,
            anchors: {
              right: f.anchors,
              left: Object.fromEntries(Object.entries(f.anchors).map(([k, p]) => [k, mirrorPoint(p)]))
            }
          }))
        }
      ])
    ),
    files
  }
  writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return manifest
}
