// Writes a contact sheet and an HTML player for the built sprites into packages/art/preview (gitignored).
// Reads packages/art/dist, so run the build first (`npm run preview` does both).
//   node src/preview.mjs [outDir]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { blank, blit, scaleUp, crop, tileX, stretch9, hexToRgb } from './engine/image.mjs'
import { decodePng, encodePng } from './engine/png.mjs'
import { RAMPS } from './sprites/palette.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const OUT = resolve(process.argv[2] ?? join(ROOT, 'preview'))
const GREY = [0x8e, 0x90, 0x9c, 255]

const cat = JSON.parse(readFileSync(join(DIST, 'cat', 'manifest.json'), 'utf8'))
const fx = JSON.parse(readFileSync(join(DIST, 'fx', 'manifest.json'), 'utf8'))
const png = (...p) => decodePng(readFileSync(join(DIST, ...p)))
const [S] = cat.frameSize
const frame = (coat, anim, dir, i) => crop(png('cat', coat, `${anim}-${dir}.png`), { x0: i * S, y0: 0, w: S, h: S })
const overlay = (acc, anim, dir, i) =>
  crop(png('cat', 'overlays', acc, `${anim}-${dir}.png`), { x0: i * S, y0: 0, w: S, h: S })
const sprite = (name) => png('fx', `${name}.png`)
const dressed = (coat, acc, anim, dir, i) =>
  blit(blit(blank(S, S), frame(coat, anim, dir, i), 0, 0), overlay(acc, anim, dir, i), 0, 0)

// ---- cat contact sheet: every animation, every coat, every accessory, at 3x on mid grey
const coats = Object.keys(cat.coats),
  accs = cat.accessories,
  anims = Object.keys(cat.animations)
const rows = anims.map((a) =>
  Array.from({ length: cat.animations[a].frameCount }, (_, i) => frame('ginger', a, 'right', i))
)
rows.push(coats.map((c) => frame(c, 'idle', 'right', 0)))
rows.push(coats.map((c) => frame(c, 'walk', 'left', 1)))
rows.push(accs.map((a, i) => dressed(coats[i % coats.length], a, 'idle', 'right', 0)))
rows.push(accs.map((a, i) => dressed(coats[(i + 1) % coats.length], a, 'walk', 'right', 1)))
const K = 3,
  cell = S * K,
  gap = 8,
  cols = Math.max(...rows.map((r) => r.length))
const sheet = blank(cols * (cell + gap) + gap, rows.length * (cell + gap) + gap, GREY)
rows.forEach((r, y) =>
  r.forEach((im, x) => blit(sheet, scaleUp(im, K), gap + x * (cell + gap), gap + y * (cell + gap)))
)

// ---- hero strip for the repository README: the six coats sitting, then the walk cycle, at 2x on a warm paper colour
function hero() {
  const k = 2,
    cell = S * k,
    pad = 16,
    paper = [0xf4, 0xf1, 0xec, 255]
  const top = coats.map((c) => frame(c, 'idle', 'right', 0))
  const walk = Array.from({ length: cat.animations.walk.frameCount }, (_, i) => frame('ginger', 'walk', 'right', i))
  const cols = Math.max(top.length, walk.length),
    w = pad + cols * (cell + pad),
    im = blank(w, pad * 3 + cell * 2, paper)
  const row = (list, y) => {
    const x0 = (w - (list.length * (cell + pad) - pad)) >> 1
    list.forEach((f, i) => blit(im, scaleUp(f, k), x0 + i * (cell + pad), y))
  }
  row(top, pad)
  row(walk, pad * 2 + cell)
  return im
}

// ---- a small scene composed from the kit (not a sprite: it blends shadows onto a backdrop)
function scene() {
  const W = 220,
    H = 150,
    bg = [...hexToRgb(RAMPS.b[4]), 255],
    im = blank(W, H, bg),
    put = (name, x, y) => blit(im, sprite(name), x, y)
  const wx = 70,
    wy = 48,
    ww = 130,
    wh = 76,
    ly = wy - 9
  blit(im, stretch9(sprite('scene-window-body'), [4, 5, 5, 4], ww + 1, wh - 10), wx, wy + 11)
  put('scene-window-title-left', wx, wy)
  blit(im, tileX(sprite('scene-window-title-mid'), ww - 38), wx + 8, wy)
  put('scene-window-title-right', wx + ww - 30, wy)
  put('scene-ledge-left', wx - 4, ly)
  blit(im, tileX(sprite('scene-ledge-mid'), ww), wx + 1, ly)
  put('scene-ledge-right', wx + ww + 1, ly)
  put('item-mug', wx + 92, ly - 29)
  put('item-mug-steam-1', wx + 92, ly - 29)
  put('item-sock', wx + 8, ly - 28)
  put('fx-sparkle-3', wx + 34, ly - 22)
  ;[4, 3, 2, 1].forEach((k, i) => put(`fx-paw-${k}`, wx + 14 + i * 18, wy + 52 - (i % 2) * 6))
  blit(im, stretch9(sprite('ui-bubble-m'), [6, 7, 7, 6], 24, 20), wx + 52, 2)
  put('ui-bubble-tail', wx + 55, 20)
  put('fx-heart', wx + 56, 4)
  put('fx-zzz', 8, 4)
  const dy = H - 12 - 28
  put('scene-desk-corner', 0, dy)
  put('item-plant', 2, dy - 31)
  put('item-cookie', 28, dy - 26)
  blit(im, tileX(sprite('scene-taskbar-tile'), W), 0, H - 12)
  put('scene-taskbar-start', 0, H - 12)
  put('scene-taskbar-tray', W - 28, H - 12)
  put('ui-cursor-paw', wx + 104, wy + 40)
  return im
}

