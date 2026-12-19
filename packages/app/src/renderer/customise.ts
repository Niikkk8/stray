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

const PREVIEW_CYCLE: AnimName[] = ['idle', 'walk', 'stare', 'swipe', 'sleep']
const PREVIEW_CSS = 192
const SLOT_MS = 3200

interface CustomiseHost {
  settings(): Settings
  /** Save a change. The panel redraws when `render()` is called after it. */
  save(patch: Partial<Settings>): Promise<void>
}

export interface Customise {
  art: Art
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
  const canvas = el('canvas', { id: 'preview', width: PREVIEW_CSS, height: PREVIEW_CSS })
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Your cat, animated')
  const name = el('input', { id: 'name', maxLength: NAME_MAX, spellcheck: false, autocomplete: 'off' })
  const sizes = el('div', { className: 'seg' })
  sizes.setAttribute('role', 'group')
  sizes.setAttribute('aria-label', 'Size')
  for (const id of Object.keys(SIZE_NAMES) as SizeId[]) {
    const b = el('button', { type: 'button', textContent: SIZE_NAMES[id] })
    b.dataset.size = id
    b.addEventListener('click', () => void host.save({ size: id }).then(render))
    sizes.append(b)
  }
  const coats = el('div', { className: 'grid' })
  coats.setAttribute('role', 'group')
  coats.setAttribute('aria-labelledby', 'coatLabel')
  const accs = el('div', { className: 'grid' })
  accs.setAttribute('role', 'group')
  accs.setAttribute('aria-labelledby', 'accLabel')
  const thumb = (): HTMLCanvasElement => el('canvas', { width: 64, height: 64 })
  for (const coat of COATS) {
    const b = el('button', { type: 'button' }, thumb(), COAT_NAMES[coat] ?? coat)
    b.dataset.coat = coat
    b.setAttribute('aria-label', `Coat: ${COAT_NAMES[coat] ?? coat}`)
    b.addEventListener('click', () => void host.save({ coat }).then(render))
    coats.append(b)
  }
  for (const acc of ACCESSORIES) {
    const b = el('button', { type: 'button' }, thumb(), ACC_NAMES[acc] ?? acc)
    b.dataset.acc = acc
    b.setAttribute('aria-label', `Accessory: ${ACC_NAMES[acc] ?? acc}`)
    b.addEventListener('click', () => void host.save({ accessory: acc }).then(render))
    accs.append(b)
  }
  // a 7th empty cell keeps the coat row aligned with the accessory row
  coats.append(el('span'))
  coats.lastElementChild?.setAttribute('aria-hidden', 'true')

  root.replaceChildren(
    el(
      'div',
      { className: 'row top' },
      el('div', { className: 'preview' }, canvas),
      el(
        'div',
        { className: 'col' },
        el('label', { className: 'lbl', htmlFor: 'name', textContent: 'Name' }),
        name,
        el('p', { className: 'hint', textContent: 'Up to 20 characters. Friends see it over your cat.' }),
        el('span', { className: 'lbl', textContent: 'Size' }),
        sizes
      )
    ),
    el('span', { className: 'lbl', id: 'coatLabel', textContent: 'Coat' }),
    coats,
    el('span', { className: 'lbl', id: 'accLabel', textContent: 'Accessory' }),
    accs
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
  function drawPreview(): void {
    const s = host.settings()
    const dpr = window.devicePixelRatio || 1
    if (canvas.width !== PREVIEW_CSS * dpr) {
      canvas.width = PREVIEW_CSS * dpr
      canvas.height = PREVIEW_CSS * dpr
      canvas.style.width = PREVIEW_CSS + 'px'
      canvas.style.height = PREVIEW_CSS + 'px'
    }
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, PREVIEW_CSS, PREVIEW_CSS)
    const t = performance.now() - start
    const anim = reduceMotion ? 'idle' : PREVIEW_CYCLE[Math.floor(t / SLOT_MS) % PREVIEW_CYCLE.length]!
    const a = art.cat.animations[anim]
    const frame = reduceMotion ? 0 : frameAt(a, t % SLOT_MS)
    ctx.fillStyle = '#D9D7E8'
    ctx.fillRect(0, 176, PREVIEW_CSS, 3)
    art.drawCat(
      ctx,
      { coat: s.coat, accessory: s.accessory },
      anim,
      'right',
      frame,
      0,
      176 - a.frames[frame]!.anchors.right.ground[1] * 2,
      192,
      dpr
    )
    if (reduceMotion) return
    const next = 1000 / a.fps
    timer = setTimeout(drawPreview, Math.max(30, next - (t % next)))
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
    if (reduceMotion && art.ready(art.catStrip(s.coat, 'idle', 'right'))) drawPreview()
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
  return { art, render }
}
