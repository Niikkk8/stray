// Builds the art into a scratch folder, then checks every file and the rules the app relies on.
//   node --test test/
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCat } from '../src/cat/build.mjs'
import { buildSprites, writeSprites } from '../src/sprites/build.mjs'
import { decodePng } from '../src/engine/png.mjs'
import { render, SIZE } from '../src/engine/render.mjs'
import { ANIMS, withAccessory } from '../src/cat/animations.mjs'
import { ACCESSORY_KEYS } from '../src/accessories/index.mjs'
import { FIXED, palette } from '../src/cat/palette.mjs'
import { RAMPS, declaredPalette } from '../src/sprites/palette.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'stray-art-'))
test.after(() => rmSync(scratch, { recursive: true, force: true }))
const cat = buildCat(join(scratch, 'cat'))
const fx = writeSprites(buildSprites(), join(scratch, 'fx'))
const load = (...p) => decodePng(readFileSync(join(scratch, ...p)))

const FRAME = 96
const COATS = ['ginger', 'black', 'cream', 'grey', 'cocoa', 'lilac']
const MAX_COLOURS_PER_COAT = 48 // coat, stripe, light fur, rim, pink, eyes, cream and red sock; sticker excluded
const rgbaKey = (px, i) => `${px[i]},${px[i + 1]},${px[i + 2]},${px[i + 3]}`
const hexKey = (h, a = 255) => `${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',')},${a}`
const stickerKeys = [hexKey(cat.sticker.white), hexKey(cat.sticker.shadow.color, cat.sticker.shadow.alpha)]

test('the cat has every animation, coat and accessory the app expects', () => {
  const frames = { idle: 6, walk: 8, carry: 8, shoo: 3, swipe: 4, stare: 2, sleep: 3, plop: 3 }
  assert.deepEqual(cat.frameSize, [FRAME, FRAME])
  assert.deepEqual(Object.keys(cat.coats), COATS)
  assert.deepEqual(cat.accessories, ['bandana', 'scarf', 'bell', 'bow', 'crown', 'glasses'])
  for (const [anim, n] of Object.entries(frames)) assert.equal(cat.animations[anim]?.frameCount, n, anim)
  assert.equal(cat.files.length, 6 * 8 * 2 * 2 + 6 * 8 * 2 * 2, 'cat strips plus overlays, 1x and 3x')
})

test('every frame sits in a 96 px cell with head, neck and ground anchors in both directions', () => {
  for (const [anim, a] of Object.entries(cat.animations)) {
    assert.ok(a.fps > 0, `${anim} fps`)
    a.frames.forEach((f, i) => {
      assert.deepEqual([f.x, f.y, f.w, f.h], [i * FRAME, 0, FRAME, FRAME])
      for (const dir of ['right', 'left'])
        for (const anchor of ['head', 'neck', 'ground']) {
          const [x, y] = f.anchors[dir][anchor]
          assert.ok(x >= 0 && x < FRAME && y >= 0 && y < FRAME, `${anim}-${i} ${dir} ${anchor} is inside the frame`)
        }
      assert.deepEqual(
        f.anchors.left.ground,
        [FRAME - 1 - f.anchors.right.ground[0], f.anchors.right.ground[1]],
        'left anchors are mirrored'
      )
    })
  }
  assert.ok(
    cat.animations.carry.frames.every((f) => f.anchors.right.mouth && f.anchors.left.mouth),
    'carry frames mark the mouth'
  )
})

