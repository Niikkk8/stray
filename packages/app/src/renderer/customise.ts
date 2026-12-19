// The "make your cat" panel: live animated preview, name, size, coat and accessory. One component
// for Settings and for the first-run window, so the two can never drift apart.
import { frameAt, type AnimName } from '../core/manifest'
import { ACCESSORIES, COATS } from '@stray/protocol'
import { NAME_MAX, type Settings, type SizeId } from '../settings/schema'
import { Art, loadManifests } from './art'

const ACC_NAMES: Record<string, string> = {
  none: 'None',
  bandana: 'Bandana',
  scarf: 'Scarf',
  bell: 'Bell',
  bow: 'Bow',
  crown: 'Crown',
  glasses: 'Glasses'
}
const COAT_NAMES: Record<string, string> = {
  ginger: 'Ginger',
  black: 'Black',
  cream: 'Cream',
  grey: 'Grey',
  cocoa: 'Cocoa',
  lilac: 'Lilac'
}
const SIZE_NAMES: Record<SizeId, string> = { small: 'Small', medium: 'Medium', large: 'Large' }

/** The stage: the cat walks a floor line, as on the desktop. Its height comes from the CSS. */
const FLOOR_GAP = 20 // CSS px of stage under the floor line
const K = 2 // screen px per art px: whole numbers keep the pixels square
/** Overlay walk speed, 0.55 cat sizes per second (behaviour/cat.ts), at the stage size. */
const WALK_PX_S = 0.55 * 96 * K
const ROAM = 140 // how far either side of the middle the cat walks

interface Beat {
  anim: AnimName
  dir: 'left' | 'right'
  /** where the cat's middle is at the start and end of the beat, relative to the stage middle */
  from: number
  to: number
  ms: number
}
const walk = (from: number, to: number): Beat => ({
  anim: 'walk',
  dir: to > from ? 'right' : 'left',
  from,
  to,
  ms: (Math.abs(to - from) / WALK_PX_S) * 1000
})
/** One loop of the preview: sit, walk over, watch, swipe, walk back, nap, come back to the middle. */
const BEATS: Beat[] = [
  { anim: 'idle', dir: 'right', from: 0, to: 0, ms: 3200 },
  walk(0, ROAM),
  { anim: 'stare', dir: 'right', from: ROAM, to: ROAM, ms: 2400 },
  { anim: 'swipe', dir: 'right', from: ROAM, to: ROAM, ms: 1200 },
  walk(ROAM, -ROAM),
  { anim: 'sleep', dir: 'left', from: -ROAM, to: -ROAM, ms: 4800 },
  walk(-ROAM, 0)
]
const LOOP_MS = BEATS.reduce((a, b) => a + b.ms, 0)

function beatAt(t: number): { beat: Beat; local: number; x: number } {
  let rest = t % LOOP_MS
  for (const beat of BEATS) {
    if (rest < beat.ms) return { beat, local: rest, x: beat.from + ((beat.to - beat.from) * rest) / beat.ms }
    rest -= beat.ms
  }
  return { beat: BEATS[0]!, local: 0, x: 0 }
}

interface CustomiseHost {
  settings(): Settings
  /** Save a change. The panel redraws when `render()` is called after it. */
  save(patch: Partial<Settings>): Promise<void>
}

export interface Customise {
  art: Art
  /** The stage with the live cat. The first-run window moves it between steps. */
  stage: HTMLElement
  /** Redraw from the host's current settings. */
  render(): void
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props)
  e.append(...kids)
  return e
}

