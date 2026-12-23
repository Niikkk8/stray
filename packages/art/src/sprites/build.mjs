// Builds every non-cat sprite (items, carried items, effects, UI, scene kit) into <dist>/fx:
// <name>.png, <name>@3x.png and manifest.json.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { blank, blit, scaleUp, tileX, setPixel, hexToRgb } from '../engine/image.mjs'
import { encodePng } from '../engine/png.mjs'
import { sticker, SPRITE_STICKER } from '../engine/sticker.mjs'
import { place } from './place.mjs'
import { RAMPS, declaredPalette, parse } from './palette.mjs'
import { LEDGE, DESK, TASKBAR, WINDOW } from '../scene/scene.mjs'
import { HOUSE } from '../scene/house.mjs'
import { ITEMS } from '../items/items.mjs'
import { EFFECTS, PAW } from '../effects/effects.mjs'
import {
  TRAY,
  BUBBLES,
  BUBBLE_STYLE,
  BUBBLE_TAIL,
  BADGE,
  BUTTON,
  BUTTON_STATES,
  CURSOR,
  KNOB,
  TOGGLE,
  roundRect
} from '../ui/ui.mjs'

export const SCALE = 3
const GROUPS = {
  items: 'Items (32 px sticker)',
  carried: 'Carried in mouth (16 px)',
  effects: 'Effects',
  ui: 'UI',
  scene: 'Scene kit',
  house: 'The house of the friends list'
}

const INK_N = [...hexToRgb(RAMPS.n[0]), 255]
const shadowed = (art, sx, sy) =>
  sticker(blit(blank(art.w + sx, art.h + sy), art, 0, 0), SPRITE_STICKER, { edge: false, shadow: [sx, sy] })
// A 9-slice source keeps its hard shadow inside the image; slice = [top, right, bottom, left].
function nineSlice(art, cx, cy) {
  const img = shadowed(art, 1, 1)
  return { img, slice: [cy, img.w - cx - 1, img.h - cy - 1, cx] }
}