test('cat strips and overlays have the declared size, only declared colours and a clear border', () => {
  const allowed = {
    overlay: new Set([...cat.overlayColours.map((h) => hexKey(h)), ...stickerKeys]),
    ...Object.fromEntries(
      Object.entries(cat.coats).map(([c, v]) => [c, new Set([...v.colours.map((h) => hexKey(h)), ...stickerKeys])])
    )
  }
  const used = {}
  for (const f of cat.files) {
    const { w, h, rgba } = load('cat', f.file),
      s = f.scale,
      ok = allowed[f.kind === 'overlay' ? 'overlay' : f.coat]
    assert.deepEqual([w, h], [f.frames * FRAME * s, FRAME * s], f.file)
    const seen = (used[f.kind === 'cat' ? f.coat : 'overlay'] ??= new Set())
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0) continue
      const k = rgbaKey(rgba, i)
      assert.ok(ok.has(k), `${f.file}: colour ${k} at pixel ${i / 4} is not declared`)
      if (!stickerKeys.includes(k)) seen.add(k)
    }
    if (f.kind !== 'cat') continue
    for (let c = 0; c < f.frames; c++) {
      let opaque = 0
      for (let y = 0; y < FRAME * s; y++)
        for (let x = 0; x < FRAME * s; x++) {
          const a = rgba[(y * w + c * FRAME * s + x) * 4 + 3]
          if (a) opaque++
          if (x < s || y < s || x >= (FRAME - 1) * s || y >= (FRAME - 1) * s)
            assert.equal(a, 0, `${f.file} frame ${c} touches its border at ${x},${y}`)
        }
      assert.ok(opaque > 0, `${f.file} frame ${c} is empty`)
    }
  }
  for (const coat of COATS) {
    assert.ok(used[coat].size > 0, coat)
    assert.ok(
      used[coat].size <= MAX_COLOURS_PER_COAT,
      `${coat} uses ${used[coat].size} colours, limit ${MAX_COLOURS_PER_COAT}`
    )
  }
})

test('every @3x file is an exact nearest-neighbour copy of its 1x file', () => {
  const pairs = [
    ...cat.files
      .filter((f) => f.scale === 1)
      .map((f) => [
        ['cat', f.file],
        ['cat', f.file.replace('.png', '@3x.png')]
      ]),
    ...fx.sprites.map((s) => [
      ['fx', s.file],
      ['fx', s.file3x]
    ])
  ]
  for (const [one, three] of pairs) {
    const a = load(...one),
      b = load(...three)
    assert.deepEqual([b.w, b.h], [a.w * 3, a.h * 3], one[1])
    for (let y = 0; y < b.h; y++)
      for (let x = 0; x < b.w; x++) {
        if (b.rgba.readUInt32BE((y * b.w + x) * 4) !== a.rgba.readUInt32BE((((y / 3) | 0) * a.w + ((x / 3) | 0)) * 4))
          assert.fail(`${three[1]} differs at ${x},${y}`)
      }
  }
})

test('left-facing frames are relit, not plain mirrors', () => {
  for (const [anim, a] of Object.entries(cat.animations)) {
    const r = load('cat', 'ginger', `${anim}-right.png`),
      l = load('cat', 'ginger', `${anim}-left.png`)
    let mirror = true
    for (let c = 0; c < a.frameCount && mirror; c++)
      for (let y = 0; y < FRAME && mirror; y++)
        for (let x = 0; x < FRAME; x++) {
          if (
            r.rgba.readUInt32BE((y * r.w + c * FRAME + x) * 4) !==
            l.rgba.readUInt32BE((y * l.w + c * FRAME + (FRAME - 1 - x)) * 4)
          ) {
            mirror = false
            break
          }
        }
    assert.equal(mirror, false, `${anim}-left is an exact mirror of ${anim}-right`)
  }
})

test('an accessory never changes a cat pixel, and only draws in accessory colours', () => {
  const accessoryRamps = new Set(Object.keys(FIXED).map((k) => k.split(':')[0]))
  const catOnly = ['pink', 'iris', 'eye', 'whisker', 'mouth']
  for (const [anim, a] of Object.entries(ANIMS))
    for (const dir of ['right', 'left'])
      a.frames.forEach((f, i) => {
        const base = render(f, dir)
        for (const acc of ACCESSORY_KEYS) {
          const top = render(withAccessory(f, acc), dir)
          for (let y = 0; y < SIZE; y++)
            for (let x = 0; x < SIZE; x++) {
              if (base[y][x] === top[y][x]) continue
              assert.ok(top[y][x] != null, `${acc} on ${anim}-${dir}-${i} erases a cat pixel at ${x},${y}`)
              const ramp = top[y][x].split(':')[0]
              assert.ok(
                accessoryRamps.has(ramp) && !catOnly.includes(ramp),
                `${acc} on ${anim}-${dir}-${i} recolours a cat pixel at ${x},${y} to ${top[y][x]}`
              )
            }
        }
      })
})