// ---- HTML: the cat player plus every other sprite on a light and a dark backdrop
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const zoom = (w) => (w <= 16 ? 6 : w <= 34 ? 4 : 3)
const card = (s) => {
  const z = zoom(s.width),
    img = `<img src="../dist/fx/${esc(s.file)}" width="${s.width * z}" height="${s.height * z}" alt="${esc(s.name)}">`
  return `<figure><div class="pair"><div class="light">${img}</div><div class="dark">${img}</div></div><figcaption><b>${esc(s.name)}</b> ${s.width}x${s.height}</figcaption></figure>`
}
const sections = Object.entries({
  items: 'Items',
  carried: 'Carried in the mouth',
  effects: 'Effects',
  ui: 'UI',
  scene: 'Scene kit'
})
  .map(
    ([g, title]) =>
      `<section><h2>${title}</h2><div class="grid">${fx.sprites
        .filter((s) => s.group === g)
        .map(card)
        .join('')}</div></section>`
  )
  .join('\n')

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Stray art preview</title>
<style>
  body { margin: 24px; font: 14px/1.4 system-ui, sans-serif; background: #d9dbe2; color: #222; }
  h2 { font-size: 16px; margin: 32px 0 12px; }
  .bar { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; margin-bottom: 20px; }
  .grid { display: flex; flex-wrap: wrap; gap: 20px; align-items: flex-end; }
  figure { margin: 0; text-align: center; }
  figcaption { font-size: 12px; color: #555; margin-top: 4px; }
  canvas, img { image-rendering: pixelated; display: block; }
  .pair { display: flex; }
  .light, .dark { padding: 10px; }
  .light { background: #fbfaf8; } .dark { background: #3a3d4a; }
  #cats figure { outline: 1px dashed rgba(0,0,0,.15); padding: 10px; border-radius: 6px; }
</style>
</head>
<body>
<h1>Stray art preview</h1>
<div class="bar">
  <label>Coat <select id="coat"></select></label>
  <label>Accessory <select id="acc"><option value="">none</option></select></label>
  <label>Facing <select id="dir"><option>right</option><option>left</option></select></label>
  <label>Size <select id="scale"><option value="1">96 px</option><option value="2" selected>192 px</option><option value="3">288 px</option></select></label>
</div>
<div class="grid" id="cats"></div>
<section><h2>Scene kit composed</h2><img src="scene.png" width="880" height="600" alt="Scene composed from the kit"></section>
${sections}
<script>
const M = ${JSON.stringify({ coats: cat.coats, accessories: cat.accessories, animations: cat.animations, frameSize: cat.frameSize })};
const $ = (id) => document.getElementById(id);
for (const [k, c] of Object.entries(M.coats)) $('coat').add(new Option(c.name, k));
for (const a of M.accessories) $('acc').add(new Option(a, a));
const cache = {}, img = (src) => cache[src] ??= Object.assign(new Image(), { src });
let players = [];
function build() {
  const coat = $('coat').value, acc = $('acc').value, dir = $('dir').value, k = Number($('scale').value), S = M.frameSize[0];
  $('cats').innerHTML = '';
  players = Object.entries(M.animations).map(([name, a]) => {
    const cv = Object.assign(document.createElement('canvas'), { width: S * k, height: S * k });
    const fig = document.createElement('figure'), cap = document.createElement('figcaption');
    cap.textContent = name + ', ' + a.frameCount + ' frames, ' + a.fps + ' fps';
    fig.append(cv, cap); $('cats').append(fig);
    return { a, cv, base: img('../dist/cat/' + coat + '/' + name + '-' + dir + '.png'), over: acc ? img('../dist/cat/overlays/' + acc + '/' + name + '-' + dir + '.png') : null, t0: performance.now() };
  });
}
function tick(now) {
  const S = M.frameSize[0];
  for (const p of players) {
    const n = p.a.frameCount, step = Math.floor(((now - p.t0) / 1000) * p.a.fps);
    const i = p.a.loop ? step % n : Math.min(step % (n + 4), n - 1); // one-shots hold, then replay
    const ctx = p.cv.getContext('2d'); ctx.imageSmoothingEnabled = false; ctx.clearRect(0, 0, p.cv.width, p.cv.height);
    for (const im of [p.base, p.over]) if (im && im.complete) ctx.drawImage(im, i * S, 0, S, S, 0, 0, p.cv.width, p.cv.height);
  }
  requestAnimationFrame(tick);
}
for (const id of ['coat', 'acc', 'dir', 'scale']) $(id).onchange = build;
build(); requestAnimationFrame(tick);
</script>
</body>
</html>
`

mkdirSync(OUT, { recursive: true })
writeFileSync(join(OUT, 'contact-sheet.png'), encodePng(sheet))
writeFileSync(join(OUT, 'hero.png'), encodePng(hero()))
writeFileSync(join(OUT, 'scene.png'), encodePng(scaleUp(scene(), 4)))
writeFileSync(join(OUT, 'index.html'), html)
console.log(`preview written to ${OUT}`)