// Every sprite as { name, group, img, meta }.
export function buildSprites() {
  const out = []
  const add = (name, group, img, meta = {}) => out.push({ name, group, img, meta })

  // Items: the 32 px sticker and, for most, a 16 px version carried in the mouth.
  for (const [id, item] of Object.entries(ITEMS)) {
    for (const [variant, grid] of Object.entries(item)) {
      if (variant === 'ramps' || variant === 'align' || variant === 'steam') continue
      const carried = variant.startsWith('small')
      const suffix = variant === 'big' ? '' : variant === 'small' ? '-carry' : `-${variant.replace('small', 'carry')}`
      const art = parse(grid, item.ramps, `${id}.${variant}`)
      const img = carried
        ? place(art, 16, 16, { edge: false, shadow: false })
        : place(art, 32, 32, { align: item.align })
      add(`item-${id}${suffix}`, carried ? 'carried' : 'items', img, { item: id, sticker: !carried })
    }
  }

  // Mug steam: overlay frames on the mug's own 32 x 32 canvas, positioned from the mug's art origin.
  {
    const mug = ITEMS.mug,
      art = parse(mug.big, mug.ramps, 'mug')
    const ox = ((32 - (art.w + 3)) >> 1) + 1,
      oy = 32 - (art.h + 3)
    mug.steam.forEach((g, i) => {
      const steam = parse(g, ['n'], `mug.steam${i}`)
      add(`item-mug-steam-${i + 1}`, 'items', blit(blank(32, 32), steam, ox + 3, oy + 3 - steam.h), {
        item: 'mug',
        overlay: 'item-mug',
        frame: i + 1,
        frames: 2
      })
    })
  }

  for (const [id, fx] of Object.entries(EFFECTS)) {
    const [w, h] = fx.size,
      n = fx.frames.length
    fx.frames.forEach((g, i) => {
      const img = place(parse(g, fx.ramps, `${id}.${i}`), w, h, {
        edge: fx.sticker,
        shadow: fx.sticker,
        align: fx.align
      })
      add(n > 1 ? `fx-${id}-${i + 1}` : `fx-${id}`, 'effects', img, { effect: id, frame: i + 1, frames: n })
    })
  }

  // Paw trail: the same stamp fresh, in a faded tone, then with half and a quarter of its pixels.
  {
    const base = parse(PAW, ['w'], 'paw')
    const tone = parse(PAW.replace(/1/g, 'x').replace(/0/g, '1').replace(/x/g, '2'), ['w'], 'paw2')
    const thin = (im, keep) => {
      const o = blank(im.w, im.h)
      for (let y = 0; y < im.h; y++)
        for (let x = 0; x < im.w; x++)
          if (keep(x, y)) im.rgba.copy(o.rgba, (y * im.w + x) * 4, (y * im.w + x) * 4, (y * im.w + x) * 4 + 4)
      return o
    }
    ;[base, tone, thin(tone, (x, y) => (x + y) % 2 === 0), thin(tone, (x, y) => x % 2 === 0 && y % 2 === 0)].forEach(
      (v, i) =>
        add(`fx-paw-${i + 1}`, 'effects', place(v, 18, 14, { edge: false, shadow: false }), {
          effect: 'paw',
          frame: i + 1,
          frames: 4,
          note: 'trail, 1 fresh to 4 nearly gone'
        })
    )
  }

  // UI
  for (const size of [16, 24, 32]) {
    add(
      `ui-tray-${size}`,
      'ui',
      place(parse(TRAY[size], TRAY.ramps, `tray${size}`), size, size, { edge: size === 32, shadow: false }),
      { size }
    )
  }
  for (const [k, [w, h, r]] of Object.entries(BUBBLES)) {
    const n = nineSlice(parse(roundRect(w, h, r, BUBBLE_STYLE), ['n'], `bubble-${k}`), w >> 1, h >> 1)
    add(`ui-bubble-${k}`, 'ui', n.img, { nineSlice: n.slice })
  }
  add(
    'ui-bubble-tail',
    'ui',
    sticker(blit(blank(10, 8), parse(BUBBLE_TAIL, ['n'], 'tail'), 0, 0), SPRITE_STICKER, { edge: false }),
    { note: 'place under a bubble, top row overlapping its bottom outline' }
  )
  {
    const n = nineSlice(parse(BADGE.grid, BADGE.ramps, 'badge'), ...BADGE.centre)
    add('ui-badge', 'ui', n.img, { nineSlice: n.slice })
  }
  for (const [state, st] of Object.entries(BUTTON_STATES)) {
    const { w, h, r } = BUTTON
    const face = parse(roundRect(w, h - (st.drop || 0), r, st), st.ramps, `button-${state}`)
    const n = nineSlice(blit(blank(w, h), face, 0, st.drop || 0), w >> 1, h >> 1)
    add(`ui-button-${state}`, 'ui', n.img, { nineSlice: n.slice, state })
  }
  {
    const art = blit(blank(18, 16), parse(CURSOR.grid, CURSOR.ramps, 'cursor'), 1, 1)
    add('ui-cursor-paw', 'ui', sticker(art, SPRITE_STICKER), {
      hotspot: [CURSOR.hotspot[0] + 1, CURSOR.hotspot[1] + 1]
    })
  }
  for (const [state, ramp, kx] of [
    ['off', 'n', 0],
    ['on', 'v', TOGGLE.w - 8]
  ]) {
    const track = parse(
      roundRect(TOGGLE.w, TOGGLE.h, TOGGLE.r, { o: '0', hi: '1', fill: '2', lo: '3' }),
      [ramp],
      'track'
    )
    const art = blit(
      blit(blank(TOGGLE.w, TOGGLE.h), track, 0, 0),
      parse(KNOB, ['n'], 'knob'),
      kx + (state === 'on' ? 0 : 1),
      1
    )
    add(`ui-toggle-${state}`, 'ui', place(art, TOGGLE.w + 3, TOGGLE.h + 3), { state })
  }

  // Scene kit
  for (const part of ['left', 'mid', 'right']) {
    add(`scene-ledge-${part}`, 'scene', shadowed(parse(LEDGE[part], LEDGE.ramps, `ledge-${part}`), 0, 1), {
      tile: part === 'mid' ? 'repeat-x' : undefined,
      standY: 1,
      note: 'cat feet go on row 1'
    })
  }
  add('scene-desk-corner', 'scene', shadowed(parse(DESK.grid, DESK.ramps, 'desk'), 1, 1), { standY: 1 })
  for (const part of ['tile', 'start', 'tray']) {
    add(`scene-taskbar-${part}`, 'scene', parse(TASKBAR[part], TASKBAR.ramps, `taskbar-${part}`), {
      tile: part === 'tile' ? 'repeat-x' : undefined
    })
  }
  add('scene-window-title-left', 'scene', parse(WINDOW.left, WINDOW.ramps, 'wl'))
  const titleMid = parse(WINDOW.mid, WINDOW.ramps, 'wm')
  add('scene-window-title-mid', 'scene', titleMid, { tile: 'repeat-x' })
  {
    // The right end is the middle tile with a rounded top-right corner, a closed side and three buttons.
    const right = tileX(titleMid, 30)
    for (let y = 0; y < 12; y++) setPixel(right, 29, y, y < 2 ? null : INK_N)
    setPixel(right, 28, 0, null)
    setPixel(right, 28, 1, INK_N)
    ;['min', 'max', 'close'].forEach((b, i) => blit(right, parse(WINDOW.buttons[b], WINDOW.ramps, b), 3 + i * 8, 3))
    add('scene-window-title-right', 'scene', right)
  }
  {
    const body = parse(roundRect(9, 9, 0, { o: '0', hi: '4', fill: '4', lo: '3' }), ['n'], 'wbody')
    const n = nineSlice(body, 4, 4)
    add('scene-window-body', 'scene', n.img, { nineSlice: n.slice, note: 'hangs under the title bar' })
  }
  for (const [name, img] of Object.entries(HOUSE)) add(`house-${name}`, 'house', img)
  return out
}

