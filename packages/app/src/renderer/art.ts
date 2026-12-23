// Sprite loading and drawing, shared by the overlay and the settings preview. Pages are served
// from the app:// scheme (see main.ts), so images are same-origin and alpha can be read for
// hit tests. All drawing is nearest-neighbour from the @3x files.

import {
  effectFrames,
  itemSprite,
  parseCatManifest,
  parseFxManifest,
  frameAt,
  type AnimName,
  type CatManifest,
  type Dir,
  type FxManifest,
  type FxSprite
} from '../core/manifest'

export const ASSETS = 'app://stray/assets/'

export async function loadManifests(): Promise<{ cat: CatManifest; fx: FxManifest }> {
  const [c, f] = await Promise.all([
    fetch(ASSETS + 'cat/manifest.json').then((r) => r.json()),
    fetch(ASSETS + 'fx/manifest.json').then((r) => r.json())
  ])
  return { cat: parseCatManifest(c), fx: parseFxManifest(f) }
}

export interface CatLook {
  coat: string
  accessory: string
}

export class Art {
  private imgs = new Map<string, HTMLImageElement>()
  private masks = new Map<string, ImageData>()
  onLoad: () => void = () => {}

  constructor(
    readonly cat: CatManifest,
    readonly fx: FxManifest
  ) {}

  /** Returns the image (maybe still loading). Loads it once. */
  img(path: string): HTMLImageElement {
    let im = this.imgs.get(path)
    if (!im) {
      im = new Image()
      im.onload = () => this.onLoad()
      im.onerror = () => console.warn('missing sprite ' + path)
      im.src = ASSETS + path
      this.imgs.set(path, im)
    }
    return im
  }

  ready(path: string): boolean {
    const im = this.img(path)
    return im.complete && im.naturalWidth > 0
  }

  async preload(paths: string[]): Promise<void> {
    await Promise.all(
      paths.map(
        (p) =>
          new Promise<void>((res) => {
            const im = this.img(p)
            if (im.complete) return res()
            im.addEventListener('load', () => res(), { once: true })
            im.addEventListener('error', () => res(), { once: true })
          })
      )
    )
  }

  catStrip(coat: string, anim: AnimName, dir: Dir, x3 = true): string {
    const p = 'cat/' + this.cat.animations[anim].strips[dir].replace('<coat>', coat)
    return x3 ? p.replace(/\.png$/, '@3x.png') : p
  }

  overlayStrip(acc: string, anim: AnimName, dir: Dir): string {
    return ('cat/' + this.cat.animations[anim].overlays[dir].replace('<accessory>', acc)).replace(/\.png$/, '@3x.png')
  }

  /** Every strip one cat look needs (for preloading). */
  lookPaths(look: CatLook): string[] {
    const out: string[] = []
    for (const anim of Object.keys(this.cat.animations) as AnimName[]) {
      for (const dir of ['right', 'left'] as const) {
        out.push(this.catStrip(look.coat, anim, dir))
        if (look.accessory !== 'none') out.push(this.overlayStrip(look.accessory, anim, dir))
      }
    }
    return out
  }

  /** k = screen px per art px (size / 96). top/left in CSS px. */
  drawCat(
    ctx: CanvasRenderingContext2D,
    look: CatLook,
    anim: AnimName,
    dir: Dir,
    frame: number,
    left: number,
    top: number,
    size: number,
    dpr: number
  ): void {
    const a = this.cat.animations[anim]
    const f = a.frames[Math.min(frame, a.frames.length - 1)]!
    const fw = this.cat.frameSize[0]
    const x = Math.round(left * dpr) / dpr
    const y = Math.round(top * dpr) / dpr
    const strip = this.catStrip(look.coat, anim, dir)
    if (this.ready(strip)) ctx.drawImage(this.img(strip), f.x * 3, f.y * 3, fw * 3, fw * 3, x, y, size, size)
    if (look.accessory !== 'none') {
      const ov = this.overlayStrip(look.accessory, anim, dir)
      if (this.ready(ov)) ctx.drawImage(this.img(ov), f.x * 3, f.y * 3, fw * 3, fw * 3, x, y, size, size)
    }
  }