export async function mountCustomise(root: HTMLElement, host: CustomiseHost): Promise<Customise> {
  const m = await loadManifests()
  const art = new Art(m.cat, m.fx)
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // ---- markup ----
  const canvas = el('canvas', { id: 'preview' })
  canvas.setAttribute('role', 'img')
  const stage = el('div', { className: 'stage' }, canvas)
  const name = el('input', { id: 'name', maxLength: NAME_MAX, spellcheck: false, autocomplete: 'off' })
  const sizes = el('div', { className: 'seg' })
  sizes.setAttribute('role', 'group')
  sizes.setAttribute('aria-labelledby', 'sizeLabel')
  for (const id of Object.keys(SIZE_NAMES) as SizeId[]) {
    const b = el('button', { type: 'button', textContent: SIZE_NAMES[id] })
    b.dataset.size = id
    b.addEventListener('click', () => void host.save({ size: id }).then(render))
    sizes.append(b)
  }
  const coats = el('div', { className: 'swatches' })
  coats.setAttribute('role', 'group')
  coats.setAttribute('aria-labelledby', 'coatLabel')
  const accs = el('div', { className: 'swatches' })
  accs.setAttribute('role', 'group')
  accs.setAttribute('aria-labelledby', 'accLabel')
  const thumb = (): HTMLCanvasElement => el('canvas', { width: 64, height: 64 })
  for (const coat of COATS) {
    const b = el('button', { type: 'button', title: COAT_NAMES[coat] ?? coat }, thumb())
    b.dataset.coat = coat
    b.setAttribute('aria-label', `Coat: ${COAT_NAMES[coat] ?? coat}`)
    b.addEventListener('click', () => void host.save({ coat }).then(render))
    coats.append(b)
  }
  for (const acc of ACCESSORIES) {
    const b = el('button', { type: 'button', title: ACC_NAMES[acc] ?? acc }, thumb())
    b.dataset.acc = acc
    b.setAttribute('aria-label', `Accessory: ${ACC_NAMES[acc] ?? acc}`)
    b.addEventListener('click', () => void host.save({ accessory: acc }).then(render))
    accs.append(b)
  }
  const coatVal = el('span', { className: 'val' })
  const accVal = el('span', { className: 'val' })

  root.replaceChildren(
    stage,
    el(
      'div',
      { className: 'group' },
      el(
        'div',
        { className: 'opt fields' },
        el('label', { className: 'lbl', htmlFor: 'name', textContent: 'Name' }),
        name,
        el('span', { className: 'lbl', id: 'sizeLabel', textContent: 'Size' }),
        sizes
      ),
      el(
        'div',
        { className: 'opt stack' },
        el(
          'div',
          { className: 'head' },
          el('span', { className: 'lbl', id: 'coatLabel', textContent: 'Coat' }),
          coatVal
        ),
        coats
      ),
      el(
        'div',
        { className: 'opt stack' },
        el(
          'div',
          { className: 'head' },
          el('span', { className: 'lbl', id: 'accLabel', textContent: 'Accessory' }),
          accVal
        ),
        accs
      )
    )
  )

  name.addEventListener('change', () => void host.save({ catName: name.value }).then(render))
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      name.blur()
    }
  })

  // ---- drawing ----
  function drawThumb(c: HTMLCanvasElement, coat: string, accessory: string): void {
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, c.width, c.height)
    // the sitting cat fills the middle of the 96 frame; crop to its head and body
    const f = art.cat.animations.idle.frames[0]!
    const crop = { x: 16, y: 10, w: 64, h: 64 } // 1 art px = 1 canvas px
    for (const p of [
      art.catStrip(coat, 'idle', 'right'),
      accessory !== 'none' ? art.overlayStrip(accessory, 'idle', 'right') : ''
    ]) {
      if (!p || !art.ready(p)) continue
      ctx.drawImage(art.img(p), (f.x + crop.x) * 3, (f.y + crop.y) * 3, crop.w * 3, crop.h * 3, 0, 0, c.width, c.height)
    }
  }

  const start = performance.now()
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The name tag friends see over your cat: the same box the overlay draws (overlay.ts nameTag). */
  function nameTag(ctx: CanvasRenderingContext2D, text: string, cx: number, bottom: number): void {
    if (!text) return
    const fs = 14
    ctx.font = `600 ${fs}px "Segoe UI", system-ui, sans-serif`
    const w = Math.ceil(ctx.measureText(text).width) + 12
    const h = fs + 8
    const x = Math.round(cx - w / 2)
    const y = Math.round(bottom - h)
    ctx.fillStyle = '#15132B'
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2)
    ctx.fillStyle = '#FBFAFF'
    ctx.fillRect(x + 1, y + 1, w - 2, h - 2)
    ctx.fillStyle = '#15132B'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, x + 6, y + h / 2 + 1)
  }
  function drawPreview(): void {
    timer = null
    const s = host.settings()
    const dpr = window.devicePixelRatio || 1
    const w = Math.max(1, stage.clientWidth)
    const h = Math.max(1, stage.clientHeight)
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      canvas.style.width = w + 'px'
      canvas.style.height = h + 'px'
    }
    const FLOOR_Y = h - FLOOR_GAP
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, w, h)
    const t = performance.now() - start
    const { beat, local, x } = reduceMotion ? { beat: BEATS[0]!, local: 0, x: 0 } : beatAt(t)
    const a = art.cat.animations[beat.anim]
    const frame = reduceMotion ? 0 : frameAt(a, local)
    const f = a.frames[frame]!
    // the floor line: the one line on the stage
    ctx.fillStyle = getComputedStyle(stage).getPropertyValue('--floor').trim() || '#8a847a'
    ctx.fillRect(0, FLOOR_Y, w, 1)
    const size = 96 * K
    const cx = Math.round(w / 2 + x)
    const left = cx - f.anchors[beat.dir].ground[0] * K
    const top = FLOOR_Y - f.anchors[beat.dir].ground[1] * K
    art.drawCat(ctx, { coat: s.coat, accessory: s.accessory }, beat.anim, beat.dir, frame, left, top, size, dpr)
    nameTag(
      ctx,
      s.catName,
      left + f.anchors[beat.dir].head[0] * K,
      top + Math.max(4, f.anchors[beat.dir].head[1] - 13) * K
    )
    canvas.setAttribute('aria-label', `${s.catName || 'Your cat'}, ${COAT_NAMES[s.coat] ?? s.coat}, animated`)
    if (reduceMotion) return
    const next = 1000 / a.fps
    timer = setTimeout(drawPreview, Math.max(30, next - (local % next)))
  }

  function render(): void {
    const s = host.settings()
    if (document.activeElement !== name) name.value = s.catName
    for (const b of sizes.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.size === s.size))
    for (const b of coats.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.coat === s.coat))
      drawThumb(b.querySelector('canvas')!, b.dataset.coat!, s.accessory)
    }
    for (const b of accs.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.acc === s.accessory))
      drawThumb(b.querySelector('canvas')!, s.coat, b.dataset.acc!)
    }
    coatVal.textContent = COAT_NAMES[s.coat] ?? s.coat
    accVal.textContent = ACC_NAMES[s.accessory] ?? s.accessory
    // a change shows at once, not at the next animation frame
    if (art.ready(art.catStrip(s.coat, 'idle', 'right'))) {
      if (timer) clearTimeout(timer)
      drawPreview()
    }
  }

  art.onLoad = render
  await art.preload([
    ...COATS.map((c) => art.catStrip(c, 'idle', 'right')),
    ...ACCESSORIES.filter((a) => a !== 'none').map((a) => art.overlayStrip(a, 'idle', 'right'))
  ])
  render()
  void art.preload(art.lookPaths({ coat: host.settings().coat, accessory: host.settings().accessory })).then(() => {
    if (!timer) drawPreview()
  })
  return { art, stage, render }
}