export function writeSprites(sprites, dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const manifest = {
    note: 'Stray non-cat sprites. 1x is the source of truth; @3x is a nearest-neighbour upscale. Light from the top left.',
    scale: SCALE,
    palette: declaredPalette().map(
      (c) =>
        '#' +
        c
          .slice(0, 3)
          .map((v) => v.toString(16).padStart(2, '0'))
          .join('') +
        (c[3] === 255 ? '' : c[3].toString(16).padStart(2, '0'))
    ),
    sprites: [],
    animations: {}
  }
  for (const s of sprites) {
    writeFileSync(join(dir, `${s.name}.png`), encodePng(s.img))
    writeFileSync(join(dir, `${s.name}@${SCALE}x.png`), encodePng(scaleUp(s.img, SCALE)))
    const m = Object.fromEntries(Object.entries(s.meta).filter(([, v]) => v !== undefined))
    manifest.sprites.push({
      name: s.name,
      group: s.group,
      file: `${s.name}.png`,
      file3x: `${s.name}@${SCALE}x.png`,
      width: s.img.w,
      height: s.img.h,
      ...m
    })
    if (m.frames > 1) {
      const key = m.effect ? m.effect : `${m.item}-steam`
      ;(manifest.animations[key] ||= { frames: m.frames, files: [] }).files.push(`${s.name}.png`)
    }
  }
  manifest.counts = Object.fromEntries(Object.keys(GROUPS).map((g) => [g, sprites.filter((s) => s.group === g).length]))
  manifest.counts.total = sprites.length
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return manifest
}