  /**
   * A cat on a small canvas, 1 art px per canvas px. `t` picks the frame. 64 wide fits a sitting cat,
   * 88 a sleeping one. 64 high is its head and chest, 78 all of it, standing on the bottom edge.
   */
  face(c: HTMLCanvasElement, look: CatLook, anim: AnimName = 'idle', t = 0): void {
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, c.width, c.height)
    // the cat fills the middle of the 96 frame; crop to it
    const a = this.cat.animations[anim]
    const f = a.frames[frameAt(a, t)]!
    const x = (f.x + (c.width > 64 ? 4 : 16)) * 3
    const y = (f.y + (anim === 'sleep' || c.height > 64 ? 90 - c.height : 10)) * 3
    for (const p of [
      this.catStrip(look.coat, anim, 'right'),
      look.accessory !== 'none' ? this.overlayStrip(look.accessory, anim, 'right') : ''
    ])
      if (p && this.ready(p)) ctx.drawImage(this.img(p), x, y, c.width * 3, c.height * 3, 0, 0, c.width, c.height)
  }

  /** Alpha (0..255) of the cat sprite at frame pixel (u, v) in 1x art pixels. */
  catAlpha(coat: string, anim: AnimName, dir: Dir, frame: number, u: number, v: number): number {
    const a = this.cat.animations[anim]
    const f = a.frames[Math.min(frame, a.frames.length - 1)]!
    const fw = this.cat.frameSize[0]
    if (u < 0 || v < 0 || u >= fw || v >= fw) return 0
    const m = this.mask(this.catStrip(coat, anim, dir, false))
    if (!m) return 0
    const px = f.x + Math.floor(u)
    const py = f.y + Math.floor(v)
    return m.data[(py * m.width + px) * 4 + 3] ?? 0
  }

  private mask(path: string): ImageData | null {
    const cached = this.masks.get(path)
    if (cached) return cached
    if (!this.ready(path)) return null
    const im = this.img(path)
    const c = document.createElement('canvas')
    c.width = im.naturalWidth
    c.height = im.naturalHeight
    const cx = c.getContext('2d', { willReadFrequently: true })!
    cx.drawImage(im, 0, 0)
    const d = cx.getImageData(0, 0, c.width, c.height)
    this.masks.set(path, d)
    return d
  }

  item(item: string, carried = false): FxSprite | undefined {
    return itemSprite(this.fx, item, carried)
  }

  effect(kind: string): FxSprite[] {
    return effectFrames(this.fx, kind)
  }

  ui(name: string): FxSprite | undefined {
    return this.fx.sprites.find((s) => s.name === name)
  }

  /** Draw an fx sprite with its bottom-left at (left, bottom), at k screen px per art px. */
  drawFx(
    ctx: CanvasRenderingContext2D,
    s: FxSprite,
    left: number,
    bottom: number,
    k: number,
    dpr: number,
    opts: { flip?: boolean; rot?: number; alpha?: number } = {}
  ): void {
    const path = 'fx/' + s.file3x
    if (!this.ready(path)) return
    const w = s.width * k
    const h = s.height * k
    const x = Math.round(left * dpr) / dpr
    const y = Math.round((bottom - h) * dpr) / dpr
    ctx.save()
    if (opts.alpha !== undefined) ctx.globalAlpha = opts.alpha
    if (opts.flip || opts.rot) {
      ctx.translate(x + w / 2, y + h / 2)
      if (opts.rot) ctx.rotate((opts.rot * Math.PI) / 2)
      if (opts.flip) ctx.scale(-1, 1)
      ctx.drawImage(this.img(path), -w / 2, -h / 2, w, h)
    } else {
      ctx.drawImage(this.img(path), x, y, w, h)
    }
    ctx.restore()
  }

  fxPaths(): string[] {
    return this.fx.sprites.filter((s) => s.group !== 'scene' && s.group !== 'house').map((s) => 'fx/' + s.file3x)
  }
}