test('the other sprites have their planned sizes, declared colours and a clear border', () => {
  const declared = new Set(declaredPalette().map((c) => c.join(',')))
  const names = new Set(fx.sprites.map((s) => s.name))
  for (const it of [
    'sock',
    'fish',
    'fishbone',
    'key',
    'coin',
    'mug',
    'pen',
    'sticky',
    'cookie',
    'usb',
    'duck',
    'plant'
  ]) {
    assert.ok(names.has(`item-${it}`) && names.has(`item-${it}-carry`), `${it} and its carried version`)
  }
  for (const [name, frames] of [
    ['paw', 4],
    ['dust', 4],
    ['sparkle', 4],
    ['mug-steam', 2]
  ])
    assert.equal(fx.animations[name].frames, frames, name)
  for (const s of fx.sprites) {
    const { w, h, rgba } = load('fx', s.file)
    assert.deepEqual([w, h], [s.width, s.height], s.name)
    if (s.group === 'items') assert.deepEqual([w, h], [32, 32], s.name)
    if (s.group === 'carried') assert.deepEqual([w, h], [16, 16], s.name)
    let opaque = 0
    for (let i = 0; i < rgba.length; i += 4)
      if (rgba[i + 3]) {
        opaque++
        assert.ok(declared.has(rgbaKey(rgba, i)), `${s.name}: colour ${rgbaKey(rgba, i)} is not in the palette`)
      }
    assert.ok(opaque > 0, `${s.name} is empty`)
    if ((s.group === 'items' && !s.overlay) || s.group === 'effects') {
      for (let x = 0; x < w; x++)
        assert.equal(rgba[x * 4 + 3] + rgba[((h - 1) * w + x) * 4 + 3], 0, `${s.name} touches the top or bottom edge`)
      for (let y = 0; y < h; y++)
        assert.equal(rgba[y * w * 4 + 3] + rgba[(y * w + w - 1) * 4 + 3], 0, `${s.name} touches a side edge`)
    }
  }
})

test('the manifests carry the fields the app reads', () => {
  for (const key of ['frameSize', 'scales', 'directions', 'coats', 'accessories', 'animations', 'files'])
    assert.ok(key in cat, `cat manifest has ${key}`)
  for (const key of ['scale', 'sprites', 'animations', 'counts']) assert.ok(key in fx, `fx manifest has ${key}`)
  const tail = fx.sprites.find((s) => s.name === 'ui-bubble-tail'),
    button = fx.sprites.find((s) => s.name === 'ui-button-hover')
  assert.equal(tail.width, 10)
  assert.equal(button.nineSlice.length, 4)
  assert.equal(fx.sprites.find((s) => s.name === 'ui-cursor-paw').hotspot.length, 2)
})

test('the stolen sock keeps the colours of the sock item when carried, dropped and in the item sprite', () => {
  // The carried sock is drawn from the item's own ramps...
  const pal = palette('ginger')
  RAMPS.c.forEach((h, i) => assert.equal(pal[`sock:${i}`], h))
  RAMPS.r.forEach((h, i) => assert.equal(pal[`knit:${i}`], h))
  // ...and those colours really show up in every pose that has a sock.
  const colours = (file, frame) => {
    const { w, rgba } = load('cat', 'ginger', file),
      seen = new Set()
    for (let y = 0; y < FRAME; y++)
      for (let x = 0; x < FRAME; x++) {
        const i = (y * w + frame * FRAME + x) * 4
        if (rgba[i + 3]) seen.add(rgbaKey(rgba, i))
      }
    return seen
  }
  const cream = hexKey(RAMPS.c[3]),
    red = hexKey(RAMPS.r[2]),
    oldBlue = hexKey('#3A72C4')
  const poses = [
    ['carry-right.png', 0],
    ['carry-left.png', 4],
    ['plop-right.png', 0],
    ['plop-right.png', 1],
    ['plop-right.png', 2],
    ['plop-left.png', 2]
  ]
  for (const [file, frame] of poses) {
    const seen = colours(file, frame)
    assert.ok(seen.has(cream) && seen.has(red), `${file} frame ${frame} shows a cream and red sock`)
    assert.ok(!seen.has(oldBlue), `${file} frame ${frame} has no blue sock`)
  }
  const item = load('fx', 'item-sock.png'),
    itemColours = new Set()
  for (let i = 0; i < item.rgba.length; i += 4) if (item.rgba[i + 3]) itemColours.add(rgbaKey(item.rgba, i))
  assert.ok(
    itemColours.has(hexKey(RAMPS.c[3])) && itemColours.has(hexKey(RAMPS.r[2])),
    'the sock item is cream with red stripes'
  )
})
