// Types and checks for the two sprite manifests copied into assets/ by npm run sync-art.
// Frame counts, fps and loops always come from here, never from code (the art is being redrawn).

export const ANIMS = ['idle', 'walk', 'carry', 'shoo', 'swipe', 'stare', 'sleep', 'plop'] as const
export type AnimName = (typeof ANIMS)[number]
export type Dir = 'left' | 'right'
type Point = [number, number]

export interface Anchors {
  head: Point
  neck: Point
  ground: Point
  mouth?: Point
}

interface CatFrame {
  x: number
  y: number
  w: number
  h: number
  anchors: { right: Anchors; left: Anchors }
}

interface CatAnim {
  fps: number
  loop: boolean
  frameCount: number
  strips: { right: string; left: string }
  overlays: { right: string; left: string }
  frames: CatFrame[]
}

export interface CatManifest {
  frameSize: [number, number]
  coats: Record<string, { name: string }>
  accessories: string[]
  animations: Record<AnimName, CatAnim>
}

/** fps / loop / frame count per animation: all the behaviour engine needs to know. */
export type AnimTable = Record<AnimName, { fps: number; loop: boolean; frameCount: number }>

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
function isPoint(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number'
}

/** Throws with a readable message if the manifest is not the dist4 shape. */
export function parseCatManifest(raw: unknown): CatManifest {
  if (!isObj(raw)) throw new Error('cat manifest: not an object')
  const fs = raw.frameSize
  if (!Array.isArray(fs) || typeof fs[0] !== 'number' || typeof fs[1] !== 'number')
    throw new Error('cat manifest: frameSize')
  if (!isObj(raw.coats) || Object.keys(raw.coats).length === 0) throw new Error('cat manifest: coats')
  if (!Array.isArray(raw.accessories)) throw new Error('cat manifest: accessories')
  if (!isObj(raw.animations)) throw new Error('cat manifest: animations')
  const animations = {} as Record<AnimName, CatAnim>
  for (const name of ANIMS) {
    const a = raw.animations[name]
    if (!isObj(a)) throw new Error(`cat manifest: animation ${name} missing`)
    if (typeof a.fps !== 'number' || a.fps <= 0) throw new Error(`cat manifest: ${name}.fps`)
    if (typeof a.loop !== 'boolean') throw new Error(`cat manifest: ${name}.loop`)
    if (!Array.isArray(a.frames) || a.frames.length === 0) throw new Error(`cat manifest: ${name}.frames`)
    const frames: CatFrame[] = a.frames.map((f: unknown, i: number) => {
      if (!isObj(f) || !isObj(f.anchors)) throw new Error(`cat manifest: ${name} frame ${i}`)
      const anchors = {} as CatFrame['anchors']
      for (const d of ['right', 'left'] as const) {
        const an = f.anchors[d]
        if (!isObj(an) || !isPoint(an.head) || !isPoint(an.neck) || !isPoint(an.ground)) {
          throw new Error(`cat manifest: ${name} frame ${i} anchors.${d}`)
        }
        anchors[d] = {
          head: an.head,
          neck: an.neck,
          ground: an.ground,
          ...(isPoint(an.mouth) ? { mouth: an.mouth } : {})
        }
      }
      return { x: Number(f.x), y: Number(f.y), w: Number(f.w), h: Number(f.h), anchors }
    })
    const strips = a.strips as CatAnim['strips']
    const overlays = a.overlays as CatAnim['overlays']
    if (!isObj(strips) || typeof strips.right !== 'string' || typeof strips.left !== 'string')
      throw new Error(`cat manifest: ${name}.strips`)
    if (!isObj(overlays) || typeof overlays.right !== 'string') throw new Error(`cat manifest: ${name}.overlays`)
    animations[name] = { fps: a.fps, loop: a.loop, frameCount: frames.length, strips, overlays, frames }
  }
  const coats: Record<string, { name: string }> = {}
  for (const [k, v] of Object.entries(raw.coats))
    coats[k] = { name: isObj(v) && typeof v.name === 'string' ? v.name : k }
  return {
    frameSize: [fs[0], fs[1]],
    coats,
    accessories: raw.accessories.filter((x): x is string => typeof x === 'string'),
    animations
  }
}

export function animTable(m: CatManifest): AnimTable {
  const t = {} as AnimTable
  for (const n of ANIMS) {
    const a = m.animations[n]
    t[n] = { fps: a.fps, loop: a.loop, frameCount: a.frameCount }
  }
  return t
}

/** Frame index at time t (ms) into the animation. Non-looping animations hold the last frame. */
export function frameAt(a: { fps: number; loop: boolean; frameCount: number }, tMs: number): number {
  const i = Math.floor((Math.max(0, tMs) * a.fps) / 1000)
  return a.loop ? i % a.frameCount : Math.min(a.frameCount - 1, i)
}

/** Length of one play-through in ms. */
export function animDuration(a: { fps: number; frameCount: number }): number {
  return (a.frameCount * 1000) / a.fps
}

// ---------- fx manifest ----------
export interface FxSprite {
  name: string
  group: string
  file: string
  file3x: string
  width: number
  height: number
  item?: string
  effect?: string
  frame?: number
  frames?: number
  overlay?: string
  size?: number
}
export interface FxManifest {
  sprites: FxSprite[]
}

export function parseFxManifest(raw: unknown): FxManifest {
  if (!isObj(raw) || !Array.isArray(raw.sprites)) throw new Error('fx manifest: sprites')
  const sprites: FxSprite[] = []
  for (const s of raw.sprites) {
    if (!isObj(s) || typeof s.name !== 'string' || typeof s.file !== 'string' || typeof s.file3x !== 'string') continue
    if (typeof s.width !== 'number' || typeof s.height !== 'number') continue
    sprites.push(s as unknown as FxSprite)
  }
  return { sprites }
}

/** Effect frames in order, e.g. effectFrames(m, 'paw') -> 4 sprites. */
export function effectFrames(m: FxManifest, effect: string): FxSprite[] {
  return m.sprites
    .filter((s) => s.group === 'effects' && s.effect === effect)
    .sort((a, b) => (a.frame ?? 0) - (b.frame ?? 0))
}

export function itemSprite(m: FxManifest, item: string, carried = false): FxSprite | undefined {
  return m.sprites.find((s) => s.item === item && s.group === (carried ? 'carried' : 'items') && !s.overlay)
}
